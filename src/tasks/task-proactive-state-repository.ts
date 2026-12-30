import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';

import { getSqliteDatabase, runSqliteWriteTransaction } from '../storage/sqlite/transaction.js';

export type RecurringAttentionStatus = 'none' | 'needs_user';

export interface TaskProactiveReportRecord {
  reportId: string;
  taskId: string;
  taskRunId: string;
  ownerId: string;
  kind: 'result' | 'failure' | 'ended';
  sourceEventIds: string[];
  sourceItemIds: string[];
  summary: string;
  payload: Record<string, unknown>;
  status: 'pending' | 'ingested' | 'dropped_source_disabled' | 'dropped_user_stopped';
  createdAt: number;
  settledAt?: number;
}

type ReportRow = {
  report_id: string;
  task_id: string;
  task_run_id: string;
  owner_id: string;
  kind: TaskProactiveReportRecord['kind'];
  source_event_ids_json: string;
  source_item_ids_json: string;
  summary: string;
  payload_json: string;
  status: TaskProactiveReportRecord['status'];
  created_at: number;
  settled_at: number | null;
};

function mapReportRow(row: ReportRow): TaskProactiveReportRecord {
  return {
    reportId: row.report_id,
    taskId: row.task_id,
    taskRunId: row.task_run_id,
    ownerId: row.owner_id,
    kind: row.kind,
    sourceEventIds: JSON.parse(row.source_event_ids_json) as string[],
    sourceItemIds: JSON.parse(row.source_item_ids_json) as string[],
    summary: row.summary,
    payload: JSON.parse(row.payload_json) as Record<string, unknown>,
    status: row.status,
    createdAt: row.created_at,
    ...(row.settled_at != null ? { settledAt: row.settled_at } : {}),
  };
}

export function isRecurringTask(taskId: string, db: DatabaseSync = getSqliteDatabase()): boolean {
  const row = db.prepare('SELECT mode FROM tasks WHERE task_id = ?').get(taskId) as { mode?: string } | undefined;
  return row?.mode === 'recurring';
}

export function isTaskDelegated(taskId: string, db: DatabaseSync = getSqliteDatabase()): boolean {
  const row = db.prepare('SELECT delegated FROM tasks WHERE task_id = ?').get(taskId) as { delegated?: number } | undefined;
  return row ? row.delegated !== 0 : true;
}

export function setRecurringAttentionStatus(
  taskId: string,
  status: RecurringAttentionStatus,
  now = Date.now(),
  db?: DatabaseSync,
): void {
  const apply = (conn: DatabaseSync) => {
    conn.prepare(`
      UPDATE tasks
      SET attention_status = ?,
          updated_at = ?
      WHERE task_id = ? AND mode = 'recurring' AND status NOT IN ('completed', 'cancelled')
    `).run(status, now, taskId);
  };
  if (db) {
    apply(db);
    return;
  }
  runSqliteWriteTransaction(apply);
}

export function enqueueTaskProactiveReport(input: {
  taskId: string;
  taskRunId: string;
  ownerId: string;
  kind: TaskProactiveReportRecord['kind'];
  sourceEventIds?: string[];
  sourceItemIds?: string[];
  summary: string;
  payload?: Record<string, unknown>;
  now?: number;
  db?: DatabaseSync;
}): TaskProactiveReportRecord {
  const now = input.now ?? Date.now();
  const reportId = `tpr_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
  const apply = (db: DatabaseSync): TaskProactiveReportRecord => {
    db.prepare(`
      INSERT OR IGNORE INTO task_proactive_reports (
        report_id, task_id, task_run_id, owner_id, kind,
        source_event_ids_json, source_item_ids_json, summary, payload_json,
        status, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)
    `).run(
      reportId,
      input.taskId,
      input.taskRunId,
      input.ownerId,
      input.kind,
      JSON.stringify(input.sourceEventIds ?? []),
      JSON.stringify(input.sourceItemIds ?? []),
      input.summary.slice(0, 4_000),
      JSON.stringify(input.payload ?? {}),
      now,
    );
    const row = db.prepare(
      'SELECT * FROM task_proactive_reports WHERE task_id = ? AND task_run_id = ?',
    ).get(input.taskId, input.taskRunId) as ReportRow;
    return mapReportRow(row);
  };
  if (input.db) return apply(input.db);
  return runSqliteWriteTransaction(apply);
}

export function listPendingTaskProactiveReports(ownerId: string, limit = 20): TaskProactiveReportRecord[] {
  const rows = getSqliteDatabase().prepare(`
    SELECT * FROM task_proactive_reports
    WHERE owner_id = ? AND status = 'pending'
    ORDER BY created_at ASC
    LIMIT ?
  `).all(ownerId, Math.max(1, Math.min(limit, 100))) as ReportRow[];
  return rows.map(mapReportRow);
}

export function markTaskProactiveReportStatus(
  reportId: string,
  status: Exclude<TaskProactiveReportRecord['status'], 'pending'>,
  now = Date.now(),
): void {
  runSqliteWriteTransaction((db) => {
    db.prepare(`
      UPDATE task_proactive_reports
      SET status = ?,
          settled_at = ?
      WHERE report_id = ?
    `).run(status, now, reportId);
  });
}
