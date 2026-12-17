import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { Config } from '../config/schema.js';
import { createConversation } from '../storage/sqlite/conversation-repository.js';
import { getSqliteDatabase as db, runSqliteWriteTransaction as write } from '../storage/sqlite/transaction.js';
import { watchAccess, type WatchPlan } from './connected.js';
import { subscriptionsChangedAfterCommit } from './changes.js';
import { candidates, eligible, indexPage, locator } from './resources.js';
import { shadowMode, sources } from './registry.js';
import { enqueue } from './routing.js';
import { covers, selectorsFor, target, validSelectors, view } from './subscriptions.js';

const pending = `SELECT q.id AS choice,q.observed,q.event_id,q.received,q.partition_id,s.*,e.source,e.event_type,e.payload_json
 FROM subscription_choices q JOIN conversation_subscriptions s ON q.parent_id=s.id AND q.revision=s.revision
 JOIN automation_events e ON e.event_id=q.event_id
 WHERE q.state='pending' AND s.state='active' AND NOT EXISTS(SELECT 1 FROM subscription_exclusions WHERE parent_id=s.id)`;
interface Rule {
  choice: string;
  observed: string | null;
  id: string;
  revision: number;
  conversation_id: string;
  transcript_id: string;
  agent_id: string;
  project_id: string | null;
  purpose: string;
  resource: string;
  discovery: string;
  event_id: string;
  received: number;
  partition_id: string;
  source: string;
  event_type: string;
  payload_json: string;
}
function check(row: Rule) {
  const origin = target(row.conversation_id);
  if (
    origin.transcript !== row.transcript_id ||
    origin.agent !== row.agent_id ||
    origin.projectId !== (row.project_id ?? null) ||
    !validSelectors(row.id, row.resource) ||
    shadowMode()
  )
    throw new Error('Invalid grant');
}
function lookup(config: Config, row: Rule) {
  check(row);
  const aliases = [
    ...new Set(
      [
        ...(row.resource.startsWith('https://') ? [row.resource] : []),
        ...selectorsFor(row.id).flatMap((x) => {
          const spec = sources.get(x.source)?.spec;
          return [...(spec?.aliases ?? []), ...(spec?.aliasesFor?.(row.resource) ?? [])];
        }),
      ].flatMap((x) => locator(x) ?? []),
    ),
  ];
  const { complete, results: matches } = candidates(config, row.conversation_id, row.resource, row.purpose, aliases);
  const plans = db()
    .prepare('SELECT plan FROM subscription_watch_bindings WHERE subscription_id=?')
    .all(row.id)
    .map((x) => JSON.parse(String(x.plan)) as WatchPlan);
  const results = matches.filter((candidate) =>
    plans.every((p) =>
      watchAccess(
        {
          conversationId: candidate.id,
          agent: row.agent_id,
          transcript: candidate.transcript,
          projectId: row.project_id ?? null,
        },
        p,
      ),
    ),
  );
  const stamp = createHash('sha256')
    .update(JSON.stringify([row.choice, row.revision, results, complete]))
    .digest('hex');
  return { id: row.choice, parent: row.id, originTranscript: row.transcript_id, stamp, complete, candidates: results };
}
export function ownerView(key: string, config: Config) {
  const data = view(key);
  if (!data.shadow && data.subscriptions.some((s) => s.discovery)) {
    const rows = db()
      .prepare(pending + ' AND s.conversation_id=? ORDER BY q.received LIMIT 20')
      .all(key) as unknown as Rule[];
    data.choices = rows.flatMap((row) => {
      try {
        return [lookup(config, row)];
      } catch {
        return [];
      }
    });
  }
  return data;
}
function direct(row: Rule) {
  return db()
    .prepare(
      `SELECT s.id,s.state,s.parent_id,s.conversation_id FROM conversation_subscriptions s JOIN subscription_selectors x ON x.subscription_id=s.id
 JOIN sessions c ON c.conversation_id=s.conversation_id
 JOIN transcripts t ON t.transcript_id=s.transcript_id
 WHERE t.cwd=(SELECT cwd FROM transcripts WHERE transcript_id=?) AND s.discovery IS NULL AND s.single_event IS NULL AND s.agent_id=? AND s.project_id IS ? AND c.project_id IS s.project_id AND s.resource=? AND s.purpose=?
 AND x.source=? AND x.event_type=? AND s.state IN ('active','paused')`,
    )
    .all(
      row.transcript_id,
      row.agent_id,
      row.project_id ?? null,
      row.resource,
      row.purpose,
      row.source,
      row.event_type,
    )
    .filter((d) => covers(row.id, String(d.id)) && validSelectors(String(d.id), row.resource));
}
function deliver(row: Rule, id: string) {
  enqueue(db(), id, row.event_id, row.partition_id, row.received, row.source, JSON.parse(row.payload_json));
  subscriptionsChangedAfterCommit(row.conversation_id);
  db().prepare("UPDATE subscription_choices SET state='selected' WHERE id=?").run(row.choice);
}
function bind(row: Rule, destination: string, mode: 'once' | 'bind' | 'independent') {
  if (mode === 'independent' && db().prepare('SELECT 1 FROM subscription_origins WHERE id=?').get(row.id))
    throw new Error('Follow limits required');
  const s = target(destination);
  if (s.agent !== row.agent_id || s.projectId !== (row.project_id ?? null)) throw new Error('Scope mismatch');
  const child = randomUUID();
  const conn = db();
  conn
    .prepare(
      `INSERT INTO conversation_subscriptions
 (id,conversation_id,transcript_id,agent_id,project_id,purpose,resource,mode,notification,state,created_at,requires_delivery,digest_at,timezone,parent_id,single_event)
 SELECT ?,?,?,agent_id,project_id,purpose,resource,mode,notification,'active',?,requires_delivery,digest_at,timezone,?,?
 FROM conversation_subscriptions WHERE id=?`,
    )
    .run(
      child,
      destination,
      s.transcript,
      Date.now(),
      mode === 'independent' ? null : row.id,
      mode === 'once' ? row.event_id : null,
      row.id,
    );
  conn
    .prepare(
      'INSERT INTO subscription_selectors SELECT ?,source,event_type,grant_id FROM subscription_selectors WHERE subscription_id=?',
    )
    .run(child, row.id);
  conn
    .prepare(
      `INSERT INTO subscription_watch_bindings(subscription_id,source,plan,digest,ready,started_at)
      SELECT ?,source,plan,digest,ready,started_at FROM subscription_watch_bindings WHERE subscription_id=?`,
    )
    .run(child, row.id);
  if (!validSelectors(child, row.resource)) throw new Error('Destination lacks subscription access');
  deliver(row, child);
}
const selection = z.strictObject({
  action: z.literal('choose'),
  choice: z.uuid(),
  stamp: z.string(),
  mode: z.enum(['once', 'bind', 'independent', 'exclude', 'redirect']),
  destination: z.uuid().optional(),
  transcript: z.string().optional(),
});
export function choose(config: Config, key: string, raw: unknown) {
  const v = selection.parse(raw);
  write((conn) => {
    const row = conn.prepare(pending + ' AND q.id=? AND s.conversation_id=?').get(v.choice, key) as unknown as
      | Rule
      | undefined;
    if (!row) throw new Error('Already resolved');
    const fresh = lookup(config, row);
    if (fresh.stamp !== v.stamp) throw new Error('Refresh candidates');
    if (v.mode === 'exclude') {
      subscriptionsChangedAfterCommit(key);
      conn.prepare("INSERT INTO subscription_exclusions VALUES(?,'declined')").run(row.id);
      conn
        .prepare("UPDATE subscription_choices SET state='declined' WHERE parent_id=? AND state='pending'")
        .run(row.id);
      return;
    }
    const existing = direct(row);
    if (!fresh.complete || existing.some((d) => d.parent_id === row.id) || (existing.length && v.mode !== 'once'))
      throw new Error('Incomplete or already bound');
    if (!v.destination || !v.transcript) throw new Error('Missing target');
    const allowed = v.mode === 'redirect' ? eligible(config, key).all : fresh.candidates;
    if (!allowed.some((s) => s.id === v.destination && s.transcript === v.transcript))
      throw new Error('Stale candidate');
    bind(row, v.destination, v.mode === 'redirect' ? 'bind' : v.mode);
  });
}

export function discover(config: Config) {
  if (shadowMode()) return;
  const rows = db()
    .prepare(
      pending +
        ` AND (q.observed IS NULL OR EXISTS(
    SELECT 1 FROM conversation_subscriptions d JOIN subscription_selectors x ON d.id=x.subscription_id
    JOIN transcripts dt ON dt.transcript_id=d.transcript_id JOIN transcripts st ON st.transcript_id=s.transcript_id
    WHERE d.parent_id=s.id AND dt.cwd=st.cwd AND d.agent_id=s.agent_id AND d.project_id IS s.project_id AND d.resource=s.resource AND d.purpose=s.purpose AND d.state='active'
    AND d.discovery IS NULL AND d.single_event IS NULL AND x.source=e.source AND x.event_type=e.event_type))
    ORDER BY q.observed IS NOT NULL,q.received LIMIT 50`,
    )
    .all() as unknown as Rule[];
  const scanned = new Set<string>();
  for (const row of rows) {
    try {
      check(row);
      if (!direct(row).some((d) => d.parent_id === row.id) && !scanned.has(row.conversation_id)) {
        indexPage(config, row.conversation_id);
        scanned.add(row.conversation_id);
      }
      write((conn) => {
        if (!conn.prepare(pending + ' AND q.id=?').get(row.choice)) return;
        check(row);
        const existing = direct(row);
        // A later, independently created rule has no authority over earlier pending events.
        const d = existing.find((candidate) => candidate.parent_id === row.id);
        if (d) {
          if (
            existing.length === 1 &&
            d.state === 'active' &&
            validSelectors(String(d.id), row.resource) &&
            eligible(config, row.conversation_id).all.some((s) => s.id === d.conversation_id)
          )
            deliver(row, String(d.id));
          else conn.prepare("UPDATE subscription_choices SET state='blocked' WHERE id=?").run(row.choice);
          return;
        }
        const { complete, candidates: matches, stamp } = lookup(config, row);
        if (!row.observed && complete) {
          conn.prepare('UPDATE subscription_choices SET observed=? WHERE id=?').run(stamp, row.choice);
          subscriptionsChangedAfterCommit(row.conversation_id);
        }
        if (row.observed && stamp !== row.observed) return;
        if (!complete || existing.length) return;
        const opts = JSON.parse(row.discovery);
        if (matches.length === 1 && matches[0].relation === 'processed' && opts.autoResume)
          bind(row, matches[0].id, 'bind');
        else if (!matches.length && opts.allowCreate) {
          const { context } = eligible(config, row.conversation_id);
          bind(
            row,
            createConversation(
              { agentId: row.agent_id, sourceChannel: 'webchat', ...(row.project_id ? { projectId: row.project_id } : {}) },
              context.workspaceId,
            ).key,
            'bind',
          );
        }
      });
    } catch {
      db().prepare("UPDATE subscription_choices SET state='blocked' WHERE id=? AND state='pending'").run(row.choice);
    }
  }
}
