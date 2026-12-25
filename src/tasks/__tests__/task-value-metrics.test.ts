import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  closeXopcDatabase,
  getSqliteDatabase,
  openXopcDatabase,
} from '../../storage/sqlite/index.js';
import {
  finishAiUsageEvent,
  insertAiUsageEvent,
  summarizeAiUsageForRuns,
  summarizeAiUsageForTask,
} from '../../storage/sqlite/ai-usage-repository.js';
import { TaskContextRepository } from '../task-context-repository.js';
import { TaskRepository } from '../task-repository.js';
import { TaskRunRepository } from '../task-run-repository.js';
import { TaskValueMetricsService } from '../task-value-metrics-service.js';

describe('task-level AI usage aggregation and TaskValueMetricsService', () => {
  beforeEach(() => {
    openXopcDatabase(':memory:');
  });

  afterEach(() => {
    closeXopcDatabase();
  });

  it('aggregates ai_usage_events per task without double-counting shared conversation/run rows', () => {
    const tasks = new TaskRepository();
    const runs = new TaskRunRepository();
    const t0 = Date.now() - 60_000;
    getSqliteDatabase().prepare(
      `INSERT INTO sessions (conversation_id, agent_id, active_transcript_id, created_at, updated_at, last_accessed_at)
       VALUES ('conv-task-1', 'main', 'tr-1', ?, ?, ?)`,
    ).run(t0, t0, t0);

    const task = tasks.create({
      title: 'Overnight research brief',
      objective: 'Synthesize Q1 reports',
      now: t0,
    });
    const run1 = runs.create({
      id: 'run-1',
      taskId: task.id,
      executorKind: 'agent',
      executorRef: { agentId: 'main' },
      trigger: { kind: 'api' },
      correlationId: 'run-1',
      idempotencyKey: 'run-1',
      contractVersion: 1,
      conversationId: 'conv-task-1',
      now: t0 + 1_000,
    });
    const contextRepo = new TaskContextRepository();
    const snap1 = contextRepo.captureSnapshot({
      ownerKind: 'task_run',
      ownerId: run1.id,
      conversationId: 'conv-task-1',
      query: task.contract!.objective,
      selectedItems: [],
      authorizationSnapshot: { grants: [] },
    });
    const started1 = runs.start({
      runId: run1.id,
      expectedVersion: run1.version,
      contextSnapshotId: snap1.id,
      policySnapshot: {},
      conversationId: 'conv-task-1',
      now: t0 + 1_200,
    })!;
    runs.finalize({
      runId: started1.id,
      expectedVersion: started1.version,
      now: t0 + 4_200,
      receipt: {
        status: 'failed',
        summary: 'Interrupted before retry',
        changes: [],
        evidence: [],
        verification: { status: 'unverified', checks: [] },
        remainingWork: ['Finish report'],
        needsUser: false,
        completionVerdict: 'partial',
      },
    });
    const run2 = runs.create({
      id: 'run-2',
      taskId: task.id,
      executorKind: 'agent',
      executorRef: { agentId: 'main' },
      trigger: { kind: 'retry' },
      correlationId: 'run-2',
      idempotencyKey: 'run-2',
      contractVersion: 1,
      conversationId: 'conv-task-1',
      now: t0 + 5_000,
    });

    insertAiUsageEvent({
      id: 'ev-1',
      traceId: 'trace-1',
      conversationId: 'conv-task-1',
      runId: run1.id,
      agentId: 'main',
      category: 'task',
      operation: 'task.run',
      trigger: 'api',
      reasonKey: 'task_run',
      provider: 'openai',
      model: 'gpt-5',
      status: 'running',
      startedAt: t0 + 1_000,
      costSource: 'model_catalog',
    });
    finishAiUsageEvent('ev-1', {
      status: 'succeeded',
      finishedAt: t0 + 4_000,
      usage: { input: 1000, output: 500, totalTokens: 1500 },
      estimatedCostMicrousd: 250_000,
    });

    // Subagent call on same conversation during run2's active window [5_500, 10_000]
    insertAiUsageEvent({
      id: 'ev-2',
      traceId: 'trace-1',
      conversationId: 'conv-task-1',
      runId: 'subagent-1',
      agentId: 'main',
      category: 'task',
      operation: 'task.subagent',
      trigger: 'subagent',
      reasonKey: 'subagent',
      provider: 'openai',
      model: 'gpt-5',
      status: 'running',
      startedAt: t0 + 5_800,
      costSource: 'model_catalog',
    });
    finishAiUsageEvent('ev-2', {
      status: 'succeeded',
      finishedAt: t0 + 8_800,
      usage: { input: 2000, output: 1000, totalTokens: 3000 },
      estimatedCostMicrousd: 500_000,
    });

    // Unrelated chat turn on same conversation after run2 completed — must be excluded
    insertAiUsageEvent({
      id: 'ev-unrelated',
      traceId: 'trace-chat',
      conversationId: 'conv-task-1',
      runId: 'chat-turn-99',
      agentId: 'main',
      category: 'chat',
      operation: 'agent.answer',
      trigger: 'user',
      reasonKey: 'chat',
      provider: 'openai',
      model: 'gpt-5',
      status: 'running',
      startedAt: t0 + 25_000,
      costSource: 'model_catalog',
    });
    finishAiUsageEvent('ev-unrelated', {
      status: 'succeeded',
      finishedAt: t0 + 26_000,
      usage: { input: 5000, output: 1000, totalTokens: 6000 },
      estimatedCostMicrousd: 999_000,
    });

    // Complete run2 BEFORE checking per-task window-bounded aggregation
    const snap2 = contextRepo.captureSnapshot({
      ownerKind: 'task_run',
      ownerId: run2.id,
      conversationId: 'conv-task-1',
      query: task.contract!.objective,
      selectedItems: [],
      authorizationSnapshot: { grants: [] },
    });
    const started2 = runs.start({
      runId: run2.id,
      expectedVersion: run2.version,
      contextSnapshotId: snap2.id,
      policySnapshot: {},
      conversationId: 'conv-task-1',
      now: t0 + 5_500,
    })!;
    runs.finalize({
      runId: started2.id,
      expectedVersion: started2.version,
      now: t0 + 10_000,
      receipt: {
        status: 'succeeded',
        summary: 'Brief ready',
        changes: [],
        evidence: [],
        verification: { status: 'passed', checks: [] },
        remainingWork: [],
        needsUser: false,
        completionVerdict: 'achieved',
      },
    });

    const perTask = summarizeAiUsageForTask(task.id);
    expect(perTask.calls).toBe(2);
    expect(perTask.totalTokens).toBe(4500);
    expect(perTask.estimatedCostMicrousd).toBe(750_000);
    expect(perTask.knownCostUsd).toBe('0.75');
    expect(perTask.durationMs).toBe(6_000);
    expect(perTask.costCompleteness).toBe('complete');

    const byRuns = summarizeAiUsageForRuns({ runIds: [run1.id], conversationIds: ['conv-task-1'] });
    expect(byRuns.calls).toBe(3);

    tasks.setLifecycle({
      taskId: task.id,
      expectedVersion: task.version,
      phase: 'closed',
      resolution: 'done',
      now: t0 + 40_000,
    });

    const metrics = new TaskValueMetricsService().get();
    expect(metrics.tasks.firstPassAccepted).toBe(1);
    expect(metrics.tasks.firstPassAcceptanceRate).toBe(1);
    expect(metrics.tasks.avgReviewLatencyMs).toBe(30_000);
    expect(metrics.tasks.totalCostMicrousd).toBe(750_000);
    expect(metrics.tasks.avgCostMicrousdPerDelivery).toBe(750_000);
    expect(metrics.tasks.totalTokens).toBe(4500);
    expect(metrics.tasks.unknownCostDeliveries).toBe(0);
  });
});
