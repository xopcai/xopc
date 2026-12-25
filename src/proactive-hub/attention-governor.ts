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

export function computeProactiveDisruptionPenalty(input: {
  quietHours: boolean;
  conversationBusy: boolean;
  followUpOnlyMode: boolean;
  usedDailyMessages: number;
  dailyMessageLimit: number;
  sourceNegativeRate?: number;
  sourceSampleCount?: number;
  autoTightenActive?: boolean;
}): number {
  let penalty = 0;
  if (input.quietHours) penalty += 5;
  if (input.conversationBusy) penalty += 2;
  if (input.followUpOnlyMode || input.usedDailyMessages >= input.dailyMessageLimit) penalty += 4;
  if (input.autoTightenActive) penalty += 2;
  if ((input.sourceSampleCount ?? 0) >= 3 && (input.sourceNegativeRate ?? 0) >= 0.3) penalty += 2;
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
