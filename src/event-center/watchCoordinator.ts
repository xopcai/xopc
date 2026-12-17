import { createLogger } from '../utils/logger.js';
import { fingerprint } from '../connectors/eventAccess.js';
import { factSchema, type Snapshot } from '../connectors/eventSources/contracts.js';
import { getSqliteDatabase as db, runSqliteWriteTransaction as write } from '../storage/sqlite/transaction.js';
import { subscriptionsChangedAfterCommit } from './changes.js';
import { watchConsumer, type WatchPlan } from './connected.js';
import { validSelectors } from './subscriptions.js';
import { eventCenterEnabled, registerConnectedSource, type SourceChange } from './registry.js';
import { matchesScope, resolveAssociation } from './associations.js';
import { ManagedWatchSupervisor } from './managed.js';
import { admitPage } from './sources.js';

type Cursor = { identity: string; sequence: number; watermark?: string; versions: Record<string, string> };
type Consumer = NonNullable<ReturnType<typeof watchConsumer>>;

function delta(snapshot: Snapshot, plan: WatchPlan, previous?: Cursor) {
  if (!snapshot.identity || (previous && previous.identity !== snapshot.identity) || snapshot.items.length > 500)
    throw new Error('Invalid snapshot');
  const sequence = (previous?.sequence ?? 0) + 1;
  const versions: Record<string, string> = Object.create(null);
  const items: SourceChange[] = [];
  for (const item of snapshot.items) {
    // Bound the serialized size as well as characters (escaping can expand text).
    const text = JSON.stringify(item.text).length > 3200 ? item.text.slice(0, 500) : item.text;
    const payload = factSchema.parse({
      itemId: item.id,
      version: item.version,
      text,
      ...(item.partial || text !== item.text ? { partial: true } : {}),
    });
    if (Object.hasOwn(versions, item.id)) throw new Error('Duplicate item');
    versions[item.id] = item.version;
    if (!previous || previous.versions[item.id] === item.version) continue;
    const transition = Object.hasOwn(previous.versions, item.id) ? sequence : 0;
    items.push({
      resource: plan.resource,
      partition: plan.resource,
      occurredAtMs: item.timestamp,
      nativeId: fingerprint(plan.type, snapshot.identity, item.id, item.version, transition),
      payload,
    });
  }
  return {
    items,
    cursor: JSON.stringify({ identity: snapshot.identity, watermark: snapshot.watermark, sequence, versions }),
  };
}

// An unbound dynamic discovery may accept another matching request, but it never polls the PR.
// Only a long-lived choice in the destination adds demand for that resource.
const demandSql = `FROM subscription_watch_bindings b JOIN conversation_subscriptions s ON s.id=b.subscription_id
  WHERE s.state='active' AND s.single_event IS NULL
  AND json_extract(b.plan,'$.verificationOnly') IS NOT 1
  AND NOT EXISTS(SELECT 1 FROM subscription_exclusions WHERE parent_id=s.id)
  AND (json_extract(b.plan,'$.requiresLink')=1 OR NOT EXISTS(SELECT 1 FROM subscription_origins WHERE id=s.id))`;
function active(source: string) {
  return db()
    .prepare(`SELECT b.subscription_id AS id ${demandSql} AND b.source=? ORDER BY s.created_at`)
    .all(source)
    .map((x) => watchConsumer(String(x.id), source))
    .filter((x): x is Consumer => !!x && validSelectors(x.id, x.plan.target ?? x.plan.resource));
}

const log = createLogger('ConnectorWatches');
const cadence = 60000;
export class WatchCoordinator {
  private running = new Map<string, AbortController>();
  private association?: AbortController;
  private next = 0;
  private managed = new ManagedWatchSupervisor();
  private busyAccounts = new Set<string>();
  stop() {
    for (const ac of this.running.values()) ac.abort();
    this.association?.abort();
    this.managed.stop();
    this.running.clear();
    this.next = 0;
  }
  sync() {
    if (!eventCenterEnabled()) {
      this.stop();
      this.managed.sync();
      return;
    }
    if (this.next > Date.now()) return;
    this.next = Date.now() + 2000;
    const consumers = db().prepare(`SELECT DISTINCT b.subscription_id,s.conversation_id,s.resource ${demandSql}`).all();
    for (const row of consumers) {
      if (validSelectors(String(row.subscription_id), String(row.resource))) continue;
      write((conn) => {
        if (validSelectors(String(row.subscription_id), String(row.resource))) return;
        conn
          .prepare(
            "UPDATE conversation_subscriptions SET state='paused', revision=revision+1 WHERE id=? AND state='active'",
          )
          .run(row.subscription_id);
        conn
          .prepare('UPDATE subscription_watch_bindings SET ready=0, started_at=NULL WHERE subscription_id=?')
          .run(row.subscription_id);
        subscriptionsChangedAfterCommit(String(row.conversation_id));
      });
    }
    const rows = db().prepare(`SELECT DISTINCT b.source ${demandSql}`).all();
    const wanted = new Set(rows.map((r) => String(r.source)));
    for (const [source, ac] of this.running) if (!wanted.has(source)) ac.abort();
    db()
      .prepare(
        'DELETE FROM event_watches WHERE NOT EXISTS(SELECT 1 FROM subscription_watch_bindings b WHERE b.source=event_watches.source)',
      )
      .run();
    this.managed.sync();
    if (!this.association) {
      this.association = new AbortController();
      void resolveAssociation(this.association.signal)
        .catch((err) => log.warn({ err, phase: 'association' }, 'Association check failed'))
        .finally(() => {
          this.association = undefined;
        });
    }
    for (const source of wanted) {
      if (this.running.size >= 4) break;
      if (this.running.has(source)) continue;
      const watcher = db().prepare('SELECT grant_id,due,lease_until FROM event_watches WHERE source=?').get(source);
      if (!watcher || Number(watcher.due) > Date.now() || Number(watcher.lease_until) > Date.now()) continue;
      if (this.busyAccounts.has(String(watcher.grant_id))) continue;
      this.busyAccounts.add(String(watcher.grant_id));
      const ac = new AbortController();
      this.running.set(source, ac);
      void this.poll(source, ac.signal)
        .catch((err) => log.warn({ err, source, phase: 'poll' }, 'Connector watch could not be reconciled'))
        .finally(() => {
          this.busyAccounts.delete(String(watcher.grant_id));
          if (this.running.get(source) === ac) this.running.delete(source);
        });
    }
  }

  async poll(source: string, stop: AbortSignal) {
    if (!eventCenterEnabled()) return;
    const consumer = active(source)[0];
    if (!consumer) return;
    const { ctx, account, definition, plan } = consumer;
    const now = Date.now();
    const lease = db()
      .prepare(
        `UPDATE event_watches SET generation=generation+1,lease_until=? WHERE source=? AND grant_id=?
      AND lease_until<=? AND due<=? RETURNING generation,cursor,failures,wake`,
      )
      .get(now + 90000, source, plan.grant, now, now);
    if (!lease) return;
    const signal = AbortSignal.any([stop, AbortSignal.timeout(75000)]);
    const check = () => {
      signal.throwIfAborted();
      const current = watchConsumer(consumer.id, source);
      if (
        !eventCenterEnabled() ||
        !current ||
        !validSelectors(consumer.id, plan.target ?? plan.resource) ||
        current.revision !== consumer.revision ||
        current.state !== 'active' ||
        !db()
          .prepare('SELECT 1 FROM event_watches WHERE source=? AND generation=? AND lease_until>?')
          .get(source, lease.generation, Date.now())
      )
        throw new Error('Expired watch');
    };
    let error = 'degraded';
    try {
      const { openEventReader, CapabilityGap } = await import('../connectors/eventTransport.js');
      const previous = lease.cursor ? (JSON.parse(String(lease.cursor)) as Cursor) : undefined;
      let snapshot: Snapshot;
      try {
        const call = await openEventReader(ctx, account, definition.actions(plan.scope), check, signal);
        snapshot = await definition.read(plan.scope, call, previous?.watermark);
      } catch (e) {
        if (e instanceof CapabilityGap) error = 'unsupported';
        throw e;
      }
      if (plan.pinnedRepo && !snapshot.identity.startsWith(plan.pinnedRepo + '#'))
        throw new Error('Repository changed');
      const page = delta(snapshot, plan, previous);
      write((conn) => {
        check();
        // Registration only lives inside this synchronous transaction. No global account catalog.
        const release = registerConnectedSource(
          source,
          {
            id: definition.id,
            type: definition.type,
            version: definition.version,
            resource: plan.resource,
            schema: factSchema,
            canRead: () => !signal.aborted,
          },
          plan.grant,
        );
        try {
          const ready = active(source).filter((c) => c.ready);
          admitPage(
            source,
            plan.grant,
            page.items.filter((item) => ready.some((c) => matchesScope(c.plan, item.payload, c.id))),
          );
        } finally {
          release();
        }
        const time = Date.now();
        conn
          .prepare(
            `UPDATE event_watches SET cursor=?,last_success=?,last_event=COALESCE(?,last_event),
          lease_until=0,due=CASE WHEN wake=? THEN ? ELSE 0 END,error=NULL,failures=0 WHERE source=? AND generation=?`,
          )
          .run(
            page.cursor,
            time,
            page.items.length ? time : null,
            lease.wake,
            time + cadence,
            source,
            lease.generation,
          );
        // Consumers joining an existing watch must not receive its previous backlog.
        for (const item of active(source)) {
          conn
            .prepare(
              'UPDATE subscription_watch_bindings SET ready=1,started_at=COALESCE(started_at,?) WHERE subscription_id=? AND source=?',
            )
            .run(time, item.id, source);
          subscriptionsChangedAfterCommit(item.ctx.conversationId);
        }
      });
    } catch (err) {
      if (stop.aborted) return;
      log.warn(
        {
          errorType: err instanceof Error ? err.name : 'unknown',
          source,
          errorCode: error,
          failures: Number(lease.failures) + 1,
          phase: 'poll',
        },
        'Connector watch poll failed',
      );
      write((conn) => {
        const delay = cadence * 2 ** Math.min(5, Number(lease.failures));
        if (
          conn
            .prepare(
              `UPDATE event_watches SET lease_until=0,due=?,error=?,failures=failures+1 WHERE source=? AND generation=?`,
            )
            .run(Date.now() + delay, error, source, lease.generation).changes
        )
          for (const item of active(source)) subscriptionsChangedAfterCommit(item.ctx.conversationId);
      });
    }
  }
}
