import { getSessionInteractionPolicy, PLAN_MODE_INSTRUCTIONS } from '../session/interaction-policy.js';
import { getMcpSetupResumeInput } from '../mcp/continuation-input.js';
import type { BrowserObservation } from '@xopcai/browser-control-contract';
import { withBrowserWriteGuard } from '../../browser/runtime/write-guard.js';
import { browserAssistance, getBrowserResumeInput, isBrowserAssistanceSuspended } from '../../browser/assistance.js';
import {
  detectAssistantBarrierBlocker,
  detectAssistantTakeoverIntent,
  detectBrowserTakeoverBarrier,
  formatTakeoverNotice,
  inferTakeoverCategory,
} from '../../browser/takeover-detection.js';
import { foldOlderBrowserObservations } from '../../browser/observation/fold-history.js';
import { isNestedCodemodePolicy } from './codemode-extension.js';
import { ProviderUsageScopeError } from '../../providers/model-usage.js';
import { traceRun, traceTools, traceOperation, setTraceIdentity, recordTraceLatency } from '../../observability/runtime.js';
import { buildGenerationDebugAttributes } from '../../observability/workbench-capture.js';
import { getConnectionResumeInput, isConnectionSuspended } from '../../storage/sqlite/connection-wait-repository.js';
import {
  getActiveClarification,
  getClarificationResumeInput,
  getClarification,
  isClarificationSuspended,
} from '../../storage/sqlite/clarification-wait-repository.js';
import {
  getSecretResumeInput,
  isSecretRequestSuspended,
} from '../../storage/sqlite/secret-request-repository.js';
import { TaskConversationRepository } from '../../tasks/task-conversation-repository.js';
import { TaskRunRepository } from '../../tasks/task-run-repository.js';
import type {
  Agent,
  AgentMessage,
  AgentRequestUpdate,
  AgentTurnDecision,
} from '@earendil-works/pi-agent-core';
import {
  createAssistantMessageEventStream,
  getCurrentSystemPrompt,
  getCurrentTools,
  isRecoverableLength,
  type AssistantMessage,
  type Model,
  type Api,
} from '@earendil-works/pi-ai';

import { createLogger } from '../../utils/logger.js';
import { acquireEmbeddedRunLease, EmbeddedRunConflictError, restoreEmbeddedSteeringImages } from './runs.js';
import { ensureEmbeddedAsyncHandleWakeup } from '../async-handles/wakeup.js';
import { projectSourceContextsForLlm } from '../source-context/source-context-projection.js';
import { projectTurnContextForLlm } from '../turn-context/index.js';
import { projectRepeatedReadResults, projectUnchangedBrowserReads, retainReadProjectionDetails } from '../memory/repeated-read-projection.js';
import { subscribeEmbeddedSessionEvents, lastAssistantPlainText } from './subscribe-session.js';
import { recallAnswerCorrection } from '../context/recall-grounding.js';
import { implicitMemoryClaimCorrection } from '../context/memory-claim-grounding.js';
import type { RunXopcEmbeddedTurnParams, RunXopcEmbeddedTurnResult } from './types.js';
import {
  classifyLlmFailure,
  getAssistantTurnErrorMessage,
  isAssistantTurnAborted,
  isAssistantTurnFailed,
  maybeRetryTurnAfterTransientLlmFailure,
  recordLlmRetryOutcome,
  stripTrailingErrorAssistantMessages,
} from '../orchestration/llm-turn-retry.js';
import {
  isAgentTurnUnsettledError,
  isAgentTurnTimeoutError,
  runAgentTurnWithTimeout,
  resolveAgentTurnTimeoutMs,
} from '../orchestration/run-agent-turn-with-timeout.js';
import { resolveAgentAbortReason } from '../orchestration/run-termination.js';
import { detectToolLoops, type RecentToolCall } from '../orchestration/loop-guard.js';
import { tryApplySessionTranscriptHygiene } from '../transcript/transcript-hygiene.js';
import { restoreCurrentTurnImages } from './current-turn-images.js';
import { acquireEmbeddedSessionRunner, evictEmbeddedSessionRunner } from './session-runner.js';
import { externalPolicyContext, getXopcToolMetadata } from './tool-metadata.js';
import { allowsExecutionTool, filterExecutionTools, resolveExecutionToolPolicy } from './execution-tool-policy.js';
import { getExecutionAuthority } from '../../infra/execution-authority.js';
import { configurationCapabilityCorrection } from './configuration-capability-correction.js';
import { createSqliteTranscriptRuntime } from './transcript-runtime.js';
import { projectContextForModel } from '../memory/context-budget.js';
import { assessContext, recoverContext as recoverContextUntraced } from '../memory/context-recovery.js';
import {
  resolveCompactionModelSelection,
  resolveCompactionPolicy,
  type ResolvedCompactionPolicy,
} from '../memory/compaction-policy.js';
import { isContextOverflowError } from '../orchestration/context-overflow.js';
import {
  buildPromptCacheSnapshot,
  observePromptCacheSnapshot,
} from '../../providers/prompt-cache-observability.js';
import {
  isPromptCacheExpired,
  recordPromptCacheTouch,
} from '../../providers/prompt-cache-lifecycle.js';
import { resolvePromptCachePolicy } from '../../providers/prompt-cache-plan.js';
import { RepositoryInstructions } from '../coding/repository-instructions.js';
import { appendStablePromptSection } from '../prompt/cache-boundary.js';
import { RunVerification } from '../coding/run-verification.js';
import { projectWorkEvidence } from '../coding/projectEvidence.js';
import { withDelegationScope } from '../orchestration/delegation-scope.js';
import { runWithEmbeddedExecutionSession } from './execution-context.js';
import type { CompactionDiscardedAttempt } from '../memory/compaction.js';
import { continuesAfterTool, trackAiUsageStream } from '../../usage/recorder.js';
import { isXopcDatabaseOpen } from '../../storage/sqlite/index.js';
import { getSessionMetadata } from '../../storage/sqlite/session-repository.js';
import { findSessionInputByRunId } from '../../storage/sqlite/session-input-repository.js';
import { isNaturalVoiceDelegation, VOICE_AGENT_INSTRUCTION_TYPE } from '../../session/voice-transcript.js';
import { projectForgottenHistoryMessages, projectSuppressedMemoryBlocks, originalReadAuthorizationNotice } from '../../memory-learning/forgotten-history.js';
import { getActiveTranscriptUserText } from '../inbound/attachment-pipeline.js';
import { resolveEffectiveAgentConfigForSession } from '../../config/agent-profile.js';
import { getLocalModelThinkingValue, getModelThinking } from '../../providers/model-thinking.js';
import { NO_REPLY } from '../messaging/no-reply.js';
import { ACCEPTANCE_REPAIR_READ_TOOLS, canResumeAfterModelFailure, RECOVERY_READ_TOOLS as RESUMABLE_MISSING_READ_TOOLS } from '../orchestration/turn-recovery.js';
import { classifyToolSideEffect } from '../orchestration/tool-side-effect.js';
import {
  beginToolExecutionJournal,
  findCompletedToolJournalEntry,
  settleToolExecutionJournal,
} from '../../storage/sqlite/tool-execution-journal-repository.js';
import { readWorkspaceRevision } from '../coding/workspace-revision.js';
import { withCloudCreditBudget, reportCloudCreditError, isCloudCreditBudgetExhausted, cloudCreditBudgetStopMessage } from '../../providers/xopc-cloud-credit-budget.js';

const log = createLogger('EmbeddedRun');
const LOG_PREVIEW_MAX_CHARS = 300;

function truncateForLog(value: string, maxChars = LOG_PREVIEW_MAX_CHARS): string {
  return value.length > maxChars ? `${value.slice(0, maxChars)}…` : value;
}

function extractTextFromContent(content: unknown): string {
  if (typeof content === 'string') {
    return content;
  }
  if (!Array.isArray(content)) {
    return '';
  }
  return content
    .filter((block): block is { type: string; text: string } => {
      return !!block && typeof block === 'object' && (block as { type?: string }).type === 'text';
    })
    .map((block) => block.text)
    .join('');
}

function extractRecentToolCalls(messages: readonly { role?: string; content?: unknown }[]): RecentToolCall[] {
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
    if (message?.role !== 'user') {
      continue;
    }
    const text = extractTextFromContent(message.content).trim();
    return text ? truncateForLog(text) : undefined;
  }
  return undefined;
}

function requireEmbeddedModel(model: Model<Api> | undefined, modelRef: string): Model<Api> {
  if (!model?.id || !model?.provider) {
    throw new Error(`Invalid model for embedded run: ${modelRef}`);
  }
  return model;
}

function userMessageToPromptText(message: AgentMessage): string {
  const content = (message as { content?: unknown }).content;
  if (typeof content === 'string') {
    return content;
  }
  if (Array.isArray(content)) {
    return content
      .filter((block): block is { type: 'text'; text: string } => {
        return !!block && typeof block === 'object' && (block as { type?: string }).type === 'text';
      })
      .map((block) => block.text)
      .join('');
  }
  return '';
}

function lastAssistantMessage(messages: readonly AgentMessage[]): AssistantMessage | undefined {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message?.role === 'assistant') return message as AssistantMessage;
  }
  return undefined;
}

function discardedAttempt(message: AssistantMessage): CompactionDiscardedAttempt {
  return {
    assistantTimestamp: message.timestamp,
    provider: message.provider,
    model: message.model,
    toolCallIds: message.content.flatMap(block => block.type === 'toolCall' ? [block.id] : []),
  };
}

function isRecoverableLengthForModel(message: AssistantMessage, model: Model<Api>): boolean {
  return message.provider === model.provider
    && message.model === model.id
    && isRecoverableLength(message, model.maxTokens ?? 0);
}

function withRecoveredMessages(
  current: readonly AgentMessage[],
  recovered: readonly AgentMessage[],
): AgentMessage[] {
  return [
    ...current.filter(message => message.role === 'system'),
    ...recovered.filter(message => message.role !== 'system'),
  ];
}

function createContextErrorStream(model: Model<Api>, errorMessage: string) {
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

async function recoverRunContext(params: {
  agent: Agent;
  model: Model<Api>;
  conversationId: string;
  transcriptRuntime: NonNullable<RunXopcEmbeddedTurnParams['transcriptRuntime']>;
  abortSignal?: AbortSignal;
  onEvent?: RunXopcEmbeddedTurnParams['onEvent'];
  policy: ResolvedCompactionPolicy;
  systemPrompt: string;
  providerRejected?: boolean;
  discardedAttempt?: CompactionDiscardedAttempt;
}): Promise<Awaited<ReturnType<typeof recoverContext>>> {
  let started = false;
  const { summaryModel, fallbackModels } = resolveCompactionModelSelection({
    policy: params.policy,
    conversationId: params.conversationId,
    activeModel: params.model,
  });
  try {
    const recovered = await recoverContext({
      conversationId: params.conversationId,
      transcript: params.transcriptRuntime,
      policy: params.policy,
      budget: {
        contextWindow: params.model.contextWindow ?? 128_000,
        systemPrompt: params.systemPrompt,
        tools: params.agent.state.tools,
        reserveTokens: params.policy.reserveTokens,
        triggerThreshold: params.policy.triggerThreshold,
        minToolResultKeepChars: params.policy.minToolResultKeepChars,
      },
      summaryModel,
      fallbackModels,
      signal: params.abortSignal,
      providerRejected: params.providerRejected,
      forceOnTrigger: true,
      preserveLastUser: params.providerRejected,
      discardedAttempt: params.discardedAttempt,
      onCompactionStart: () => {
        if (started) return;
        started = true;
        params.onEvent?.({ type: 'compaction', status: 'started' });
      },
    });
    if (recovered.status === 'compacted') {
      params.onEvent?.({ type: 'compaction', status: 'completed',
        tokensBefore: recovered.result?.tokensBefore, tokensAfter: recovered.result?.tokensAfter,
        summary: recovered.result?.summary.slice(0, 200) });
    } else if (started) {
      params.onEvent?.({ type: 'compaction', status: 'skipped' });
    }
    return recovered;
  } catch (error) {
    if (started) params.onEvent?.({ type: 'compaction', status: 'skipped' });
    throw error;
  }
}

async function maybeRecoverInterruptedContext(params: {
  agent: Agent;
  model: Model<Api>;
  conversationId: string;
  transcriptRuntime: NonNullable<RunXopcEmbeddedTurnParams['transcriptRuntime']>;
  abortSignal?: AbortSignal;
  onEvent?: RunXopcEmbeddedTurnParams['onEvent'];
  policy: ResolvedCompactionPolicy;
  systemPrompt: string;
  recoveryState: { interruptedAttempts: number };
  onContextRecovered?: () => void;
}): Promise<boolean> {
  const assistant = lastAssistantMessage(params.agent.state.messages);
  const errorMessage = getAssistantTurnErrorMessage(params.agent);
  const overflow = !!errorMessage && isContextOverflowError(errorMessage);
  const recoverableLength = !!assistant && isRecoverableLengthForModel(assistant, params.model);
  if (!overflow && !recoverableLength) return false;
  const discardedCalls = new Set(recoverableLength && assistant ? discardedAttempt(assistant).toolCallIds : []);
  const recoveryHistory = params.agent.state.messages.filter(message => !recoverableLength || (message !== assistant
    && !(message.role === 'toolResult' && discardedCalls.has(message.toolCallId))));
  if (!canResumeAfterModelFailure(recoveryHistory, {
    allowFailedReadTools: ACCEPTANCE_REPAIR_READ_TOOLS,
    allowAcknowledgedFailedTools: true,
    allowSupersededAbortedTurns: true,
  })) {
    log.warn({ conversationId: params.conversationId }, 'Context recovery stopped because a tool outcome is unconfirmed');
    return false;
  }
  if (recoverableLength && (!params.policy.enabled || params.recoveryState.interruptedAttempts >= 1)) {
    log.warn({ conversationId: params.conversationId, attempts: params.recoveryState.interruptedAttempts },
      'Truncated response recovery is unavailable or already exhausted');
    return false;
  }
  if (recoverableLength) params.recoveryState.interruptedAttempts += 1;

  const messages = stripTrailingErrorAssistantMessages(params.agent.state.messages);
  log.warn(
    { conversationId: params.conversationId, errorMessage, messageCount: messages.length,
      reason: recoverableLength ? 'length' : 'context_overflow' },
    recoverableLength
      ? 'Assistant response was truncated; compacting and retrying the same turn once'
      : 'Provider rejected the context window; compacting and retrying the same turn',
  );
  const recovered = await recoverRunContext({
    ...params,
    providerRejected: true,
    discardedAttempt: recoverableLength && assistant ? discardedAttempt(assistant) : undefined,
  });
  params.agent.state.messages = stripTrailingErrorAssistantMessages(recovered.messages);
  params.onContextRecovered?.();
  params.abortSignal?.throwIfAborted();
  await params.agent.continue();
  await params.agent.waitForIdle();
  return true;
}

export async function runXopcEmbeddedTurn(params: RunXopcEmbeddedTurnParams): Promise<RunXopcEmbeddedTurnResult> {
  const limitCreditMicro = isXopcDatabaseOpen() && getSessionMetadata(params.conversationId)
    ? resolveEffectiveAgentConfigForSession(params.conversationId).config.runtime.cloudCreditLimitPerRunMicro
    : undefined;
  return withCloudCreditBudget({ conversationId: params.conversationId, runId: params.runId, limitCreditMicro }, async () => {
    try {
      const result = await traceRun('agent.run', { conversationId: params.conversationId, runId: params.runId },
        () => runWithEmbeddedExecutionSession(params.conversationId, () => withBrowserWriteGuard(() => runXopcEmbeddedTurnInner(params)), params.runId, {
          secretConversationId: params.toolPolicyConversationId ?? params.conversationId,
          onUiSurfaceUpdate: payload => params.onEvent?.({ type: 'ui_surface', runId: params.runId, payload }),
        }), params.userMessage);
      if (result.errorMessage?.includes('provider_usage_scope_denied')) return { ...result, ok: false, retryable: false };
      const stopped = cloudCreditBudgetStopMessage();
      if (stopped) return { ...result, ok: false, retryable: false, errorMessage: stopped };
      if (result.errorMessage && isCloudCreditBudgetExhausted(result.errorMessage)) {
        reportCloudCreditError(result.errorMessage);
        return { ...result, retryable: false };
      }
      return result;
    } catch (error) {
      if (error instanceof ProviderUsageScopeError) return { ok: false, retryable: false, errorMessage: error.message };
      const message = error instanceof Error ? error.message : String(error);
      if (isCloudCreditBudgetExhausted(message)) {
        reportCloudCreditError(message);
        return { ok: false, retryable: false, errorMessage: message };
      }
      throw error;
    }
  });
}

async function runXopcEmbeddedTurnInner(params: RunXopcEmbeddedTurnParams): Promise<RunXopcEmbeddedTurnResult> {
  const preparationStartedAt = performance.now();
  const preparationTimings: Record<string, number> = { ...params.preparationTimings };
  let firstModelRequestAt: number | undefined;
  let currentModelRequestAt: number | undefined;
  let modelRequestNumber = 0;
  let firstModelTextSeen = false;
  let firstModelDeltaSeen = false;
  let latencyModelRef: string | undefined;
  let latencyReasoning: string | undefined;
  const {
    conversationId,
    runId,
    userMessage,
    model,
    tools: rawTools,
    systemPrompt,
    thinkingLevel,
    workspaceDir,
    sessionStore,
    onEvent,
  } = params;

  const toolPolicyConversationId = params.toolPolicyConversationId ?? conversationId;
  const executionToolPolicy = resolveExecutionToolPolicy(toolPolicyConversationId);
  const tools = traceTools(filterExecutionTools(executionToolPolicy, rawTools));
  const timeoutMs = params.timeoutMs || resolveAgentTurnTimeoutMs();
  const resolvedModel = requireEmbeddedModel(model, params.modelRef);
  const configuredThinking = isXopcDatabaseOpen() && getSessionMetadata(conversationId)
    ? resolveEffectiveAgentConfigForSession(conversationId).config.runtime.thinkingLevel
    : undefined;
  if (configuredThinking && !getModelThinking(resolvedModel).options.includes(configuredThinking)) {
    throw new Error(`Agent requires a model that supports thinking ${configuredThinking}`);
  }
  const requestedThinking = thinkingLevel ?? 'medium';
  const effectiveThinking = configuredThinking ?? getLocalModelThinkingValue(resolvedModel, requestedThinking) ?? requestedThinking;
  const promptCachePolicy = resolvePromptCachePolicy(params.promptCachePolicy);
  const compactionPolicy = params.compactionPolicy ?? resolveCompactionPolicy();
  const transcriptRuntime = params.transcriptRuntime ?? (
    sessionStore
      ? await createSqliteTranscriptRuntime({ conversationId, sessionStore })
      : undefined
  );
  if (!transcriptRuntime) {
    throw new Error('Embedded run requires a transcript runtime');
  }

  setTraceIdentity({ transcriptId: transcriptRuntime.transcriptId });
  let runner: Awaited<ReturnType<typeof acquireEmbeddedSessionRunner>> | undefined;
  let unsubscribe: (() => void) | undefined;
  let quarantineReason: string | undefined;
  let runLease: ReturnType<typeof acquireEmbeddedRunLease> | undefined;
  let restorePrepareNextTurn: (() => void) | undefined;
  let restorePrepareRequest: (() => void) | undefined;
  let restoreTransformContext: (() => void) | undefined;
  let restoreToolHooks: (() => void) | undefined;

  try {
    runLease = acquireEmbeddedRunLease({
      conversationId,
      transcriptId: transcriptRuntime.transcriptId,
      runId,
    });
    if (runLease.signal.aborted || params.abortSignal?.aborted) {
      const reason = runLease.signal.aborted ? runLease.signal.reason : params.abortSignal?.reason;
      return { ok: false, retryable: false, terminationReason: resolveAgentAbortReason(reason), errorMessage: 'aborted' };
    }
    const instructionsStartedAt = performance.now();
    const instructions = await RepositoryInstructions.open(workspaceDir, { isWorkspaceTrusted: params.isWorkspaceTrusted });
    const rootInstructions = await instructions.load('.', true);
    preparationTimings.workspaceInstructionsMs = performance.now() - instructionsStartedAt;
    const stableTurnAddendum = [
      rootInstructions,
      getSessionInteractionPolicy(toolPolicyConversationId).mode === 'plan' ? PLAN_MODE_INSTRUCTIONS : '',
    ].filter(Boolean).join('\n\n');
    const effectiveTurnSystemPrompt = stableTurnAddendum
      ? appendStablePromptSection(systemPrompt, stableTurnAddendum)
      : systemPrompt;
    const runnerStartedAt = performance.now();
    runner = await acquireEmbeddedSessionRunner({
      runtimeId: transcriptRuntime.runtimeId,
      transcriptId: transcriptRuntime.transcriptId,
      workspaceDir,
      model: resolvedModel,
      modelRef: params.modelRef,
      tools,
      executionToolPolicy,
      codemode: params.codemode,
      mcp: params.mcp,
      systemPrompt: effectiveTurnSystemPrompt,
      thinkingLevel: effectiveThinking,
      transcriptRuntime,
      promptCachePolicy,
    });

    preparationTimings.runnerAcquireMs = performance.now() - runnerStartedAt;
    const { session, reused, piSm } = runner;
    const liveTools = runner.liveTools ?? new Map(tools.map(tool => [tool.name, tool]));
    await runLease.attach(session, async () => session.abort());
    ensureEmbeddedAsyncHandleWakeup();
    const turnDeadline = new AbortController();
    const runAbortSignal = AbortSignal.any([
      runLease.signal, turnDeadline.signal, ...(params.abortSignal ? [params.abortSignal] : []),
    ]);
    if (runAbortSignal.aborted) {
      quarantineReason ??= 'aborted_turn_quarantine';
      await session.abort();
      return { ok: false, terminationReason: resolveAgentAbortReason(runAbortSignal.reason), errorMessage: 'aborted' };
    }
    const transcriptStartedAt = performance.now();
    session.agent.state.messages = stripTrailingErrorAssistantMessages(await transcriptRuntime.loadMessages());
    const configurationTurnStart = session.agent.state.messages.length;
    const previousAssistant = lastAssistantMessage(session.agent.state.messages);
    preparationTimings.transcriptLoadMs = performance.now() - transcriptStartedAt;
    runner.piSm.setActiveTurnId?.(runId);
    const recoveryState = { interruptedAttempts: 0 };
    const requestRetryBudget = { continues: 0 };
    let useAuthoritativeProjection = false;
    const basePrepareNextTurn = session.agent.prepareNextTurnWithContext;
    const inTurnPrepareNextTurn: typeof session.agent.prepareNextTurnWithContext = async (turn, signal) => {
      const prepared = await basePrepareNextTurn?.(turn, signal);
      const currentContext = prepared?.context ?? turn.context;
      const recoverableLength = isRecoverableLengthForModel(turn.message, resolvedModel);
      if (recoverableLength && (!compactionPolicy.enabled || recoveryState.interruptedAttempts >= 1)) {
        return prepared;
      }
      if (recoverableLength) recoveryState.interruptedAttempts += 1;
      try {
        const recovered = await recoverRunContext({
          agent: session.agent,
          model: resolvedModel,
          conversationId,
          transcriptRuntime,
          policy: compactionPolicy,
          systemPrompt: effectiveTurnSystemPrompt,
          abortSignal: signal ?? runAbortSignal,
          onEvent,
          providerRejected: recoverableLength,
          discardedAttempt: recoverableLength ? discardedAttempt(turn.message) : undefined,
        });
        useAuthoritativeProjection ||= recovered.status === 'compacted';
        return {
          ...prepared,
          context: {
            ...currentContext,
            messages: withRecoveredMessages(currentContext.messages, recovered.messages),
          },
        };
      } catch (error) {
        if (signal?.aborted || runAbortSignal.aborted) throw error;
        log.error({ err: error, conversationId, runId, phase: 'prepare_next_turn' },
          'In-turn context recovery failed; the next request will use the guarded provider path');
        return prepared;
      }
    };
    session.agent.prepareNextTurnWithContext = inTurnPrepareNextTurn;
    restorePrepareNextTurn = () => {
      if (session.agent.prepareNextTurnWithContext === inTurnPrepareNextTurn) {
        session.agent.prepareNextTurnWithContext = basePrepareNextTurn;
      }
    };
    const basePrepareRequest = session.agent.prepareRequest;
    const authoritativePrepareRequest: typeof session.agent.prepareRequest = async (request, signal) => {
      runLease?.prepareCommandWaits();
      const prepared = await basePrepareRequest?.(request, signal) as AgentRequestUpdate | undefined;
      const currentContext = prepared?.context ?? request.context;
      const imagesForModel = resolvedModel.input?.includes('image') === false ? [] : params.images ?? [];
      const restoreImages = (messages: AgentMessage[]) => {
        const restored = restoreCurrentTurnImages(messages, imagesForModel, runId);
        return resolvedModel.input?.includes('image') === false ? restored
          : restoreEmbeddedSteeringImages(conversationId, runId, restored);
      };
      if (!useAuthoritativeProjection) return {
        ...prepared,
        context: { ...currentContext, messages: restoreImages(currentContext.messages as AgentMessage[]) },
      };
      try {
        const messages = await transcriptRuntime.loadMessages();
        return {
          ...prepared,
          context: {
            ...currentContext,
            messages: restoreImages(withRecoveredMessages(currentContext.messages, messages)),
          },
        };
      } catch (error) {
        if (signal?.aborted || runAbortSignal.aborted) throw error;
        log.error({ err: error, conversationId, runId, phase: 'prepare_request' },
          'Failed to refresh the authoritative compacted projection');
        return {
          ...prepared,
          context: { ...currentContext, messages: restoreImages(currentContext.messages as AgentMessage[]) },
        };
      }
    };
    session.agent.prepareRequest = authoritativePrepareRequest;
    restorePrepareRequest = () => {
      if (session.agent.prepareRequest === authoritativePrepareRequest) {
        session.agent.prepareRequest = basePrepareRequest;
      }
    };

    const providerStreamFn = session.agent.streamFunction;
    let evidenceProjection: ReturnType<typeof projectWorkEvidence> | undefined;
    const baseTransformContext = session.agent.transformContext;
    const transformWorkEvidence: NonNullable<typeof session.agent.transformContext> = async (messages, signal) => {
      const transformed = await baseTransformContext?.(messages, signal) ?? messages;
      evidenceProjection = params.verifyChanges ? projectWorkEvidence(transformed) : undefined;
      return evidenceProjection?.messages ?? transformed;
    };
    session.agent.transformContext = transformWorkEvidence;
    restoreTransformContext = () => {
      if (session.agent.transformContext === transformWorkEvidence) session.agent.transformContext = baseTransformContext;
    };
    const turnContextBlock = params.turnContextBlock;
    const loggingStreamFn: typeof session.agent.streamFunction = (streamModel, context, options) => {
      const payloadStartedAt = firstModelRequestAt === undefined ? performance.now() : undefined;
      instructions.acknowledge();
      const memoryMetadata = isXopcDatabaseOpen() ? getSessionMetadata(conversationId) : undefined;
      const historyContext = {
        conversationId, agentId: memoryMetadata?.agentId ?? '', workspaceId: workspaceDir,
        projectId: memoryMetadata?.projectId,
      };
      const sourceMessages = projectForgottenHistoryMessages([...context.messages], historyContext,
        getActiveTranscriptUserText(conversationId) ?? (typeof userMessage === 'string' ? userMessage : ''))
        .map(message => message.role !== 'system' ? message : { ...message,
          ...(typeof message.content === 'string' ? { content: projectSuppressedMemoryBlocks(message.content, historyContext) } : {}),
          ...(message.sections ? { sections: Object.fromEntries(Object.entries(message.sections).map(([key, value]) =>
            [key, value === null ? null : projectSuppressedMemoryBlocks(value, historyContext)])) } : {}),
        });
      const preservePrefix = promptCachePolicy.mode !== 'off';
      // Project using host tool-call ids before provider hygiene rewrites them.
      const projectedMessages = foldOlderBrowserObservations(
        retainReadProjectionDetails(
          projectTurnContextForLlm(projectSourceContextsForLlm(sourceMessages), turnContextBlock),
        ),
        1, 3, preservePrefix,
      );
      const hygienicMessages = tryApplySessionTranscriptHygiene(projectedMessages, streamModel) as typeof sourceMessages;
      const recentToolCalls = extractRecentToolCalls(session.agent.state.messages);
      const loopGuard = detectToolLoops(recentToolCalls);
      if (loopGuard.stalledStreak >= 2 && loopGuard.toolName) {
        params.turnPolicy?.onToolLoopDetected?.({
          toolName: loopGuard.toolName,
          streak: loopGuard.stalledStreak,
          alternating: loopGuard.alternating,
        });
      }

      let effectiveContext: typeof context = { ...context, messages: hygienicMessages };
      const readAuthorization = originalReadAuthorizationNotice(historyContext,
        getActiveTranscriptUserText(conversationId) ?? (typeof userMessage === 'string' ? userMessage : ''));
      if (readAuthorization) effectiveContext = { ...effectiveContext, messages: [...effectiveContext.messages,
        { role: 'system' as const, content: '', sections: { 'xopc.original-read-authorization': readAuthorization }, timestamp: 0 }] };
      if (loopGuard.injection) {
        effectiveContext = { ...effectiveContext, messages: [...effectiveContext.messages,
          { role: 'user' as const, content: loopGuard.injection, timestamp: Date.now() }] };
      }
      const executionGuidance = verification.modelGuidance();
      if (executionGuidance) effectiveContext = { ...effectiveContext, messages: [...effectiveContext.messages,
        { role: 'system' as const, content: '', sections: { 'xopc.execution-focus': executionGuidance }, timestamp: 0 }] };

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
        systemPrompt: effectiveSystemPrompt, tools: effectiveTools,
        reserveTokens: compactionPolicy.reserveTokens,
        minToolResultKeepChars: compactionPolicy.minToolResultKeepChars,
      }, compactionPolicy.maxActiveTranscriptBytes, messages =>
        projectUnchangedBrowserReads(projectRepeatedReadResults(messages, preservePrefix), preservePrefix));
      if (!assessed.fits) {
        const errorMessage = `Context budget exceeded before provider request (${assessed.evaluation.estimatedTokens}/${assessed.evaluation.hardLimitTokens} tokens)`;
        log.error({ conversationId, runId, phase: 'provider_preflight',
          estimatedTokens: assessed.evaluation.estimatedTokens,
          hardLimitTokens: assessed.evaluation.hardLimitTokens }, errorMessage);
        return createContextErrorStream(streamModel, errorMessage);
      }
      effectiveContext = { ...effectiveContext, messages: assessed.messages as typeof effectiveContext.messages };
      effectiveSystemPrompt = getCurrentSystemPrompt(effectiveContext.messages);
      effectiveTools = getCurrentTools(effectiveContext.messages);

      const modelRequestStop = params.turnPolicy?.beforeModelRequest?.(options?.signal ?? runAbortSignal);
      if (modelRequestStop) return createContextErrorStream(streamModel, modelRequestStop);

      const promptCacheSnapshot = buildPromptCacheSnapshot({
        model: streamModel,
        systemPrompt: effectiveSystemPrompt,
        tools: effectiveTools,
        reasoning: options?.reasoning,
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
          sharedEvidenceChars: evidenceProjection?.savedChars ?? 0,
          sharedReviews: evidenceProjection?.sharedReviews ?? 0,
          sharedReads: evidenceProjection?.sharedReads ?? 0,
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
      currentModelRequestAt = performance.now();
      modelRequestNumber += 1;
      latencyModelRef = `${streamModel.provider}/${streamModel.id}`;
      latencyReasoning = options?.reasoning;
      if (firstModelRequestAt === undefined) {
        firstModelRequestAt = currentModelRequestAt;
        const gatewayTiming: Record<string, number> = params.gatewayRunStartedMonotonic === undefined ? {} : {
          gatewayRunToFirstModelRequestMs: firstModelRequestAt - params.gatewayRunStartedMonotonic,
        };
        if (payloadStartedAt !== undefined) preparationTimings.modelPayloadPreparationMs = firstModelRequestAt - payloadStartedAt;
        recordTraceLatency({ embeddedPreparationMs: firstModelRequestAt - preparationStartedAt, ...gatewayTiming, ...preparationTimings });
        log.info({ conversationId, runId, modelRef: latencyModelRef, thinking: latencyReasoning ?? 'off',
          phase: 'first_model_request', ...gatewayTiming, preparationMs: firstModelRequestAt - preparationStartedAt,
          preparationTimings, runnerReused: reused, workspaceVerificationDeferred: !verification.workspaceSnapshotStarted,
          messageCount: effectiveContext.messages.length, systemPromptLength: effectiveSystemPrompt.length,
          toolCount: effectiveTools.length, toolSchemaChars: JSON.stringify(effectiveTools).length,
          estimatedContextTokens: assessed.evaluation.estimatedTokens }, 'Embedded first model request ready');
      }
      const debugAttributes = buildGenerationDebugAttributes({
        stepIndex: modelRequestNumber,
        modelRef: `${streamModel.provider}/${streamModel.id}`,
        reasoning: options?.reasoning,
        systemPrompt: effectiveSystemPrompt,
        tools: effectiveTools,
        messages: recordedContext.messages as unknown as Record<string, unknown>[],
        contextBudget: assessed.evaluation,
        promptCacheSnapshot,
        promptCacheChanges,
        interventions: {
          prunedToolResults: projection.prunedToolResults,
          prunedImages: projection.prunedImages,
          sharedEvidenceChars: evidenceProjection?.savedChars ?? 0,
          sharedReviews: evidenceProjection?.sharedReviews ?? 0,
          sharedReads: evidenceProjection?.sharedReads ?? 0,
          loopWarningInjected: Boolean(loopGuard.injection),
          transcriptRepaired: hygienicMessages !== sourceMessages,
          hasExecutionGuidance: Boolean(executionGuidance),
          hasReadAuthorization: Boolean(readAuthorization),
          contextProjectionReason,
        },
      });
      const stream = trackAiUsageStream(streamModel, {
        operation: continuesAfterTool(effectiveContext.messages) ? 'agent.continue_after_tool' : 'agent.answer',
        conversationId,
        runId,
        traceId: runId,
        debugAttributes,
      }, () => providerStreamFn(streamModel, effectiveContext, { ...options }), { context: recordedContext, reasoning: options?.reasoning });
      return stream;
    };
    session.agent.streamFunction = loggingStreamFn;
    const verificationStartedAt = performance.now();
    const checkpoints = runner.piSm.getBranch?.() ?? [];
    const turnStartedAtMs = Date.now();
    const activeSessionInput = isXopcDatabaseOpen() ? findSessionInputByRunId(conversationId, runId) : undefined;
    const restartContinuation = activeSessionInput?.restartContinuation;
    const lastPersistedUserTimestamp = (() => {
      for (let i = session.agent.state.messages.length - 1; i >= 0; i -= 1) {
        const msg = session.agent.state.messages[i] as { role?: unknown; timestamp?: unknown } | undefined;
        if (msg?.role === 'user' && typeof msg.timestamp === 'number' && Number.isFinite(msg.timestamp)) {
          return msg.timestamp;
        }
      }
      return undefined;
    })();
    const turnJournalSinceMs = activeSessionInput?.createdAtMs ?? lastPersistedUserTimestamp ?? turnStartedAtMs;
    const recoveryTurn = params.resumeLastUserMessage === true || Boolean(params.recoveryMessage) || Boolean(restartContinuation);
    const lastStart = checkpoints.findLastIndex(entry => entry.type === 'custom' && entry.customType === 'coding_run_started');
    const lastSummary = checkpoints.findLastIndex(entry => entry.type === 'custom' && entry.customType === 'coding_verification');
    const checkpoint = checkpoints[recoveryTurn && lastSummary >= lastStart ? lastSummary : lastStart];
    // Older checkpoints always attempted to capture a revision.
    const restoreBaseline = checkpoint?.type === 'custom' && (recoveryTurn || lastStart > lastSummary)
      && (checkpoint.data as { workspaceSnapshotStarted?: boolean } | undefined)?.workspaceSnapshotStarted !== false;
    const trackWorkspace = true;
    const verification = await RunVerification.open(workspaceDir, {
      required: params.verifyChanges === true, toolNames: tools.map(tool => tool.name),
      trackWorkspace,
      deferWorkspaceSnapshot: (trackWorkspace || params.verifyChanges === true) && !restoreBaseline,
      isWorkspaceTrusted: params.isWorkspaceTrusted,
    });
    if (restoreBaseline) {
      verification.restore(checkpoint.data, recoveryTurn && lastSummary >= lastStart);
    }
    const recordVerificationStart = (snapshot: ReturnType<RunVerification['capturedSummary']>, workspaceSnapshotStarted: boolean) => {
      piSm.appendCustomEntry('coding_run_started', {
        runId, workspace: workspaceDir, required: params.verifyChanges ?? false, workspaceSnapshotStarted, ...snapshot,
      });
    };
    recordVerificationStart(verification.capturedSummary(), verification.workspaceSnapshotStarted);
    preparationTimings.workspaceVerificationMs = performance.now() - verificationStartedAt;
    let policyStopped = false;
    let policyCompleted = false;
    let recoveringModel = params.resumeLastUserMessage === true || Boolean(params.recoveryMessage) || Boolean(restartContinuation);
    const settledJournalToolCallIds = new Set<string>();
    let policyStopReason: string | undefined;
    let lengthRecoveryExhausted = false;
    let browserStopped = false;
    let browserNotice: string | undefined;
    let autoTakeoverTriggered = false;
    let browserUsedInTurn = false;
    let browserClosedInTurn = false;
    let lastBrowserTarget: 'builtin' | 'chrome' | undefined;
    let lastBrowserObservation: BrowserObservation | undefined;
    let lastBrowserUrl: string | undefined;
    let connectionStopped = false;
    let clarificationStopped = false;
    let secretStopped = false;
    let taskWaitStopped = false;
    const isTaskCollaborationWaitSuspended = (): boolean => {
      if (!isXopcDatabaseOpen()) return false;
      const active = new TaskConversationRepository().resolveActiveExecutionSession(conversationId);
      if (!active?.runId) return false;
      const runs = new TaskRunRepository();
      if (runs.get(active.runId)?.status !== 'waiting') return false;
      return runs.listActiveWaits(active.taskId).some(
        (wait) => wait.taskRunId === active.runId
          && wait.kind === 'external_event'
          && typeof (wait.condition as { collaborationEntryId?: unknown } | undefined)?.collaborationEntryId === 'string',
      );
    };
    const pendingClarificationTools = new Map<string, { waitId?: string; kind?: string; reason: string }>();
    const pendingSecretTools = new Set<string>();
    const pauseForClarification = (toolCallId: string) => {
      const wait = getActiveClarification(conversationId);
      const reason = wait?.kind === 'approval' ? 'Approval required. This operation has not executed.' : 'User input required. This operation has not executed.';
      pendingClarificationTools.set(toolCallId, { waitId: wait?.id, kind: wait?.kind, reason });
      clarificationStopped = true;
      return { block: true as const, terminate: true, reason };
    };
    const pauseForSecret = (toolCallId: string) => {
      const reason = 'Secret input required. This operation has not executed.';
      pendingSecretTools.add(toolCallId);
      secretStopped = true;
      return { block: true as const, terminate: true, reason };
    };
    let sentVisibleMessage = false;
    const needsVisibleReply = () => {
      if (!params.requireVisibleReply || sentVisibleMessage || connectionStopped || clarificationStopped || secretStopped || browserStopped || taskWaitStopped) return false;
      const reply = lastAssistantPlainText(session)?.trim();
      return lastAssistantMessage(session.agent.state.messages) === previousAssistant || !reply || reply === NO_REPLY;
    };
    params.turnPolicy?.reset();
    const nativeBeforeTool = session.agent.beforeToolCall;
    const nativeAfterTool = session.agent.afterToolCall;
    const hostBeforeTool: NonNullable<typeof nativeBeforeTool> = async (context, signal) => {
      const policyContext = externalPolicyContext(context, liveTools);
      getExecutionAuthority()?.assertTool?.(policyContext.toolCall.name, policyContext.args);
      if (!allowsExecutionTool(executionToolPolicy, policyContext.toolCall.name)) {
        return { block: true, reason: 'Tool is outside this execution scope.' };
      }
      const currentToolPolicy = resolveExecutionToolPolicy(toolPolicyConversationId);
      if (currentToolPolicy.revision !== executionToolPolicy.revision
        || currentToolPolicy.readOnly !== executionToolPolicy.readOnly
        || currentToolPolicy.assistantConversation !== executionToolPolicy.assistantConversation
        || currentToolPolicy.taskExecution !== executionToolPolicy.taskExecution) {
        policyStopped = true;
        policyStopReason = 'Execution identity changed during the run';
        quarantineReason = 'execution_identity_changed';
        return { block: true, terminate: true, reason: 'Execution identity changed. Start a new turn with the current tool policy.' };
      }
      browserStopped ||= isBrowserAssistanceSuspended(conversationId, runId);
      if (browserStopped) return { block: true, reason: 'Waiting for the user to finish operating the browser.', terminate: true };
      if (connectionStopped) return { block: true, reason: 'Waiting for the user to connect an app.', terminate: true };
      if (clarificationStopped) return pauseForClarification(context.toolCall.id);
      if (secretStopped) return pauseForSecret(context.toolCall.id);
      if (taskWaitStopped) return { block: true, reason: 'Waiting for owner response on task question.', terminate: true };
      const assistantContent = Array.isArray(context.assistantMessage?.content)
        ? context.assistantMessage.content
        : [];
      const currentToolCallIndex = assistantContent.findIndex(
        (block) => block.type === 'toolCall' && block.id === context.toolCall.id,
      );
      if (tools.some((t) => t.name === 'request_secret') && allowsExecutionTool(executionToolPolicy, 'request_secret')) {
        const firstPausingSecretIndex = assistantContent.findIndex(
          (block) =>
            block.type === 'toolCall'
            && block.name === 'request_secret'
            && (block.arguments as Record<string, unknown> | undefined)?.value === undefined,
        );
        if (firstPausingSecretIndex !== -1) {
          const firstPausingSecret = assistantContent[firstPausingSecretIndex] as { type: 'toolCall'; id: string };
          if (context.toolCall.id !== firstPausingSecret.id) {
            if (currentToolCallIndex > firstPausingSecretIndex) {
              return pauseForSecret(context.toolCall.id);
            }
            return {
              block: true,
              reason: 'Complete the secret request before executing other tools in this turn.',
            };
          }
        }
      }
      if (tools.some((t) => t.name === 'clarify') && allowsExecutionTool(executionToolPolicy, 'clarify')) {
        const firstClarifyIndex = assistantContent.findIndex(
          (block) => block.type === 'toolCall' && block.name === 'clarify',
        );
        if (firstClarifyIndex !== -1) {
          const firstClarify = assistantContent[firstClarifyIndex] as { type: 'toolCall'; id: string };
          if (context.toolCall.id !== firstClarify.id) {
            if (currentToolCallIndex > firstClarifyIndex) {
              return pauseForClarification(context.toolCall.id);
            }
            return {
              block: true,
              reason: 'Complete the clarification request before executing other tools in this turn.',
            };
          }
        }
      }
      const decision = await params.turnPolicy?.beforeToolCall(policyContext, signal);
      if (decision?.block) {
        if (isClarificationSuspended(conversationId, runId)) return pauseForClarification(context.toolCall.id);
        if (isSecretRequestSuspended(conversationId, runId)) return pauseForSecret(context.toolCall.id);
        policyStopped ||= decision.terminate === true;
        if (decision.terminate) policyStopReason = decision.reason;
        return decision;
      }
      const tool = liveTools.get(context.toolCall.name);
      const metadata = tool && getXopcToolMetadata(tool);
      const sideEffectLevel = classifyToolSideEffect(context.toolCall.name, context.args, metadata);
      const readOnly = sideEffectLevel === 'read_only';
      const repairPublication = ['acceptance_repair', 'model_failure'].includes(params.recoveryReason ?? '')
        && ['publish_artifacts', 'publish_task_result'].includes(context.toolCall.name);
      if (recoveringModel && !readOnly && !repairPublication && isXopcDatabaseOpen() && transcriptRuntime.persistent) {
        const recorded = findCompletedToolJournalEntry({
          conversationId,
          transcriptId: transcriptRuntime.transcriptId,
          toolName: context.toolCall.name,
          args: context.args,
          sinceMs: turnJournalSinceMs,
        });
        if (recorded) {
          return {
            block: true,
            reason: `This operation already completed before recovery. Do not execute it again. Use its recorded result and continue the remaining work:\n${JSON.stringify(recorded.result ?? {}).slice(0, 8000)}`,
          };
        }
      }
      if (context.toolCall.name !== 'read_file') {
        const scoped = await instructions.forTool(context.toolCall.name, context.args);
        if (scoped) return { block: true, reason: `${scoped}\n\nApply these instructions, then retry the operation.` };
      }
      await verification.beforeTool(context.toolCall.id, context.toolCall.name, snapshot => {
        recordVerificationStart(snapshot, true);
      });
      if (!decision?.block && isXopcDatabaseOpen() && transcriptRuntime.persistent) {
        const preWorkspaceRev = sideEffectLevel === 'reconcilable' || sideEffectLevel === 'irreversible'
          ? await readWorkspaceRevision(workspaceDir).catch(() => undefined)
          : undefined;
        try {
          beginToolExecutionJournal({
            conversationId,
            transcriptId: transcriptRuntime.transcriptId,
            runId,
            toolCallId: context.toolCall.id,
            toolName: context.toolCall.name,
            args: context.args,
            sideEffectLevel,
            preWorkspaceRev,
          });
        } catch (err) {
          log.warn({ err, conversationId, runId, toolCallId: context.toolCall.id }, 'Failed to write tool execution journal start entry');
        }
      }
      return decision;
    };
    const hostAfterTool: NonNullable<typeof nativeAfterTool> = async (context, signal) => {
      browserStopped ||= isBrowserAssistanceSuspended(conversationId, runId);
      if (browserStopped && context.toolCall.name === 'browser_use') {
        const details = context.result.details as { reason?: string } | undefined;
        if (typeof details?.reason === 'string') browserNotice = details.reason.slice(0, 500);
      }
      if (context.toolCall.name === 'browser_use') {
        const args = context.args as { action?: unknown; browserTarget?: unknown } | undefined;
        const action = typeof args?.action === 'string' ? args.action : undefined;
        if (action === 'close' && !context.isError) {
          browserClosedInTurn = true;
        } else if (action !== 'close') {
          browserUsedInTurn = true;
          browserClosedInTurn = false;
          if (args?.browserTarget === 'builtin' || args?.browserTarget === 'chrome') {
            lastBrowserTarget = args.browserTarget;
          }
          const details = context.result.details as {
            receipt?: { observation?: BrowserObservation };
            error?: { observation?: BrowserObservation };
          } | undefined;
          const obs = details?.receipt?.observation ?? details?.error?.observation;
          if (obs) {
            lastBrowserObservation = obs;
            if (obs.url) lastBrowserUrl = obs.url;
          }
        }
      } else if (context.toolCall.name === 'delegate_subagent') {
        const args = context.args as { mode?: unknown; browserTarget?: unknown } | undefined;
        if (args?.mode === 'browser') {
          browserUsedInTurn = true;
          browserClosedInTurn = false;
          if (args.browserTarget === 'builtin' || args.browserTarget === 'chrome') {
            lastBrowserTarget = args.browserTarget;
          }
          const details = context.result.details as { hostFacts?: { finalUrl?: string } } | undefined;
          if (details?.hostFacts?.finalUrl) lastBrowserUrl = details.hostFacts.finalUrl;
        }
      }
      connectionStopped ||= isConnectionSuspended(conversationId, runId);
      clarificationStopped ||= isClarificationSuspended(conversationId, runId);
      secretStopped ||= isSecretRequestSuspended(conversationId, runId);
      if (!context.isError && (context.toolCall.name === 'task_collaboration' || context.toolCall.name === 'xopc_use')) {
        taskWaitStopped ||= isTaskCollaborationWaitSuspended();
      }
      const effectiveSignal = signal?.aborted ? signal : runAbortSignal;
      const scoped = effectiveSignal.aborted
        ? ''
        : context.toolCall.name === 'read_file' ? await instructions.forTool(context.toolCall.name, context.args)
          : context.toolCall.name === 'data_batch' ? await instructions.forDataResult(context.result.content) : '';
      const checked = await verification.afterTool(context, effectiveSignal);
      if (scoped && context.toolCall.name === 'data_batch') {
        checked.result = { content: [{ type: 'text', text: `${scoped}\n\nNew directory instructions were discovered. Apply them before retrying the affected data queries; this result is not evidence of a complete search.` }], details: { status: 'retry_required' } };
      } else if (scoped) checked.result.content.unshift({ type: 'text', text: scoped });
      const afterPolicyResult = await params.turnPolicy?.afterToolCall({
        ...externalPolicyContext(context, liveTools),
        result: checked.result,
        isError: checked.isError,
      });
      if (afterPolicyResult && typeof afterPolicyResult === 'object' && afterPolicyResult.appendText?.trim()) {
        checked.result = {
          ...checked.result,
          content: [...checked.result.content, { type: 'text', text: afterPolicyResult.appendText.trim() }],
        };
      }
      if (isXopcDatabaseOpen() && transcriptRuntime.persistent) {
        settledJournalToolCallIds.add(context.toolCall.id);
        try {
          settleToolExecutionJournal({
            conversationId,
            transcriptId: transcriptRuntime.transcriptId,
            toolCallId: context.toolCall.id,
            status: checked.isError ? 'failed' : 'completed',
            result: checked.isError ? undefined : checked.result.content,
            error: checked.isError ? JSON.stringify(checked.result.content).slice(0, 2000) : undefined,
          });
        } catch (err) {
          log.warn({ err, conversationId, runId, toolCallId: context.toolCall.id }, 'Failed to settle tool execution journal entry');
        }
      }
      return { ...checked.result, isError: checked.isError };
    };
    // Keep pi's MCP readiness and result hooks alongside the per-turn host policy.
    const beforeTool: NonNullable<typeof nativeBeforeTool> = async (context, signal) => {
      const decision = await hostBeforeTool(context, signal);
      if (decision?.block || isNestedCodemodePolicy(context)) return decision;
      return await nativeBeforeTool?.(context, signal) ?? decision;
    };
    const afterTool: NonNullable<typeof nativeAfterTool> = async (context, signal) => {
      const checked = await hostAfterTool(context, signal);
      if (isNestedCodemodePolicy(context)) return checked;
      const native = await nativeAfterTool?.({ ...context,
        result: { ...context.result, ...checked }, isError: checked?.isError ?? context.isError,
      }, signal);
      return native ? { ...checked, ...native } : checked;
    };
    session.agent.beforeToolCall = beforeTool;
    session.agent.afterToolCall = afterTool;
    restoreToolHooks = () => {
      if (session.agent.beforeToolCall === beforeTool) session.agent.beforeToolCall = nativeBeforeTool;
      if (session.agent.afterToolCall === afterTool) session.agent.afterToolCall = nativeAfterTool;
    };
    let recallGroundingFailed = false;
    let memoryClaimFailed = false;
    const baseFinishTurn = session.agent.finishTurn;
    session.agent.finishTurn = async (context, signal): Promise<AgentTurnDecision | undefined> => {
      browserStopped ||= isBrowserAssistanceSuspended(conversationId, runId);
      if (browserStopped) {
        runLease?.setAcceptingSteers(false);
        return { action: 'end' };
      }
      const baseDecision = await baseFinishTurn?.(context, signal);
      if (baseDecision && baseDecision.action === 'end') {
        runLease?.setAcceptingSteers(false);
        return { action: 'end' };
      }
      if (context.message && isRecoverableLengthForModel(context.message, resolvedModel)
        && recoveryState.interruptedAttempts >= 1) {
        log.warn({ conversationId, runId }, 'Stopping after the bounded truncated-response recovery attempt');
        lengthRecoveryExhausted = true;
        runLease?.setAcceptingSteers(false);
        return { action: 'end' };
      }
      if (!clarificationStopped && !secretStopped && !taskWaitStopped) policyStopped ||= params.turnPolicy?.shouldStopAfterTurn(context) ?? false;
      policyCompleted ||= policyStopped && params.turnPolicy?.stopReason?.() === 'completed';
      if (policyStopped) policyStopReason ??= 'Agent execution policy stopped before completion';
      if (policyStopped || connectionStopped || clarificationStopped || secretStopped || browserStopped || taskWaitStopped) {
        runLease?.setAcceptingSteers(false);
        return { action: 'end' };
      }
      const continuation = params.turnPolicy?.takeContinuationMessage?.();
      if (continuation) {
        session.agent.steer({ role: 'user', content: continuation, timestamp: Date.now() });
        return { action: 'continue' };
      }
      if (baseDecision && baseDecision.action === 'continue') return { action: 'continue' };
      return undefined;
    };

    const executedToolCallIds = new Set<string>();
    const retryRecoveryOptions = {
      maxProviderAbortContinues: 3,
      allowFailedReadTools: ACCEPTANCE_REPAIR_READ_TOOLS,
      allowAcknowledgedFailedTools: true,
      allowSupersededAbortedTurns: true,
      wasToolExecuted: (toolCallId: string) => executedToolCallIds.has(toolCallId),
    };
    unsubscribe = subscribeEmbeddedSessionEvents(session, (event) => {
      if (event.type === 'agent_start') runLease?.setAcceptingSteers(true);
      if (event.type === 'agent_end') runLease?.setAcceptingSteers(false);
      const delta = event.type === 'message_update' ? event.assistantMessageEvent : undefined;
      if (!firstModelDeltaSeen && currentModelRequestAt !== undefined && firstModelRequestAt !== undefined
        && (delta?.type === 'text_delta' || delta?.type === 'thinking_delta' || delta?.type === 'toolcall_delta')
        && delta.delta.length > 0) {
        firstModelDeltaSeen = true;
        const now = performance.now();
        const latency = {
          modelFirstDeltaMs: now - currentModelRequestAt,
          firstRequestToDeltaMs: now - firstModelRequestAt,
        };
        recordTraceLatency(latency);
        log.info({ conversationId, runId, phase: 'first_model_delta', ...latency,
          modelRequestNumber, deltaType: delta.type }, 'Embedded first model content delta received');
      }
      if (!firstModelTextSeen && firstModelRequestAt !== undefined && currentModelRequestAt !== undefined && event.type === 'message_update'
        && event.assistantMessageEvent?.type === 'text_delta' && event.assistantMessageEvent.delta.trim()) {
        firstModelTextSeen = true;
        const textSeenAt = performance.now();
        recordTraceLatency({ modelFirstTextMs: textSeenAt - currentModelRequestAt,
          firstRequestToTextMs: textSeenAt - firstModelRequestAt, modelRequestNumber });
        log.info({ conversationId, runId, modelRef: latencyModelRef, thinking: latencyReasoning ?? 'off',
          phase: 'first_model_text', modelFirstTextMs: textSeenAt - currentModelRequestAt,
          firstRequestToTextMs: textSeenAt - firstModelRequestAt, modelRequestNumber },
        'Embedded first response text ready');
      }
      if (event.type === 'message_end' && event.message.role === 'assistant') {
        recordLlmRetryOutcome(requestRetryBudget, event.message.stopReason);
        recordPromptCacheTouch(conversationId, resolvedModel, event.message.usage);
        if (event.message.stopReason === 'error' || event.message.stopReason === 'aborted') {
          log.warn({ conversationId, runId, modelRef: latencyModelRef, modelRequestNumber,
            phase: 'model_request_end', stopReason: event.message.stopReason,
            errorMessage: event.message.errorMessage, hostSignalAborted: runAbortSignal.aborted,
            ...(runAbortSignal.aborted ? { terminationReason: resolveAgentAbortReason(runAbortSignal.reason) } : {}),
          }, 'Model request ended without completing the response');
        }
      }
      if (event.type === 'tool_execution_start' && event.toolCallId) {
        executedToolCallIds.add(event.toolCallId);
      }
      if (event.type === 'tool_execution_end') {
        if (event.toolName === 'send_message' && !event.isError) sentVisibleMessage = true;
        if (
          event.toolCallId
          && !settledJournalToolCallIds.has(event.toolCallId)
          && isXopcDatabaseOpen()
          && transcriptRuntime.persistent
        ) {
          settledJournalToolCallIds.add(event.toolCallId);
          try {
            settleToolExecutionJournal({
              conversationId,
              transcriptId: transcriptRuntime.transcriptId,
              toolCallId: event.toolCallId,
              status: event.isError ? 'failed' : 'completed',
              result: event.isError ? undefined : event.result?.content,
              error: event.isError ? JSON.stringify(event.result?.content ?? event.result ?? 'Tool error').slice(0, 2000) : undefined,
            });
          } catch {
            /* ignore settlement failure during shutdown */
          }
        }
      }
      onEvent?.({ ...event, runId });
    }, (event) => {
      // pi skips afterToolCall for blocked calls. Normalize their public result and
      // shared message before AgentSession appends it to the transcript.
      if (event.type === 'tool_execution_end') {
        const pending = pendingClarificationTools.get(event.toolCallId);
        if (pending) {
          event.isError = false;
          event.result.content = [{ type: 'text', text: pending.reason }];
          event.result.details = { status: 'waiting', kind: pending.kind, waitId: pending.waitId };
        } else if (pendingSecretTools.has(event.toolCallId)) {
          event.isError = false;
          event.result.content = [{ type: 'text', text: 'Secret input required. This operation has not executed.' }];
          event.result.details = { status: 'waiting' };
        }
      } else if ((event.type === 'message_start' || event.type === 'message_end') && event.message.role === 'toolResult') {
        const pending = pendingClarificationTools.get(event.message.toolCallId);
        if (pending) {
          event.message.isError = false;
          event.message.content = [{ type: 'text', text: pending.reason }];
          event.message.details = {
            status: 'waiting',
            ...(pending.kind !== undefined ? { kind: pending.kind } : {}),
            ...(pending.waitId !== undefined ? { waitId: pending.waitId } : {}),
          };
          if (event.type === 'message_end') pendingClarificationTools.delete(event.message.toolCallId);
        } else if (pendingSecretTools.has(event.message.toolCallId)) {
          event.message.isError = false;
          event.message.content = [{ type: 'text', text: 'Secret input required. This operation has not executed.' }];
          event.message.details = { status: 'waiting' };
          if (event.type === 'message_end') pendingSecretTools.delete(event.message.toolCallId);
        }
      }
      params.onAgentEvent?.(event);
    });

    const abortListener = () => {
      if (resolveAgentAbortReason(runAbortSignal.reason) === 'gateway_restart') {
        runner?.piSm.setInterruptedByRestart?.(true);
      }
      void session.abort();
    };
    runAbortSignal.addEventListener('abort', abortListener, { once: true });

    try {
      // Startup awaits may finish after cancellation, before the listener was registered.
      if (runAbortSignal.aborted) {
        quarantineReason ??= 'aborted_turn_quarantine';
        return { ok: false, terminationReason: resolveAgentAbortReason(runAbortSignal.reason), errorMessage: 'aborted' };
      }
      await runAgentTurnWithTimeout(
        session.agent,
        () => withDelegationScope({ tools, restrictToWorkspace: toolPolicyConversationId !== conversationId,
          getToolContext: () => {
            const message = session.agent.state.messages.findLast(item => item.role === 'assistant');
            return message?.role === 'assistant' ? { assistantMessage: message, context: { messages: session.agent.state.messages, tools: session.agent.state.tools } } : undefined;
          },
          authorizeToolCall: params.turnPolicy ? (context, signal) => runWithEmbeddedExecutionSession(conversationId,
            () => params.turnPolicy!.beforeToolCall(externalPolicyContext(context, liveTools), signal), runId) : undefined,
        }, async () => {
          // The timeout wrapper defers this callback to a microtask.
          if (runAbortSignal.aborted) return;
          const connectionResume = getConnectionResumeInput(conversationId, runId) ?? getMcpSetupResumeInput(conversationId, runId);
          const clarificationResume = getClarificationResumeInput(conversationId, runId);
          const secretResume = getSecretResumeInput(conversationId, runId);
          const browserResume = getBrowserResumeInput(conversationId, runId);
          const onRetryScheduled = (attempt: number, maxAttempts: number) => onEvent?.({
            type: 'progress', runId, stage: 'model_retry', message: 'Reconnecting to the AI service',
            completed: attempt, total: maxAttempts,
          });
          const messagesBeforeRequest = new Set(session.agent.state.messages);
          const initialRequest = async () => {
            if (connectionResume) {
              await session.sendCustomMessage({ customType: 'connection_resume', content: connectionResume.content, display: false }, { triggerTurn: true });
            } else if (clarificationResume) {
              await session.sendCustomMessage({ customType: 'clarification_resume', content: clarificationResume.content, display: false }, { triggerTurn: true });
            } else if (secretResume) {
              await session.sendCustomMessage({ customType: 'secret_resume', content: secretResume.content, display: false }, { triggerTurn: true });
            } else if (browserResume) {
              await session.sendCustomMessage({ customType: 'browser_resume', content: browserResume.content, display: false }, { triggerTurn: true });
            } else if (params.recoveryMessage && !params.resumeLastUserMessage) {
              const repair = ['acceptance_repair', 'model_failure'].includes(params.recoveryReason ?? '');
              if (!canResumeAfterModelFailure(session.agent.state.messages, {
                ...(repair ? { allowFailedReadTools: ACCEPTANCE_REPAIR_READ_TOOLS } : {}),
                ...(repair || params.recoveryReason === 'process_restart' ? { allowMissingReadTools: RESUMABLE_MISSING_READ_TOOLS } : {}),
              })) throw new Error('Cannot resume because a tool outcome is unconfirmed');
              await session.sendCustomMessage({ customType: 'task_continuation', content: params.recoveryMessage, display: false }, { triggerTurn: true });
            } else if (restartContinuation) {
              const promptText = userMessageToPromptText(userMessage).trim();
              const lastUser = session.agent.state.messages.findLast((item) => item.role === 'user');
              const alreadyPersisted = Boolean(lastUser && userMessageToPromptText(lastUser).trim() === promptText);
              if (alreadyPersisted) {
                const continuationText = restartContinuation.recoveryNote
                  ?? 'The Gateway restarted cleanly while this turn was in progress. Continue from confirmed tool results without repeating completed operations.';
                await session.sendCustomMessage(
                  { customType: 'restart_continuation', content: continuationText, display: false },
                  { triggerTurn: true },
                );
              } else {
                const images = params.images ?? [];
                await session.prompt(userMessageToPromptText(userMessage), images.length > 0 ? { images } : undefined);
              }
            } else if (params.resumeLastUserMessage) {
              await session.agent.continue();
            } else {
              const text = userMessageToPromptText(userMessage);
              const images = params.images ?? [];
              const input = isXopcDatabaseOpen()
                ? findSessionInputByRunId(conversationId, runId) : undefined;
              if (isNaturalVoiceDelegation(input)) {
                await session.sendCustomMessage({ customType: VOICE_AGENT_INSTRUCTION_TYPE, content: text, display: false }, { triggerTurn: true });
              } else {
                await session.prompt(text, images.length > 0 ? { images } : undefined);
              }
            }
          };
          try {
            await initialRequest();
            await session.agent.waitForIdle();
          } catch (error) {
            runAbortSignal.throwIfAborted();
            await maybeRetryTurnAfterTransientLlmFailure(session.agent, {
              ...retryRecoveryOptions,
              conversationId, log, signal: runAbortSignal, budget: requestRetryBudget,
              initialError: error, onRetryScheduled,
              retryRequest: async () => {
                const submitted = params.resumeLastUserMessage || params.recoveryMessage || restartContinuation || connectionResume || clarificationResume || secretResume || browserResume
                  || session.agent.state.messages.some(message => message.role === 'user' && !messagesBeforeRequest.has(message));
                // An OAuth preflight may fail before prompt() appends the input.
                if (submitted) await session.agent.continue();
                else await initialRequest();
              },
              shouldRetry: () => !policyStopped && !connectionStopped && !clarificationStopped && !secretStopped && !browserStopped && !taskWaitStopped,
              onRetry: () => { recoveringModel = true; },
            });
          }
          clarificationStopped ||= isClarificationSuspended(conversationId, runId);
          secretStopped ||= isSecretRequestSuspended(conversationId, runId);
          browserStopped ||= isBrowserAssistanceSuspended(conversationId, runId);
          while (
            !runAbortSignal.aborted
            && !policyStopped && !connectionStopped && !clarificationStopped
            && !secretStopped && !browserStopped && !taskWaitStopped
            && !isAssistantTurnFailed(session.agent) && !isAssistantTurnAborted(session.agent)
            && (session.getSteeringMessages?.().length ?? 0) > 0
          ) {
            await session.agent.continue();
            await session.agent.waitForIdle();
            clarificationStopped ||= isClarificationSuspended(conversationId, runId);
            secretStopped ||= isSecretRequestSuspended(conversationId, runId);
            browserStopped ||= isBrowserAssistanceSuspended(conversationId, runId);
          }
          runLease?.setAcceptingSteers(false);
          if (connectionStopped || clarificationStopped || secretStopped || browserStopped || taskWaitStopped) return;
          const recoverSettledTurn = async () => {
            if (policyStopped || connectionStopped || clarificationStopped || secretStopped || browserStopped || taskWaitStopped) return;
            await maybeRetryTurnAfterTransientLlmFailure(session.agent, {
              ...retryRecoveryOptions,
              conversationId,
              log,
              signal: runAbortSignal,
              budget: requestRetryBudget,
              onRetryScheduled,
              shouldRetry: () => !policyStopped && !connectionStopped && !clarificationStopped && !secretStopped && !browserStopped && !taskWaitStopped,
              onRetry: () => { recoveringModel = true; },
            });
            if (policyStopped || connectionStopped || clarificationStopped || secretStopped || browserStopped || taskWaitStopped) return;
            const recovered = await maybeRecoverInterruptedContext({
              agent: session.agent,
              model: resolvedModel,
              conversationId,
              transcriptRuntime,
              policy: compactionPolicy,
              systemPrompt: [systemPrompt, rootInstructions, getSessionInteractionPolicy(toolPolicyConversationId).mode === 'plan' ? PLAN_MODE_INSTRUCTIONS : ''].filter(Boolean).join('\n\n'),
              abortSignal: runAbortSignal,
              onEvent,
              recoveryState,
              onContextRecovered: () => { useAuthoritativeProjection = true; recoveringModel = true; },
            });
            if (recovered) await maybeRetryTurnAfterTransientLlmFailure(session.agent, {
              ...retryRecoveryOptions,
              conversationId, log, signal: runAbortSignal,
              budget: requestRetryBudget,
              onRetryScheduled,
              shouldRetry: () => !policyStopped && !connectionStopped && !clarificationStopped && !secretStopped && !browserStopped && !taskWaitStopped,
              onRetry: () => { recoveringModel = true; },
            });
          };
          await recoverSettledTurn();
          const capabilityCorrection = configurationCapabilityCorrection(
            session.getAllTools().filter(tool => tool.exposure !== 'hidden').map(tool => tool.name),
            userMessageToPromptText(userMessage), lastAssistantPlainText(session),
            session.agent.state.messages.slice(configurationTurnStart));
          if (capabilityCorrection && !policyStopped && !connectionStopped && !clarificationStopped && !secretStopped && !browserStopped && !taskWaitStopped
            && !runAbortSignal.aborted && !isAssistantTurnFailed(session.agent) && !isAssistantTurnAborted(session.agent)) {
            await session.sendCustomMessage({ customType: 'configuration_capability_current', content: capabilityCorrection, display: false }, { triggerTurn: true });
            await session.agent.waitForIdle();
            await recoverSettledTurn();
          }
          const hasEmptyVisibleReply = !sentVisibleMessage && !connectionStopped && !clarificationStopped
            && !secretStopped && !browserStopped && !taskWaitStopped
            && !runAbortSignal.aborted && !isAssistantTurnFailed(session.agent) && !isAssistantTurnAborted(session.agent)
            && (lastAssistantMessage(session.agent.state.messages) === previousAssistant
              || !lastAssistantPlainText(session)?.trim()
              || lastAssistantPlainText(session)?.trim() === NO_REPLY);
          if (hasEmptyVisibleReply) {
            const fallbackReply = params.turnPolicy?.resolveFallbackAssistantText?.()?.trim();
            if (fallbackReply) {
              const synthesized: AssistantMessage = {
                role: 'assistant',
                content: [{ type: 'text', text: fallbackReply }],
                api: resolvedModel.api,
                provider: resolvedModel.provider,
                model: resolvedModel.id,
                usage: {
                  input: 0,
                  output: 0,
                  cacheRead: 0,
                  cacheWrite: 0,
                  totalTokens: 0,
                  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
                },
                stopReason: 'stop',
                timestamp: Date.now(),
              };
              piSm.appendMessage(synthesized);
              session.agent.state.messages = [...session.agent.state.messages, synthesized];
              onEvent?.({ type: 'message_start', runId, message: synthesized });
              onEvent?.({ type: 'message_end', runId, message: synthesized });
            }
          }
          if (needsVisibleReply() && !policyStopped
            && !runAbortSignal.aborted && !isAssistantTurnFailed(session.agent)
            && !isAssistantTurnAborted(session.agent)) {
            await session.sendCustomMessage({
              customType: 'visible_reply_required',
              content: 'The direct user message still needs a visible response in this conversation. Answer it now. If it is unclear, ask one short clarifying question. Do not output NO_REPLY.',
              display: false,
            }, { triggerTurn: true });
            await session.agent.waitForIdle();
            await recoverSettledTurn();
          }
          const recallCorrection = recallAnswerCorrection(systemPrompt, lastAssistantPlainText(session));
          if (recallCorrection && !policyStopped && !connectionStopped && !clarificationStopped && !secretStopped && !browserStopped && !taskWaitStopped
            && !runAbortSignal.aborted && !isAssistantTurnFailed(session.agent) && !isAssistantTurnAborted(session.agent)) {
            await session.sendCustomMessage({ customType: 'recall_grounding_correction', content: recallCorrection, display: false }, { triggerTurn: true });
            await session.agent.waitForIdle();
            await recoverSettledTurn();
            recallGroundingFailed = Boolean(recallAnswerCorrection(systemPrompt, lastAssistantPlainText(session)));
            piSm.appendCustomEntry('memory.recall-grounding', { runId, status: recallGroundingFailed ? 'failed' : 'corrected' });
          }
          const memoryCorrection = implicitMemoryClaimCorrection(userMessageToPromptText(userMessage), lastAssistantPlainText(session),
            session.agent.state.messages.slice(configurationTurnStart));
          if (memoryCorrection && !policyStopped && !connectionStopped && !clarificationStopped && !secretStopped && !browserStopped && !taskWaitStopped
            && !runAbortSignal.aborted && !isAssistantTurnFailed(session.agent) && !isAssistantTurnAborted(session.agent)) {
            await session.sendCustomMessage({ customType: 'memory_claim_correction', content: memoryCorrection, display: false }, { triggerTurn: true });
            await session.agent.waitForIdle();
            await recoverSettledTurn();
            memoryClaimFailed = Boolean(implicitMemoryClaimCorrection(userMessageToPromptText(userMessage), lastAssistantPlainText(session),
              session.agent.state.messages.slice(configurationTurnStart)));
            piSm.appendCustomEntry('memory.claim-grounding', { runId, status: memoryClaimFailed ? 'failed' : 'corrected' });
          }
          // One bounded continuation closes accidental early completion without
          // forcing impossible checks or bypassing user cancellation and budgets.
          if ((params.verifyChanges ?? false) && !policyStopped && !connectionStopped && !clarificationStopped && !secretStopped && !browserStopped && !taskWaitStopped && !runAbortSignal.aborted
            && !isAssistantTurnFailed(session.agent) && !isAssistantTurnAborted(session.agent)) {
            const pending = await verification.pendingContext();
            if (pending && !runAbortSignal.aborted) {
              await session.sendCustomMessage({
                customType: 'coding_verification', content: pending, display: false,
              }, { triggerTurn: true });
              await session.agent.waitForIdle();
              await recoverSettledTurn();
            }
          }
        }),
        timeoutMs,
        {
          abortSignal: runAbortSignal,
          timeoutExtensionMs: params.timeoutExtensionMs,
          onTimeout: reason => turnDeadline.abort(reason),
        },
      );

      if (
        !browserStopped
        && browserUsedInTurn
        && !browserClosedInTurn
        && !connectionStopped
        && !clarificationStopped
        && !secretStopped
        && !taskWaitStopped
        && !policyStopped
        && !runAbortSignal.aborted
        && !isAssistantTurnFailed(session.agent)
        && !isAssistantTurnAborted(session.agent)
      ) {
        const assistantText = lastAssistantPlainText(session)?.trim() ?? '';
        const barrier = detectBrowserTakeoverBarrier(lastBrowserObservation);
        const assistantAskedForTakeover = detectAssistantTakeoverIntent(assistantText);
        const blockedByBarrier = Boolean(barrier) && detectAssistantBarrierBlocker(assistantText);
        if (assistantAskedForTakeover || blockedByBarrier) {
          const browserTool = liveTools.get('browser_use');
          if (browserTool) {
            const preferZh = assistantText ? /[\u4e00-\u9fff]/.test(assistantText) : true;
            const category = barrier?.category ?? inferTakeoverCategory({
              reason: assistantText,
              url: lastBrowserObservation?.url ?? lastBrowserUrl,
              observation: lastBrowserObservation,
            });
            const reason = barrier
              ? (preferZh ? barrier.defaultReasonZh : barrier.defaultReasonEn)
              : (preferZh
                ? '请在浏览器中完成当前操作，完成后点击「完成并交还」继续任务。'
                : 'Complete the required step in the browser, then click "Done, hand back" to resume.');
            try {
              await runWithEmbeddedExecutionSession(
                conversationId,
                () => browserTool.execute(
                  `auto-takeover:${runId}`,
                  {
                    action: 'request_user',
                    category,
                    reason,
                    ...(lastBrowserTarget ? { browserTarget: lastBrowserTarget } : {}),
                  },
                  runAbortSignal,
                ),
                runId,
              );
              if (isBrowserAssistanceSuspended(conversationId, runId)) {
                browserStopped = true;
                autoTakeoverTriggered = true;
                browserNotice = reason;
                log.info(
                  { conversationId, runId, category, assistantAskedForTakeover, barrierDetected: Boolean(barrier) },
                  'Auto-triggered browser takeover to keep live session open',
                );
              }
            } catch (err) {
              log.warn({ err, conversationId, runId }, 'Auto-triggered browser takeover failed');
            }
          }
        }
      }

      if (browserStopped) {
        const wait = browserAssistance(conversationId);
        browserNotice ??= wait?.checkpoint.reason.slice(0, 500);
        const existingReply = lastAssistantPlainText(session)?.trim();
        const manualTakeover = Boolean(
          wait?.toolCallId.startsWith('managed-takeover:') || wait?.toolCallId.startsWith('embedded-takeover:'),
        );
        if (!manualTakeover && (!autoTakeoverTriggered || !existingReply)) {
          const preferZh = existingReply
            ? /[\u4e00-\u9fff]/.test(existingReply)
            : !browserNotice || /[\u4e00-\u9fff]/.test(browserNotice);
          const text = formatTakeoverNotice({
            category: wait?.checkpoint.category,
            reason: browserNotice,
            url: wait?.checkpoint.url,
            language: preferZh ? 'zh' : 'en',
          });
          const notice: AssistantMessage = { role: 'assistant', content: [{ type: 'text', text }],
            api: resolvedModel.api, provider: resolvedModel.provider, model: resolvedModel.id,
            usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
            stopReason: 'stop', timestamp: Date.now() };
          runner.piSm.appendMessage(notice);
          session.agent.state.messages = [...session.agent.state.messages, notice];
          onEvent?.({ type: 'message_start', runId, message: notice });
          onEvent?.({ type: 'message_end', runId, message: notice });
        }
        runner.piSm.appendCustomEntry('browser_assistance_required', {
          runId,
          waitId: wait?.id,
          ...(autoTakeoverTriggered ? { autoTriggered: true } : {}),
        });
      }
      if (connectionStopped) runner.piSm.appendCustomEntry('connection_required', { runId, conversationId });
      if (clarificationStopped) runner.piSm.appendCustomEntry('clarification_required', { runId, conversationId });
      if (secretStopped) runner.piSm.appendCustomEntry('secret_request_required', { runId, conversationId });
      runner.piSm.appendCustomEntry('coding_verification', {
        runId, workspace: workspaceDir, required: params.verifyChanges ?? false,
        workspaceSnapshotStarted: verification.workspaceSnapshotStarted,
        ...(runAbortSignal.aborted ? verification.capturedSummary() : await verification.summary()),
      });

      const canFallbackAfterTurnFailure = () => {
        const trimmed = stripTrailingErrorAssistantMessages(session.agent.state.messages);
        const failedMessages = session.agent.state.messages.slice(trimmed.length);
        const hasExecutedFailedCall = failedMessages.some(message => message.role === 'assistant'
          && Array.isArray(message.content) && message.content.some(block =>
            block.type === 'toolCall' && (!block.id || executedToolCallIds.has(block.id))));
        return !hasExecutedFailedCall && canResumeAfterModelFailure(trimmed, {
          allowFailedReadTools: ACCEPTANCE_REPAIR_READ_TOOLS,
          allowAcknowledgedFailedTools: true,
          allowSupersededAbortedTurns: true,
        });
      };

      if (runAbortSignal.aborted) {
        quarantineReason ??= 'aborted_turn_quarantine';
        return { ok: false, retryable: false, terminationReason: resolveAgentAbortReason(runAbortSignal.reason), errorMessage: 'aborted' };
      }
      if (isAssistantTurnAborted(session.agent)) {
        quarantineReason ??= 'aborted_turn_quarantine';
        return {
          ok: false,
          retryable: canFallbackAfterTurnFailure(),
          terminationReason: 'provider_error',
          errorMessage: `Model request was interrupted while the agent run was still active; automatic recovery could not complete. ${getAssistantTurnErrorMessage(session.agent) ?? 'Provider returned an aborted stream.'}`,
          lastAssistantText: lastAssistantPlainText(session),
        };
      }
      if ((policyStopped && !policyCompleted) || lengthRecoveryExhausted || lastAssistantMessage(session.agent.state.messages)?.stopReason === 'length') {
        return { ok: false, retryable: false, errorMessage: policyStopReason ?? 'Assistant response was truncated before completion',
          stopReason: policyStopped ? 'policy_limit' : 'response_truncated',
          lastAssistantText: lastAssistantPlainText(session) };
      }
      if (isAssistantTurnFailed(session.agent)) {
        return {
          ok: false,
          retryable: canFallbackAfterTurnFailure(),
          terminationReason: 'provider_error',
          errorMessage: classifyLlmFailure(getAssistantTurnErrorMessage(session.agent) ?? '') === 'aborted'
            ? `Model request was interrupted while the agent run was still active; automatic recovery could not complete. ${getAssistantTurnErrorMessage(session.agent)}`
            : getAssistantTurnErrorMessage(session.agent) ?? 'Assistant turn failed',
          lastAssistantText: lastAssistantPlainText(session),
        };
      }

      if (recallGroundingFailed) return { ok: false, retryable: false, errorMessage: 'Historical source citations could not be verified', lastAssistantText: lastAssistantPlainText(session) };
      if (memoryClaimFailed) return { ok: false, retryable: false, errorMessage: 'Memory save claim has no verified receipt', lastAssistantText: lastAssistantPlainText(session) };

      if (needsVisibleReply()) {
        return { ok: false, retryable: false, errorMessage: 'Assistant did not produce a visible reply' };
      }

      runner.piSm.appendCustomEntry('xopc.model-selection', {
        runId,
        model: `${session.agent.state.model?.provider ?? resolvedModel.provider}/${session.agent.state.model?.id ?? resolvedModel.id}`,
        thinkingLevel: session.agent.state.thinkingLevel,
      });
      params.onTurnMessagesSynced?.([...session.agent.state.messages]);
      return {
        ok: true,
        ...(browserStopped ? { stopReason: 'browser_assistance_required' as const }
          : connectionStopped
            ? { stopReason: 'connection_required' as const }
            : clarificationStopped
              ? { stopReason: 'clarification_required' as const }
              : secretStopped
                ? { stopReason: 'secret_request_required' as const }
                : {}),
        lastAssistantText: lastAssistantPlainText(session),
      };
    } finally {
      session.agent.finishTurn = baseFinishTurn;
      restorePrepareNextTurn();
      restorePrepareNextTurn = undefined;
      restorePrepareRequest();
      restorePrepareRequest = undefined;
      restoreTransformContext();
      restoreTransformContext = undefined;
      runAbortSignal.removeEventListener('abort', abortListener);
    }
  } catch (err) {
    if (err instanceof EmbeddedRunConflictError) {
      const em = err.message;
      log.warn({ conversationId, runId, activeRunId: err.activeRunId }, `Embedded run rejected: ${em}`);
      onEvent?.({ type: 'error', content: em, runId });
      return { ok: false, retryable: false, errorMessage: em };
    }
    if (isAgentTurnUnsettledError(err)) {
      quarantineReason = 'unsettled_after_timeout';
    } else if (isAgentTurnTimeoutError(err) || params.abortSignal?.aborted || runLease?.signal.aborted) {
      quarantineReason ??= 'aborted_turn_quarantine';
    }
    const em = err instanceof Error ? err.message : String(err);
    log.error({ err, conversationId, runId, phase: 'embedded_run_end',
      terminationReason: isAgentTurnTimeoutError(err) ? 'deadline_exceeded'
        : params.abortSignal?.aborted ? resolveAgentAbortReason(params.abortSignal.reason) : 'runtime_error',
    }, `Embedded run failed: ${em}`);
    onEvent?.({ type: 'error', content: em, runId });
    return { ok: false, terminationReason: isAgentTurnTimeoutError(err) ? 'deadline_exceeded'
      : params.abortSignal?.aborted ? resolveAgentAbortReason(params.abortSignal.reason) : 'runtime_error', errorMessage: em };
  } finally {
    restorePrepareNextTurn?.();
    restorePrepareRequest?.();
    restoreTransformContext?.();
    restoreToolHooks?.();
    runLease?.release();
    unsubscribe?.();
    try {
      runner?.piSm.flushPendingToolResults?.();
    } catch {
      /* ignore */
    }
    runner?.piSm.setActiveTurnId?.(null);
    runner?.piSm.setInterruptedByRestart?.(false);
    if (quarantineReason) {
      evictEmbeddedSessionRunner(transcriptRuntime.runtimeId, quarantineReason);
    }
    runner?.release();
  }
}

export { abortEmbeddedRun, queueEmbeddedSteer } from './runs.js';

async function recoverContext(...args: Parameters<typeof recoverContextUntraced>) {
  return traceOperation('context.compaction', () => recoverContextUntraced(...args));
}
