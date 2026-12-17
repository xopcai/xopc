import { randomUUID } from 'node:crypto';
import { z } from 'zod';

import { ManagedComposioClient } from '../connectors/composio-managed-client.js';
import { getSqliteDatabase as db, runSqliteWriteTransaction as write } from '../storage/sqlite/transaction.js';
import { createLogger } from '../utils/logger.js';
import { watchConsumer } from './connected.js';
import { validSelectors } from './subscriptions.js';
import { eventCenterEnabled } from './registry.js';

const log = createLogger('ManagedWatches');

type Client = Pick<ManagedComposioClient, 'privateTrigger'>;
const identity = z.object({
  version: z.literal(1),
  key: z.uuid(),
  accountId: z.string(),
  channel: z.string(),
  slug: z.literal('SLACK_CHANNEL_MESSAGE_RECEIVED'),
});
const stream = identity.extend({
  triggerId: z.string().min(1),
  expires: z.number().int(),
  gap: z.boolean(),
  nextCursor: z.number().int().nonnegative(),
  items: z.array(z.object({ sequence: z.number().int().positive(), delivery: z.string().min(1) })).max(100),
});

export async function verifyManaged(accountId: string, channel: string, client: Client = new ManagedComposioClient()) {
  const key = randomUUID();
  const result = identity
    .extend({ supported: z.literal(true) })
    .parse(await client.privateTrigger({ key, channel, accountId, action: 'describe' }));
  if (result.key !== key || result.channel !== channel || result.accountId !== accountId)
    throw new Error('Unverified managed trigger');
}

function demand(source: string) {
  if (!eventCenterEnabled()) return;
  for (const row of db()
    .prepare(
      `SELECT b.subscription_id FROM subscription_watch_bindings b JOIN conversation_subscriptions s
    ON s.id=b.subscription_id WHERE b.source=? AND s.state='active' AND b.ready=1 AND s.single_event IS NULL
    AND NOT EXISTS(SELECT 1 FROM subscription_exclusions WHERE parent_id=s.id) AND json_extract(b.plan,'$.managedChannel') IS NOT NULL`,
    )
    .all(source)) {
    const c = watchConsumer(String(row.subscription_id), source);
    if (c?.plan.managedChannel && validSelectors(c.id, c.plan.target ?? c.plan.resource))
      return { accountId: c.account.connection.providerConnectionId, channel: c.plan.managedChannel };
  }
}
export class ManagedWatchSupervisor {
  private offset = 0;
  private busy = new Set<string>();
  private stopped = false;
  constructor(private client?: Client) {}
  stop() {
    this.stopped = true;
  }
  sync() {
    this.stopped = false;
    const sources = db()
      .prepare(
        `SELECT source FROM event_trigger_leases
      UNION SELECT source FROM subscription_watch_bindings WHERE ready=1 AND json_extract(plan,'$.managedChannel') IS NOT NULL`,
      )
      .all();
    for (let i = 0; i < sources.length && this.busy.size < 8; i++) {
      const { source } = sources[this.offset % sources.length];
      this.offset = (this.offset + 1) % sources.length;
      const id = String(source);
      if (this.busy.has(id)) continue;
      this.busy.add(id);
      void this.step(id)
        .catch((err) => log.warn({ err, source: id, phase: 'managed_sync' }, 'Managed watch step failed'))
        .finally(() => this.busy.delete(id));
    }
  }
  async step(source: string) {
    const wanted = demand(source);
    let row = db().prepare('SELECT * FROM event_trigger_leases WHERE source=?').get(source);
    if (!row && wanted) {
      db()
        .prepare(
          'INSERT OR IGNORE INTO event_trigger_leases(source,watch_key,account,channel,expires) VALUES (?,?,?,?,?)',
        )
        .run(source, randomUUID(), wanted.accountId, wanted.channel, Date.now() + 900000);
      row = db().prepare('SELECT * FROM event_trigger_leases WHERE source=?').get(source);
    }
    if (!row) return;
    const now = Date.now();
    const {
      watch_key: key,
      account: accountId,
      channel,
      cursor,
    } = row as unknown as { watch_key: string; account: string; channel: string; cursor: number };
    const close =
      !wanted ||
      wanted.accountId !== accountId ||
      wanted.channel !== channel ||
      row.state === 'closing' ||
      (!!row.expires && Number(row.expires) <= now);
    if (Number(row.due) > now && (!close || row.state === 'closing')) return;
    const action = close
      ? 'release'
      : !row.trigger_id
        ? 'ensure'
        : Number(row.expires) < now + 240000
          ? 'renew'
          : 'read';
    const client = (this.client ??= new ManagedComposioClient());
    try {
      const result = await client.privateTrigger({ action, key, accountId, channel, after: cursor });
      if (this.stopped) return;
      const envelope = identity.parse(result);
      if (envelope.key !== key || envelope.accountId !== accountId || envelope.channel !== channel)
        throw new Error('Wrong stream');
      if (close) {
        const released = identity
          .extend({ released: z.literal(true), triggerId: z.string().min(1).optional() })
          .parse(result);
        if (row.trigger_id && released.triggerId && row.trigger_id !== released.triggerId)
          throw new Error('Wrong trigger');
        const triggerId = row.trigger_id ?? released.triggerId;
        write((conn) => {
          conn.prepare('DELETE FROM event_trigger_retired WHERE until_ms<=?').run(Date.now());
          if (triggerId)
            conn
              .prepare('INSERT OR REPLACE INTO event_trigger_retired VALUES(?,?)')
              .run(triggerId, Date.now() + 30 * 86400000);
          conn.prepare('DELETE FROM event_trigger_leases WHERE watch_key=?').run(key);
        });
        return;
      }
      const page = stream.parse(result);
      if (page.expires <= Date.now() || (row.trigger_id && page.triggerId !== row.trigger_id))
        throw new Error('Expired trigger');
      let sequence = cursor;
      for (const item of page.items) {
        if (item.sequence <= sequence) throw new Error('Unordered trigger page');
        sequence = item.sequence;
      }
      if (page.nextCursor !== sequence && !(page.gap && !page.items.length && page.nextCursor > sequence))
        throw new Error('Invalid cursor');
      write((conn) => {
        const valid = demand(source);
        if (!valid || valid.channel !== channel || valid.accountId !== accountId) {
          conn
            .prepare("UPDATE event_trigger_leases SET state='closing',trigger_id=?,due=0 WHERE watch_key=?")
            .run(page.triggerId, key);
          return;
        }
        const wake = page.gap || page.items.length > 0;
        if (
          !conn
            .prepare(
              `UPDATE event_trigger_leases SET trigger_id=?,expires=?,cursor=?,state='live',gap=MAX(gap,?),due=?
         WHERE watch_key=? AND cursor=?`,
            )
            .run(page.triggerId, page.expires, page.nextCursor, Number(page.gap), Date.now() + 10000, key, cursor)
            .changes
        )
          return;
        // The durable wake counter and stream cursor must commit together, even during a concurrent read.
        if (wake) conn.prepare('UPDATE event_watches SET due=0,wake=wake+1 WHERE source=?').run(source);
      });
    } catch (err) {
      if (!this.stopped) {
        log.warn(
          { errorType: err instanceof Error ? err.name : 'unknown', source, action, close, phase: 'managed_step' },
          'Managed trigger lease step failed',
        );
        db()
          .prepare('UPDATE event_trigger_leases SET state=?,due=? WHERE watch_key=?')
          .run(close ? 'closing' : 'degraded', Date.now() + 30000, key);
      }
    }
  }
}
