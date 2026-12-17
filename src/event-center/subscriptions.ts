import { randomUUID } from 'node:crypto';

import type { EventSubscription, EventSubscriptionView } from '@xopcai/gateway-contract';
import { z } from 'zod';

import { associate, followScope, pullTarget, verifyAssociation } from './associations.js';
import { fingerprint } from '../connectors/eventAccess.js';
import {
  canDetachWatch,
  connectedSelector,
  connectedSources,
  planWatch,
  saveWatch,
  watchAccess,
  watchConsumer,
  watchView,
  type WatchPlan,
} from './connected.js';
import {
  getSqliteDatabase as db,
  runSqliteSavepoint,
  runSqliteWriteTransaction as write,
} from '../storage/sqlite/transaction.js';
import { followupScopes } from './followupCapabilities.js';
import { subscriptionsChangedAfterCommit, wakeDeliveryAfterCommit } from './changes.js';
import { availableSources, eventCenterEnabled, shadowMode, sourceGrant, sources, readable } from './registry.js';
import { privateSessionEligibilitySql } from './sessionEligibility.js';

const selector = z.strictObject({ source: z.string().min(1), type: z.string().min(1) });
const baseSpec = z.strictObject({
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
});
export const connectedSpecSchema = baseSpec.omit({ resource: true, selectors: true }).extend({
  version: z.literal(2),
  selectors: z.array(connectedSelector).min(1).max(10),
  target: pullTarget.optional(),
  follow: followScope.optional(),
});
export const specSchema = baseSpec.refine(
  (value) => !value.requiresDelivery || value.notification === 'always',
  'Required delivery needs always',
);
const reference = z.strictObject({ id: z.uuid(), revision: z.number().int().positive() });
export const actionSchema = z.union([
  reference.extend({ action: z.enum(['activate', 'pause', 'resume', 'cancel']), planDigest: z.string().optional() }),
  reference.extend({ action: z.literal('remove'), selector }),
  reference.extend({ action: z.literal('retry'), batchId: z.uuid() }),
  reference.extend({ action: z.literal('reevaluate'), batchId: z.uuid(), requestId: z.uuid() }),
  z.strictObject({ action: z.literal('cancelMany'), targets: z.array(reference).min(1).max(50) }),
]);

export function target(key: string) {
  if (!eventCenterEnabled()) throw new Error('Disabled');
  const row = db()
    .prepare(
      `SELECT active_transcript_id AS transcript, agent_id AS agent, project_id AS projectId FROM sessions
    WHERE conversation_id=? AND ${privateSessionEligibilitySql('sessions')}`,
    )
    .get(key) as { transcript: string; agent: string; projectId: string | null } | undefined;
  if (!row) throw new Error('Unavailable conversation');
  return row;
}

export function selectorsFor(id: string) {
  return db()
    .prepare('SELECT source,event_type AS type,grant_id AS auth FROM subscription_selectors WHERE subscription_id=?')
    .all(id) as { source: string; type: string; auth: string }[];
}

function validWatch(id: string, resource: string, selector: ReturnType<typeof selectorsFor>[number]) {
  const consumer = watchConsumer(id, selector.source);
  return (
    consumer?.plan.grant === selector.auth &&
    consumer.plan.type === selector.type &&
    (consumer.plan.target ?? consumer.plan.resource) === resource
  );
}

export function covers(rule: string, direct: string) {
  return (
    !db()
      .prepare(
        `SELECT source,event_type,grant_id FROM subscription_selectors WHERE subscription_id=?
 EXCEPT SELECT source,event_type,grant_id FROM subscription_selectors WHERE subscription_id=?`,
      )
      .get(rule, direct) &&
    !db()
      .prepare(
        `SELECT 1 FROM subscription_watch_bindings r LEFT JOIN subscription_watch_bindings d
    ON d.source=r.source AND d.subscription_id=? WHERE r.subscription_id=? AND (d.plan IS NULL
    OR json_extract(d.plan,'$.pinnedRepo') IS NOT json_extract(r.plan,'$.pinnedRepo')
    OR json_extract(d.plan,'$.verificationOnly') IS NOT json_extract(r.plan,'$.verificationOnly'))`,
      )
      .get(direct, rule)
  );
}

export function validSelectors(id: string, resource: string) {
  const scope = db()
    .prepare(
      `SELECT s.project_id AS projectId FROM conversation_subscriptions s
    JOIN sessions c ON c.conversation_id=s.conversation_id
    WHERE s.id=? AND c.project_id IS s.project_id`,
    )
    .get(id) as { projectId: string | null } | undefined;
  if (!scope) return false;
  const values = selectorsFor(id);
  return (
    values.length > 0 &&
    values.every((s) =>
      s.source.startsWith('connected:')
        ? validWatch(id, resource, s)
        : sourceGrant(s.source, s.type) === s.auth &&
          (s.source === 'tasks' || readable(s.source, resource)) &&
          (s.source !== 'tasks' ||
            !!db().prepare('SELECT 1 FROM tasks WHERE task_id=? AND project_id IS ?').get(resource, scope.projectId)),
    )
  );
}

export function propose(key: string, raw: unknown, preview = false) {
  if (raw && typeof raw === 'object' && 'version' in raw) {
    const input = connectedSpecSchema.parse(raw);
    if (input.target || input.follow || input.selectors.length !== 1) throw new Error('Use checked proposal');
    return persist(key, input, preview, [planWatch({ conversationId: key, ...target(key) }, input.selectors[0])]);
  }
  return persist(key, raw, preview);
}

export function sessionSources(key: string) {
  return [...availableSources(), ...connectedSources({ conversationId: key, ...target(key) })];
}

export async function proposeChecked(key: string, raw: unknown, preview = false) {
  if (!raw || typeof raw !== 'object' || !('version' in raw)) return propose(key, raw, preview);
  const input = connectedSpecSchema.parse(raw);
  const plan = await checkConnectedPlan(key, input);
  return persist(key, input, preview, plan);
}

export async function checkConnectedPlan(key: string, input: z.infer<typeof connectedSpecSchema>) {
  const ctx = { conversationId: key, ...target(key) };
  if (input.follow && !input.discovery) throw new Error('Historical discovery consent required');
  const plans = associate(
    ctx,
    input.selectors.map((s) => planWatch(ctx, s)),
    input.target,
    input.follow,
  );
  for (const plan of plans) await checkWatchAccess(key, plan);
  const latest = target(key);
  if (latest.transcript !== ctx.transcript || latest.agent !== ctx.agent || latest.projectId !== ctx.projectId)
    throw new Error('Conversation changed');
  return plans;
}

async function checkWatchAccess(key: string, plan: WatchPlan) {
  const ctx = { conversationId: key, ...target(key) };
  const access = watchAccess(ctx, plan);
  if (!access) throw new Error('Authorization expired');
  if (plan.managedChannel)
    await (
      await import('./managed.js')
    ).verifyManaged(access.account.connection.providerConnectionId, plan.managedChannel);
  const { openEventReader } = await import('../connectors/eventTransport.js');
  const signal = AbortSignal.timeout(30000);
  const check = () => {
    signal.throwIfAborted();
    const latest = target(key);
    if (
      latest.transcript !== ctx.transcript ||
      latest.agent !== ctx.agent ||
      latest.projectId !== ctx.projectId ||
      !watchAccess(ctx, plan)
    )
      throw new Error('Stale subscription');
  };
  await openEventReader(ctx, access.account, access.definition.actions(plan.scope), check, signal);
  await verifyAssociation(ctx, plan, check, signal);
  check();
  return plan;
}

export function persist(
  key: string,
  raw: unknown,
  preview: boolean,
  plans?: WatchPlan[],
  reuseDraft?: (digest: string) => string | undefined,
) {
  if (plans) {
    const {
      version: _version,
      selectors: _selectors,
      target: _target,
      follow: _follow,
      ...options
    } = connectedSpecSchema.parse(raw);
    raw = {
      ...options,
      resource: plans[0].target ?? plans[0].resource,
      selectors: plans.map((p) => ({ source: p.source, type: p.type })),
    };
  }
  const spec = specSchema.parse(raw);
  if (!plans && spec.selectors.some((s) => s.source.startsWith('connected:'))) throw new Error('Use version 2');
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
    const build = () => {
      const { transcript, agent, projectId } = target(key);
      const digest = fingerprint(key, transcript, agent, projectId, plans, spec);
      const existing = !preview && reuseDraft?.(digest);
      if (existing) {
        if (!validSelectors(existing, spec.resource)) throw new Error('Expired grant');
        return { ...spec, ...watchView(existing, false), id: existing, revision: 1, state: 'draft' as const };
      }
      const id = randomUUID();
      conn
        .prepare(
          `INSERT INTO conversation_subscriptions
        (id,conversation_id,transcript_id,agent_id,project_id,purpose,resource,mode,notification,state,created_at,requires_delivery,digest_at,timezone)
        VALUES (?,?,?,?,?,?,?,?,?,'draft',?,?,?,?)`,
        )
        .run(
          id,
          key,
          transcript,
          agent,
          projectId,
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
      for (const plan of plans ?? []) saveWatch(id, plan, digest);
      for (const s of spec.selectors) {
        const grant = plans?.find((p) => p.source === s.source)?.grant ?? sourceGrant(s.source, s.type);
        if (!grant) throw new Error('Source unavailable');
        conn.prepare('INSERT INTO subscription_selectors VALUES (?,?,?,?)').run(id, s.source, s.type, grant);
      }
      if (!validSelectors(id, spec.resource)) throw new Error('Resource unavailable');
      const details = plans ? watchView(id, false) : {};
      if (preview) {
        previewResult = { ...spec, ...details, preview: true as const };
        throw PREVIEW_ROLLBACK;
      }
      subscriptionsChangedAfterCommit(key);
      return { ...spec, ...details, id, revision: 1, state: 'draft' as const };
    };
    let previewResult: (typeof spec & ReturnType<typeof watchView> & { preview: true }) | undefined;
    if (!preview) return build();
    try {
      return runSqliteSavepoint(conn, build);
    } catch (error) {
      if (error === PREVIEW_ROLLBACK && previewResult) return previewResult;
      throw error;
    }
  });
}

const PREVIEW_ROLLBACK = Symbol('event-subscription-preview-rollback');

/** Check remote capabilities outside the mutation transaction, then fence the revision again in change. */
export async function changeChecked(key: string, raw: unknown) {
  const input = actionSchema.parse(raw);
  if (input.action === 'activate' || input.action === 'resume') {
    const { agent, transcript, projectId } = target(key);
    const bindings = db()
      .prepare(
        `SELECT b.plan,b.digest FROM subscription_watch_bindings b
      JOIN conversation_subscriptions s ON b.subscription_id=s.id WHERE s.id=? AND s.conversation_id=?
      AND s.agent_id=? AND s.transcript_id=? AND s.project_id IS ? AND s.revision=? AND s.state=?
      AND (s.state!='draft' OR s.created_at>=?)`,
      )
      .all(
        input.id,
        key,
        agent,
        transcript,
        projectId,
        input.revision,
        input.action === 'activate' ? 'draft' : 'paused',
        Date.now() - 900000,
      );
    for (const binding of bindings) {
      if (binding.digest !== input.planDigest) throw new Error('Plan changed');
      await checkWatchAccess(key, JSON.parse(String(binding.plan)) as WatchPlan);
    }
  }
  change(key, input);
}

export function change(key: string, raw: unknown): void {
  const input = actionSchema.parse(raw);
  write((conn) => {
    if (input.action === 'cancelMany') {
      for (const ref of input.targets) change(key, { ...ref, action: 'cancel' });
      return;
    }
    const { transcript, agent, projectId } = target(key);
    const row = conn
      .prepare(
        `SELECT * FROM conversation_subscriptions WHERE id=? AND conversation_id=?
      AND transcript_id=? AND agent_id=? AND project_id IS ?`,
      )
      .get(input.id, key, transcript, agent, projectId);
    if (!row) throw new Error('Unavailable subscription');
    const bindings = conn
      .prepare('SELECT source,digest,plan FROM subscription_watch_bindings WHERE subscription_id=?')
      .all(input.id);
    const binding = bindings[0];
    if (binding && (input.action === 'activate' || input.action === 'resume') && binding.digest !== input.planDigest)
      throw new Error('Plan changed');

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
        if (binding) {
          const removed = bindings.find((b) => b.source === input.selector.source);
          if (
            !removed ||
            !['active', 'paused'].includes(String(row.state)) ||
            row.parent_id ||
            row.single_event ||
            bindings.length < 2 ||
            conn.prepare('SELECT 1 FROM subscription_origins WHERE id=?').get(input.id)
          )
            throw new Error('Scope cannot be detached');
          const plan = JSON.parse(String(removed.plan)) as WatchPlan;
          if (!canDetachWatch(plan, bindings) || plan.type !== input.selector.type)
            throw new Error('Cannot remove the target verifier');
          conn
            .prepare('DELETE FROM subscription_selectors WHERE subscription_id=? AND source=?')
            .run(input.id, removed.source);
          conn
            .prepare('DELETE FROM subscription_watch_bindings WHERE subscription_id=? AND source=?')
            .run(input.id, removed.source);
          const digest = fingerprint(binding.digest, input.id, input.revision, removed.source);
          conn.prepare('UPDATE subscription_watch_bindings SET digest=? WHERE subscription_id=?').run(digest, input.id);
          next = 'paused';
          break;
        }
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
        wakeDeliveryAfterCommit();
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
        wakeDeliveryAfterCommit();
        return;
      default:
        next = 'cancelled';
    }
    if (input.action === 'activate') {
      const m = conn.prepare("SELECT * FROM subscription_migrations WHERE draft=? AND phase='preview'").get(input.id);
      if (m) {
        const old = conn
          .prepare(
            `SELECT resource FROM conversation_subscriptions s WHERE id=? AND pending_action IS NULL
          AND NOT EXISTS(SELECT 1 FROM subscription_batches b JOIN event_reply_approvals a ON a.batch_id=b.id
           WHERE b.subscription_id IN (SELECT id FROM conversation_subscriptions WHERE id=s.id OR parent_id=s.id) AND a.state IN ('prepared','sending','unknown'))`,
          )
          .get(m.previous);
        if (!old || !validSelectors(String(m.previous), String(old.resource))) throw new Error('Stale migration');
        change(key, { id: m.previous, revision: m.revision, action: 'pause' });
        conn.prepare("UPDATE subscription_migrations SET phase='switched' WHERE draft=?").run(input.id);
      }
    }
    if (
      input.action === 'resume' &&
      conn.prepare("SELECT 1 FROM subscription_migrations WHERE previous=? AND phase='switched'").get(input.id)
    )
      throw new Error('Rollback required');
    if (input.action === 'cancel' && !row.single_event) {
      // Explicit opt-out survives pausing the originating rule and rebinding the target.
      conn
        .prepare(
          `INSERT INTO subscription_exclusions(parent_id,reason)
        SELECT id,'declined' FROM subscription_origins WHERE id=? OR id=?
        ON CONFLICT(parent_id) DO UPDATE SET reason='declined'`,
        )
        .run(input.id, row.parent_id);
    }
    if (next === 'cancelled')
      conn.prepare("UPDATE subscription_migrations SET phase='closed' WHERE draft=?").run(input.id);
    if (input.action === 'resume') {
      // A shared legacy cursor may still include facts already processed by the replacement.
      // Fence only the restored consumer until a full post-rollback read commits.
      if (conn.prepare("SELECT 1 FROM subscription_migrations WHERE previous=? AND phase='closed'").get(input.id)) {
        for (const selector of selectorsFor(input.id)) {
          if (sources.get(selector.source)?.spec.read)
            conn
              .prepare('INSERT OR REPLACE INTO subscription_restore_baselines VALUES(?,?,?)')
              .run(input.id, selector.source, input.revision + 1);
        }
      }
      conn
        .prepare(
          `DELETE FROM subscription_origins WHERE origin=? AND id IN
        (SELECT id FROM conversation_subscriptions WHERE state='cancelled') AND NOT EXISTS
        (SELECT 1 FROM subscription_exclusions WHERE parent_id=subscription_origins.id AND reason='declined')`,
        )
        .run(input.id);
    }
    if (next === 'cancelled')
      conn.prepare('DELETE FROM subscription_watch_bindings WHERE subscription_id=?').run(input.id);
    else
      conn
        .prepare('UPDATE subscription_watch_bindings SET ready=0,started_at=NULL WHERE subscription_id=?')
        .run(input.id);
    for (const binding of bindings) {
      conn
        .prepare(
          `UPDATE event_watches SET generation=generation+1,lease_until=0,due=0
        WHERE source=?`,
        )
        .run(binding.source);
    }
    if (next === 'active' && !validSelectors(input.id, String(row.resource))) throw new Error('Expired grant');
    conn
      .prepare('UPDATE conversation_subscriptions SET state=?,revision=revision+1,pending_action=NULL WHERE id=?')
      .run(next, input.id);
    for (const binding of bindings)
      if (next !== 'active') {
        conn
          .prepare(
            `UPDATE event_watches SET cursor=NULL,last_success=NULL,last_event=NULL,error=NULL,failures=0
        WHERE source=? AND NOT EXISTS(SELECT 1 FROM subscription_watch_bindings b JOIN conversation_subscriptions s
        ON b.subscription_id=s.id WHERE b.source=event_watches.source AND s.state='active')`,
          )
          .run(binding.source);
        conn
          .prepare(
            'DELETE FROM event_watches WHERE source=? AND NOT EXISTS (SELECT 1 FROM subscription_watch_bindings WHERE source=?)',
          )
          .run(binding.source, binding.source);
      }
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
      AND conversation_id=? AND agent_id=? AND transcript_id=? AND project_id IS ? AND state IN ('active','paused')`,
        )
        .run(input.action, input.id, input.revision, key, session.agent, session.transcript, session.projectId).changes
    )
      throw new Error('Conflict');
    return { ...input, requiresConfirmation: true };
  });
}

export function view(key: string): EventSubscriptionView {
  const { transcript, agent, projectId } = target(key);
  const rows = db()
    .prepare(
      `SELECT id,purpose,resource,discovery,CASE WHEN state='draft' THEN created_at+900000 END AS draftExpiresAt,parent_id AS parentId,single_event AS singleEvent,mode,digest_at AS digestAt,timezone,notification,state,revision,pending_action AS pendingAction,requires_delivery AS requiresDelivery FROM conversation_subscriptions
    WHERE conversation_id=? AND transcript_id=? AND agent_id=? AND project_id IS ? AND state!='cancelled'
    AND (state!='draft' OR created_at>=?) ORDER BY created_at DESC`,
    )
    .all(key, transcript, agent, projectId, Date.now() - 900000) as unknown as EventSubscription[];
  const subscriptions = rows.map((row) => {
    const unavailable = !validSelectors(row.id, row.resource);
    const scopes = selectorsFor(row.id).map((s) => followupScopes.get(s.source));
    const needsPull = !!scopes[0]?.url && !scopes.some((s) => s?.kind === 'github');
    const migration = db().prepare('SELECT phase FROM subscription_migrations WHERE draft=?').get(row.id);
    const replaced = db()
      .prepare("SELECT 1 FROM subscription_migrations WHERE previous=? AND phase='switched'")
      .get(row.id);

    return {
      ...row,
      discovery: row.discovery ? JSON.parse(String(row.discovery)) : undefined,
      requiresDelivery: Boolean(row.requiresDelivery),
      ...(row.pendingAction ? { pendingAction: row.pendingAction } : { pendingAction: undefined }),
      derived: !!db().prepare('SELECT 1 FROM subscription_origins WHERE id=?').get(row.id),
      migrationAccounts: [
        ...(needsPull ? [{ toolkit: 'github', definition: 'github.pull' }] : []),
        ...scopes.flatMap((s) =>
          s
            ? [
                {
                  toolkit: s.kind,
                  definition:
                    s.kind === 'slack' ? 'slack.channel' : s.kind === 'github' ? 'github.pull' : 'gmail.thread',
                },
              ]
            : [],
        ),
      ],
      canMigrate:
        row.state === 'active' &&
        !row.parentId &&
        !row.singleEvent &&
        !unavailable &&
        scopes.length > 0 &&
        scopes.every((s) => s?.resource === row.resource),
      migration: migration?.phase as EventSubscription['migration'],
      replaced: !!replaced,
      ...watchView(row.id, unavailable),
      unavailable,
      selectors: selectorsFor(row.id).map(({ source, type }) => ({ source, type })),
    };
  });
  const recent = db()
    .prepare(
      `SELECT b.id,b.subscription_id AS subscriptionId,CASE WHEN d.state='stale' THEN 'stale' ELSE b.state END AS state,b.error,
    (SELECT reason FROM subscription_run_items i WHERE i.batch_id=b.id LIMIT 1) AS reason,CASE WHEN d.state='stale' THEN NULL ELSE p.body END AS text
    FROM subscription_batches b JOIN conversation_subscriptions s ON b.subscription_id=s.id
    LEFT JOIN subscription_drafts d ON d.batch_id=b.id
    LEFT JOIN subscription_publications p ON p.batch_id=b.id AND b.state IN ('published','waiting_user','inbox','recorded','answered')
    WHERE s.conversation_id=? AND s.transcript_id=? AND s.agent_id=? AND s.project_id IS ? AND s.state='active' AND s.revision=b.revision
    ORDER BY b.opened DESC LIMIT 20`,
    )
    .all(key, transcript, agent, projectId) as EventSubscriptionView['recent'];
  return {
    shadow: shadowMode(),
    subscriptions,
    sources: sessionSources(key),
    recent: recent.filter((item) =>
      subscriptions.some((s) => s.id === item.subscriptionId && validSelectors(s.id, s.resource)),
    ),
  };
}

export function history(key: string, id?: string, partition?: string): Record<string, unknown>[] {
  const { transcript, agent, projectId } = target(key);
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
    WHERE s.conversation_id=? AND s.transcript_id=? AND s.agent_id=? AND s.project_id IS ? AND s.state='active'
    AND (d.state IS NULL OR d.state!='stale')
    AND s.revision=b.revision AND i.completed>? AND b.state IN ('silent','published','inbox','recorded','waiting_user','answered')
    AND (? IS NULL OR s.id=?) AND (? IS NULL OR b.partition_id=?)
    ORDER BY i.completed DESC LIMIT 20`,
    )
    .all(
      key,
      transcript,
      agent,
      projectId,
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
