import type { ClarificationQuestion, TaskWait } from '@xopcai/gateway-contract';

import { isXopcDatabaseOpen } from '../../storage/sqlite/connection.js';
import { getSqliteDatabase, runSqliteWriteTransaction } from '../../storage/sqlite/transaction.js';
import { enqueueTaskChangedEvent } from '../../tasks/task-change-events.js';
import { TaskCollaborationRepository } from '../../tasks/task-collaboration-repository.js';
import { recordTaskLiveHitlStage } from '../../tasks/task-live-activity.js';
import { TaskRepository } from '../../tasks/task-repository.js';
import { TaskRunRepository } from '../../tasks/task-run-repository.js';
import { createLogger } from '../../utils/logger.js';
import type {
  ExternalDelegatedTaskContext,
  ExternalInteractionRequest,
  ExternalSessionBinding,
} from './types.js';

const log = createLogger('ExternalDelegatedHitl');

export interface ExternalPromptWaitCondition {
  type: 'external_prompt';
  promptId: string;
  externalKind: 'approval' | 'question';
  workerConversationId: string;
  originConversationId: string;
  assignmentEpoch: number;
  mode: 'live_suspended' | 'parked';
  riskTier?: 'tier2' | 'tier3';
  request: {
    title?: string;
    question: string;
    actionKind?: 'command' | 'file_change' | 'other';
    detail?: string;
    choices?: Array<{ id: string; label: string; description?: string }>;
    recommendedChoiceId?: string;
    questions?: ClarificationQuestion[];
    rememberScope?: string;
  };
  nativeSessionId?: string;
  resumeCursor?: string;
  cwd?: string;
  worktreeEnvironmentId?: string;
  expiresAt?: number;
}

export function isExternalPromptWait(wait: TaskWait | undefined): boolean {
  return Boolean(wait && wait.condition.type === 'external_prompt' && typeof wait.condition.promptId === 'string');
}

export function readExternalPromptCondition(wait: TaskWait): ExternalPromptWaitCondition | undefined {
  if (!isExternalPromptWait(wait)) return undefined;
  return wait.condition as unknown as ExternalPromptWaitCondition;
}

/**
 * Persist a unified `task_waits` row when a delegated external agent pauses for user approval or input.
 * Also writes a high-priority collaboration entry so Ada / Mobile / IM channels surface the prompt.
 */
export function createDelegatedExternalTaskWait(input: {
  promptId: string;
  workerConversationId: string;
  delegatedTask: ExternalDelegatedTaskContext;
  request: ExternalInteractionRequest;
  riskTier?: 'tier2' | 'tier3';
  rememberScope?: string;
  expiresAt?: number;
  cwd?: string;
}): TaskWait | undefined {
  if (!isXopcDatabaseOpen()) return undefined;
  try {
    const runs = new TaskRunRepository();
    const tasks = new TaskRepository();
    const task = tasks.get(input.delegatedTask.taskId);
    if (!task) return undefined;

    const kind = input.request.kind === 'approval' ? 'approval' : 'user_input';
    const condition: ExternalPromptWaitCondition = {
      type: 'external_prompt',
      promptId: input.promptId,
      externalKind: input.request.kind,
      workerConversationId: input.workerConversationId,
      originConversationId: input.delegatedTask.originConversationId,
      assignmentEpoch: input.delegatedTask.assignmentEpoch,
      mode: 'live_suspended',
      ...(input.riskTier ? { riskTier: input.riskTier } : {}),
      request: {
        ...(input.request.title ? { title: input.request.title } : {}),
        question: input.request.question,
        ...(input.request.kind === 'approval'
          ? {
              actionKind: input.request.actionKind,
              ...(input.request.detail ? { detail: input.request.detail.slice(0, 2_000) } : {}),
            }
          : {
              ...(input.request.questions?.length
                ? { questions: input.request.questions }
                : input.request.choices?.length
                  ? {
                      choices: input.request.choices.slice(0, 10),
                      ...(input.request.recommendedChoiceId ? { recommendedChoiceId: input.request.recommendedChoiceId } : {}),
                    }
                  : {}),
            }),
        ...(input.rememberScope ? { rememberScope: input.rememberScope } : {}),
      },
      ...(input.cwd ? { cwd: input.cwd } : {}),
      ...(input.delegatedTask.worktreeEnvironmentId
        ? { worktreeEnvironmentId: input.delegatedTask.worktreeEnvironmentId }
        : {}),
      ...(input.expiresAt ? { expiresAt: input.expiresAt } : {}),
    };

    const wait = runs.createWait({
      taskId: input.delegatedTask.taskId,
      taskRunId: input.delegatedTask.taskRunId,
      kind,
      reason: input.request.title
        ? `${input.request.title}: ${input.request.question}`
        : input.request.question,
      condition: condition as unknown as Record<string, unknown>,
    });

    // Record on collaboration board so Ada's main conversation & notification channel stay aware.
    try {
      const board = new TaskCollaborationRepository();
      board.append({
        taskId: input.delegatedTask.taskId,
        taskRunId: input.delegatedTask.taskRunId,
        authorKind: 'worker_agent',
        authorId: input.workerConversationId,
        kind: 'question',
        body: input.request.kind === 'approval'
          ? `[Approval required${input.riskTier === 'tier3' ? ' · High risk' : ''}] ${input.request.title ?? 'Action'}: ${input.request.question}`
          : input.request.question,
        idempotencyKey: `external-hitl:${input.promptId}`,
      });
    } catch (err) {
      log.debug({ err, taskId: input.delegatedTask.taskId, promptId: input.promptId }, 'Skipped external HITL collaboration entry');
    }

    recordTaskLiveHitlStage(
      input.delegatedTask.taskId,
      input.delegatedTask.taskRunId,
      'waiting_hitl',
      input.request.kind === 'approval'
        ? `Waiting for approval: ${input.request.title ?? input.request.actionKind ?? 'action'}`
        : `Waiting for user answer: ${input.request.question.slice(0, 100)}`,
    );

    input.delegatedTask.onHitlRequested?.({
      waitId: wait.id,
      promptId: input.promptId,
      taskId: input.delegatedTask.taskId,
      taskRunId: input.delegatedTask.taskRunId,
      originConversationId: input.delegatedTask.originConversationId,
      workerConversationId: input.workerConversationId,
      kind: input.request.kind === 'approval' ? 'approval' : 'input',
      question: input.request.question,
      mode: 'live_suspended',
    });

    return wait;
  } catch (err) {
    log.warn({ err, taskId: input.delegatedTask.taskId, promptId: input.promptId }, 'Failed to persist delegated external TaskWait');
    return undefined;
  }
}

/** Find an active persisted external-prompt TaskWait by its `promptId`. */
export function findActiveDelegatedExternalWaitByPromptId(promptId: string): TaskWait | undefined {
  if (!isXopcDatabaseOpen()) return undefined;
  const row = getSqliteDatabase().prepare(`
    SELECT wait_id AS id
    FROM task_waits
    WHERE status = 'active'
      AND json_extract(condition_json, '$.type') = 'external_prompt'
      AND json_extract(condition_json, '$.promptId') = ?
    LIMIT 1
  `).get(promptId) as { id: string } | undefined;
  if (!row) return undefined;
  return new TaskRunRepository().getWait(row.id);
}

/** List all active persisted external-prompt TaskWaits originating from a main conversation (e.g. Ada). */
export function listActiveDelegatedExternalWaitsForOrigin(originConversationId: string): TaskWait[] {
  if (!isXopcDatabaseOpen()) return [];
  const rows = getSqliteDatabase().prepare(`
    SELECT wait_id AS id
    FROM task_waits
    WHERE status = 'active'
      AND json_extract(condition_json, '$.type') = 'external_prompt'
      AND json_extract(condition_json, '$.originConversationId') = ?
    ORDER BY created_at ASC
  `).all(originConversationId) as Array<{ id: string }>;
  const runs = new TaskRunRepository();
  return rows.map((row) => runs.getWait(row.id)).filter((wait): wait is TaskWait => Boolean(wait));
}

/** Atomically mark a delegated external TaskWait resolved (or cancelled). */
export function settleDelegatedExternalTaskWait(input: {
  promptId: string;
  status: 'resolved' | 'cancelled';
  resolution: Record<string, unknown>;
  resolvedBy?: { kind: 'user' | 'agent' | 'system' | 'integration'; id?: string };
}): TaskWait | undefined {
  if (!isXopcDatabaseOpen()) return undefined;
  const existing = findActiveDelegatedExternalWaitByPromptId(input.promptId);
  if (!existing) return undefined;
  try {
    return runSqliteWriteTransaction((db) => {
      const now = Date.now();
      const updated = db.prepare(`
        UPDATE task_waits
        SET status = ?,
            resolved_by_json = ?,
            resolution_json = ?,
            resolved_at = ?
        WHERE wait_id = ? AND status = 'active'
      `).run(
        input.status,
        JSON.stringify(input.resolvedBy ?? { kind: 'user' }),
        JSON.stringify(input.resolution),
        now,
        existing.id,
      );
      if (updated.changes !== 1) return undefined;
      const task = new TaskRepository().get(existing.taskId);
      if (existing.taskRunId && input.status === 'resolved') {
        const runs = new TaskRunRepository();
        const run = runs.get(existing.taskRunId);
        if (run && run.status === 'waiting') {
          runs.setStatus({
            runId: run.id,
            expectedVersion: run.version,
            from: ['waiting'],
            to: 'running',
            actor: input.resolvedBy ?? { kind: 'user' },
          });
        }
      }
      if (task) {
        enqueueTaskChangedEvent(db, {
          taskId: task.id,
          projectId: task.projectId,
          version: task.version,
          changedFields: ['attention', 'runs'],
          source: input.resolvedBy?.kind === 'user' ? 'user' : 'runtime',
        });
      }
      if (existing.taskRunId) {
        recordTaskLiveHitlStage(
          existing.taskId,
          existing.taskRunId,
          'starting',
          input.status === 'resolved'
            ? 'Resuming task after user response'
            : 'Prompt cancelled',
        );
      }
      return new TaskRunRepository().getWait(existing.id);
    });
  } catch (err) {
    log.warn({ err, promptId: input.promptId }, 'Failed to settle delegated external TaskWait');
    return undefined;
  }
}

/**
 * Transition an active live-suspended external wait into `parked` mode so the CLI process
 * and dispatcher slot can be released while preserving nativeSessionId for cross-restart resume.
 */
export function parkDelegatedExternalTaskWait(input: {
  promptId: string;
  binding: Pick<ExternalSessionBinding, 'nativeSessionId' | 'resumeCursor' | 'cwd'>;
  worktreeEnvironmentId?: string;
}): TaskWait | undefined {
  if (!isXopcDatabaseOpen()) return undefined;
  const existing = findActiveDelegatedExternalWaitByPromptId(input.promptId);
  if (!existing) return undefined;
  const cond = readExternalPromptCondition(existing);
  if (!cond) return undefined;
  try {
    return runSqliteWriteTransaction((db) => {
      const nextCondition: ExternalPromptWaitCondition = {
        ...cond,
        mode: 'parked',
        nativeSessionId: input.binding.nativeSessionId,
        ...(input.binding.resumeCursor ? { resumeCursor: input.binding.resumeCursor } : {}),
        cwd: input.binding.cwd,
        ...(input.worktreeEnvironmentId ? { worktreeEnvironmentId: input.worktreeEnvironmentId } : {}),
        // Parked waits do not expire after 10 minutes; user can answer hours later.
        expiresAt: undefined,
      };
      const updated = db.prepare(`
        UPDATE task_waits
        SET condition_json = ?
        WHERE wait_id = ? AND status = 'active'
      `).run(JSON.stringify(nextCondition), existing.id);
      if (updated.changes !== 1) return undefined;

      if (existing.taskRunId) {
        const runs = new TaskRunRepository();
        const run = runs.get(existing.taskRunId);
        if (run && run.status === 'running') {
          runs.setStatus({
            runId: run.id,
            expectedVersion: run.version,
            from: ['running'],
            to: 'waiting',
            actor: { kind: 'system', id: 'external-hitl-park' },
          });
        }
      }
      const task = new TaskRepository().get(existing.taskId);
      if (task) {
        enqueueTaskChangedEvent(db, {
          taskId: task.id,
          projectId: task.projectId,
          version: task.version,
          changedFields: ['attention', 'runs'],
          source: 'runtime',
        });
      }
      if (existing.taskRunId) {
        recordTaskLiveHitlStage(
          existing.taskId,
          existing.taskRunId,
          'parked',
          `Parked waiting for user response: ${cond.request.question.slice(0, 100)}`,
        );
      }
      return new TaskRunRepository().getWait(existing.id);
    });
  } catch (err) {
    log.warn({ err, promptId: input.promptId }, 'Failed to park delegated external TaskWait');
    return undefined;
  }
}

/** Check whether a task has an active parked external-prompt wait. */
export function hasParkedExternalPromptWait(taskId: string): boolean {
  if (!isXopcDatabaseOpen()) return false;
  return Boolean(getSqliteDatabase().prepare(`
    SELECT 1 FROM task_waits
    WHERE task_id = ?
      AND status = 'active'
      AND json_extract(condition_json, '$.type') = 'external_prompt'
      AND json_extract(condition_json, '$.mode') = 'parked'
    LIMIT 1
  `).get(taskId));
}

/** Format a resolved parked external prompt as a structured resume prompt for nativeSessionId. */
export function formatParkedPromptResumeMessage(input: {
  wait: TaskWait;
  decision?: string;
  answer?: string;
  supersededInstruction?: string;
}): string {
  const cond = readExternalPromptCondition(input.wait);
  if (input.supersededInstruction?.trim()) {
    return [
      '<owner_response mode="superseded">',
      `Previous pending question: ${cond?.request.question ?? input.wait.reason}`,
      'The user sent a superseding direction from the main conversation. Follow this updated direction and continue:',
      '',
      input.supersededInstruction.trim(),
      '</owner_response>',
    ].join('\n');
  }
  if (cond?.externalKind === 'approval') {
    const approved = input.decision === 'approve' || input.decision === 'approve_session' || input.decision === 'approve_task';
    return [
      `<owner_response kind="approval" decision="${approved ? 'approve' : 'deny'}">`,
      `Action: ${cond.request.title ?? cond.request.actionKind ?? 'action'}`,
      `Prompt: ${cond.request.question}`,
      approved
        ? 'The user APPROVED this action. Proceed with the task from where you paused.'
        : 'The user DENIED this action. Do not perform it; adapt your plan or report the blocker cleanly.',
      '</owner_response>',
    ].join('\n');
  }
  return [
    '<owner_response kind="question">',
    `Question: ${cond?.request.question ?? input.wait.reason}`,
    `User answer: ${input.answer ?? ''}`,
    'Continue the task using this answer.',
    '</owner_response>',
  ].join('\n');
}
