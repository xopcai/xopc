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
export const PROACTIVE_DELIVERY_DEDUPE_NAMESPACE = 'proactivity-delivery-dedupe';
export const PROACTIVE_STOPPED_SUBJECTS_NAMESPACE = 'proactivity-stopped-subjects';
const DELIVERY_DEDUPE_RETENTION_MS = 7 * 86_400_000;

export type ProactiveDeliveryAuthority = 'user_explicit' | 'inferred';

export type ProactiveDeliveryBlockReason =
  | 'stopped'
  | 'subject_stopped'
  | 'duplicate_delivery'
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
  /** Optional cross-surface deduplication key (e.g. `delivery:<taskId>:<version>` or `event:<id>`). */
  dedupeKey?: string;
  /** Optional canonical subject key (e.g. `task:<taskId>`) honored across Personal, Hub, and Briefings. */
  subjectKey?: string;
  /** Optional surface label recorded alongside a claimed dedupeKey. */
  surface?: string;
}

export interface DeliveredDedupeRecord {
  deliveredAt: number;
  surface: string;
}

export interface StoppedSubjectRecord {
  stoppedAt: number;
  reason?: string;
}

export function buildTaskDeliveryDedupeKey(taskId: string, version: string | number): string {
  return `delivery:${taskId}:${version}`;
}

export function buildEventDeliveryDedupeKey(eventId: string): string {
  return `event:${eventId}`;
}

export function buildTaskSubjectKey(taskId: string): string {
  return `task:${taskId}`;
}

export function hasDeliveredDedupeKey(ownerId: string, dedupeKey: string, now = Date.now()): boolean {
  if (!dedupeKey) return false;
  const store = new DurableState<DeliveredDedupeRecord>(PROACTIVE_DELIVERY_DEDUPE_NAMESPACE, ownerId);
  const existing = store.get(dedupeKey);
  return Boolean(existing && existing.deliveredAt > now - DELIVERY_DEDUPE_RETENTION_MS);
}

export function recordDeliveredDedupeKey(
  ownerId: string,
  dedupeKey: string,
  surface: string,
  now = Date.now(),
): void {
  if (!dedupeKey) return;
  const store = new DurableState<DeliveredDedupeRecord>(PROACTIVE_DELIVERY_DEDUPE_NAMESPACE, ownerId);
  store.set(dedupeKey, { deliveredAt: now, surface });
  const cutoff = now - DELIVERY_DEDUPE_RETENTION_MS;
  for (const [key, entry] of store.entries()) {
    if (!entry || entry.deliveredAt < cutoff) {
      store.delete(key);
    }
  }
}

export function stopProactiveSubject(
  ownerId: string,
  subjectKey: string,
  reason?: string,
  now = Date.now(),
): void {
  if (!subjectKey) return;
  const store = new DurableState<StoppedSubjectRecord>(PROACTIVE_STOPPED_SUBJECTS_NAMESPACE, ownerId);
  store.set(subjectKey, { stoppedAt: now, ...(reason ? { reason } : {}) });
}

export function resumeProactiveSubject(ownerId: string, subjectKey: string): void {
  if (!subjectKey) return;
  const store = new DurableState<StoppedSubjectRecord>(PROACTIVE_STOPPED_SUBJECTS_NAMESPACE, ownerId);
  store.delete(subjectKey);
}

export function isProactiveSubjectStopped(ownerId: string, subjectKey: string): boolean {
  if (!subjectKey) return false;
  const store = new DurableState<StoppedSubjectRecord>(PROACTIVE_STOPPED_SUBJECTS_NAMESPACE, ownerId);
  return Boolean(store.get(subjectKey));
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
    if (params.subjectKey && isProactiveSubjectStopped(params.ownerId, params.subjectKey)) {
      return { allowed: false, reason: 'subject_stopped', settings };
    }
    if (params.dedupeKey && hasDeliveredDedupeKey(params.ownerId, params.dedupeKey, params.now)) {
      return { allowed: false, reason: 'duplicate_delivery', settings };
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
    if (params.dedupeKey) {
      recordDeliveredDedupeKey(params.ownerId, params.dedupeKey, params.surface ?? 'chat', params.now);
    }
    return checkResult;
  }
}

export const proactiveDeliveryGovernor = new ProactiveDeliveryGovernor();
