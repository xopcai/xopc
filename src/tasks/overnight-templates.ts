import type { TaskBudgetSpec } from '@xopcai/gateway-contract';

type OvernightBudget = Required<Pick<TaskBudgetSpec,
  'maxDurationMs' | 'maxTotalTokens' | 'maxCostMicrousd' | 'maxToolCalls' | 'handoffRatio'>>;

const HOUR_MS = 60 * 60 * 1000;
const OVERNIGHT_BUDGETS = {
  research_brief: {
    maxDurationMs: 2 * HOUR_MS,
    maxTotalTokens: 500_000,
    maxCostMicrousd: 2_000_000, // $2.00
    maxToolCalls: 120,
    handoffRatio: 0.8,
  },
  weekly_digest: {
    maxDurationMs: 90 * 60 * 1000,
    maxTotalTokens: 400_000,
    maxCostMicrousd: 1_500_000, // $1.50
    maxToolCalls: 100,
    handoffRatio: 0.8,
  },
  competitor_scan: {
    maxDurationMs: 2 * HOUR_MS,
    maxTotalTokens: 600_000,
    maxCostMicrousd: 2_500_000, // $2.50
    maxToolCalls: 140,
    handoffRatio: 0.8,
  },
  data_synthesis: {
    maxDurationMs: 2 * HOUR_MS,
    maxTotalTokens: 500_000,
    maxCostMicrousd: 2_000_000, // $2.00
    maxToolCalls: 140,
    handoffRatio: 0.8,
  },
  code_audit: {
    maxDurationMs: 2 * HOUR_MS,
    maxTotalTokens: 600_000,
    maxCostMicrousd: 2_500_000, // $2.50
    maxToolCalls: 160,
    handoffRatio: 0.8,
  },
} satisfies Record<string, OvernightBudget>;

type OvernightTemplateId = keyof typeof OVERNIGHT_BUDGETS;

export function getOvernightTemplateBudget(id: string | undefined): OvernightBudget | undefined {
  if (!id || !Object.hasOwn(OVERNIGHT_BUDGETS, id)) return undefined;
  return OVERNIGHT_BUDGETS[id as OvernightTemplateId];
}

/** Deterministic template matcher when the caller does not pick a template explicitly. */
export function inferOvernightTemplateId(objective: string): OvernightTemplateId {
  const text = objective.trim();
  if (/(?:周报|每周汇报|weekly\s+(?:digest|report|summary))/i.test(text)) return 'weekly_digest';
  if (/(?:竞品|对手|行业发布|competitor|landscape\s+scan)/i.test(text)) return 'competitor_scan';
  if (/(?:csv|xlsx|tsv|parquet|日志分析|数据汇总|统计口径|data\s+(?:synthesis|analysis))/i.test(text)) return 'data_synthesis';
  if (/(?:代码审查|代码重构|迁移评估|架构审计|code\s+(?:audit|review)|migration\s+plan)/i.test(text)) return 'code_audit';
  return 'research_brief';
}
