import type { DatabaseSync } from 'node:sqlite';

import { getSqliteDatabase } from '../storage/sqlite/transaction.js';
import { enqueueTaskChangedEvent } from './task-change-events.js';
import { TaskContextRepository } from './task-context-repository.js';

export const TASK_VISIBILITIES = ['durable', 'ephemeral'] as const;
export type TaskVisibility = (typeof TASK_VISIBILITIES)[number];

export type TaskPromotionReason =
  | 'wait_required'
  | 'deliverables_produced'
  | 'needs_user_review'
  | 'run_failed'
  | 'user_follow_up'
  | 'long_running'
  | 'explicit';

/** Auto-promote silent background lookups into tracked durable tasks after 45s. */
export const EPHEMERAL_PROMOTE_AFTER_MS = 45_000;

const VISIBILITY_TARGET_ID = 'task-visibility';
const VISIBILITY_METADATA_KIND = 'task_visibility';

export function isTaskVisibility(value: unknown): value is TaskVisibility {
  return value === 'durable' || value === 'ephemeral';
}

export function taskVisibilityContext(
  visibility: TaskVisibility,
  metadata?: { promotedAt?: number; promotionReason?: TaskPromotionReason },
) {
  return {
    targetKind: 'source' as const,
    targetId: VISIBILITY_TARGET_ID,
    role: 'reference' as const,
    pinned: false,
    retrievalPolicy: {},
    metadata: {
      kind: VISIBILITY_METADATA_KIND,
      visibility,
      ...(metadata?.promotedAt !== undefined ? { promotedAt: metadata.promotedAt } : {}),
      ...(metadata?.promotionReason ? { promotionReason: metadata.promotionReason } : {}),
    },
  };
}

/** SQL predicate that excludes ephemeral tasks from user-facing task queues and home feeds. */
export function durableTaskSqlClause(tableAlias = 'tasks'): string {
  return `NOT EXISTS (
    SELECT 1 FROM context_edges ve
    WHERE ve.owner_kind = 'task'
      AND ve.owner_id = ${tableAlias}.task_id
      AND ve.target_kind = 'source'
      AND ve.target_id = '${VISIBILITY_TARGET_ID}'
      AND ve.role = 'reference'
      AND json_extract(ve.metadata_json, '$.kind') = '${VISIBILITY_METADATA_KIND}'
      AND json_extract(ve.metadata_json, '$.visibility') = 'ephemeral'
  )`;
}

export function getTaskVisibility(taskId: string, db: DatabaseSync = getSqliteDatabase()): TaskVisibility {
  const row = db.prepare(`SELECT json_extract(metadata_json, '$.visibility') AS visibility FROM context_edges
    WHERE owner_kind = 'task' AND owner_id = ? AND target_kind = 'source' AND target_id = ? AND role = 'reference'
      AND json_extract(metadata_json, '$.kind') = ?`).get(taskId, VISIBILITY_TARGET_ID, VISIBILITY_METADATA_KIND) as { visibility?: unknown } | undefined;
  return isTaskVisibility(row?.visibility) ? row.visibility : 'durable';
}

export function isEphemeralTask(taskId: string, db: DatabaseSync = getSqliteDatabase()): boolean {
  return getTaskVisibility(taskId, db) === 'ephemeral';
}

export function setTaskVisibility(
  taskId: string,
  visibility: TaskVisibility,
  metadata?: { promotedAt?: number; promotionReason?: TaskPromotionReason },
): void {
  new TaskContextRepository().add({
    taskId,
    targetKind: 'source',
    targetId: VISIBILITY_TARGET_ID,
    role: 'reference',
    pinned: false,
    retrievalPolicy: {},
    metadata: {
      kind: VISIBILITY_METADATA_KIND,
      visibility,
      ...(metadata?.promotedAt !== undefined ? { promotedAt: metadata.promotedAt } : {}),
      ...(metadata?.promotionReason ? { promotionReason: metadata.promotionReason } : {}),
    },
    createdBy: { kind: 'system' },
  });
}

/**
 * Promote an ephemeral background task to a user-visible durable task when it needs
 * user input/approval, produces deliverables, fails, receives a follow-up, or runs long.
 * Returns true if the task was ephemeral and has now been promoted.
 */
export function promoteEphemeralTaskToDurable(
  taskId: string,
  reason: TaskPromotionReason,
  db: DatabaseSync = getSqliteDatabase(),
): boolean {
  if (!isEphemeralTask(taskId, db)) return false;
  setTaskVisibility(taskId, 'durable', { promotedAt: Date.now(), promotionReason: reason });
  const task = db.prepare('SELECT version, project_id FROM tasks WHERE task_id = ?').get(taskId) as
    | { version: number; project_id: string | null }
    | undefined;
  if (task) {
    enqueueTaskChangedEvent(db, {
      taskId,
      projectId: task.project_id ?? undefined,
      version: task.version,
      changedFields: ['attention'],
      source: 'runtime',
    });
  }
  return true;
}

/**
 * Determine effective visibility for a personal_task submit call.
 * Durable signals (explicit deadline, workspace/file outputs, manual acceptance, required skills,
 * or explicit specialist choice) always remain durable so tracked commitments are never hidden.
 */
export function resolvePersonalSubmitVisibility(input: {
  ephemeral?: boolean;
  dueAt?: number;
  workspaceOutputs?: readonly string[];
  expectedOutputs?: readonly string[];
  acceptancePolicy?: string;
  requiredSkills?: readonly string[];
  requestedAgentId?: string;
}): TaskVisibility {
  if (!input.ephemeral) return 'durable';
  if (
    input.dueAt !== undefined
    || (input.workspaceOutputs?.length ?? 0) > 0
    || (input.expectedOutputs?.length ?? 0) > 0
    || input.acceptancePolicy === 'manual'
    || (input.requiredSkills?.length ?? 0) > 0
    || Boolean(input.requestedAgentId?.trim())
  ) {
    return 'durable';
  }
  return 'ephemeral';
}
