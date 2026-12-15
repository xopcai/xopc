import type {
  TaskBudgetSpec,
  TaskDelegationPolicy,
  TaskForbiddenAction,
  TaskPermissionScope,
  TaskRiskTier,
} from '@xopcai/gateway-contract';

import {
  inferFastTaskCapabilities,
  type TaskContractDefinition,
} from './task-contract-definition.js';
import type { ExecutionCapability } from './task-execution-capabilities.js';
import { resolveTaskLocale } from './task-language.js';

export type OvernightTemplateId =
  | 'research_brief'
  | 'weekly_digest'
  | 'competitor_scan'
  | 'data_synthesis'
  | 'code_audit';

export interface OvernightDelegationTemplate {
  id: OvernightTemplateId;
  title: { zh: string; en: string };
  description: { zh: string; en: string };
  defaultRiskTier: TaskRiskTier;
  defaultBudget: Required<Pick<TaskBudgetSpec, 'maxDurationMs' | 'maxTotalTokens' | 'maxCostMicrousd' | 'maxToolCalls' | 'handoffRatio'>>;
  defaultForbidden: readonly TaskForbiddenAction[];
  defaultOutboxPolicy: NonNullable<TaskPermissionScope['outboxPolicy']>;
  defaultExpectedOutputs: { zh: readonly string[]; en: readonly string[] };
  acceptanceCriteriaSkeleton: { zh: readonly string[]; en: readonly string[] };
  defaultCapabilities: readonly ExecutionCapability[];
}

const HOUR_MS = 60 * 60 * 1000;

export const OVERNIGHT_DELEGATION_TEMPLATES: Readonly<Record<OvernightTemplateId, OvernightDelegationTemplate>> = {
  research_brief: {
    id: 'research_brief',
    title: { zh: '调研简报 / 资料整理', en: 'Research brief / synthesis report' },
    description: {
      zh: '只读整理本地资料或公开来源，输出带引用与缺口说明的结构化报告。',
      en: 'Read-only synthesis of local or public sources into a cited structured report.',
    },
    defaultRiskTier: 'medium',
    defaultBudget: {
      maxDurationMs: 2 * HOUR_MS,
      maxTotalTokens: 500_000,
      maxCostMicrousd: 2_000_000, // $2.00
      maxToolCalls: 120,
      handoffRatio: 0.8,
    },
    defaultForbidden: ['git_push', 'delete_files', 'payment'],
    defaultOutboxPolicy: 'stage_all_external',
    defaultExpectedOutputs: {
      zh: ['一份结构化 Markdown 调研简报文件（含结论摘要、对比表与来源清单）'],
      en: ['A structured Markdown research brief (executive summary, comparison table, and source list)'],
    },
    acceptanceCriteriaSkeleton: {
      zh: [
        '输出可独立阅读的报告产物，首段给出 3–5 条可执行结论摘要。',
        '每个关键数据或事实至少附 1 条可核验来源（文件路径或 URL）。',
        '包含结构化对比表，明确列出信息缺口、待确认假设与下一步建议。',
      ],
      en: [
        'Produces a standalone report artifact opening with 3–5 actionable executive takeaways.',
        'Every key number or factual claim cites at least one verifiable source (file path or URL).',
        'Includes a structured comparison table and explicitly lists evidence gaps, assumptions, and next decisions.',
      ],
    },
    defaultCapabilities: ['read_input', 'publish_files'],
  },

  weekly_digest: {
    id: 'weekly_digest',
    title: { zh: '项目 / 团队周报汇总', en: 'Weekly progress digest' },
    description: {
      zh: '聚合本周进展、风险、阻塞与下周计划，生成可直接分发的周报草稿。',
      en: 'Aggregates completed work, blockers, risks, and next-week priorities into a shareable draft.',
    },
    defaultRiskTier: 'medium',
    defaultBudget: {
      maxDurationMs: 90 * 60 * 1000,
      maxTotalTokens: 400_000,
      maxCostMicrousd: 1_500_000, // $1.50
      maxToolCalls: 100,
      handoffRatio: 0.8,
    },
    defaultForbidden: ['git_push', 'delete_files', 'payment'],
    defaultOutboxPolicy: 'stage_all_external',
    defaultExpectedOutputs: {
      zh: ['一份本周进度周报 Markdown 草稿（含已完成、风险阻塞、下周计划）'],
      en: ['A Markdown weekly digest draft (completed items, blockers/risks, next-week priorities)'],
    },
    acceptanceCriteriaSkeleton: {
      zh: [
        '按“已完成 / 阻塞与风险 / 下周重点”三段结构化整理，每项附具体事项或提交来源。',
        '标注需要人工拍板或外部确认的阻塞项数量与截止时间。',
        '外部发送仅保留草稿进入 Outbox，不自动外发。',
      ],
      en: [
        'Organized into Completed, Blockers/Risks, and Next-Week Priorities with concrete references for each item.',
        'Lists the exact count and deadlines of decisions or blockers requiring human input.',
        'Any outbound sharing is staged in the Outbox draft rather than sent automatically.',
      ],
    },
    defaultCapabilities: ['read_input', 'publish_files'],
  },

  competitor_scan: {
    id: 'competitor_scan',
    title: { zh: '竞品动态与发布追踪', en: 'Competitor release & signal scan' },
    description: {
      zh: '检索指定竞品近期更新、定价与能力变化，输出对照表与影响评估。',
      en: 'Tracks recent competitor releases, pricing, and capability shifts into a comparison matrix.',
    },
    defaultRiskTier: 'medium',
    defaultBudget: {
      maxDurationMs: 2 * HOUR_MS,
      maxTotalTokens: 600_000,
      maxCostMicrousd: 2_500_000, // $2.50
      maxToolCalls: 140,
      handoffRatio: 0.8,
    },
    defaultForbidden: ['git_push', 'delete_files', 'payment'],
    defaultOutboxPolicy: 'stage_all_external',
    defaultExpectedOutputs: {
      zh: ['一份竞品动态对照简报（含时间线、能力矩阵与对我方影响）'],
      en: ['A competitor scan brief (release timeline, capability matrix, and product impact assessment)'],
    },
    acceptanceCriteriaSkeleton: {
      zh: [
        '每条竞品动态均标注发布日期与原始官方来源 URL，区分事实与推断。',
        '提供至少 3 个维度的横向能力对照表，并指出对我方路线的具体影响。',
        '列出未能核实或受限于访问权限的缺口清单。',
      ],
      en: [
        'Every competitor update includes a publication date and primary source URL, separating facts from inference.',
        'Provides a side-by-side matrix across at least 3 dimensions with concrete impact notes.',
        'Lists unverified items or access-limited gaps explicitly.',
      ],
    },
    defaultCapabilities: ['web_research', 'publish_files'],
  },

  data_synthesis: {
    id: 'data_synthesis',
    title: { zh: '多源数据汇总与分析', en: 'Multi-source data synthesis' },
    description: {
      zh: '分析本地 CSV / JSON / 日志数据，输出可复现统计口径、异常项与结论报告。',
      en: 'Analyzes local CSV/JSON/log files into reproducible summary metrics, anomalies, and findings.',
    },
    defaultRiskTier: 'medium',
    defaultBudget: {
      maxDurationMs: 2 * HOUR_MS,
      maxTotalTokens: 500_000,
      maxCostMicrousd: 2_000_000, // $2.00
      maxToolCalls: 140,
      handoffRatio: 0.8,
    },
    defaultForbidden: ['git_push', 'delete_files', 'payment'],
    defaultOutboxPolicy: 'stage_all_external',
    defaultExpectedOutputs: {
      zh: ['一份数据分析简报与可复现汇总结果文件（含统计口径与样本量）'],
      en: ['A data synthesis report and reproducible summary file (including metric definitions and sample sizes)'],
    },
    acceptanceCriteriaSkeleton: {
      zh: [
        '明确给出总样本量、时间范围、统计口径及缺失值处理方式。',
        '所有关键数字均由脚本或文件核验产出，并附对应源文件或计算依据。',
        '列出 Top 异常项或显著变化，并说明可能原因与需人工核查项。',
      ],
      en: [
        'States total sample size, time window, metric definitions, and missing-data handling.',
        'All key figures are derived via verifiable scripts/files with source provenance attached.',
        'Highlights top anomalies or significant shifts with candidate explanations and review items.',
      ],
    },
    defaultCapabilities: ['read_input', 'execute_code', 'publish_files'],
  },

  code_audit: {
    id: 'code_audit',
    title: { zh: '只读代码审查与迁移评估', en: 'Read-only code audit & migration plan' },
    description: {
      zh: '只读扫描仓库模块、依赖与风险点，输出分阶段修改方案，不改动分支或推送代码。',
      en: 'Read-only codebase audit producing a phased plan with file/line citations without modifying branches.',
    },
    defaultRiskTier: 'medium',
    defaultBudget: {
      maxDurationMs: 2 * HOUR_MS,
      maxTotalTokens: 600_000,
      maxCostMicrousd: 2_500_000, // $2.50
      maxToolCalls: 160,
      handoffRatio: 0.8,
    },
    defaultForbidden: ['git_push', 'delete_files', 'payment'],
    defaultOutboxPolicy: 'stage_all_external',
    defaultExpectedOutputs: {
      zh: ['一份带文件路径与行号引用的代码审查/迁移评估报告'],
      en: ['A code audit / migration plan citing exact file paths and line numbers'],
    },
    acceptanceCriteriaSkeleton: {
      zh: [
        '每条发现或改造点均引用具体文件路径与符号/行号，不臆测未读取的代码。',
        '按风险等级（高/中/低）排序，并给出分阶段改造顺序与验证命令。',
        '全程只读审查，不修改源码分支、不执行 git push 或删除文件。',
      ],
      en: [
        'Every finding or proposed change cites concrete file paths and symbols/line numbers verified in source.',
        'Prioritizes findings by risk (high/medium/low) with phased rollout steps and verification commands.',
        'Remains strictly read-only with no source mutations, git push, or file deletions.',
      ],
    },
    defaultCapabilities: ['read_input', 'publish_files'],
  },
};

export function listOvernightTemplates(): OvernightDelegationTemplate[] {
  return Object.values(OVERNIGHT_DELEGATION_TEMPLATES);
}

export function getOvernightTemplate(id: string | undefined): OvernightDelegationTemplate | undefined {
  if (!id) return undefined;
  return OVERNIGHT_DELEGATION_TEMPLATES[id as OvernightTemplateId];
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

/** Computes a default next-morning 08:30 local deadline if caller did not specify `dueAt`. */
export function resolveOvernightDeadlineMs(now = Date.now(), dueAt?: number): number {
  if (typeof dueAt === 'number' && Number.isFinite(dueAt) && dueAt > now) {
    return Math.floor(dueAt);
  }
  const target = new Date(now);
  target.setHours(8, 30, 0, 0);
  if (target.getTime() <= now + 30 * 60 * 1000) {
    target.setDate(target.getDate() + 1);
  }
  return target.getTime();
}

export interface OvernightContractDraftInput {
  objective: string;
  locale?: 'en' | 'zh';
  templateId?: OvernightTemplateId;
  dueAt?: number;
  now?: number;
  riskTier?: TaskRiskTier;
  budget?: Partial<TaskBudgetSpec>;
  scope?: Partial<TaskPermissionScope>;
  forbidden?: readonly TaskForbiddenAction[];
  constraints?: readonly string[];
  expectedOutputs?: readonly string[];
  sourceContext?: string;
  signal?: AbortSignal;
}

export interface OvernightContractDraftResult {
  templateId: OvernightTemplateId;
  dueAt: number;
  contract: TaskContractDefinition;
  draftSource: 'llm' | 'template';
}

interface ParsedOvernightLlmDraft {
  expectedOutputs?: string[];
  acceptanceCriteria?: string[];
  assumptions?: string[];
  risks?: string[];
  constraints?: string[];
}

function cleanList(value: unknown, max: number, maxChars = 300): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of value) {
    if (typeof item !== 'string') continue;
    const trimmed = item.trim().slice(0, maxChars);
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
    if (out.length >= max) break;
  }
  return out;
}

function hasVerifiableCriterion(criteria: readonly string[]): boolean {
  return criteria.some((item) =>
    /(?:来源|链接|路径|文件|行号|数字|样本|数量|对比表|日期|URL|\d+|source|cite|citation|file|path|line|number|count|table|date|verif|artifact)/i.test(item));
}

function parseLlmDraftJson(raw: string): ParsedOvernightLlmDraft | undefined {
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start < 0 || end <= start) return undefined;
  try {
    const parsed = JSON.parse(raw.slice(start, end + 1)) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return undefined;
    return {
      expectedOutputs: cleanList(parsed.expectedOutputs, 4),
      acceptanceCriteria: cleanList(parsed.acceptanceCriteria, 5),
      assumptions: cleanList(parsed.assumptions, 5),
      risks: cleanList(parsed.risks, 5),
      constraints: cleanList(parsed.constraints, 6),
    };
  } catch {
    return undefined;
  }
}

export function buildOvernightDraftPrompt(input: {
  objective: string;
  locale: 'en' | 'zh';
  template: OvernightDelegationTemplate;
  sourceContext?: string;
}): string {
  const zh = input.locale === 'zh';
  const skeleton = input.template.acceptanceCriteriaSkeleton[input.locale].map((c, idx) => `${idx + 1}. ${c}`).join('\n');
  if (zh) {
    return [
      '你是 Ada，正在为用户起草一份“过夜委托单”。请仅输出合法 JSON，不要额外解释。',
      `用户目标：${input.objective}`,
      `匹配模板：${input.template.title.zh}（${input.template.description.zh}）`,
      input.sourceContext ? `背景信息：${input.sourceContext.slice(0, 1500)}` : '',
      `参考验收骨架：\n${skeleton}`,
      '要求：',
      '- acceptanceCriteria 必须为 3–5 条具体可核验标准，至少 1 条明确要求数字、文件产物或来源链接/路径。',
      '- expectedOutputs 为 1–3 条具体交付物。',
      '- 返回 JSON 结构：{"expectedOutputs":[],"acceptanceCriteria":[],"assumptions":[],"risks":[],"constraints":[]}',
    ].filter(Boolean).join('\n');
  }
  return [
    'You are Ada drafting an overnight delegation contract for the user. Return valid JSON only.',
    `Objective: ${input.objective}`,
    `Template: ${input.template.title.en} (${input.template.description.en})`,
    input.sourceContext ? `Context: ${input.sourceContext.slice(0, 1500)}` : '',
    `Reference acceptance skeleton:\n${skeleton}`,
    'Requirements:',
    '- Provide 3-5 concrete, verifiable acceptanceCriteria; at least one must cite numbers, output files, or source links/paths.',
    '- Provide 1-3 concrete expectedOutputs.',
    '- Return JSON: {"expectedOutputs":[],"acceptanceCriteria":[],"assumptions":[],"risks":[],"constraints":[]}',
  ].filter(Boolean).join('\n');
}

export class OvernightContractDrafter {
  constructor(
    private readonly completeJson?: (prompt: string, signal?: AbortSignal) => Promise<string | undefined>,
  ) {}

  async draft(input: OvernightContractDraftInput): Promise<OvernightContractDraftResult> {
    input.signal?.throwIfAborted();
    const objective = input.objective.trim();
    if (!objective) throw new Error('Objective is required');

    const locale = resolveTaskLocale({ locale: input.locale, title: objective });
    const templateId = input.templateId ?? inferOvernightTemplateId(objective);
    const template = OVERNIGHT_DELEGATION_TEMPLATES[templateId];
    const now = input.now ?? Date.now();
    const dueAt = resolveOvernightDeadlineMs(now, input.dueAt);
    const riskTier: TaskRiskTier = input.riskTier ?? template.defaultRiskTier;

    const budget: TaskBudgetSpec = {
      ...template.defaultBudget,
      ...(input.budget ?? {}),
    };
    const scope: TaskPermissionScope = {
      outboxPolicy: input.scope?.outboxPolicy ?? template.defaultOutboxPolicy,
      ...(input.scope?.readablePaths ? { readablePaths: [...input.scope.readablePaths] } : {}),
      ...(input.scope?.writablePaths ? { writablePaths: [...input.scope.writablePaths] } : {}),
      ...(input.scope?.allowedDomains ? { allowedDomains: [...input.scope.allowedDomains] } : {}),
    };
    const forbidden: TaskForbiddenAction[] = [...new Set(input.forbidden ?? template.defaultForbidden)];

    let llmDraft: ParsedOvernightLlmDraft | undefined;
    if (this.completeJson) {
      try {
        const prompt = buildOvernightDraftPrompt({
          objective,
          locale,
          template,
          sourceContext: input.sourceContext,
        });
        const raw = await this.completeJson(prompt, input.signal);
        if (raw) {
          const parsed = parseLlmDraftJson(raw);
          if (parsed && (parsed.acceptanceCriteria?.length ?? 0) >= 3 && hasVerifiableCriterion(parsed.acceptanceCriteria!)) {
            llmDraft = parsed;
          }
        }
      } catch {
        // Fall back to deterministic template criteria on transient drafting errors.
      }
    }

    const expectedOutputs = input.expectedOutputs?.length
      ? [...input.expectedOutputs]
      : llmDraft?.expectedOutputs?.length
        ? llmDraft.expectedOutputs
        : [...template.defaultExpectedOutputs[locale]];

    const acceptanceCriteria = llmDraft?.acceptanceCriteria?.length
      ? llmDraft.acceptanceCriteria
      : [
        locale === 'zh' ? `完整回应委托目标：${objective}` : `Directly fulfills objective: ${objective}`,
        ...template.acceptanceCriteriaSkeleton[locale],
      ].slice(0, 5);

    const constraints = [
      ...(input.constraints ?? []),
      ...(llmDraft?.constraints ?? []),
    ];

    const delegationPolicy: TaskDelegationPolicy = {
      executionMode: 'overnight',
      riskTier,
      templateId,
      budget,
      scope,
      forbidden,
    };

    const inferred = inferFastTaskCapabilities({
      objective,
      body: input.sourceContext,
      expectedOutputs,
    });
    const requiredCapabilities = [...new Set([...template.defaultCapabilities, ...inferred])];

    return {
      templateId,
      dueAt,
      draftSource: llmDraft ? 'llm' : 'template',
      contract: {
        acceptancePolicy: riskTier === 'low' ? 'verified_auto' : 'manual',
        objective,
        expectedOutputs,
        acceptanceCriteria,
        constraints,
        approvalRequired: [],
        assumptions: llmDraft?.assumptions ?? [],
        risks: llmDraft?.risks ?? [],
        delegationPolicy,
        requiredCapabilities,
        capabilityPlanning: 'complete',
      },
    };
  }
}
