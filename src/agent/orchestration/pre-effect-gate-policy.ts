import type { XopcToolMetadata } from '../embedded/tool-metadata.js';
import { isXopcDatabaseOpen } from '../../storage/sqlite/connection.js';
import { findSessionInputByRunId } from '../../storage/sqlite/session-input-repository.js';
import { TaskConversationRepository } from '../../tasks/task-conversation-repository.js';
import { TaskRepository } from '../../tasks/task-repository.js';
import { TaskRunRepository } from '../../tasks/task-run-repository.js';
import { createLogger } from '../../utils/logger.js';
import type { AgentTurnPolicy } from './agent-turn-policy.js';
import { classifyToolSideEffect } from './tool-side-effect.js';

const log = createLogger('PreEffectGatePolicy');

export interface TaskEffectLivenessState {
  task?: {
    phase: string;
    resolution?: string | null;
  };
  run?: {
    status: string;
  };
  conversationState?: {
    assignmentEpoch: number;
    activeConversationId?: string | null;
  };
}

export interface TaskEffectGuardConfig {
  taskId: string;
  taskRunId?: string;
  expectedConversationId: string;
  expectedAssignmentEpoch: number;
  readState?: () => TaskEffectLivenessState | undefined;
}

export interface CreatePreEffectGatePolicyOptions {
  conversationId?: string;
  runId?: string;
  parentSignal?: AbortSignal;
  isParentAlive?: () => boolean;
  taskGuard?: TaskEffectGuardConfig;
  resolveToolMetadata?: (toolName: string) => XopcToolMetadata | undefined;
}

const TERMINAL_RUN_STATUSES = new Set(['cancelled', 'failed', 'timed_out', 'succeeded']);

function readDefaultTaskState(config: TaskEffectGuardConfig): TaskEffectLivenessState | undefined {
  if (!isXopcDatabaseOpen()) return undefined;
  const task = new TaskRepository().get(config.taskId);
  const run = config.taskRunId ? new TaskRunRepository().get(config.taskRunId) : undefined;
  const conversationState = new TaskConversationRepository().getState(config.taskId);
  return {
    ...(task ? { task: { phase: task.phase, resolution: task.resolution } } : {}),
    ...(run ? { run: { status: run.status } } : {}),
    ...(conversationState
      ? {
          conversationState: {
            assignmentEpoch: conversationState.assignmentEpoch,
            activeConversationId: conversationState.activeConversationId,
          },
        }
      : {}),
  };
}

/**
 * Lightweight pre-execution side-effect gate (zero DB migrations).
 *
 * Before any non-`read_only` tool call executes, verifies:
 * 1. The parent/current run signal is still alive (prevents orphan subagent side effects).
 * 2. For TaskRun-bound executions, the task is not cancelled/closed, the run is not
 *    terminated, and `assignmentEpoch` + `activeConversationId` have not changed.
 */
export function createPreEffectGatePolicy(
  options: CreatePreEffectGatePolicyOptions,
): AgentTurnPolicy {
  let terminated = false;

  return {
    reset() {
      terminated = false;
    },

    async beforeToolCall(context, signal) {
      const metadata = options.resolveToolMetadata?.(context.toolCall.name);
      const sideEffect = classifyToolSideEffect(context.toolCall.name, context.args, metadata);
      if (sideEffect === 'read_only') {
        return undefined;
      }

      if (signal?.aborted || options.parentSignal?.aborted || (options.isParentAlive && !options.isParentAlive())) {
        terminated = true;
        log.warn(
          {
            conversationId: options.conversationId,
            runId: options.runId,
            toolName: context.toolCall.name,
            sideEffect,
            phase: 'pre_effect_gate',
          },
          `Blocked ${sideEffect} tool ${context.toolCall.name}: parent or run is no longer active`,
        );
        return {
          block: true,
          terminate: true,
          reason: 'Run or parent execution is no longer active; side-effect tool execution blocked.',
        };
      }

      const taskGuard = options.taskGuard;
      if (!taskGuard) return undefined;

      const state = (taskGuard.readState ?? (() => readDefaultTaskState(taskGuard)))();
      if (!state) return undefined;

      if (!state.task || (state.task.phase === 'closed' && state.task.resolution !== 'done')) {
        terminated = true;
        const phaseDesc = state.task ? `${state.task.phase}:${state.task.resolution ?? 'none'}` : 'missing';
        log.warn(
          {
            conversationId: options.conversationId,
            runId: options.runId,
            taskId: taskGuard.taskId,
            toolName: context.toolCall.name,
            phaseDesc,
          },
          `Blocked side-effect tool ${context.toolCall.name}: task is closed or missing (${phaseDesc})`,
        );
        return {
          block: true,
          terminate: true,
          reason: `Task is no longer active (${phaseDesc}); side-effect tool execution blocked.`,
        };
      }

      if (state.run && TERMINAL_RUN_STATUSES.has(state.run.status)) {
        terminated = true;
        log.warn(
          {
            conversationId: options.conversationId,
            runId: options.runId,
            taskId: taskGuard.taskId,
            taskRunId: taskGuard.taskRunId,
            runStatus: state.run.status,
            toolName: context.toolCall.name,
          },
          `Blocked side-effect tool ${context.toolCall.name}: task run is ${state.run.status}`,
        );
        return {
          block: true,
          terminate: true,
          reason: `TaskRun is ${state.run.status}; side-effect tool execution blocked.`,
        };
      }

      if (state.conversationState) {
        if (state.conversationState.assignmentEpoch !== taskGuard.expectedAssignmentEpoch) {
          terminated = true;
          log.warn(
            {
              conversationId: options.conversationId,
              runId: options.runId,
              taskId: taskGuard.taskId,
              expectedAssignmentEpoch: taskGuard.expectedAssignmentEpoch,
              currentAssignmentEpoch: state.conversationState.assignmentEpoch,
              toolName: context.toolCall.name,
            },
            `Blocked side-effect tool ${context.toolCall.name}: task assignmentEpoch changed`,
          );
          return {
            block: true,
            terminate: true,
            reason: `Task assignment epoch changed (${taskGuard.expectedAssignmentEpoch} -> ${state.conversationState.assignmentEpoch}); stale executor side effect blocked.`,
          };
        }

        if (
          state.conversationState.activeConversationId
          && state.conversationState.activeConversationId !== taskGuard.expectedConversationId
        ) {
          terminated = true;
          log.warn(
            {
              conversationId: options.conversationId,
              runId: options.runId,
              taskId: taskGuard.taskId,
              expectedConversationId: taskGuard.expectedConversationId,
              activeConversationId: state.conversationState.activeConversationId,
              toolName: context.toolCall.name,
            },
            `Blocked side-effect tool ${context.toolCall.name}: task reassigned to another session`,
          );
          return {
            block: true,
            terminate: true,
            reason: 'Task was reassigned to another session; stale executor side effect blocked.',
          };
        }
      }

      return undefined;
    },

    async afterToolCall() {
      return undefined;
    },

    shouldStopAfterTurn() {
      return terminated;
    },

    stopReason() {
      return terminated ? 'limit' : 'completed';
    },
  };
}

/**
 * Resolves a task-epoch pre-effect guard when `conversationId` is executing a TaskRun.
 * Returns `undefined` for non-task conversations or when the database is not open.
 */
export function resolveTaskPreEffectGateForSession(
  conversationId: string,
  runId?: string,
  parentSignal?: AbortSignal,
  resolveToolMetadata?: (toolName: string) => XopcToolMetadata | undefined,
): AgentTurnPolicy | undefined {
  if (!isXopcDatabaseOpen()) return undefined;
  const input = runId ? findSessionInputByRunId(conversationId, runId) : undefined;
  let taskId: string | undefined;
  let taskRunId: string | undefined = input?.taskRunId;
  if (taskRunId) {
    taskId = new TaskRunRepository().get(taskRunId)?.taskId;
  }
  const conversations = new TaskConversationRepository();
  if (!taskId) {
    const active = conversations.resolveActiveExecutionSession(conversationId);
    taskId = active?.taskId;
    taskRunId ??= active?.runId;
  }
  if (!taskId) return undefined;

  const state = conversations.getState(taskId);
  if (!state) return undefined;

  return createPreEffectGatePolicy({
    conversationId,
    runId,
    parentSignal,
    resolveToolMetadata,
    taskGuard: {
      taskId,
      taskRunId,
      expectedConversationId: conversationId,
      expectedAssignmentEpoch: state.assignmentEpoch,
    },
  });
}
