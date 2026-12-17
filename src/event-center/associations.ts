import { randomUUID } from 'node:crypto';
import { z } from 'zod';

import {
  accountRef,
  eventAccounts,
  fingerprint,
  resolveEventAccount,
  type EventContext,
} from '../connectors/eventAccess.js';
import { object, identifier } from '../connectors/eventSources/contracts.js';
import { github } from '../connectors/eventSources/github.js';
import { getSqliteDatabase as db, runSqliteWriteTransaction as write } from '../storage/sqlite/transaction.js';
import { subscriptionsChangedAfterCommit } from './changes.js';
import { planWatch, saveWatch, watchConsumer, type WatchPlan } from './connected.js';
import { links, locator, unquoted } from './resourceLinks.js';
import { eventCenterEnabled, shadowMode } from './registry.js';

export const pullTarget = z.strictObject({ kind: z.literal('pull_request'), url: z.string().url().max(256) });
export const followScope = z.strictObject({
  repository: z
    .string()
    .regex(/^[\w-]+\/[\w.-]+$/)
    .max(140),
  accountRef: z.string().max(160).optional(),
  maxTargets: z.number().int().min(1).max(50),
  expires: z.number().int().positive(),
  changes: z
    .array(z.enum(['head', 'review_comment']))
    .min(1)
    .max(2),
});
type Follow = z.infer<typeof followScope>;

export function associate(ctx: EventContext, plans: WatchPlan[], target?: z.infer<typeof pullTarget>, follow?: Follow) {
  if (new Set(plans.map((p) => p.source)).size !== plans.length) throw new Error('Duplicate scope');
  if (follow) {
    const plan = plans[0];
    if (
      target ||
      plans.length !== 1 ||
      plan.definition !== 'slack.channel' ||
      follow.expires <= Date.now() ||
      follow.expires > Date.now() + 90 * 86400000
    )
      throw new Error('Use one channel, a repository and an expiry within 90 days');
    const { grant, label } = resolveEventAccount(ctx, 'github', follow.accountRef);
    const { repository, maxTargets, expires, changes } = follow;
    if (['.', '..'].includes(repository.split('/')[1])) throw new Error('Invalid repository');
    plan.follow = { grant, label, repository: repository.toLowerCase(), maxTargets, expires, changes };
  }
  if (plans.length > 1 || target) {
    const pulls = plans.filter((p) => p.definition === github.id);
    if (!target || pulls.length !== 1 || locator(target.url) !== pulls[0].resource)
      throw new Error('A matching authorized PR is required');
    for (const p of plans) {
      p.target = pulls[0].resource;
      if (p.definition.startsWith('slack.')) p.requiresLink = true;
    }
  }
  for (const p of plans.filter((p) => p.definition === 'slack.channel' && (p.follow || p.requiresLink))) {
    const user = eventAccounts(ctx, 'slack').find((a) => a.grant === p.grant)?.connection.identity.userId;
    if (typeof user !== 'string' || !/^U[A-Z0-9]+$/.test(user)) throw new Error('A verified Slack user is required');
    p.selfMention = user;
  }
  return plans;
}

export async function verifyAssociation(ctx: EventContext, plan: WatchPlan, check: () => void, signal: AbortSignal) {
  const follow = plan.follow;
  if (!follow && !(plan.definition === github.id && (plan.target || plan.pinnedRepo))) return;
  const account = eventAccounts(ctx, 'github').find((a) => a.grant === (follow?.grant ?? plan.grant));
  if (!account) throw new Error('Missing target access');
  const { openEventReader } = await import('../connectors/eventTransport.js');
  const probe = { id: 'GITHUB_GET_A_REPOSITORY', fields: ['owner', 'repo'] };
  const pullActions = github.actions({ changes: follow?.changes ?? plan.scope.changes });
  const call = await openEventReader(
    ctx,
    account,
    follow ? [probe, ...pullActions] : pullActions,
    () => {
      check();
      if (!eventAccounts(ctx, 'github').some((a) => a.grant === account.grant))
        throw new Error('Changed target account');
    },
    signal,
  );
  if (follow) {
    const [owner, repo] = follow.repository.split('/');
    const result = object(await call(probe, { owner, repo }));
    const id = identifier(result.id);
    if (
      String(result.full_name).toLowerCase() !== follow.repository ||
      (follow.repositoryId && id !== follow.repositoryId)
    )
      throw new Error('Repository changed');
    follow.repositoryId = id;
  } else {
    const snapshot = await github.read({ ...plan.scope, changes: ['head'] }, call);
    const repo = snapshot.identity.split('#')[0];
    if (plan.pinnedRepo && repo !== plan.pinnedRepo) throw new Error('Repository changed');
    plan.pinnedRepo = repo;
  }
}

function matchingLinks(plan: WatchPlan, payload: Record<string, unknown>) {
  const text = unquoted(String(payload.text ?? ''));
  if (plan.selfMention && !text.includes('<@' + plan.selfMention + '>')) return [];
  const urls = links(text.replace(/<(https:\/\/github\.com\/[^|>]+)(?:\|[^>]*)?>/gi, '$1'));
  if (!plan.follow) return urls.filter((u) => u === plan.target);
  const prefix = 'https://github.com/' + plan.follow.repository + '/pull/';
  return urls.filter((u) => u.startsWith(prefix) && /^[1-9]\d{0,9}$/.test(u.slice(prefix.length))).slice(0, 50);
}
export function matchesScope(plan: WatchPlan, payload: Record<string, unknown>, origin?: string) {
  if (!plan.follow && !plan.requiresLink) return true;
  const matches = matchingLinks(plan, payload);
  if (!plan.follow || !origin) return matches.length > 0;
  // Existing targets have their own consumers. Do not retain messages solely for excluded targets.
  return matches.some(
    (url) => !db().prepare('SELECT 1 FROM subscription_origins WHERE origin=? AND resource=?').get(origin, url),
  );
}
export function routeAssociation(
  plan: WatchPlan,
  id: string,
  revision: number,
  eventId: string,
  payload: Record<string, unknown>,
) {
  if (!plan.follow) return matchesScope(plan, payload);
  if (!shadowMode()) {
    for (const url of matchingLinks(plan, payload)) {
      if (db().prepare('SELECT 1 FROM subscription_origins WHERE origin=? AND resource=?').get(id, url)) continue;
      db()
        .prepare('INSERT OR IGNORE INTO subscription_match_candidates(origin,revision,event_id,url) VALUES(?,?,?,?)')
        .run(id, revision, eventId, url);
    }
  }
  return false;
}

export async function resolveAssociation(signal: AbortSignal) {
  if (!eventCenterEnabled() || shadowMode()) return;
  const now = Date.now();
  write((conn) => {
    conn
      .prepare(
        `UPDATE conversation_subscriptions SET state='cancelled',revision=revision+1
      WHERE id IN (SELECT id FROM subscription_origins WHERE expires<=?) AND state IN ('active','paused')`,
      )
      .run(now);
  });
  const row = db()
    .prepare(
      `SELECT m.rowid AS ticket,m.*,b.source FROM subscription_match_candidates m
    JOIN subscription_watch_bindings b ON b.subscription_id=m.origin
    WHERE m.state='pending' AND m.due<=? ORDER BY m.rowid LIMIT 1`,
    )
    .get(now);
  if (!row) return;
  const id = String(row.origin),
    source = String(row.source),
    url = String(row.url);
  const current = () => {
    signal.throwIfAborted();
    const c = watchConsumer(id, source);
    if (
      !c ||
      !c.ready ||
      !c.plan.follow ||
      c.state !== 'active' ||
      c.revision !== row.revision ||
      shadowMode() ||
      !eventCenterEnabled()
    )
      throw new Error('Stale discovery');
    return c;
  };
  const settle = (state: string) =>
    db().prepare('UPDATE subscription_match_candidates SET state=? WHERE rowid=?').run(state, row.ticket);
  try {
    const c = current(),
      follow = c.plan.follow!;
    const existing = db().prepare('SELECT id FROM subscription_origins WHERE origin=? AND resource=?').get(id, url);
    if (existing) {
      // Active derived rules handle later events directly. A declined target stays excluded.
      const child = db()
        .prepare(
          `SELECT s.* FROM conversation_subscriptions s WHERE s.id=? AND s.state='active'
         AND NOT EXISTS(SELECT 1 FROM subscription_exclusions WHERE parent_id=s.id)`,
        )
        .get(existing.id);
      if (
        child &&
        !db()
          .prepare(
            `SELECT 1 FROM subscription_deliveries WHERE event_id=? AND subscription_id IN
        (SELECT id FROM conversation_subscriptions WHERE parent_id=? OR id=?)`,
          )
          .get(row.event_id, existing.id, existing.id)
      )
        write(() => {
          queue(String(child.id), Number(child.revision));
          settle('matched');
        });
      else settle('skipped');
      return;
    }
    const full = () =>
      Number(
        db()
          .prepare(
            "SELECT COUNT(*) AS n FROM subscription_origins o JOIN conversation_subscriptions s ON s.id=o.id WHERE o.origin=? AND s.state IN ('active','paused') AND NOT EXISTS (SELECT 1 FROM subscription_exclusions WHERE parent_id=o.id)",
          )
          .get(id)?.n,
      ) >= follow.maxTargets;
    if (full()) {
      write(() => {
        settle('limit');
        subscriptionsChangedAfterCommit(c.ctx.conversationId);
      });
      return;
    }
    const gh = planWatch(c.ctx, {
      definition: github.id,
      type: github.type,
      accountRef: accountRef(c.ctx, follow.grant),
      scope: { url, changes: follow.changes },
    });
    if (!follow.repositoryId) throw new Error('Unverified repository');
    gh.target = url;
    gh.pinnedRepo = follow.repositoryId;
    await verifyAssociation(c.ctx, gh, current, AbortSignal.any([signal, AbortSignal.timeout(30000)]));
    write((conn) => {
      current();
      if (
        !conn
          .prepare(
            "SELECT 1 FROM subscription_match_candidates WHERE rowid=? AND origin=? AND revision=? AND event_id=? AND state='pending'",
          )
          .get(row.ticket, id, row.revision, row.event_id)
      )
        return;
      if (full()) {
        settle('limit');
        return;
      }
      const child = randomUUID();
      conn
        .prepare(
          `INSERT INTO conversation_subscriptions
        (id,conversation_id,transcript_id,agent_id,project_id,purpose,resource,mode,notification,state,created_at,requires_delivery,digest_at,timezone,discovery)
        SELECT ?,conversation_id,transcript_id,agent_id,project_id,purpose,?,mode,notification,'active',?,requires_delivery,digest_at,timezone,discovery
        FROM conversation_subscriptions WHERE id=?`,
        )
        .run(child, url, Date.now(), id);
      conn.prepare('INSERT INTO subscription_origins VALUES(?,?,?,?)').run(child, id, url, follow.expires);
      const slack = { ...c.plan, follow: undefined, target: url, requiresLink: true };
      const digest = fingerprint(child, id, c.revision, slack, gh);
      for (const p of [slack, gh]) {
        saveWatch(child, p, digest);
        conn.prepare('INSERT INTO subscription_selectors VALUES(?,?,?,?)').run(child, p.source, p.type, p.grant);
      }
      conn
        .prepare('UPDATE subscription_watch_bindings SET ready=1,started_at=? WHERE subscription_id=? AND source=?')
        .run(Date.now(), child, source);
      queue(child, 1);
      settle('matched');
      subscriptionsChangedAfterCommit(c.ctx.conversationId);
    });
    function queue(child: string, revision: number) {
      db()
        .prepare(
          `INSERT OR IGNORE INTO subscription_choices(id,parent_id,revision,event_id,partition_id,received,state)
        VALUES(?,?,?,?,?,?,'pending')`,
        )
        .run(randomUUID(), child, revision, row!.event_id, url, Date.now());
    }
  } catch {
    if (!signal.aborted)
      db()
        .prepare(
          `UPDATE subscription_match_candidates SET attempts=attempts+1,due=?,
      state=CASE WHEN attempts>=3 THEN 'blocked' ELSE state END WHERE rowid=? AND state='pending'`,
        )
        .run(Date.now() + 30000, row.ticket);
  }
}
