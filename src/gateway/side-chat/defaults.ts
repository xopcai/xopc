import type { ThinkingLevel } from '@earendil-works/pi-agent-core';

import { getExternalConversationAgent } from '../../agent/external/index.js';
import { getAgentDefaultModelRef } from '../../config/schema.js';
import { getAvailableModels, isProviderConfigured, resolveModel } from '../../providers/index.js';
import { getSessionConfig } from '../../storage/sqlite/config-repository.js';

/**
 * Resolve the initial built-in model ref for a side chat.
 * Side chats always execute on xopc's embedded runtime, so external agent
 * parent conversations must not inherit their external runtime model id.
 */
export async function resolveSideChatDefaultModelRef(
  parentConversationId: string,
  getSessionModelRef: (conversationId: string) => string,
): Promise<string> {
  if (!getExternalConversationAgent(parentConversationId)) {
    const sessionRef = getSessionModelRef(parentConversationId)?.trim();
    if (sessionRef) {
      try {
        const model = resolveModel(sessionRef);
        return `${model.provider}/${model.id}`;
      } catch {
        // Fall through to built-in default resolution.
      }
    }
  }

  const globalDefaultRef = getAgentDefaultModelRef()?.trim();
  let resolvedGlobalDefault: string | undefined;
  if (globalDefaultRef) {
    try {
      const model = resolveModel(globalDefaultRef);
      resolvedGlobalDefault = `${model.provider}/${model.id}`;
      if (await isProviderConfigured(model.provider)) {
        return resolvedGlobalDefault;
      }
    } catch {
      // Fall through to configured built-in models.
    }
  }

  const available = await getAvailableModels();
  if (available.length > 0) {
    return `${available[0]!.provider}/${available[0]!.id}`;
  }

  return resolvedGlobalDefault ?? '';
}

const VALID_THINKING_LEVELS = new Set<ThinkingLevel>(['off', 'minimal', 'low', 'medium', 'high', 'xhigh']);

/**
 * Resolve the initial thinking level for a side chat without instantiating an
 * embedded Agent for an external runtime parent conversation.
 */
export function resolveSideChatDefaultThinkingLevel(
  parentConversationId: string,
  getSessionThinkingLevel: (conversationId: string) => ThinkingLevel,
): ThinkingLevel {
  if (getExternalConversationAgent(parentConversationId)) {
    const stored = getSessionConfig(parentConversationId)?.thinkingLevel;
    return stored && VALID_THINKING_LEVELS.has(stored as ThinkingLevel)
      ? (stored as ThinkingLevel)
      : 'medium';
  }
  return getSessionThinkingLevel(parentConversationId);
}
