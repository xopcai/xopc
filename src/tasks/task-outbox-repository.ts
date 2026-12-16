import { createHash, randomUUID } from 'node:crypto';

import type {
  TaskOutboxCategory,
  TaskOutboxItem,
  TaskOutboxStatus,
} from '@xopcai/gateway-contract';

import { getSqliteDatabase, runSqliteWriteTransaction } from '../storage/sqlite/transaction.js';

const MAX_DRAFT_PREVIEW_CHARS = 8_000;
const MAX_ERROR_CHARS = 1_000;

type OutboxRow = {
  id: string;
  task_id: string;
  task_run_id: string;
  conversation_id: string | null;
  category: TaskOutboxCategory;
  tool_name: string;
  args_json: string;
  target_summary: string;
  draft_preview: string;
  rationale: string;
  idempotency_key: string;
  status: TaskOutboxStatus;
  edited_args_json: string | null;
  decision_note: string | null;
  execution_result_json: string | null;
  error_message: string | null;
  created_at: number;
  decided_at: number | null;
  executed_at: number | null;
};

function canonicalJson(value: unknown, seen = new WeakSet<object>()): string {
  if (typeof value === 'bigint') return JSON.stringify(value.toString());
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (seen.has(value)) return '"[Circular]"';
  seen.add(value);
  try {
    if (Array.isArray(value)) return `[${value.map((item) => canonicalJson(item, seen)).join(',')}]`;
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => a.localeCompare(b));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v, seen)}`).join(',')}}`;
  } finally {
    seen.delete(value);
  }
}

function safeJsonStringify(value: unknown): string {
  try {
    return JSON.stringify(value, (_k, v) => (typeof v === 'bigint' ? v.toString() : v));
  } catch {
    return canonicalJson(value);
  }
}

export function computeOutboxIdempotencyKey(
  taskRunId: string,
  toolName: string,
  args: Record<string, unknown>,
): string {
  return createHash('sha256')
    .update(`${taskRunId}\0${toolName}\0${canonicalJson(args)}`)
    .digest('hex');
}

function fromRow(row: OutboxRow): TaskOutboxItem {
  return {
    id: row.id,
    taskId: row.task_id,
    taskRunId: row.task_run_id,
    ...(row.conversation_id ? { conversationId: row.conversation_id } : {}),
    category: row.category,
    toolName: row.tool_name,
    args: JSON.parse(row.args_json) as Record<string, unknown>,
    targetSummary: row.target_summary,
    draftPreview: row.draft_preview,
    rationale: row.rationale,
    idempotencyKey: row.idempotency_key,
    status: row.status,
    ...(row.edited_args_json ? { editedArgs: JSON.parse(row.edited_args_json) as Record<string, unknown> } : {}),
    ...(row.decision_note ? { decisionNote: row.decision_note } : {}),
    ...(row.execution_result_json !== null ? { executionResult: JSON.parse(row.execution_result_json) } : {}),
    ...(row.error_message ? { errorMessage: row.error_message } : {}),
    createdAt: row.created_at,
    ...(row.decided_at !== null ? { decidedAt: row.decided_at } : {}),
    ...(row.executed_at !== null ? { executedAt: row.executed_at } : {}),
  };
}

export interface StageOutboxItemInput {
  id?: string;
  taskId: string;
  taskRunId: string;
  conversationId?: string;
  category: TaskOutboxCategory;
  toolName: string;
  args: Record<string, unknown>;
  targetSummary: string;
  draftPreview: string;
  rationale: string;
  idempotencyKey?: string;
  now?: number;
}

export class TaskOutboxRepository {
  stage(input: StageOutboxItemInput): { item: TaskOutboxItem; created: boolean } {
    const idempotencyKey = input.idempotencyKey?.trim()
      || computeOutboxIdempotencyKey(input.taskRunId, input.toolName, input.args);
    const id = input.id ?? `outbox-${randomUUID().slice(0, 12)}`;
    const now = input.now ?? Date.now();
    const targetSummary = input.targetSummary.trim().slice(0, 300) || input.toolName;
    const draftPreview = input.draftPreview.slice(0, MAX_DRAFT_PREVIEW_CHARS);
    const rationale = input.rationale.trim().slice(0, 1_000);

    return runSqliteWriteTransaction((db) => {
      const existing = db.prepare('SELECT * FROM task_outbox_items WHERE idempotency_key = ?')
        .get(idempotencyKey) as OutboxRow | undefined;
      if (existing) {
        return { item: fromRow(existing), created: false };
      }
      db.prepare(`INSERT INTO task_outbox_items (
        id, task_id, task_run_id, conversation_id, category, tool_name, args_json,
        target_summary, draft_preview, rationale, idempotency_key, status, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)`).run(
        id,
        input.taskId,
        input.taskRunId,
        input.conversationId ?? null,
        input.category,
        input.toolName,
        safeJsonStringify(input.args),
        targetSummary,
        draftPreview,
        rationale,
        idempotencyKey,
        now,
      );
      const inserted = db.prepare('SELECT * FROM task_outbox_items WHERE id = ?').get(id) as OutboxRow;
      return { item: fromRow(inserted), created: true };
    });
  }

  get(id: string): TaskOutboxItem | undefined {
    const row = getSqliteDatabase().prepare('SELECT * FROM task_outbox_items WHERE id = ?')
      .get(id) as OutboxRow | undefined;
    return row ? fromRow(row) : undefined;
  }

  list(query: { taskId?: string; status?: TaskOutboxStatus; limit?: number } = {}): TaskOutboxItem[] {
    const clauses: string[] = [];
    const params: Array<string | number> = [];
    if (query.taskId) {
      clauses.push('task_id = ?');
      params.push(query.taskId);
    }
    if (query.status) {
      clauses.push('status = ?');
      params.push(query.status);
    }
    const where = clauses.length > 0 ? ` WHERE ${clauses.join(' AND ')}` : '';
    const limit = Math.max(1, Math.min(200, Math.floor(query.limit ?? 50)));
    params.push(limit);
    const rows = getSqliteDatabase().prepare(
      `SELECT * FROM task_outbox_items${where} ORDER BY created_at DESC, id DESC LIMIT ?`,
    ).all(...params) as OutboxRow[];
    return rows.map(fromRow);
  }

  countPending(taskId?: string): number {
    const row = taskId
      ? getSqliteDatabase().prepare(
          `SELECT COUNT(*) AS total FROM task_outbox_items WHERE task_id = ? AND status = 'pending'`,
        ).get(taskId) as { total: number }
      : getSqliteDatabase().prepare(
          `SELECT COUNT(*) AS total FROM task_outbox_items WHERE status = 'pending'`,
        ).get() as { total: number };
    return Number(row?.total ?? 0);
  }

  /**
   * Atomically claims a pending or previously failed outbox item for execution so
   * concurrent approvals can never double-send an external action.
   */
  claimForExecution(input: {
    id: string;
    editedArgs?: Record<string, unknown>;
    decisionNote?: string;
    now?: number;
  }): TaskOutboxItem | undefined {
    const now = input.now ?? Date.now();
    return runSqliteWriteTransaction((db) => {
      const current = db.prepare('SELECT * FROM task_outbox_items WHERE id = ?')
        .get(input.id) as OutboxRow | undefined;
      if (!current || current.tool_name === 'github_review_reply' || (current.status !== 'pending' && current.status !== 'failed')) {
        return undefined;
      }
      const nextEdited = input.editedArgs !== undefined
        ? JSON.stringify(input.editedArgs)
        : current.edited_args_json;
      const nextNote = input.decisionNote !== undefined
        ? input.decisionNote.trim().slice(0, 1_000) || null
        : current.decision_note;
      const result = db.prepare(`UPDATE task_outbox_items
        SET status = 'executing', edited_args_json = ?, decision_note = ?, error_message = NULL, decided_at = ?
        WHERE id = ? AND status IN ('pending', 'failed')`).run(nextEdited, nextNote, now, input.id);
      if (result.changes === 0) return undefined;
      return fromRow(db.prepare('SELECT * FROM task_outbox_items WHERE id = ?').get(input.id) as OutboxRow);
    });
  }

  markExecuted(id: string, executionResult: unknown, now = Date.now()): TaskOutboxItem | undefined {
    return runSqliteWriteTransaction((db) => {
      const serialized = executionResult === undefined ? null : JSON.stringify(executionResult);
      const result = db.prepare(`UPDATE task_outbox_items
        SET status = 'executed', execution_result_json = ?, error_message = NULL, executed_at = ?
        WHERE id = ? AND status = 'executing'`).run(serialized, now, id);
      if (result.changes === 0) return undefined;
      return fromRow(db.prepare('SELECT * FROM task_outbox_items WHERE id = ?').get(id) as OutboxRow);
    });
  }

  markFailed(id: string, errorMessage: string, now = Date.now()): TaskOutboxItem | undefined {
    return runSqliteWriteTransaction((db) => {
      const result = db.prepare(`UPDATE task_outbox_items
        SET status = 'failed', error_message = ?, executed_at = ?
        WHERE id = ? AND status = 'executing'`).run(errorMessage.slice(0, MAX_ERROR_CHARS), now, id);
      if (result.changes === 0) return undefined;
      return fromRow(db.prepare('SELECT * FROM task_outbox_items WHERE id = ?').get(id) as OutboxRow);
    });
  }

  discard(id: string, decisionNote?: string, now = Date.now()): TaskOutboxItem | undefined {
    return runSqliteWriteTransaction((db) => {
      const result = db.prepare(`UPDATE task_outbox_items
        SET status = 'discarded', decision_note = ?, decided_at = ?
        WHERE id = ? AND status IN ('pending', 'failed')`).run(
        decisionNote?.trim().slice(0, 1_000) || null,
        now,
        id,
      );
      if (result.changes === 0) return undefined;
      return fromRow(db.prepare('SELECT * FROM task_outbox_items WHERE id = ?').get(id) as OutboxRow);
    });
  }

  /**
   * Marks stale `executing` items (e.g. interrupted by a Gateway crash) as `failed`
   * without auto-replaying uncertain external side effects.
   */
  reconcileStaleExecuting(staleBeforeMs: number, now = Date.now()): number {
    return runSqliteWriteTransaction((db) => Number(
      db.prepare(`UPDATE task_outbox_items
        SET status = 'failed',
            error_message = 'Execution interrupted before completion; verify external effects before retrying',
            executed_at = ?
        WHERE status = 'executing' AND tool_name <> 'github_review_reply' AND COALESCE(decided_at, created_at) < ?`)
        .run(now, staleBeforeMs).changes,
    ));
  }
}
