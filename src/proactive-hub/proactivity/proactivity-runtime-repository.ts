import type { DatabaseSync } from 'node:sqlite';

import { getSqliteDatabase } from '../../storage/sqlite/transaction.js';
import { userText, type AttentionThread, type Outreach, type Wakeup } from './attention-repository.js';

export function hasLatestTaskRunDeliveredReply(
  taskId: string,
  conversationId: string,
  db: DatabaseSync = getSqliteDatabase(),
): boolean {
  return Boolean(
    db.prepare(
      `SELECT 1 FROM task_result_deliveries d
       JOIN task_runs r ON r.run_id = d.task_run_id WHERE r.task_id = ? AND d.conversation_id = ?
       AND d.reply_status = 'delivered' AND r.parent_run_id IS NULL AND NOT EXISTS
         (SELECT 1 FROM task_runs newer WHERE newer.task_id = r.task_id AND newer.parent_run_id IS NULL AND newer.queued_at > r.queued_at)
       LIMIT 1`,
    ).get(taskId, conversationId),
  );
}

export function listActiveRecurringThreadsBySubject(
  field: 'task_id' | 'project_id',
  subjectId: string | null,
  occurredAtMs: number,
  db: DatabaseSync = getSqliteDatabase(),
): AttentionThread[] {
  return db.prepare(
    `SELECT * FROM proactive_attention_threads WHERE follow_up_mode = 'recurring' AND status = 'active' AND ${field} = ? AND created_at <= ?`,
  ).all(subjectId, occurredAtMs) as unknown as AttentionThread[];
}

export function markAttentionThreadStatus(
  threadId: string,
  status: 'completed' | 'expired',
  db: DatabaseSync = getSqliteDatabase(),
): void {
  db.prepare(
    'UPDATE proactive_attention_threads SET status = ?, revision = revision + 1 WHERE id = ?',
  ).run(status, threadId);
}

export function listTranscriptUserRowsAfterSeq(
  transcriptId: string,
  afterSeq: number | undefined,
  createdSince: number,
  db: DatabaseSync = getSqliteDatabase(),
): Array<{ entry_id: string; payload_json: string; seq: number; created_at: number }> {
  const rows = db.prepare(
    `SELECT entry_id, payload_json, seq, created_at FROM transcript_entries
     WHERE transcript_id = ? AND seq > ? AND role = 'user' AND created_at >= ?
       AND COALESCE(json_extract(payload_json, '$.metadata.hiddenFromClient'), 0) = 0
     ORDER BY seq ${afterSeq === undefined ? 'DESC' : 'ASC'} LIMIT 12`,
  ).all(transcriptId, afterSeq ?? 0, createdSince) as Array<{
    entry_id: string;
    payload_json: string;
    seq: number;
    created_at: number;
  }>;
  if (afterSeq === undefined) rows.reverse();
  return rows;
}

export function listOneShotSourceEntryIds(
  transcriptId: string,
  db: DatabaseSync = getSqliteDatabase(),
): Set<string> {
  const rows = db.prepare(
    `SELECT s.entry_id FROM proactive_attention_sources s
     JOIN proactive_attention_threads t ON t.id = s.thread_id
     WHERE s.transcript_id = ? AND t.follow_up_mode = 'one_shot'`,
  ).all(transcriptId) as Array<{ entry_id: string }>;
  return new Set(rows.map((item) => item.entry_id));
}

export function listPriorUserStatementsBeforeSeq(
  transcriptId: string,
  beforeSeq: number,
  createdSince: number,
  db: DatabaseSync = getSqliteDatabase(),
): Array<{ id: string; text: string; observedAt: number }> {
  return db.prepare(
    `SELECT entry_id,payload_json,created_at FROM transcript_entries
     WHERE transcript_id = ? AND seq < ? AND role = 'user' AND created_at >= ?
     AND COALESCE(json_extract(payload_json, '$.metadata.hiddenFromClient'), 0) = 0 ORDER BY seq DESC LIMIT 24`,
  ).all(transcriptId, beforeSeq, createdSince).map((row) => ({
    id: String(row.entry_id),
    text: userText(JSON.parse(String(row.payload_json))).slice(0, 1600),
    observedAt: Number(row.created_at),
  }));
}

export function listRecentPublishedOutreachIds(
  conversationId: string,
  db: DatabaseSync = getSqliteDatabase(),
): Array<{ id: string; thread_id: string }> {
  return db.prepare(
    "SELECT id,thread_id FROM proactive_outreach WHERE conversation_id = ? AND state = 'published' ORDER BY published_at DESC LIMIT 5",
  ).all(conversationId) as Array<{ id: string; thread_id: string }>;
}

export function listDueRecurringWakeups(
  now: number,
  db: DatabaseSync = getSqliteDatabase(),
): Wakeup[] {
  return db.prepare(
    `SELECT w.* FROM proactive_wakeups w
     JOIN proactive_attention_threads t ON t.id = w.thread_id
     WHERE t.follow_up_mode = 'recurring' AND w.status IN ('pending','evaluating')
     AND w.lease_until <= ? AND w.next_attempt_at <= ? AND w.not_before <= ? AND w.expires_at > ? ORDER BY w.created_at LIMIT 10`,
  ).all(now, now, now, now) as unknown as Wakeup[];
}

export function cancelWakeup(
  wakeupId: string,
  db: DatabaseSync = getSqliteDatabase(),
): void {
  db.prepare("UPDATE proactive_wakeups SET status = 'cancelled' WHERE id = ?").run(wakeupId);
}

export function markWakeupDone(
  wakeupId: string,
  leaseToken?: string | null,
  db: DatabaseSync = getSqliteDatabase(),
): void {
  if (leaseToken !== undefined) {
    db.prepare(
      "UPDATE proactive_wakeups SET status = 'done', lease_until = 0 WHERE id = ? AND lease_token = ?",
    ).run(wakeupId, leaseToken);
    return;
  }
  db.prepare(
    "UPDATE proactive_wakeups SET status = 'done', lease_until = 0 WHERE id = ?",
  ).run(wakeupId);
}

export function leaseWakeupForEvaluation(
  wakeupId: string,
  leaseToken: string,
  leaseUntil: number,
  db: DatabaseSync = getSqliteDatabase(),
): void {
  db.prepare(
    "UPDATE proactive_wakeups SET status = 'evaluating', lease_token = ?, lease_until = ? WHERE id = ?",
  ).run(leaseToken, leaseUntil, wakeupId);
}

export function hasDuplicatePublishedOutreach(
  threadId: string,
  baseFingerprint: string,
  liveFingerprint: string,
  eventId: string,
  db: DatabaseSync = getSqliteDatabase(),
): boolean {
  return Boolean(
    db.prepare(
      `SELECT id FROM proactive_outreach WHERE thread_id = ? AND state = 'published'
       AND json_extract(provenance_json, '$.fingerprint') = ?
       AND COALESCE(json_extract(provenance_json, '$.liveFingerprint'), '') = ?
       AND COALESCE(json_extract(provenance_json, '$.eventId'), '') = ? LIMIT 1`,
    ).get(threadId, baseFingerprint, liveFingerprint, eventId),
  );
}

export function markThreadCheckedWithoutNextCheck(
  threadId: string,
  revision: number,
  now: number,
  db: DatabaseSync = getSqliteDatabase(),
): void {
  db.prepare(
    'UPDATE proactive_attention_threads SET next_check_at = NULL, last_checked_at = ?, updated_at = ? WHERE id = ? AND revision = ?',
  ).run(now, now, threadId, revision);
}

export function listRecentThreadPublishedOutreach(
  threadId: string,
  db: DatabaseSync = getSqliteDatabase(),
): Array<Record<string, unknown>> {
  return db.prepare(
    "SELECT reason,text,published_at FROM proactive_outreach WHERE thread_id = ? AND state = 'published' ORDER BY published_at DESC LIMIT 3",
  ).all(threadId) as Array<Record<string, unknown>>;
}

export function listRecentDecisionTranscriptHistory(
  transcriptId: string,
  db: DatabaseSync = getSqliteDatabase(),
): Array<{ role: unknown; text: string }> {
  return db.prepare(
    `SELECT role,payload_json FROM transcript_entries WHERE transcript_id = ?
     AND (role IN ('user','assistant') OR json_extract(payload_json, '$.customType') = 'task_result_delivery') ORDER BY seq DESC LIMIT 6`,
  ).all(transcriptId).map((row) => ({
    role: row.role,
    text: userText(JSON.parse(row.payload_json as string)).slice(0, 1000),
  })).reverse();
}

export function findAutomationEventForWakeup(
  eventId: string,
  db: DatabaseSync = getSqliteDatabase(),
): Record<string, unknown> | undefined {
  return db.prepare(
    'SELECT event_type,payload_json FROM automation_events WHERE event_id = ?',
  ).get(eventId) as Record<string, unknown> | undefined;
}

export function getWakeupLeaseAndStatus(
  wakeupId: string,
  db: DatabaseSync = getSqliteDatabase(),
): { lease_token: string; status: string } {
  return db.prepare(
    'SELECT lease_token,status FROM proactive_wakeups WHERE id = ?',
  ).get(wakeupId) as { lease_token: string; status: string };
}

export function insertProactiveOutreach(
  input: {
    id: string;
    wakeupId: string;
    threadId: string;
    conversationId: string;
    originTranscriptId: string;
    threadRevision: number;
    contextRevision: number;
    policyRevision: number;
    decision: string;
    reason: string;
    state: 'ready' | 'decided';
    text: string | null;
    provenanceJson: string;
    validUntil: number;
    createdAt: number;
  },
  db: DatabaseSync = getSqliteDatabase(),
): void {
  db.prepare(
    `INSERT INTO proactive_outreach(
      id,wakeup_id,thread_id,conversation_id,origin_transcript_id,thread_revision,
      context_revision,policy_revision,decision,reason,state,text,provenance_json,valid_until,created_at
    ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  ).run(
    input.id,
    input.wakeupId,
    input.threadId,
    input.conversationId,
    input.originTranscriptId,
    input.threadRevision,
    input.contextRevision,
    input.policyRevision,
    input.decision,
    input.reason,
    input.state,
    input.text,
    input.provenanceJson,
    input.validUntil,
    input.createdAt,
  );
}

export function updateThreadNextCheck(
  threadId: string,
  nextCheckAt: number,
  now: number,
  db: DatabaseSync = getSqliteDatabase(),
): void {
  db.prepare(
    'UPDATE proactive_attention_threads SET next_check_at = ?, last_checked_at = ?, updated_at = ? WHERE id = ?',
  ).run(nextCheckAt, now, now, threadId);
}

export function deferEvaluatedWakeup(
  wakeupId: string,
  leaseToken: string | null,
  nextAttemptAt: number,
  db: DatabaseSync = getSqliteDatabase(),
): void {
  db.prepare(
    "UPDATE proactive_wakeups SET status = 'pending', next_attempt_at = ?, lease_until = 0 WHERE id = ? AND lease_token = ?",
  ).run(nextAttemptAt, wakeupId, leaseToken);
}

export function recordEvaluatedWakeupFailure(
  wakeupId: string,
  leaseToken: string | null,
  status: 'dead_letter' | 'pending',
  nextAttemptAt: number,
  errorMessage: string,
  db: DatabaseSync = getSqliteDatabase(),
): void {
  db.prepare(
    `UPDATE proactive_wakeups SET status = ?, attempts = attempts + 1, next_attempt_at = ?, lease_until = 0, last_error = ?
     WHERE id = ? AND lease_token = ? AND status = 'evaluating'`,
  ).run(status, nextAttemptAt, errorMessage, wakeupId, leaseToken);
}

export function listPublishableRecurringOutreach(
  db: DatabaseSync = getSqliteDatabase(),
): Outreach[] {
  return db.prepare(
    `SELECT o.* FROM proactive_outreach o
     JOIN proactive_attention_threads t ON t.id = o.thread_id
     WHERE t.follow_up_mode = 'recurring' AND (o.state = 'ready' OR (o.state = 'published' AND o.notified_at IS NULL))
     ORDER BY o.created_at LIMIT 20`,
  ).all() as unknown as Outreach[];
}

export function getOutreachState(
  outreachId: string,
  db: DatabaseSync = getSqliteDatabase(),
): string {
  const row = db.prepare('SELECT state FROM proactive_outreach WHERE id = ?').get(outreachId) as { state: string };
  return row.state;
}

export function clearOutreachWithState(
  outreachId: string,
  state: 'cancelled' | 'stale',
  db: DatabaseSync = getSqliteDatabase(),
): void {
  db.prepare('UPDATE proactive_outreach SET state = ?, text = NULL WHERE id = ?').run(state, outreachId);
}

export function scheduleSoonThreadRecheck(
  threadId: string,
  recheckAt: number,
  bumpRevision: boolean,
  db: DatabaseSync = getSqliteDatabase(),
): void {
  db.prepare(
    'UPDATE proactive_attention_threads SET next_check_at = MIN(COALESCE(next_check_at, ?), ?) WHERE id = ?',
  ).run(recheckAt, recheckAt, threadId);
  if (bumpRevision) {
    db.prepare('UPDATE proactive_attention_threads SET revision = revision + 1 WHERE id = ?').run(threadId);
  }
}

export function getLatestPublishedOutreachAt(
  threadId: string,
  db: DatabaseSync = getSqliteDatabase(),
): number | undefined {
  const row = db.prepare(
    "SELECT published_at FROM proactive_outreach WHERE thread_id = ? AND state = 'published' ORDER BY published_at DESC LIMIT 1",
  ).get(threadId) as { published_at: number } | undefined;
  return row?.published_at;
}

export function markOutreachPublished(
  outreachId: string,
  messageEntryId: string,
  publishedAt: number,
  db: DatabaseSync = getSqliteDatabase(),
): void {
  db.prepare(
    "UPDATE proactive_outreach SET state = 'published', message_entry_id = ?, published_at = ? WHERE id = ?",
  ).run(messageEntryId, publishedAt, outreachId);
}

export function markOutreachNotified(
  outreachId: string,
  notifiedAt: number,
  db: DatabaseSync = getSqliteDatabase(),
): void {
  db.prepare('UPDATE proactive_outreach SET notified_at = ? WHERE id = ?').run(notifiedAt, outreachId);
}
