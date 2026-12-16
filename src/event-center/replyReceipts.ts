import { createHash } from 'node:crypto';
import type { GitHubReplyApproval, GitHubReply } from '@xopcai/gateway-contract';

import { getSqliteDatabase as db, runSqliteWriteTransaction as write } from '../storage/sqlite/transaction.js';
import { TaskOutboxService } from '../tasks/task-outbox-service.js';
import { subscriptionsChangedAfterCommit } from './changes.js';
import type { Snapshot } from './followups.js';

export const fingerprint = (x: unknown) => createHash('sha256').update(JSON.stringify(x)).digest('hex');

export interface ReplyRow {
  send_key: string;
  batch_id: string;
  conversation_id: string;
  transcript_id: string;
  resource: string;
  target_key: string;
  approval_json: string;
  digest: string;
  expires_at: number;
  state: Exclude<GitHubReply['state'], 'draft'> | 'void';
  receipt_json: string | null;
  manual_note: string | null;
}
export interface Frozen extends GitHubReplyApproval {
  original: string;
  revision: number;
  grant: string;
  draftVersion: string;
}

export function saveReceipt(key: string, id: string, via: 'response' | 'reconciliation') {
  write((conn) => {
    const row = conn
      .prepare("SELECT * FROM event_reply_approvals WHERE send_key=? AND state IN ('sending','unknown')")
      .get(key);
    if (!row) return;
    const a: Frozen = JSON.parse(String(row.approval_json));
    const receipt = {
      id,
      via,
      at: Date.now(),
      url: `https://github.com/${a.repository}/pull/${a.number}#discussion_r${id}`,
    };
    new TaskOutboxService().completeReviewReply(String(row.outbox_id), receipt);
    conn
      .prepare("UPDATE event_reply_approvals SET state='sent',receipt_json=?,checked_at=? WHERE send_key=?")
      .run(JSON.stringify(receipt), receipt.at, key);
    conn.prepare("UPDATE subscription_drafts SET state='sent' WHERE batch_id=?").run(row.batch_id);
    subscriptionsChangedAfterCommit(String(row.conversation_id));
  });
}

// A matching phrase or a self-authored reply alone cannot prove delivery.
export function observeReplies(resource: string, state: Snapshot) {
  const echoes = new Set<string>();
  const rows = db()
    .prepare("SELECT * FROM event_reply_approvals WHERE resource=? AND state IN ('sending','unknown','sent')")
    .all(resource) as unknown as ReplyRow[];
  for (const row of rows) {
    const a: Frozen = JSON.parse(row.approval_json);
    const t = state.threads.find((t) => t.id === a.thread && t.root === a.root);
    if (!t) continue;
    const hash = fingerprint(a.body);
    const matches = t.replies?.filter((r) => r.hash === hash) ?? [];
    if (matches.length !== 1) continue;
    if (row.state === 'sent' && JSON.parse(row.receipt_json!).id !== matches[0].id) continue;
    if (row.state !== 'sent') saveReceipt(row.send_key, matches[0].id, 'reconciliation');
    if (t.version === a.version && t.answered) echoes.add(t.id);
  }
  return echoes;
}

export function recoverReplies(startup = false, now = Date.now()) {
  if (
    !startup &&
    !db().prepare("SELECT 1 FROM event_reply_approvals WHERE state IN ('sending','prepared','void') LIMIT 1").get()
  )
    return;
  write((conn) => {
    const recovered = conn
      .prepare("UPDATE event_reply_approvals SET state='unknown' WHERE state='sending' AND started_at<=? RETURNING conversation_id")
      .all(startup ? now : now - 30000);
    const expired = conn
      .prepare("DELETE FROM event_reply_approvals WHERE state='void' OR (state='prepared' AND (expires_at<=? OR ?=1)) RETURNING conversation_id, state")
      .all(now, Number(startup));
    const affected = [...recovered, ...expired.filter(row => row.state === 'prepared')];
    for (const key of new Set(affected.map(row => String(row.conversation_id)))) subscriptionsChangedAfterCommit(key);
  });
}
