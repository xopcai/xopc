import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';

import { getAssistant } from '../assistant/repository.js';
import type { AutomationEventEnvelope } from '../automations/domain/types.js';
import { computeNextScheduleRunAtMs, type ScheduleRule } from '../infra/schedule-rule.js';
import { afterSqliteCommit, getSqliteDatabase, runSqliteWriteTransaction } from '../storage/sqlite/transaction.js';
import { TaskConversationRepository } from '../tasks/task-conversation-repository.js';
import { TaskOriginRepository } from '../tasks/task-origin-repository.js';
import { resolveTwoStateLifecycle } from './delegation-boundary.js';
import { matchesProactivePattern } from './preflight.js';
import {
  buildTaskSubjectKey,
  resumeProactiveSubject,
  stopProactiveSubject,
} from './proactivity/delivery-governor.js';

export const DEFAULT_UNDELEGATED_EXPIRY_MS = 7 * 86_400_000;

const triggerChangedListeners = new Set<() => void>();

/** Subscribe to schedule trigger mutations so `TaskTriggerRunner` re-arms immediately. */
export function onTaskTriggersChanged(listener: () => void): () => void {
  triggerChangedListeners.add(listener);
  return () => {
    triggerChangedListeners.delete(listener);
  };
}

function notifyTaskTriggersChanged(): void {
  for (const listener of triggerChangedListeners) {
    try {
      listener();
    } catch {
      // Listener errors must never break repository writes.
    }
  }
}

export type RecurringEndedReason = 'goal_achieved' | 'user_stopped' | 'agreed_expiry';
export type RecurringAttentionStatus = 'none' | 'needs_user';

export interface TrackedMatterRecord {
  taskId: string;
  ownerId: string;
  projectId?: string;
  title: string;
  objective: string;
  summary: string;
  lifecycleStatus: 'active' | 'ended';
  delegated: boolean;
  attentionStatus: RecurringAttentionStatus;
  endedReason?: RecurringEndedReason;
  expiresAt?: number;
  resumeAfter?: number;
  nextTriggerAtMs?: number;
  version: number;
  createdAt: number;
  updatedAt: number;
}

export interface TaskTriggerRecord {
  triggerId: string;
  taskId: string;
  kind: 'schedule' | 'event';
  enabled: boolean;
  repeat: boolean;
  consumed: boolean;
  schedule?: ScheduleRule;
  nextRunAtMs?: number;
  conditionText?: string;
  sources: string[];
  armedAtMs: number;
  watcherPrompt?: string;
  watcherStateJson?: string;
  lastTriggeredAtMs?: number;
  consecutiveFailures: number;
  version: number;
  createdAt: number;
  updatedAt: number;
}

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

type RecurringTaskRow = {
  task_id: string;
  owner_id: string | null;
  project_id: string | null;
  title: string;
  body: string | null;
  phase: string;
  delegated: number;
  attention_status: RecurringAttentionStatus;
  ended_reason: RecurringEndedReason | null;
  expires_at: number | null;
  resume_after: number | null;
  version: number;
  created_at: number;
  updated_at: number;
  objective: string | null;
  next_trigger_at_ms: number | null;
};

type TaskTriggerRow = {
  trigger_id: string;
  task_id: string;
  kind: 'schedule' | 'event';
  enabled: number;
  repeat: number;
  consumed: number;
  schedule_json: string | null;
  next_run_at_ms: number | null;
  condition_text: string | null;
  sources_json: string;
  armed_at_ms: number;
  watcher_prompt: string | null;
  watcher_state_json: string | null;
  last_triggered_at_ms: number | null;
  consecutive_failures: number;
  version: number;
  created_at: number;
  updated_at: number;
};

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

function mapRecurringRow(row: RecurringTaskRow): TrackedMatterRecord {
  return {
    taskId: row.task_id,
    ownerId: row.owner_id ?? 'local-owner',
    ...(row.project_id ? { projectId: row.project_id } : {}),
    title: row.title,
    objective: row.objective ?? row.title,
    summary: row.body ?? row.objective ?? row.title,
    lifecycleStatus: resolveTwoStateLifecycle(row.phase),
    delegated: row.delegated !== 0,
    attentionStatus: row.phase === 'closed' ? 'none' : row.attention_status,
    ...(row.ended_reason ? { endedReason: row.ended_reason } : {}),
    ...(row.expires_at != null ? { expiresAt: row.expires_at } : {}),
    ...(row.resume_after != null ? { resumeAfter: row.resume_after } : {}),
    ...(row.next_trigger_at_ms != null ? { nextTriggerAtMs: row.next_trigger_at_ms } : {}),
    version: row.version,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapTriggerRow(row: TaskTriggerRow): TaskTriggerRecord {
  let sources: string[] = ['*'];
  try {
    const parsed = JSON.parse(row.sources_json);
    if (Array.isArray(parsed)) sources = parsed.map(String);
  } catch {
    // keep wildcard fallback
  }
  return {
    triggerId: row.trigger_id,
    taskId: row.task_id,
    kind: row.kind,
    enabled: row.enabled !== 0,
    repeat: row.repeat !== 0,
    consumed: row.consumed !== 0,
    ...(row.schedule_json ? { schedule: JSON.parse(row.schedule_json) as ScheduleRule } : {}),
    ...(row.next_run_at_ms != null ? { nextRunAtMs: row.next_run_at_ms } : {}),
    ...(row.condition_text ? { conditionText: row.condition_text } : {}),
    sources,
    armedAtMs: row.armed_at_ms,
    ...(row.watcher_prompt ? { watcherPrompt: row.watcher_prompt } : {}),
    ...(row.watcher_state_json ? { watcherStateJson: row.watcher_state_json } : {}),
    ...(row.last_triggered_at_ms != null ? { lastTriggeredAtMs: row.last_triggered_at_ms } : {}),
    consecutiveFailures: row.consecutive_failures,
    version: row.version,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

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

const RECURRING_SELECT = `
  SELECT t.task_id, t.owner_id, t.project_id, t.title, t.body, t.phase,
         t.delegated, t.attention_status, t.ended_reason, t.expires_at, t.resume_after,
         t.version, t.created_at, t.updated_at,
         c.objective,
         (SELECT MIN(tr.next_run_at_ms)
            FROM task_triggers tr
           WHERE tr.task_id = t.task_id
             AND tr.kind = 'schedule'
             AND tr.enabled = 1
             AND tr.consumed = 0
             AND tr.next_run_at_ms IS NOT NULL) AS next_trigger_at_ms
  FROM tasks t
  LEFT JOIN task_contracts c
    ON c.task_id = t.task_id AND c.version = t.latest_contract_version
`;

export function createRecurringTask(input: {
  ownerId: string;
  title: string;
  objective?: string;
  summary?: string;
  projectId?: string;
  delegateAgentId?: string;
  originConversationId?: string;
  delegated: boolean;
  expiresAt?: number | null;
  creationIdempotencyKey?: string;
  source?: string;
  now?: number;
}): TrackedMatterRecord {
  const now = input.now ?? Date.now();
  const effectiveExpiresAt = input.delegated
    ? (input.expiresAt ?? null)
    : (input.expiresAt ?? now + DEFAULT_UNDELEGATED_EXPIRY_MS);

  return runSqliteWriteTransaction((db) => {
    if (input.creationIdempotencyKey) {
      const existing = db.prepare(
        `${RECURRING_SELECT} WHERE t.creation_idempotency_key = ? LIMIT 1`,
      ).get(input.creationIdempotencyKey) as RecurringTaskRow | undefined;
      if (existing) return mapRecurringRow(existing);
    }

    const taskId = randomUUID();
    const objective = (input.objective ?? input.title).trim().slice(0, 2000);
    const summary = (input.summary ?? objective).trim().slice(0, 4000);
    const delegateAgentId = input.delegateAgentId ?? 'main';

    db.prepare(`
      INSERT INTO tasks (
        task_id, creation_idempotency_key, project_id, title, body, phase, priority,
        owner_id, delegate_agent_id, source, latest_contract_version, version,
        created_at, updated_at, mode, delegated, expires_at, attention_status
      ) VALUES (?, ?, ?, ?, ?, 'active', 'normal', ?, ?, ?, 1, 1, ?, ?, 'recurring', ?, ?, 'none')
    `).run(
      taskId,
      input.creationIdempotencyKey ?? null,
      input.projectId ?? null,
      input.title.trim().slice(0, 500),
      summary,
      input.ownerId,
      delegateAgentId,
      input.source ?? (input.delegated ? 'user' : 'proactive'),
      now,
      now,
      input.delegated ? 1 : 0,
      effectiveExpiresAt,
    );

    db.prepare(`
      INSERT INTO task_contracts (
        task_id, version, objective, brief, created_by_json, created_at
      ) VALUES (?, 1, ?, ?, ?, ?)
    `).run(
      taskId,
      objective,
      summary,
      JSON.stringify({ kind: input.delegated ? 'user' : 'system' }),
      now,
    );

    // Initialize conversation state so /api/tasks/:id and TaskReadModelProjector work cleanly.
    const conversations = new TaskConversationRepository();
    conversations.initializeState({
      taskId,
      executorAgentId: delegateAgentId,
      updatedAt: now,
    }, db);

    // Link origin conversation when available so delegated runs can deliver results back to Chat.
    const originConversationId = input.originConversationId ?? getAssistant(input.ownerId)?.conversationId;
    if (originConversationId && conversations.sessionExists(originConversationId, db)) {
      new TaskOriginRepository().linkOrigin({
        taskId,
        conversationId: originConversationId,
        createdAt: now,
        linkRunningOriginInput: false,
      }, db);
    }

    const inserted = db.prepare(`${RECURRING_SELECT} WHERE t.task_id = ?`).get(taskId) as RecurringTaskRow;
    return mapRecurringRow(inserted);
  });
}

export function getRecurringTask(taskId: string, db: DatabaseSync = getSqliteDatabase()): TrackedMatterRecord | null {
  const row = db.prepare(`${RECURRING_SELECT} WHERE t.task_id = ? AND t.mode = 'recurring'`).get(taskId) as RecurringTaskRow | undefined;
  return row ? mapRecurringRow(row) : null;
}

export function isRecurringTask(taskId: string, db: DatabaseSync = getSqliteDatabase()): boolean {
  const row = db.prepare('SELECT mode FROM tasks WHERE task_id = ?').get(taskId) as { mode?: string } | undefined;
  return row?.mode === 'recurring';
}

export function getTaskEndedReason(taskId: string, db: DatabaseSync = getSqliteDatabase()): RecurringEndedReason | null {
  const row = db.prepare('SELECT ended_reason FROM tasks WHERE task_id = ?').get(taskId) as { ended_reason?: RecurringEndedReason | null } | undefined;
  return row?.ended_reason ?? null;
}

export function isTaskDelegated(taskId: string, db: DatabaseSync = getSqliteDatabase()): boolean {
  const row = db.prepare('SELECT delegated FROM tasks WHERE task_id = ?').get(taskId) as { delegated?: number } | undefined;
  return row ? row.delegated !== 0 : true;
}

export function listRecurringTasks(
  ownerId: string,
  options: { includeUndelegated: boolean; status?: 'active' | 'ended' | 'all'; limit?: number },
): TrackedMatterRecord[] {
  const limit = Math.max(1, Math.min(options.limit ?? 30, 100));
  const clauses = ["t.mode = 'recurring'", '(t.owner_id = ? OR t.owner_id IS NULL)'];
  const params: Array<string | number> = [ownerId];

  if (!options.includeUndelegated) {
    clauses.push('t.delegated = 1');
  }
  if (options.status === 'active') {
    clauses.push("t.phase <> 'closed'");
  } else if (options.status === 'ended') {
    clauses.push("t.phase = 'closed'");
  }

  const rows = getSqliteDatabase().prepare(`
    ${RECURRING_SELECT}
    WHERE ${clauses.join(' AND ')}
    ORDER BY CASE WHEN t.attention_status = 'needs_user' AND t.phase <> 'closed' THEN 0 ELSE 1 END ASC,
             t.updated_at DESC
    LIMIT ?
  `).all(...params, limit) as RecurringTaskRow[];
  return rows.map(mapRecurringRow);
}

export function countRecurringTasks(
  ownerId: string,
  options: { includeUndelegated: boolean; status?: 'active' | 'ended' | 'all' },
): number {
  const clauses = ["mode = 'recurring'", '(owner_id = ? OR owner_id IS NULL)'];
  const params: Array<string | number> = [ownerId];
  if (!options.includeUndelegated) {
    clauses.push('delegated = 1');
  }
  if (options.status === 'active') {
    clauses.push("phase <> 'closed'");
  } else if (options.status === 'ended') {
    clauses.push("phase = 'closed'");
  }
  const row = getSqliteDatabase().prepare(
    `SELECT COUNT(*) AS cnt FROM tasks WHERE ${clauses.join(' AND ')}`,
  ).get(...params) as { cnt?: number } | undefined;
  return Number(row?.cnt ?? 0);
}

/**
 * Monotonic user-only takeover (`delegated = 0 -> 1`).
 * Never allows background/system actors to self-delegate, and clears system expiry on takeover.
 */
export function takeoverRecurringTask(input: {
  taskId: string;
  ownerId?: string;
  expectedVersion: number;
  actorKind: 'user' | 'system' | 'agent';
  now?: number;
}): { ok: true; matter: TrackedMatterRecord } | { ok: false; reason: 'forbidden' | 'not_found' | 'version_conflict' | 'ended' } {
  if (input.actorKind !== 'user') {
    return { ok: false, reason: 'forbidden' };
  }
  const now = input.now ?? Date.now();
  return runSqliteWriteTransaction((db) => {
    const current = getRecurringTask(input.taskId, db);
    if (!current || (input.ownerId && current.ownerId !== input.ownerId)) {
      return { ok: false as const, reason: 'not_found' as const };
    }
    if (current.lifecycleStatus === 'ended') return { ok: false as const, reason: 'ended' as const };
    if (current.version !== input.expectedVersion) return { ok: false as const, reason: 'version_conflict' as const };
    if (current.delegated) return { ok: true as const, matter: current };

    db.prepare(`
      UPDATE tasks
      SET delegated = 1,
          expires_at = NULL,
          version = version + 1,
          updated_at = ?
      WHERE task_id = ? AND version = ?
    `).run(now, input.taskId, input.expectedVersion);

    const updated = getRecurringTask(input.taskId, db)!;
    return { ok: true as const, matter: updated };
  });
}

/**
 * Ends an Tracked matter atomically with version CAS, disables all attached triggers,
 * and on `user_stopped` drops pending reports + stops the proactive subject.
 */
export function endRecurringTask(input: {
  taskId: string;
  ownerId?: string;
  reason: RecurringEndedReason;
  expectedVersion?: number;
  now?: number;
}): { ok: true; matter: TrackedMatterRecord } | { ok: false; reason: 'not_found' | 'version_conflict' } {
  const now = input.now ?? Date.now();
  return runSqliteWriteTransaction((db) => {
    const current = getRecurringTask(input.taskId, db);
    if (!current || (input.ownerId && current.ownerId !== input.ownerId)) {
      return { ok: false as const, reason: 'not_found' as const };
    }
    if (input.expectedVersion !== undefined && current.version !== input.expectedVersion) {
      return { ok: false as const, reason: 'version_conflict' as const };
    }
    const resolution = input.reason === 'user_stopped' ? 'cancelled' : 'done';
    db.prepare(`
      UPDATE tasks
      SET phase = 'closed',
          resolution = ?,
          ended_reason = ?,
          attention_status = 'none',
          closed_at = ?,
          version = version + 1,
          updated_at = ?
      WHERE task_id = ?
    `).run(resolution, input.reason, now, now, input.taskId);

    db.prepare(`
      UPDATE task_triggers
      SET enabled = 0,
          next_run_at_ms = NULL,
          updated_at = ?
      WHERE task_id = ?
    `).run(now, input.taskId);

    if (input.reason === 'user_stopped') {
      db.prepare(`
        UPDATE task_proactive_reports
        SET status = 'dropped_user_stopped',
            settled_at = ?
        WHERE task_id = ? AND status = 'pending'
      `).run(now, input.taskId);
      stopProactiveSubject(current.ownerId, buildTaskSubjectKey(input.taskId), 'user_stopped', now);
    }

    return { ok: true as const, matter: getRecurringTask(input.taskId, db)! };
  });
}

/**
 * User-only reopen of an ended Tracked matter with `resume_after = now` cutoff so overdue
 * historical trigger ticks never fire in a retroactive burst.
 */
export function reopenRecurringTask(input: {
  taskId: string;
  ownerId?: string;
  expectedVersion: number;
  actorKind: 'user' | 'system' | 'agent';
  now?: number;
}): { ok: true; matter: TrackedMatterRecord } | { ok: false; reason: 'forbidden' | 'not_found' | 'version_conflict' | 'not_ended' } {
  if (input.actorKind !== 'user') {
    return { ok: false, reason: 'forbidden' };
  }
  const now = input.now ?? Date.now();
  return runSqliteWriteTransaction((db) => {
    const current = getRecurringTask(input.taskId, db);
    if (!current || (input.ownerId && current.ownerId !== input.ownerId)) {
      return { ok: false as const, reason: 'not_found' as const };
    }
    if (current.lifecycleStatus !== 'ended') return { ok: false as const, reason: 'not_ended' as const };
    if (current.version !== input.expectedVersion) return { ok: false as const, reason: 'version_conflict' as const };

    db.prepare(`
      UPDATE tasks
      SET phase = 'active',
          resolution = NULL,
          ended_reason = NULL,
          closed_at = NULL,
          resume_after = ?,
          expires_at = CASE WHEN delegated = 1 THEN NULL ELSE ? END,
          version = version + 1,
          updated_at = ?
      WHERE task_id = ? AND version = ?
    `).run(now, now + DEFAULT_UNDELEGATED_EXPIRY_MS, now, input.taskId, input.expectedVersion);

    const triggers = db.prepare(
      'SELECT * FROM task_triggers WHERE task_id = ? AND consumed = 0',
    ).all(input.taskId) as TaskTriggerRow[];
    for (const tr of triggers) {
      let nextRunAtMs: number | null = null;
      if (tr.kind === 'schedule' && tr.schedule_json) {
        const rule = JSON.parse(tr.schedule_json) as ScheduleRule;
        nextRunAtMs = computeNextScheduleRunAtMs(rule, now) ?? null;
      }
      db.prepare(`
        UPDATE task_triggers
        SET enabled = 1,
            next_run_at_ms = ?,
            armed_at_ms = CASE WHEN kind = 'event' THEN ? ELSE armed_at_ms END,
            updated_at = ?
        WHERE trigger_id = ?
      `).run(nextRunAtMs, now, now, tr.trigger_id);
    }

    resumeProactiveSubject(current.ownerId, buildTaskSubjectKey(input.taskId));
    if (triggers.some(tr => tr.kind === 'schedule')) {
      afterSqliteCommit(notifyTaskTriggersChanged);
    }
    return { ok: true as const, matter: getRecurringTask(input.taskId, db)! };
  });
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
      WHERE task_id = ? AND mode = 'recurring' AND phase <> 'closed'
    `).run(status, now, taskId);
  };
  if (db) {
    apply(db);
    return;
  }
  runSqliteWriteTransaction(apply);
}

/**
 * Zero-LLM expiry sweep: silently ends due Recurring tasks (especially undelegated items)
 * and stops their triggers without waking any agent or sending notifications.
 */
export function expireDueTrackedTasks(now = Date.now(), limit = 50): number {
  const rows = getSqliteDatabase().prepare(`
    SELECT task_id FROM tasks
    WHERE mode = 'recurring' AND phase <> 'closed' AND expires_at IS NOT NULL AND expires_at <= ?
    ORDER BY expires_at ASC
    LIMIT ?
  `).all(now, Math.max(1, Math.min(limit, 200))) as Array<{ task_id: string }>;

  let expiredCount = 0;
  for (const row of rows) {
    const res = endRecurringTask({ taskId: row.task_id, reason: 'agreed_expiry', now });
    if (res.ok) expiredCount += 1;
  }
  return expiredCount;
}

export function createTaskTrigger(input: {
  taskId: string;
  kind: 'schedule' | 'event';
  repeat?: boolean;
  schedule?: ScheduleRule;
  conditionText?: string;
  sources?: string[];
  watcherPrompt?: string;
  watcherStateJson?: string;
  now?: number;
}): TaskTriggerRecord {
  const now = input.now ?? Date.now();
  const triggerId = `ttr_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
  const nextRunAtMs = input.kind === 'schedule' && input.schedule
    ? (computeNextScheduleRunAtMs(input.schedule, now) ?? null)
    : null;
  const sources = input.sources?.length ? [...new Set(input.sources.map(s => s.trim()).filter(Boolean))] : ['*'];

  return runSqliteWriteTransaction((db) => {
    db.prepare(`
      INSERT INTO task_triggers (
        trigger_id, task_id, kind, enabled, repeat, consumed,
        schedule_json, next_run_at_ms, condition_text, sources_json, armed_at_ms,
        watcher_prompt, watcher_state_json, consecutive_failures, version, created_at, updated_at
      ) VALUES (?, ?, ?, 1, ?, 0, ?, ?, ?, ?, ?, ?, ?, 0, 1, ?, ?)
    `).run(
      triggerId,
      input.taskId,
      input.kind,
      input.repeat === false ? 0 : 1,
      input.schedule ? JSON.stringify(input.schedule) : null,
      nextRunAtMs,
      input.conditionText?.trim() ?? null,
      JSON.stringify(sources),
      now,
      input.watcherPrompt?.trim() ?? null,
      input.watcherStateJson ?? null,
      now,
      now,
    );
    const row = db.prepare('SELECT * FROM task_triggers WHERE trigger_id = ?').get(triggerId) as TaskTriggerRow;
    if (input.kind === 'schedule') {
      afterSqliteCommit(notifyTaskTriggersChanged);
    }
    return mapTriggerRow(row);
  });
}

export function listTaskTriggers(taskId: string): TaskTriggerRecord[] {
  const rows = getSqliteDatabase().prepare(
    'SELECT * FROM task_triggers WHERE task_id = ? ORDER BY created_at ASC',
  ).all(taskId) as TaskTriggerRow[];
  return rows.map(mapTriggerRow);
}

export function listDueScheduleTaskTriggers(
  now = Date.now(),
  limit = 25,
): Array<{ trigger: TaskTriggerRecord; matter: TrackedMatterRecord }> {
  const rows = getSqliteDatabase().prepare(`
    SELECT tr.*, t.owner_id AS m_owner_id, t.project_id AS m_project_id, t.title AS m_title,
           t.body AS m_body, t.phase AS m_phase, t.delegated AS m_delegated,
           t.attention_status AS m_attention_status, t.ended_reason AS m_ended_reason,
           t.expires_at AS m_expires_at, t.resume_after AS m_resume_after,
           t.version AS m_version, t.created_at AS m_created_at, t.updated_at AS m_updated_at,
           c.objective AS m_objective
    FROM task_triggers tr
    JOIN tasks t ON t.task_id = tr.task_id
    LEFT JOIN task_contracts c ON c.task_id = t.task_id AND c.version = t.latest_contract_version
    WHERE tr.kind = 'schedule'
      AND tr.enabled = 1
      AND tr.consumed = 0
      AND tr.next_run_at_ms IS NOT NULL
      AND tr.next_run_at_ms <= ?
      AND t.phase <> 'closed'
    ORDER BY tr.next_run_at_ms ASC
    LIMIT ?
  `).all(now, Math.max(1, Math.min(limit, 100))) as Array<TaskTriggerRow & {
    m_owner_id: string | null;
    m_project_id: string | null;
    m_title: string;
    m_body: string | null;
    m_phase: string;
    m_delegated: number;
    m_attention_status: RecurringAttentionStatus;
    m_ended_reason: RecurringEndedReason | null;
    m_expires_at: number | null;
    m_resume_after: number | null;
    m_version: number;
    m_created_at: number;
    m_updated_at: number;
    m_objective: string | null;
  }>;

  return rows.map(row => ({
    trigger: mapTriggerRow(row),
    matter: mapRecurringRow({
      task_id: row.task_id,
      owner_id: row.m_owner_id,
      project_id: row.m_project_id,
      title: row.m_title,
      body: row.m_body,
      phase: row.m_phase,
      delegated: row.m_delegated,
      attention_status: row.m_attention_status,
      ended_reason: row.m_ended_reason,
      expires_at: row.m_expires_at,
      resume_after: row.m_resume_after,
      version: row.m_version,
      created_at: row.m_created_at,
      updated_at: row.m_updated_at,
      objective: row.m_objective,
      next_trigger_at_ms: row.next_run_at_ms,
    }),
  }));
}

export function getNextDueScheduleTaskTriggerAtMs(): number | null {
  const row = getSqliteDatabase().prepare(`
    SELECT MIN(tr.next_run_at_ms) AS next_ms
    FROM task_triggers tr
    JOIN tasks t ON t.task_id = tr.task_id
    WHERE tr.kind = 'schedule'
      AND tr.enabled = 1
      AND tr.consumed = 0
      AND tr.next_run_at_ms IS NOT NULL
      AND t.phase <> 'closed'
  `).get() as { next_ms?: number | null } | undefined;
  return typeof row?.next_ms === 'number' ? row.next_ms : null;
}

export function advanceTaskTriggerSchedule(
  triggerId: string,
  nextRunAtMs: number | null,
  lastTriggeredAtMs: number | null,
  now = Date.now(),
): void {
  runSqliteWriteTransaction((db) => {
    db.prepare(`
      UPDATE task_triggers
      SET next_run_at_ms = ?,
          last_triggered_at_ms = COALESCE(?, last_triggered_at_ms),
          consecutive_failures = 0,
          version = version + 1,
          updated_at = ?
      WHERE trigger_id = ?
    `).run(nextRunAtMs, lastTriggeredAtMs, now, triggerId);
  });
}

export function recordTaskTriggerFailure(
  triggerId: string,
  nextRunAtMs: number | null,
  maxFailures = 5,
  now = Date.now(),
): void {
  runSqliteWriteTransaction((db) => {
    db.prepare(`
      UPDATE task_triggers
      SET consecutive_failures = consecutive_failures + 1,
          enabled = CASE WHEN consecutive_failures + 1 >= ? THEN 0 ELSE enabled END,
          next_run_at_ms = CASE WHEN consecutive_failures + 1 >= ? THEN NULL ELSE ? END,
          version = version + 1,
          updated_at = ?
      WHERE trigger_id = ?
    `).run(maxFailures, maxFailures, nextRunAtMs, now, triggerId);
  });
}

const EVENT_CONDITION_STOP_WORDS = new Set([
  'when', 'with', 'from', 'that', 'this', 'into', 'about', 'have', 'has', 'are', 'was', 'were',
  'will', 'shall', 'should', 'would', 'could', 'notify', 'alert', 'trigger', 'event', 'message',
  'update', 'status', 'check', 'watch', 'follow', 'any', 'new', 'the', 'and', 'for', 'not', 'but',
  'or', 'on', 'in', 'to', 'of', 'at', 'by', 'is', 'be', 'it', 'me', 'us',
]);

function matchesEventConditionText(
  conditionText: string | undefined,
  event: { source: string; type?: string; subject?: { kind?: string; id?: string }; payload?: Record<string, unknown> },
): boolean {
  const trimmed = conditionText?.trim();
  if (!trimmed) return true;
  // When caller passes a minimal pre-filter probe without type/payload/subject, skip content matching.
  const hasContent = Boolean(event.type || event.subject?.id || (event.payload && Object.keys(event.payload).length > 0));
  if (!hasContent) return true;

  const haystack = [
    event.source,
    event.type ?? '',
    event.subject?.kind ?? '',
    event.subject?.id ?? '',
    event.payload ? JSON.stringify(event.payload) : '',
  ].join(' ').toLowerCase();

  // Require exact quoted phrases when present.
  const quoted = [...trimmed.matchAll(/["'“”]([^"'“”]{2,80})["'“”]/gu)].map(m => m[1]!.trim().toLowerCase()).filter(Boolean);
  if (quoted.length > 0 && !quoted.every(phrase => haystack.includes(phrase))) {
    return false;
  }

  // Extract strong entity identifiers (e.g. #123, org/repo, issue-42).
  const strongIds = [
    ...(trimmed.match(/#\d+\b/g) ?? []).map(s => s.slice(1)),
    ...(trimmed.match(/\b[a-z0-9_.-]+\/[a-z0-9_.-]+\b/gi) ?? []).map(s => s.toLowerCase()),
  ];
  if (strongIds.length > 0 && !strongIds.some(id => haystack.includes(id))) {
    return false;
  }

  // Extract meaningful ASCII & CJK tokens.
  const asciiTokens = (trimmed.toLowerCase().match(/[a-z0-9_-]{2,}/g) ?? [])
    .filter(tok => !EVENT_CONDITION_STOP_WORDS.has(tok));
  const cjkChunks = (trimmed.match(/[\u4e00-\u9fff]{2,}/gu) ?? [])
    .flatMap(chunk => {
      if (chunk.length <= 4) return [chunk];
      const grams: string[] = [];
      for (let i = 0; i <= chunk.length - 2; i += 1) grams.push(chunk.slice(i, i + 2));
      return grams;
    })
    .filter(tok => !/^(?:如果|提醒|通知|跟进|检查|事件|更新|状态|时候|的话|发生|收到|出现)$/u.test(tok));

  const keywords = [...new Set([...asciiTokens, ...cjkChunks])];
  if (keywords.length === 0) return true;
  return keywords.some(kw => haystack.includes(kw));
}

/**
 * 0-token deterministic pre-filter for semantic event triggers:
 * filters out internal loop-prone events (`sessions`, `task_result`, own-task events),
 * enforces active parent task, `enabled = 1`, `consumed = 0`, `occurredAtMs > armed_at_ms`,
 * `sources` wildcard patterns, and deterministic `conditionText` matching before waking.
 */
export function findMatchingEventTriggers(
  event: Pick<AutomationEventEnvelope, 'source' | 'occurredAtMs'> & {
    type?: string;
    subject?: { kind?: string; id?: string };
    payload?: Record<string, unknown>;
  },
  ownerId?: string,
): Array<{ trigger: TaskTriggerRecord; taskId: string; delegated: boolean; ownerId: string }> {
  // Never wake Tracked triggers from internal chat transcript chatter or Report Mode reports.
  if (
    event.source === 'sessions'
    || event.type === 'session.transcript.updated'
    || event.source === 'task_result'
    || event.type === 'proactive.task_result'
  ) {
    return [];
  }

  const clauses = [
    "tr.kind = 'event'",
    'tr.enabled = 1',
    'tr.consumed = 0',
    'tr.armed_at_ms < ?',
    "t.phase <> 'closed'",
  ];
  const params: Array<string | number> = [event.occurredAtMs];
  if (ownerId) {
    clauses.push('(t.owner_id = ? OR t.owner_id IS NULL)');
    params.push(ownerId);
  }
  const rows = getSqliteDatabase().prepare(`
    SELECT tr.*, t.delegated AS parent_delegated, t.owner_id AS parent_owner_id
    FROM task_triggers tr
    JOIN tasks t ON t.task_id = tr.task_id
    WHERE ${clauses.join(' AND ')}
    ORDER BY tr.armed_at_ms ASC
    LIMIT 100
  `).all(...params) as Array<TaskTriggerRow & { parent_delegated: number; parent_owner_id: string | null }>;

  const matched: Array<{ trigger: TaskTriggerRecord; taskId: string; delegated: boolean; ownerId: string }> = [];
  for (const row of rows) {
    const trigger = mapTriggerRow(row);
    // Own-task loop prevention.
    if (event.subject?.kind === 'task' && event.subject.id === trigger.taskId) continue;
    const sourceMatches = trigger.sources.some(pattern => matchesProactivePattern(pattern, event.source));
    if (!sourceMatches) continue;
    if (!matchesEventConditionText(trigger.conditionText, event)) continue;
    matched.push({
      trigger,
      taskId: trigger.taskId,
      delegated: row.parent_delegated !== 0,
      ownerId: row.parent_owner_id ?? 'local-owner',
    });
  }
  return matched;
}

/**
 * Records that an event trigger fired: consumes one-shot (`repeat = 0`) triggers and
 * stamps `last_triggered_at_ms` for repeating triggers.
 */
export function recordTaskTriggerEventFired(triggerId: string, repeat: boolean, now = Date.now()): void {
  if (!repeat) {
    markTaskTriggerConsumed(triggerId, now);
    return;
  }
  runSqliteWriteTransaction((db) => {
    db.prepare(`
      UPDATE task_triggers
      SET last_triggered_at_ms = ?,
          version = version + 1,
          updated_at = ?
      WHERE trigger_id = ?
    `).run(now, now, triggerId);
  });
}

/**
 * Marks a one-shot (`repeat = 0`) trigger as consumed ONLY after the run settles with `met = true`.
 */
export function markTaskTriggerConsumed(triggerId: string, now = Date.now()): void {
  runSqliteWriteTransaction((db) => {
    db.prepare(`
      UPDATE task_triggers
      SET consumed = 1,
          enabled = 0,
          last_triggered_at_ms = ?,
          version = version + 1,
          updated_at = ?
      WHERE trigger_id = ?
    `).run(now, now, triggerId);
  });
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
