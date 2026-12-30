import { currentDeviceExecutionActor } from '../../endpoint-tools/execution-actor.js';
import { hasGatewayScope } from '../security/gateway-scopes.js';
import type { RealtimeAudience } from '../../realtime/broker.js';
import { getBrowserResumeInput, isBrowserAssistanceSuspended, requireBrowserAssistance } from '../../browser/assistance.js';
import { isBrowserInputFormSuspended } from '../../browser/input-forms.js';
import { getSecretResumeInput } from '../../storage/sqlite/secret-request-repository.js';
import {
  detectAssistantTakeoverIntent,
  inferTakeoverCategory,
} from '../../browser/takeover-detection.js';
import { getConnectionResumeInput, isConnectionSuspended } from '../../storage/sqlite/connection-wait-repository.js';
import { isClarificationSuspended } from '../../storage/sqlite/clarification-wait-repository.js';
import { isSecretRequestSuspended } from '../../storage/sqlite/secret-request-repository.js';
import crypto from 'crypto';
import type { TurnOrigin } from '@xopcai/endpoint-tools-protocol';
import { isBrowserToolActivityId, parseAsyncHandleCompletionMessage, parseTurnOutcome } from '@xopcai/gateway-contract';
import { getAsyncHandleWakeupInput } from '../../agent/async-handles/wakeup.js';

import type { AgentService } from '../../agent/service.js';
import type { Config } from '../../config/schema.js';
import type { MessageBus } from '../../infra/bus/index.js';
import { prependEnvelopeTimestamp } from '../../channels/envelope-timestamp.js';
import { resolveWebchatConversationId } from '../resolve-webchat-session-key.js';
import type { SessionIndex } from '../../session/index.js';
import type { SessionMetadata } from '../../session/types.js';
import {
  createLogger,
  inboundCorrelationMetadataFromAsyncLogContext,
  updateAsyncLogContext,
} from '../../utils/logger.js';
import { getConversationRouting } from '../../routing/session-key.js';
import { recordExplicitRelationshipFollowUp } from '../../user-model/relationship-continuity.js';
import { markdownNotificationPreview } from '../../notifications/plain-text.js';
import { resolveExecutionContext } from '../../tasks/execution-context.js';
import { TaskConversationRepository } from '../../tasks/task-conversation-repository.js';
import { TaskOriginRepository } from '../../tasks/task-origin-repository.js';
import { TaskRunCoordinator } from '../../tasks/task-run-coordinator.js';
import { TaskRunRepository } from '../../tasks/task-run-repository.js';
import { resolveAssistantOrchestrationConfig } from '../../config/schema/assistant.js';
import {
  appendTranscriptEntry,
  deleteRunStreamCheckpoint,
  getUiSurface,
  isXopcDatabaseOpen,
  updateInteractionStateFromMessage,
  upsertRunStreamCheckpoint,
} from '../../storage/sqlite/index.js';
import { buildUiSurfaceStateSnapshot } from '../../ui-surface/surface-service.js';
import type {
  AgentRunEndedEvent,
  AgentStreamRunStatus,
  TaskRunReceipt,
  SessionAudioReadyEvent,
  SessionAgentReaction,
} from '@xopcai/gateway-contract';

import { formatAgentRunErrorForClient } from '../../agent/client-error-format.js';
import {
  DEFAULT_EXTERNAL_PERMISSION_MODE,
  getExternalAgent,
  getExternalAgentDriver,
  resolveExternalSlashCommandDispositionAsync,
  runExternalHostCompactTurn,
  runExternalProjectTurn,
  type ExternalDelegatedTaskContext,
  type ExternalPromptMode,
  type TurnCheckpointDiff,
} from '../../agent/external/index.js';

import { ChatStreamMapper } from '../chat-stream/mapper.js';
import { runLiveStatusNarrator } from '../chat-stream/live-status-narrator.js';
import { coalesceThinkingDeltas } from '../chat-stream/thinking-delta-coalescer.js';
import type { ChatStreamEvent } from '../chat-stream/protocol.js';
import { MAX_CHAT_ATTACHMENTS } from '../chat-limits.js';
import type { UserTurnAttachment } from '../user-turn-input.js';
import type { ResolvedMessageReplyTo } from '@xopcai/gateway-contract';
import type { AgentSourceContext } from '../../agent/source-context/types.js';
import { describeActiveExecution, type ActiveExecution } from './active-execution.js';
import { listTaskUpdateTriggers } from '../../storage/sqlite/session-input-repository.js';
import { isAssistantConversation } from '../../assistant/repository.js';
import {
  buildEngineeredDelegateOpening,
  shouldEmitEngineeredOpening,
  type EngineeredDelegateReceipt,
} from '../../assistant/engineered-opening.js';
import { recordAssistantPerformance } from '../../assistant/performance.js';
import { findSessionInputByRunId } from '../../storage/sqlite/session-input-repository.js';
import { resolveAgentTurnTimeoutMs } from '../../agent/orchestration/run-agent-turn-with-timeout.js';
import type { AgentReactionService } from '../agent-reactions/reaction.js';
const log = createLogger('Gateway:Service');

export type RunGatewayAgentYield = ChatStreamEvent;

export type RunGatewayAgentOptions = {
  inputReceivedAtMs?: number;
  inputIdentity?: { inputId: string; clientMessageId: string };
  signal?: AbortSignal;
  runId?: string;
  deadlineAtMs?: number;
  taskRunId?: string;
  sourceContexts?: AgentSourceContext[];
  replyTo?: ResolvedMessageReplyTo;
  presentation?: 'voice';
};

export type RunGatewayAgentDeps = {
  getConfig: () => Config;
  agentService: AgentService;
  bus: MessageBus;
  runAbortControllers: Map<string, AbortController>;
  activeWebchatRunBySession: Map<string, string>;
  activeExecutionBySession: Map<string, ActiveExecution>;
  sessionIndex: SessionIndex;
  emit: (type: string, payload: unknown) => void;
  publishRealtime: (topic: string, event: string, data: unknown, audience?: RealtimeAudience) => void;
  completeRealtimeTopic: (topic: string) => void;
  reactions?: AgentReactionService;
};

/**
 * @param runOptions.signal — When set (e.g. client disconnect), aborts in-flight generation and persists partial output.
 */
export async function *runGatewayAgent(
  deps: RunGatewayAgentDeps,
  message: string,
  channel: string,
  chatId: string,
  origin: TurnOrigin,
  attachments?: UserTurnAttachment[],
  thinking?: string,
  runOptions?: RunGatewayAgentOptions,
): AsyncGenerator<RunGatewayAgentYield, { status: string; summary: string; responseText?: string }, unknown> {
  const runStartedAtMs = Date.now();
  const runStartedMonotonic = performance.now();
  const inputReceivedAtMs = runOptions?.inputReceivedAtMs ?? runStartedAtMs;
  let firstTextSeen = false;
  let awaitingAnswerText = true;
  let reactionWindow: AbortController | undefined;
  let narrationWindow: AbortController | undefined;
  let activeToolCount = 0;
  let streamCheckpointSeq = 0;
  let lastStreamCheckpointAtMs = 0;
  let streamTextPreview = '';
  let streamActiveToolName: string | undefined;
  const cappedAttachments =
    attachments && attachments.length > MAX_CHAT_ATTACHMENTS
      ? attachments.slice(0, MAX_CHAT_ATTACHMENTS)
      : attachments;
  if (attachments && cappedAttachments && attachments.length > cappedAttachments.length) {
    log.debug(
      { dropped: attachments.length - cappedAttachments.length, max: MAX_CHAT_ATTACHMENTS },
      'Attachments capped for webchat',
    );
  }

  const runId = runOptions?.runId ?? crypto.randomUUID();
  const runTopic = `${runOptions?.presentation === 'voice' ? 'voice-run' : 'run'}:${runId}`;
  const {
    agentService,
    bus,
    runAbortControllers,
    activeWebchatRunBySession,
    activeExecutionBySession,
    sessionIndex: sessionIndexFromDeps,
    emit,
    publishRealtime,
    completeRealtimeTopic,
  } = deps;
  const sessionIndex = sessionIndexFromDeps;
  let taskRun: TaskRunCoordinator | undefined;
  let taskRunStatus: TaskRunReceipt['status'] = 'failed';
  let taskRunSummary = 'Agent run ended unexpectedly';
  let terminalStatus: AgentStreamRunStatus = 'error';
  let runTopicCompleted = false;

  let webchatConversationId: string | undefined;
  let webchatTranscriptId: string | undefined;
  let webchatMetadata: SessionMetadata | undefined;
  if (channel === 'webchat') {
    const resolved = resolveWebchatConversationId({ conversationId: chatId });
    if (resolved.ok === false) {
      throw new Error(resolved.error);
    }
    webchatConversationId = resolved.conversationId;
    const meta = await sessionIndex.getSessionMetadata(webchatConversationId);
    if (!meta) {
      throw new Error('Session not found; submit a start input command first');
    }
    webchatTranscriptId = meta?.transcriptId;
    webchatMetadata = meta;
    if (!runAbortControllers.has(runId)) runAbortControllers.set(runId, new AbortController());
    if (runAbortControllers.get(runId)!.signal.aborted || runOptions?.signal?.aborted
      || (runOptions?.taskRunId && new TaskRunRepository().get(runOptions.taskRunId)?.status === 'cancelled')) {
      runAbortControllers.delete(runId);
      completeRealtimeTopic(runTopic);
      return { status: 'aborted', summary: 'Interrupted before startup' };
    }
  }

  const streamConversationId = webchatConversationId ?? chatId;
  const personalTurn = channel === 'webchat' && isAssistantConversation(streamConversationId);
  const inputId = personalTurn ? findSessionInputByRunId(streamConversationId, runId)?.id : undefined;
  const asyncHandleTrigger = origin.type === 'system' && origin.source === 'internal'
    ? (parseAsyncHandleCompletionMessage(message) ?? undefined)
    : undefined;
  const isAsyncHandleWakeup = Boolean(asyncHandleTrigger)
    || (origin.type === 'system' && origin.source === 'internal'
      && Boolean(webchatConversationId && getAsyncHandleWakeupInput(webchatConversationId, runId)));
  const isBrowserResume = Boolean(webchatConversationId && getBrowserResumeInput(webchatConversationId, runId));
  const isSecretResume = Boolean(webchatConversationId && getSecretResumeInput(webchatConversationId, runId));
  if (webchatConversationId) {
    if (!webchatMetadata) throw new Error('Session metadata is unavailable');
    const parsedSession = getConversationRouting(webchatConversationId);
    if (!parsedSession) throw new Error('Resolved webchat session key is invalid');
    const isAutomationOrigin = origin.type === 'system' && origin.source === 'automation';
    if (!getConnectionResumeInput(webchatConversationId, runId) && !isBrowserResume && !isSecretResume && !isAsyncHandleWakeup && !isAutomationOrigin) {
      updateInteractionStateFromMessage({ conversationId: webchatConversationId, message });
      void recordExplicitRelationshipFollowUp({
        conversationId: webchatConversationId,
        message,
      }).catch((err) => {
        log.warn({ err, conversationId: webchatConversationId }, 'Failed to record explicit follow-up memory');
      });
    }
    const executionContext = resolveExecutionContext({
      runId,
      conversationId: webchatConversationId,
      channel,
      metadata: webchatMetadata,
    });
    taskRun = TaskRunCoordinator.start({
      runId: runOptions?.taskRunId ?? runId,
      context: executionContext,
      inputOrigin: origin,
      fallbackObjective: message,
      timeoutMs: executionContext.taskId ? resolveAgentTurnTimeoutMs(deps.getConfig(), webchatConversationId) : undefined,
    });
  }
  const mapper = new ChatStreamMapper({ runId, conversationId: streamConversationId, channel,
    userText: isAsyncHandleWakeup || isBrowserResume || isSecretResume ? undefined : message,
    ...(isAssistantConversation(streamConversationId) ? { textSurface: 'conversation' as const } : {}),
    startsNewBubble: isAsyncHandleWakeup || (origin.type === 'system' && (origin.source === 'task_update' || origin.source === 'ui_surface')),
    ...(origin.type === 'system' && origin.source === 'task_update' && webchatConversationId
      ? { taskTrigger: listTaskUpdateTriggers(webchatConversationId).get(runId) } : {}),
    ...(asyncHandleTrigger ? { asyncHandleTrigger } : {}) });
  const externalAgent = webchatMetadata && getExternalAgent(webchatMetadata.agentId);
  const interactionActor = externalAgent && webchatConversationId
    ? currentDeviceExecutionActor(webchatConversationId, runId)
    : undefined;
  let registeredActiveWebchatRun = false;
  const captureTaskEvent = (event: ChatStreamEvent): void => {
    if (event.type === 'tool_start') {
      taskRun?.captureToolStart(event.payload.toolName, event.payload.activity);
      return;
    }
    if (event.type === 'tool_end') {
      taskRun?.captureToolEnd(event.payload.toolName);
      return;
    }
    if (event.type === 'assistant_message_start') {
      taskRun?.captureResponding();
      return;
    }
    if (event.type === 'task_plan_updated') {
      taskRun?.capturePlan(event.payload.items);
      return;
    }
    if (event.type === 'turn_plan') {
      taskRun?.capturePlan(event.payload.plan.map((item) => ({ title: item.step, status: item.status })));
      return;
    }
    if (event.type === 'turn_outcome') {
      taskRun?.captureOutcome(event.payload);
      return;
    }
    if (event.type === 'patch_applied') {
      taskRun?.capturePatch(event.payload.added, event.payload.removed);
      return;
    }
  };
  const emitAndYield = function *(events: ChatStreamEvent[]): Generator<ChatStreamEvent> {
    for (const event of events) {
      const firstText = !firstTextSeen && event.type === 'assistant_delta' && Boolean(event.payload.delta.trim());
      if (event.type === 'tool_start') {
        activeToolCount += 1;
        awaitingAnswerText = true;
      }
      if (event.type === 'tool_end') activeToolCount = Math.max(0, activeToolCount - 1);
      if (event.type === 'thinking_delta') awaitingAnswerText = true;
      if (event.type === 'assistant_delta' && event.payload.delta.trim() && activeToolCount === 0) {
        awaitingAnswerText = false;
      }
      const reactionClosed = firstText || event.type === 'clarify_request' || event.type === 'secret_request' || event.type === 'review'
        || event.type === 'error' || event.type === 'run_end';
      if (reactionClosed) reactionWindow?.abort();
      if (
        event.type === 'clarify_request'
        || event.type === 'secret_request'
        || event.type === 'error'
        || event.type === 'run_end'
      ) {
        narrationWindow?.abort();
      }
      if (firstText) {
        firstTextSeen = true;
        const latencyMs = performance.now() - runStartedMonotonic;
        const queueMs = Math.max(0, runStartedAtMs - inputReceivedAtMs);
        log.info({ conversationId: streamConversationId, runId, channel, phase: 'first_response_text',
          latencyMs, inputToTextMs: queueMs + latencyMs, queueMs }, 'Gateway first response text ready');
        if (personalTurn) recordAssistantPerformance({ phase: 'first_text', conversationId: streamConversationId,
          inputId, runId, durationMs: queueMs + latencyMs, status: 'success' });
      }
      if (taskRun) captureTaskEvent(event);
      if (channel === 'webchat') {
        const audience = externalAgent && interactionActor && event.type === 'clarify_request'
          ? { principalId: interactionActor.principalId, scope: 'workspace.write' as const }
          : undefined;
        publishRealtime(runTopic, event.type, event, audience);
        streamCheckpointSeq += 1;
        if (event.type === 'assistant_delta' && typeof event.payload.delta === 'string') {
          streamTextPreview = `${streamTextPreview}${event.payload.delta}`.slice(-4_000);
        } else if (event.type === 'tool_start') {
          streamActiveToolName = event.payload.toolName;
        } else if (event.type === 'tool_end') {
          streamActiveToolName = undefined;
        }
        const nowMs = Date.now();
        if (isXopcDatabaseOpen()) {
          if (event.type === 'run_end') {
            try { deleteRunStreamCheckpoint(runId); } catch { /* ignore */ }
          } else if (
            event.type === 'tool_start'
            || event.type === 'tool_end'
            || nowMs - lastStreamCheckpointAtMs >= 2_000
          ) {
            lastStreamCheckpointAtMs = nowMs;
            try {
              upsertRunStreamCheckpoint({
                runId,
                conversationId: streamConversationId,
                transcriptId: webchatTranscriptId,
                lastSeq: streamCheckpointSeq,
                snapshot: {
                  phase: streamActiveToolName ? 'tool' : firstTextSeen ? 'responding' : 'thinking',
                  activeToolName: streamActiveToolName ?? null,
                  activeToolCount,
                  textPreview: streamTextPreview,
                },
                now: nowMs,
              });
            } catch {
              /* non-fatal checkpoint failure */
            }
          }
        }
        if (event.type === 'ui_surface') {
          const latestSurface = getUiSurface(event.payload.surfaceId);
          if (latestSurface) {
            publishRealtime('gateway', 'ui_surface.updated', buildUiSurfaceStateSnapshot(latestSurface));
          }
        }
      }
      yield event;
    }
  };
  try {
    yield* emitAndYield(mapper.start());

    if (channel === 'webchat' && webchatConversationId) {
      const conversationId = webchatConversationId;
      updateAsyncLogContext({
        conversationId,
        ...(webchatTranscriptId ? { transcriptId: webchatTranscriptId } : {}),
      });

      const stampedMessage = externalAgent || message.trimStart().startsWith('/')
        ? message
        : prependEnvelopeTimestamp(message, agentService.resolveUserTimezoneForSession(conversationId));

      const runAbort = runAbortControllers.get(runId);
      if (!runAbort) {
        throw new Error('run abort controller missing for webchat');
      }
      if (runOptions?.taskRunId && new TaskRunRepository().get(runOptions.taskRunId)?.status === 'cancelled') {
        runAbort.abort();
      }
      const mergedSignal = runOptions?.signal
        ? AbortSignal.any([runOptions.signal, runAbort.signal])
        : runAbort.signal;

      agentService.beginInboundTurn(conversationId);
      if (!activeWebchatRunBySession.has(conversationId)) {
        activeWebchatRunBySession.set(conversationId, runId);
        activeExecutionBySession.set(conversationId, describeActiveExecution({
          conversationId,
          runId,
          origin,
          taskRunId: runOptions?.taskRunId,
        }));
        registeredActiveWebchatRun = true;
        publishRealtime('sessions', 'run.started', { conversationId, runId, ...runOptions?.inputIdentity });
        const identity = runOptions?.inputIdentity;
        const reactions = deps.reactions;
        const reactionsEnabled = () => reactions?.isEnabled(webchatMetadata!.agentId, deps.getConfig()) === true;
        if (personalTurn && reactions && webchatTranscriptId && !runOptions?.presentation && !runOptions?.taskRunId
          && identity && origin.type === 'endpoint' && reactionsEnabled()) {
          const target = { ...identity, conversationId, runId, transcriptId: webchatTranscriptId,
            actorAgentId: webchatMetadata!.agentId };
          const publish = (reaction: SessionAgentReaction): void => {
            publishRealtime('sessions', 'session.agent-reaction', reaction);
          };
          reactionWindow = new AbortController();
          void reactions.consider({ target, text: message, started: runStartedMonotonic,
            signal: AbortSignal.any([mergedSignal, reactionWindow.signal]),
            eligible: reactionsEnabled, publish }).catch(() => {});
        }
        if (channel === 'webchat' && webchatMetadata && !runOptions?.taskRunId && origin.type !== 'system'
          && !message.trimStart().startsWith('/')
          && process.env.XOPC_LIVE_STATUS_LLM !== 'false') {
          narrationWindow = new AbortController();
          const narratorSignal = AbortSignal.any([mergedSignal, narrationWindow.signal]);
          void runLiveStatusNarrator({
            conversationId,
            runId,
            agentId: webchatMetadata.agentId,
            signal: narratorSignal,
            isActive: () => awaitingAnswerText || activeToolCount > 0,
            getSnapshot: () => mapper.getLiveStatusSnapshot(),
            emit: (narrated) => {
              const event = mapper.emitNarratedLiveStatus(narrated);
              if (event) publishRealtime(runTopic, event.type, event);
            },
          }).catch(() => {});
        }
      }
      let streamError: string | undefined;
      let embeddedAborted = false;
      try {
        if (externalAgent && (!externalAgent.enabled || externalAgent.deletedAt || !webchatTranscriptId)) {
          const driver = getExternalAgentDriver(externalAgent.execution.kind);
          throw new Error(`This ${driver.label} Agent is unavailable.`);
        }
        let externalSessionModelOverride: string | undefined;
        let externalSessionThinkingLevel: string | undefined = thinking;
        let externalSessionServiceTier: string | undefined;
        if (externalAgent) {
          agentService.enqueueProvisionalSessionTitle(conversationId, message);
          const sessionCfg = await agentService.sessionInspector.agentConfig(conversationId).catch(() => null);
          const driver = getExternalAgentDriver(externalAgent.execution.kind);
          const candidateModel = sessionCfg?.model?.trim();
          if (candidateModel && candidateModel !== driver.defaultModelName) {
            externalSessionModelOverride = candidateModel;
          }
          if (!externalSessionThinkingLevel && sessionCfg?.thinkingLevel) {
            externalSessionThinkingLevel = sessionCfg.thinkingLevel;
          }
          if (sessionCfg?.serviceTier?.trim()) {
            externalSessionServiceTier = sessionCfg.serviceTier.trim();
          }
        }
        const externalSlash = externalAgent && webchatTranscriptId
          ? await resolveExternalSlashCommandDispositionAsync(externalAgent.execution, message)
          : undefined;
        let effectiveTranscriptId = webchatTranscriptId;
        let externalTurnContent = message;
        if (
          externalAgent
          && webchatTranscriptId
          && externalSlash?.owner === 'host'
          && externalSlash.action === 'reset'
          && externalSlash.args
        ) {
          const resetRes = await agentService.resetSession(conversationId);
          if (resetRes?.transcriptId) {
            effectiveTranscriptId = resetRes.transcriptId;
            updateAsyncLogContext({ conversationId, transcriptId: effectiveTranscriptId });
          }
          emit('session.updated', { key: conversationId });
          externalTurnContent = externalSlash.args;
        }
        const routeExternalHostToDirect =
          externalSlash?.owner === 'host'
          && (
            externalSlash.action === 'watch'
            || externalSlash.action === 'abort'
            || (externalSlash.action === 'reset' && !externalSlash.args)
          );
        const orchestrationCfg = resolveAssistantOrchestrationConfig(deps.getConfig());
        const delegatedTaskContext: ExternalDelegatedTaskContext | undefined = (() => {
          if (!externalAgent || !taskRun || !webchatConversationId) return undefined;
          if (!orchestrationCfg.externalDelegatedHitlEnabled) return undefined;
          const originConversationId = new TaskOriginRepository().getConversationId(taskRun.taskId);
          if (!originConversationId) return undefined;
          const convState = new TaskConversationRepository().getState(taskRun.taskId);
          const runRecord = new TaskRunRepository().get(taskRun.runId);
          const worktreeEnvironmentId = typeof runRecord?.executorRef?.worktreeEnvironmentId === 'string'
            ? runRecord.executorRef.worktreeEnvironmentId
            : undefined;
          const worktreeRoot = typeof runRecord?.executorRef?.worktreeRoot === 'string'
            ? runRecord.executorRef.worktreeRoot
            : undefined;
          return {
            taskId: taskRun.taskId,
            taskRunId: taskRun.runId,
            originConversationId,
            assignmentEpoch: convState?.assignmentEpoch ?? 0,
            principalId: interactionActor?.principalId ?? 'local-owner',
            permissionCeiling: externalAgent.execution.permissionMode ?? DEFAULT_EXTERNAL_PERMISSION_MODE,
            ...(worktreeRoot ? { worktreeRoot } : {}),
            ...(worktreeEnvironmentId ? { worktreeEnvironmentId } : {}),
            onHitlRequested: (payload) => {
              publishRealtime('sessions', 'session.task_hitl_requested', payload);
              emit('task.hitl.requested', payload);
            },
            onHitlResolved: (payload) => {
              publishRealtime('sessions', 'session.task_hitl_resolved', payload);
              emit('task.hitl.resolved', payload);
            },
          };
        })();
        const externalPromptMode: ExternalPromptMode = delegatedTaskContext
          ? 'delegated_task'
          : interactionActor && hasGatewayScope(interactionActor.scopes, 'workspace.write')
            ? 'interactive_direct'
            : 'headless_unattended';
        const eventStream = externalAgent && effectiveTranscriptId && !routeExternalHostToDirect
          ? externalSlash?.owner === 'host' && externalSlash.action === 'compact'
            ? runExternalHostCompactTurn({
                conversationId,
                transcriptId: effectiveTranscriptId,
                agentId: externalAgent.id,
                runtimeKind: externalAgent.execution.kind,
                content: message,
                runId,
                signal: mergedSignal,
              })
            : runExternalProjectTurn({
                conversationId,
                transcriptId: effectiveTranscriptId,
                agentId: externalAgent.id,
                execution: externalAgent.execution,
                instructions: externalAgent.profile?.instructions,
                modelOverride: externalSessionModelOverride,
                thinkingLevel: externalSessionThinkingLevel,
                serviceTierOverride: externalSessionServiceTier,
                onTitleUpdated: (title) => agentService.applyExternalSessionTitle(conversationId, title),
                content: externalTurnContent,
                attachments: cappedAttachments,
                sourceContexts: runOptions?.sourceContexts,
                replyTo: runOptions?.replyTo,
                hasAttachmentsOrContext: Boolean(runOptions?.sourceContexts?.some(context => context.kind !== 'device_context' && context.kind !== 'chat_schedule')),
                runId,
                clientMessageId: runOptions?.inputIdentity?.clientMessageId,
                signal: mergedSignal,
                interactionActor,
                promptMode: externalPromptMode,
                delegatedTask: delegatedTaskContext,
                softSuspendMs: orchestrationCfg.externalSoftSuspendMs,
                parkedResumeEnabled: orchestrationCfg.externalParkedResumeEnabled,
                headless: externalPromptMode === 'headless_unattended',
              })
          : agentService.turnDispatcher.processDirectStreaming(
          stampedMessage,
          conversationId,
          origin,
          cappedAttachments,
          thinking,
          {
            signal: mergedSignal, runId, deadlineAtMs: runOptions?.deadlineAtMs, gatewayRunStartedMonotonic: runStartedMonotonic, sourceContexts: runOptions?.sourceContexts, replyTo: runOptions?.replyTo, clientMessageId: runOptions?.inputIdentity?.clientMessageId, presentation: runOptions?.presentation,
            onDeferredAudio: (audio) => {
              const event: SessionAudioReadyEvent = { conversationId, runId, ...audio, createdAtMs: Date.now() };
              publishRealtime('sessions', 'session.audio_ready', event);
              emit('session.transcript_updated', { key: conversationId });
            },
          },
        );

        let externalBrowserUsed = false;
        let externalBrowserClosed = false;
        let externalHitlParked = false;
        let lastExternalAssistantText = '';
        let engineeredDelegateReceipt: EngineeredDelegateReceipt | undefined;
        const mappedEvents = (async function* (): AsyncGenerator<ChatStreamEvent> {
          for await (const event of eventStream) {
            if (personalTurn && event.type === 'tool_execution_end' && event.toolName === 'delegate_task' && !event.isError) {
              try {
                const parts = (event.result as { content?: Array<{ type?: string; text?: string }> } | undefined)?.content ?? [];
                const rawText = parts.find((p) => p.type === 'text' && typeof p.text === 'string')?.text ?? '';
                const jsonSlice = rawText.trim().split('\n\n<!--')[0]?.trim() ?? '';
                if (jsonSlice.startsWith('{')) {
                  const parsed = JSON.parse(jsonSlice) as {
                    ok?: boolean;
                    task?: { id?: string; title?: string };
                    taskId?: string;
                    action?: string;
                  };
                  if (parsed.ok === true) {
                    if (parsed.task?.id) {
                      engineeredDelegateReceipt = { taskId: parsed.task.id, title: parsed.task.title, action: 'submit' };
                    } else if (parsed.taskId && parsed.action) {
                      engineeredDelegateReceipt = { taskId: parsed.taskId, action: 'follow_up' };
                    }
                  }
                }
              } catch { /* Ignore non-JSON delegate_task tool outputs. */ }
            }
            if (externalAgent) {
              if (event.type === 'external_hitl_parked') {
                externalHitlParked = true;
                continue;
              }
              if (event.type === 'turn_outcome' && event.checkpointDiff && taskRun) {
                taskRun.captureExternalCheckpointDiff(event.checkpointDiff as TurnCheckpointDiff);
              }
              if (event.type === 'tool_execution_start' && typeof event.toolName === 'string' && isBrowserToolActivityId(event.toolName)) {
                externalBrowserUsed = true;
                const args = event.args as { action?: unknown; code?: unknown } | undefined;
                externalBrowserClosed = args?.action === 'close'
                  || (typeof args?.code === 'string' && /\bpage\.close\s*\(/.test(args.code));
              }
              if (event.type === 'tool_execution_end' && typeof event.toolName === 'string' && isBrowserToolActivityId(event.toolName)) {
                const details = (event.result as { details?: { closed?: unknown } } | undefined)?.details;
                if (details?.closed === true) externalBrowserClosed = true;
              }
              if ((event.type === 'message_end' || event.type === 'assistant_snapshot') && event.message && typeof event.message === 'object') {
                const msg = event.message as { role?: unknown; content?: unknown };
                if (msg.role === 'assistant' && Array.isArray(msg.content)) {
                  const text = msg.content
                    .filter((part): part is { type: 'text'; text: string } => Boolean(part && typeof part === 'object' && (part as { type?: unknown }).type === 'text' && typeof (part as { text?: unknown }).text === 'string'))
                    .map(part => part.text)
                    .join('\n')
                    .trim();
                  if (text) lastExternalAssistantText = text;
                }
              }
            }
            if (event.type === 'error') streamError ??= String(event.content ?? event.message ?? 'Agent run failed');
            if (event.type === 'turn_outcome' && parseTurnOutcome(event.outcome)?.status === 'failed') {
              streamError = parseTurnOutcome(event.outcome)?.summary ?? streamError ?? 'Agent run failed';
            }
            if (event.type === 'turn_outcome' && parseTurnOutcome(event.outcome)?.summary === 'aborted') embeddedAborted = true;
            yield* mapper.map(event);
          }
        })();
        for await (const event of coalesceThinkingDeltas(mappedEvents)) {
          yield* emitAndYield([event]);
        }

        if (
          personalTurn
          && !streamError
          && !mergedSignal.aborted
          && !embeddedAborted
          && shouldEmitEngineeredOpening({
            enabled: orchestrationCfg.engineeredOpeningEnabled,
            firstTextSeen,
            receipt: engineeredDelegateReceipt,
            conversationId,
          })
        ) {
          const zh = /[\u4e00-\u9fff]/.test(message) || /[\u4e00-\u9fff]/.test(engineeredDelegateReceipt?.title ?? '');
          const openingText = buildEngineeredDelegateOpening({ receipt: engineeredDelegateReceipt!, zh });
          const openingMessageId = `msg_${runId.replace(/[^a-zA-Z0-9_-]/g, '_')}_opening`;
          const openingTs = Date.now();
          if (webchatConversationId && isXopcDatabaseOpen()) {
            try {
              appendTranscriptEntry(webchatConversationId, {
                role: 'assistant',
                content: [{ type: 'text', text: openingText }],
                api: 'openai-completions',
                provider: 'xopc-engineered',
                model: 'engineered-opening',
                usage: {
                  input: 0,
                  output: 0,
                  cacheRead: 0,
                  cacheWrite: 0,
                  totalTokens: 0,
                  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
                },
                stopReason: 'stop',
                timestamp: openingTs,
              } as never);
              emit('session.transcript_updated', { key: webchatConversationId });
            } catch (err) {
              log.warn({ err, conversationId: webchatConversationId, runId }, 'Failed to persist engineered delegate opening');
            }
          }
          yield* emitAndYield([
            {
              type: 'assistant_message_start',
              runId,
              conversationId: streamConversationId,
              timestamp: openingTs,
              payload: { messageId: openingMessageId },
            },
            {
              type: 'assistant_delta',
              runId,
              conversationId: streamConversationId,
              timestamp: openingTs,
              payload: { messageId: openingMessageId, delta: openingText },
            },
            {
              type: 'assistant_message_end',
              runId,
              conversationId: streamConversationId,
              timestamp: openingTs,
              payload: { messageId: openingMessageId, presentation: 'answer' },
            },
          ]);
        }

        if (
          externalAgent
          && externalBrowserUsed
          && !externalBrowserClosed
          && !streamError
          && !mergedSignal.aborted
          && !embeddedAborted
          && !isBrowserAssistanceSuspended(conversationId, runId)
          && !isBrowserInputFormSuspended(conversationId, runId)
        ) {
          const runtime = agentService.getBrowserRuntime();
          const liveHandle = runtime.getLiveHandle(conversationId);
          const extensionTab = runtime.getExtensionAssistanceTarget?.(conversationId);
          const browserSessionId = liveHandle?.sessionId ?? runtime.getSessionId(conversationId);
          const assistantAskedForTakeover = detectAssistantTakeoverIntent(lastExternalAssistantText);
          if (
            browserSessionId
            && runtime.supportsUserTakeover
            && (liveHandle || extensionTab)
            && assistantAskedForTakeover
          ) {
            const url = liveHandle?.getUrl() || '';
            const title = (liveHandle ? await liveHandle.getTitle().catch(() => '') : '') || '';
            const preferZh = lastExternalAssistantText ? /[\u4e00-\u9fff]/.test(lastExternalAssistantText) : true;
            const category = inferTakeoverCategory({
              reason: lastExternalAssistantText,
              url,
            });
            const reason = preferZh
              ? '请在浏览器中完成当前操作，完成后点击「完成并交还」继续任务。'
              : 'Complete the required step in the browser, then click "Done, hand back" to resume.';
            try {
              requireBrowserAssistance(conversationId, runId, `auto-takeover:${runId}`, {
                browserTarget: extensionTab ? 'chrome' : undefined,
                toolSurface: 'mcp',
                browserSessionId,
                category,
                reason,
                url,
                title,
                extensionTab,
              });
              runtime.pinSession(conversationId);
              runtime.recordTakeover(conversationId, { browserSessionId, reason, url });
              log.info(
                { conversationId, runId, category, assistantAskedForTakeover },
                'Auto-triggered browser takeover for external agent to keep live session open',
              );
            } catch (err) {
              log.warn({ err, conversationId, runId }, 'Auto-triggered browser takeover failed for external agent');
            }
          }
        }

        const connectionSuspended = isConnectionSuspended(conversationId, runId);
        const clarificationSuspended = isClarificationSuspended(conversationId, runId);
        const secretSuspended = isSecretRequestSuspended(conversationId, runId);
        const browserSuspended = isBrowserAssistanceSuspended(conversationId, runId) || isBrowserInputFormSuspended(conversationId, runId);
        const assistanceSuspended = browserSuspended || externalHitlParked;
        const suspended = connectionSuspended || clarificationSuspended || secretSuspended || assistanceSuspended;
        const cancelled = !assistanceSuspended && (mergedSignal.aborted || embeddedAborted);
        const endStatus = cancelled ? 'cancelled' : suspended ? 'suspended' : streamError ? 'error' : 'success';
        const endSummary = cancelled
          ? 'Interrupted'
          : connectionSuspended
            ? 'Waiting for connection'
            : clarificationSuspended || secretSuspended || assistanceSuspended
              ? 'Waiting for user input'
              : streamError ?? 'Message processed successfully';
        taskRunStatus = cancelled ? 'cancelled' : streamError ? 'failed' : 'succeeded';
        terminalStatus = endStatus;
        taskRunSummary = endSummary;
        yield* emitAndYield(mapper.end(endStatus, endSummary));
        completeRealtimeTopic(runTopic);
        runTopicCompleted = true;
        const responseText = externalAgent ? mapper.getLastAssistantText() : agentService.getLastAssistantPlainText(conversationId);
        return {
          status: cancelled ? 'aborted' : suspended ? 'suspended' : streamError ? 'error' : 'ok',
          summary: endSummary,
          responseText,
        };
      } catch (error) {
        if (mergedSignal.aborted) {
          const assistanceSuspended = isBrowserAssistanceSuspended(conversationId, runId) || isBrowserInputFormSuspended(conversationId, runId);
          if (assistanceSuspended) {
            terminalStatus = 'suspended';
            taskRunStatus = 'succeeded';
            taskRunSummary = 'Waiting for user input';
            yield* emitAndYield(mapper.end('suspended', 'Waiting for user input'));
            completeRealtimeTopic(runTopic);
            runTopicCompleted = true;
            return { status: 'suspended', summary: 'Waiting for user input' };
          }
          terminalStatus = 'cancelled';
          taskRunStatus = 'cancelled';
          taskRunSummary = 'Interrupted';
          yield* emitAndYield(mapper.end('cancelled', 'Interrupted'));
          completeRealtimeTopic(runTopic);
          runTopicCompleted = true;
          return { status: 'aborted', summary: 'Interrupted' };
        }
        const em = error instanceof Error ? error.message : String(error);
        log.error(
          {
            err: error,
            errorMessage: em,
            phase: 'gateway.agent_run',
            conversationId,
            runId,
            channel: 'webchat',
          },
          `Agent processing failed: ${em}`,
        );
        streamError = em;
        taskRunStatus = 'failed';
        terminalStatus = 'error';
        taskRunSummary = em;
        const errorContent = formatAgentRunErrorForClient(streamError, {
          error,
          projectId: webchatMetadata?.projectId,
        });
        yield* emitAndYield(mapper.error(errorContent));
        yield* emitAndYield(mapper.end('error', streamError));
        completeRealtimeTopic(runTopic);
        runTopicCompleted = true;
        return { status: 'error', summary: streamError };
      } finally {
        reactionWindow?.abort();
        narrationWindow?.abort();
        if (mergedSignal.aborted && terminalStatus !== 'suspended') {
          terminalStatus = 'cancelled';
          taskRunStatus = 'cancelled';
          taskRunSummary = 'Interrupted';
        }
        if (registeredActiveWebchatRun && activeWebchatRunBySession.get(conversationId) === runId) {
          activeWebchatRunBySession.delete(conversationId);
          activeExecutionBySession.delete(conversationId);
          publishRealtime('sessions', 'run.completed', { conversationId, runId, status: terminalStatus, ...runOptions?.inputIdentity });
        }
        runAbortControllers.delete(runId);
        const assistantPlainText = externalAgent ? mapper.getLastAssistantText() : agentService.getLastAssistantPlainText(conversationId);
        const reviewHint = agentService.takeTaskReviewStreamHint(conversationId);
        try {
          if (externalAgent) {
            emit('session.transcript_updated', { key: conversationId });
            agentService.enqueueAutoSessionTitleAfterTurn(conversationId);
          }
          const completionPayload = {
            conversationId,
            channel: 'webchat' as const,
            chatId: conversationId,
            inboundUserText: message,
            assistantPlainText,
            aborted: mergedSignal.aborted,
            ...(streamError !== undefined ? { streamError } : {}),
            skipTaskReview: Boolean(externalAgent)
              || terminalStatus === 'suspended'
              || (origin.type === 'system' && origin.source === 'automation')
              || (reviewHint?.skipTaskReview ?? false),
            outboundMetadata: {},
          };
          if (mergedSignal.aborted) {
            void agentService.outboundCoordinator.emitSessionTurnComplete(completionPayload).catch((completionErr) => {
              log.warn(
                { err: completionErr, conversationId },
                `Session turn complete failed: ${completionErr instanceof Error ? completionErr.message : String(completionErr)}`,
              );
            });
          } else {
            await agentService.outboundCoordinator.emitSessionTurnComplete(completionPayload);
          }
        } catch (completionErr) {
          log.warn(
            { err: completionErr, conversationId },
            `Session turn complete failed: ${completionErr instanceof Error ? completionErr.message : String(completionErr)}`,
          );
        }
        agentService.endInboundTurn(conversationId);
      }
    }

    const correlationMeta = inboundCorrelationMetadataFromAsyncLogContext();
    await bus.publishInbound({
      channel,
      sender_id: 'gateway',
      chat_id: chatId,
      content: message,
      ...(correlationMeta ? { metadata: correlationMeta } : {}),
    });

    const messageId = `msg_${runId.replace(/[^a-zA-Z0-9_-]/g, '_')}_1`;
    yield* emitAndYield([
      {
        type: 'assistant_message_start',
        runId,
        conversationId: streamConversationId,
        timestamp: Date.now(),
        payload: { messageId },
      },
      {
        type: 'assistant_delta',
        runId,
        conversationId: streamConversationId,
        timestamp: Date.now(),
        payload: { messageId, delta: 'Processing...\n' },
      },
    ]);
    await new Promise((resolve) => setTimeout(resolve, 1000));
    yield* emitAndYield([
      {
        type: 'assistant_delta',
        runId,
        conversationId: streamConversationId,
        timestamp: Date.now(),
        payload: { messageId, delta: 'Done\n' },
      },
      {
        type: 'assistant_message_end',
        runId,
        conversationId: streamConversationId,
        timestamp: Date.now(),
        payload: { messageId, presentation: 'answer' },
      },
    ]);
    yield* emitAndYield(mapper.end('success', 'Message processed'));
    taskRunStatus = 'succeeded';
    taskRunSummary = 'Message processed';
    return { status: 'ok', summary: 'Message processed' };
  } catch (error) {
    const em = error instanceof Error ? error.message : String(error);
    taskRunStatus = 'failed';
    terminalStatus = 'error';
    taskRunSummary = em;
    log.error(
      {
        err: error,
        errorMessage: em,
        phase: 'gateway.agent_run',
        runId,
        channel,
        chatId,
      },
      `Agent run failed: ${em}`,
    );
    if (channel === 'webchat' && !runTopicCompleted) {
      yield* emitAndYield(mapper.error(formatAgentRunErrorForClient(em, {
        error,
        projectId: webchatMetadata?.projectId,
      })));
      yield* emitAndYield(mapper.end('error', em));
      completeRealtimeTopic(runTopic);
      runTopicCompleted = true;
      return { status: 'error', summary: em };
    }
    throw error;
  } finally {
    reactionWindow?.abort();
    if (personalTurn) recordAssistantPerformance({ phase: 'turn_complete', conversationId: streamConversationId,
      inputId, runId, durationMs: Math.max(0, runStartedAtMs - inputReceivedAtMs) + performance.now() - runStartedMonotonic,
      status: terminalStatus === 'success' ? 'success' : terminalStatus === 'cancelled' ? 'cancelled' : 'error' });
    if (taskRun) {
      try {
        taskRun.finalize({
          status: taskRunStatus,
          summary: taskRunSummary,
          assistantText: mapper.getLastAssistantText(),
        });
      } catch (err) {
        const errorMessage = err instanceof Error ? err.message : String(err);
        log.warn({ err, runId }, `Task run finalization failed: ${errorMessage}`);
      }
    }
    if (webchatConversationId) {
      const metaAfter = await sessionIndex.getSessionMetadata(webchatConversationId).catch(() => undefined);
      const responsePreview = terminalStatus === 'success'
        ? markdownNotificationPreview(mapper.getLastAssistantText(), 180)
        : '';
      if (metaAfter?.name) {
        emit('session.updated', { key: webchatConversationId, name: metaAfter.name });
      }
      const endedEvent: AgentRunEndedEvent = {
        schemaVersion: 1,
        runId,
        conversationId: webchatConversationId,
        status: terminalStatus,
        completedAtMs: Date.now(),
        target: { kind: 'chat', conversationId: webchatConversationId },
        source: 'webchat',
        ...(metaAfter?.name?.trim() ? { sessionTitle: metaAfter.name.trim().slice(0, 100) } : {}),
        ...(responsePreview ? { responsePreview } : {}),
      };
      emit('agent.run.ended', endedEvent);
    }
  }
}
