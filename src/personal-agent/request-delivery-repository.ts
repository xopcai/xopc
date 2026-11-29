import type { DatabaseSync } from 'node:sqlite';

import { getSqliteDatabase } from '../storage/sqlite/transaction.js';

export function listPendingContinuationWaits(
  db: DatabaseSync = getSqliteDatabase(),
): Array<{ id: string; request_id: string }> {
  return db.prepare(
    `SELECT wait.id, request.request_id FROM session_connection_waits wait
     JOIN personal_requests request ON request.connection_wait_id = wait.id
     WHERE wait.status = 'closed' AND json_extract(wait.data_json, '$.resolution') = 'continued'
       AND json_extract(wait.data_json, '$.personalResumeFeedback.notifiedAt') IS NULL
     ORDER BY request.created_at LIMIT 50`,
  ).all() as Array<{ id: string; request_id: string }>;
}

export function markConnectionWaitResumeNotified(
  waitId: string,
  notifiedAt = Date.now(),
  db: DatabaseSync = getSqliteDatabase(),
): void {
  db.prepare(
    "UPDATE session_connection_waits SET data_json = json_set(data_json, '$.personalResumeFeedback.notifiedAt', ?) WHERE id = ?",
  ).run(notifiedAt, waitId);
}

export function getConnectionWaitResumeEntryId(
  waitId: string,
  db: DatabaseSync = getSqliteDatabase(),
): string | null {
  const row = db.prepare(
    "SELECT json_extract(data_json, '$.personalResumeFeedback.entryId') AS entry_id FROM session_connection_waits WHERE id = ?",
  ).get(waitId) as { entry_id: string | null };
  return row.entry_id;
}

export function setConnectionWaitResumeEntryId(
  waitId: string,
  entryId: string,
  db: DatabaseSync = getSqliteDatabase(),
): void {
  db.prepare(
    "UPDATE session_connection_waits SET data_json = json_set(data_json, '$.personalResumeFeedback.entryId', ?) WHERE id = ?",
  ).run(entryId, waitId);
}

export function recordConnectionWaitResumeError(
  waitId: string,
  errorMessage: string,
  db: DatabaseSync = getSqliteDatabase(),
): boolean {
  const changed = db.prepare(
    `UPDATE session_connection_waits
     SET data_json = json_set(data_json, '$.personalResumeFeedback.error', ?)
     WHERE id = ? AND COALESCE(json_extract(data_json, '$.personalResumeFeedback.error'), '') != ?`,
  ).run(errorMessage, waitId, errorMessage);
  return changed.changes > 0;
}

export function listDeliverablePersonalRequests(
  now = Date.now(),
  db: DatabaseSync = getSqliteDatabase(),
): Array<{ request_id: string; delivery_attempts: number }> {
  return db.prepare(
    `SELECT request_id, delivery_attempts FROM personal_requests request WHERE task_id IS NOT NULL
     AND state != 'cancelled' AND notified_at IS NULL AND delivery_attempts < 8 AND delivery_next_attempt_at <= ? AND EXISTS
     (SELECT 1 FROM task_runs run WHERE run.run_id = (SELECT latest.run_id FROM task_runs latest
       WHERE latest.task_id = request.task_id AND latest.parent_run_id IS NULL ORDER BY latest.queued_at DESC, latest.rowid DESC LIMIT 1)
       AND run.status IN ('succeeded','failed','cancelled')
       AND NOT EXISTS (SELECT 1 FROM task_result_deliveries delivery WHERE delivery.task_run_id = run.run_id
         AND json_extract(delivery.reply_payload_json, '$.requestId') = request.request_id))
     ORDER BY created_at LIMIT 50`,
  ).all(now) as Array<{ request_id: string; delivery_attempts: number }>;
}

export function getPersonalRequestDeliverySnapshot(
  requestId: string,
  db: DatabaseSync = getSqliteDatabase(),
): { result_json: string | null; result_run_id: string | null; delivery_entry_id: string | null } {
  return db.prepare(
    'SELECT result_json, result_run_id, delivery_entry_id FROM personal_requests WHERE request_id = ?',
  ).get(requestId) as {
    result_json: string | null;
    result_run_id: string | null;
    delivery_entry_id: string | null;
  };
}

export function markPersonalRequestNotified(
  requestId: string,
  notifiedAt = Date.now(),
  db: DatabaseSync = getSqliteDatabase(),
): void {
  db.prepare('UPDATE personal_requests SET notified_at = ? WHERE request_id = ?').run(notifiedAt, requestId);
}

export function findLatestWorkerRequestPublicationSequence(
  taskId: string,
  runId: string,
  requestId: string,
  db: DatabaseSync = getSqliteDatabase(),
): number | undefined {
  const row = db.prepare(
    `SELECT sequence FROM task_collaboration_entries
     WHERE task_id = ? AND task_run_id = ? AND author_kind = 'worker_agent' AND kind = 'result'
       AND idempotency_key LIKE ? ORDER BY sequence DESC LIMIT 1`,
  ).get(taskId, runId, `personal-request-result:${requestId}:${runId}:%`) as { sequence: number } | undefined;
  return row?.sequence;
}

export function hasFinalizedTaskResultAtSequence(
  runId: string,
  assignmentEpoch: number,
  instructionSequence: number,
  db: DatabaseSync = getSqliteDatabase(),
): boolean {
  return Boolean(
    db.prepare(
      `SELECT 1 FROM task_results
       WHERE run_id = ? AND assignment_epoch = ? AND instruction_sequence = ? AND finalized_at IS NOT NULL`,
    ).get(runId, assignmentEpoch, instructionSequence),
  );
}

export function setPersonalRequestDeliveryEntryId(
  requestId: string,
  entryId: string,
  db: DatabaseSync = getSqliteDatabase(),
): void {
  db.prepare(
    'UPDATE personal_requests SET delivery_entry_id = ? WHERE request_id = ?',
  ).run(entryId, requestId);
}

export function silenceRedundantMainUpdatesForPersonalRequest(
  runId: string,
  needsUser: boolean,
  now = Date.now(),
  db: DatabaseSync = getSqliteDatabase(),
): void {
  db.prepare(
    `UPDATE task_main_update_deliveries SET status = 'delivered', decision = 'silent',
       decision_reason = 'Personal request result delivered', updated_at = ? WHERE entry_id IN
       (SELECT entry_id FROM task_collaboration_entries WHERE task_run_id = ?
         AND (kind = 'result' OR (? = 0 AND kind = 'failure' AND author_id = 'task-run')))`,
  ).run(now, runId, needsUser ? 1 : 0);
}

export function getPersonalRequestNotificationState(
  requestId: string,
  db: DatabaseSync = getSqliteDatabase(),
): { delivery_entry_id: string | null; notified_at: number | null } {
  return db.prepare(
    'SELECT delivery_entry_id, notified_at FROM personal_requests WHERE request_id = ?',
  ).get(requestId) as { delivery_entry_id: string | null; notified_at: number | null };
}

export function recordPersonalRequestDeliveryFailure(
  requestId: string,
  nextAttemptAt: number,
  errorMessage: string,
  db: DatabaseSync = getSqliteDatabase(),
): void {
  db.prepare(
    `UPDATE personal_requests SET delivery_attempts = delivery_attempts + 1,
       delivery_next_attempt_at = ?, delivery_error = ? WHERE request_id = ?`,
  ).run(nextAttemptAt, errorMessage, requestId);
}
