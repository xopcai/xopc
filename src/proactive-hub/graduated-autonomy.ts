import { randomUUID } from 'node:crypto';
import { z } from 'zod';

import { DurableState } from '../storage/sqlite/durable-state.js';
import { createFocusRule, deleteFocusRule } from './focus-rules.js';

export const AUTONOMY_STREAKS_NAMESPACE = 'proactive.autonomy-streaks';
export const AUTONOMY_PROMOTIONS_NAMESPACE = 'proactive.autonomy-promotions';

export const PROMOTION_STREAK_THRESHOLD = 3;
const DISMISS_COOLDOWN_MS = 30 * 86_400_000;

export interface AutonomyStreakRecord {
  patternKey: string;
  kind: string;
  projectId?: string;
  sampleTitle: string;
  consecutiveApprovals: number;
  lastApprovedAt: number;
  suppressedUntil?: number;
}

export const AutonomyPromotionProposalSchema = z.object({
  id: z.string().trim().min(1).max(120),
  ownerId: z.string().trim().min(1).max(120),
  patternKey: z.string().trim().min(1).max(200),
  kind: z.string().trim().min(1).max(80),
  projectId: z.string().trim().min(1).max(200).optional(),
  title: z.string().trim().min(1).max(180),
  summary: z.string().trim().min(1).max(600),
  consecutiveApprovals: z.number().int().min(1),
  safetyBoundary: z.string().trim().min(1).max(240),
  status: z.enum(['pending', 'accepted', 'dismissed', 'rolled_back']),
  createdFocusRuleId: z.string().trim().min(1).max(120).optional(),
  createdAt: z.number().int().nonnegative(),
  updatedAt: z.number().int().nonnegative(),
}).strict();
export type AutonomyPromotionProposal = z.infer<typeof AutonomyPromotionProposalSchema>;

function streakStore(ownerId: string): DurableState<AutonomyStreakRecord> {
  return new DurableState<AutonomyStreakRecord>(AUTONOMY_STREAKS_NAMESPACE, ownerId);
}

function promotionStore(ownerId: string): DurableState<AutonomyPromotionProposal> {
  return new DurableState<AutonomyPromotionProposal>(AUTONOMY_PROMOTIONS_NAMESPACE, ownerId);
}

export function normalizeAutonomyPatternKey(kind: string, projectId?: string, title?: string): string {
  const cleanTitle = (title ?? '')
    .toLocaleLowerCase()
    .replace(/[\p{P}\p{S}\d\s]+/gu, '')
    .slice(0, 32);
  return `${kind}:${projectId ?? 'global'}:${cleanTitle || 'default'}`;
}

/**
 * Records a positive user acceptance of a proactive suggestion or draft.
 * Once a safe pattern reaches `PROMOTION_STREAK_THRESHOLD` consecutive approvals,
 * creates a reversible Graduated Autonomy promotion proposal.
 */
export function recordProactiveApprovalForAutonomy(params: {
  ownerId: string;
  kind: string;
  projectId?: string;
  title: string;
  risk?: 'analysis' | 'external_read' | 'file_write' | 'external_write';
  locale?: 'zh' | 'en';
  now?: number;
}): { streak: AutonomyStreakRecord; proposal?: AutonomyPromotionProposal } {
  const now = params.now ?? Date.now();
  const patternKey = normalizeAutonomyPatternKey(params.kind, params.projectId, params.title);
  const streaks = streakStore(params.ownerId);
  const existing = streaks.get(patternKey);

  const nextStreak: AutonomyStreakRecord = {
    patternKey,
    kind: params.kind,
    ...(params.projectId ? { projectId: params.projectId } : {}),
    sampleTitle: params.title.slice(0, 140),
    consecutiveApprovals: (existing?.consecutiveApprovals ?? 0) + 1,
    lastApprovedAt: now,
    ...(existing?.suppressedUntil ? { suppressedUntil: existing.suppressedUntil } : {}),
  };
  streaks.set(patternKey, nextStreak);

  // Never auto-promote external_write or file_write patterns, or patterns inside dismiss cooldown.
  if (params.risk === 'external_write' || params.risk === 'file_write') {
    return { streak: nextStreak };
  }
  if (nextStreak.suppressedUntil && nextStreak.suppressedUntil > now) {
    return { streak: nextStreak };
  }
  if (nextStreak.consecutiveApprovals < PROMOTION_STREAK_THRESHOLD) {
    return { streak: nextStreak };
  }

  const existingProposal = listAutonomyPromotions(params.ownerId)
    .find((item) => item.patternKey === patternKey && (item.status === 'pending' || item.status === 'accepted'));
  if (existingProposal) {
    return { streak: nextStreak, proposal: existingProposal };
  }

  const zh = (params.locale ?? (/[\u4e00-\u9fff]/u.test(params.title) ? 'zh' : 'en')) === 'zh';
  const proposal = AutonomyPromotionProposalSchema.parse({
    id: `promo-${randomUUID().slice(0, 12)}`,
    ownerId: params.ownerId,
    patternKey,
    kind: params.kind,
    ...(params.projectId ? { projectId: params.projectId } : {}),
    title: zh
      ? `将「${params.title.slice(0, 36)}」升级为自动预备`
      : `Auto-prepare "${params.title.slice(0, 48)}"`,
    summary: zh
      ? `你已连续 ${nextStreak.consecutiveApprovals} 次采纳此类建议。开启后，助手将在后台提前备好私人草稿并在完成时轻提醒，随时可一键撤销。`
      : `You approved this pattern ${nextStreak.consecutiveApprovals} times in a row. Enable automatic private draft preparation with instant one-tap rollback.`,
    consecutiveApprovals: nextStreak.consecutiveApprovals,
    safetyBoundary: zh
      ? '仅自动生成本地私人草稿并轻提醒，绝不自动对外发送或修改仓库。'
      : 'Prepares private local drafts only; never sends external messages or modifies repositories automatically.',
    status: 'pending',
    createdAt: now,
    updatedAt: now,
  });

  promotionStore(params.ownerId).set(proposal.id, proposal);
  return { streak: nextStreak, proposal };
}

/**
 * Resets streak and applies cooldown whenever the user marks a pattern irrelevant or muted.
 */
export function recordProactiveRejectionForAutonomy(params: {
  ownerId: string;
  kind: string;
  projectId?: string;
  title?: string;
  now?: number;
}): void {
  const now = params.now ?? Date.now();
  const patternKey = normalizeAutonomyPatternKey(params.kind, params.projectId, params.title);
  const streaks = streakStore(params.ownerId);
  streaks.set(patternKey, {
    patternKey,
    kind: params.kind,
    ...(params.projectId ? { projectId: params.projectId } : {}),
    sampleTitle: (params.title ?? params.kind).slice(0, 140),
    consecutiveApprovals: 0,
    lastApprovedAt: 0,
    suppressedUntil: now + DISMISS_COOLDOWN_MS,
  });
}

export function listAutonomyPromotions(
  ownerId: string,
  options: { status?: AutonomyPromotionProposal['status']; projectId?: string } = {},
): AutonomyPromotionProposal[] {
  try {
    return [...promotionStore(ownerId).entries()]
      .map(([, value]) => AutonomyPromotionProposalSchema.safeParse(value))
      .filter((parsed): parsed is { success: true; data: AutonomyPromotionProposal } => parsed.success)
      .map((parsed) => parsed.data)
      .filter((item) => (!options.status || item.status === options.status)
        && (!options.projectId || item.projectId === options.projectId))
      .sort((a, b) => b.updatedAt - a.updatedAt);
  } catch {
    return [];
  }
}

function applyAutonomyPatternCooldown(
  ownerId: string,
  proposal: AutonomyPromotionProposal,
  now: number,
): void {
  const streaks = streakStore(ownerId);
  const existing = streaks.get(proposal.patternKey);
  streaks.set(proposal.patternKey, {
    patternKey: proposal.patternKey,
    kind: proposal.kind,
    ...(proposal.projectId ? { projectId: proposal.projectId } : {}),
    sampleTitle: existing?.sampleTitle ?? proposal.title.slice(0, 140),
    consecutiveApprovals: 0,
    lastApprovedAt: 0,
    suppressedUntil: now + DISMISS_COOLDOWN_MS,
  });
}

function extractSampleKeywords(sampleTitle: string, kind: string): string[] {
  const tokens = sampleTitle
    .toLocaleLowerCase()
    .replace(/[^\p{L}\p{N}\s_-]+/gu, ' ')
    .split(/\s+/u)
    .map((token) => token.trim())
    .filter((token) => token.length >= 2);
  const unique = [...new Set(tokens)].slice(0, 8);
  return unique.length > 0 ? unique : [kind.toLocaleLowerCase()];
}

export function acceptAutonomyPromotion(
  ownerId: string,
  promotionId: string,
  now = Date.now(),
): AutonomyPromotionProposal {
  const store = promotionStore(ownerId);
  const raw = store.get(promotionId);
  const parsed = raw ? AutonomyPromotionProposalSchema.safeParse(raw) : null;
  if (!parsed?.success) throw new Error('Autonomy promotion not found');
  const current = parsed.data;
  if (current.status === 'accepted') return current;
  if (current.status !== 'pending') {
    throw new Error(`Cannot accept autonomy promotion in status ${current.status}`);
  }

  const streak = streakStore(ownerId).get(current.patternKey);
  const keywords = extractSampleKeywords(streak?.sampleTitle ?? '', current.kind);

  const focusRule = createFocusRule(ownerId, {
    title: current.title.slice(0, 120),
    instruction: `${current.summary} (${current.safetyBoundary})`.slice(0, 600),
    mode: 'watch',
    scope: current.projectId ? 'project' : 'global',
    ...(current.projectId ? { projectId: current.projectId } : {}),
    keywords,
    enabled: true,
  }, now);

  const updated: AutonomyPromotionProposal = {
    ...current,
    status: 'accepted',
    createdFocusRuleId: focusRule.id,
    updatedAt: now,
  };
  store.set(updated.id, updated);
  return updated;
}

export function dismissAutonomyPromotion(
  ownerId: string,
  promotionId: string,
  now = Date.now(),
): AutonomyPromotionProposal {
  const store = promotionStore(ownerId);
  const raw = store.get(promotionId);
  const parsed = raw ? AutonomyPromotionProposalSchema.safeParse(raw) : null;
  if (!parsed?.success) throw new Error('Autonomy promotion not found');
  const current = parsed.data;
  const updated: AutonomyPromotionProposal = {
    ...current,
    status: 'dismissed',
    updatedAt: now,
  };
  store.set(updated.id, updated);
  applyAutonomyPatternCooldown(ownerId, current, now);
  return updated;
}

/**
 * Frictionless reversibility: rolls back an accepted promotion and removes its created Focus Rule.
 */
export function rollbackAutonomyPromotion(
  ownerId: string,
  promotionId: string,
  now = Date.now(),
): AutonomyPromotionProposal {
  const store = promotionStore(ownerId);
  const raw = store.get(promotionId);
  const parsed = raw ? AutonomyPromotionProposalSchema.safeParse(raw) : null;
  if (!parsed?.success) throw new Error('Autonomy promotion not found');
  const current = parsed.data;
  if (current.createdFocusRuleId) {
    deleteFocusRule(ownerId, current.createdFocusRuleId);
  }
  const updated: AutonomyPromotionProposal = {
    ...current,
    status: 'rolled_back',
    updatedAt: now,
  };
  store.set(updated.id, updated);
  applyAutonomyPatternCooldown(ownerId, current, now);
  return updated;
}
