import type { HomeAttention, HomeDecision } from '@xopcai/gateway-contract';

export interface AttentionProjection {
  decisions: HomeDecision[];
  attention: HomeAttention[];
  policy: {
    visibleDecisionCount: number;
    suppressedDecisionCount: number;
    visibleAttentionCount: number;
    suppressedAttentionCount: number;
  };
}

export interface ProactiveSignalScoreInput {
  actionability: 0 | 1 | 2 | 3;
  urgency: 0 | 1 | 2 | 3;
  novelty: 0 | 1 | 2;
  preparedness: 0 | 1 | 2;
  disruptionPenalty: number;
  netScore: number;
}

export type GovernedProactiveTier = 'tier_s_chat' | 'tier_a_inbox' | 'tier_b_digest' | 'tier_c_silent';

export type DeterministicSignalPreTriage = 'drop' | 'digest_only' | 'continue';

function decisionScore(item: HomeDecision): number {
  if (item.reason === 'approval_required') return 100;
  if (item.reason === 'needs_input' || item.reason === 'user_input' || item.reason === 'user_approval') return 95;
  if (item.reason === 'blocked' || item.reason === 'dependency' || item.reason === 'external') return 85;
  if (item.reason === 'overdue') return 70;
  return 50;
}

export function compareHomeDecisions(left: HomeDecision, right: HomeDecision, now: number): number {
  const deadline = (item: HomeDecision) => item.dueAt !== undefined && item.dueAt <= now + 24 * 60 * 60_000
    ? item.dueAt : Infinity;
  return (deadline(left) - deadline(right)) || Number(right.urgency === 'now') - Number(left.urgency === 'now')
    || decisionScore(right) - decisionScore(left) || right.updatedAt - left.updatedAt;
}

function decisionKey(item: HomeDecision): string {
  const title = item.title.trim().toLocaleLowerCase();
  return item.response
    ? item.id
    : `${item.projectId ?? 'global'}:${title}:${item.reason === 'approval_required' ? item.id : ''}`;
}

export function computeProactiveDisruptionPenalty(input: {
  quietHours: boolean;
  conversationBusy: boolean;
  followUpOnlyMode: boolean;
  usedDailyMessages: number;
  dailyMessageLimit: number;
}): number {
  let penalty = 0;
  if (input.quietHours) penalty += 5;
  if (input.conversationBusy) penalty += 2;
  if (input.followUpOnlyMode || input.usedDailyMessages >= input.dailyMessageLimit) penalty += 4;
  return penalty;
}

export function routeProactiveSignalTier(
  score: ProactiveSignalScoreInput,
  options: { forceEscalation?: boolean; quietHours: boolean },
): GovernedProactiveTier {
  if (score.actionability === 0 && score.novelty === 0) {
    return 'tier_c_silent';
  }
  if (
    !options.quietHours
    && (options.forceEscalation || (score.actionability === 3 && score.urgency === 3 && score.netScore >= 6))
  ) {
    return 'tier_s_chat';
  }
  if (score.actionability >= 2 && score.preparedness >= 1 && score.netScore >= 3) {
    return 'tier_a_inbox';
  }
  if (score.novelty >= 1 || score.actionability >= 1) {
    return 'tier_b_digest';
  }
  return 'tier_c_silent';
}

export function preTriageSignalDeterministically(input: {
  mode: string;
  hasSubscription: boolean;
  hasEntityAnchor: boolean;
  routeHint?: string;
  source: string;
  allowHeuristicDigestShortcut?: boolean;
}): DeterministicSignalPreTriage {
  if (input.mode === 'off') return 'drop';
  if (input.routeHint === 'digest_only') return 'digest_only';
  if (input.mode === 'follow_up' && !input.hasSubscription && !input.hasEntityAnchor && input.routeHint !== 'force_scout') {
    return 'drop';
  }
  if (
    input.allowHeuristicDigestShortcut
    && !input.hasSubscription
    && !input.hasEntityAnchor
    && input.routeHint !== 'force_scout'
    && input.source === 'local:folder'
  ) {
    return 'digest_only';
  }
  return 'continue';
}

export function canNotifyAmbientOpportunity(input: {
  mode: string;
  quietHours: boolean;
}): boolean {
  return input.mode !== 'off' && input.mode !== 'follow_up' && !input.quietHours;
}

export class AttentionGovernor {
  project(input: {
    decisions: HomeDecision[];
    attention: HomeAttention[];
    includeAll?: boolean;
    maxDecisions?: number;
    maxAttention?: number;
    nowMs?: number;
  }): AttentionProjection {
    const maxDecisions = Math.max(1, Math.min(20, input.maxDecisions ?? 7));
    const maxAttention = Math.max(1, Math.min(10, input.maxAttention ?? 5));
    const seen = new Set<string>();
    const now = input.nowMs ?? Date.now();
    const eligible = [...input.decisions]
      .sort((left, right) => compareHomeDecisions(left, right, now))
      .filter((item) => {
        const key = decisionKey(item);
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
    const attention = [...input.attention]
      .sort((left, right) => right.updatedAt - left.updatedAt)
      .slice(0, input.includeAll ? undefined : maxAttention);
    const decisions = eligible.slice(0, input.includeAll ? undefined : maxDecisions);
    return {
      decisions,
      attention,
      policy: {
        visibleDecisionCount: decisions.length,
        suppressedDecisionCount: input.decisions.length - decisions.length,
        visibleAttentionCount: attention.length,
        suppressedAttentionCount: Math.max(0, input.attention.length - attention.length),
      },
    };
  }
}
