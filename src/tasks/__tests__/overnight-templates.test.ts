import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  closeXopcDatabase,
  openXopcDatabase,
} from '../../storage/sqlite/index.js';
import { isLightweightDefaultContract } from '../task-contract-definition.js';
import { DeterministicTaskContractPlanner } from '../task-contract-planner.js';
import { TaskRepository } from '../task-repository.js';
import {
  inferOvernightTemplateId,
  listOvernightTemplates,
  OvernightContractDrafter,
  resolveOvernightDeadlineMs,
} from '../overnight-templates.js';

describe('overnight delegation templates and contract persistence', () => {
  beforeEach(() => {
    openXopcDatabase(':memory:');
  });

  afterEach(() => {
    closeXopcDatabase();
  });

  it('ships 5 built-in templates and infers the matching template from objective text', () => {
    expect(listOvernightTemplates().map((t) => t.id)).toEqual([
      'research_brief',
      'weekly_digest',
      'competitor_scan',
      'data_synthesis',
      'code_audit',
    ]);
    expect(inferOvernightTemplateId('整理一份竞品发布动态对比')).toBe('competitor_scan');
    expect(inferOvernightTemplateId('生成本周项目周报汇总')).toBe('weekly_digest');
    expect(inferOvernightTemplateId('Analyze sales.csv data synthesis')).toBe('data_synthesis');
    expect(inferOvernightTemplateId('只读代码审查并输出迁移评估')).toBe('code_audit');
    expect(inferOvernightTemplateId('把这批访谈资料整理成一份调研简报')).toBe('research_brief');
  });

  it('keeps standard lightweight tasks on the zero-LLM deterministic planner while overnight drafts produce verifiable criteria', async () => {
    const standard = await new DeterministicTaskContractPlanner().plan({
      objective: '帮我查一下今天的日程',
      locale: 'zh',
    });
    expect(standard.delegationPolicy).toBeUndefined();
    expect(isLightweightDefaultContract(standard)).toBe(true);

    const drafter = new OvernightContractDrafter();
    const drafted = await drafter.draft({
      objective: '整理 Q1 渠道投放资料，输出一份调研简报',
      locale: 'zh',
      now: new Date(2026, 11, 15, 18, 0, 0).getTime(),
    });
    expect(drafted.templateId).toBe('research_brief');
    expect(drafted.draftSource).toBe('template');
    expect(drafted.contract.acceptancePolicy).toBe('manual');
    expect(drafted.contract.delegationPolicy).toMatchObject({
      executionMode: 'overnight',
      riskTier: 'medium',
      templateId: 'research_brief',
      scope: { outboxPolicy: 'stage_all_external' },
    });
    expect(drafted.contract.acceptanceCriteria.length).toBeGreaterThanOrEqual(3);
    expect(isLightweightDefaultContract(drafted.contract)).toBe(false);

    const due = new Date(drafted.dueAt);
    expect(due.getDate()).toBe(16);
    expect(due.getHours()).toBe(8);
    expect(due.getMinutes()).toBe(30);
  });

  it('uses LLM-drafted criteria when valid and verifiable, and falls back to template when invalid', async () => {
    const validDrafter = new OvernightContractDrafter(async () => JSON.stringify({
      expectedOutputs: ['Q1 渠道对比简报.md'],
      acceptanceCriteria: [
        '输出 Q1 渠道对比简报.md，包含 3 个主渠道 ROI 数据',
        '每条核心数据标注对应原始文件或来源链接',
        '列出至少 2 个数据缺口和待决策问题',
      ],
      assumptions: ['仅统计 2026 Q1 数据'],
      risks: ['部分渠道归因口径不一致'],
      constraints: ['不自动发送给外部群'],
    }));
    const valid = await validDrafter.draft({ objective: '整理 Q1 渠道简报', locale: 'zh' });
    expect(valid.draftSource).toBe('llm');
    expect(valid.contract.expectedOutputs).toEqual(['Q1 渠道对比简报.md']);
    expect(valid.contract.acceptanceCriteria).toHaveLength(3);

    const invalidDrafter = new OvernightContractDrafter(async () => JSON.stringify({
      acceptanceCriteria: ['做好它'], // too few and unverifiable
    }));
    const fallback = await invalidDrafter.draft({ objective: '整理 Q1 渠道简报', locale: 'zh' });
    expect(fallback.draftSource).toBe('template');
    expect(fallback.contract.acceptanceCriteria.length).toBeGreaterThanOrEqual(3);
  });

  it('persists delegationPolicy and dueAt through TaskRepository create and reviseContract', async () => {
    const drafter = new OvernightContractDrafter();
    const drafted = await drafter.draft({
      objective: '汇总本周团队研发周报',
      locale: 'zh',
      budget: { maxCostMicrousd: 1_800_000 },
    });
    const repo = new TaskRepository();
    const created = repo.create({
      title: '本周研发周报',
      dueAt: drafted.dueAt,
      objective: drafted.contract.objective,
      expectedOutputs: drafted.contract.expectedOutputs,
      acceptanceCriteria: drafted.contract.acceptanceCriteria,
      constraints: drafted.contract.constraints,
      approvalRequired: drafted.contract.approvalRequired,
      assumptions: drafted.contract.assumptions,
      risks: drafted.contract.risks,
      acceptancePolicy: drafted.contract.acceptancePolicy,
      delegationPolicy: drafted.contract.delegationPolicy,
    });

    const loaded = repo.require(created.id);
    expect(loaded.dueAt).toBe(drafted.dueAt);
    expect(loaded.contract?.delegationPolicy).toMatchObject({
      executionMode: 'overnight',
      templateId: 'weekly_digest',
      budget: { maxCostMicrousd: 1_800_000 },
    });

    // Revising contract without specifying delegationPolicy preserves the existing policy.
    const revised = repo.reviseContract({
      taskId: created.id,
      expectedVersion: loaded.version,
      objective: `${drafted.contract.objective}（含移动端进展）`,
      expectedOutputs: drafted.contract.expectedOutputs,
      acceptanceCriteria: drafted.contract.acceptanceCriteria,
      constraints: drafted.contract.constraints,
      approvalRequired: drafted.contract.approvalRequired,
      assumptions: drafted.contract.assumptions,
      risks: drafted.contract.risks,
      acceptancePolicy: 'manual',
      outputDestinations: [],
      createdBy: { kind: 'user' },
    });
    expect(revised?.contract?.version).toBe(2);
    expect(revised?.contract?.delegationPolicy?.templateId).toBe('weekly_digest');
    expect(revised?.contract?.delegationPolicy?.budget?.maxCostMicrousd).toBe(1_800_000);
  });

  it('respects explicit future dueAt timestamps in resolveOvernightDeadlineMs', () => {
    const now = 1_700_000_000_000;
    const explicit = now + 3_600_000;
    expect(resolveOvernightDeadlineMs(now, explicit)).toBe(explicit);
  });
});
