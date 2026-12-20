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
import { getOvernightTemplateBudget } from './overnight-templates.js';
import { resolveTaskLocale } from './task-language.js';
import { recordTaskLiveBudget, type TaskLiveBudgetSnapshot } from './task-live-activity.js';
import { TaskRepository } from './task-repository.js';
import { TaskRunRepository } from './task-run-repository.js';

const log = createLogger('TaskBudgetPolicy');

export type TaskBudgetDimension = 'duration' | 'deadline' | 'total_tokens' | 'cost' | 'tool_calls' | 'loop_stalled';
export type TaskBudgetPhase = 'normal' | 'reserve' | 'closing';

export interface TaskBudgetSnapshot {
  taskId: string;
  runId: string;
  limits: TaskBudgetSpec;
  dueAt?: number;
  phase: TaskBudgetPhase;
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
  /** Ratio (default 0.92) at which Reserve narrows strictly to Closing publish/checkpoint tools. */
  closingRatio?: number;
  /** Consecutive no-progress tool loop streak (default 6) that forces Closing phase immediately. */
  loopEscalationStreak?: number;
  /** Reads cumulative persisted usage (across restarts) for this task. */
  readCumulativeUsage?: () => Pick<TaskAiUsageTotals, 'totalTokens' | 'estimatedCostMicrousd' | 'unknownCostCalls' | 'durationMs' | 'costCompleteness'>;
  /** Reads prior wall-clock elapsed time (ms) from previous task runs. */
  readPriorWallClockMs?: () => number;
  onBudgetUpdate?: (snapshot: TaskBudgetSnapshot) => void;
}

/** Heavy external exploration tools blocked as soon as the task enters Reserve phase. */
const RESERVE_BLOCKED_EXPLORE_TOOLS = new Set([
  'web_search',
  'web_fetch',
  'web_extract',
  'fetch_text',
  'browser_use',
  'delegate_subagent',
  'image_generation',
  'clarify',
]);

/** Finalize-only tools permitted during Closing phase. */
const HANDOFF_ALLOWED_TOOLS = new Set([
  'research_checkpoint',
  'publish_artifacts',
  'publish_task_result',
  'task_collaboration',
]);

const MAX_RESERVE_TOOL_TURNS = 2;
const MAX_CLOSING_MODEL_REQUESTS = 3;
const MAX_HANDOFF_FINALIZE_CALLS = 3;
const DEADLINE_HANDOFF_RESERVE_MS = 15 * 60 * 1000;

export function createTaskBudgetPolicy(options: CreateTaskBudgetPolicyOptions) {
  const now = options.now ?? Date.now;
  const startedAt = now();
  const handoffRatio = Math.min(0.95, Math.max(0.5, options.limits.handoffRatio ?? 0.8));
  const closingRatio = Math.min(0.98, Math.max(handoffRatio + 0.05, options.closingRatio ?? 0.92));
  const loopEscalationStreak = Math.max(2, options.loopEscalationStreak ?? 6);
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
  let phase: TaskBudgetPhase = 'normal';
  let reserveToolTurns = 0;
  let handoffFinalizeCalls = 0;
  let handoffRequested = false;
  let handoffRequestStarted = false;
  let closingModelRequests = 0;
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

  const buildClosingMessage = (reason: TaskBudgetDimension): string => {
    if (options.zh) {
      return `任务已进入最终收口阶段（原因：${reason}）。仅保留产物发布与阶段汇报工具（publish_artifacts / publish_task_result / research_checkpoint / task_collaboration）。请立即发布已有成果并输出简洁结论，停止所有新探测。`;
    }
    return `Task entered final Closing phase (reason: ${reason}). Only finalization tools (publish_artifacts, publish_task_result, research_checkpoint, task_collaboration) remain available. Immediately publish verified deliverables and deliver a concise summary; stop all new exploration.`;
  };

  const emitSnapshot = (measured = measure()): TaskBudgetSnapshot => {
    const snap: TaskBudgetSnapshot = {
      taskId: options.taskId,
      runId: options.runId,
      limits: options.limits,
      ...(options.dueAt ? { dueAt: options.dueAt } : {}),
      phase,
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

  const enterReserve = (reason: TaskBudgetDimension, costAvailable: boolean) => {
    if (phase !== 'normal') return;
    phase = 'reserve';
    handoffRequested = true;
    handoffReason = reason;
    continuation = buildHandoffMessage(reason, costAvailable);
    log.info(
      { taskId: options.taskId, runId: options.runId, reason, handoffRatio, phase },
      `Task budget reached ${Math.round(handoffRatio * 100)}% (${reason}); entering Reserve phase`,
    );
  };

  const enterClosing = (reason: TaskBudgetDimension) => {
    if (phase === 'closing') return;
    phase = 'closing';
    handoffRequested = true;
    handoffReason ??= reason;
    continuation = buildClosingMessage(reason);
    log.warn(
      { taskId: options.taskId, runId: options.runId, reason, closingRatio, phase },
      `Task entering Closing phase (${reason}); restricting tools to finalize/publish only`,
    );
  };

  const policy: AgentTurnPolicy = {
    reset() {
      // Preserve cumulative spend across resets within the same task run.
      emitSnapshot();
    },

    onToolLoopDetected(signal) {
      if (signal.streak >= loopEscalationStreak && phase !== 'closing') {
        enterClosing('loop_stalled');
        emitSnapshot(measure(false));
      }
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
      if (phase === 'closing') {
        if (closingModelRequests >= MAX_CLOSING_MODEL_REQUESTS) {
          stopReason = handoffReason ?? 'duration';
          emitSnapshot(measured);
          return `Task budget handoff already completed (${stopReason}); no additional model request is permitted.`;
        }
        closingModelRequests += 1;
        handoffRequestStarted = true;
      } else if (phase === 'reserve') {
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

      const closingHit = firstAtThreshold(measured.ratios, closingRatio);
      if (closingHit) {
        enterClosing(closingHit);
      } else {
        const near = firstAtThreshold(measured.ratios, handoffRatio);
        if (near) {
          enterReserve(near, measured.costAvailable);
        }
      }

      if (phase === 'closing') {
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
            ? `任务已进入最终收口阶段（${handoffReason ?? 'duration'}），仅允许发布成果或保存检查点（publish_artifacts / publish_task_result / research_checkpoint）。请直接完成收口。`
            : `Task is in final Closing phase (${handoffReason ?? 'duration'}); only finalize/publish tools are permitted. Deliver your final handoff now.`,
        };
      }

      if (phase === 'reserve') {
        if (RESERVE_BLOCKED_EXPLORE_TOOLS.has(context.toolCall.name)) {
          emitSnapshot(measured);
          return {
            block: true,
            reason: options.zh
              ? `任务预算已达 ${Math.round(handoffRatio * 100)}%（${handoffReason ?? 'duration'}），已进入保留收尾期，禁用新的外部探索工具。请使用本地验证与发布工具整理已确认成果。`
              : `Task budget reached ${Math.round(handoffRatio * 100)}% (${handoffReason ?? 'duration'}); in Reserve phase, new external exploration tools are disabled. Use local verification and publish tools to finalize confirmed deliverables.`,
          };
        }
        if (HANDOFF_ALLOWED_TOOLS.has(context.toolCall.name)) {
          if (handoffFinalizeCalls >= MAX_HANDOFF_FINALIZE_CALLS) {
            emitSnapshot(measured);
            return {
              block: true,
              reason: options.zh
                ? '最终发布工具调用已达上限，请直接输出收口总结。'
                : 'Finalize tool call limit reached; output your concise closing summary now.',
            };
          }
          handoffFinalizeCalls += 1;
        }
        emitSnapshot(measured);
        return undefined;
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
      if (phase === 'closing') {
        if (
          closingModelRequests >= 1
          && (context.toolResults.length === 0 || closingModelRequests >= MAX_CLOSING_MODEL_REQUESTS)
        ) {
          stopReason = handoffReason ?? 'duration';
          emitSnapshot(measured);
          return true;
        }
        emitSnapshot(measured);
        return false;
      }
      if (phase === 'reserve') {
        if (handoffRequestStarted && context.toolResults.length === 0) {
          stopReason = handoffReason ?? 'duration';
          emitSnapshot(measured);
          return true;
        }
        if (handoffRequestStarted && context.toolResults.length > 0) {
          reserveToolTurns += 1;
          const closingHit = firstAtThreshold(measured.ratios, closingRatio);
          if (closingHit || reserveToolTurns >= MAX_RESERVE_TOOL_TURNS) {
            enterClosing(closingHit ?? handoffReason ?? 'duration');
          }
        }
        emitSnapshot(measured);
        return false;
      }

      const closingHit = firstAtThreshold(measured.ratios, closingRatio);
      if (closingHit && context.toolResults.length > 0) {
        enterClosing(closingHit);
      } else {
        const near = firstAtThreshold(measured.ratios, handoffRatio);
        if (near && context.toolResults.length > 0) {
          enterReserve(near, measured.costAvailable);
        }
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
  const templateBudget = getOvernightTemplateBudget(delegationPolicy.templateId);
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
