import { createHash } from 'node:crypto';

import { ingestAutomationEvent } from '../automations/events/event-repository.js';
import { getSqliteDatabase as db, runSqliteWriteTransaction as write } from '../storage/sqlite/transaction.js';
import { createLogger } from '../utils/logger.js';
import { eventCenterEnabled, readable, sources, type SourceChange } from './registry.js';
import { privateSessionEligibilitySql } from './sessionEligibility.js';

const log = createLogger('EventSources');
const hash = (data: unknown) =>
  createHash('sha256')
    .update(
      JSON.stringify(data, (_key, value) =>
        value && typeof value === 'object' && !Array.isArray(value)
          ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
          : value,
      ),
    )
    .digest('hex');

export function watched(source: string, grant: string, resource?: string) {
  return (
    eventCenterEnabled() &&
    sources.get(source)?.grant === grant &&
    db()
      .prepare(
        `SELECT DISTINCT COALESCE(json_extract(b.plan,'$.resource'),s.resource) AS resource FROM subscription_selectors x
    LEFT JOIN subscription_watch_bindings b ON b.subscription_id=x.subscription_id AND b.source=x.source
    JOIN conversation_subscriptions s ON s.id=x.subscription_id JOIN sessions c ON c.conversation_id=s.conversation_id
    WHERE x.source=? AND x.grant_id=? AND s.state='active' AND s.single_event IS NULL
      AND NOT EXISTS(SELECT 1 FROM subscription_exclusions ex WHERE ex.parent_id=s.id)
      AND (? IS NULL OR NOT EXISTS(SELECT 1 FROM subscription_restore_baselines l WHERE l.subscription_id=s.id AND l.source=x.source))
      AND c.active_transcript_id=s.transcript_id
      AND c.project_id IS s.project_id
      AND ${privateSessionEligibilitySql('c')}
      AND c.agent_id=s.agent_id AND (? IS NULL OR COALESCE(json_extract(b.plan,'$.resource'),s.resource)=?)`,
      )
      .all(source, grant, resource ?? null, resource ?? null, resource ?? null)
      .some((r) => readable(source, String(r.resource)))
  );
}

export function admitPage(source: string, grant: string, items: SourceChange[], cursor?: string) {
  write((conn) => {
    const registration = sources.get(source);
    if (!registration || registration.grant !== grant || !Array.isArray(items) || items.length > 500)
      throw new Error('Invalid source page');
    if (!watched(source, grant)) return;
    const { spec } = registration;
    for (const item of items) {
      if (
        (item.occurredAtMs !== undefined && (!Number.isSafeInteger(item.occurredAtMs) || item.occurredAtMs < 0)) ||
        (item.partition !== undefined && typeof item.partition !== 'string') ||
        Object.keys(item).some(
          (k) => !['nativeId', 'type', 'version', 'resource', 'partition', 'occurredAtMs', 'payload'].includes(k),
        )
      )
        throw new Error('Invalid event envelope');
      if (!item.nativeId?.trim() || !item.resource?.trim()) throw new Error('Missing event identity');
      if (
        (item.version !== undefined && item.version !== spec.version) ||
        (item.type !== undefined && item.type !== spec.type)
      ) {
        throw new Error('Undeclared event contract');
      }
      if (!watched(source, grant, item.resource)) continue;
      const partition = item.partition ?? '';
      const payload = spec.schema.parse(item.payload) as Record<string, unknown>;
      const digest = hash([spec.type, spec.version, item.resource, payload]);
      const id = hash([source, grant, partition, item.nativeId]);
      const old = conn
        .prepare('SELECT digest FROM event_receipts WHERE source=? AND grant_id=? AND partition_id=? AND native_id=?')
        .get(source, grant, partition, item.nativeId);
      if (old) {
        if (old.digest !== digest) throw new Error('Conflicting event identity');
        continue;
      }
      conn
        .prepare('INSERT INTO event_receipts VALUES (?,?,?,?,?,?)')
        .run(source, grant, partition, item.nativeId, digest, id);
      ingestAutomationEvent(
        {
          id,
          source,
          type: spec.type,
          schemaVersion: spec.version,
          occurredAtMs: item.occurredAtMs,
          trust: 'connector',
          subject: { kind: 'resource', id: item.resource },
          payload,
        },
        { subscriptionPartition: partition, subscriptionOnly: true },
      );
    }
    if (cursor !== undefined && typeof cursor !== 'string') throw new Error('Invalid source cursor');
    if (cursor !== undefined)
      conn.prepare('INSERT OR REPLACE INTO event_source_cursors VALUES (?,?)').run(`${source}:${grant}`, cursor);
  });
}

/** A single watch per registered account instance, shared by all local subscriptions. */
export class SourceCoordinator {
  private active = new Map<
    string,
    { abort: AbortController; registration: unknown; grant: string; reading: boolean; due: number }
  >();

  stop() {
    for (const watcher of this.active.values()) watcher.abort.abort();
    this.active.clear();
  }

  sync() {
    for (const [source, watcher] of this.active) {
      if (sources.get(source) !== watcher.registration || !watched(source, watcher.grant)) {
        this.active.delete(source);
        watcher.abort.abort();
      }
    }
    for (const [source, { spec, grant }] of sources) {
      if (source.startsWith('connected:')) continue;
      if (!watched(source, grant)) continue;
      let state = this.active.get(source);
      if (!state) {
        const abort = new AbortController();
        const registration = sources.get(source);
        state = { abort, registration, grant, reading: false, due: 0 };
        try {
          spec.watch?.((item) => {
            if (!abort.signal.aborted && sources.get(source) === registration) admitPage(source, grant, [item]);
          }, abort.signal);
        } catch (err) {
          abort.abort();
          log.warn(
            { errorType: err instanceof Error ? err.name : 'unknown', source, phase: 'watch_start' },
            'Event watch start failed',
          );
          continue;
        }
        this.active.set(source, state);
      }
      if (spec.read && !state.reading && Date.now() >= state.due) {
        const { signal } = state.abort;
        const registration = state.registration;
        const cursor = db()
          .prepare('SELECT cursor FROM event_source_cursors WHERE source=?')
          .get(`${source}:${grant}`)?.cursor;
        const baselines = db()
          .prepare('SELECT subscription_id,revision FROM subscription_restore_baselines WHERE source=?')
          .all(source);
        state.reading = true;
        const read = spec.read;
        void Promise.resolve()
          .then(() => read(typeof cursor === 'string' ? cursor : undefined, signal))
          .then((page) => {
            if (signal.aborted || sources.get(source) !== registration || !watched(source, grant)) return;
            write((conn) => {
              admitPage(source, grant, page.items, page.cursor);
              for (const baseline of baselines)
                conn
                  .prepare(
                    'DELETE FROM subscription_restore_baselines WHERE subscription_id=? AND source=? AND revision=?',
                  )
                  .run(baseline.subscription_id, source, baseline.revision);
            });
          })
          .catch((err) => {
            log.warn(
              { errorType: err instanceof Error ? err.name : 'unknown', source, phase: 'read_page' },
              'Event page not committed',
            );
          })
          .finally(() => {
            state.reading = false;
            state.due = Date.now() + 15000;
          });
      }
    }
  }
}
