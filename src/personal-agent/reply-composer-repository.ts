import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';

import { getSqliteDatabase } from '../storage/sqlite/transaction.js';

export type PersonalReplyDeliveryRow = {
  delivery_id: string;
  payload_json: string;
  conversation_id: string;
  status: string;
  lease_token: string | null;
  text: string | null;
  draft_transcript_id: string | null;
  context_revision: number | null;
  message_entry_id: string | null;
  attempts: number;
  created_at: number;
};

export function upsertPendingPersonalReply(
  input: {
    deliveryId: string;
    conversationId: string;
    taskRunId: string;
    deliveryPayloadJson: string;
    replyPayloadJson: string;
    now: number;
  },
  db: DatabaseSync = getSqliteDatabase(),
): void {
  db.prepare(
    `INSERT INTO task_result_deliveries
       (delivery_id, conversation_id, task_run_id, payload_json, status, next_attempt_at, created_at, notified_at,
        reply_payload_json, reply_status)
     VALUES (?, ?, ?, ?, 'delivered', ?, ?, ?, ?, 'pending')
     ON CONFLICT(task_run_id, conversation_id) DO UPDATE SET
       reply_payload_json = excluded.reply_payload_json, reply_status = 'pending'
     WHERE task_result_deliveries.reply_payload_json IS NULL`,
  ).run(
    input.deliveryId,
    input.conversationId,
    input.taskRunId,
    input.deliveryPayloadJson,
    input.now,
    input.now,
    input.now,
    input.replyPayloadJson,
  );
}

export function getTaskVersionForReply(
  taskId: string,
  db: DatabaseSync = getSqliteDatabase(),
): number {
  const row = db.prepare('SELECT version FROM tasks WHERE task_id = ?').get(taskId) as { version: number };
  return row.version;
}

export function getTaskValidationStateForReply(
  taskId: string,
  db: DatabaseSync = getSqliteDatabase(),
): { version: number; resolution: string | null; latest_contract_version: number } | undefined {
  return db.prepare(
    'SELECT version, resolution, latest_contract_version FROM tasks WHERE task_id = ?',
  ).get(taskId) as { version: number; resolution: string | null; latest_contract_version: number } | undefined;
}

export function getPersonalRequestValidationStateForReply(
  requestId: string,
  db: DatabaseSync = getSqliteDatabase(),
): { state: string; transcript_id: string } | undefined {
  return db.prepare(
    'SELECT state, transcript_id FROM personal_requests WHERE request_id = ?',
  ).get(requestId) as { state: string; transcript_id: string } | undefined;
}

export function readOriginalSessionRequestContent(
  conversationId: string,
  requestInputId: string,
  db: DatabaseSync = getSqliteDatabase(),
): string | undefined {
  const input = db.prepare(
    'SELECT content, run_id FROM session_inputs WHERE conversation_id = ? AND (id = ? OR client_message_id = ?)',
  ).get(conversationId, requestInputId, requestInputId) as { content: string; run_id: string | null } | undefined;
  if (!input) return undefined;
  const additions = input.run_id
    ? (db.prepare(
      `SELECT content FROM session_inputs
       WHERE conversation_id = ? AND target_run_id = ? AND interrupt_requested = 1
       ORDER BY position, created_at_ms, id`,
    ).all(conversationId, input.run_id) as Array<{ content: string }>)
    : [];
  return [input.content, ...additions.map((row) => row.content)].join('\n\n');
}

export function listOverduePendingReplies(
  createdAtBefore: number,
  db: DatabaseSync = getSqliteDatabase(),
): Array<{ delivery_id: string; conversation_id: string; created_at: number; reply_payload_json: string }> {
  return db.prepare(
    `SELECT delivery_id, conversation_id, created_at, reply_payload_json FROM task_result_deliveries
     WHERE status = 'delivered' AND reply_status IN ('pending','generating','ready')
       AND reply_payload_json IS NOT NULL AND created_at <= ?
     ORDER BY created_at LIMIT 20`,
  ).all(createdAtBefore) as Array<{
    delivery_id: string;
    conversation_id: string;
    created_at: number;
    reply_payload_json: string;
  }>;
}

export function isReplyStillEligibleForFallback(
  deliveryId: string,
  db: DatabaseSync = getSqliteDatabase(),
): boolean {
  return Boolean(
    db.prepare(
      `SELECT 1 FROM task_result_deliveries
       WHERE delivery_id = ? AND status = 'delivered' AND reply_status IN ('pending','generating','ready')`,
    ).get(deliveryId),
  );
}

export function markReplyStale(
  deliveryId: string,
  options?: { leaseToken?: string | null; clearLease?: boolean },
  db: DatabaseSync = getSqliteDatabase(),
): void {
  if (options?.leaseToken !== undefined) {
    db.prepare(
      "UPDATE task_result_deliveries SET reply_status = 'stale' WHERE delivery_id = ? AND reply_lease_token = ?",
    ).run(deliveryId, options.leaseToken);
    return;
  }
  if (options?.clearLease) {
    db.prepare(
      "UPDATE task_result_deliveries SET reply_status = 'stale', reply_lease_token = NULL, reply_lease_until = 0 WHERE delivery_id = ?",
    ).run(deliveryId);
    return;
  }
  db.prepare("UPDATE task_result_deliveries SET reply_status = 'stale' WHERE delivery_id = ?").run(deliveryId);
}

export function markReplyDeliveredWithEntry(
  deliveryId: string,
  entryId: string,
  options?: { replyText?: string; clearLease?: boolean },
  db: DatabaseSync = getSqliteDatabase(),
): void {
  if (options?.clearLease) {
    db.prepare(
      `UPDATE task_result_deliveries SET reply_status = 'delivered', reply_message_entry_id = ?, reply_text = ?,
         reply_lease_token = NULL, reply_lease_until = 0 WHERE delivery_id = ?`,
    ).run(entryId, options.replyText ?? null, deliveryId);
    return;
  }
  db.prepare(
    "UPDATE task_result_deliveries SET reply_status = 'delivered', reply_message_entry_id = ? WHERE delivery_id = ?",
  ).run(entryId, deliveryId);
}

export function linkPersonalRequestDeliveryEntry(
  requestId: string,
  entryId: string,
  db: DatabaseSync = getSqliteDatabase(),
): void {
  db.prepare(
    'UPDATE personal_requests SET delivery_entry_id = ? WHERE request_id = ?',
  ).run(entryId, requestId);
}

export function listClaimedGeneratingReplyConversations(
  now: number,
  db: DatabaseSync = getSqliteDatabase(),
): string[] {
  const rows = db.prepare(
    "SELECT conversation_id FROM task_result_deliveries WHERE reply_status = 'generating' AND reply_lease_until > ?",
  ).all(now) as Array<{ conversation_id: string }>;
  return rows.map((row) => row.conversation_id);
}

export function listCandidateReplyRows(
  now: number,
  limit = 128,
  db: DatabaseSync = getSqliteDatabase(),
): PersonalReplyDeliveryRow[] {
  return db.prepare(
    `SELECT delivery_id, reply_payload_json AS payload_json,
       conversation_id, reply_context_revision AS context_revision, reply_status AS status, reply_lease_token AS lease_token, reply_text AS text,
       reply_draft_transcript_id AS draft_transcript_id, reply_message_entry_id AS message_entry_id,
       created_at,
       reply_attempts AS attempts FROM task_result_deliveries WHERE status = 'delivered' AND reply_attempts < 8 AND reply_next_attempt_at <= ? AND reply_lease_until <= ? AND
       (reply_status IN ('pending','ready') OR (reply_status = 'generating' AND reply_lease_until <= ?) OR (reply_status = 'delivered' AND reply_notified_at IS NULL))
       ORDER BY created_at LIMIT ?`,
  ).all(now, now, now, limit) as unknown as PersonalReplyDeliveryRow[];
}

export function acquireReplyLease(
  deliveryId: string,
  leaseUntil: number,
  db: DatabaseSync = getSqliteDatabase(),
): string {
  const token = randomUUID();
  db.prepare(
    `UPDATE task_result_deliveries SET reply_lease_token = ?, reply_lease_until = ?, reply_status = CASE
       WHEN reply_status IN ('pending','generating') THEN 'generating' ELSE reply_status END WHERE delivery_id = ?`,
  ).run(token, leaseUntil, deliveryId);
  return token;
}

export function releaseReplyToPending(
  deliveryId: string,
  options: { leaseToken?: string | null; clearDraft?: boolean },
  db: DatabaseSync = getSqliteDatabase(),
): void {
  if (options.clearDraft) {
    db.prepare(
      "UPDATE task_result_deliveries SET reply_status = 'pending', reply_text = NULL, reply_context_revision = NULL, reply_lease_until = 0 WHERE delivery_id = ?",
    ).run(deliveryId);
    return;
  }
  db.prepare(
    "UPDATE task_result_deliveries SET reply_status = 'pending', reply_lease_until = 0 WHERE delivery_id = ? AND reply_lease_token = ?",
  ).run(deliveryId, options.leaseToken ?? null);
}

export function ownsReplyLease(
  deliveryId: string,
  leaseToken: string | null,
  db: DatabaseSync = getSqliteDatabase(),
): boolean {
  return Boolean(
    db.prepare(
      'SELECT 1 FROM task_result_deliveries WHERE delivery_id = ? AND reply_lease_token = ?',
    ).get(deliveryId, leaseToken),
  );
}

export function saveReadyReplyDraft(
  input: {
    deliveryId: string;
    leaseToken: string | null;
    text: string | null;
    transcriptId: string | null;
    contextRevision: number;
  },
  db: DatabaseSync = getSqliteDatabase(),
): void {
  db.prepare(
    "UPDATE task_result_deliveries SET reply_text = ?, reply_draft_transcript_id = ?, reply_context_revision = ?, reply_status = 'ready' WHERE delivery_id = ? AND reply_lease_token = ?",
  ).run(input.text, input.transcriptId, input.contextRevision, input.deliveryId, input.leaseToken);
}

export function getReplyLeaseState(
  deliveryId: string,
  db: DatabaseSync = getSqliteDatabase(),
): { status: string; lease_token: string | null } | undefined {
  return db.prepare(
    'SELECT reply_status AS status, reply_lease_token AS lease_token FROM task_result_deliveries WHERE delivery_id = ?',
  ).get(deliveryId) as { status: string; lease_token: string | null } | undefined;
}

export function extendReplyLease(
  deliveryId: string,
  leaseToken: string | null,
  leaseUntil: number,
  db: DatabaseSync = getSqliteDatabase(),
): void {
  db.prepare(
    'UPDATE task_result_deliveries SET reply_lease_until = ? WHERE delivery_id = ? AND reply_lease_token = ?',
  ).run(leaseUntil, deliveryId, leaseToken);
}

export function markReplyNotified(
  deliveryId: string,
  notifiedAt = Date.now(),
  db: DatabaseSync = getSqliteDatabase(),
): void {
  db.prepare(
    'UPDATE task_result_deliveries SET reply_notified_at = ?, reply_lease_until = 0 WHERE delivery_id = ?',
  ).run(notifiedAt, deliveryId);
}

export function markPersonalRequestReplyNotified(
  requestId: string,
  taskRunId: string,
  notifiedAt = Date.now(),
  db: DatabaseSync = getSqliteDatabase(),
): void {
  db.prepare(
    `UPDATE personal_requests SET notified_at = ? WHERE request_id = ?
     AND (json_extract(parameters_json, '$.taskRunId') IS NULL OR json_extract(parameters_json, '$.taskRunId') = ?)`,
  ).run(notifiedAt, requestId, taskRunId);
}

export function recordReplyFailure(
  deliveryId: string,
  leaseToken: string | null,
  nextAttemptAt: number,
  errorMessage: string,
  db: DatabaseSync = getSqliteDatabase(),
): void {
  db.prepare(
    `UPDATE task_result_deliveries SET reply_attempts = reply_attempts + 1, reply_next_attempt_at = ?, reply_last_error = ?, reply_lease_until = 0
     WHERE delivery_id = ? AND reply_lease_token = ?`,
  ).run(nextAttemptAt, errorMessage, deliveryId, leaseToken);
}
