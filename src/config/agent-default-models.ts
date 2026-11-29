import { z } from 'zod';

import { AgentCatalogRepository } from '../agent-catalog/repository.js';
import {
  AgentModelsOverrideSchema,
  ImageGenerationRouteSchema,
  ModelRouteSchema,
  resolveEffectiveAgentConfig,
  type AgentModelsOverride,
} from '../agent-config/index.js';
import { getModelUsageOrigin } from '../providers/model-usage.js';

export const AgentModelRefSchema = ModelRouteSchema;
export type AgentModelConfig = z.infer<typeof AgentModelRefSchema>;

export const AgentImageGenerationModelSchema = ImageGenerationRouteSchema;
export type AgentImageGenerationModelConfig = z.infer<typeof AgentImageGenerationModelSchema>;

export const AgentModelsSchema = AgentModelsOverrideSchema;
export type AgentModelsConfig = AgentModelsOverride;

export interface ParsedModelRef {
  provider: string;
  model: string;
}

function getAgentDefaultModelsConfig(
  requestedAgentId?: string,
): ReturnType<typeof resolveEffectiveAgentConfig>['config']['models'] | undefined {
  const catalog = new AgentCatalogRepository().snapshot();
  const id = requestedAgentId?.trim() || catalog.defaultAgentId;
  const agent = catalog.agents.find((entry) => entry.enabled !== false && entry.id === id);
  if (!agent) return undefined;
  return resolveEffectiveAgentConfig({ agent, defaults: catalog.defaults }).config.models;
}

export function getAgentDefaultModelRef(): string | undefined {
  const models = getAgentDefaultModelsConfig();
  return (getModelUsageOrigin() === 'background' ? models?.background?.primary : undefined) ?? models?.chat.primary;
}

export function getAgentDefaultChatModelConfig(): AgentModelConfig | undefined {
  const models = getAgentDefaultModelsConfig();
  return (getModelUsageOrigin() === 'background' ? models?.background : undefined) ?? models?.chat;
}

export function getAgentDefaultImageModelConfig(): AgentModelConfig | undefined {
  return getAgentDefaultModelsConfig()?.imageUnderstanding;
}

export function getAgentDefaultImageGenerationModelConfig(
  agentId: string,
): AgentImageGenerationModelConfig | undefined {
  return getAgentDefaultModelsConfig(agentId)?.imageGeneration;
}

/** `provider/model` or null when invalid. */
export function parseModelRef(ref: string): ParsedModelRef | null {
  const trimmed = ref.trim();
  const idx = trimmed.indexOf('/');
  if (idx <= 0 || idx === trimmed.length - 1) {
    return null;
  }
  return { provider: trimmed.slice(0, idx).trim(), model: trimmed.slice(idx + 1).trim() };
}
