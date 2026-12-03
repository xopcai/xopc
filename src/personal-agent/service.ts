import { z } from 'zod';
import type { VoiceCallPreferencesPatch } from '@xopcai/realtime-protocol/voice';

import { AgentCatalogRepository } from '../agent-catalog/repository.js';
import { AgentCatalogService } from '../agent-catalog/service.js';
import { resolveModelRouteForRole } from '../config/agent-model-intents.js';
import { getAvailableModels } from '../providers/index.js';
import { getModelThinking } from '../providers/model-thinking.js';
import { createConversation } from '../storage/sqlite/conversation-repository.js';
import { getSessionMetadata, patchSessionMetadata } from '../storage/sqlite/session-repository.js';
import { setSessionConfig } from '../storage/sqlite/config-repository.js';
import { completePersonalOnboarding } from './onboarding.js';
import {
  getPersonalAgent, personalAgentId,
  type PersonalAgentRecord,
} from './repository.js';

export const PersonalAppearanceSchema = z.enum(['loopi', 'loopi-curious', 'loopi-care', 'custom']);
export type PersonalAppearance = z.infer<typeof PersonalAppearanceSchema>;

type PersonalAgentHost = {
  refreshAgentCatalog(): void;
  agentService: { evictSessionAgent(conversationId: string): void };
};

function appearanceEmoji(appearance: PersonalAppearance): string {
  return appearance === 'loopi-curious' ? '◌' : appearance === 'loopi-care' ? '♡' : '◉';
}

function appearanceAvatar(appearance: PersonalAppearance): string {
  return appearance === 'custom' ? 'xopc:custom' : `xopc:loopi:${appearance === 'loopi' ? 'idle' : appearance.slice('loopi-'.length)}`;
}

const inFlightProvisioning = new Map<string, Promise<PersonalAgentRecord>>();

export function ensurePersonalConversationVisibility(ownerId: string): void {
  const conversationId = getPersonalAgent(ownerId)?.conversationId;
  if (!conversationId) return;
  const session = getSessionMetadata(conversationId);
  if (!session || (session.hiddenFromSessionList && session.customData?.keepHiddenFromSessionList === true)) return;
  patchSessionMetadata(conversationId, {
    hiddenFromSessionList: true,
    customData: { ...session.customData, keepHiddenFromSessionList: true },
  });
}

export function createOrResumePersonalAgent(
  service: PersonalAgentHost,
  ownerId: string,
  requestedModel?: string,
  initial?: { displayName: string; appearance: Exclude<PersonalAppearance, 'custom'> },
): Promise<PersonalAgentRecord> {
  const current = inFlightProvisioning.get(ownerId);
  if (current) return current;
  const pending = provisionPersonalAgent(service, ownerId, requestedModel, initial);
  inFlightProvisioning.set(ownerId, pending);
  void pending.finally(() => {
    if (inFlightProvisioning.get(ownerId) === pending) inFlightProvisioning.delete(ownerId);
  }).catch(() => {});
  return pending;
}

async function provisionPersonalAgent(
  service: PersonalAgentHost,
  ownerId: string,
  requestedModel?: string,
  initial?: { displayName: string; appearance: Exclude<PersonalAppearance, 'custom'> },
): Promise<PersonalAgentRecord> {
  const existingIdentity = getPersonalAgent(ownerId);
  if (existingIdentity?.state === 'ready') {
    completePersonalOnboarding(ownerId);
    ensurePersonalConversationVisibility(ownerId);
    return getPersonalAgent(ownerId) ?? existingIdentity;
  }
  const agentId = personalAgentId(ownerId);
  const existing = new AgentCatalogRepository().get(agentId);
  const available = await getAvailableModels();
  const preferredModel = requestedModel ?? existing?.models?.chat?.primary;
  const foregroundModel = preferredModel ? undefined : resolveModelRouteForRole(undefined, existing?.id, 'foreground').primary;
  const chosenModel = preferredModel
    ? available.find(model => `${model.provider}/${model.id}` === preferredModel)
    : available.find(model => `${model.provider}/${model.id}` === foregroundModel) ?? available[0];
  if (!chosenModel) throw new Error('Choose a configured model to create your Personal Agent');
  const chosenId = `${chosenModel.provider}/${chosenModel.id}`;
  const initialThinking = getModelThinking(chosenModel).initialValue;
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
  const record = getPersonalAgent(ownerId);
  if (!record) throw new Error('Personal Agent provisioning did not complete');
  const conversationId = record.conversationId;
  service.refreshAgentCatalog();
  if (!getSessionMetadata(conversationId)) {
    createConversation({
      agentId,
      sourceChannel: 'webchat',
      name: record.displayName,
      hiddenFromSessionList: true,
      customData: { personalAgent: true, keepHiddenFromSessionList: true },
    }, '', conversationId);
  }
  ensurePersonalConversationVisibility(ownerId);
  setSessionConfig(
    conversationId,
    requestedModel
      ? { modelOverride: chosenId, fixedModel: true, thinkingLevel: initialThinking }
      : { thinkingLevel: initialThinking },
    process.cwd(),
  );
  completePersonalOnboarding(ownerId);
  return getPersonalAgent(ownerId) ?? record;
}

export async function patchPersonalProfile(
  service: PersonalAgentHost,
  ownerId: string,
  revision: number,
  displayName: string,
  appearance: PersonalAppearance,
  voiceCallPreferences?: VoiceCallPreferencesPatch,
  messageReactionsEnabled?: boolean,
): Promise<PersonalAgentRecord | null> {
  const previous = getPersonalAgent(ownerId);
  const updated = await updatePersonalProfileRecord(ownerId, revision, displayName, appearance, voiceCallPreferences, messageReactionsEnabled);
  if (!updated) return null;
  if (messageReactionsEnabled !== undefined && previous?.displayName === updated.displayName && previous.appearance === updated.appearance
    && JSON.stringify(previous.voiceCallPreferences) === JSON.stringify(updated.voiceCallPreferences)) return updated;
  service.refreshAgentCatalog();
  service.agentService.evictSessionAgent(updated.conversationId);
  return updated;
}

export async function updatePersonalProfileRecord(
  ownerId: string,
  revision: number,
  displayName: string,
  appearance: PersonalAppearance,
  voiceCallPreferences?: VoiceCallPreferencesPatch,
  messageReactionsEnabled?: boolean,
): Promise<PersonalAgentRecord | null> {
  const repository = new AgentCatalogRepository();
  const current = repository.get(personalAgentId(ownerId));
  if (!current || current.provisioningState !== 'ready' || current.revision !== revision || getPersonalAgent(ownerId)?.state !== 'ready') return null;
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
  return getPersonalAgent(ownerId);
}
