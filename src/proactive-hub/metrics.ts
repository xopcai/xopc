import { listFocusRules } from './focus-rules.js';
import { listAutonomyPromotions } from './graduated-autonomy.js';
import { countPulseDigests, getProactiveHubMetrics } from './repository.js';

export interface ProactivityObservabilitySnapshot {
  windowDays: number;
  hub: ReturnType<typeof getProactiveHubMetrics>;
  rates: {
    actionRate: number;
    muteRate: number;
    autoTightenRecommended: boolean;
  };
  counts: {
    activeFocusRules: number;
    pendingAutonomyPromotions: number;
    acceptedAutonomyPromotions: number;
    briefingsGenerated: number;
    crossSurfaceConsumptions: number;
  };
  generatedAt: number;
}

const MUTE_RATE_AUTO_TIGHTEN_THRESHOLD = 0.08;

export function getProactivityObservabilitySnapshot(
  ownerId: string,
  options: { windowDays?: number; now?: number } = {},
): ProactivityObservabilitySnapshot {
  const now = options.now ?? Date.now();
  const windowDays = Math.max(1, Math.min(90, options.windowDays ?? 7));
  const sinceMs = now - windowDays * 86_400_000;

  const hub = getProactiveHubMetrics(ownerId, now, sinceMs);
  const resolvedTotal = hub.actedCount + hub.mutedCount + hub.inboxPendingCount;
  const actionRate = resolvedTotal > 0 ? Number((hub.actedCount / resolvedTotal).toFixed(4)) : 0;
  const muteRate = resolvedTotal > 0 ? Number((hub.mutedCount / resolvedTotal).toFixed(4)) : 0;

  const activeFocusRules = listFocusRules(ownerId, { enabledOnly: true }).length;
  const promotions = listAutonomyPromotions(ownerId);
  const pendingAutonomyPromotions = promotions.filter((p) => p.status === 'pending').length;
  const acceptedAutonomyPromotions = promotions.filter((p) => p.status === 'accepted').length;
  const briefingsGenerated = countPulseDigests(ownerId, sinceMs);
  const crossSurfaceConsumptions = 0;

  return {
    windowDays,
    hub,
    rates: {
      actionRate,
      muteRate,
      autoTightenRecommended: resolvedTotal >= 5 && muteRate >= MUTE_RATE_AUTO_TIGHTEN_THRESHOLD,
    },
    counts: {
      activeFocusRules,
      pendingAutonomyPromotions,
      acceptedAutonomyPromotions,
      briefingsGenerated,
      crossSurfaceConsumptions,
    },
    generatedAt: now,
  };
}
