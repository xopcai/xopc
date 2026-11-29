import type { DatabaseSync } from 'node:sqlite';

import { getSqliteDatabase } from '../storage/sqlite/transaction.js';
import { isXopcDatabaseOpen } from '../storage/sqlite/connection.js';
import type { TaskNotificationPreference } from '../tasks/task-notification-preference.js';
import type { PersonalRequestResult } from './request-result.js';

export type PersonalRequestState = 'preflighting' | 'waiting_connection' | 'queued' | 'running' | 'completed' | 'failed' | 'cancelled';
export interface PersonalRequest {
  requestId: string;
  conversationId: string;
  transcriptId: string;
  inputId: string;
  objective: string;
  connectorId: string;
  executorAgentId: string;
  accountId?: string;
  parameters: { acceptancePolicy?: 'verified_auto' | 'manual'; brief?: string; allocate?: boolean; notificationPreference?: TaskNotificationPreference; dueAt?: number; taskRunId?: string; cancellationCleanupCompleted?: boolean; timeRange?: { from: string; to: string; timezone: string; expression: string } };
  state: PersonalRequestState;
  connectionWaitId?: string;
  taskId?: string;
  version: number;
  createdAt: number;
  updatedAt: number;
  result?: PersonalRequestResult;
}

type Row = {
  request_id: string; conversation_id: string; transcript_id: string; input_id: string;
  objective: string; connector_id: string; executor_agent_id: string; account_id: string | null;
  parameters_json: string; state: PersonalRequestState; connection_wait_id: string | null;
  task_id: string | null; version: number; created_at: number; updated_at: number; result_json: string | null;
};
function fromRow(row: Row): PersonalRequest {
  return { requestId: row.request_id, conversationId: row.conversation_id, transcriptId: row.transcript_id,
    inputId: row.input_id, objective: row.objective, connectorId: row.connector_id,
    executorAgentId: row.executor_agent_id, accountId: row.account_id ?? undefined,
    parameters: JSON.parse(row.parameters_json), state: row.state,
    connectionWaitId: row.connection_wait_id ?? undefined, taskId: row.task_id ?? undefined,
    version: row.version, createdAt: row.created_at, updatedAt: row.updated_at,
    ...(row.result_json ? { result: JSON.parse(row.result_json) } : {}) };
}
export function getPersonalRequest(requestId: string): PersonalRequest | undefined {
  if (!isXopcDatabaseOpen()) return undefined;
  const row = getSqliteDatabase().prepare('SELECT * FROM personal_requests WHERE request_id = ?').get(requestId) as Row | undefined;
  return row ? fromRow(row) : undefined;
}
export function personalRequestForWait(waitId: string): PersonalRequest | undefined {
  if (!isXopcDatabaseOpen()) return undefined;
  const row = getSqliteDatabase().prepare('SELECT * FROM personal_requests WHERE connection_wait_id = ?').get(waitId) as Row | undefined;
  return row ? fromRow(row) : undefined;
}
export function personalRequestForTask(taskId: string): PersonalRequest | undefined {
  if (!isXopcDatabaseOpen()) return undefined;
  const row = getSqliteDatabase().prepare('SELECT * FROM personal_requests WHERE task_id = ?').get(taskId) as Row | undefined;
  return row ? fromRow(row) : undefined;
}
export function personalRequestForExecution(conversationId: string): PersonalRequest | undefined {
  if (!isXopcDatabaseOpen()) return undefined;
  const row = getSqliteDatabase().prepare(`SELECT request.* FROM personal_requests request
    JOIN task_sessions session ON session.task_id = request.task_id
    JOIN task_conversation_state state ON state.task_id = session.task_id
      AND state.active_conversation_id = session.conversation_id AND state.assignment_epoch = session.assignment_epoch
    WHERE session.conversation_id = ? AND session.role = 'execution' AND session.status = 'active'
    ORDER BY session.created_at DESC LIMIT 1`).get(conversationId) as Row | undefined;
  return row ? fromRow(row) : undefined;
}
export function listPersonalRequests(conversationId: string, limit = 50, offset = 0): PersonalRequest[] {
  return (getSqliteDatabase().prepare('SELECT * FROM personal_requests WHERE conversation_id = ? ORDER BY created_at DESC, request_id DESC LIMIT ? OFFSET ?')
    .all(conversationId, Math.max(1, Math.min(50, limit)), Math.max(0, offset)) as Row[]).map(fromRow);
}
export function listPersonalRequestsWithoutTask(conversationId: string, limit: number, offset: number, query = '') {
  const db = getSqliteDatabase();
  const filter = `FROM personal_requests WHERE conversation_id = ? AND task_id IS NULL
    AND (? = '' OR instr(lower(objective), lower(?)) > 0 OR instr(lower(connector_id), lower(?)) > 0)`;
  const bindings = [conversationId, query, query, query];
  const { total } = db.prepare(`SELECT count(*) AS total ${filter}`).get(...bindings) as { total: number };
  const rows = db.prepare(`SELECT * ${filter} ORDER BY updated_at DESC, request_id DESC LIMIT ? OFFSET ?`)
    .all(...bindings, limit, offset) as Row[];
  return { total, items: rows.map(fromRow) };
}

export function updatePersonalRequest(request: PersonalRequest, patch: Partial<Pick<PersonalRequest,
  'executorAgentId' | 'state' | 'connectionWaitId' | 'accountId' | 'taskId' | 'objective' | 'connectorId' | 'parameters'>>): PersonalRequest {
  const next = { ...request, ...patch, version: request.version + 1, updatedAt: Date.now() };
  const result = getSqliteDatabase().prepare(`UPDATE personal_requests SET executor_agent_id = ?, state = ?, connection_wait_id = ?,
    account_id = ?, task_id = ?, objective = ?, connector_id = ?, parameters_json = ?, version = ?, updated_at = ?
    WHERE request_id = ? AND version = ?`).run(next.executorAgentId, next.state, next.connectionWaitId ?? null, next.accountId ?? null,
    next.taskId ?? null, next.objective, next.connectorId, JSON.stringify(next.parameters), next.version,
    next.updatedAt, request.requestId, request.version);
  if (!result.changes) throw new Error('PERSONAL_REQUEST_CHANGED');
  return next;
}

export function resetPersonalRequestDeliveryState(
  requestId: string,
  db: DatabaseSync = getSqliteDatabase(),
): void {
  db.prepare(
    `UPDATE personal_requests SET result_json = NULL, result_run_id = NULL, delivery_entry_id = NULL,
      notified_at = NULL, delivery_attempts = 0, delivery_next_attempt_at = 0, delivery_error = NULL
     WHERE request_id = ?`,
  ).run(requestId);
}

export function findPersonalRequestByIdempotencyKey(
  conversationId: string,
  transcriptId: string,
  idempotencyKey: string,
  db: DatabaseSync = getSqliteDatabase(),
): { requestId: string; requestHash: string } | undefined {
  const row = db.prepare(
    `SELECT request_id, request_hash FROM personal_requests
     WHERE conversation_id = ? AND transcript_id = ? AND idempotency_key = ?`,
  ).get(conversationId, transcriptId, idempotencyKey) as
    | { request_id: string; request_hash: string }
    | undefined;
  return row ? { requestId: row.request_id, requestHash: row.request_hash } : undefined;
}

export function insertPersonalRequest(
  input: {
    requestId: string;
    conversationId: string;
    transcriptId: string;
    inputId: string;
    idempotencyKey: string;
    requestHash: string;
    objective: string;
    connectorId: string;
    executorAgentId: string;
    accountId?: string;
    parametersJson: string;
    now: number;
  },
  db: DatabaseSync = getSqliteDatabase(),
): void {
  db.prepare(
    `INSERT INTO personal_requests(request_id, conversation_id, transcript_id, input_id,
      idempotency_key, request_hash, objective, connector_id, executor_agent_id, account_id, parameters_json,
      state, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,'preflighting',?,?)`,
  ).run(
    input.requestId,
    input.conversationId,
    input.transcriptId,
    input.inputId,
    input.idempotencyKey,
    input.requestHash,
    input.objective,
    input.connectorId,
    input.executorAgentId,
    input.accountId ?? null,
    input.parametersJson,
    input.now,
    input.now,
  );
}

export function findPersonalRequestStoredResult(
  requestId: string,
  db: DatabaseSync = getSqliteDatabase(),
): { result_json: string | null; result_run_id: string | null } {
  return db.prepare(
    'SELECT result_json, result_run_id FROM personal_requests WHERE request_id = ?',
  ).get(requestId) as { result_json: string | null; result_run_id: string | null };
}
