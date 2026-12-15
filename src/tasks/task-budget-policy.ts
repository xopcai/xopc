import type { TaskBudgetSpec } from '@xopcai/gateway-contract';

import type { AgentTurnPolicy } from '../agent/orchestration/agent-turn-policy.js';
import { isXopcDatabaseOpen } from '../storage/sqlite/connection.js';
import {
  summarizeAiUsageForTask,
  summarizeTaskPriorWallClockMs,
  type TaskAiUsageTotals,
} from '../storage/sqlite/ai-usage-repository.js';
import { findSessionInputByRunId } from '../storage/sqlite/session-input-repository.js';
import { createLogger } from '../utils/logger.js';
import { getOvernightTemplate } from './overnight-templates.js';
import { resolveTaskLocale } from './task-language.js';
import { recordTaskLiveBudget, type TaskLiveBudgetSnapshot } from './task-live-activity.js';
import { TaskRepository } from './task-repository.js';
import { TaskRunRepository } from './task-run-repository.js';

const log = createLogger('TaskBudgetPolicy');

export type TaskBudgetDimension = 'duration' | 'deadline' | 'total_tokens' | 'cost' | 'tool_calls';

export interface TaskBudgetSnapshot {
  taskId: string;
  runId: string;
  limits: TaskBudgetSpec;
  dueAt?: number;
  spent: {
    elapsedMs: number;
    totalTokens: number;
    estimatedCostMicrousd: number;
    unknownCostCalls: number;
    toolCalls: number;
  };
  maxPercent: number;
  costAvailable: boolean;
  handoffRequested: boolean;
  handoffRequestStarted: boolean;
  handoffReason?: TaskBudgetDimension;
  stopReason?: TaskBudgetDimension;
}

export interface CreateTaskBudgetPolicyOptions {
  taskId: string;
  runId: string;
  limits: TaskBudgetSpec;
  dueAt?: number;
  zh?: boolean;
  now?: () => number;
  /** Reads cumulative persisted usage (across restarts) for this task. */
  readCumulativeUsage?: () => Pick<TaskAiUsageTotals, 'totalTokens' | 'estimatedCostMicrousd' | 'unknownCostCalls' | 'durationMs' | 'costCompleteness'>;
  /** Reads prior wall-clock elapsed time (ms) from previous task runs. */
  readPriorWallClockMs?: () => number;
  onBudgetUpdate?: (snapshot: TaskBudgetSnapshot) => void;
}

const HANDOFF_ALLOWED_TOOLS = new Set([
  'research_checkpoint',
  'publish_artifacts',
  'publish_task_result',
]);

const MAX_HANDOFF_FINALIZE_CALLS = 2;
const DEADLINE_HANDOFF_RESERVE_MS = 15 * 60 * 1000;

export function createTaskBudgetPolicy(options: CreateTaskBudgetPolicyOptions) {
  const now = options.now ?? Date.now;
  const startedAt = now();
  const handoffRatio = Math.min(0.95, Math.max(0.5, options.limits.handoffRatio ?? 0.8));
  const readUsage = options.readCumulativeUsage ?? (() => summarizeAiUsageForTask(options.taskId));
  let cachedUsage = readUsage();
  const priorElapsedMs = Math.max(
    0,
    options.readPriorWallClockMs
      ? options.readPriorWallClockMs()
      : options.readCumulativeUsage
        ? (cachedUsage.durationMs ?? 0)
        : summarizeTaskPriorWallClockMs(options.taskId, options.runId),
  );

  let toolCalls = 0;
  let handoffFinalizeCalls = 0;
  let handoffRequested = false;
  let handoffRequestStarted = false;
  let handoffReason: TaskBudgetDimension | undefined;
  let stopReason: TaskBudgetDimension | undefined;
  let continuation: string | undefined;

  const measure = (refreshUsage = true) => {
    if (refreshUsage) {
      cachedUsage = readUsage();
    }
    const current = cachedUsage;
    const currentElapsedMs = Math.max(0, now() - startedAt);
    const elapsedMs = priorElapsedMs + currentElapsedMs;
    const totalTokens = Math.max(0, current.totalTokens);
    const estimatedCostMicrousd = Math.max(0, current.estimatedCostMicrousd);
    const unknownCostCalls = Math.max(0, current.unknownCostCalls);
    // Cost limit is enforceable whenever we have known cost data (not 100% unknown).
    const costAvailable = current.costCompleteness !== 'unknown' || estimatedCostMicrousd > 0;

    const ratios: Array<{ dim: TaskBudgetDimension; ratio: number }> = [];
    if (options.limits.maxDurationMs && options.limits.maxDurationMs > 0) {
      ratios.push({ dim: 'duration', ratio: elapsedMs / options.limits.maxDurationMs });
    }
    if (options.dueAt && options.dueAt > 0) {
      const remaining = options.dueAt - now();
      if (remaining <= 0) {
        ratios.push({ dim: 'deadline', ratio: 1 });
      } else {
        const totalWindow = Math.max(1, options.dueAt - startedAt);
        const reserveMs = Math.min(DEADLINE_HANDOFF_RESERVE_MS, totalWindow * (1 - handoffRatio));
        if (remaining <= reserveMs) {
          ratios.push({ dim: 'deadline', ratio: handoffRatio });
        } else {
          ratios.push({ dim: 'deadline', ratio: Math.max(0, (totalWindow - remaining) / totalWindow) });
        }
      }
    }
    if (options.limits.maxTotalTokens && options.limits.maxTotalTokens > 0) {
      ratios.push({ dim: 'total_tokens', ratio: totalTokens / options.limits.maxTotalTokens });
    }
    if (options.limits.maxCostMicrousd && options.limits.maxCostMicrousd > 0 && costAvailable) {
      ratios.push({ dim: 'cost', ratio: estimatedCostMicrousd / options.limits.maxCostMicrousd });
    }
    if (options.limits.maxToolCalls && options.limits.maxToolCalls > 0) {
      ratios.push({ dim: 'tool_calls', ratio: toolCalls / options.limits.maxToolCalls });
    }

    const maxPercent = ratios.length > 0
      ? Math.min(100, Math.round(Math.max(...ratios.map((entry) => entry.ratio)) * 100))
      : 0;

    return {
      elapsedMs,
      totalTokens,
      estimatedCostMicrousd,
      unknownCostCalls,
      costAvailable,
      ratios,
      maxPercent,
    };
  };

  const firstAtThreshold = (
    ratios: Array<{ dim: TaskBudgetDimension; ratio: number }>,
    threshold: number,
  ): TaskBudgetDimension | undefined => ratios.find((entry) => entry.ratio >= threshold)?.dim;

  const buildHandoffMessage = (reason: TaskBudgetDimension, costAvailable: boolean): string => {
    const costNote = !costAvailable && options.limits.maxCostMicrousd
      ? (options.zh
        ? '（当前模型未配置单价，已按 Token / 时长预算兜底。）'
        : ' (Model pricing is unavailable; enforcing token and duration limits instead.)')
      : '';
    if (options.zh) {
      return `任务预算已接近上限（触发维度：${reason}，已达 ${Math.round(handoffRatio * 100)}% 阈值）。${costNote}`
        + '请不要再发起新的探索性工具调用：立即汇总已核验的阶段性成果、引用证据路径/来源，并明确列出未完成项与需要用户决定是否追加预算继续的事项。不要声称未核验的工作已完成。';
    }
    return `Task budget is approaching its ${reason} limit (${Math.round(handoffRatio * 100)}% threshold reached).${costNote} `
      + 'Do not run additional exploratory tool calls. Immediately deliver a partial handoff summarizing confirmed findings with source/file evidence, deliverables produced so far, remaining incomplete work, and whether the user should extend the budget to continue. Do not claim unverified work is complete.';
  };

  const emitSnapshot = (measured = measure()): TaskBudgetSnapshot => {
    const snap: TaskBudgetSnapshot = {
      taskId: options.taskId,
      runId: options.runId,
      limits: options.limits,
      ...(options.dueAt ? { dueAt: options.dueAt } : {}),
      spent: {
        elapsedMs: measured.elapsedMs,
        totalTokens: measured.totalTokens,
        estimatedCostMicrousd: measured.estimatedCostMicrousd,
        unknownCostCalls: measured.unknownCostCalls,
        toolCalls,
      },
      maxPercent: measured.maxPercent,
      costAvailable: measured.costAvailable,
      handoffRequested,
      handoffRequestStarted,
      ...(handoffReason ? { handoffReason } : {}),
      ...(stopReason ? { stopReason } : {}),
    };
    const liveBudget: TaskLiveBudgetSnapshot = {
      spentTokens: snap.spent.totalTokens,
      spentCostMicrousd: snap.spent.estimatedCostMicrousd,
      unknownCostCalls: snap.spent.unknownCostCalls,
      elapsedMs: snap.spent.elapsedMs,
      toolCalls: snap.spent.toolCalls,
      maxPercent: snap.maxPercent,
      handoffRequested: snap.handoffRequested,
      costAvailable: snap.costAvailable,
    };
    recordTaskLiveBudget(options.taskId, options.runId, liveBudget);
    options.onBudgetUpdate?.(snap);
    return snap;
  };

  const requestHandoff = (reason: TaskBudgetDimension, costAvailable: boolean) => {
    if (handoffRequested) return;
    handoffRequested = true;
    handoffReason = reason;
    continuation = buildHandoffMessage(reason, costAvailable);
    log.info(
      { taskId: options.taskId, runId: options.runId, reason, handoffRatio },
      `Task budget reached ${Math.round(handoffRatio * 100)}% (${reason}); requesting partial handoff`,
    );
  };

  const policy: AgentTurnPolicy = {
    reset() {
      // Preserve cumulative spend across resets within the same task run.
      emitSnapshot();
    },

    beforeModelRequest(signal) {
      signal?.throwIfAborted();
      const measured = measure();
      const hard = firstAtThreshold(measured.ratios, 1);
      if (hard || stopReason) {
        stopReason ??= hard;
        emitSnapshot(measured);
        log.warn(
          { taskId: options.taskId, runId: options.runId, stopReason },
          `Task hard budget limit reached (${stopReason}); stopping model request`,
        );
        return `Task budget exhausted (${stopReason}). Partial progress and evidence have been preserved.`;
      }
      if (handoffRequested) {
        if (handoffRequestStarted) {
          stopReason = handoffReason ?? 'duration';
          emitSnapshot(measured);
          return `Task budget handoff already completed (${stopReason}); no additional model request is permitted.`;
        }
        handoffRequestStarted = true;
      }
      emitSnapshot(measured);
      return undefined;
    },

    async beforeToolCall(context, signal) {
      signal?.throwIfAborted();
      const measured = measure(false);
      const hard = firstAtThreshold(measured.ratios, 1);
      if (hard || stopReason) {
        stopReason ??= hard;
        emitSnapshot(measured);
        return {
          block: true,
          terminate: true,
          reason: `Task budget exhausted (${stopReason}).`,
        };
      }

      const near = firstAtThreshold(measured.ratios, handoffRatio);
      if (near) {
        requestHandoff(near, measured.costAvailable);
      }

      if (handoffRequested) {
        const allowFinalizeTool = HANDOFF_ALLOWED_TOOLS.has(context.toolCall.name)
          && handoffFinalizeCalls < MAX_HANDOFF_FINALIZE_CALLS;
        if (allowFinalizeTool) {
          handoffFinalizeCalls += 1;
          emitSnapshot(measured);
          return undefined;
        }
        emitSnapshot(measured);
        return {
          block: true,
          reason: options.zh
            ? `任务预算已达 ${Math.round(handoffRatio * 100)}%（${handoffReason ?? 'duration'}），已禁用新的探索性工具调用。请直接整理已确认成果并完成收口。`
            : `Task budget reached ${Math.round(handoffRatio * 100)}% (${handoffReason ?? 'duration'}); exploratory tool calls are disabled. Deliver your partial handoff now.`,
        };
      }

      if (context.toolCall.name !== 'data_batch' && context.toolCall.name !== 'research_checkpoint') {
        toolCalls += 1;
      }
      emitSnapshot(measured);
      return undefined;
    },

    async afterToolCall(_context) {
      emitSnapshot(measure(false));
      return undefined;
    },

    shouldStopAfterTurn(context) {
      const measured = measure(true);
      const hard = firstAtThreshold(measured.ratios, 1);
      if (hard || stopReason) {
        stopReason ??= hard;
        emitSnapshot(measured);
        return true;
      }
      if (handoffRequestStarted) {
        stopReason = handoffReason ?? 'duration';
        emitSnapshot(measured);
        return true;
      }
      if (handoffRequested) {
        emitSnapshot(measured);
        return false;
      }
      const near = firstAtThreshold(measured.ratios, handoffRatio);
      if (near && context.toolResults.length > 0) {
        requestHandoff(near, measured.costAvailable);
      }
      emitSnapshot(measured);
      return false;
    },

    takeContinuationMessage() {
      const msg = continuation;
      continuation = undefined;
      return msg;
    },

    stopReason() {
      return stopReason ? 'limit' : 'completed';
    },
  };

  return {
    policy,
    snapshot: () => emitSnapshot(),
  };
}

/**
 * Resolves a TaskBudgetPolicy for an active task-bound session turn if the task contract
 * declares a budget or overnight execution policy. Returns `undefined` for ordinary tasks.
 */
export function resolveTaskBudgetPolicyForSession(
  conversationId: string,
  runId: string,
): ReturnType<typeof createTaskBudgetPolicy> | undefined {
  if (!isXopcDatabaseOpen()) return undefined;
  const input = findSessionInputByRunId(conversationId, runId);
  if (!input?.taskRunId) return undefined;
  const run = new TaskRunRepository().get(input.taskRunId);
  if (!run) return undefined;
  const task = new TaskRepository().get(run.taskId);
  const delegationPolicy = task?.contract?.delegationPolicy;
  if (!task || !delegationPolicy) return undefined;

  const isOvernight = delegationPolicy.executionMode === 'overnight';
  const templateBudget = getOvernightTemplate(delegationPolicy.templateId)?.defaultBudget;
  const limits: TaskBudgetSpec | undefined = delegationPolicy.budget
    ? { ...(isOvernight ? templateBudget : undefined), ...delegationPolicy.budget }
    : isOvernight
      ? templateBudget
      : undefined;

  if (!limits && !task.dueAt) return undefined;

  return createTaskBudgetPolicy({
    taskId: task.id,
    runId: run.id,
    limits: limits ?? {},
    ...(task.dueAt ? { dueAt: task.dueAt } : {}),
    zh: resolveTaskLocale(task) === 'zh',
  });
}
