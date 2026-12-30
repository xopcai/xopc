import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  composeAgentTurnPolicies,
  createAgentTurnPolicy,
} from '../../agent/orchestration/agent-turn-policy.js';
import {
  closeXopcDatabase,
  openXopcDatabase,
} from '../../storage/sqlite/index.js';
import {
  createTaskBudgetPolicy,
  DEFAULT_TASK_BUDGET,
} from '../task-budget-policy.js';
import { clearTaskLiveActivity, getTaskLiveActivity, recordTaskLiveStart } from '../task-live-activity.js';

function toolContext(name: string) {
  return {
    toolCall: { id: `call-${name}`, name, arguments: {} },
    args: {},
    assistantMessage: {} as never,
    context: {} as never,
  };
}

function turnContext(withTools: boolean) {
  return {
    toolResults: withTools ? [{} as never] : [],
    assistantMessage: {} as never,
    messages: [],
  } as never;
}

describe('TaskBudgetPolicy', () => {
  beforeEach(() => {
    openXopcDatabase(':memory:');
  });

  afterEach(() => {
    clearTaskLiveActivity('task-budget-1');
    closeXopcDatabase();
  });

  it('uses 10x scaled default task budget limits for ordinary background tasks', () => {
    expect(DEFAULT_TASK_BUDGET).toEqual({
      maxDurationMs: 150 * 60 * 1000,
      maxToolCalls: 600,
      handoffRatio: 0.8,
    });
  });

  it('requests a single partial handoff at 80% cost and completes cleanly after handoff turn', async () => {
    let spentMicrousd = 1_000_000; // $1.00
    let nowMs = 10_000;
    recordTaskLiveStart('task-budget-1', 'run-1', true);

    const budget = createTaskBudgetPolicy({
      taskId: 'task-budget-1',
      runId: 'run-1',
      zh: true,
      now: () => nowMs,
      limits: {
        maxCostMicrousd: 2_000_000, // $2.00
        maxTotalTokens: 500_000,
        maxDurationMs: 3_600_000,
        maxToolCalls: 100,
        handoffRatio: 0.8,
      },
      readCumulativeUsage: () => ({
        totalTokens: 100_000,
        estimatedCostMicrousd: spentMicrousd,
        unknownCostCalls: 0,
        durationMs: 0,
        costCompleteness: 'complete',
      }),
    });

    expect(budget.policy.beforeModelRequest?.()).toBeUndefined();
    expect(await budget.policy.beforeToolCall(toolContext('web_search'))).toBeUndefined();
    expect(budget.policy.shouldStopAfterTurn(turnContext(true))).toBe(false);
    expect(budget.policy.takeContinuationMessage?.()).toBeUndefined();

    // Cross 80% cost threshold ($1.65 / $2.00)
    spentMicrousd = 1_650_000;
    nowMs += 5_000;
    expect(budget.policy.shouldStopAfterTurn(turnContext(true))).toBe(false);
    const handoffPrompt = budget.policy.takeContinuationMessage?.();
    expect(handoffPrompt).toContain('80%');
    expect(handoffPrompt).toContain('cost');
    // Exploratory tool is blocked, while publish_artifacts is still allowed before handoff request starts
    const blocked = await budget.policy.beforeToolCall(toolContext('web_search'));
    expect(blocked?.block).toBe(true);
    expect(await budget.policy.beforeToolCall(toolContext('publish_artifacts'))).toBeUndefined();

    // Handoff model request is allowed once
    expect(budget.policy.beforeModelRequest?.()).toBeUndefined();
    // During the handoff turn itself, publish_artifacts is still allowed (up to bounded finalize calls)
    expect(await budget.policy.beforeToolCall(toolContext('publish_artifacts'))).toBeUndefined();
    // Completing the handoff turn stops the run cleanly as completed so the delivered summary is preserved
    expect(budget.policy.shouldStopAfterTurn(turnContext(false))).toBe(true);
    expect(budget.policy.stopReason?.()).toBe('completed');
    expect(budget.policy.stopMessage?.()).toBeUndefined();
    expect(budget.snapshot()).toMatchObject({ handoffCompleted: true, stopReason: 'cost' });
    // Subsequent model request is still refused
    expect(budget.policy.beforeModelRequest?.()).toContain('cost');

    const live = getTaskLiveActivity('task-budget-1', 'run-1');
    expect(live?.budget?.spentCostMicrousd).toBe(1_650_000);
    expect(live?.budget?.handoffRequested).toBe(true);
    expect(live?.budget?.costAvailable).toBe(true);
  });

  it('reports limit stopReason when base policy hits maxTurns inside composeAgentTurnPolicies', () => {
    const base = createAgentTurnPolicy({ maxTurns: 1 });
    const budget = createTaskBudgetPolicy({
      taskId: 'task-budget-1',
      runId: 'run-base-limit',
      limits: { maxToolCalls: 100 },
      readCumulativeUsage: () => ({
        totalTokens: 0,
        estimatedCostMicrousd: 0,
        unknownCostCalls: 0,
        durationMs: 0,
        costCompleteness: 'complete',
      }),
    });
    const composed = composeAgentTurnPolicies(base, budget.policy);
    expect(composed.shouldStopAfterTurn(turnContext(false))).toBe(true);
    expect(composed.stopReason?.()).toBe('limit');
  });

  it('hard-stops immediately when crossing 100% of tokens or dueAt deadline', async () => {
    let nowMs = 100_000;
    const dueAt = 200_000;
    const budget = createTaskBudgetPolicy({
      taskId: 'task-budget-1',
      runId: 'run-2',
      now: () => nowMs,
      dueAt,
      limits: {
        maxTotalTokens: 100_000,
      },
      readCumulativeUsage: () => ({
        totalTokens: 50_000,
        estimatedCostMicrousd: 0,
        unknownCostCalls: 0,
        durationMs: 0,
        costCompleteness: 'complete',
      }),
    });

    expect(budget.policy.beforeModelRequest?.()).toBeUndefined();
    nowMs = 205_000; // past dueAt
    expect(budget.policy.beforeModelRequest?.()).toContain('deadline');
    const decision = await budget.policy.beforeToolCall(toolContext('read_file'));
    expect(decision).toMatchObject({ block: true, terminate: true });
    expect(budget.snapshot().stopReason).toBe('deadline');
  });

  it('falls back to token and duration limits when model cost is unknown and accumulates prior duration across restarts', async () => {
    let tokens = 40_000;
    let nowMs = 1_000_000;
    const budget = createTaskBudgetPolicy({
      taskId: 'task-budget-1',
      runId: 'run-3',
      now: () => nowMs,
      limits: {
        maxCostMicrousd: 100_000,
        maxTotalTokens: 100_000,
        maxDurationMs: 100_000,
      },
      readCumulativeUsage: () => ({
        totalTokens: tokens,
        estimatedCostMicrousd: 0,
        unknownCostCalls: 3,
        durationMs: 70_000, // prior run already spent 70s before restart
        costCompleteness: 'unknown',
      }),
    });

    const snap = budget.snapshot();
    expect(snap.costAvailable).toBe(false);
    expect(snap.spent.elapsedMs).toBe(70_000);
    expect(snap.maxPercent).toBe(70);

    // 15s later -> 85s / 100s => triggers duration handoff even though cost is unknown
    nowMs += 15_000;
    tokens = 45_000;
    expect(budget.policy.shouldStopAfterTurn(turnContext(true))).toBe(false);
    const prompt = budget.policy.takeContinuationMessage?.();
    expect(prompt).toContain('duration');
    expect(prompt).toContain('Model pricing is unavailable');
  });

  it('composes cleanly with base AgentTurnPolicy via composeAgentTurnPolicies', async () => {
    const base = createAgentTurnPolicy({
      authorizeToolCall: async ({ toolCall }) =>
        toolCall.name === 'forbidden_tool' ? { block: true, reason: 'Denied by base' } : undefined,
    });
    const budget = createTaskBudgetPolicy({
      taskId: 'task-budget-1',
      runId: 'run-4',
      limits: { maxToolCalls: 2 },
      readCumulativeUsage: () => ({
        totalTokens: 0,
        estimatedCostMicrousd: 0,
        unknownCostCalls: 0,
        durationMs: 0,
        costCompleteness: 'complete',
      }),
    });
    const composed = composeAgentTurnPolicies(base, budget.policy);

    expect(await composed.beforeToolCall(toolContext('forbidden_tool'))).toEqual({
      block: true,
      reason: 'Denied by base',
    });
    expect(await composed.beforeToolCall(toolContext('read_file'))).toBeUndefined();
    expect(await composed.beforeToolCall(toolContext('grep'))).toBeUndefined();
    const exhausted = await composed.beforeToolCall(toolContext('find'));
    expect(exhausted).toMatchObject({ block: true, terminate: true });
    expect(composed.stopReason?.()).toBe('limit');
  });

  it('transitions two-stage from Reserve (80%) to Closing (92%) with progressive tool narrowing', async () => {
    let tokens = 82_000;
    const budget = createTaskBudgetPolicy({
      taskId: 'task-budget-1',
      runId: 'run-two-stage',
      zh: true,
      limits: {
        maxTotalTokens: 100_000,
        handoffRatio: 0.8,
      },
      closingRatio: 0.92,
      readCumulativeUsage: () => ({
        totalTokens: tokens,
        estimatedCostMicrousd: 0,
        unknownCostCalls: 0,
        durationMs: 0,
        costCompleteness: 'unknown',
      }),
    });

    // At 82%: enters Reserve phase.
    expect(budget.policy.shouldStopAfterTurn(turnContext(true))).toBe(false);
    expect(budget.snapshot().phase).toBe('reserve');
    expect(budget.policy.takeContinuationMessage?.()).toContain('80%');

    // Reserve blocks heavy external exploration, but still allows local verification/writing & publish.
    expect((await budget.policy.beforeToolCall(toolContext('web_search')))?.block).toBe(true);
    expect((await budget.policy.beforeToolCall(toolContext('browser')))?.block).toBe(true);
    expect(await budget.policy.beforeToolCall(toolContext('read_file'))).toBeUndefined();
    expect(await budget.policy.beforeToolCall(toolContext('write_file'))).toBeUndefined();

    // Advance to 93%: transitions into Closing phase.
    tokens = 93_000;
    expect(budget.policy.beforeModelRequest?.()).toBeUndefined();
    expect(budget.policy.shouldStopAfterTurn(turnContext(true))).toBe(false);
    expect(budget.snapshot().phase).toBe('closing');
    expect(budget.policy.takeContinuationMessage?.()).toContain('最终收口阶段');

    // Closing blocks read_file / write_file and only permits finalize/publish tools.
    expect((await budget.policy.beforeToolCall(toolContext('read_file')))?.block).toBe(true);
    expect((await budget.policy.beforeToolCall(toolContext('write_file')))?.block).toBe(true);
    expect(await budget.policy.beforeToolCall(toolContext('publish_artifacts'))).toBeUndefined();

    // Closing allows publish_artifacts + a follow-up closing summary turn before stopping cleanly.
    expect(budget.policy.beforeModelRequest?.()).toBeUndefined();
    expect(await budget.policy.beforeToolCall(toolContext('publish_artifacts'))).toBeUndefined();
    expect(budget.policy.shouldStopAfterTurn(turnContext(true))).toBe(false);
    expect(budget.policy.beforeModelRequest?.()).toBeUndefined();
    expect(budget.policy.shouldStopAfterTurn(turnContext(false))).toBe(true);
    expect(budget.policy.stopReason?.()).toBe('completed');
    expect(budget.snapshot()).toMatchObject({ handoffCompleted: true, stopReason: 'total_tokens' });
  });

  it('still completes gracefully when writing the Reserve handoff summary nudges usage past 100%', () => {
    let tokens = 85_000;
    const budget = createTaskBudgetPolicy({
      taskId: 'task-budget-1',
      runId: 'run-graceful-over-100',
      limits: { maxTotalTokens: 100_000, handoffRatio: 0.8 },
      readCumulativeUsage: () => ({
        totalTokens: tokens,
        estimatedCostMicrousd: 0,
        unknownCostCalls: 0,
        durationMs: 0,
        costCompleteness: 'unknown',
      }),
    });

    expect(budget.policy.shouldStopAfterTurn(turnContext(true))).toBe(false);
    expect(budget.snapshot().phase).toBe('reserve');
    expect(budget.policy.beforeModelRequest?.()).toBeUndefined();

    // Final summary generation pushes token usage slightly over 100%
    tokens = 103_000;
    expect(budget.policy.shouldStopAfterTurn(turnContext(false))).toBe(true);
    expect(budget.policy.stopReason?.()).toBe('completed');
    expect(budget.policy.stopMessage?.()).toBeUndefined();
    expect(budget.snapshot().handoffCompleted).toBe(true);
  });

  it('does not mark handoffCompleted when the Reserve handoff reply itself aborted or failed', () => {
    const budget = createTaskBudgetPolicy({
      taskId: 'task-budget-1',
      runId: 'run-handoff-aborted',
      limits: { maxTotalTokens: 100_000, handoffRatio: 0.8 },
      readCumulativeUsage: () => ({
        totalTokens: 85_000,
        estimatedCostMicrousd: 0,
        unknownCostCalls: 0,
        durationMs: 0,
        costCompleteness: 'unknown',
      }),
    });

    expect(budget.policy.shouldStopAfterTurn(turnContext(true))).toBe(false);
    expect(budget.snapshot().phase).toBe('reserve');
    expect(budget.policy.beforeModelRequest?.()).toBeUndefined();

    // Provider abort during the handoff reply must not prematurely seal handoffCompleted
    expect(budget.policy.shouldStopAfterTurn({
      toolResults: [],
      message: { role: 'assistant', stopReason: 'aborted', content: [] },
      messages: [],
    } as never)).toBe(false);
    expect(budget.snapshot().handoffCompleted).toBe(false);

    // Subsequent clean recovery reply completes the handoff normally
    expect(budget.policy.beforeModelRequest?.()).toBeUndefined();
    expect(budget.policy.shouldStopAfterTurn({
      toolResults: [],
      message: { role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: 'Final summary' }] },
      messages: [],
    } as never)).toBe(true);
    expect(budget.snapshot().handoffCompleted).toBe(true);
    expect(budget.policy.stopReason?.()).toBe('completed');
  });

  it('reports limit with specific stopMessage when closing retries are exhausted without a final summary', () => {
    let tokens = 95_000;
    const budget = createTaskBudgetPolicy({
      taskId: 'task-budget-1',
      runId: 'run-closing-limit',
      limits: { maxTotalTokens: 100_000, handoffRatio: 0.8 },
      readCumulativeUsage: () => ({
        totalTokens: tokens,
        estimatedCostMicrousd: 0,
        unknownCostCalls: 0,
        durationMs: 0,
        costCompleteness: 'unknown',
      }),
    });

    expect(budget.policy.shouldStopAfterTurn(turnContext(true))).toBe(false);
    expect(budget.snapshot().phase).toBe('closing');

    // Model keeps calling tools across all 3 closing model requests without returning a summary
    for (let i = 0; i < 2; i++) {
      expect(budget.policy.beforeModelRequest?.()).toBeUndefined();
      expect(budget.policy.shouldStopAfterTurn(turnContext(true))).toBe(false);
    }
    expect(budget.policy.beforeModelRequest?.()).toBeUndefined();
    expect(budget.policy.shouldStopAfterTurn(turnContext(true))).toBe(true);
    expect(budget.policy.stopReason?.()).toBe('limit');
    expect(budget.policy.stopMessage?.()).toContain('total_tokens');
    expect(budget.snapshot().handoffCompleted).toBe(false);
  });

  it('forces immediate Closing phase when loop guard signals 6 consecutive no-progress calls', async () => {
    const budget = createTaskBudgetPolicy({
      taskId: 'task-budget-1',
      runId: 'run-loop-close',
      limits: {
        maxTotalTokens: 100_000,
      },
      readCumulativeUsage: () => ({
        totalTokens: 10_000,
        estimatedCostMicrousd: 0,
        unknownCostCalls: 0,
        durationMs: 0,
        costCompleteness: 'unknown',
      }),
    });

    budget.policy.onToolLoopDetected?.({ toolName: 'exec_command', streak: 3, alternating: false });
    expect(budget.snapshot().phase).toBe('normal');

    budget.policy.onToolLoopDetected?.({ toolName: 'exec_command', streak: 6, alternating: false });
    expect(budget.snapshot().phase).toBe('closing');
    expect(budget.snapshot().handoffReason).toBe('loop_stalled');
    expect(budget.policy.takeContinuationMessage?.()).toContain('loop_stalled');

    expect((await budget.policy.beforeToolCall(toolContext('exec_command')))?.block).toBe(true);
    expect(await budget.policy.beforeToolCall(toolContext('publish_artifacts'))).toBeUndefined();
  });
});
