import { HomeResponseSchema } from '@xopcai/gateway-contract';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  closeXopcDatabase,
  openXopcDatabase,
} from '../../storage/sqlite/index.js';
import { HomeQueryService } from '../home-query-service.js';
import { TaskContextRepository } from '../task-context-repository.js';
import { TaskOutboxRepository } from '../task-outbox-repository.js';
import { TaskRepository } from '../task-repository.js';
import { TaskRunRepository } from '../task-run-repository.js';

describe('HomeQueryService overnight projection', () => {
  beforeEach(() => {
    openXopcDatabase(':memory:');
  });

  afterEach(() => {
    closeXopcDatabase();
  });

  it('projects overnightDeliveries, pendingOutbox, and eveningCandidates conforming to HomeResponseSchema', async () => {
    const tasks = new TaskRepository();
    const runs = new TaskRunRepository();
    const outbox = new TaskOutboxRepository();
    const contextRepo = new TaskContextRepository();
    const now = Date.now();

    // 1. An overnight completed task with a staged Outbox draft
    const overnightTask = tasks.create({
      title: 'Q1 渠道调研简报',
      objective: '整理 Q1 渠道数据并形成调研简报',
      acceptanceCriteria: ['包含结论与数据依据', '附上来源清单'],
      delegationPolicy: {
        executionMode: 'overnight',
        templateId: 'research_brief',
        budget: { maxCostMicrousd: 2_000_000, softWarnRatio: 0.8 },
        scope: { outboxPolicy: 'stage_all_external' },
      },
      now: now - 3_600_000,
    });
    const run = runs.create({
      id: 'run-overnight-1',
      taskId: overnightTask.id,
      executorKind: 'agent',
      executorRef: { agentId: 'main' },
      trigger: { kind: 'api' },
      correlationId: 'run-overnight-1',
      idempotencyKey: 'run-overnight-1',
      contractVersion: 1,
      now: now - 3_500_000,
    });
    const snap = contextRepo.captureSnapshot({
      ownerKind: 'task_run',
      ownerId: run.id,
      query: overnightTask.contract!.objective,
      selectedItems: [],
      now: now - 3_500_000,
    });
    runs.finalize({
      runId: run.id,
      expectedVersion: run.version,
      receipt: {
        status: 'succeeded',
        completionVerdict: 'achieved',
        summary: '已完成 Q1 渠道调研简报，提炼出 3 条核心结论。',
        changes: [],
        evidence: [],
        remainingWork: [],
        needsUser: false,
        verification: {
          status: 'passed',
          checks: [
            {
              id: 'c1',
              criterion: '包含结论与数据依据',
              kind: 'semantic',
              status: 'passed',
            },
            {
              id: 'c2',
              criterion: '附上来源清单',
              kind: 'semantic',
              status: 'passed',
            },
          ],
        },
        contextTraceId: snap.id,
      },
      now: now - 1_800_000,
    });
    tasks.setLifecycle({
      taskId: overnightTask.id,
      expectedVersion: overnightTask.version,
      phase: 'closed',
      resolution: 'done',
      now: now - 1_800_000,
    });

    outbox.stage({
      taskId: overnightTask.id,
      taskRunId: run.id,
      category: 'email',
      toolName: 'send_email',
      args: { to: 'team@example.com', subject: 'Q1 渠道调研简报' },
      targetSummary: 'team@example.com',
      draftPreview: '发送给 team@example.com：Q1 渠道调研简报',
      rationale: '过夜外发草稿待用户审核后发送',
      now: now - 2_000_000,
    });

    // 2. A newly started overnight task with no receipt and no outbox must NOT appear in overnightDeliveries
    tasks.create({
      title: '今晚刚启动的调研任务',
      objective: '仍在运行中的过夜任务',
      delegationPolicy: {
        executionMode: 'overnight',
        templateId: 'research_brief',
        budget: { maxCostMicrousd: 2_000_000, softWarnRatio: 0.8 },
        scope: { outboxPolicy: 'stage_all_external' },
      },
      now: now - 10_000,
    });

    // 3. An active non-overnight task suitable as an evening delegation candidate
    tasks.create({
      title: '梳理本周竞品发布动态',
      objective: '整理竞品最新 changelog 并做对比分析',
      now: now - 600_000,
    });

    const service = new HomeQueryService({
      currentConfig: {} as never,
      automationServiceInstance: {
        list: async () => [],
        listRuns: async () => [],
      } as never,
      projects: {
        list: async () => ({ items: [] }),
      } as never,
      sessions: {
        listActiveRuns: () => [],
        getSession: async () => null,
      },
    });

    const snapshot = await service.getSnapshot('zh');
    const parsed = HomeResponseSchema.parse(snapshot);

    expect(parsed.overnightDeliveries).toHaveLength(1);
    expect(parsed.overnightDeliveries?.[0]).toMatchObject({
      taskId: overnightTask.id,
      title: 'Q1 渠道调研简报',
      verdict: 'achieved',
      criteriaPassed: 2,
      criteriaTotal: 2,
      pendingOutboxCount: 1,
    });

    expect(parsed.pendingOutbox).toHaveLength(1);
    expect(parsed.pendingOutbox?.[0]).toMatchObject({
      taskId: overnightTask.id,
      toolName: 'send_email',
      status: 'pending',
    });

    expect(parsed.eveningCandidates).toHaveLength(1);
    expect(parsed.eveningCandidates?.[0]).toMatchObject({
      title: '梳理本周竞品发布动态',
      templateId: 'competitor_scan',
    });
  });
});
