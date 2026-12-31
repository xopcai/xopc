import {
  getSupportedThinkingLevels,
  type Api,
  type AssistantMessage,
  type Context,
  type Message,
  type Model,
  type SimpleStreamOptions,
} from '@earendil-works/pi-ai';

import { splitPromptCacheBoundary } from '../../agent/prompt/cache-boundary.js';
import { resolveModel } from '../../providers/index.js';
import { completeWithResolvedCredentials } from '../../providers/model-call.js';
import { digestCacheText } from '../../providers/prompt-cache-fingerprint.js';
import {
  preparePromptCacheContext,
  withPromptCachePayloadTransform,
} from '../../providers/prompt-cache-payload.js';
import { createLogger } from '../../utils/logger.js';
import type { SuggestionSnapshot, SuggestionTurnOutcome } from './snapshot.js';
import type { WarmTurnContext } from './warm-context.js';

const log = createLogger('NextTurnSuggestion');

export const NEXT_TURN_SUGGESTION_MAX_TOKENS = 512;
export const NEXT_TURN_SUGGESTION_MAX_CHARS = 300;
export const NEXT_TURN_NONE_SENTINEL = '<none/>';

export const NEXT_TURN_PREDICTION_USER_PROMPT = `[Next-turn input prediction — do not reply as the assistant and do not call tools.]
Predict the single most likely next message the user would send to continue this conversation, in the user's language and style.
Output only the raw message text itself, with no quotes or explanation.
If the conversation is naturally complete, waiting on a user decision, or there is no clear next message, output exactly: ${NEXT_TURN_NONE_SENTINEL}`;

export const NEXT_TURN_SUGGESTION_FALLBACK_SYSTEM_PROMPT = `Predict the single most likely next message the user would send to continue this conversation, in the user's language and style.
Output only the raw message text itself, with no quotes or explanation.
If the conversation is naturally complete, waiting on a user decision, or there is no clear next message, output exactly: ${NEXT_TURN_NONE_SENTINEL}`;

const FALLBACK_TRAILING_PROMPT = `Predict the user's next message based on the conversation above. Output only the raw message text, or ${NEXT_TURN_NONE_SENTINEL} if none.`;

export interface GenerateNextTurnSuggestionOptions {
  warmContext?: WarmTurnContext;
}

function stripOuterQuotes(text: string): string {
  if (text.length < 2) return text;
  const pairs: ReadonlyArray<[string, string]> = [
    ['"', '"'],
    ["'", "'"],
    ['“', '”'],
    ['「', '」'],
    ['`', '`'],
  ];
  for (const [open, close] of pairs) {
    if (text.startsWith(open) && text.endsWith(close)) {
      const inner = text.slice(open.length, text.length - close.length).trim();
      if (inner.length > 0 && !inner.includes(open) && !inner.includes(close)) {
        return inner;
      }
    }
  }
  return text;
}

function isNoneSentinel(text: string): boolean {
  return /^<\s*none\s*\/?\s*>$/iu.test(text);
}

function parsePredictionOutcome(raw: string): { kind: 'ready'; text: string } | { kind: 'abstained' } | { kind: 'invalid' } {
  const cleaned = stripOuterQuotes(raw.trim());
  if (!cleaned || isNoneSentinel(cleaned)) return { kind: 'abstained' };
  if (/[\r\n]/u.test(cleaned)) return { kind: 'invalid' };
  if (cleaned.length > NEXT_TURN_SUGGESTION_MAX_CHARS) return { kind: 'invalid' };
  return { kind: 'ready', text: cleaned };
}

export function parsePrediction(raw: string): string | null {
  const outcome = parsePredictionOutcome(raw);
  return outcome.kind === 'ready' ? outcome.text : null;
}

function resolvePredictionReasoning(model: Model<Api>): SimpleStreamOptions['reasoning'] {
  // Prefer thinking off for speed and low cost; for reasoning-only models that forbid `off`,
  // cap at the lowest supported level so the provider does not default to medium/high reasoning.
  if (!model.reasoning) return undefined;
  const supported = getSupportedThinkingLevels(model);
  if (supported.includes('off')) return undefined;
  if (supported.includes('minimal')) return 'minimal';
  if (supported.includes('low')) return 'low';
  return undefined;
}

function formatOutcomeNote(outcome: SuggestionTurnOutcome | undefined): string {
  if (!outcome) return '';
  const parts: string[] = [];
  if (outcome.status !== 'succeeded') parts.push(`status: ${outcome.status}`);
  if (outcome.changedFileCount) parts.push(`changed files: ${outcome.changedFileCount}`);
  if (outcome.passedCheckCount) parts.push(`passed checks: ${outcome.passedCheckCount}`);
  if (outcome.failedChecks?.length) parts.push(`failed checks: ${outcome.failedChecks.join('; ')}`);
  return parts.length > 0 ? `\n\nLatest turn outcome: ${parts.join(', ')}.` : '';
}

function buildFallbackContext(snapshot: SuggestionSnapshot): Context {
  const now = Date.now();
  const baseTimestamp = now - (snapshot.messages.length + 1);
  const messages: Message[] = snapshot.messages.map((item, idx) => {
    const timestamp = baseTimestamp + idx;
    if (item.role === 'user') {
      return { role: 'user', content: item.text, timestamp };
    }
    return {
      role: 'assistant',
      content: [{ type: 'text', text: item.text }],
      api: 'openai-completions',
      provider: 'xopc',
      model: 'history',
      usage: {
        input: 0,
        output: 0,
        cacheRead: 0,
        cacheWrite: 0,
        totalTokens: 0,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      },
      stopReason: 'stop',
      timestamp,
    } satisfies AssistantMessage;
  });

  messages.push({
    role: 'user',
    content: `${FALLBACK_TRAILING_PROMPT}${formatOutcomeNote(snapshot.latestTurnOutcome)}`,
    timestamp: now,
  });

  return {
    systemPrompt: NEXT_TURN_SUGGESTION_FALLBACK_SYSTEM_PROMPT,
    messages,
  };
}

function buildWarmPrefixRequest(
  warm: WarmTurnContext,
  signal: AbortSignal,
): { model: Model<Api>; context: Context; options: SimpleStreamOptions } {
  const promptContext = {
    systemPrompt: warm.systemPrompt,
    tools: warm.tools,
  };
  const prepared = preparePromptCacheContext(warm.model, promptContext, warm.promptCachePolicy);
  const reasoning = resolvePredictionReasoning(warm.model);

  let headers: Record<string, string> | undefined;
  if (warm.model.provider === 'xopc-cloud') {
    const split = splitPromptCacheBoundary(warm.systemPrompt);
    const cacheEnabled = warm.promptCachePolicy.mode !== 'off';
    const affinity = digestCacheText(warm.transcriptId);
    headers = {
      'x-xopc-prompt-cache': cacheEnabled ? warm.promptCachePolicy.lifetime : 'off',
      ...(cacheEnabled ? { 'x-xopc-prompt-affinity': affinity } : {}),
      ...(cacheEnabled && split?.stablePrefix && split.dynamicSuffix ? {
        'x-xopc-prompt-prefix': `${split.stablePrefix.length}.${digestCacheText(split.stablePrefix)}`,
      } : {}),
    };
  }

  const baseOptions: SimpleStreamOptions = {
    signal,
    maxTokens: NEXT_TURN_SUGGESTION_MAX_TOKENS,
    disableContinuation: true,
    ...(warm.sessionId ? { sessionId: warm.sessionId } : {}),
    ...(reasoning !== undefined ? { reasoning } : {}),
    ...(headers ? { headers } : {}),
  };

  const options = withPromptCachePayloadTransform(
    warm.model,
    promptContext,
    baseOptions,
    warm.promptCachePolicy,
    warm.mainReasoning,
  );

  const context: Context = {
    systemPrompt: prepared.systemPrompt,
    ...(warm.tools.length > 0 ? { tools: warm.tools } : {}),
    messages: [
      ...warm.messages,
      {
        role: 'user',
        content: NEXT_TURN_PREDICTION_USER_PROMPT,
        timestamp: Date.now(),
      },
    ],
  };

  return { model: warm.model, context, options };
}

export async function generateNextTurnSuggestion(
  snapshot: SuggestionSnapshot,
  modelRef: string,
  signal: AbortSignal,
  options?: GenerateNextTurnSuggestionOptions,
): Promise<string | null> {
  const warm = options?.warmContext;
  const mode = warm ? 'warm_prefix' : 'fallback_turns';
  const request = warm
    ? buildWarmPrefixRequest(warm, signal)
    : (() => {
        const model = resolveModel(modelRef);
        const reasoning = resolvePredictionReasoning(model);
        return {
          model,
          context: buildFallbackContext(snapshot),
          options: {
            signal,
            maxTokens: NEXT_TURN_SUGGESTION_MAX_TOKENS,
            disableContinuation: true,
            ...(reasoning !== undefined ? { reasoning } : {}),
          } satisfies SimpleStreamOptions,
        };
      })();

  const response = await completeWithResolvedCredentials(
    request.model,
    request.context,
    request.options,
    undefined,
    {
      operation: 'chat.next_turn_suggestion',
      conversationId: snapshot.conversationId,
      agentId: snapshot.agentId,
      runId: snapshot.sourceRunId,
      trigger: 'system',
      metadataOnly: true,
    },
  );

  if (response.stopReason !== 'stop') {
    log.debug({
      conversationId: snapshot.conversationId,
      sourceRunId: snapshot.sourceRunId,
      modelRef,
      mode,
      stopReason: response.stopReason,
      outputTokens: response.usage?.output,
      reasoningTokens: response.usage?.reasoning,
      cacheReadTokens: response.usage?.cacheRead,
      phase: 'generate',
    }, `Next-turn prediction stopped early: ${response.stopReason}`);
    return null;
  }

  // Zero tool side effects: if the model attempted a tool call on a warm prefix replay, drop it.
  if (response.content.some(block => block.type === 'toolCall')) {
    log.debug({
      conversationId: snapshot.conversationId,
      sourceRunId: snapshot.sourceRunId,
      modelRef,
      mode,
      cacheReadTokens: response.usage?.cacheRead,
      phase: 'parse',
    }, 'Next-turn prediction omitted: model emitted tool call');
    return null;
  }

  const raw = response.content.flatMap(block => block.type === 'text' ? [block.text] : []).join('');
  const outcome = parsePredictionOutcome(raw);
  if (outcome.kind !== 'ready') {
    log.debug({
      conversationId: snapshot.conversationId,
      sourceRunId: snapshot.sourceRunId,
      modelRef,
      mode,
      outcome: outcome.kind,
      outputTokens: response.usage?.output,
      reasoningTokens: response.usage?.reasoning,
      cacheReadTokens: response.usage?.cacheRead,
      phase: 'parse',
    }, `Next-turn prediction omitted: ${outcome.kind}`);
    return null;
  }
  return outcome.text;
}
