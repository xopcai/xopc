import type { Api, Message, Model, Tool } from '@earendil-works/pi-ai';
import type { ThinkingLevel } from '@earendil-works/pi-agent-core';

import {
  resolvePromptCacheProviderMode,
  type PromptCachePolicy,
} from '../../providers/prompt-cache-plan.js';

export const UNCACHED_WARM_PREFIX_MAX_TOKENS = 50_000;
const MAX_WARM_CONTEXTS = 64;

export interface WarmTurnContext {
  conversationId: string;
  transcriptId: string;
  runId: string;
  model: Model<Api>;
  modelRef: string;
  systemPrompt: string;
  tools: Tool[];
  /** Exact non-system messages sent on the last main-turn request, followed by the final AssistantMessage. */
  messages: Message[];
  estimatedContextTokens: number;
  promptCachePolicy: PromptCachePolicy;
  mainReasoning?: ThinkingLevel;
  sessionId?: string;
  capturedAtMs: number;
}

const warmContexts = new Map<string, WarmTurnContext>();

export function recordWarmTurnContext(ctx: WarmTurnContext): void {
  warmContexts.delete(ctx.conversationId);
  warmContexts.set(ctx.conversationId, ctx);
  while (warmContexts.size > MAX_WARM_CONTEXTS) {
    const oldestKey = warmContexts.keys().next().value;
    if (!oldestKey || oldestKey === ctx.conversationId) break;
    warmContexts.delete(oldestKey);
  }
}

export function getWarmTurnContext(
  conversationId: string,
  transcriptId: string,
  runId: string,
): WarmTurnContext | undefined {
  const entry = warmContexts.get(conversationId);
  if (!entry) return undefined;
  if (entry.transcriptId !== transcriptId || entry.runId !== runId) return undefined;
  return entry;
}

export function clearWarmTurnContext(conversationId: string): void {
  warmContexts.delete(conversationId);
}

export function clearAllWarmTurnContexts(): void {
  warmContexts.clear();
}

export function supportsPromptCacheForWarmReplay(
  model: Model<Api>,
  policy: PromptCachePolicy,
): boolean {
  if (policy.mode === 'off') return false;
  if (resolvePromptCacheProviderMode(model, policy) !== 'none') return true;
  if (model.provider === 'xopc-cloud') return true;
  if (model.api === 'openai-codex-responses') return true;
  return (model.cost?.cacheRead ?? 0) > 0;
}

export function canReuseWarmTurnContext(
  warm: WarmTurnContext,
  maxUncachedTokens = UNCACHED_WARM_PREFIX_MAX_TOKENS,
): boolean {
  if (supportsPromptCacheForWarmReplay(warm.model, warm.promptCachePolicy)) {
    return true;
  }
  return warm.estimatedContextTokens <= maxUncachedTokens;
}
