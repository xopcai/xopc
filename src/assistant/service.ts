import { z } from 'zod';
import type { VoiceCallPreferencesPatch } from '@xopcai/realtime-protocol/voice';

import { AgentCatalogRepository } from '../agent-catalog/repository.js';
import { AgentCatalogService } from '../agent-catalog/service.js';
import { resolveModelRouteForRole } from '../config/agent-model-intents.js';
import { getAvailableModels } from '../providers/index.js';
import { getModelThinking } from '../providers/model-thinking.js';
import type { Api, Model } from '@earendil-works/pi-ai';
import type { ModelThinkingValue } from '@xopcai/gateway-contract';
import { createConversation } from '../storage/sqlite/conversation-repository.js';
import { getSessionMetadata, patchSessionMetadata } from '../storage/sqlite/session-repository.js';
import { setSessionConfig } from '../storage/sqlite/config-repository.js';
import { completeAssistantOnboarding } from './onboarding.js';
import {
  getAssistant, assistantAgentId,
  type AssistantRecord,
} from './repository.js';

export const AssistantAppearanceSchema = z.enum(['loopi', 'loopi-curious', 'loopi-care', 'custom']);
export type AssistantAppearance = z.infer<typeof AssistantAppearanceSchema>;

type AssistantHost = {
  refreshAgentCatalog(): void;
  agentService: { evictSessionAgent(conversationId: string): void };
};

function appearanceEmoji(appearance: AssistantAppearance): string {
  return appearance === 'loopi-curious' ? '◌' : appearance === 'loopi-care' ? '♡' : '◉';
}

function appearanceAvatar(appearance: AssistantAppearance): string {
  return appearance === 'custom' ? 'xopc:custom' : `xopc:loopi:${appearance === 'loopi' ? 'idle' : appearance.slice('loopi-'.length)}`;
}

const inFlightProvisioning = new Map<string, Promise<AssistantRecord>>();

export function ensureAssistantConversationVisibility(ownerId: string): void {
  const conversationId = getAssistant(ownerId)?.conversationId;
  if (!conversationId) return;
  const session = getSessionMetadata(conversationId);
  if (!session || (session.hiddenFromSessionList && session.customData?.keepHiddenFromSessionList === true)) return;
  patchSessionMetadata(conversationId, {
    hiddenFromSessionList: true,
    customData: { ...session.customData, keepHiddenFromSessionList: true },
  });
}

export function createOrResumeAssistant(
  service: AssistantHost,
  ownerId: string,
  requestedModel?: string,
  initial?: { displayName: string; appearance: Exclude<AssistantAppearance, 'custom'> },
): Promise<AssistantRecord> {
  const current = inFlightProvisioning.get(ownerId);
  if (current) return current;
  const pending = provisionAssistant(service, ownerId, requestedModel, initial);
  inFlightProvisioning.set(ownerId, pending);
  void pending.finally(() => {
    if (inFlightProvisioning.get(ownerId) === pending) inFlightProvisioning.delete(ownerId);
  }).catch(() => {});
  return pending;
}

/** Prefer zero/minimal reasoning latency for Ada's interactive foreground conversation. */
export function resolveInitialAssistantThinking(model: Model<Api>): ModelThinkingValue {
  const caps = getModelThinking(model);
  if (caps.options.includes('off')) return 'off';
  if (caps.options.includes('minimal')) return 'minimal';
  if (caps.options.includes('low')) return 'low';
  return caps.initialValue;
}

async function provisionAssistant(
  service: AssistantHost,
  ownerId: string,
  requestedModel?: string,
  initial?: { displayName: string; appearance: Exclude<AssistantAppearance, 'custom'> },
): Promise<AssistantRecord> {
  const existingIdentity = getAssistant(ownerId);
  if (existingIdentity?.state === 'ready') {
    completeAssistantOnboarding(ownerId);
    ensureAssistantConversationVisibility(ownerId);
    return getAssistant(ownerId) ?? existingIdentity;
  }
  const agentId = assistantAgentId(ownerId);
  const existing = new AgentCatalogRepository().get(agentId);
  const available = await getAvailableModels();
  const preferredModel = requestedModel ?? existing?.models?.chat?.primary;
  const foregroundModel = preferredModel ? undefined : resolveModelRouteForRole(undefined, existing?.id, 'foreground').primary;
  const chosenModel = preferredModel
    ? available.find(model => `${model.provider}/${model.id}` === preferredModel)
    : available.find(model => `${model.provider}/${model.id}` === foregroundModel) ?? available[0];
  if (!chosenModel) throw new Error('Choose a configured model to create your Personal Agent');
  const chosenId = `${chosenModel.provider}/${chosenModel.id}`;
  const initialThinking = resolveInitialAssistantThinking(chosenModel);
  const catalog = new AgentCatalogService();
  if (!existing) {
    await catalog.create({
      id: agentId,
      enabled: true,
      profile: {
        name: initial?.displayName ?? 'Ada',
        description: 'A personal AI that adapts its responses to the user and coordinates work.',
        creature: 'assistant',
        language: 'zh',
        emoji: appearanceEmoji(initial?.appearance ?? 'loopi'),
        avatar: appearanceAvatar(initial?.appearance ?? 'loopi'),
      },
      ...(requestedModel ? { models: { chat: { primary: chosenId, fallbacks: [] } } } : {}),
    });
  } else if (existing.provisioningState !== 'ready') {
    await catalog.update(agentId, {});
  }
  const record = getAssistant(ownerId);
  if (!record) throw new Error('Personal Agent provisioning did not complete');
  const conversationId = record.conversationId;
  service.refreshAgentCatalog();
  if (!getSessionMetadata(conversationId)) {
    createConversation({
      agentId,
      sourceChannel: 'webchat',
      name: record.displayName,
      hiddenFromSessionList: true,
      customData: { assistant: true, keepHiddenFromSessionList: true },
    }, '', conversationId);
  }
  ensureAssistantConversationVisibility(ownerId);
  setSessionConfig(
    conversationId,
    requestedModel
      ? { modelOverride: chosenId, fixedModel: true, thinkingLevel: initialThinking }
      : { thinkingLevel: initialThinking },
    process.cwd(),
  );
  completeAssistantOnboarding(ownerId);
  return getAssistant(ownerId) ?? record;
}

export async function patchAssistantProfile(
  service: AssistantHost,
  ownerId: string,
  revision: number,
  displayName: string,
  appearance: AssistantAppearance,
  voiceCallPreferences?: VoiceCallPreferencesPatch,
  messageReactionsEnabled?: boolean,
): Promise<AssistantRecord | null> {
  const previous = getAssistant(ownerId);
  const updated = await updateAssistantProfileRecord(ownerId, revision, displayName, appearance, voiceCallPreferences, messageReactionsEnabled);
  if (!updated) return null;
  if (messageReactionsEnabled !== undefined && previous?.displayName === updated.displayName && previous.appearance === updated.appearance
    && JSON.stringify(previous.voiceCallPreferences) === JSON.stringify(updated.voiceCallPreferences)) return updated;
  service.refreshAgentCatalog();
  service.agentService.evictSessionAgent(updated.conversationId);
  return updated;
}

export async function updateAssistantProfileRecord(
  ownerId: string,
  revision: number,
  displayName: string,
  appearance: AssistantAppearance,
  voiceCallPreferences?: VoiceCallPreferencesPatch,
  messageReactionsEnabled?: boolean,
): Promise<AssistantRecord | null> {
  const repository = new AgentCatalogRepository();
  const current = repository.get(assistantAgentId(ownerId));
  if (!current || current.provisioningState !== 'ready' || current.revision !== revision || getAssistant(ownerId)?.state !== 'ready') return null;
  const callPreferences = { ...current.profile?.voiceCallPreferences, ...voiceCallPreferences };
  const profile = {
    ...current.profile,
    name: displayName,
    emoji: appearanceEmoji(appearance),
    avatar: appearanceAvatar(appearance),
    ...(messageReactionsEnabled !== undefined ? { messageReactionsEnabled } : {}),
    ...(voiceCallPreferences ? { voiceCallPreferences: {
      ...(callPreferences.naturalModel ? { naturalModel: callPreferences.naturalModel } : {}),
      ...(callPreferences.higgsVoice ? { higgsVoice: callPreferences.higgsVoice } : {}),
    } } : {}),
  };
  try {
    await new AgentCatalogService().update(current.id, { profile }, revision);
  } catch (error) {
    if (error instanceof Error && error.message === 'Agent revision conflict') return null;
    throw error;
  }
  return getAssistant(ownerId);
}
