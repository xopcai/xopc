import crypto from 'node:crypto';

import { getSqliteDatabase, runSqliteWriteTransaction } from './transaction.js';

export type ToolSideEffectLevel = 'read_only' | 'idempotent' | 'reconcilable' | 'irreversible';
export type ToolJournalStatus = 'started' | 'completed' | 'failed' | 'skipped_by_user';

export interface ToolExecutionJournalEntry {
  id: string;
  conversationId: string;
  transcriptId: string;
  runId: string;
  toolCallId: string;
  toolName: string;
  argsHash: string;
  args: unknown;
  sideEffectLevel: ToolSideEffectLevel;
  idempotencyKey: string;
  preWorkspaceRev?: string;
  status: ToolJournalStatus;
  result?: unknown;
  error?: string;
  createdAtMs: number;
  updatedAtMs: number;
}

type JournalRow = {
  id: string;
  conversation_id: string;
  transcript_id: string;
  run_id: string;
  tool_call_id: string;
  tool_name: string;
  args_hash: string;
  args_json: string;
  side_effect_level: ToolSideEffectLevel;
  idempotency_key: string;
  pre_workspace_rev: string | null;
  status: ToolJournalStatus;
  result_json: string | null;
  error: string | null;
  created_at_ms: number;
  updated_at_ms: number;
};

function mapRow(row: JournalRow): ToolExecutionJournalEntry {
  return {
    id: row.id,
    conversationId: row.conversation_id,
    transcriptId: row.transcript_id,
    runId: row.run_id,
    toolCallId: row.tool_call_id,
    toolName: row.tool_name,
    argsHash: row.args_hash,
    args: JSON.parse(row.args_json),
    sideEffectLevel: row.side_effect_level,
    idempotencyKey: row.idempotency_key,
    preWorkspaceRev: row.pre_workspace_rev ?? undefined,
    status: row.status,
    result: row.result_json ? JSON.parse(row.result_json) : undefined,
    error: row.error ?? undefined,
    createdAtMs: row.created_at_ms,
    updatedAtMs: row.updated_at_ms,
  };
}

export function canonicalizeToolArgs(args: unknown): string {
  return JSON.stringify(args ?? null, (_key, value) => (
    value && typeof value === 'object' && !Array.isArray(value)
      ? Object.fromEntries(Object.entries(value as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b)))
      : value
  ));
}

export function hashToolArgs(toolName: string, args: unknown): { argsJson: string; argsHash: string } {
  const argsJson = canonicalizeToolArgs(args);
  const argsHash = crypto.createHash('sha256').update(`${toolName}\0${argsJson}`).digest('hex');
  return { argsJson, argsHash };
}

export function deriveToolIdempotencyKey(params: {
  conversationId: string;
  transcriptId: string;
  toolName: string;
  argsHash: string;
  occurrence?: number;
}): string {
  const raw = `${params.conversationId}:${params.transcriptId}:${params.toolName}:${params.argsHash}:${params.occurrence ?? 0}`;
  return crypto.createHash('sha256').update(raw).digest('hex').slice(0, 32);
}

/** Phase 1 of two-phase tool WAL: persist intent before invoking the tool. */
export function beginToolExecutionJournal(input: {
  conversationId: string;
  transcriptId: string;
  runId: string;
  toolCallId: string;
  toolName: string;
  args: unknown;
  sideEffectLevel: ToolSideEffectLevel;
  preWorkspaceRev?: string;
  idempotencyKey?: string;
  now?: number;
}): ToolExecutionJournalEntry {
  const now = input.now ?? Date.now();
  const { argsJson, argsHash } = hashToolArgs(input.toolName, input.args);
  const idempotencyKey = input.idempotencyKey ?? deriveToolIdempotencyKey({
    conversationId: input.conversationId,
    transcriptId: input.transcriptId,
    toolName: input.toolName,
    argsHash,
  });
  return runSqliteWriteTransaction((db) => {
    const existing = db.prepare(`SELECT * FROM tool_execution_journal
      WHERE conversation_id = ? AND transcript_id = ? AND tool_call_id = ?`)
      .get(input.conversationId, input.transcriptId, input.toolCallId) as JournalRow | undefined;
    if (existing) return mapRow(existing);
    const id = crypto.randomUUID();
    db.prepare(`INSERT INTO tool_execution_journal(
        id, conversation_id, transcript_id, run_id, tool_call_id, tool_name, args_hash, args_json,
        side_effect_level, idempotency_key, pre_workspace_rev, status, created_at_ms, updated_at_ms
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'started', ?, ?)`)
      .run(
        id,
        input.conversationId,
        input.transcriptId,
        input.runId,
        input.toolCallId,
        input.toolName,
        argsHash,
        argsJson,
        input.sideEffectLevel,
        idempotencyKey,
        input.preWorkspaceRev ?? null,
        now,
        now,
      );
    return mapRow(db.prepare('SELECT * FROM tool_execution_journal WHERE id = ?').get(id) as JournalRow);
  });
}

/** Phase 2 of two-phase tool WAL: settle started journal entry after tool returns or throws. */
export function settleToolExecutionJournal(input: {
  conversationId: string;
  transcriptId: string;
  toolCallId: string;
  status: 'completed' | 'failed' | 'skipped_by_user';
  result?: unknown;
  error?: string;
  now?: number;
}): boolean {
  const now = input.now ?? Date.now();
  return runSqliteWriteTransaction((db) => {
    const resultJson = input.result !== undefined
      ? JSON.stringify(input.result).slice(0, 64_000)
      : null;
    const res = db.prepare(`UPDATE tool_execution_journal
      SET status = ?, result_json = ?, error = ?, updated_at_ms = ?
      WHERE conversation_id = ? AND transcript_id = ? AND tool_call_id = ?`)
      .run(
        input.status,
        resultJson,
        input.error ? input.error.slice(0, 4_000) : null,
        now,
        input.conversationId,
        input.transcriptId,
        input.toolCallId,
      );
    return Number(res.changes) > 0;
  });
}

/** Find a completed/skipped journal record for the exact same tool call in the active recovery window. */
export function findCompletedToolJournalEntry(params: {
  conversationId: string;
  transcriptId: string;
  toolName: string;
  args: unknown;
  sinceMs?: number;
}): ToolExecutionJournalEntry | undefined {
  const { argsHash } = hashToolArgs(params.toolName, params.args);
  const row = getSqliteDatabase().prepare(`SELECT * FROM tool_execution_journal
    WHERE conversation_id = ? AND transcript_id = ? AND tool_name = ? AND args_hash = ?
      AND status IN ('completed', 'skipped_by_user')
      AND (? IS NULL OR created_at_ms >= ?)
    ORDER BY updated_at_ms DESC LIMIT 1`)
    .get(
      params.conversationId,
      params.transcriptId,
      params.toolName,
      argsHash,
      params.sinceMs ?? null,
      params.sinceMs ?? null,
    ) as JournalRow | undefined;
  return row ? mapRow(row) : undefined;
}

/** List unresolved (in-flight `started`) tool journal rows for a run or conversation transcript. */
export function listUnresolvedToolJournalEntries(params: {
  conversationId: string;
  transcriptId?: string;
  runId?: string;
}): ToolExecutionJournalEntry[] {
  const db = getSqliteDatabase();
  const rows = params.runId
    ? db.prepare(`SELECT * FROM tool_execution_journal
        WHERE conversation_id = ? AND run_id = ? AND status = 'started'
        ORDER BY created_at_ms ASC`).all(params.conversationId, params.runId) as JournalRow[]
    : params.transcriptId
      ? db.prepare(`SELECT * FROM tool_execution_journal
          WHERE conversation_id = ? AND transcript_id = ? AND status = 'started'
          ORDER BY created_at_ms ASC`).all(params.conversationId, params.transcriptId) as JournalRow[]
      : db.prepare(`SELECT * FROM tool_execution_journal
          WHERE conversation_id = ? AND status = 'started'
          ORDER BY created_at_ms ASC`).all(params.conversationId) as JournalRow[];
  return rows.map(mapRow);
}

/** Resolve all `started` journal rows for a conversation/run after explicit user confirmation. */
export function resolveUnresolvedToolJournalEntries(params: {
  conversationId: string;
  transcriptId?: string;
  runId?: string;
  resolution: 'mark_completed' | 'mark_failed';
  note?: string;
  now?: number;
}): number {
  const now = params.now ?? Date.now();
  const nextStatus = params.resolution === 'mark_completed' ? 'skipped_by_user' : 'failed';
  const resultJson = params.resolution === 'mark_completed'
    ? JSON.stringify({ confirmedByUser: true, note: params.note ?? 'Confirmed as already applied by user during recovery.' })
    : null;
  const error = params.resolution === 'mark_failed'
    ? (params.note ?? 'Marked unapplied by user for retry during recovery.')
    : null;
  return runSqliteWriteTransaction((db) => {
    const res = params.runId
      ? db.prepare(`UPDATE tool_execution_journal
          SET status = ?, result_json = COALESCE(?, result_json), error = COALESCE(?, error), updated_at_ms = ?
          WHERE conversation_id = ? AND run_id = ? AND status = 'started'`)
          .run(nextStatus, resultJson, error, now, params.conversationId, params.runId)
      : params.transcriptId
        ? db.prepare(`UPDATE tool_execution_journal
            SET status = ?, result_json = COALESCE(?, result_json), error = COALESCE(?, error), updated_at_ms = ?
            WHERE conversation_id = ? AND transcript_id = ? AND status = 'started'`)
            .run(nextStatus, resultJson, error, now, params.conversationId, params.transcriptId)
        : db.prepare(`UPDATE tool_execution_journal
            SET status = ?, result_json = COALESCE(?, result_json), error = COALESCE(?, error), updated_at_ms = ?
            WHERE conversation_id = ? AND status = 'started'`)
            .run(nextStatus, resultJson, error, now, params.conversationId);
    return Number(res.changes);
  });
}

export function listToolJournalForRun(runId: string): ToolExecutionJournalEntry[] {
  const rows = getSqliteDatabase()
    .prepare('SELECT * FROM tool_execution_journal WHERE run_id = ? ORDER BY created_at_ms ASC')
    .all(runId) as JournalRow[];
  return rows.map(mapRow);
}
