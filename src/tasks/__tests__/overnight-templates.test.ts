import { expect, it } from 'vitest';

import { closeXopcDatabase, openXopcDatabase } from '../../storage/sqlite/index.js';
import { getOvernightTemplateBudget, inferOvernightTemplateId } from '../overnight-templates.js';
import { TaskRepository } from '../task-repository.js';

it('selects the matching briefing template and keeps its execution budget', () => {
  expect(inferOvernightTemplateId('整理一份竞品发布动态对比')).toBe('competitor_scan');
  expect(inferOvernightTemplateId('生成本周项目周报汇总')).toBe('weekly_digest');
  expect(inferOvernightTemplateId('Analyze sales.csv data synthesis')).toBe('data_synthesis');
  expect(inferOvernightTemplateId('只读代码审查并输出迁移评估')).toBe('code_audit');
  expect(inferOvernightTemplateId('把这批访谈资料整理成一份调研简报')).toBe('research_brief');
  expect(getOvernightTemplateBudget('weekly_digest')?.maxCostMicrousd).toBe(1_500_000);
  expect(getOvernightTemplateBudget('toString')).toBeUndefined();
});

it('keeps an overnight delegation policy when the task contract is revised', () => {
  openXopcDatabase(':memory:');
  try {
    const tasks = new TaskRepository();
    const policy = { executionMode: 'overnight' as const, templateId: 'weekly_digest', budget: { maxCostMicrousd: 1_800_000 } };
    const dueAt = Date.UTC(2026, 11, 19, 0, 30);
    const created = tasks.create({ title: 'Weekly digest', objective: 'Summarize this week', dueAt, delegationPolicy: policy });
    const loaded = tasks.require(created.id);
    expect(loaded.dueAt).toBe(dueAt);
    expect(loaded.contract?.delegationPolicy).toMatchObject(policy);
    const revised = tasks.reviseContract({
      taskId: loaded.id, expectedVersion: loaded.version, objective: 'Summarize this week with citations',
      expectedOutputs: [], acceptanceCriteria: [], constraints: [], approvalRequired: [], assumptions: [], risks: [],
      acceptancePolicy: 'manual', outputDestinations: [], createdBy: { kind: 'user' },
    });
    expect(revised?.contract?.delegationPolicy).toMatchObject(policy);
  } finally {
    closeXopcDatabase();
  }
});
