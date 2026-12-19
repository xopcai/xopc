import { getModelUsageOrigin } from '../providers/model-usage.js';
import { AgentCatalogRepository } from '../agent-catalog/repository.js';
import { normalizeAgentId } from '../agent-catalog/id.js';
import { ModelIntentSchema, type EffectiveAgentConfig, type ModelIntent } from '../agent-config/index.js';
import { resolveEffectiveAgentConfigForAgent } from './agent-profile.js';
import { parseModelRef, type Config } from './schema.js';

export interface ResolvedModelIntent {
  intent: ModelIntent;
  model: string;
  fallbacks: string[];
}

export interface ResolvedModelRoute {
  primary: string;
  fallbacks: string[];
}

export type ModelExecutionRole =
  | 'foreground'
  | 'work'
  | 'coding'
  | 'review'
  | 'background'
  | 'understanding'
  | 'browser';

export function resolveEffectiveModelIntents(
  _config: Config | undefined,
  agentId: string,
): Map<ModelIntent, ResolvedModelIntent> {
  const intents = new Map<ModelIntent, ResolvedModelIntent>();
  const effective = resolveEffectiveAgentConfigForAgent(agentId).config;
  for (const [intent, route] of Object.entries(effective.models.intents)) {
    const parsedIntent = ModelIntentSchema.safeParse(intent);
    if (parsedIntent.success && route) {
      intents.set(parsedIntent.data, {
        intent: parsedIntent.data,
        model: route.primary,
        fallbacks: [...route.fallbacks],
      });
    }
  }
  return intents;
}

export function resolveModelIntentRef(
  config: Config | undefined,
  agentId: string,
  intent: ModelIntent,
): string | undefined {
  return resolveEffectiveModelIntents(config, agentId).get(intent)?.model;
}

function resolveAgentOrDefaultModels(agentId?: string): EffectiveAgentConfig['models'] {
  const catalog = new AgentCatalogRepository();
  if (agentId) {
    const normalized = normalizeAgentId(agentId);
    const exists = catalog.snapshot().agents.some(
      entry => entry.enabled !== false && normalizeAgentId(entry.id) === normalized,
    );
    if (exists) {
      return resolveEffectiveAgentConfigForAgent(agentId).config.models;
    }
  }
  return catalog.getSettings().defaults.models;
}

/**
 * Unified 3-tier + specialist role routing contract:
 * - `foreground`: `@fast` -> `chat` (low-latency interactive turns & fast signal triage)
 * - `work`: `chat` with configured fallbacks (durable worker execution)
 * - `review`: `@review` -> `background` -> `chat` (Tier-1 criterion & claim auditing)
 * - `background`: `background` -> `@fast` -> `chat` (ambient scouting & digests)
 * - `understanding`: `@understanding` -> `background` -> `chat` (memory & profile synthesis)
 * - `browser`: `@browser` -> `@fast` -> `chat` (isolated browser sub-agent loop)
 */
export function resolveModelRouteForRole(
  _config: Config | undefined,
  agentId: string | undefined,
  role: ModelExecutionRole,
): ResolvedModelRoute {
  const models = resolveAgentOrDefaultModels(agentId);
  const route = (() => {
    switch (role) {
      case 'foreground':
        return models.intents.fast ?? models.chat;
      case 'work':
        return models.chat;
      case 'coding':
        return models.intents.coding ?? models.chat;
      case 'review':
        return models.intents.review ?? models.background ?? models.chat;
      case 'background':
        return models.background ?? models.intents.fast ?? models.chat;
      case 'understanding':
        return models.intents.understanding ?? models.background ?? models.chat;
      case 'browser':
        return models.intents.browser ?? models.intents.fast ?? models.chat;
    }
  })();
  return {
    primary: route.primary,
    fallbacks: [...(route.fallbacks ?? [])],
  };
}

export function resolveModelRouteForSelector(
  config: Config | undefined,
  agentId: string,
  selector: string,
): ResolvedModelRoute {
  const trimmed = selector.trim();
  if (!trimmed) throw new Error('model selector must not be empty');
  if (trimmed.includes('/')) {
    if (!parseModelRef(trimmed)) throw new Error(`model ref must be provider/model format (got '${trimmed}')`);
    return { primary: trimmed, fallbacks: [] };
  }

  const intentText = trimmed.startsWith('@') ? trimmed.slice(1).trim() : trimmed;
  const intent = ModelIntentSchema.safeParse(intentText);
  if (!intent.success) {
    throw new Error(`Unknown model intent '${intentText}'`);
  }
  const resolved = resolveEffectiveModelIntents(config, agentId).get(intent.data);
  if (resolved) {
    return { primary: resolved.model, fallbacks: [...resolved.fallbacks] };
  }
  const models = resolveEffectiveAgentConfigForAgent(agentId).config.models;
  const fallbackRoute = (getModelUsageOrigin() === 'background' ? models.background : undefined) ?? models.chat;
  return {
    primary: fallbackRoute.primary,
    fallbacks: [...(fallbackRoute.fallbacks ?? [])],
  };
}

export function resolveModelSelector(config: Config, agentId: string, selector: string): string {
  return resolveModelRouteForSelector(config, agentId, selector).primary;
}
