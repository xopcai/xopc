import { randomUUID } from 'node:crypto';

import { getSqliteDatabase, runSqliteWriteTransaction } from '../storage/sqlite/transaction.js';
import { enqueueTaskChangedEvent } from './task-change-events.js';

export type TaskCollaborationKind = 'progress' | 'question' | 'answer' | 'instruction' | 'ack' | 'result' | 'failure';
export type TaskCollaborationAuthor = 'main_agent' | 'worker_agent' | 'user' | 'system';

export interface TaskCollaborationEntry {
  id: string;
  taskId: string;
  taskRunId?: string;
  assignmentEpoch?: number;
  sequence: number;
  authorKind: TaskCollaborationAuthor;
  authorId: string;
  kind: TaskCollaborationKind;
  body: string;
  causationId?: string;
  createdAt: number;
  deliveryStatus?: 'pending' | 'delivered' | 'confirmed' | 'stale';
}

type EntryRow = {
  entry_id: string; task_id: string; task_run_id: string | null; assignment_epoch: number | null;
  sequence: number; author_kind: TaskCollaborationAuthor; author_id: string;
  kind: TaskCollaborationKind; body: string; causation_id: string | null; created_at: number;
  delivery_status: TaskCollaborationEntry['deliveryStatus'] | null;
};

function fromRow(row: EntryRow): TaskCollaborationEntry {
  return { id: row.entry_id, taskId: row.task_id, sequence: row.sequence,
    authorKind: row.author_kind, authorId: row.author_id, kind: row.kind, body: row.body,
    createdAt: row.created_at,
    ...(row.task_run_id ? { taskRunId: row.task_run_id } : {}),
    ...(row.assignment_epoch === null ? {} : { assignmentEpoch: row.assignment_epoch }),
    ...(row.causation_id ? { causationId: row.causation_id } : {}),
    ...(row.delivery_status ? { deliveryStatus: row.delivery_status } : {}),
  };
}

const ENTRY_SELECT = `SELECT entry.*, delivery.status AS delivery_status
  FROM task_collaboration_entries entry
  LEFT JOIN task_collaboration_deliveries delivery ON delivery.entry_id = entry.entry_id`;

export class TaskCollaborationRepository {
  list(taskId: string, afterSequence = 0, limit = 50): TaskCollaborationEntry[] {
    const rows = getSqliteDatabase().prepare(`${ENTRY_SELECT}
      WHERE entry.task_id = ? AND entry.sequence > ? ORDER BY entry.sequence LIMIT ?`)
      .all(taskId, Math.max(0, Math.floor(afterSequence)), Math.max(1, Math.min(100, Math.floor(limit)))) as unknown as EntryRow[];
    return rows.map(fromRow);
  }

  recent(taskId: string, beforeSequence?: number, limit = 50): TaskCollaborationEntry[] {
    const rows = getSqliteDatabase().prepare(`${ENTRY_SELECT}
      WHERE entry.task_id = ? AND (? IS NULL OR entry.sequence < ?)
      ORDER BY entry.sequence DESC LIMIT ?`)
      .all(taskId, beforeSequence ?? null, beforeSequence ?? null,
        Math.max(1, Math.min(100, Math.floor(limit)))) as unknown as EntryRow[];
    return rows.reverse().map(fromRow);
  }

  /** Durable changes and acknowledgements, independent of the recent-chat window. */
  coordination(taskId: string): TaskCollaborationEntry[] {
    return (getSqliteDatabase().prepare(`${ENTRY_SELECT}
      WHERE entry.task_id = ? AND entry.kind IN ('question', 'answer', 'instruction', 'ack')
      ORDER BY entry.sequence`).all(taskId) as unknown as EntryRow[]).map(fromRow);
  }

  get(entryId: string): TaskCollaborationEntry | undefined {
    const row = getSqliteDatabase().prepare(`${ENTRY_SELECT} WHERE entry.entry_id = ?`)
      .get(entryId) as unknown as EntryRow | undefined;
    return row ? fromRow(row) : undefined;
  }

  latest(taskId: string): TaskCollaborationEntry | undefined {
    const row = getSqliteDatabase().prepare(`${ENTRY_SELECT}
      WHERE entry.task_id = ? ORDER BY entry.sequence DESC LIMIT 1`)
      .get(taskId) as unknown as EntryRow | undefined;
    return row ? fromRow(row) : undefined;
  }

  append(input: {
    taskId: string; taskRunId?: string; authorKind: TaskCollaborationAuthor; authorId: string;
    kind: TaskCollaborationKind; body: string; causationId?: string; idempotencyKey: string;
    deliverToWorker?: boolean;
  }): TaskCollaborationEntry {
    const body = input.body.trim();
    if (!body || body.length > 8000) throw new Error('Collaboration message must contain 1–8000 characters');
    if (!input.idempotencyKey.trim()) throw new Error('Idempotency key is required');
    return runSqliteWriteTransaction((db) => {
      const existing = db.prepare(`${ENTRY_SELECT} WHERE entry.task_id = ? AND entry.idempotency_key = ?`)
        .get(input.taskId, input.idempotencyKey) as unknown as EntryRow | undefined;
      if (existing) {
        if (existing.kind !== input.kind || existing.body !== body || existing.author_id !== input.authorId
          || existing.author_kind !== input.authorKind || existing.causation_id !== (input.causationId ?? null)) {
          throw new Error('Idempotency key was reused with different collaboration content');
        }
        return fromRow(existing);
      }
      const task = db.prepare('SELECT version, project_id FROM tasks WHERE task_id = ?')
        .get(input.taskId) as { version: number; project_id: string | null } | undefined;
      if (!task) throw new Error('Task not found');
      if (input.taskRunId) {
        const run = db.prepare('SELECT task_id FROM task_runs WHERE run_id = ?')
          .get(input.taskRunId) as { task_id: string } | undefined;
        if (run?.task_id !== input.taskId) throw new Error('TaskRun does not belong to Task');
      }
      const state = db.prepare(`SELECT assignment_epoch FROM task_conversation_state WHERE task_id = ?`)
        .get(input.taskId) as { assignment_epoch: number } | undefined;
      const next = db.prepare(`SELECT COALESCE(MAX(sequence), 0) + 1 AS sequence
        FROM task_collaboration_entries WHERE task_id = ?`).get(input.taskId) as { sequence: number };
      const id = randomUUID();
      const now = Date.now();
      db.prepare(`INSERT INTO task_collaboration_entries (
        entry_id, task_id, task_run_id, assignment_epoch, sequence, author_kind,
        author_id, kind, body, causation_id, idempotency_key, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
        id, input.taskId, input.taskRunId ?? null, state?.assignment_epoch ?? null,
        next.sequence, input.authorKind, input.authorId, input.kind, body,
        input.causationId ?? null, input.idempotencyKey, now,
      );
      if (input.deliverToWorker) {
        db.prepare(`INSERT INTO task_collaboration_deliveries (
          entry_id, status, client_message_id, updated_at
        ) VALUES (?, 'pending', ?, ?)`).run(id, `task-collaboration:${id}`, now);
      }
      if ((input.authorKind === 'worker_agent' || input.authorKind === 'system')
        && (input.kind === 'progress' || input.kind === 'question'
          || input.kind === 'result' || input.kind === 'failure' || input.kind === 'ack')) {
        db.prepare(`INSERT INTO task_main_update_deliveries (entry_id, conversation_id, status, updated_at)
          SELECT ?, conversation_id, 'pending', ? FROM task_origin_links WHERE task_id = ?`)
          .run(id, now, input.taskId);
      }
      db.prepare(`INSERT INTO domain_outbox (
        event_id, event_type, subject_kind, subject_id, correlation_id, payload_json, created_at
      ) VALUES (?, 'task.collaboration_entry_added', 'task', ?, ?, ?, ?)`).run(
        randomUUID(), input.taskId, input.causationId ?? id,
        JSON.stringify({ taskId: input.taskId, entryId: id, sequence: next.sequence, kind: input.kind }), now,
      );
      if ((input.authorKind === 'user' || input.authorKind === 'main_agent')
        && (input.kind === 'instruction' || input.kind === 'answer')) {
        enqueueTaskChangedEvent(db, { taskId: input.taskId, projectId: task.project_id ?? undefined,
          version: task.version, changedFields: ['acceptance', 'attention'], source: 'runtime', occurredAt: now });
      }
      return this.get(id)!;
    });
  }

  pendingDeliveries(limit = 20): Array<{ entry: TaskCollaborationEntry; clientMessageId: string }> {
    const rows = getSqliteDatabase().prepare(`${ENTRY_SELECT}
      WHERE delivery.status = 'pending' AND delivery.updated_at <= ?
      ORDER BY delivery.updated_at, entry.entry_id LIMIT ?`)
      .all(Date.now(), Math.max(1, Math.min(100, Math.floor(limit)))) as unknown as EntryRow[];
    return rows.map((row) => ({ entry: fromRow(row), clientMessageId: `task-collaboration:${row.entry_id}` }));
  }

  pendingMainUpdates(limit = 20): Array<{
    entry: TaskCollaborationEntry; conversationId: string;
    decision?: 'notify' | 'silent'; decisionReason?: string; failureCount: number;
  }> {
    const rows = getSqliteDatabase().prepare(`SELECT entry.*, main.conversation_id,
        main.decision, main.decision_reason, main.failure_count,
        delivery.status AS delivery_status
      FROM task_collaboration_entries entry
      LEFT JOIN task_collaboration_deliveries delivery ON delivery.entry_id = entry.entry_id
      JOIN task_main_update_deliveries main ON main.entry_id = entry.entry_id
      WHERE main.status = 'pending' AND main.updated_at <= ?
      ORDER BY CASE entry.kind
        WHEN 'question' THEN 0 WHEN 'failure' THEN 1 WHEN 'result' THEN 2 ELSE 3 END,
        main.updated_at, entry.sequence, entry.entry_id LIMIT ?`)
      .all(Date.now(), Math.max(1, Math.min(100, Math.floor(limit)))) as unknown as Array<EntryRow & {
        conversation_id: string; decision: 'notify' | 'silent' | null; decision_reason: string | null; failure_count: number;
      }>;
    return rows.map((row) => ({ entry: fromRow(row), conversationId: row.conversation_id, failureCount: row.failure_count,
      ...(row.decision ? { decision: row.decision } : {}),
      ...(row.decision_reason ? { decisionReason: row.decision_reason } : {}),
    }));
  }

  decideMainUpdate(entryId: string, decision: 'notify' | 'silent', reason: string): void {
    getSqliteDatabase().prepare(`UPDATE task_main_update_deliveries
      SET decision = ?, decision_reason = ?, decided_at = ?
      WHERE entry_id = ? AND status = 'pending' AND decision IS NULL`)
      .run(decision, reason.slice(0, 500), Date.now(), entryId);
  }

  hasNewerMainUpdate(taskId: string, sequence: number): boolean {
    return Boolean(getSqliteDatabase().prepare(`SELECT 1
      FROM task_collaboration_entries entry
      JOIN task_main_update_deliveries main ON main.entry_id = entry.entry_id
      WHERE entry.task_id = ? AND entry.sequence > ?
        AND entry.kind IN ('progress', 'result', 'failure') LIMIT 1`)
      .get(taskId, sequence));
  }

  hasNewerTerminalMainUpdate(taskId: string, sequence: number): boolean {
    return Boolean(getSqliteDatabase().prepare(`SELECT 1
      FROM task_collaboration_entries entry
      JOIN task_main_update_deliveries main ON main.entry_id = entry.entry_id
      WHERE entry.task_id = ? AND entry.sequence > ?
        AND entry.kind IN ('result', 'failure') LIMIT 1`)
      .get(taskId, sequence));
  }

  /**
   * True when an earlier failure on this Task was already surfaced (or exhausted retries)
   * to the originating conversation without any subsequent user/main-agent instruction or answer.
   */
  hasUnansweredNotifiedFailure(taskId: string, beforeSequence: number, conversationId: string): boolean {
    const db = getSqliteDatabase();
    const prior = db.prepare(`SELECT entry.sequence
      FROM task_collaboration_entries entry
      JOIN task_main_update_deliveries main ON main.entry_id = entry.entry_id
      WHERE entry.task_id = ? AND entry.sequence < ? AND entry.kind = 'failure'
        AND main.conversation_id = ?
        AND (main.decision = 'notify' OR main.status = 'failed')
        AND main.status IN ('delivered', 'failed')
      ORDER BY entry.sequence DESC LIMIT 1`)
      .get(taskId, beforeSequence, conversationId) as { sequence: number } | undefined;
    if (!prior) return false;
    return !db.prepare(`SELECT 1 FROM task_collaboration_entries
      WHERE task_id = ? AND sequence > ? AND sequence < ?
        AND author_kind IN ('user', 'main_agent')
        AND kind IN ('instruction', 'answer')
      LIMIT 1`).get(taskId, prior.sequence, beforeSequence);
  }

  hasSubmittedMainUpdate(entryId: string): boolean {
    const clientMessageId = `task-main-update:${entryId}`;
    return Boolean(getSqliteDatabase().prepare(`SELECT 1 FROM session_inputs
      WHERE client_message_id = ? OR client_message_id GLOB ? LIMIT 1`)
      .get(clientMessageId, `${clientMessageId}:retry:*`));
  }

  hasPendingMainQuestion(taskId: string, entryId?: string): boolean {
    const db = getSqliteDatabase();
    if (entryId) return Boolean(db.prepare(`SELECT 1 FROM task_main_update_deliveries main
      JOIN task_collaboration_entries entry USING (entry_id)
      WHERE main.entry_id = ? AND entry.task_id = ? AND main.status = 'pending'`).get(entryId, taskId));
    return db.prepare(`SELECT main.status FROM task_collaboration_entries entry
      JOIN task_main_update_deliveries main USING (entry_id)
      WHERE entry.task_id = ? AND entry.author_id = 'task-allocator' AND entry.kind = 'question'
      ORDER BY entry.sequence DESC LIMIT 1`).get(taskId)?.status === 'pending';
  }

  markMainUpdateDelivered(entryId: string): void {
    runSqliteWriteTransaction(db => {
      const changed = db.prepare(`UPDATE task_main_update_deliveries SET status = 'delivered', updated_at = ?
        WHERE entry_id = ? AND status = 'pending'`).run(Date.now(), entryId);
      if (changed.changes) this.publishQuestionHandoff(entryId);
    });
  }

  deferMainUpdate(entryId: string, delayMs = 1_000): void {
    getSqliteDatabase().prepare(`UPDATE task_main_update_deliveries SET updated_at = ?
      WHERE entry_id = ? AND status = 'pending'`).run(Date.now() + delayMs, entryId);
  }

  failMainUpdate(entryId: string, error: string, delayMs: number, terminal: boolean): void {
    runSqliteWriteTransaction(db => {
      const changed = db.prepare(`UPDATE task_main_update_deliveries
        SET failure_count = failure_count + 1, last_error = ?, status = ?, updated_at = ?
        WHERE entry_id = ? AND status = 'pending'`)
        .run(error.slice(0, 1_000), terminal ? 'failed' : 'pending', Date.now() + delayMs, entryId);
      if (changed.changes && terminal) this.publishQuestionHandoff(entryId);
    });
  }

  private publishQuestionHandoff(entryId: string): void {
    const db = getSqliteDatabase();
    const task = db.prepare(`SELECT task.task_id, task.project_id, task.version
      FROM task_collaboration_entries entry JOIN tasks task USING (task_id)
      WHERE entry.entry_id = ? AND entry.kind = 'question'`).get(entryId) as
      { task_id: string; project_id: string | null; version: number } | undefined;
    if (task) enqueueTaskChangedEvent(db, { taskId: task.task_id, projectId: task.project_id ?? undefined,
      version: task.version, changedFields: ['attention'], source: 'runtime' });
  }

  markDelivered(entryId: string, conversationId: string, assignmentEpoch: number): void {
    getSqliteDatabase().prepare(`UPDATE task_collaboration_deliveries
      SET status = 'delivered', conversation_id = ?, assignment_epoch = ?, attempts = attempts + 1,
        updated_at = ? WHERE entry_id = ? AND status = 'pending'`)
      .run(conversationId, assignmentEpoch, Date.now(), entryId);
  }

  canConfirm(entryId: string, conversationId: string, assignmentEpoch: number): boolean {
    return Boolean(getSqliteDatabase().prepare(`SELECT 1 FROM task_collaboration_deliveries
      WHERE entry_id = ? AND conversation_id = ? AND assignment_epoch = ? AND status IN ('delivered', 'confirmed')`)
      .get(entryId, conversationId, assignmentEpoch));
  }

  markConfirmed(entryId: string): void {
    getSqliteDatabase().prepare(`UPDATE task_collaboration_deliveries SET status = 'confirmed', updated_at = ?
      WHERE entry_id = ? AND status = 'delivered'`).run(Date.now(), entryId);
  }

  markStale(entryId: string): void {
    getSqliteDatabase().prepare(`UPDATE task_collaboration_deliveries SET status = 'stale', updated_at = ?
      WHERE entry_id = ? AND status = 'pending'`).run(Date.now(), entryId);
  }

  defer(entryId: string): void {
    getSqliteDatabase().prepare(`UPDATE task_collaboration_deliveries
      SET attempts = attempts + 1, updated_at = ? WHERE entry_id = ? AND status = 'pending'`)
      .run(Date.now() + 1_000, entryId);
  }
}
