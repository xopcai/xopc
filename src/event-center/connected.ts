import { getComposioBackend } from '../connectors/composio-backends.js';
import { z } from 'zod';

import {
  accountRef,
  eventAccounts,
  fingerprint,
  resolveEventAccount,
  type EventContext,
} from '../connectors/eventAccess.js';
import { connectorScope, type Scope } from '../connectors/eventSources/contracts.js';
import { definitions } from '../connectors/eventSources/index.js';
import { getSqliteDatabase as db } from '../storage/sqlite/transaction.js';
import { privateSessionEligibilitySql } from './sessionEligibility.js';

export const connectedSelector = z.strictObject({
  definition: z.string().max(100),
  type: z.string().max(100),
  accountRef: z.string().max(160).optional(),
  scope: connectorScope,
  transport: z.enum(['poll', 'managed']).optional(),
});
export type WatchPlan = {
  verificationOnly?: boolean;
  target?: string;
  requiresLink?: boolean;
  selfMention?: string;
  pinnedRepo?: string;
  follow?: {
    repository: string;
    maxTargets: number;
    expires: number;
    grant: string;
    label: string;
    changes: string[];
    repositoryId?: string;
  };
  managedChannel?: string;
  definition: string;
  version: number;
  type: string;
  resource: string;
  scope: Scope;
  grant: string;
  source: string;
  label: string;
  actions: string[];
  agent: string;
};
export function connectedSources(ctx: EventContext) {
  return [...definitions.values()].map((def) => {
    const accounts = eventAccounts(ctx, def.toolkit);
    return {
      source: def.id,
      type: def.type,
      version: def.version,
      pull: true,
      push: false,
      ordered: false,
      connectorId: 'composio-' + def.toolkit,
      example: def.example,
      accounts: accounts.map((a) => ({
        accountRef: accountRef(ctx, a.grant),
        label: a.label,
        managed: !!def.managedChannel && getComposioBackend(a.backendId)?.mode === 'managed',
      })),
      ...(!accounts.length
        ? {
            recovery:
              'Check read permissions or find an exact candidate via tool_search, use xopc_require_connection and refresh event_sources on resume.',
          }
        : {}),
    };
  });
}
export function planWatch(ctx: EventContext, selector: z.infer<typeof connectedSelector>): WatchPlan {
  const definition = definitions.get(selector.definition);
  if (!definition || selector.type !== definition.type) throw new Error('Unsupported event type');
  const { scope, resource } = definition.normalize(selector.scope);
  const { label, grant, backendId } = resolveEventAccount(ctx, definition.toolkit, selector.accountRef);
  const managedChannel = selector.transport === 'managed' ? definition.managedChannel?.(scope) : undefined;
  if (selector.transport === 'managed' && (!managedChannel || getComposioBackend(backendId)?.mode !== 'managed'))
    throw new Error('Managed scope unavailable');
  const actions = definition.actions(scope).map((action) => action.id);
  const source = 'connected:' + fingerprint(definition.id, definition.version, definition.type, grant, scope, actions);
  return {
    managedChannel,
    definition: definition.id,
    type: definition.type,
    version: definition.version,
    resource,
    scope,
    label,
    grant,
    actions,
    source,
    agent: ctx.agent,
  };
}
export function watchAccess(ctx: EventContext, plan: WatchPlan) {
  const definition = definitions.get(plan.definition);
  if (!definition || definition.version !== plan.version || definition.type !== plan.type || ctx.agent !== plan.agent)
    return;
  const account = eventAccounts(ctx, definition.toolkit).find((a) => a.grant === plan.grant);
  if (!account || fingerprint(definition.actions(plan.scope).map((x) => x.id)) !== fingerprint(plan.actions)) return;
  return { definition, account };
}
export function watchConsumer(
  id: string,
  source: string,
):
  | (NonNullable<ReturnType<typeof watchAccess>> & {
      ctx: EventContext;
      plan: WatchPlan;
      id: string;
      revision: number;
      state: unknown;
      ready: boolean;
    })
  | undefined {
  const row = db()
    .prepare(
      `SELECT s.conversation_id AS conversationId,s.agent_id AS agent,s.transcript_id AS transcript,
    c.project_id AS projectId,s.resource,s.revision,s.state,b.plan,b.ready FROM subscription_watch_bindings b
    JOIN conversation_subscriptions s ON b.subscription_id=s.id JOIN sessions c ON s.conversation_id=c.conversation_id
    WHERE s.id=? AND b.source=? AND c.active_transcript_id=s.transcript_id AND c.agent_id=s.agent_id
    AND c.project_id IS s.project_id
    AND ${privateSessionEligibilitySql('c')}`,
    )
    .get(id, source);
  if (!row) return;
  const plan = JSON.parse(String(row.plan)) as WatchPlan;
  const ctx = {
    conversationId: String(row.conversationId),
    agent: String(row.agent),
    transcript: String(row.transcript),
    projectId: row.projectId == null ? null : String(row.projectId),
  };
  if (plan.source !== source || row.resource !== (plan.target ?? plan.resource)) return;
  if (
    plan.follow &&
    (plan.follow.expires <= Date.now() || !eventAccounts(ctx, 'github').some((a) => a.grant === plan.follow?.grant))
  )
    return;
  const parent = db()
    .prepare(
      `SELECT p.id,p.state FROM conversation_subscriptions s JOIN conversation_subscriptions p ON p.id=s.parent_id
  WHERE s.id=?`,
    )
    .get(id);
  if (parent && (parent.state !== 'active' || !watchConsumer(String(parent.id), source))) return;
  const origin = db()
    .prepare(
      `SELECT o.expires,r.id,r.state FROM subscription_origins o
    JOIN conversation_subscriptions r ON r.id=o.origin JOIN conversation_subscriptions s ON s.id=?
    WHERE o.id=s.id OR o.id=s.parent_id`,
    )
    .get(id);
  if (
    origin &&
    (origin.state !== 'active' ||
      Number(origin.expires) <= Date.now() ||
      !watchConsumer(
        String(origin.id),
        String(
          db().prepare('SELECT source FROM subscription_watch_bindings WHERE subscription_id=?').get(origin.id)?.source,
        ),
      ))
  )
    return;
  const access = watchAccess(ctx, plan);
  if (!access) return;
  return { ...access, ctx, plan, id, revision: Number(row.revision), state: row.state, ready: Boolean(row.ready) };
}
export function saveWatch(id: string, plan: WatchPlan, digest: string) {
  db()
    .prepare('INSERT INTO event_watches(source,grant_id) VALUES (?,?) ON CONFLICT DO NOTHING')
    .run(plan.source, plan.grant);
  db()
    .prepare('INSERT INTO subscription_watch_bindings(subscription_id,source,plan,digest) VALUES(?,?,?,?)')
    .run(id, plan.source, JSON.stringify(plan), digest);
}
export function canDetachWatch(plan: WatchPlan, bindings: readonly Record<string, unknown>[]) {
  return (
    !!plan.target &&
    plan.target !== plan.resource &&
    bindings.some((b) => {
      const other = JSON.parse(String(b.plan)) as WatchPlan;
      return other.source !== plan.source && !other.verificationOnly;
    })
  );
}
export function watchView(id: string, unavailable: boolean) {
  const rows = db()
    .prepare(
      `SELECT b.plan,b.digest,b.ready,b.started_at,w.last_success,w.error,t.state AS transport,t.gap,
    (SELECT MAX(e.ingested_at_ms) FROM subscription_batches batch
      JOIN subscription_deliveries d ON d.batch_id=batch.id
      JOIN automation_events e ON e.event_id=d.event_id
      WHERE batch.subscription_id=b.subscription_id AND e.source=b.source) AS last_event FROM subscription_watch_bindings b
    JOIN event_watches w ON b.source=w.source LEFT JOIN event_trigger_leases t ON t.source=w.source WHERE b.subscription_id=? ORDER BY b.rowid`,
    )
    .all(id);
  if (!rows.length) return {};
  const derived = !!db().prepare('SELECT 1 FROM subscription_origins WHERE id=?').get(id);
  const watches = rows.map((row) => {
    const plan = JSON.parse(String(row.plan)) as WatchPlan;
    return {
      transport: plan.managedChannel ? String(row.transport ?? 'pending') : 'poll',
      verificationOnly: plan.verificationOnly || (derived && !plan.requiresLink),
      gap: !!plan.managedChannel && Boolean(row.gap),
      startedAt: row.ready ? Number(row.started_at) || undefined : undefined,
      selector: { source: plan.source, type: plan.type },
      removable: !derived && canDetachWatch(plan, rows),
      requiresLink: plan.requiresLink,
      selfMention: plan.selfMention,
      follow: plan.follow
        ? {
            repository: plan.follow.repository,
            expires: plan.follow.expires,
            maxTargets: plan.follow.maxTargets,
            label: plan.follow.label,
            changes: plan.follow.changes,
            limited: !!db()
              .prepare("SELECT 1 FROM subscription_match_candidates WHERE origin=? AND state='limit'")
              .get(id),
            blocked: !!db()
              .prepare("SELECT 1 FROM subscription_match_candidates WHERE origin=? AND state='blocked'")
              .get(id),
          }
        : undefined,
      definition: plan.definition,
      label: plan.label,
      scope: plan.scope,
      actions: plan.actions,
      status:
        unavailable && !watchConsumer(id, plan.source)
          ? 'needs_auth'
          : row.error
            ? String(row.error)
            : row.ready
              ? 'live'
              : plan.verificationOnly || (derived && !plan.requiresLink)
                ? 'on_demand'
                : 'pending',
      lastSuccess: row.ready ? Number(row.last_success) || undefined : undefined,
      lastEvent: Number(row.last_event) || undefined,
    };
  });
  return { planDigest: String(rows[0].digest), watch: watches[0], watches };
}
