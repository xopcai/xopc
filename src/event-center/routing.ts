import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';

import { computeNextScheduleRunAtMs } from '../automations/domain/schedule.js';
import type { AutomationEventEnvelope } from '../automations/domain/types.js';
import { routeAssociation } from './associations.js';
import { covers, validSelectors } from './subscriptions.js';
import { watchConsumer } from './connected.js';
import { subscriptionsChangedAfterCommit, wakeDeliveryAfterCommit } from './changes.js';
import { eventCenterEnabled, shadowMode, sourceGrant, sources } from './registry.js';
import { privateSessionEligibilitySql } from './sessionEligibility.js';

/** Called inside admission, only for authoritative producers. Never route targeted automation inputs. */
export function routeFact(db: DatabaseSync, event: AutomationEventEnvelope, partition: string) {
  if (!eventCenterEnabled() || !event.subject) return;
  const grant = sourceGrant(event.source, event.type);
  if (!grant) return;
  let taskProjectId: string | null | undefined;
  if (event.source === 'tasks') {
    if (event.trust !== 'system' || event.subject.kind !== 'task' || event.schemaVersion !== 1) return;
    const rawProjectId = event.payload.projectId;
    if (rawProjectId === undefined || rawProjectId === null) taskProjectId = null;
    else if (typeof rawProjectId === 'string' && rawProjectId.length > 0) taskProjectId = rawProjectId;
    else return;
  } else if (
    event.trust !== 'connector' ||
    event.subject.kind !== 'resource' ||
    sources.get(event.source)?.spec.version !== event.schemaVersion
  )
    return;
  const now = event.ingestedAtMs;
  const rows = db
    .prepare(
      `SELECT t.cwd,s.id,s.resource,s.conversation_id,s.revision,s.mode,s.digest_at,s.timezone,s.discovery,s.purpose,s.agent_id,s.project_id,s.parent_id FROM subscription_selectors x
    LEFT JOIN subscription_watch_bindings b ON b.subscription_id=x.subscription_id AND b.source=x.source
    JOIN conversation_subscriptions s ON s.id=x.subscription_id JOIN sessions c ON c.conversation_id=s.conversation_id JOIN transcripts t ON t.transcript_id=c.active_transcript_id
    WHERE x.source=? AND x.event_type=? AND x.grant_id=? AND COALESCE(json_extract(b.plan,'$.resource'),s.resource)=? AND s.state='active'
    AND NOT EXISTS (SELECT 1 FROM subscription_restore_baselines l WHERE l.subscription_id=s.id AND l.source=x.source)
    AND c.active_transcript_id=s.transcript_id AND c.agent_id=s.agent_id AND c.project_id IS s.project_id AND s.single_event IS NULL
    AND ${privateSessionEligibilitySql('c')}`,
    )
    .all(event.source, event.type, grant, event.subject.id);
  for (const row of rows) {
    if (event.source === 'tasks') {
      if ((row.project_id ?? null) !== taskProjectId || !validSelectors(String(row.id), String(row.resource))) continue;
    }
    if (event.source.startsWith('connected:')) {
      const consumer = watchConsumer(String(row.id), event.source);
      if (!consumer?.ready || consumer.plan.verificationOnly || !validSelectors(String(row.id), String(row.resource)))
        continue;
      if (!routeAssociation(consumer.plan, String(row.id), consumer.revision, event.id, event.payload)) continue;
    }
    const bucket = event.source.startsWith('connected:') ? String(row.resource) : partition;
    if (row.discovery) {
      if (
        shadowMode() ||
        rows.some(
          (d) =>
            !d.discovery &&
            (!event.source.startsWith('connected:') || watchConsumer(String(d.id), event.source)?.ready) &&
            row.resource === d.resource &&
            covers(String(row.id), String(d.id)) &&
            validSelectors(String(d.id), String(row.resource)) &&
            d.cwd === row.cwd &&
            (d.project_id ?? null) === (row.project_id ?? null) &&
            d.purpose === row.purpose &&
            d.agent_id === row.agent_id,
        )
      )
        continue;
      if (db.prepare('SELECT 1 FROM subscription_exclusions WHERE parent_id=?').get(row.id)) continue;
      const result = db
        .prepare(
          `INSERT OR IGNORE INTO subscription_choices(id,parent_id,revision,event_id,partition_id,received) VALUES(?,?,?,?,?,?)`,
        )
        .run(randomUUID(), row.id, row.revision, event.id, bucket, now);
      if (result.changes) {
        subscriptionsChangedAfterCommit(String(row.conversation_id));
        wakeDeliveryAfterCommit();
      }
      continue;
    }
    enqueue(db, String(row.id), event.id, bucket, now, event.source, event.payload);
  }
}

export function enqueue(
  db: DatabaseSync,
  id: string,
  eventId: string,
  partition: string,
  now: number,
  source: string,
  payload: Record<string, unknown>,
) {
  const row = db.prepare("SELECT * FROM conversation_subscriptions WHERE id=? AND state='active'").get(id);
  if (!row) throw new Error('Invalid subscription');

  if (db.prepare('SELECT 1 FROM subscription_deliveries WHERE subscription_id=? AND event_id=?').get(row.id, eventId))
    return;
  subscriptionsChangedAfterCommit(String(row.conversation_id));
  const state = shadowMode() ? 'shadow' : 'open';
  const collecting = row.mode !== 'immediate';
  if (state === 'open' && !collecting) wakeDeliveryAfterCommit();
  let due = now + (collecting ? 15000 : 0);
  let order: number | null = null;
  if (row.mode === 'digest') {
    const [hour, minute] = String(row.digest_at).split(':');
    const end = computeNextScheduleRunAtMs(
      { kind: 'cron', expr: `${minute} ${hour} * * *`, tz: String(row.timezone) },
      now,
    );
    if (!end) throw new Error('Invalid digest window');
    due = end;
  }
  if (row.mode === 'latest') {
    const field = sources.get(source)?.spec.snapshotOrderField;
    const value = field && payload[field];
    if (typeof value !== 'number' || !Number.isSafeInteger(value)) throw new Error('Snapshot sequence required');
    order = value;
  }
  const open =
    collecting &&
    db
      .prepare(
        `SELECT id,opened FROM subscription_batches WHERE
      subscription_id=? AND revision=? AND partition_id=? AND state=? AND due>?
      AND (?=0 OR (SELECT count(*) FROM subscription_deliveries WHERE batch_id=subscription_batches.id)<12)
      ORDER BY opened DESC LIMIT 1`,
      )
      .get(row.id, row.revision, partition, state, now, Number(source.startsWith('connected:')));
  const batch = open ? String(open.id) : randomUUID();
  if (open) {
    if (row.mode !== 'digest')
      db.prepare('UPDATE subscription_batches SET due=? WHERE id=?').run(
        Math.min(now + 15000, Number(open.opened) + 90000),
        batch,
      );
  } else {
    db.prepare(
      `INSERT INTO subscription_batches (id,subscription_id,revision,partition_id,opened,due,state)
        VALUES (?,?,?,?,?,?,?)`,
    ).run(batch, row.id, row.revision, partition, now, due, state);
  }
  db.prepare(
    'INSERT INTO subscription_deliveries(batch_id,subscription_id,event_id,native_order) VALUES (?,?,?,?)',
  ).run(batch, row.id, eventId, order);
  if (order !== null) {
    const latest = db
      .prepare(
        `SELECT d.event_id FROM subscription_deliveries d JOIN subscription_batches b ON b.id=d.batch_id
        WHERE d.subscription_id=? AND b.partition_id=? AND b.revision=? AND (b.state='shadow')=?
        ORDER BY d.native_order DESC,d.rowid LIMIT 1`,
      )
      .get(row.id, partition, row.revision, Number(shadowMode()))!;
    db.prepare('UPDATE subscription_deliveries SET superseded_by=? WHERE batch_id=? AND event_id!=?').run(
      latest.event_id,
      batch,
      latest.event_id,
    );
    if (!db.prepare('SELECT 1 FROM subscription_deliveries WHERE batch_id=? AND superseded_by IS NULL').get(batch)) {
      db.prepare("UPDATE subscription_batches SET state='superseded' WHERE id=?").run(batch);
    }
  }
}
