import { randomUUID } from 'node:crypto';
import type { GitHubReply } from '@xopcai/gateway-contract';
import { z } from 'zod';

import type { Config } from '../config/schema.js';
import { getSqliteDatabase as db, runSqliteWriteTransaction as write } from '../storage/sqlite/transaction.js';
import { TaskOutboxService } from '../tasks/task-outbox-service.js';
import { current } from './delivery.js';
import { hasReviewAccess } from './followupCapabilities.js';
import { githubAccounts, githubReader, readers, type Snapshot } from './followups.js';
import { eventCenterEnabled, shadowMode } from './registry.js';
import { captureReviewTask, draftTarget, invalidateDrafts } from './review.js';
import { target } from './subscriptions.js';
import { fingerprint, observeReplies, saveReceipt, type Frozen, type ReplyRow } from './replyReceipts.js';

type ConfigReader = () => Config;
interface Draft {
  id: string;
  subscription_id: string;
  revision: number;
  resource: string;
  agent_id: string;
  project_id: string | null;
  conversation_id: string;
  transcript_id: string;
  body: string;
  target: string;
  version: string;
  task_id: string | null;
}

const draftSql = `SELECT b.id,b.subscription_id,b.revision,s.resource,s.agent_id,s.project_id,s.conversation_id,s.transcript_id,
 p.body,d.target,d.version,r.task_id FROM subscription_drafts d
 JOIN subscription_batches b ON b.id=d.batch_id JOIN subscription_publications p ON p.batch_id=b.id
 JOIN conversation_subscriptions s ON s.id=b.subscription_id
 LEFT JOIN subscription_reviews r ON r.batch_id=b.id
 WHERE b.state='published' AND p.kind='draft' AND d.state='active' AND d.resource=s.resource
 AND s.state='active' AND s.revision=b.revision AND s.pending_action IS NULL
 AND s.conversation_id=?`;

const prepare = z.strictObject({
  action: z.literal('prepareReply'),
  batch: z.uuid(),
  body: z.string().trim().min(1).max(4000),
});
const existing = z.strictObject({
  action: z.enum(['sendReply', 'cancelReply', 'checkReply', 'noteReply']),
  key: z.uuid(),
  digest: z.string(),
  note: z.string().trim().min(1).max(500).optional(),
});
const processNonce = randomUUID();

function writer(resource: string) {
  if (process.env.XOPC_EVENT_GITHUB_SEND !== '1' || !eventCenterEnabled() || shadowMode()) return;
  const account = githubAccounts.get(resource);
  if (!account) return;
  const { g, id } = account;
  let names: unknown;
  try {
    names = JSON.parse(process.env.XOPC_EVENT_GITHUB_WRITERS ?? '{}');
  } catch {
    return;
  }
  const name = z.record(z.string(), z.string().regex(/^XOPC_EVENT_[A-Z0-9_]+_TOKEN$/)).safeParse(names);
  if (!name.success || !Object.hasOwn(name.data, id)) return;
  const variable = name.data[id],
    token = process.env[variable];
  if (!token || !process.env[g.token] || variable === g.token || token === process.env[g.token]) return;
  return { g, token, grant: fingerprint([processNonce, id, g, variable, token]) };
}

function draftBody(d: Draft) {
  const prefix = '[草稿 · ' + d.target + '] ';
  if (!d.body.startsWith(prefix)) throw new Error('Invalid draft');
  return d.body.slice(prefix.length);
}

function local(key: string, batch: string, config: ConfigReader) {
  const d = db()
    .prepare(draftSql + ' AND b.id=?')
    .get(key, batch) as unknown as Draft | undefined;
  if (!d || !hasReviewAccess(d.subscription_id, d.resource) || !current(d, config)) throw new Error('Inactive draft');
  return d;
}

function scope(d: Draft, state: Snapshot) {
  const version = draftTarget(state, d.target);
  const thread = state.threads.find((t) => t.id === d.target)!;
  if (!thread.root || !/^[1-9]\d*$/.test(thread.root) || version !== d.version) throw new Error('Stale draft');
  return { head: state.head, thread: d.target, root: thread.root, version: thread.version, question: thread.text };
}

function active(row: ReplyRow, key: string, config: ConfigReader) {
  const a: Frozen = JSON.parse(row.approval_json);
  const d = local(key, row.batch_id, config);
  const w = writer(d.resource);
  if (
    row.state !== 'prepared' ||
    !w ||
    a.grant !== w.grant ||
    row.resource !== d.resource ||
    a.revision !== d.revision ||
    row.transcript_id !== d.transcript_id ||
    a.original !== fingerprint(d.body) ||
    a.draftVersion !== d.version ||
    row.digest !== fingerprint([key, d.id, d.transcript_id, d.resource, a]) ||
    a.expiresAt <= Date.now()
  )
    throw new Error('Expired approval');
  return { a, d, w };
}

function canRead(row: ReplyRow, config: ConfigReader) {
  try {
    const s = db()
      .prepare(
        `SELECT b.subscription_id,b.revision,s.agent_id,s.project_id,s.conversation_id,s.transcript_id,s.resource FROM subscription_batches b
 JOIN conversation_subscriptions s ON s.id=b.subscription_id WHERE b.id=? AND s.pending_action IS NULL`,
      )
      .get(row.batch_id) as unknown as Draft | undefined;
    return !!s && !shadowMode() && s.resource === row.resource && !!readers.get(row.resource) && current(s, config);
  } catch {
    return false;
  }
}

export function listReplies(key: string, config: ConfigReader) {
  const result: GitHubReply[] = [];
  const { transcript } = target(key);
  const rows = db()
    .prepare(
      `SELECT * FROM event_reply_approvals WHERE conversation_id=? AND transcript_id=? AND state<>'void'
 ORDER BY state='unknown' DESC,expires_at DESC`,
    )
    .all(key, transcript) as unknown as ReplyRow[];
  const consumed = new Set<string>();
  let sent = 0;
  for (const row of rows) {
    if (row.state === 'void') continue;
    if (row.state === 'prepared') {
      try {
        active(row, key, config);
      } catch {
        continue;
      }
    }
    consumed.add(row.batch_id);
    if (row.state === 'sent' && ++sent > 20) continue;
    const a: Frozen = JSON.parse(row.approval_json);
    const { grant: _grant, original: _original, draftVersion: _version, revision: _revision, ...approval } = a;
    result.push({
      batch: row.batch_id,
      state: row.state,
      body: a.body,
      approval,
      digest: row.digest,
      receipt: row.receipt_json ? JSON.parse(row.receipt_json) : undefined,
      manualNote: row.manual_note ?? undefined,
      canCheck: row.state === 'unknown' && canRead(row, config),
    });
  }
  if (process.env.XOPC_EVENT_GITHUB_SEND === '1') {
    const drafts = db()
      .prepare(draftSql + ' ORDER BY b.opened DESC LIMIT 30')
      .all(key) as unknown as Draft[];
    for (const d of drafts) {
      if (consumed.has(d.id) || !hasReviewAccess(d.subscription_id, d.resource) || !writer(d.resource)) continue;
      try {
        if (current(d, config)) result.push({ batch: d.id, state: 'draft', body: draftBody(d) });
      } catch {
        continue;
      }
    }
  }
  return result;
}

const responseSchema = z.object({
  id: z.number().int().positive(),
  in_reply_to_id: z.number().int().positive(),
  body: z.string(),
  user: z.object({ login: z.string() }),
  pull_request_url: z.string(),
});

async function dispatch(a: Frozen, token: string) {
  const pr = `https://api.github.com/repos/${a.repository}/pulls/${a.number}`;
  try {
    const res = await fetch(pr + '/comments/' + a.root + '/replies', {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(12000),
      headers: {
        authorization: 'Bearer ' + token,
        accept: 'application/vnd.github+json',
        'content-type': 'application/json',
      },
      body: JSON.stringify({ body: a.body }),
    });
    if (res.status !== 201) throw new Error('Unconfirmed');
    const data = responseSchema.parse(await res.json());
    if (
      data.user.login.toLowerCase() !== a.account.toLowerCase() ||
      String(data.in_reply_to_id) !== a.root ||
      data.pull_request_url.toLowerCase() !== pr.toLowerCase() ||
      data.body !== a.body
    )
      throw new Error('Receipt mismatch');
    saveReceipt(a.key, String(data.id), 'response');
  } catch {
    db().prepare("UPDATE event_reply_approvals SET state='unknown' WHERE send_key=? AND state='sending'").run(a.key);
  }
}

function lookup(key: string, sendKey: string, digest: string) {
  const row = db()
    .prepare(
      `SELECT * FROM event_reply_approvals WHERE send_key=? AND conversation_id=? AND transcript_id=? AND digest=?`,
    )
    .get(sendKey, key, target(key).transcript, digest) as unknown as ReplyRow | undefined;
  if (!row) throw new Error('Missing approval');
  return row;
}

export async function replyAction(key: string, raw: unknown, config: ConfigReader) {
  const v = z.union([prepare, existing]).parse(raw);
  if (v.action === 'prepareReply') {
    const initial = local(key, v.batch, config);
    const w = writer(initial.resource);
    if (!w || v.body.includes('<!-- xopc-reply:')) throw new Error('Unavailable');
    const state = await readers.get(initial.resource)!.snapshot(AbortSignal.timeout(12000));
    invalidateDrafts(initial.resource, state);
    write((conn) => {
      const d = local(key, v.batch, config);
      if (d.body !== initial.body || writer(d.resource)?.grant !== w.grant) throw new Error('Draft changed');
      const sendKey = randomUUID();
      const a: Frozen = {
        key: sendKey,
        account: w.g.account,
        repository: w.g.owner + '/' + w.g.repo,
        repositoryId: w.g.repositoryId,
        number: w.g.number,
        ...scope(d, state),
        body: v.body + '\n\n<!-- xopc-reply:' + sendKey + ' -->',
        expiresAt: Date.now() + 600000,
        original: fingerprint(d.body),
        revision: d.revision,
        grant: w.grant,
        draftVersion: d.version,
      };
      const targetKey = fingerprint([d.resource, a.thread, a.version]);
      if (
        conn
          .prepare("SELECT 1 FROM event_reply_approvals WHERE target_key=? AND state IN ('sending','unknown','sent')")
          .get(targetKey)
      )
        throw new Error('Already attempted');
      conn.prepare("UPDATE event_reply_approvals SET state='void' WHERE batch_id=? AND state='prepared'").run(d.id);
      conn
        .prepare(
          `INSERT INTO event_reply_approvals(send_key,batch_id,conversation_id,transcript_id,resource,target_key,approval_json,digest,expires_at,state)
 VALUES(?,?,?,?,?,?,?,?,?,'prepared')`,
        )
        .run(
          sendKey,
          d.id,
          key,
          d.transcript_id,
          d.resource,
          targetKey,
          JSON.stringify(a),
          fingerprint([key, d.id, d.transcript_id, d.resource, a]),
          a.expiresAt,
        );
    });
    return;
  }
  const row = lookup(key, v.key, v.digest);
  if (v.action === 'cancelReply') {
    db().prepare("UPDATE event_reply_approvals SET state='void' WHERE send_key=? AND state='prepared'").run(v.key);
    return;
  }
  if (v.action === 'noteReply') {
    if (!v.note || row.state !== 'unknown') throw new Error('Missing manual assessment');
    db()
      .prepare("UPDATE event_reply_approvals SET manual_note=?,checked_at=? WHERE send_key=? AND state='unknown'")
      .run(v.note, Date.now(), v.key);
    return;
  }
  if (v.action === 'checkReply') {
    if (row.state !== 'unknown' || !canRead(row, config)) throw new Error('Not available');
    const state = await readers.get(row.resource)!.snapshot(AbortSignal.timeout(12000));
    if (canRead(row, config)) observeReplies(row.resource, state);
    return;
  }
  const initial = active(row, key, config);
  const state = await githubReader(initial.w.g, initial.w.token).snapshot(AbortSignal.timeout(12000));
  invalidateDrafts(row.resource, state);
  const { a, token } = write((conn) => {
    const fresh = lookup(key, v.key, v.digest);
    const { d, w, a } = active(fresh, key, config);
    const check = scope(d, state);
    if (a.root !== check.root || a.version !== check.version || a.head !== check.head || a.thread !== check.thread)
      throw new Error('Changed target');
    const taskId = d.task_id ?? captureReviewTask(key, 'event-reply:' + a.key, 'Review reply ' + a.thread);
    const outboxId = new TaskOutboxService().reserveReviewReply({
      taskId,
      taskRunId: d.id,
      conversationId: key,
      args: { approval: v.digest, sendKey: v.key },
      targetSummary: a.repository + '#' + a.number + ' / ' + a.thread,
      draftPreview: 'Approved reply ' + a.key,
      rationale: 'Single approved GitHub review reply',
      idempotencyKey: 'github-reply:' + v.key,
    });
    if (!d.task_id)
      conn
        .prepare(
          "UPDATE tasks SET phase='closed',resolution='done',closed_at=?,updated_at=?,version=version+1 WHERE task_id=?",
        )
        .run(Date.now(), Date.now(), taskId);
    if (
      !conn
        .prepare(
          "UPDATE event_reply_approvals SET state='sending',started_at=?,outbox_id=? WHERE send_key=? AND state='prepared' AND expires_at>?",
        )
        .run(Date.now(), outboxId, v.key, Date.now()).changes
    )
      throw new Error('Already consumed');
    // Another conversation may have produced a draft for the exact same discussion revision.
    conn
      .prepare(
        `UPDATE subscription_drafts SET state='stale' WHERE state='active'
      AND batch_id<>? AND resource=? AND target=? AND version=?`,
      )
      .run(d.id, d.resource, d.target, d.version);
    conn
      .prepare("UPDATE event_reply_approvals SET state='void' WHERE target_key=? AND state='prepared'")
      .run(fresh.target_key);
    return { a, token: w.token };
  });
  await dispatch(a, token);
}
