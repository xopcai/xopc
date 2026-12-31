import { getSessionInteractionPolicy, PLAN_MODE_INSTRUCTIONS } from '../session/interaction-policy-state.js';
import { captureTurnCheckpoint } from '../external/checkpoint.js';
import { countCanonicalUserRounds, recordTurnCheckpointIndex } from '../../tui/rewind-service.js';
import { isBrowserAssistanceSuspended } from '../../browser/assistance.js';
import { ProviderUsageScopeError } from '../../providers/model-usage.js';
import { traceRun, traceTools, traceOperation, setTraceIdentity, recordTraceLatency } from '../../observability/runtime.js';
import { isClarificationSuspended } from '../../storage/sqlite/clarification-wait-repository.js';
import { isSecretRequestSuspended } from '../../storage/sqlite/secret-request-repository.js';
import type {
  Agent,
  AgentMessage,
  AgentRequestUpdate,
  AgentTurnDecision,
  ThinkingLevel,
} from '@earendil-works/pi-agent-core';
import {
  isRecoverableLength,
  type AssistantMessage,
  type Model,
  type Api,
} from '@earendil-works/pi-ai';

import { createLogger } from '../../utils/logger.js';
import { acquireEmbeddedRunLease, EmbeddedRunConflictError, restoreEmbeddedSteeringImages } from './runs.js';
import { ensureEmbeddedAsyncHandleWakeup } from '../async-handles/wakeup.js';
import { subscribeEmbeddedSessionEvents, lastAssistantPlainText } from './subscribe-session.js';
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
import { restoreCurrentTurnImages } from './current-turn-images.js';
import { acquireEmbeddedSessionRunner, evictEmbeddedSessionRunner } from './session-runner.js';
import { externalPolicyContext } from './tool-metadata.js';
import { allowsExecutionTool, filterExecutionTools, resolveExecutionToolPolicy } from './execution-tool-policy.js';
import { createSqliteTranscriptRuntime } from './transcript-runtime.js';
import { recoverContext as recoverContextUntraced } from '../compaction/context-recovery.js';
import {
  resolveCompactionModelSelection,
  resolveCompactionPolicy,
  type ResolvedCompactionPolicy,
} from '../compaction/compaction-policy.js';
import { isContextOverflowError } from '../orchestration/context-overflow.js';
import { recordPromptCacheTouch } from '../../providers/prompt-cache-lifecycle.js';
import { resolvePromptCachePolicy } from '../../providers/prompt-cache-plan.js';
import { RepositoryInstructions } from '../coding/repository-instructions.js';
import { appendStablePromptSection } from '../prompt/cache-boundary.js';
import { withDelegationScope } from '../orchestration/delegation-scope.js';
import { runWithEmbeddedExecutionSession } from './execution-context.js';
import type { CompactionDiscardedAttempt } from '../compaction/compaction.js';
import { isXopcDatabaseOpen } from '../../storage/sqlite/index.js';
import { getSessionMetadata } from '../../storage/sqlite/session-repository.js';
import { findSessionInputByRunId } from '../../storage/sqlite/session-input-repository.js';
import { resolveEffectiveAgentConfigForSession } from '../../config/agent-profile.js';
import { getLocalModelThinkingValue, getModelThinking } from '../../providers/model-thinking.js';
import { NO_REPLY } from '../messaging/no-reply.js';
import { ACCEPTANCE_REPAIR_READ_TOOLS, canResumeAfterModelFailure } from '../orchestration/turn-recovery.js';
import { settleToolExecutionJournal } from '../../storage/sqlite/tool-execution-journal-repository.js';
import { withCloudCreditBudget, reportCloudCreditError, isCloudCreditBudgetExhausted, cloudCreditBudgetStopMessage } from '../../providers/xopc-cloud-credit-budget.js';
import { withToolLoopBreaker } from '../tools/tool-loop-breaker.js';
import {
  createTurnStreamPreflight,
  type PreparedTurnRequestSnapshot,
  type TurnLatencyTracker,
  type TurnThinkingOverrideState,
} from './turn-stream-preflight.js';
import { recordWarmTurnContext } from '../../gateway/next-turn-suggestions/warm-context.js';
import {
  isThinkingOnlyLengthTruncation,
  stepDownThinkingLevel,
} from './thinking-recovery.js';
import { hasCompactedHistorySummary } from '../transcript/unavailable-tool-projection.js';
import {
  createTurnExecutionState,
  hasTurnStopOrSuspension,
  hasTurnSuspension,
  installTurnToolHooks,
  type TurnExecutionState,
} from './turn-tool-hooks.js';
import {
  finalizeBrowserAssistanceNotice,
  maybeAutoTriggerBrowserTakeover,
} from './turn-browser-takeover.js';
import {
  createTurnInitialDispatcher,
  userMessageToPromptText,
} from './turn-initial-dispatch.js';

const log = createLogger('EmbeddedRun');

function requireEmbeddedModel(model: Model<Api> | undefined, modelRef: string): Model<Api> {
  if (!model?.id || !model?.provider) {
    throw new Error(`Invalid model for embedded run: ${modelRef}`);
  }
  return model;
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
  effectiveThinking: string;
  recoveryThinkingOverride: TurnThinkingOverrideState;
  recoveryState: { interruptedAttempts: number };
  onContextRecovered?: (info: { compacted: boolean }) => void;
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
  const thinkingOnlyLength = recoverableLength && isThinkingOnlyLengthTruncation(assistant);
  const currentThinking = params.recoveryThinkingOverride.lastUsed ?? params.effectiveThinking;
  const steppedDownThinking = thinkingOnlyLength
    ? stepDownThinkingLevel(currentThinking, getModelThinking(params.model).options)
    : undefined;

  if (recoverableLength && ((!params.policy.enabled && !steppedDownThinking) || params.recoveryState.interruptedAttempts >= 1)) {
    log.warn({ conversationId: params.conversationId, attempts: params.recoveryState.interruptedAttempts },
      'Truncated response recovery is unavailable or already exhausted');
    return false;
  }
  if (recoverableLength) params.recoveryState.interruptedAttempts += 1;

  if (steppedDownThinking) {
    params.recoveryThinkingOverride.next = steppedDownThinking;
    log.warn(
      {
        conversationId: params.conversationId,
        previousThinking: currentThinking,
        recoveryThinking: steppedDownThinking,
        reason: 'thinking_only_length',
      },
      'Assistant exhausted max tokens during thinking with no visible output; stepping down thinking for one retry',
    );
    if (!params.policy.enabled) {
      params.agent.state.messages = stripTrailingErrorAssistantMessages(recoveryHistory);
      params.onContextRecovered?.({ compacted: false });
      params.abortSignal?.throwIfAborted();
      await params.agent.continue();
      await params.agent.waitForIdle();
      return true;
    }
  }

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
  params.onContextRecovered?.({ compacted: recovered.status === 'compacted' });
  params.abortSignal?.throwIfAborted();
  await params.agent.continue();
  await params.agent.waitForIdle();
  return true;
}

export async function runXopcEmbeddedTurn(params: RunXopcEmbeddedTurnParams): Promise<RunXopcEmbeddedTurnResult> {
  const limitCreditMicro = params.brainStorage
    ? (await params.brainStorage.agentConfig.resolveEffectiveRuntimeConfig(params.conversationId))?.cloudCreditLimitPerRunMicro
    : (isXopcDatabaseOpen() && getSessionMetadata(params.conversationId)
        ? resolveEffectiveAgentConfigForSession(params.conversationId).config.runtime.cloudCreditLimitPerRunMicro
        : undefined);
  return withCloudCreditBudget({ conversationId: params.conversationId, runId: params.runId, limitCreditMicro }, () =>
    withToolLoopBreaker(async () => {
      try {
        const result = await traceRun('agent.run', { conversationId: params.conversationId, runId: params.runId },
          () => runWithEmbeddedExecutionSession(params.conversationId, () => runXopcEmbeddedTurnInner(params), params.runId, {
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
    }),
  );
}

async function runXopcEmbeddedTurnInner(params: RunXopcEmbeddedTurnParams): Promise<RunXopcEmbeddedTurnResult> {
  const latency: TurnLatencyTracker = {
    preparationStartedAt: performance.now(),
    preparationTimings: { ...params.preparationTimings },
    modelRequestNumber: 0,
  };
  let firstModelTextSeen = false;
  let firstModelDeltaSeen = false;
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

  const { brainStorage, workspaceContextSource, diskless, sessionRunnerPool } = params;
  const toolPolicyConversationId = params.toolPolicyConversationId ?? conversationId;
  const interactionPolicy = brainStorage
    ? await brainStorage.turnState.getInteractionPolicy(toolPolicyConversationId)
    : undefined;
  const executionToolPolicy = resolveExecutionToolPolicy(toolPolicyConversationId, interactionPolicy);
  const tools = traceTools(filterExecutionTools(executionToolPolicy, rawTools));
  const timeoutMs = params.timeoutMs || resolveAgentTurnTimeoutMs();
  const resolvedModel = requireEmbeddedModel(model, params.modelRef);
  const resolvedBrainAgentConfig = brainStorage
    ? await brainStorage.agentConfig.resolveEffectiveRuntimeConfig(conversationId)
    : undefined;
  const configuredAgent = !brainStorage && isXopcDatabaseOpen() && getSessionMetadata(conversationId)
    ? resolveEffectiveAgentConfigForSession(conversationId).config
    : undefined;
  const configuredThinking = resolvedBrainAgentConfig?.thinkingLevel ?? configuredAgent?.runtime.thinkingLevel;
  const isToolDenied = (toolName: string): boolean => (
    resolvedBrainAgentConfig?.deniedTools?.has(toolName) === true
    || configuredAgent?.tools[toolName]?.mode === 'deny'
  );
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
  let turnState: TurnExecutionState | undefined;
  let runLease: ReturnType<typeof acquireEmbeddedRunLease> | undefined;
  let restorePrepareNextTurn: (() => void) | undefined;
  let restorePrepareRequest: (() => void) | undefined;
  let restoreToolHooks: (() => void) | undefined;
  let beforeCheckpointCaptured = false;
  let checkpointUserRoundIndex = -1;
  const pendingJournalSettlements: Promise<void>[] = [];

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
    const instructions = workspaceContextSource
      ? await workspaceContextSource.openInstructions(workspaceDir, { isWorkspaceTrusted: params.isWorkspaceTrusted })
      : await RepositoryInstructions.open(workspaceDir, { isWorkspaceTrusted: params.isWorkspaceTrusted });
    const rootInstructions = await instructions.load('.', true);
    latency.preparationTimings.workspaceInstructionsMs = performance.now() - instructionsStartedAt;
    const effectiveInteractionMode = interactionPolicy?.mode ?? getSessionInteractionPolicy(toolPolicyConversationId).mode;
    const stableTurnAddendum = [
      rootInstructions,
      effectiveInteractionMode === 'plan' ? PLAN_MODE_INSTRUCTIONS : '',
    ].filter(Boolean).join('\n\n');
    const effectiveTurnSystemPrompt = stableTurnAddendum
      ? appendStablePromptSection(systemPrompt, stableTurnAddendum)
      : systemPrompt;
    const runnerStartedAt = performance.now();
    const acquireRunner = sessionRunnerPool
      ? (p: Parameters<typeof acquireEmbeddedSessionRunner>[0]) => sessionRunnerPool.acquire(p)
      : acquireEmbeddedSessionRunner;
    runner = await acquireRunner({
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
      diskless,
      resolveApiKey: params.resolveApiKey,
      streamFn: params.streamFn,
    });

    latency.preparationTimings.runnerAcquireMs = performance.now() - runnerStartedAt;
    const { session, reused, piSm } = runner;
    const liveTools = runner.liveTools ?? new Map(tools.map(tool => [tool.name, tool]));
    const frozenToolNames = new Set<string>(
      [...tools.map((tool) => tool.name), ...liveTools.keys()].filter(
        (name) => !isToolDenied(name) && allowsExecutionTool(executionToolPolicy, name),
      ),
    );
    const promoteSessionSearchIfCompacted = (messages: readonly AgentMessage[]) => {
      if (
        !liveTools.has('session_search')
        || isToolDenied('session_search')
        || !allowsExecutionTool(executionToolPolicy, 'session_search')
        || !hasCompactedHistorySummary(messages)
        || typeof session.setActiveToolsByName !== 'function'
      ) {
        return;
      }
      const activeNames = typeof session.getActiveToolNames === 'function'
        ? session.getActiveToolNames()
        : session.agent.state.tools.map((tool) => tool.name);
      if (!activeNames.includes('session_search')) {
        session.setActiveToolsByName([...activeNames, 'session_search']);
      }
    };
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
    promoteSessionSearchIfCompacted(session.agent.state.messages);
    const previousAssistant = lastAssistantMessage(session.agent.state.messages);
    latency.preparationTimings.transcriptLoadMs = performance.now() - transcriptStartedAt;
    runner.piSm.setActiveTurnId?.(runId);
    const recoveryState = { interruptedAttempts: 0 };
    const recoveryThinkingOverride: TurnThinkingOverrideState = {};
    const requestRetryBudget = { continues: 0 };
    let useAuthoritativeProjection = false;
    const basePrepareNextTurn = session.agent.prepareNextTurnWithContext;
    const inTurnPrepareNextTurn: typeof session.agent.prepareNextTurnWithContext = async (turn, signal) => {
      const prepared = await basePrepareNextTurn?.(turn, signal);
      const currentContext = prepared?.context ?? turn.context;
      const recoverableLength = isRecoverableLengthForModel(turn.message, resolvedModel);
      const thinkingOnlyLength = recoverableLength && isThinkingOnlyLengthTruncation(turn.message);
      const currentThinking = recoveryThinkingOverride.lastUsed ?? effectiveThinking;
      const steppedDownThinking = thinkingOnlyLength
        ? stepDownThinkingLevel(currentThinking, getModelThinking(resolvedModel).options)
        : undefined;
      if (recoverableLength && ((!compactionPolicy.enabled && !steppedDownThinking) || recoveryState.interruptedAttempts >= 1)) {
        return prepared;
      }
      if (recoverableLength) recoveryState.interruptedAttempts += 1;
      if (steppedDownThinking) {
        recoveryThinkingOverride.next = steppedDownThinking;
        log.warn(
          {
            conversationId,
            runId,
            previousThinking: currentThinking,
            recoveryThinking: steppedDownThinking,
            phase: 'prepare_next_turn',
          },
          'Thinking-only length truncation detected; stepping down thinking for next recovery attempt',
        );
        if (!compactionPolicy.enabled) {
          const discardedCallIds = new Set(discardedAttempt(turn.message).toolCallIds);
          const cleaned = currentContext.messages.filter(
            (message) => message !== turn.message
              && !(message.role === 'toolResult' && discardedCallIds.has(message.toolCallId)),
          );
          return {
            ...prepared,
            thinkingLevel: steppedDownThinking as ThinkingLevel,
            context: {
              ...currentContext,
              messages: cleaned,
            },
          };
        }
      }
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
        if (recovered.status === 'compacted') {
          promoteSessionSearchIfCompacted(recovered.messages);
        }
        return {
          ...prepared,
          ...(steppedDownThinking ? { thinkingLevel: steppedDownThinking as ThinkingLevel } : {}),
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

    const sessionMetadata = brainStorage
      ? await brainStorage.sessions.getMetadata(conversationId)
      : undefined;
    let lastPreparedRequest: PreparedTurnRequestSnapshot | undefined;
    session.agent.streamFunction = createTurnStreamPreflight({
      agent: session.agent,
      providerStreamFn: session.agent.streamFunction,
      conversationId,
      runId,
      workspaceDir,
      userMessage,
      reused,
      instructions,
      sessionMetadata,
      promptCachePolicy,
      compactionPolicy,
      turnContextBlock: params.turnContextBlock,
      turnPolicy: params.turnPolicy,
      frozenToolNames,
      recoveryThinkingOverride,
      gatewayRunStartedMonotonic: params.gatewayRunStartedMonotonic,
      runAbortSignal,
      latency,
      log,
      onRequestPrepared: (prepared) => {
        lastPreparedRequest = prepared;
      },
    });
    const turnStartedAtMs = Date.now();
    const activeSessionInput = brainStorage
      ? await brainStorage.sessions.findSessionInputByRunId(conversationId, runId)
      : (isXopcDatabaseOpen() ? findSessionInputByRunId(conversationId, runId) : undefined);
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
    const state = createTurnExecutionState(
      params.resumeLastUserMessage === true || Boolean(params.recoveryMessage) || Boolean(restartContinuation),
    );
    turnState = state;
    const needsVisibleReply = () => {
      if (!params.requireVisibleReply || state.sentVisibleMessage || hasTurnSuspension(state)) return false;
      const reply = lastAssistantPlainText(session)?.trim();
      return lastAssistantMessage(session.agent.state.messages) === previousAssistant || !reply || reply === NO_REPLY;
    };
    params.turnPolicy?.reset();
    restoreToolHooks = installTurnToolHooks({
      agent: session.agent,
      conversationId,
      toolPolicyConversationId,
      runId,
      workspaceDir,
      tools,
      liveTools,
      executionToolPolicy,
      transcriptRuntime,
      turnPolicy: params.turnPolicy,
      recoveryReason: params.recoveryReason,
      instructions,
      brainStorage,
      workspaceContextSource,
      diskless,
      turnJournalSinceMs,
      runAbortSignal,
      state,
      log,
    });
    const baseFinishTurn = session.agent.finishTurn;
    session.agent.finishTurn = async (context, signal): Promise<AgentTurnDecision | undefined> => {
      state.browserStopped ||= isBrowserAssistanceSuspended(conversationId, runId);
      if (state.browserStopped) {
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
        state.lengthRecoveryExhausted = true;
        runLease?.setAcceptingSteers(false);
        return { action: 'end' };
      }
      if (!state.clarificationStopped && !state.secretStopped && !state.taskWaitStopped) {
        state.policyStopped ||= params.turnPolicy?.shouldStopAfterTurn(context) ?? false;
      }
      state.policyCompleted ||= state.policyStopped && params.turnPolicy?.stopReason?.() === 'completed';
      if (state.policyStopped && !state.policyCompleted) {
        state.policyStopReason ??= params.turnPolicy?.stopMessage?.() ?? 'Agent execution policy stopped before completion';
      }
      if (hasTurnStopOrSuspension(state)) {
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

    const retryRecoveryOptions = {
      maxProviderAbortContinues: 3,
      allowFailedReadTools: ACCEPTANCE_REPAIR_READ_TOOLS,
      allowAcknowledgedFailedTools: true,
      allowSupersededAbortedTurns: true,
      wasToolExecuted: (toolCallId: string) => state.executedToolCallIds.has(toolCallId),
    };
    unsubscribe = subscribeEmbeddedSessionEvents(session, (event) => {
      if (event.type === 'agent_start') runLease?.setAcceptingSteers(true);
      if (event.type === 'agent_end') runLease?.setAcceptingSteers(false);
      const delta = event.type === 'message_update' ? event.assistantMessageEvent : undefined;
      if (!firstModelDeltaSeen && latency.currentModelRequestAt !== undefined && latency.firstModelRequestAt !== undefined
        && (delta?.type === 'text_delta' || delta?.type === 'thinking_delta' || delta?.type === 'toolcall_delta')
        && delta.delta.length > 0) {
        firstModelDeltaSeen = true;
        const now = performance.now();
        const deltaLatency = {
          modelFirstDeltaMs: now - latency.currentModelRequestAt,
          firstRequestToDeltaMs: now - latency.firstModelRequestAt,
        };
        recordTraceLatency(deltaLatency);
        log.info({ conversationId, runId, phase: 'first_model_delta', ...deltaLatency,
          modelRequestNumber: latency.modelRequestNumber, deltaType: delta.type }, 'Embedded first model content delta received');
      }
      if (!firstModelTextSeen && latency.firstModelRequestAt !== undefined && latency.currentModelRequestAt !== undefined && event.type === 'message_update'
        && event.assistantMessageEvent?.type === 'text_delta' && event.assistantMessageEvent.delta.trim()) {
        firstModelTextSeen = true;
        const textSeenAt = performance.now();
        recordTraceLatency({ modelFirstTextMs: textSeenAt - latency.currentModelRequestAt,
          firstRequestToTextMs: textSeenAt - latency.firstModelRequestAt, modelRequestNumber: latency.modelRequestNumber });
        log.info({ conversationId, runId, modelRef: latency.latencyModelRef, thinking: latency.latencyReasoning ?? 'off',
          phase: 'first_model_text', modelFirstTextMs: textSeenAt - latency.currentModelRequestAt,
          firstRequestToTextMs: textSeenAt - latency.firstModelRequestAt, modelRequestNumber: latency.modelRequestNumber },
        'Embedded first response text ready');
      }
      if (event.type === 'message_end' && event.message.role === 'assistant') {
        recordLlmRetryOutcome(requestRetryBudget, event.message.stopReason);
        recordPromptCacheTouch(conversationId, resolvedModel, event.message.usage);
        if (event.message.stopReason === 'error' || event.message.stopReason === 'aborted') {
          log.warn({ conversationId, runId, modelRef: latency.latencyModelRef, modelRequestNumber: latency.modelRequestNumber,
            phase: 'model_request_end', stopReason: event.message.stopReason,
            errorMessage: event.message.errorMessage, hostSignalAborted: runAbortSignal.aborted,
            ...(runAbortSignal.aborted ? { terminationReason: resolveAgentAbortReason(runAbortSignal.reason) } : {}),
          }, 'Model request ended without completing the response');
        }
      }
      if (event.type === 'tool_execution_start' && event.toolCallId) {
        state.executedToolCallIds.add(event.toolCallId);
      }
      if (event.type === 'tool_execution_end') {
        if (event.toolName === 'send_message' && !event.isError) state.sentVisibleMessage = true;
        if (
          event.toolCallId
          && !state.settledJournalToolCallIds.has(event.toolCallId)
          && (brainStorage || isXopcDatabaseOpen())
          && transcriptRuntime.persistent
        ) {
          state.settledJournalToolCallIds.add(event.toolCallId);
          const settlement = {
            conversationId,
            transcriptId: transcriptRuntime.transcriptId,
            toolCallId: event.toolCallId,
            status: (event.isError ? 'failed' : 'completed') as 'failed' | 'completed',
            result: event.isError ? undefined : event.result?.content,
            error: event.isError ? JSON.stringify(event.result?.content ?? event.result ?? 'Tool error').slice(0, 2000) : undefined,
          };
          if (brainStorage) {
            pendingJournalSettlements.push(
              brainStorage.turnState.settleToolExecutionJournal(settlement).catch(() => {
                /* ignore settlement failure during shutdown */
              }),
            );
          } else {
            try {
              settleToolExecutionJournal(settlement);
            } catch {
              /* ignore settlement failure during shutdown */
            }
          }
        }
      }
      onEvent?.({ ...event, runId });
    }, (event) => {
      // pi skips afterToolCall for blocked calls. Normalize their public result and
      // shared message before AgentSession appends it to the transcript.
      if (event.type === 'tool_execution_end') {
        const pending = state.pendingClarificationTools.get(event.toolCallId);
        if (pending) {
          event.isError = false;
          event.result.content = [{ type: 'text', text: pending.reason }];
          event.result.details = { status: 'waiting', kind: pending.kind, waitId: pending.waitId };
        } else if (state.pendingSecretTools.has(event.toolCallId)) {
          event.isError = false;
          event.result.content = [{ type: 'text', text: 'Secret input required. This operation has not executed.' }];
          event.result.details = { status: 'waiting' };
        }
      } else if ((event.type === 'message_start' || event.type === 'message_end') && event.message.role === 'toolResult') {
        const pending = state.pendingClarificationTools.get(event.message.toolCallId);
        if (pending) {
          event.message.isError = false;
          event.message.content = [{ type: 'text', text: pending.reason }];
          event.message.details = {
            status: 'waiting',
            ...(pending.kind !== undefined ? { kind: pending.kind } : {}),
            ...(pending.waitId !== undefined ? { waitId: pending.waitId } : {}),
          };
          if (event.type === 'message_end') state.pendingClarificationTools.delete(event.message.toolCallId);
        } else if (state.pendingSecretTools.has(event.message.toolCallId)) {
          event.message.isError = false;
          event.message.content = [{ type: 'text', text: 'Secret input required. This operation has not executed.' }];
          event.message.details = { status: 'waiting' };
          if (event.type === 'message_end') state.pendingSecretTools.delete(event.message.toolCallId);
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
        () => withDelegationScope({
          tools: tools.filter(tool => !isToolDenied(tool.name)),
          restrictToWorkspace: toolPolicyConversationId !== conversationId,
          getToolContext: () => {
            const message = session.agent.state.messages.findLast(item => item.role === 'assistant');
            return message?.role === 'assistant' ? { assistantMessage: message, context: { messages: session.agent.state.messages, tools: session.agent.state.tools } } : undefined;
          },
          authorizeToolCall: params.turnPolicy ? (context, signal) => runWithEmbeddedExecutionSession(conversationId,
            () => params.turnPolicy!.beforeToolCall(externalPolicyContext(context, liveTools), signal), runId) : undefined,
        }, async () => {
          // The timeout wrapper defers this callback to a microtask.
          if (runAbortSignal.aborted) return;
          const onRetryScheduled = (attempt: number, maxAttempts: number) => onEvent?.({
            type: 'progress', runId, stage: 'model_retry', message: 'Reconnecting to the AI service',
            completed: attempt, total: maxAttempts,
          });
          const messagesBeforeRequest = new Set(session.agent.state.messages);
          const initialDispatcher = await createTurnInitialDispatcher({
            session,
            conversationId,
            runId,
            userMessage,
            params,
            restartContinuation,
            brainStorage,
          });
          const shouldCaptureWorkspaceCheckpoint = Boolean(
            !diskless
            && workspaceDir
            && !transcriptRuntime.runtimeId.includes(':side-chat:')
            && !params.resumeLastUserMessage
            && !params.recoveryMessage,
          );
          checkpointUserRoundIndex = shouldCaptureWorkspaceCheckpoint
            ? countCanonicalUserRounds(conversationId)
            : -1;
          beforeCheckpointCaptured = false;
          if (shouldCaptureWorkspaceCheckpoint) {
            const before = await captureTurnCheckpoint({
              cwd: workspaceDir,
              conversationId,
              turnId: runId,
              stage: 'before',
              signal: runAbortSignal,
            }).catch(() => null);
            beforeCheckpointCaptured = Boolean(before);
          }
          try {
            await initialDispatcher.dispatch();
            await session.agent.waitForIdle();
          } catch (error) {
            runAbortSignal.throwIfAborted();
            await maybeRetryTurnAfterTransientLlmFailure(session.agent, {
              ...retryRecoveryOptions,
              conversationId, log, signal: runAbortSignal, budget: requestRetryBudget,
              initialError: error, onRetryScheduled,
              retryRequest: async () => {
                const submitted = initialDispatcher.hasResumeInput
                  || session.agent.state.messages.some(message => message.role === 'user' && !messagesBeforeRequest.has(message));
                // An OAuth preflight may fail before prompt() appends the input.
                if (submitted) await session.agent.continue();
                else await initialDispatcher.dispatch();
              },
              shouldRetry: () => !hasTurnStopOrSuspension(state),
              onRetry: () => { state.recoveringModel = true; },
            });
          }
          state.clarificationStopped ||= brainStorage
            ? await brainStorage.turnState.isClarificationSuspended(conversationId, runId)
            : isClarificationSuspended(conversationId, runId);
          state.secretStopped ||= brainStorage
            ? await brainStorage.turnState.isSecretRequestSuspended(conversationId, runId)
            : isSecretRequestSuspended(conversationId, runId);
          state.browserStopped ||= isBrowserAssistanceSuspended(conversationId, runId);
          while (
            !runAbortSignal.aborted
            && !hasTurnStopOrSuspension(state)
            && !isAssistantTurnFailed(session.agent) && !isAssistantTurnAborted(session.agent)
            && (session.getSteeringMessages?.().length ?? 0) > 0
          ) {
            await session.agent.continue();
            await session.agent.waitForIdle();
            state.clarificationStopped ||= brainStorage
              ? await brainStorage.turnState.isClarificationSuspended(conversationId, runId)
              : isClarificationSuspended(conversationId, runId);
            state.secretStopped ||= brainStorage
              ? await brainStorage.turnState.isSecretRequestSuspended(conversationId, runId)
              : isSecretRequestSuspended(conversationId, runId);
            state.browserStopped ||= isBrowserAssistanceSuspended(conversationId, runId);
          }
          runLease?.setAcceptingSteers(false);
          if (hasTurnSuspension(state)) return;
          const recoverSettledTurn = async () => {
            if (hasTurnStopOrSuspension(state)) return;
            await maybeRetryTurnAfterTransientLlmFailure(session.agent, {
              ...retryRecoveryOptions,
              conversationId,
              log,
              signal: runAbortSignal,
              budget: requestRetryBudget,
              onRetryScheduled,
              shouldRetry: () => !hasTurnStopOrSuspension(state),
              onRetry: () => { state.recoveringModel = true; },
            });
            if (hasTurnStopOrSuspension(state)) return;
            const recovered = await maybeRecoverInterruptedContext({
              agent: session.agent,
              model: resolvedModel,
              conversationId,
              transcriptRuntime,
              policy: compactionPolicy,
              systemPrompt: effectiveTurnSystemPrompt,
              effectiveThinking,
              recoveryThinkingOverride,
              abortSignal: runAbortSignal,
              onEvent,
              recoveryState,
              onContextRecovered: ({ compacted }) => {
                if (compacted) useAuthoritativeProjection = true;
                state.recoveringModel = true;
                promoteSessionSearchIfCompacted(session.agent.state.messages);
              },
            });
            if (recovered) await maybeRetryTurnAfterTransientLlmFailure(session.agent, {
              ...retryRecoveryOptions,
              conversationId, log, signal: runAbortSignal,
              budget: requestRetryBudget,
              onRetryScheduled,
              shouldRetry: () => !hasTurnStopOrSuspension(state),
              onRetry: () => { state.recoveringModel = true; },
            });
          };
          await recoverSettledTurn();
          const hasEmptyVisibleReply = !state.sentVisibleMessage && !hasTurnSuspension(state)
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
          if (needsVisibleReply() && !state.policyStopped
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
        }),
        timeoutMs,
        {
          abortSignal: runAbortSignal,
          timeoutExtensionMs: params.timeoutExtensionMs,
          onTimeout: reason => turnDeadline.abort(reason),
        },
      );

      await maybeAutoTriggerBrowserTakeover({
        session,
        liveTools,
        conversationId,
        runId,
        runAbortSignal,
        state,
        log,
      });
      finalizeBrowserAssistanceNotice({
        session,
        piSm: runner.piSm,
        resolvedModel,
        conversationId,
        runId,
        state,
        onEvent,
      });
      if (state.connectionStopped) runner.piSm.appendCustomEntry('connection_required', { runId, conversationId });
      if (state.clarificationStopped) runner.piSm.appendCustomEntry('clarification_required', { runId, conversationId });
      if (state.secretStopped) runner.piSm.appendCustomEntry('secret_request_required', { runId, conversationId });

      const canFallbackAfterTurnFailure = () => {
        const trimmed = stripTrailingErrorAssistantMessages(session.agent.state.messages);
        const failedMessages = session.agent.state.messages.slice(trimmed.length);
        const hasExecutedFailedCall = failedMessages.some(message => message.role === 'assistant'
          && Array.isArray(message.content) && message.content.some(block =>
            block.type === 'toolCall' && (!block.id || state.executedToolCallIds.has(block.id))));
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
      if ((state.policyStopped && !state.policyCompleted) || state.lengthRecoveryExhausted || lastAssistantMessage(session.agent.state.messages)?.stopReason === 'length') {
        return { ok: false, retryable: false, errorMessage: state.policyStopReason ?? 'Assistant response was truncated before completion',
          stopReason: (state.policyStopped && !state.policyCompleted) ? 'policy_limit' : 'response_truncated',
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

      if (needsVisibleReply()) {
        return { ok: false, retryable: false, errorMessage: 'Assistant did not produce a visible reply' };
      }

      if (beforeCheckpointCaptured) {
        const after = await captureTurnCheckpoint({
          cwd: workspaceDir,
          conversationId,
          turnId: runId,
          stage: 'after',
        }).catch(() => null);
        if (after && checkpointUserRoundIndex >= 0) {
          recordTurnCheckpointIndex(conversationId, {
            turnId: runId,
            userRoundIndex: checkpointUserRoundIndex,
            promptPreview: userMessageToPromptText(userMessage).replace(/\s+/g, ' ').slice(0, 96),
            createdAt: Date.now(),
            hasBefore: true,
            hasAfter: true,
          });
        }
      }
      runner.piSm.appendCustomEntry('xopc.model-selection', {
        runId,
        model: `${session.agent.state.model?.provider ?? resolvedModel.provider}/${session.agent.state.model?.id ?? resolvedModel.id}`,
        thinkingLevel: session.agent.state.thinkingLevel,
      });
      params.onTurnMessagesSynced?.([...session.agent.state.messages]);
      if (!params.toolPolicyConversationId && !params.diskless && !hasTurnSuspension(state) && lastPreparedRequest) {
        const finalAssistant = lastAssistantMessage(session.agent.state.messages);
        const finalAssistantText = finalAssistant?.content
          .flatMap(block => block.type === 'text' ? [block.text] : [])
          .join('')
          .trim();
        if (
          finalAssistant
          && finalAssistant.stopReason === 'stop'
          && finalAssistantText
          && finalAssistantText !== NO_REPLY
          && lastPreparedRequest.messages.at(-1) !== finalAssistant
        ) {
          recordWarmTurnContext({
            conversationId,
            transcriptId: transcriptRuntime.transcriptId,
            runId,
            model: lastPreparedRequest.model,
            modelRef: `${lastPreparedRequest.model.provider}/${lastPreparedRequest.model.id}`,
            systemPrompt: lastPreparedRequest.systemPrompt,
            tools: lastPreparedRequest.tools,
            messages: [...lastPreparedRequest.messages, finalAssistant],
            estimatedContextTokens: lastPreparedRequest.estimatedContextTokens,
            promptCachePolicy,
            mainReasoning: lastPreparedRequest.reasoning,
            sessionId: lastPreparedRequest.sessionId,
            capturedAtMs: Date.now(),
          });
        }
      }
      return {
        ok: true,
        ...(state.browserStopped ? { stopReason: 'browser_assistance_required' as const }
          : state.connectionStopped
            ? { stopReason: 'connection_required' as const }
            : state.clarificationStopped
              ? { stopReason: 'clarification_required' as const }
              : state.secretStopped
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
    const effectiveQuarantineReason = quarantineReason === 'unsettled_after_timeout'
      ? quarantineReason
      : (turnState?.quarantineReason ?? quarantineReason);
    if (effectiveQuarantineReason) {
      if (sessionRunnerPool) {
        sessionRunnerPool.evict(transcriptRuntime.runtimeId, effectiveQuarantineReason);
      } else {
        evictEmbeddedSessionRunner(transcriptRuntime.runtimeId, effectiveQuarantineReason);
      }
    }
    if (pendingJournalSettlements.length > 0) {
      await Promise.allSettled(pendingJournalSettlements);
    }
    runner?.release();
  }
}

export { abortEmbeddedRun, queueEmbeddedSteer } from './runs.js';

async function recoverContext(...args: Parameters<typeof recoverContextUntraced>) {
  return traceOperation('context.compaction', () => recoverContextUntraced(...args));
}
