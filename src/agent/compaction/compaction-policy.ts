import type { Api, Model } from '@earendil-works/pi-ai';

import type { EffectiveAgentConfig } from '../../agent-config/index.js';
import { AgentCatalogRepository } from '../../agent-catalog/repository.js';
import { normalizeAgentId } from '../../agent-catalog/id.js';
import { extractProfileAgentId, resolveEffectiveAgentConfigForAgent } from '../../config/agent-profile.js';
import type { Config } from '../../config/schema.js';
import { isProviderConfiguredSync, resolveModel } from '../../providers/index.js';
import { isXopcDatabaseOpen } from '../../storage/sqlite/connection.js';
import { DEFAULT_ASSISTANT_IDLE_COMPACTION } from '../../user-context/config.js';
import {
  DEFAULT_COMPACTION_CONFIG,
  type CompactionConfig,
} from './compaction.js';

export interface ResolvedCompactionPolicy extends CompactionConfig {
  assistantIdle: typeof DEFAULT_ASSISTANT_IDLE_COMPACTION & { model?: string };
  reserveTokens: number;
  model?: string;
  minToolResultKeepChars: number;
  maxActiveTranscriptBytes: number;
  postCompactionSections: string[];
}

const POLICY_DEFAULTS: ResolvedCompactionPolicy = {
  ...DEFAULT_COMPACTION_CONFIG,
  assistantIdle: { ...DEFAULT_ASSISTANT_IDLE_COMPACTION },
  reserveTokens: 8_192,
  minToolResultKeepChars: 1_000,
  maxActiveTranscriptBytes: 2_000_000,
  postCompactionSections: ['Session Startup', 'Red Lines'],
};

export function resolveCompactionPolicy(config?: Config): ResolvedCompactionPolicy {
  const configured = config?.userContext.contextPlanning.compaction;
  if (!configured) return { ...POLICY_DEFAULTS, postCompactionSections: [...POLICY_DEFAULTS.postCompactionSections] };
  return {
    ...POLICY_DEFAULTS,
    ...configured,
    accumulateUsage: true,
    postCompactionSections: [...configured.postCompactionSections],
  };
}

/**
 * Selects the compaction summary model:
 * 1. Explicit `userContext.contextPlanning.compaction.model` when configured.
 * 2. Configured agent/default `background` or `@fast` model when its provider credentials are ready.
 * 3. Active turn model as primary or automatic fallback.
 */
export function resolveCompactionModelSelection(params: {
  policy: ResolvedCompactionPolicy;
  conversationId: string;
  activeModel: Model<Api>;
  effectiveModels?: Partial<EffectiveAgentConfig['models']>;
}): { summaryModel: Model<Api>; fallbackModels: Model<Api>[] } {
  const activeRef = `${params.activeModel.provider}/${params.activeModel.id}`;
  if (params.policy.model) {
    const explicit = resolveModel(params.policy.model) as Model<Api>;
    const same = `${explicit.provider}/${explicit.id}` === activeRef;
    return {
      summaryModel: explicit,
      fallbackModels: same ? [] : [params.activeModel],
    };
  }

  let models = params.effectiveModels;
  if (!models && isXopcDatabaseOpen()) {
    try {
      const catalog = new AgentCatalogRepository();
      const agentId = extractProfileAgentId(params.conversationId);
      const hasAgent = catalog.snapshot().agents.some(
        entry => entry.enabled !== false && normalizeAgentId(entry.id) === normalizeAgentId(agentId),
      );
      models = hasAgent
        ? resolveEffectiveAgentConfigForAgent(agentId).config.models
        : catalog.getSettings().defaults.models;
    } catch {
      // Fall back to active turn model when catalog lookup is unavailable.
    }
  }
  const candidateRef = models?.background?.primary ?? models?.intents?.fast?.primary;
  if (candidateRef && candidateRef !== activeRef) {
    try {
      const candidateModel = resolveModel(candidateRef) as Model<Api>;
      if (isProviderConfiguredSync(candidateModel.provider)) {
        return {
          summaryModel: candidateModel,
          fallbackModels: [params.activeModel],
        };
      }
    } catch {
      // Fall back to active turn model when model lookup is unavailable.
    }
  }

  return { summaryModel: params.activeModel, fallbackModels: [] };
}
