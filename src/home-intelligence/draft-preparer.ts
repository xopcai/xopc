import { z } from 'zod';

import type { HomeOpportunity } from '@xopcai/gateway-contract';

import { DurableState } from '../storage/sqlite/durable-state.js';

export const PREPARED_DRAFTS_NAMESPACE = 'home.prepared-drafts';

export const PreparedHomeDraftSchema = z.object({
  id: z.string().trim().min(1).max(240),
  opportunityId: z.string().trim().min(1).max(200),
  opportunityRevision: z.number().int().positive(),
  ownerId: z.string().trim().min(1).max(120),
  projectId: z.string().trim().min(1).max(200).optional(),
  title: z.string().trim().min(1).max(180),
  kind: z.enum(['project_next_step', 'delivery_risk', 'meeting_prep', 'commitment_follow_up', 'automation_candidate']),
  locale: z.enum(['zh', 'en']),
  safetyNotice: z.string().trim().min(1).max(240),
  draftMarkdown: z.string().trim().min(1).max(16_000),
  evidenceIds: z.array(z.string().trim().min(1).max(300)).min(1).max(8),
  ctaLabel: z.string().trim().min(1).max(60),
  createdAt: z.number().int().nonnegative(),
  expiresAt: z.number().int().nonnegative(),
}).strict();
export type PreparedHomeDraft = z.infer<typeof PreparedHomeDraftSchema>;

function storeFor(ownerId: string): DurableState<PreparedHomeDraft> {
  return new DurableState<PreparedHomeDraft>(PREPARED_DRAFTS_NAMESPACE, ownerId);
}

/**
 * High Initiative, Low Destructive Autonomy guard:
 * Only high-confidence read-only/analysis opportunities are eligible for proactive private draft preparation.
 */
export function isOpportunityEligibleForPrivateDraft(opportunity: HomeOpportunity): boolean {
  return opportunity.confidence === 'high'
    && (opportunity.risk === 'analysis' || opportunity.risk === 'external_read');
}

function buildStructuredPrivateDraftMarkdown(
  opportunity: HomeOpportunity,
  locale: 'zh' | 'en',
): string {
  const zh = locale === 'zh';
  const evidenceLines = (opportunity.evidencePresentation?.groups.length
    ? opportunity.evidencePresentation.groups.map((g) => `- ${g.summary}`)
    : opportunity.evidence.map((ev) => `- [${ev.sourceType}] ${ev.observation}`)
  ).slice(0, 6);

  const stepsLines = opportunity.proposedSteps.map((step, index) => `${index + 1}. ${step}`);
  const verifyLines = opportunity.verification.length > 0
    ? opportunity.verification.map((item) => `- [ ] ${item}`)
    : [zh ? '- [ ] 确认事实依据无误后再决定是否对外执行' : '- [ ] Confirm all facts before taking any external action'];

  if (zh) {
    return [
      `# ${opportunity.title}`,
      '',
      '> 私人预备草稿（仅本地只读整理，尚未发送、修改文件或触发外部操作）',
      '',
      '## 核心目标',
      opportunity.outcome,
      '',
      '## 依据与观察',
      ...evidenceLines,
      '',
      '## 建议推进步骤',
      ...stepsLines,
      '',
      '## 验收与边界检查',
      ...verifyLines,
    ].join('\n');
  }

  return [
    `# ${opportunity.title}`,
    '',
    '> Private prepared draft (read-only local synthesis; nothing has been sent, modified, or applied externally).',
    '',
    '## Objective',
    opportunity.outcome,
    '',
    '## Grounded Observations',
    ...evidenceLines,
    '',
    '## Proposed Steps',
    ...stepsLines,
    '',
    '## Verification & Safety Checks',
    ...verifyLines,
  ].join('\n');
}

export async function preparePrivateDraftForOpportunity(params: {
  ownerId: string;
  opportunity: HomeOpportunity;
  locale: 'zh' | 'en';
  now?: number;
  force?: boolean;
  synthesizeDraft?: (opportunity: HomeOpportunity, locale: 'zh' | 'en') => Promise<string | undefined>;
}): Promise<PreparedHomeDraft> {
  const now = params.now ?? Date.now();
  const { ownerId, opportunity, locale } = params;

  if (!params.force && !isOpportunityEligibleForPrivateDraft(opportunity)) {
    throw new Error('Only high-confidence read-only or analysis opportunities support automatic private drafts');
  }

  const existing = getPreparedDraftForOpportunity(ownerId, opportunity.id, now);
  if (existing && existing.opportunityRevision === opportunity.revision && !params.force) {
    return existing;
  }

  let draftMarkdown: string | undefined;
  if (params.synthesizeDraft) {
    try {
      const generated = await params.synthesizeDraft(opportunity, locale);
      if (generated?.trim()) draftMarkdown = generated.trim().slice(0, 16_000);
    } catch {
      // Fall back to deterministic grounded synthesis when optional LLM call fails.
    }
  }
  draftMarkdown ??= buildStructuredPrivateDraftMarkdown(opportunity, locale);

  const record = PreparedHomeDraftSchema.parse({
    id: `draft:${opportunity.id}`,
    opportunityId: opportunity.id,
    opportunityRevision: opportunity.revision,
    ownerId,
    ...(opportunity.projectId ? { projectId: opportunity.projectId } : {}),
    title: opportunity.title.slice(0, 180),
    kind: opportunity.kind,
    locale,
    safetyNotice: locale === 'zh'
      ? '私人预备草稿 · 尚未发送或修改外部状态'
      : 'Private draft · not sent or applied externally',
    draftMarkdown,
    evidenceIds: opportunity.evidence.map((ev) => ev.id).slice(0, 8),
    ctaLabel: locale === 'zh' ? '审阅预备草稿' : 'Review prepared draft',
    createdAt: now,
    expiresAt: Math.max(now + 6 * 3_600_000, opportunity.expiresAt),
  });

  const store = storeFor(ownerId);
  store.set(opportunity.id, record);
  for (const [key, item] of store.entries()) {
    if (item && typeof item.expiresAt === 'number' && item.expiresAt <= now) {
      store.delete(key);
    }
  }

  return record;
}

export function getPreparedDraftForOpportunity(
  ownerId: string,
  opportunityId: string,
  now = Date.now(),
): PreparedHomeDraft | undefined {
  try {
    const raw = storeFor(ownerId).get(opportunityId);
    if (!raw) return undefined;
    const parsed = PreparedHomeDraftSchema.safeParse(raw);
    if (!parsed.success || parsed.data.expiresAt <= now) return undefined;
    return parsed.data;
  } catch {
    return undefined;
  }
}

export function listPreparedHomeDrafts(ownerId: string, now = Date.now()): PreparedHomeDraft[] {
  try {
    return [...storeFor(ownerId).entries()]
      .map(([, value]) => PreparedHomeDraftSchema.safeParse(value))
      .filter((parsed): parsed is { success: true; data: PreparedHomeDraft } => parsed.success && parsed.data.expiresAt > now)
      .map((parsed) => parsed.data)
      .sort((a, b) => b.createdAt - a.createdAt);
  } catch {
    return [];
  }
}

export function dismissPreparedHomeDraft(ownerId: string, opportunityId: string): boolean {
  const store = storeFor(ownerId);
  if (!store.get(opportunityId)) return false;
  store.delete(opportunityId);
  return true;
}
