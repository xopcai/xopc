import { Agent, type AgentMessage, type ThinkingLevel } from '@earendil-works/pi-agent-core';
import type { Api, Model } from '@earendil-works/pi-ai';

import { resolveProviderApiKeySync } from '../auth/sync-provider-auth.js';
import { resolveModelIntentRef, resolveModelRouteForRole } from '../config/agent-model-intents.js';
import type { Config } from '../config/schema.js';
import { getApiKeySync, resolveModel } from '../providers/index.js';
import { createExtensionAwareStreamFn } from '../providers/extension-stream-bridge.js';
import { isLoopbackModel } from '../providers/local-model.js';
import { withModelUsageOrigin } from '../providers/model-usage.js';
import { trackAiUsageStream } from '../usage/recorder.js';
import { extractTextContent } from '../agent/context/workspace.js';
import { readAgentMessageContent } from '../agent/compaction/agent-message-access.js';
import { runAgentTurnWithTimeout } from '../agent/orchestration/run-agent-turn-with-timeout.js';
import { createLogger } from '../utils/logger.js';

const log = createLogger('MemoryStore:LLM');

export function resolveMemoryModel(config: Config | undefined, agentId: string): Model<Api> | null {
  if (!config) return null;
  const processingPolicy = config.userContext.userModel.processingPolicy ?? 'remote_allowed';
  const candidates: string[] = [];
  const understandingRef = resolveModelIntentRef(config, agentId, 'understanding');
  if (understandingRef) candidates.push(understandingRef);
  try {
    const bgRoute = resolveModelRouteForRole(config, agentId, 'background');
    if (bgRoute.primary) candidates.push(bgRoute.primary);
  } catch {
    // Ignore unresolved role
  }
  try {
    const understandingRoute = resolveModelRouteForRole(config, agentId, 'understanding');
    if (understandingRoute.primary) candidates.push(understandingRoute.primary);
  } catch {
    // Ignore unresolved role
  }

  for (const ref of candidates) {
    try {
      const model = resolveModel(ref);
      if (processingPolicy === 'local_only' && !isLoopbackModel(model.baseUrl)) continue;
      const key = getApiKeySync(model.provider) ?? resolveProviderApiKeySync(model.provider);
      if (!key && !isLoopbackModel(model.baseUrl)) continue;
      return model;
    } catch {
      continue;
    }
  }
  return null;
}

function extractLastAssistantText(agent: Agent): string {
  for (let i = agent.state.messages.length - 1; i >= 0; i -= 1) {
    const msg = agent.state.messages[i] as AgentMessage;
    if (msg.role !== 'assistant') continue;
    const content = readAgentMessageContent(msg);
    if (typeof content === 'string') return content;
    if (Array.isArray(content)) return extractTextContent(content as Array<{ type: string; text?: string }>);
  }
  return '';
}

export function extractJsonObject<T>(raw: string): T | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = (fenced ? fenced[1] : trimmed).trim();
  const start = candidate.indexOf('{');
  const end = candidate.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(candidate.slice(start, end + 1)) as T;
  } catch {
    return null;
  }
}

export async function runMemoryJsonCompletion<T>(input: {
  config: Config | undefined;
  agentId: string;
  operation: string;
  systemPrompt: string;
  userPrompt: string;
  timeoutMs?: number;
  modelOverride?: Model<Api>;
}): Promise<T | null> {
  const model = input.modelOverride ?? resolveMemoryModel(input.config, input.agentId);
  if (!model) return null;

  const providerStreamFn = createExtensionAwareStreamFn();
  const agent = new Agent({
    initialState: {
      systemPrompt: input.systemPrompt,
      model,
      thinkingLevel: 'off' as ThinkingLevel,
      tools: [],
      messages: [],
    },
    streamFn: (m, ctx, opts) => trackAiUsageStream(m, {
      operation: input.operation,
      agentId: input.agentId,
    }, () => providerStreamFn(m, ctx, opts)),
    getApiKey: async (provider) => getApiKeySync(provider) ?? resolveProviderApiKeySync(provider),
  });

  try {
    await withModelUsageOrigin('background', () =>
      runAgentTurnWithTimeout(
        agent,
        () => agent.prompt(input.userPrompt),
        input.timeoutMs ?? 45_000,
      ),
    );
    const text = extractLastAssistantText(agent);
    return extractJsonObject<T>(text);
  } catch (err) {
    log.warn({ err, operation: input.operation }, 'Memory LLM JSON completion failed');
    return null;
  }
}
