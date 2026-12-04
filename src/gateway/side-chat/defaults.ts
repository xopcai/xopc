import { chooseModelThinking } from '@xopcai/gateway-contract';
import type { ThinkingLevel } from '@earendil-works/pi-agent-core';

import { AgentCatalogRepository } from '../../agent-catalog/repository.js';
import {
  getCachedExternalRuntimeProbe,
  getExternalAgent,
  getExternalConversationAgent,
  resolveValidExternalSessionModel,
} from '../../agent/external/index.js';
import { resolveEffectiveAgentProfile } from '../../config/agent-profile.js';
import { getAgentDefaultModelRef } from '../../config/schema.js';
import { getAvailableModels, isProviderConfigured, resolveModel } from '../../providers/index.js';
import { getModelThinking } from '../../providers/model-thinking.js';
import type { SessionAgentConfig } from '../../session/config-types.js';
import type { SessionMetadata } from '../../session/types.js';
import { getSessionConfig } from '../../storage/sqlite/config-repository.js';
import { isXopcDatabaseOpen } from '../../storage/sqlite/connection.js';
import type { SideChatConfig } from './types.js';

const VALID_THINKING_LEVELS = new Set<ThinkingLevel>(['off', 'minimal', 'low', 'medium', 'high', 'xhigh']);

export function normalizeSideChatAgentId(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim().toLowerCase() : undefined;
}

export function normalizeSideChatServiceTier(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (!trimmed || trimmed === 'default') return undefined;
  return trimmed;
}

export function isSideChatAgentAvailable(agentId: string): boolean {
  const normalized = normalizeSideChatAgentId(agentId);
  if (!normalized) return false;
  if (!isXopcDatabaseOpen()) return true;
  const stored = new AgentCatalogRepository().get(normalized);
  return Boolean(stored && stored.enabled);
}

/**
 * Resolve the default executing agent for a new side chat.
 * Inherits the parent conversation's agent (built-in or external) when enabled,
 * otherwise falls back to the catalog's default enabled agent.
 */
export function resolveSideChatDefaultAgentId(
  parentMetadata: Pick<SessionMetadata, 'agentId' | 'routing'>,
  requestedAgentId?: string,
): { ok: true; agentId: string } | { ok: false; error: string } {
  const requested = normalizeSideChatAgentId(requestedAgentId);
  if (requested) {
    if (!isSideChatAgentAvailable(requested)) {
      return { ok: false, error: `Agent unavailable: ${requested}` };
    }
    return { ok: true, agentId: requested };
  }

  const parentCandidate = normalizeSideChatAgentId(
    parentMetadata.routing?.agentId || parentMetadata.agentId,
  );
  if (!isXopcDatabaseOpen()) {
    return { ok: true, agentId: parentCandidate || 'main' };
  }

  const catalog = new AgentCatalogRepository();
  if (parentCandidate) {
    const parentAgent = catalog.get(parentCandidate);
    if (parentAgent?.enabled) {
      return { ok: true, agentId: parentAgent.id };
    }
  }

  const defaultAgentId = catalog.getSettings().defaultAgentId;
  const enabled = catalog.list({ readyOnly: true }).filter((agent) => agent.enabled);
  const resolved = enabled.find((agent) => agent.id === defaultAgentId)?.id
    ?? enabled.find((agent) => agent.id === 'main')?.id
    ?? enabled[0]?.id
    ?? 'main';
  return { ok: true, agentId: resolved };
}

/**
 * Resolve a built-in default model ref for an embedded agent.
 */
export async function resolveBuiltInSideChatModelRef(options: {
  agentId?: string;
  parentConversationId?: string;
  inheritParentSessionModel?: boolean;
  getSessionModelRef?: (conversationId: string) => string;
}): Promise<string> {
  if (
    options.inheritParentSessionModel
    && options.parentConversationId
    && options.getSessionModelRef
    && !getExternalConversationAgent(options.parentConversationId)
  ) {
    const sessionRef = options.getSessionModelRef(options.parentConversationId)?.trim();
    if (sessionRef) {
      try {
        const model = resolveModel(sessionRef);
        return `${model.provider}/${model.id}`;
      } catch {
        // Fall through to profile/global default resolution.
      }
    }
  }

  let resolvedFallback: string | undefined;
  if (options.agentId && isXopcDatabaseOpen()) {
    try {
      const profilePrimary = resolveEffectiveAgentProfile(options.agentId).primaryModelRef?.trim();
      if (profilePrimary) {
        const model = resolveModel(profilePrimary);
        const canonical = `${model.provider}/${model.id}`;
        resolvedFallback = canonical;
        if (await isProviderConfigured(model.provider)) {
          return canonical;
        }
      }
    } catch {
      // Fall through to global default resolution.
    }
  }

  const globalDefaultRef = isXopcDatabaseOpen() ? getAgentDefaultModelRef()?.trim() : undefined;
  if (globalDefaultRef) {
    try {
      const model = resolveModel(globalDefaultRef);
      const canonical = `${model.provider}/${model.id}`;
      resolvedFallback ??= canonical;
      if (await isProviderConfigured(model.provider)) {
        return canonical;
      }
    } catch {
      // Fall through to configured built-in models.
    }
  }

  const available = await getAvailableModels();
  if (available.length > 0) {
    return `${available[0]!.provider}/${available[0]!.id}`;
  }

  return resolvedFallback ?? '';
}

/**
 * Resolve the initial built-in model ref for a side chat.
 * External agent parent conversations do not pass their external bare model id
 * into embedded built-in model resolution.
 */
export async function resolveSideChatDefaultModelRef(
  parentConversationId: string,
  getSessionModelRef: (conversationId: string) => string,
): Promise<string> {
  return resolveBuiltInSideChatModelRef({
    parentConversationId,
    inheritParentSessionModel: true,
    getSessionModelRef,
  });
}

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

/**
 * Resolve full effective SideChatConfig (`agentId`, `modelRef`, `thinkingLevel`, `serviceTier`)
 * for either a built-in or external runtime agent.
 */
export async function resolveSideChatConfigForAgent(params: {
  agentId: string;
  parentConversationId?: string;
  parentAgentId?: string;
  parentConfig?: SessionAgentConfig | null;
  currentConfig?: SideChatConfig;
  requestedModelRef?: string;
  requestedThinkingLevel?: ThinkingLevel;
  requestedServiceTier?: string | null;
  hasRequestedServiceTier?: boolean;
  strictModelValidation?: boolean;
  getDefaultModelRef?: (conversationId: string) => string | Promise<string>;
  getDefaultThinkingLevel?: (conversationId: string) => ThinkingLevel | Promise<ThinkingLevel>;
  getSessionModelRef?: (conversationId: string) => string;
  getSessionThinkingLevel?: (conversationId: string) => ThinkingLevel;
}): Promise<{ ok: true; config: SideChatConfig } | { ok: false; error: string }> {
  const normalizedAgentId = normalizeSideChatAgentId(params.agentId);
  if (!normalizedAgentId || !isSideChatAgentAvailable(normalizedAgentId)) {
    return { ok: false, error: `Agent unavailable: ${params.agentId}` };
  }

  const effectiveParentAgentId = normalizeSideChatAgentId(params.parentAgentId) ?? 'main';
  const sameAsParent = effectiveParentAgentId === normalizedAgentId;
  const sameAsCurrent = Boolean(
    params.currentConfig && normalizeSideChatAgentId(params.currentConfig.agentId) === normalizedAgentId,
  );
  const requestedModel = typeof params.requestedModelRef === 'string' && params.requestedModelRef.trim()
    ? params.requestedModelRef.trim()
    : undefined;

  const externalAgent = getExternalAgent(normalizedAgentId);
  if (externalAgent) {
    if (!externalAgent.enabled || externalAgent.deletedAt) {
      return { ok: false, error: `Agent unavailable: ${normalizedAgentId}` };
    }
    const probe = getCachedExternalRuntimeProbe(externalAgent.execution);
    let modelRef: string;
    if (requestedModel) {
      if (probe && probe.models.length > 0) {
        modelRef = probe.models.some((model) => model.id === requestedModel)
          ? requestedModel
          : resolveValidExternalSessionModel(externalAgent.execution, requestedModel);
      } else {
        modelRef = requestedModel;
      }
    } else if (sameAsCurrent && params.currentConfig?.modelRef) {
      modelRef = params.currentConfig.modelRef;
    } else if (sameAsParent && params.parentConfig?.modelOverride) {
      modelRef = resolveValidExternalSessionModel(externalAgent.execution, params.parentConfig.modelOverride);
    } else {
      modelRef = resolveValidExternalSessionModel(externalAgent.execution, externalAgent.execution.model);
    }

    const parentThinking = sameAsParent && params.parentConfig?.thinkingLevel
      && VALID_THINKING_LEVELS.has(params.parentConfig.thinkingLevel as ThinkingLevel)
      ? (params.parentConfig.thinkingLevel as ThinkingLevel)
      : undefined;
    const baseThinking: ThinkingLevel = params.requestedThinkingLevel
      ?? (sameAsCurrent ? params.currentConfig?.thinkingLevel : undefined)
      ?? parentThinking
      ?? 'medium';
    const probeModel = probe?.models.find((model) => model.id === modelRef);
    const thinkingLevel: ThinkingLevel = probeModel?.thinking
      ? (chooseModelThinking(probeModel.thinking, baseThinking) as ThinkingLevel)
      : baseThinking;

    const executionServiceTier = 'serviceTier' in externalAgent.execution
      ? externalAgent.execution.serviceTier
      : undefined;
    const serviceTier = params.hasRequestedServiceTier
      ? normalizeSideChatServiceTier(params.requestedServiceTier)
      : sameAsCurrent
        ? params.currentConfig?.serviceTier
        : sameAsParent
          ? normalizeSideChatServiceTier(params.parentConfig?.serviceTierOverride ?? executionServiceTier)
          : normalizeSideChatServiceTier(executionServiceTier);

    return {
      ok: true,
      config: {
        agentId: externalAgent.id,
        modelRef,
        thinkingLevel,
        ...(serviceTier ? { serviceTier } : {}),
      },
    };
  }

  let modelRef = '';
  if (requestedModel) {
    if (params.strictModelValidation) {
      try {
        const model = resolveModel(requestedModel);
        modelRef = `${model.provider}/${model.id}`;
      } catch {
        return { ok: false, error: `Model unavailable: ${requestedModel}` };
      }
    } else {
      try {
        const model = resolveModel(requestedModel);
        modelRef = `${model.provider}/${model.id}`;
      } catch {
        modelRef = requestedModel;
      }
    }
  } else if (sameAsCurrent && params.currentConfig?.modelRef) {
    modelRef = params.currentConfig.modelRef;
    if (params.strictModelValidation) {
      try {
        const model = resolveModel(modelRef);
        modelRef = `${model.provider}/${model.id}`;
      } catch {
        return { ok: false, error: `Model unavailable: ${modelRef}` };
      }
    }
  } else if (sameAsParent && params.parentConversationId && params.getDefaultModelRef) {
    const resolved = (await params.getDefaultModelRef(params.parentConversationId))?.trim() ?? '';
    modelRef = resolved;
  } else {
    modelRef = await resolveBuiltInSideChatModelRef({
      agentId: normalizedAgentId,
      parentConversationId: params.parentConversationId,
      inheritParentSessionModel: sameAsParent,
      getSessionModelRef: params.getSessionModelRef,
    });
    if (!modelRef && params.parentConversationId && params.getDefaultModelRef) {
      modelRef = (await params.getDefaultModelRef(params.parentConversationId))?.trim() ?? '';
    }
  }

  let profileThinking: ThinkingLevel | undefined;
  if (isXopcDatabaseOpen()) {
    try {
      const configured = resolveEffectiveAgentProfile(normalizedAgentId).config.runtime.thinkingLevel;
      if (configured && VALID_THINKING_LEVELS.has(configured as ThinkingLevel)) {
        profileThinking = configured as ThinkingLevel;
      }
    } catch {
      // Ignore profile resolution failure in minimal test environments.
    }
  }

  const baseThinking: ThinkingLevel = params.requestedThinkingLevel
    ?? (sameAsCurrent ? params.currentConfig?.thinkingLevel : undefined)
    ?? (sameAsParent && params.parentConversationId && params.getDefaultThinkingLevel
      ? await params.getDefaultThinkingLevel(params.parentConversationId)
      : undefined)
    ?? (sameAsParent && params.parentConversationId && params.getSessionThinkingLevel
      ? resolveSideChatDefaultThinkingLevel(params.parentConversationId, params.getSessionThinkingLevel)
      : undefined)
    ?? profileThinking
    ?? 'medium';

  let thinkingLevel: ThinkingLevel = baseThinking;
  if (modelRef) {
    try {
      thinkingLevel = chooseModelThinking(
        getModelThinking(resolveModel(modelRef)),
        baseThinking,
      ) as ThinkingLevel;
    } catch {
      // Preserve requested thinking level when modelRef is unresolvable (e.g. test fixtures).
    }
  }

  return {
    ok: true,
    config: {
      agentId: normalizedAgentId,
      modelRef,
      thinkingLevel,
    },
  };
}
