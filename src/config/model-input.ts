import type { AgentModelConfig } from './schema.js';

export function resolveAgentModelPrimaryValue(model?: Partial<AgentModelConfig>): string | undefined {
  const primary = model?.primary?.trim();
  return primary || undefined;
}

export function resolveAgentModelFallbackValues(model?: Partial<AgentModelConfig>): string[] {
  return Array.isArray(model?.fallbacks) ? model.fallbacks : [];
}
