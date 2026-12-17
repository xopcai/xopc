import { z } from 'zod';

import { resolveEventAccount } from '../connectors/eventAccess.js';
import { definitions } from '../connectors/eventSources/index.js';
import { runSqliteWriteTransaction as write } from '../storage/sqlite/transaction.js';
import { followupScopes } from './followupCapabilities.js';
import { change, checkConnectedPlan, connectedSpecSchema, persist, target, view } from './subscriptions.js';

const reference = { id: z.uuid(), revision: z.number().int().positive() };
const migrate = z.strictObject({
  ...reference,
  action: z.literal('migrate'),
  accounts: z.partialRecord(z.enum(['slack', 'github', 'gmail']), z.string().max(160)).optional(),
});
const rollback = z.strictObject({ ...reference, action: z.literal('rollbackMigration') });

export async function proposeMigration(key: string, raw: unknown) {
  const input = migrate.parse(raw);
  const ctx = { conversationId: key, ...target(key) };
  const previous = () => {
    const old = view(key).subscriptions.find((s) => s.id === input.id && s.revision === input.revision);
    if (!old?.canMigrate || old.unavailable || old.pendingAction) throw new Error('Stale migration');
    return old;
  };
  const old = previous();
  const scopes = old.selectors.map((s) => followupScopes.get(s.source)!);
  const verifyOnly = !!scopes[0]?.url && !scopes.some((s) => s.kind === 'github');
  if (verifyOnly) scopes.push({ ...scopes[0], kind: 'github' });
  const selectors = scopes.map((scope) => {
    const toolkit = scope.kind;
    const accountRef = input.accounts?.[toolkit];
    const identity = resolveEventAccount(ctx, toolkit, accountRef).connection.identity;
    const definition = toolkit === 'github' ? 'github.pull' : toolkit === 'gmail' ? 'gmail.thread' : 'slack.channel';
    const common = { definition, type: definitions.get(definition)!.type, accountRef };
    if (toolkit === 'github' && String(identity.username).toLowerCase() === scope.login?.toLowerCase())
      return { ...common, scope: { url: scope.url, changes: ['head', 'review_comment'] } };
    if (
      toolkit === 'slack' &&
      scope.slack &&
      identity.workspaceId === scope.slack.team &&
      identity.userId === scope.slack.owner
    )
      return { ...common, scope: { channelId: scope.slack.channel } };
    if (toolkit === 'gmail' && scope.mail && String(identity.email).toLowerCase() === scope.mail.address.toLowerCase())
      return { ...common, scope: { threadId: scope.mail.thread } };
    throw new Error('Account mismatch');
  });
  const { purpose, notification, mode, digestAt, timezone, requiresDelivery, discovery } = old;
  const spec = connectedSpecSchema.parse({
    version: 2,
    selectors,
    purpose,
    notification,
    mode,
    requiresDelivery,
    discovery,
    digestAt: digestAt ?? undefined,
    timezone: timezone ?? undefined,
    target: scopes[0].url ? { kind: 'pull_request', url: scopes[0].url } : undefined,
  });
  const plans = await checkConnectedPlan(key, spec);
  if (verifyOnly) plans.find((p) => p.definition === 'github.pull')!.verificationOnly = true;
  if (
    scopes[0].repositoryId &&
    plans.find((p) => p.definition === 'github.pull')?.pinnedRepo !== String(scopes[0].repositoryId)
  )
    throw new Error('Repository mismatch');
  return write((conn) => {
    previous();
    const lookup = conn.prepare(`SELECT s.id FROM subscription_migrations m
      JOIN conversation_subscriptions s ON s.id=m.draft
      JOIN subscription_watch_bindings b ON b.subscription_id=s.id
      WHERE m.previous=? AND m.revision=? AND m.phase='preview' AND s.state='draft'
      AND s.created_at>=? AND b.digest=? LIMIT 1`);
    const draft = persist(key, spec, false, plans, (digest) => {
      const match = lookup.get(input.id, input.revision, Date.now() - 900000, digest);
      return match ? String(match.id) : undefined;
    });
    if (!('id' in draft) || typeof draft.id !== 'string') throw new Error('Missing draft');
    conn
      .prepare(
        'INSERT INTO subscription_migrations(draft,previous,revision) VALUES(?,?,?) ON CONFLICT(draft) DO NOTHING',
      )
      .run(draft.id, input.id, input.revision);
    return draft;
  });
}

export function rollbackMigration(key: string, raw: unknown) {
  const input = rollback.parse(raw);
  write((conn) => {
    const row = conn
      .prepare("SELECT previous,revision FROM subscription_migrations WHERE draft=? AND phase='switched'")
      .get(input.id);
    if (!row) throw new Error('Inactive migration');
    change(key, { action: 'cancel', id: input.id, revision: input.revision });
    change(key, { action: 'resume', id: row.previous, revision: Number(row.revision) + 1 });
  });
}
