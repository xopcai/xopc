import type { Agent, AgentMessage, ThinkingLevel } from '@earendil-works/pi-agent-core';
import {
  createAssistantMessageEventStream,
  getCurrentSystemPrompt,
  getCurrentTools,
  type Api,
  type AssistantMessage,
  type Message,
  type Model,
  type Tool,
} from '@earendil-works/pi-ai';

import { foldOlderBrowserObservations } from '../../browser/observation/fold-history.js';
import {
  originalReadAuthorizationNotice,
  projectForgottenHistoryMessages,
  projectSuppressedMemoryBlocks,
} from '../../memory-store/learning/forgotten-history.js';
import { recordTraceLatency } from '../../observability/runtime.js';
import { buildGenerationDebugAttributes } from '../../observability/workbench-capture.js';
import { isPromptCacheExpired } from '../../providers/prompt-cache-lifecycle.js';
import {
  buildPromptCacheSnapshot,
  observePromptCacheSnapshot,
} from '../../providers/prompt-cache-observability.js';
import type { PromptCachePolicy } from '../../providers/prompt-cache-plan.js';
import { isXopcDatabaseOpen } from '../../storage/sqlite/index.js';
import { getSessionMetadata } from '../../storage/sqlite/session-repository.js';
import { continuesAfterTool, trackAiUsageStream } from '../../usage/recorder.js';
import type { ContextualLogger } from '../../utils/logger.js';
import type { ScopedInstructionReader } from '../../brain/context-source.js';
import { getActiveTranscriptUserText } from '../inbound/attachment-pipeline.js';
import type { ResolvedCompactionPolicy } from '../compaction/compaction-policy.js';
import { projectContextForModel } from '../compaction/context-budget.js';
import { assessContext } from '../compaction/context-recovery.js';
import { projectUnchangedBrowserReads } from '../compaction/repeated-read-projection.js';
import { detectToolLoops, type RecentToolCall } from '../orchestration/loop-guard.js';
import { projectSourceContextsForLlm } from '../source-context/source-context-projection.js';
import { tryApplySessionTranscriptHygiene } from '../transcript/transcript-hygiene.js';
import { projectUnavailableHistoricalTools } from '../transcript/unavailable-tool-projection.js';
import { projectTurnContextForLlm } from '../turn-context/index.js';
import type { ModelThinkingValue } from '@xopcai/gateway-contract';
import { guardStreamAgainstRepeatedOutput } from './repeated-output-guard.js';
import type { RunXopcEmbeddedTurnParams } from './types.js';

const LOG_PREVIEW_MAX_CHARS = 300;

function truncateForLog(value: string, maxChars = LOG_PREVIEW_MAX_CHARS): string {
  return value.length > maxChars ? `${value.slice(0, maxChars)}…` : value;
}

function extractTextFromContent(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .filter((block): block is { type: string; text: string } => {
      return !!block && typeof block === 'object' && (block as { type?: string }).type === 'text';
    })
    .map((block) => block.text)
    .join('');
}

export function extractRecentToolCalls(messages: readonly { role?: string; content?: unknown }[]): RecentToolCall[] {
  const lastUser = messages.findLastIndex(message => message.role === 'user');
  messages = messages.slice(Math.max(0, lastUser));
  const resultByToolCallId = new Map<string, string>();
  const revisionByToolCallId = new Map<string, string>();
  for (const message of messages) {
    if (message.role !== 'toolResult') continue;
    const toolCallId = (message as { toolCallId?: unknown }).toolCallId;
    if (typeof toolCallId !== 'string' || !toolCallId) continue;
    resultByToolCallId.set(toolCallId, extractTextFromContent(message.content));
    const revision = (message as { details?: { workspaceRevision?: unknown } }).details?.workspaceRevision;
    if (typeof revision === 'string') revisionByToolCallId.set(toolCallId, revision);
  }

  const calls: RecentToolCall[] = [];
  for (const message of messages) {
    if (message.role !== 'assistant' || !Array.isArray(message.content)) continue;
    for (const block of message.content) {
      if (block && typeof block === 'object' && (block as { type?: string }).type === 'toolCall') {
        const toolCall = block as { id?: string; name: string; arguments: unknown };
        calls.push({
          name: toolCall.name,
          params: toolCall.arguments,
          ...(toolCall.id && revisionByToolCallId.has(toolCall.id) ? { revision: revisionByToolCallId.get(toolCall.id) } : {}),
          ...(toolCall.id && resultByToolCallId.has(toolCall.id)
            ? { resultPreview: resultByToolCallId.get(toolCall.id) }
            : {}),
        });
      }
    }
  }
  return calls.slice(-12);
}

function getLastUserMessagePreview(messages: readonly { role?: string; content?: unknown }[]): string | undefined {
  for (let messageIndex = messages.length - 1; messageIndex >= 0; messageIndex--) {
    const message = messages[messageIndex];
    if (message?.role !== 'user') continue;
    const text = extractTextFromContent(message.content).trim();
    return text ? truncateForLog(text) : undefined;
  }
  return undefined;
}

export function createContextErrorStream(model: Model<Api>, errorMessage: string) {
  const stream = createAssistantMessageEventStream();
  const error: AssistantMessage = {
    role: 'assistant',
    content: [],
    api: model.api,
    provider: model.provider,
    model: model.id,
    usage: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason: 'error',
    errorMessage,
    timestamp: Date.now(),
  };
  stream.push({ type: 'error', reason: 'error', error });
  stream.end(error);
  return stream;
}

export interface TurnLatencyTracker {
  preparationStartedAt: number;
  preparationTimings: Record<string, number>;
  firstModelRequestAt?: number;
  currentModelRequestAt?: number;
  modelRequestNumber: number;
  latencyModelRef?: string;
  latencyReasoning?: string;
}

export interface TurnThinkingOverrideState {
  next?: ModelThinkingValue;
  lastUsed?: ModelThinkingValue;
}

export interface PreparedTurnRequestSnapshot {
  model: Model<Api>;
  systemPrompt: string;
  tools: Tool[];
  messages: Message[];
  estimatedContextTokens: number;
  reasoning?: ThinkingLevel;
  sessionId?: string;
}

export interface TurnStreamPreflightDeps {
  agent: Agent;
  providerStreamFn: Agent['streamFunction'];
  conversationId: string;
  runId: string;
  workspaceDir: string;
  userMessage: AgentMessage;
  reused: boolean;
  instructions: ScopedInstructionReader;
  sessionMetadata?: { agentId?: string; projectId?: string };
  promptCachePolicy: PromptCachePolicy;
  compactionPolicy: ResolvedCompactionPolicy;
  turnContextBlock: RunXopcEmbeddedTurnParams['turnContextBlock'];
  turnPolicy: RunXopcEmbeddedTurnParams['turnPolicy'];
  /** Frozen capability tool names for the current run (active + deferred) used for read-time historical tool projection. */
  frozenToolNames?: ReadonlySet<string>;
  recoveryThinkingOverride?: TurnThinkingOverrideState;
  gatewayRunStartedMonotonic?: number;
  runAbortSignal: AbortSignal;
  latency: TurnLatencyTracker;
  log: ContextualLogger;
  onRequestPrepared?: (snapshot: PreparedTurnRequestSnapshot) => void;
}

/**
 * Wraps the provider stream function with per-request preflight projection:
 * forgotten-history filtering, browser observation folding, transcript hygiene,
 * loop detection, context budgeting, prompt-cache observability, and AI usage tracking.
 */
export function createTurnStreamPreflight(deps: TurnStreamPreflightDeps): Agent['streamFunction'] {
  const {
    agent,
    providerStreamFn,
    conversationId,
    runId,
    workspaceDir,
    userMessage,
    reused,
    instructions,
    sessionMetadata,
    promptCachePolicy,
    compactionPolicy,
    turnContextBlock,
    turnPolicy,
    frozenToolNames,
    recoveryThinkingOverride,
    gatewayRunStartedMonotonic,
    runAbortSignal,
    latency,
    log,
    onRequestPrepared,
  } = deps;

  return (streamModel, context, options) => {
    const payloadStartedAt = latency.firstModelRequestAt === undefined ? performance.now() : undefined;
    instructions.acknowledge();
    const memoryMetadata = sessionMetadata ?? (isXopcDatabaseOpen() ? getSessionMetadata(conversationId) : undefined);
    const historyContext = {
      conversationId,
      agentId: memoryMetadata?.agentId ?? '',
      workspaceId: workspaceDir,
      projectId: memoryMetadata?.projectId,
    };
    const activeUserText = getActiveTranscriptUserText(conversationId)
      ?? (typeof userMessage === 'string' ? userMessage : '');
    const sourceMessages = projectForgottenHistoryMessages([...context.messages], historyContext, activeUserText)
      .map(message => message.role !== 'system' ? message : {
        ...message,
        ...(typeof message.content === 'string' ? { content: projectSuppressedMemoryBlocks(message.content, historyContext) } : {}),
        ...(message.sections ? {
          sections: Object.fromEntries(Object.entries(message.sections).map(([key, value]) =>
            [key, value === null ? null : projectSuppressedMemoryBlocks(value, historyContext)])),
        } : {}),
      });
    const preservePrefix = promptCachePolicy.mode !== 'off';
    // Project using host tool-call ids before provider hygiene rewrites them.
    const projectedMessages = foldOlderBrowserObservations(
      projectTurnContextForLlm(projectSourceContextsForLlm(sourceMessages), turnContextBlock),
      1, 3, preservePrefix,
    );
    const availableToolSet = (() => {
      if (!frozenToolNames || frozenToolNames.size === 0) return undefined;
      const merged = new Set(frozenToolNames);
      for (const tool of getCurrentTools(sourceMessages)) {
        if (tool?.name) merged.add(tool.name);
      }
      return merged;
    })();
    const toolAlignedMessages = availableToolSet
      ? projectUnavailableHistoricalTools(projectedMessages, availableToolSet)
      : projectedMessages;
    const hygienicMessages = tryApplySessionTranscriptHygiene(toolAlignedMessages, streamModel) as typeof sourceMessages;
    const recentToolCalls = extractRecentToolCalls(agent.state.messages);
    const loopGuard = detectToolLoops(recentToolCalls);
    if (loopGuard.stalledStreak >= 2 && loopGuard.toolName) {
      turnPolicy?.onToolLoopDetected?.({
        toolName: loopGuard.toolName,
        streak: loopGuard.stalledStreak,
        alternating: loopGuard.alternating,
      });
    }

    let effectiveContext: typeof context = { ...context, messages: hygienicMessages };
    const readAuthorization = originalReadAuthorizationNotice(historyContext, activeUserText);
    if (readAuthorization) {
      effectiveContext = {
        ...effectiveContext,
        messages: [...effectiveContext.messages, {
          role: 'system' as const,
          content: '',
          sections: { 'xopc.original-read-authorization': readAuthorization },
          timestamp: 0,
        }],
      };
    }
    if (loopGuard.injection) {
      effectiveContext = {
        ...effectiveContext,
        messages: [...effectiveContext.messages, {
          role: 'user' as const,
          content: loopGuard.injection,
          timestamp: Date.now(),
        }],
      };
    }

    let effectiveSystemPrompt = getCurrentSystemPrompt(effectiveContext.messages);
    let effectiveTools = getCurrentTools(effectiveContext.messages);

    const contextProjectionReason = isPromptCacheExpired(conversationId, streamModel, promptCachePolicy)
      ? 'cache_expired' as const
      : 'normal' as const;
    const projection = projectContextForModel({
      messages: effectiveContext.messages as AgentMessage[],
      contextWindow: streamModel.contextWindow ?? 128_000,
      systemPrompt: effectiveSystemPrompt,
      tools: effectiveTools,
      reserveTokens: compactionPolicy.reserveTokens,
      minToolResultKeepChars: compactionPolicy.minToolResultKeepChars,
      canCompact: false,
      reason: contextProjectionReason,
    });
    if (projection.prunedToolResults > 0 || projection.prunedImages > 0) {
      effectiveContext = {
        ...effectiveContext,
        messages: projection.messages as typeof effectiveContext.messages,
      };
      effectiveSystemPrompt = getCurrentSystemPrompt(effectiveContext.messages);
      effectiveTools = getCurrentTools(effectiveContext.messages);
      log.warn(
        {
          conversationId,
          runId,
          prunedToolResults: projection.prunedToolResults,
          prunedImages: projection.prunedImages,
          estimatedTokens: projection.evaluation.estimatedTokens,
          hardLimitTokens: projection.evaluation.hardLimitTokens,
        },
        'Projected a smaller provider context',
      );
    }

    const assessed = assessContext({
      messages: effectiveContext.messages as AgentMessage[],
      contextWindow: streamModel.contextWindow ?? 128_000,
      systemPrompt: effectiveSystemPrompt,
      tools: effectiveTools,
      reserveTokens: compactionPolicy.reserveTokens,
      minToolResultKeepChars: compactionPolicy.minToolResultKeepChars,
    }, compactionPolicy.maxActiveTranscriptBytes, messages =>
      projectUnchangedBrowserReads(messages, preservePrefix));
    if (!assessed.fits) {
      const errorMessage = `Context budget exceeded before provider request (${assessed.evaluation.estimatedTokens}/${assessed.evaluation.hardLimitTokens} tokens)`;
      log.error({
        conversationId,
        runId,
        phase: 'provider_preflight',
        estimatedTokens: assessed.evaluation.estimatedTokens,
        hardLimitTokens: assessed.evaluation.hardLimitTokens,
      }, errorMessage);
      return createContextErrorStream(streamModel, errorMessage);
    }
    effectiveContext = { ...effectiveContext, messages: assessed.messages as typeof effectiveContext.messages };
    effectiveSystemPrompt = getCurrentSystemPrompt(effectiveContext.messages);
    effectiveTools = getCurrentTools(effectiveContext.messages);

    const modelRequestStop = turnPolicy?.beforeModelRequest?.(options?.signal ?? runAbortSignal);
    if (modelRequestStop) return createContextErrorStream(streamModel, modelRequestStop);

    const consumedThinkingOverride = recoveryThinkingOverride?.next;
    if (consumedThinkingOverride !== undefined && recoveryThinkingOverride) {
      recoveryThinkingOverride.next = undefined;
      recoveryThinkingOverride.lastUsed = consumedThinkingOverride;
    }
    const effectiveOptions = consumedThinkingOverride !== undefined
      ? {
          ...options,
          reasoning: consumedThinkingOverride === 'off' ? undefined : consumedThinkingOverride,
        }
      : { ...options };

    const promptCacheSnapshot = buildPromptCacheSnapshot({
      model: streamModel,
      systemPrompt: effectiveSystemPrompt,
      tools: effectiveTools,
      reasoning: effectiveOptions?.reasoning,
    });
    const promptCacheChanges = observePromptCacheSnapshot(conversationId, promptCacheSnapshot);

    const recordedContext = effectiveContext;
    log.debug(
      {
        conversationId,
        runId,
        reusedRunner: reused,
        modelRef: `${streamModel.provider}/${streamModel.id}`,
        systemPromptLength: effectiveSystemPrompt.length,
        messageCount: effectiveContext.messages.filter(message => message.role !== 'system').length,
        transcriptRepaired: hygienicMessages !== sourceMessages,
        toolCount: effectiveTools.length,
        toolSchemaChars: JSON.stringify(effectiveTools).length,
        estimatedContextTokens: assessed.evaluation.estimatedTokens,
        lastUserMessagePreview: getLastUserMessagePreview(effectiveContext.messages),
        loopWarningInjected: !!loopGuard.injection,
        promptCache: promptCacheSnapshot,
        promptCacheChanges,
        ...(process.env.XOPC_LOG_LLM_PAYLOAD === 'true'
          ? {
              effectiveContext: {
                systemPrompt: effectiveSystemPrompt,
                messages: recordedContext.messages.filter(message => message.role !== 'system'),
                tools: effectiveTools,
              },
            }
          : {}),
      },
      'Sending messages to AI',
    );
    latency.currentModelRequestAt = performance.now();
    latency.modelRequestNumber += 1;
    latency.latencyModelRef = `${streamModel.provider}/${streamModel.id}`;
    latency.latencyReasoning = effectiveOptions?.reasoning;
    if (latency.firstModelRequestAt === undefined) {
      latency.firstModelRequestAt = latency.currentModelRequestAt;
      const gatewayTiming: Record<string, number> = gatewayRunStartedMonotonic === undefined ? {} : {
        gatewayRunToFirstModelRequestMs: latency.firstModelRequestAt - gatewayRunStartedMonotonic,
      };
      if (payloadStartedAt !== undefined) {
        latency.preparationTimings.modelPayloadPreparationMs = latency.firstModelRequestAt - payloadStartedAt;
      }
      recordTraceLatency({
        embeddedPreparationMs: latency.firstModelRequestAt - latency.preparationStartedAt,
        ...gatewayTiming,
        ...latency.preparationTimings,
      });
      log.info({
        conversationId,
        runId,
        modelRef: latency.latencyModelRef,
        thinking: latency.latencyReasoning ?? 'off',
        phase: 'first_model_request',
        ...gatewayTiming,
        preparationMs: latency.firstModelRequestAt - latency.preparationStartedAt,
        preparationTimings: latency.preparationTimings,
        runnerReused: reused,
        messageCount: effectiveContext.messages.length,
        systemPromptLength: effectiveSystemPrompt.length,
        toolCount: effectiveTools.length,
        toolSchemaChars: JSON.stringify(effectiveTools).length,
        estimatedContextTokens: assessed.evaluation.estimatedTokens,
      }, 'Embedded first model request ready');
    }
    const sanitizedRequestOptions: Record<string, unknown> = {};
    if (effectiveOptions) {
      for (const key of ['reasoning', 'temperature', 'maxTokens', 'cacheRetention', 'transport', 'thinkingBudgets'] as const) {
        const val = (effectiveOptions as Record<string, unknown>)[key];
        if (val !== undefined) sanitizedRequestOptions[key] = val;
      }
    }
    const debugAttributes = buildGenerationDebugAttributes({
      stepIndex: latency.modelRequestNumber,
      modelRef: `${streamModel.provider}/${streamModel.id}`,
      reasoning: effectiveOptions?.reasoning,
      systemPrompt: effectiveSystemPrompt,
      tools: effectiveTools,
      messages: recordedContext.messages as unknown as Record<string, unknown>[],
      contextBudget: assessed.evaluation,
      promptCacheSnapshot,
      promptCacheChanges,
      requestOptions: sanitizedRequestOptions,
      interventions: {
        prunedToolResults: projection.prunedToolResults,
        prunedImages: projection.prunedImages,
        loopWarningInjected: Boolean(loopGuard.injection),
        transcriptRepaired: hygienicMessages !== sourceMessages,
        hasReadAuthorization: Boolean(readAuthorization),
        contextProjectionReason,
      },
    });
    return trackAiUsageStream(streamModel, {
      operation: continuesAfterTool(effectiveContext.messages) ? 'agent.continue_after_tool' : 'agent.answer',
      conversationId,
      runId,
      traceId: runId,
      debugAttributes,
    }, () => {
      const upstreamSignal = effectiveOptions.signal ?? runAbortSignal;
      const streamAbort = new AbortController();
      const forwardAbort = () => streamAbort.abort(upstreamSignal.reason);
      if (upstreamSignal.aborted) {
        forwardAbort();
      } else {
        upstreamSignal.addEventListener('abort', forwardAbort, { once: true });
      }
      const detachAbort = () => upstreamSignal.removeEventListener('abort', forwardAbort);
      const wrapStream = (stream: ReturnType<typeof guardStreamAgainstRepeatedOutput>) => {
        if (!stream || typeof stream[Symbol.asyncIterator] !== 'function') {
          detachAbort();
          return stream;
        }
        const guarded = guardStreamAgainstRepeatedOutput(stream, {
          model: streamModel,
          abortController: streamAbort,
          onDetected: (match) => {
            log.warn(
              {
                conversationId,
                runId,
                modelRef: `${streamModel.provider}/${streamModel.id}`,
                channel: match.channel,
                period: match.period,
                repeats: match.repeats,
                repeatedChars: match.repeatedChars,
              },
              `Aborted model stream after detecting repetitive ${match.channel} output loop`,
            );
          },
        });
        void guarded.result().finally(detachAbort);
        return guarded;
      };
      onRequestPrepared?.({
        model: streamModel,
        systemPrompt: effectiveSystemPrompt,
        tools: [...effectiveTools],
        messages: effectiveContext.messages.filter((message): message is Message => message.role !== 'system'),
        estimatedContextTokens: assessed.evaluation.estimatedTokens,
        reasoning: effectiveOptions?.reasoning,
        sessionId: effectiveOptions?.sessionId,
      });
      const created = providerStreamFn(streamModel, effectiveContext, {
        ...effectiveOptions,
        signal: streamAbort.signal,
      });
      if (created instanceof Promise) {
        return created.then(wrapStream, (error) => {
          detachAbort();
          throw error;
        });
      }
      return wrapStream(created);
    }, {
      context: recordedContext,
      reasoning: effectiveOptions?.reasoning,
    });
  };
}
