import type { DatabaseSync } from 'node:sqlite';

import { getSqliteDatabase } from '../storage/sqlite/transaction.js';

export type PersonalResultDeliveryRow = {
  delivery_id: string;
  payload_json: string;
  reply_payload_json: string | null;
  status: string;
};

export type PersonalResultDocumentRow = {
  document_id: string;
  status: string;
  content_revision: string | null;
  sections_json: string;
  limitations_json: string;
  fingerprint: string | null;
  error: string | null;
  length: number;
  lease_until: number;
};

export function readMainSqliteDatabasePath(
  db: DatabaseSync = getSqliteDatabase(),
): string {
  return (db.prepare('PRAGMA database_list').all() as Array<{ name: string; file: string }>)
    .find((row) => row.name === 'main')!.file;
}

export function hasTaskOriginConversationLink(
  taskId: string,
  conversationId: string,
  db: DatabaseSync = getSqliteDatabase(),
): boolean {
  return Boolean(
    db.prepare(
      'SELECT 1 FROM task_origin_links WHERE task_id = ? AND conversation_id = ?',
    ).get(taskId, conversationId),
  );
}

export function findConversationResultDelivery(
  resultId: string,
  conversationId: string,
  db: DatabaseSync = getSqliteDatabase(),
): PersonalResultDeliveryRow | undefined {
  return db.prepare(
    `SELECT delivery_id, payload_json, reply_payload_json, status FROM task_result_deliveries
     WHERE delivery_id = ? AND conversation_id = ? AND status IN ('pending','delivered','stale','failed')`,
  ).get(resultId, conversationId) as PersonalResultDeliveryRow | undefined;
}

export function hasExactConversationDelivery(
  conversationId: string,
  deliveryId: string,
  db: DatabaseSync = getSqliteDatabase(),
): boolean {
  return Boolean(
    db.prepare(
      'SELECT 1 FROM task_result_deliveries WHERE conversation_id = ? AND delivery_id = ?',
    ).get(conversationId, deliveryId),
  );
}

export function listTaskDeliveriesForTranscript(
  taskId: string,
  conversationId: string,
  originTranscriptId: string,
  db: DatabaseSync = getSqliteDatabase(),
): Array<{ delivery_id: string; status: string }> {
  return db.prepare(
    `SELECT delivery.delivery_id, delivery.status FROM task_runs run
     JOIN task_result_deliveries delivery ON delivery.task_run_id = run.run_id
     WHERE run.task_id = ? AND delivery.conversation_id = ?
       AND json_extract(delivery.payload_json, '$.originTranscriptId') = ? LIMIT 2`,
  ).all(taskId, conversationId, originTranscriptId) as Array<{ delivery_id: string; status: string }>;
}

export function getTaskContractAndResolution(
  taskId: string,
  db: DatabaseSync = getSqliteDatabase(),
): { latest_contract_version: number; resolution: string | null } {
  return db.prepare(
    'SELECT latest_contract_version, resolution FROM tasks WHERE task_id = ?',
  ).get(taskId) as { latest_contract_version: number; resolution: string | null };
}

export function getLatestRootRunStatus(
  taskId: string,
  db: DatabaseSync = getSqliteDatabase(),
): { run_id: string; status: string } | undefined {
  return db.prepare(
    'SELECT run_id, status FROM task_runs WHERE task_id = ? AND parent_run_id IS NULL ORDER BY queued_at DESC, rowid DESC LIMIT 1',
  ).get(taskId) as { run_id: string; status: string } | undefined;
}

export function getMaxOwnerInstructionSequence(
  taskId: string,
  db: DatabaseSync = getSqliteDatabase(),
): number {
  const row = db.prepare(
    "SELECT COALESCE(MAX(sequence),0) AS n FROM task_collaboration_entries WHERE task_id = ? AND author_kind IN ('main_agent','user') AND kind IN ('instruction','answer')",
  ).get(taskId) as { n?: number } | undefined;
  return Number(row?.n ?? 0);
}

export function getResultDeliveryRetrySnapshot(
  resultId: string,
  db: DatabaseSync = getSqliteDatabase(),
): {
  status: string;
  notified_at: number | null;
  reply_attempts: number;
  reply_notified_at: number | null;
} {
  return db.prepare(
    'SELECT status, notified_at, reply_attempts, reply_notified_at FROM task_result_deliveries WHERE delivery_id = ?',
  ).get(resultId) as {
    status: string;
    notified_at: number | null;
    reply_attempts: number;
    reply_notified_at: number | null;
  };
}

export function requeueExhaustedResultDelivery(
  resultId: string,
  db: DatabaseSync = getSqliteDatabase(),
): void {
  db.prepare(
    `UPDATE task_result_deliveries SET status = CASE WHEN status = 'failed' THEN 'pending' ELSE status END,
       attempts = 0, next_attempt_at = 0, last_error = NULL, notified_at = CASE WHEN status = 'failed' OR notified_at = -1 THEN NULL ELSE notified_at END,
       reply_attempts = 0, reply_next_attempt_at = 0, reply_last_error = NULL, reply_lease_until = 0, reply_lease_token = NULL,
       reply_notified_at = CASE WHEN reply_notified_at = -1 THEN NULL ELSE reply_notified_at END WHERE delivery_id = ?`,
  ).run(resultId);
}

export function listConversationResultMetadataRows(
  conversationId: string,
  taskId: string | undefined,
  limit: number,
  offset: number,
  db: DatabaseSync = getSqliteDatabase(),
): Array<Record<string, unknown>> {
  return db.prepare(
    `SELECT delivery_id, json_extract(payload_json, '$.taskId') AS taskId,
       json_extract(payload_json, '$.taskTitle') AS title, json_extract(payload_json, '$.taskRunId') AS runId,
       status AS deliveryState, json_extract(payload_json, '$.assignmentEpoch') AS assignmentEpoch, json_extract(payload_json, '$.outcome.outcomeId') AS outcomeId,
       json_extract(payload_json, '$.outcome.status') AS status, json_extract(payload_json, '$.resultRevision') AS resultRevision,
       json_extract(payload_json, '$.previousResultId') AS previousResultId, created_at AS createdAt
     FROM task_result_deliveries WHERE conversation_id = ? AND status IN ('pending','delivered','stale','failed')
       AND (? IS NULL OR json_extract(payload_json, '$.taskId') = ?)
     ORDER BY created_at DESC, delivery_id DESC LIMIT ? OFFSET ?`,
  ).all(conversationId, taskId ?? null, taskId ?? null, limit, offset) as Array<Record<string, unknown>>;
}

export function findPersonalResultDocument(
  documentId: string,
  db: DatabaseSync = getSqliteDatabase(),
): PersonalResultDocumentRow | undefined {
  return db.prepare(
    `SELECT document_id, status, content_revision, sections_json, limitations_json, fingerprint,
       error, length(content) AS length, lease_until FROM personal_result_documents WHERE document_id = ?`,
  ).get(documentId) as PersonalResultDocumentRow | undefined;
}

export function failPendingResultDocumentLease(
  documentId: string,
  lease: string,
  errorMessage: string,
  db: DatabaseSync = getSqliteDatabase(),
): boolean {
  const changed = db.prepare(
    `UPDATE personal_result_documents SET status = 'failed', error = ?,
       lease_until = 0 WHERE document_id = ? AND status = 'pending' AND lease_token = ?`,
  ).run(errorMessage, documentId, lease);
  return changed.changes > 0;
}

export function releasePendingProcessDocumentLeases(
  pid: number,
  db: DatabaseSync = getSqliteDatabase(),
): void {
  db.prepare(
    "UPDATE personal_result_documents SET lease_until = 0 WHERE status = 'pending' AND lease_token LIKE ?",
  ).run(`${pid}:%`);
}

export function getResultDocumentLeaseToken(
  documentId: string,
  db: DatabaseSync = getSqliteDatabase(),
): string | null | undefined {
  const row = db.prepare(
    'SELECT lease_token FROM personal_result_documents WHERE document_id = ?',
  ).get(documentId) as { lease_token?: string | null } | undefined;
  return row?.lease_token;
}

export function clearDeadOwnerDocumentLease(
  documentId: string,
  leaseToken: string,
  db: DatabaseSync = getSqliteDatabase(),
): void {
  db.prepare(
    'UPDATE personal_result_documents SET lease_until = 0 WHERE document_id = ? AND lease_token = ?',
  ).run(documentId, leaseToken);
}

export function claimResultDocumentPreparation(
  input: {
    documentId: string;
    deliveryId: string;
    sourceId: string;
    parserVersion: number;
    lease: string;
    leaseUntil: number;
    now: number;
  },
  db: DatabaseSync = getSqliteDatabase(),
): boolean {
  const claimed = db.prepare(
    `INSERT INTO personal_result_documents(document_id, delivery_id, source_id, status, parser_version, lease_token, lease_until)
     VALUES (?, ?, ?, 'pending', ?, ?, ?) ON CONFLICT(document_id) DO UPDATE SET lease_token = excluded.lease_token,
     lease_until = excluded.lease_until WHERE personal_result_documents.status = 'pending' AND personal_result_documents.lease_until <= ?`,
  ).run(
    input.documentId,
    input.deliveryId,
    input.sourceId,
    input.parserVersion,
    input.lease,
    input.leaseUntil,
    input.now,
  );
  return claimed.changes > 0;
}

export function listResultDocumentSections(
  documentId: string,
  limit: number,
  offset: number,
  db: DatabaseSync = getSqliteDatabase(),
): Array<Record<string, unknown>> {
  return db.prepare(
    'SELECT * FROM personal_result_sections WHERE document_id = ? ORDER BY ordinal LIMIT ? OFFSET ?',
  ).all(documentId, limit, offset) as Array<Record<string, unknown>>;
}

export function searchResultDocumentText(
  documentId: string,
  ftsQuery: string,
  limit: number,
  offset: number,
  db: DatabaseSync = getSqliteDatabase(),
): Array<{ offset: number; text: string }> {
  return db.prepare(
    `SELECT CAST(start_offset AS INTEGER) AS offset, text
     FROM personal_result_search WHERE personal_result_search MATCH ? AND document_id = ?
     ORDER BY CAST(start_offset AS INTEGER) LIMIT ? OFFSET ?`,
  ).all(ftsQuery, documentId, limit, offset) as Array<{ offset: number; text: string }>;
}

export function findResultSectionContainingOffset(
  documentId: string,
  hitOffset: number,
  db: DatabaseSync = getSqliteDatabase(),
): string | undefined {
  const row = db.prepare(
    `SELECT section_id FROM personal_result_sections WHERE document_id = ?
     AND start_offset <= ? AND start_offset + char_length > ? ORDER BY ordinal DESC LIMIT 1`,
  ).get(documentId, hitOffset, hitOffset) as { section_id?: string } | undefined;
  return row?.section_id;
}

export function findResultDocumentSection(
  documentId: string,
  sectionId: string,
  db: DatabaseSync = getSqliteDatabase(),
): Record<string, unknown> | undefined {
  return db.prepare(
    'SELECT * FROM personal_result_sections WHERE document_id = ? AND section_id = ?',
  ).get(documentId, sectionId) as Record<string, unknown> | undefined;
}

export function readResultDocumentSubstring(
  documentId: string,
  oneBasedStart: number,
  count: number,
  db: DatabaseSync = getSqliteDatabase(),
): string {
  const row = db.prepare(
    'SELECT substr(content, ?, ?) AS text FROM personal_result_documents WHERE document_id = ?',
  ).get(oneBasedStart, count, documentId) as { text: string };
  return row.text;
}

export function getResultReadWaitRequestsJson(
  inputId: string,
  db: DatabaseSync = getSqliteDatabase(),
): string | undefined {
  const row = db.prepare(
    'SELECT requests_json FROM personal_result_read_waits WHERE input_id = ?',
  ).get(inputId) as { requests_json: string } | undefined;
  return row?.requests_json;
}

export function upsertResultReadWait(
  inputId: string,
  conversationId: string,
  transcriptId: string,
  requestsJson: string,
  db: DatabaseSync = getSqliteDatabase(),
): void {
  db.prepare(
    `INSERT INTO personal_result_read_waits(input_id, conversation_id, transcript_id, requests_json)
     VALUES (?, ?, ?, ?) ON CONFLICT(input_id) DO UPDATE SET requests_json = excluded.requests_json`,
  ).run(inputId, conversationId, transcriptId, requestsJson);
}

export function listActiveResultReadWaits(
  limit = 20,
  db: DatabaseSync = getSqliteDatabase(),
): Array<{
  input_id: string;
  conversation_id: string;
  transcript_id: string;
  requests_json: string;
  status: string;
}> {
  return db.prepare(
    "SELECT * FROM personal_result_read_waits WHERE status IN ('pending','queued') LIMIT ?",
  ).all(limit) as Array<{
    input_id: string;
    conversation_id: string;
    transcript_id: string;
    requests_json: string;
    status: string;
  }>;
}

export function setResultReadWaitStatus(
  inputId: string,
  status: string,
  db: DatabaseSync = getSqliteDatabase(),
): void {
  db.prepare(
    'UPDATE personal_result_read_waits SET status = ? WHERE input_id = ?',
  ).run(status, inputId);
}
