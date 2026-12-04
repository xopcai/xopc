import type { ProactivitySettings } from '@xopcai/gateway-contract';

import { AgentCatalogRepository } from '../../agent-catalog/repository.js';
import type { Config } from '../../config/schema.js';
import { DurableState } from '../../storage/sqlite/durable-state.js';
import { resolveUserContextSessionAccess } from '../../user-context/access-policy.js';
import { assistantConversationState } from '../../assistant/conversation-state.js';
import { getAssistantByConversation } from '../../assistant/repository.js';
import { hasPendingAssistantTaskReply } from './attention-repository.js';
import { getProactivitySettings, isQuiet, localDay } from './settings.js';

export const INFERRED_PROACTIVE_MESSAGES_NAMESPACE = 'proactivity-messages';

export type ProactiveDeliveryAuthority = 'user_explicit' | 'inferred';

export type ProactiveDeliveryBlockReason =
  | 'stopped'
  | 'personal_unavailable'
  | 'conversation_busy'
  | 'mode_off'
  | 'quiet_hours'
  | 'follow_up_mode_blocks_inferred'
  | 'daily_quota_exhausted';

export type ProactiveDeliveryGateResult =
  | { allowed: true; settings: ProactivitySettings }
  | { allowed: false; reason: ProactiveDeliveryBlockReason; settings: ProactivitySettings };

export interface ProactiveDeliveryGateParams {
  ownerId: string;
  conversationId: string;
  authority: ProactiveDeliveryAuthority;
  config: Config;
  isAvailable: (conversationId: string) => boolean;
  now: number;
  stopped?: boolean;
}

export function isProactiveAccessible(config: Config, conversationId: string): boolean {
  const access = resolveUserContextSessionAccess(config, conversationId);
  const personal = getAssistantByConversation(conversationId);
  const agent = personal ? new AgentCatalogRepository().get(personal.agentId) : undefined;
  if (!personal || personal.conversationId !== conversationId || personal.state !== 'ready' || agent?.enabled === false) {
    return false;
  }
  return access.userModel
    && config.userContext.userModel.writePolicy !== 'deny'
    && config.userContext.userModel.processingPolicy !== 'local_only';
}

export function isAssistantConversationDeliverable(
  config: Config,
  conversationId: string,
  isAvailable: (conversationId: string) => boolean,
  stopped = false,
): boolean {
  if (stopped || !isProactiveAccessible(config, conversationId)) {
    return false;
  }
  if (!assistantConversationState(conversationId).idle || !isAvailable(conversationId)) {
    return false;
  }
  return !hasPendingAssistantTaskReply(conversationId);
}

export function getUsedInferredDailyMessages(
  ownerId: string,
  now: number,
  settings: ProactivitySettings = getProactivitySettings(ownerId),
): number {
  const budget = new DurableState<number>(INFERRED_PROACTIVE_MESSAGES_NAMESPACE, ownerId);
  const day = localDay(now, settings.timezone);
  return budget.get(day) ?? 0;
}

export function getRemainingInferredDailyMessages(
  ownerId: string,
  now: number,
  settings: ProactivitySettings = getProactivitySettings(ownerId),
): number {
  return Math.max(0, settings.dailyMessages - getUsedInferredDailyMessages(ownerId, now, settings));
}

/**
 * Unified proactive delivery gate shared by ProactivityService and ProactiveHubService.
 * Explicit delegations ('user_explicit' / 'one_shot') pass 'follow_up' mode and do not consume
 * inferred daily quota; all inferred sources ('inferred', including Hub Tier-S chat escalations)
 * are blocked in 'follow_up' mode and share a single daily quota counter.
 */
export class ProactiveDeliveryGovernor {
  check(params: ProactiveDeliveryGateParams): ProactiveDeliveryGateResult {
    const settings = getProactivitySettings(params.ownerId);
    if (params.stopped) {
      return { allowed: false, reason: 'stopped', settings };
    }
    if (settings.mode === 'off') {
      return { allowed: false, reason: 'mode_off', settings };
    }
    if (isQuiet(params.now, settings)) {
      return { allowed: false, reason: 'quiet_hours', settings };
    }
    if (params.authority === 'inferred' && settings.mode === 'follow_up') {
      return { allowed: false, reason: 'follow_up_mode_blocks_inferred', settings };
    }
    if (!isProactiveAccessible(params.config, params.conversationId)) {
      return { allowed: false, reason: 'personal_unavailable', settings };
    }
    if (!isAssistantConversationDeliverable(params.config, params.conversationId, params.isAvailable, params.stopped)) {
      return { allowed: false, reason: 'conversation_busy', settings };
    }
    if (params.authority === 'inferred' && getUsedInferredDailyMessages(params.ownerId, params.now, settings) >= settings.dailyMessages) {
      return { allowed: false, reason: 'daily_quota_exhausted', settings };
    }
    return { allowed: true, settings };
  }

  /**
   * Re-validates delivery eligibility and atomically reserves 1 daily inferred message slot
   * when authority === 'inferred'. Must be called inside the publish SQLite write transaction.
   */
  tryReserveSlot(params: ProactiveDeliveryGateParams): ProactiveDeliveryGateResult {
    const checkResult = this.check(params);
    if (!checkResult.allowed) {
      return checkResult;
    }
    if (params.authority === 'inferred') {
      const budget = new DurableState<number>(INFERRED_PROACTIVE_MESSAGES_NAMESPACE, params.ownerId);
      const day = localDay(params.now, checkResult.settings.timezone);
      const used = budget.get(day) ?? 0;
      if (used >= checkResult.settings.dailyMessages) {
        return { allowed: false, reason: 'daily_quota_exhausted', settings: checkResult.settings };
      }
      budget.set(day, used + 1);
      for (const [oldDay] of budget.entries()) {
        if (oldDay !== day) budget.delete(oldDay);
      }
    }
    return checkResult;
  }
}

export const proactiveDeliveryGovernor = new ProactiveDeliveryGovernor();
