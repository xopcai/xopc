import { randomUUID } from 'node:crypto';

import type { EventSubscription, EventSubscriptionView } from '@xopcai/gateway-contract';
import { z } from 'zod';

import { getSqliteDatabase as db, runSqliteWriteTransaction as write } from '../storage/sqlite/transaction.js';
import { subscriptionsChangedAfterCommit } from './changes.js';
import { availableSources, eventCenterEnabled, shadowMode, sourceGrant, sources, readable } from './registry.js';

const selector = z.strictObject({ source: z.string().min(1), type: z.string().min(1) });
export const specSchema = z
  .strictObject({
    discovery: z
      .strictObject({ autoResume: z.boolean().default(false), allowCreate: z.boolean().default(false) })
      .optional(),
    resource: z.string().trim().min(1).max(256),
    requiresDelivery: z.boolean().default(false),
    purpose: z.string().trim().min(1).max(500),
    selectors: z.array(selector).min(1).max(10),
    mode: z.enum(['collect', 'immediate', 'latest', 'digest']).default('collect'),
    digestAt: z
      .string()
      .regex(/^([01]\d|2[0-3]):[0-5]\d$/)
      .optional(),
    timezone: z.string().min(1).max(100).optional(),
    notification: z.enum(['always', 'on_change', 'history_only']).default('on_change'),
  })
  .refine((value) => !value.requiresDelivery || value.notification === 'always', 'Required delivery needs always');
const reference = z.strictObject({ id: z.uuid(), revision: z.number().int().positive() });
export const actionSchema = z.union([
  reference.extend({ action: z.enum(['activate', 'pause', 'resume', 'cancel']) }),
  reference.extend({ action: z.literal('remove'), selector }),
  reference.extend({ action: z.literal('retry'), batchId: z.uuid() }),
  reference.extend({ action: z.literal('reevaluate'), batchId: z.uuid(), requestId: z.uuid() }),
  z.strictObject({ action: z.literal('cancelMany'), targets: z.array(reference).min(1).max(50) }),
]);

export function target(key: string) {
  if (!eventCenterEnabled()) throw new Error('Disabled');
  const row = db()
    .prepare(
      `SELECT active_transcript_id AS transcript, agent_id AS agent FROM sessions
    WHERE conversation_id=? AND source_channel='webchat' AND project_id IS NULL
    AND NOT EXISTS(SELECT 1 FROM session_config cfg WHERE cfg.conversation_id=sessions.conversation_id AND cfg.user_context_mode='temporary')
    AND status IN ('active','pinned') AND hidden_from_session_list=0 AND parent_conversation_id IS NULL`,
    )
    .get(key) as { transcript: string; agent: string } | undefined;
  if (!row) throw new Error('Unavailable conversation');
  return row;
}

export function selectorsFor(id: string) {
  return db()
    .prepare('SELECT source,event_type AS type,grant_id AS auth FROM subscription_selectors WHERE subscription_id=?')
    .all(id) as { source: string; type: string; auth: string }[];
}

export function validSelectors(id: string, resource: string) {
  const values = selectorsFor(id);
  return (
    values.length > 0 &&
    values.every(
      (s) =>
        sourceGrant(s.source, s.type) === s.auth &&
        (s.source === 'tasks' || readable(s.source, resource)) &&
        (s.source !== 'tasks' ||
          !!db().prepare('SELECT 1 FROM tasks WHERE task_id=? AND project_id IS NULL').get(resource)),
    )
  );
}

export function propose(key: string, raw: unknown, preview = false) {
  const spec = specSchema.parse(raw);
  if (spec.mode === 'digest') {
    if (!spec.timezone || !spec.digestAt) throw new Error('Digest time and timezone required');
    new Intl.DateTimeFormat('en', { timeZone: spec.timezone }).format();
  }
  if (
    spec.mode === 'latest' &&
    (spec.selectors.length !== 1 || !sources.get(spec.selectors[0].source)?.spec.snapshotOrderField)
  ) {
    throw new Error('Latest requires a single ordered snapshot source');
  }
  return write((conn) => {
    const { transcript, agent } = target(key);
    const id = randomUUID();
    conn
      .prepare(
        `INSERT INTO conversation_subscriptions
      (id,conversation_id,transcript_id,agent_id,purpose,resource,mode,notification,state,created_at,requires_delivery,digest_at,timezone)
      VALUES (?,?,?,?,?,?,?,?,'draft',?,?,?,?)`,
      )
      .run(
        id,
        key,
        transcript,
        agent,
        spec.purpose,
        spec.resource,
        spec.mode,
        spec.notification,
        Date.now(),
        Number(spec.requiresDelivery),
        spec.digestAt ?? null,
        spec.timezone ?? null,
      );
    if (spec.discovery)
      conn
        .prepare('UPDATE conversation_subscriptions SET discovery=? WHERE id=?')
        .run(JSON.stringify(spec.discovery), id);
    for (const s of spec.selectors) {
      const grant = sourceGrant(s.source, s.type);
      if (!grant) throw new Error('Source unavailable');
      conn.prepare('INSERT INTO subscription_selectors VALUES (?,?,?,?)').run(id, s.source, s.type, grant);
    }
    if (!validSelectors(id, spec.resource)) throw new Error('Resource unavailable');
    if (preview) conn.prepare('DELETE FROM conversation_subscriptions WHERE id=?').run(id);
    if (!preview) subscriptionsChangedAfterCommit(key);
    return { ...spec, ...(preview ? { preview } : { id, revision: 1, state: 'draft' }) };
  });
}

export function change(key: string, raw: unknown): void {
  const input = actionSchema.parse(raw);
  write((conn) => {
    if (input.action === 'cancelMany') {
      for (const ref of input.targets) change(key, { ...ref, action: 'cancel' });
      return;
    }
    const { transcript, agent } = target(key);
    const row = conn
      .prepare(
        `SELECT * FROM conversation_subscriptions WHERE id=? AND conversation_id=?
      AND transcript_id=? AND agent_id=?`,
      )
      .get(input.id, key, transcript, agent);
    if (!row) throw new Error('Unavailable subscription');
    if (row.state === 'cancelled' && input.action === 'cancel') return;
    if (row.state === 'active' && input.action === 'activate' && input.revision === 1 && row.revision === 2) return;
    if (row.revision !== input.revision || row.state === 'cancelled') throw new Error('Conflict');
    subscriptionsChangedAfterCommit(key);
    let next: string;
    switch (input.action) {
      case 'activate':
        if (row.state !== 'draft' || Number(row.created_at) + 900000 < Date.now()) throw new Error('Expired');
        next = 'active';
        break;
      case 'resume':
        if (row.state !== 'paused') throw new Error('Conflict');
        next = 'active';
        break;
      case 'pause':
        if (row.state !== 'active') throw new Error('Conflict');
        next = 'paused';
        break;
      case 'remove':
        if (
          row.state !== 'active' ||
          !conn
            .prepare('DELETE FROM subscription_selectors WHERE subscription_id=? AND source=? AND event_type=?')
            .run(input.id, input.selector.source, input.selector.type).changes
        )
          throw new Error('Conflict');
        next = selectorsFor(input.id).length ? 'active' : 'cancelled';
        break;
      case 'reevaluate': {
        const batch = conn
          .prepare(
            `SELECT * FROM subscription_batches WHERE id=? AND subscription_id=? AND revision=?
          AND state IN ('silent','published','inbox','recorded','answered') AND original_batch IS NULL`,
          )
          .get(input.batchId, input.id, input.revision);
        if (
          !batch ||
          row.state !== 'active' ||
          !validSelectors(input.id, String(row.resource)) ||
          conn
            .prepare(
              `SELECT 1 FROM subscription_deliveries d LEFT JOIN automation_events e ON d.event_id=e.event_id
            WHERE d.batch_id=? AND e.event_id IS NULL`,
            )
            .get(input.batchId)
        )
          throw new Error('Expired evaluation');
        const now = Date.now();
        conn
          .prepare(
            `INSERT INTO subscription_batches(id,subscription_id,revision,partition_id,original_batch,opened,due,state)
          VALUES (?,?,?,?,?,?,?,'retry') ON CONFLICT(id) DO NOTHING`,
          )
          .run(input.requestId, input.id, input.revision, batch.partition_id, batch.id, now, now);
        return;
      }
      case 'retry':
        if (
          row.state !== 'active' ||
          !validSelectors(input.id, String(row.resource)) ||
          !conn
            .prepare(
              `UPDATE subscription_batches SET state='retry',attempt=0,due=?,error=NULL
          WHERE id=? AND subscription_id=? AND revision=? AND state='failed'`,
            )
            .run(Date.now(), input.batchId, input.id, input.revision).changes
        )
          throw new Error('Conflict');
        return;
      default:
        next = 'cancelled';
    }
    if (next === 'active' && !validSelectors(input.id, String(row.resource))) throw new Error('Expired grant');
    conn
      .prepare('UPDATE conversation_subscriptions SET state=?,revision=revision+1,pending_action=NULL WHERE id=?')
      .run(next, input.id);
  });
}

export const requestSchema = reference.extend({ action: z.enum(['pause', 'resume', 'cancel']) });
export function requestChange(key: string, raw: unknown) {
  const input = requestSchema.parse(raw);
  return write((conn) => {
    const session = target(key);
    subscriptionsChangedAfterCommit(key);
    if (
      !conn
        .prepare(
          `UPDATE conversation_subscriptions SET pending_action=? WHERE id=? AND revision=?
      AND conversation_id=? AND agent_id=? AND transcript_id=? AND state IN ('active','paused')`,
        )
        .run(input.action, input.id, input.revision, key, session.agent, session.transcript).changes
    )
      throw new Error('Conflict');
    return { ...input, requiresConfirmation: true };
  });
}

export function view(key: string): EventSubscriptionView {
  const { transcript, agent } = target(key);
  const rows = db()
    .prepare(
      `SELECT id,purpose,resource,discovery,CASE WHEN state='draft' THEN created_at+900000 END AS draftExpiresAt,parent_id AS parentId,single_event AS singleEvent,mode,digest_at AS digestAt,timezone,notification,state,revision,pending_action AS pendingAction,requires_delivery AS requiresDelivery FROM conversation_subscriptions
    WHERE conversation_id=? AND transcript_id=? AND agent_id=? AND state!='cancelled'
    AND (state!='draft' OR created_at>=?) ORDER BY created_at DESC`,
    )
    .all(key, transcript, agent, Date.now() - 900000) as unknown as EventSubscription[];
  const subscriptions = rows.map((row) => ({
    ...row,
    discovery: row.discovery ? JSON.parse(String(row.discovery)) : undefined,
    requiresDelivery: Boolean(row.requiresDelivery),
    ...(row.pendingAction ? { pendingAction: row.pendingAction } : { pendingAction: undefined }),
    unavailable: !validSelectors(row.id, row.resource),
    selectors: selectorsFor(row.id).map(({ source, type }) => ({ source, type })),
  }));
  const recent = db()
    .prepare(
      `SELECT b.id,b.subscription_id AS subscriptionId,CASE WHEN d.state='stale' THEN 'stale' ELSE b.state END AS state,b.error,
    (SELECT reason FROM subscription_run_items i WHERE i.batch_id=b.id LIMIT 1) AS reason,CASE WHEN d.state='stale' THEN NULL ELSE p.body END AS text
    FROM subscription_batches b JOIN conversation_subscriptions s ON b.subscription_id=s.id
    LEFT JOIN subscription_drafts d ON d.batch_id=b.id
    LEFT JOIN subscription_publications p ON p.batch_id=b.id AND b.state IN ('published','waiting_user','inbox','recorded','answered')
    WHERE s.conversation_id=? AND s.transcript_id=? AND s.agent_id=? AND s.state='active' AND s.revision=b.revision
    ORDER BY b.opened DESC LIMIT 20`,
    )
    .all(key, transcript, agent) as EventSubscriptionView['recent'];
  return {
    shadow: shadowMode(),
    subscriptions,
    sources: availableSources(),
    recent: recent.filter((item) =>
      subscriptions.some((s) => s.id === item.subscriptionId && validSelectors(s.id, s.resource)),
    ),
  };
}

export function history(key: string, id?: string, partition?: string): Record<string, unknown>[] {
  const { transcript, agent } = target(key);
  const rows = db()
    .prepare(
      `SELECT i.event_id AS eventId,i.decision,i.reason,i.completed,i.batch_id AS receiptId,s.id AS subscriptionId,s.resource,
    e.source,e.event_type AS type,e.occurred_at_ms AS occurredAtMs,i.evidence AS refs,
    CASE WHEN b.state IN ('published','waiting_user','answered') THEN p.entry_id END AS resultId
    FROM subscription_run_items i JOIN subscription_batches b ON i.batch_id=b.id
    JOIN conversation_subscriptions s ON b.subscription_id=s.id
    LEFT JOIN automation_events e ON e.event_id=i.event_id
    LEFT JOIN subscription_publications p ON p.batch_id=b.id
    LEFT JOIN subscription_drafts d ON d.batch_id=b.id
    WHERE s.conversation_id=? AND s.transcript_id=? AND s.agent_id=? AND s.state='active'
    AND (d.state IS NULL OR d.state!='stale')
    AND s.revision=b.revision AND i.completed>? AND b.state IN ('silent','published','inbox','recorded','waiting_user','answered')
    AND (? IS NULL OR s.id=?) AND (? IS NULL OR b.partition_id=?)
    ORDER BY i.completed DESC LIMIT 20`,
    )
    .all(
      key,
      transcript,
      agent,
      Date.now() - 30 * 86400000,
      id ?? null,
      id ?? null,
      partition ?? null,
      partition ?? null,
    );
  return rows
    .filter((row) => validSelectors(String(row.subscriptionId), String(row.resource)))
    .map(({ refs, ...row }) => ({ ...row, evidenceRefs: JSON.parse(String(refs)) as string[] }));
}
