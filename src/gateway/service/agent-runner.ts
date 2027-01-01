import {
  normalizeQuestionAnswers,
  readClarificationPresentation,
  type ClarificationResponseAction,
  type ClarificationSubmission,
  type MessageReplyToInput,
  type SecretRequestView,
  type SecretSubmissionPayload,
} from '@xopcai/gateway-contract';
import { AsyncLocalStorage } from 'node:async_hooks';
import crypto from 'node:crypto';
import type { TurnOrigin } from '@xopcai/endpoint-tools-protocol';

import type { RealtimeAudience } from '../../realtime/broker.js';
import {
  findSessionInput,
  findSessionInputByRunId,
  insertSessionInput,
} from '../../storage/sqlite/session-input-repository.js';
import { isAssistantConversation } from '../../assistant/repository.js';
import type { Config } from '../../config/schema.js';
import type { MessageBus } from '../../infra/bus/index.js';
import type { AgentService } from '../../agent/service.js';
import type { ChannelManager } from '../../channels/manager.js';
import type { SessionIndex } from '../../session/index.js';
import { onConnectionWaitChanged } from '../../storage/sqlite/connection-wait-repository.js';
import { registerAsyncHandleHostHooks } from '../../agent/async-handles/wakeup.js';
import {
  canAccessExternalInteraction,
  findActiveDelegatedExternalWaitByPromptId,
  formatParkedPromptResumeMessage,
  getActiveExternalInteractionSnapshot,
  hasExternalInteraction,
  hasActiveExternalTurn,
  listActiveDelegatedExternalWaitsForOrigin,
  readExternalPromptCondition,
  rememberExternalTaskApprovalBySignature,
  resolveExternalInteraction,
  settleDelegatedExternalTaskWait,
  steerExternalTurn,
} from '../../agent/external/index.js';
import {
  EphemeralClarificationWaiter,
  type ClarificationStreamEvent,
} from '../ephemeral-clarification-waiter.js';
import {
  createClarificationWait,
  getClarification,
  getClarificationSnapshot,
  listOpenForegroundDeviceWaits,
  reopenDeviceInteraction,
  resolveClarification,
  supersedeActiveClarification,
} from '../../storage/sqlite/clarification-wait-repository.js';
import {
  cancelActiveSecretRequests,
  createSecretRequest,
  getSecretRequest,
  listSecretRequests,
  resolveSecretRequest,
} from '../../storage/sqlite/secret-request-repository.js';
import { SecretRequestError, SecretRequests } from '../../secrets/index.js';
import type { ClarifyRequestPayload, ClarifyRequestResult } from '../../agent/tools/clarify-tool.js';
import type { RequestSecretPayload, RequestSecretResult } from '../../agent/tools/request-secret-tool.js';
import type { GatewayPrincipal } from '../security/gateway-principal.js';
import { hasGatewayScope } from '../security/gateway-scopes.js';
import type { ClarificationChannelContext } from '../clarify-runtime.js';
import { getConversationRouting } from '../../storage/sqlite/conversation-repository.js';
import { currentDeviceExecutionActor, deviceExecutionPrincipalId } from '../../endpoint-tools/execution-actor.js';
import { runGatewayAgent, type RunGatewayAgentOptions } from './run-gateway-agent.js';
import { NextTurnSuggestionService } from '../next-turn-suggestions/service.js';
import { SessionContextCuratorService } from '../session-context/session-context-curator.js';
import { AgentReactionService } from '../agent-reactions/reaction.js';
import { describeActiveExecution, type ActiveExecution, type ActiveExecutionKind } from './active-execution.js';
import type { UserTurnAttachment, UserTurnInput } from '../user-turn-input.js';
import type { AgentSourceContext, TurnContextRef } from '../../agent/source-context/types.js';
import { fitSourceContextsToBudget } from '../../agent/source-context/budget.js';
import { AgentRunCancelledError } from '../../agent/orchestration/run-termination.js';
import { abortEmbeddedRun, reserveEmbeddedRunCancellation } from '../../agent/embedded/runs.js';
import { createLogger } from '../../utils/logger.js';
import { getSessionMetadata } from '../../storage/sqlite/session-read-repository.js';
import { listActiveSessionInputExecutions, listActiveSessionInputRuns } from '../../storage/sqlite/index.js';
import { runSqliteWriteTransaction } from '../../storage/sqlite/transaction.js';
import { TaskConversationRepository } from '../../tasks/task-conversation-repository.js';
import { TaskCollaborationRepository } from '../../tasks/task-collaboration-repository.js';
import { TaskApplicationService } from '../../tasks/task-application-service.js';
import { TaskRepository } from '../../tasks/task-repository.js';
import { mcpDelegatedRunPrincipal, TaskRunRepository } from '../../tasks/task-run-repository.js';
import {
  SessionInputCoordinator,
  type ReplaceLatestTurnInput,
} from './session-input-coordinator.js';

/**
 * Owns gateway agent runs, durable clarification coordination, and the
 * lifecycle-bound clarification waiter used by ephemeral side chats.
 */

const log = createLogger('Gateway:AgentRunner');

export interface GatewayAgentRunnerOptions {
  secretRequests?: SecretRequests;
  canResumeDeviceInteraction?: (conversationId: string, checkpoint: import('@xopcai/gateway-contract').DeviceInteractionCheckpoint) => boolean;
  issueDeviceGrantForApproval?: (
    conversationId: string,
    request: import('@xopcai/gateway-contract').DeviceGrantRequestCheckpoint,
  ) => { status: 'issued' } | { status: 'needs_foreground'; displayName: string } | { status: 'unavailable' };
  isDeviceForeground?: (endpointId: string) => boolean;
  afterConnectionResume?: (input: import('../../storage/sqlite/session-input-repository.js').SessionInput, status: string) => Promise<void>;
  canTransitionBrowserVaultDenyToTakeover?: (conversationId: string) => boolean;
  onBrowserVaultApprovalDecision?: (
    wait: import('@xopcai/gateway-contract').ClarificationWait,
    decision: 'approve' | 'approve_session' | 'deny',
  ) => void;
  onSessionInputSettled?: (input: {
    conversationId: string;
    sessionInputId: string;
    agentRunId: string;
    status: string;
    summary?: string;
    error?: string;
  }) => void;
  validateConnectionResume?: (input: import('../../storage/sqlite/session-input-repository.js').SessionInput) => Promise<boolean>;
  continueConnection?: (wait: import('@xopcai/gateway-contract').ConnectionWait, idempotencyKey: string) => Promise<void>;
  cancelConnection?: (wait: import('@xopcai/gateway-contract').ConnectionWait) => void;
  bus: MessageBus;
  sessionIndex: SessionIndex;
  /** Resolved lazily — the runner is constructed before AgentService exists. */
  getAgentService: () => AgentService;
  getChannelManager: () => ChannelManager;
  getConfig: () => Config;
  /** Publish low-frequency gateway state changes. */
  emit: (type: string, payload: unknown) => void;
  publishRealtime: (topic: string, event: string, data: unknown, audience?: RealtimeAudience) => void;
  completeRealtimeTopic: (topic: string) => void;
  resolveTurnContext: (
    ref: TurnContextRef,
    conversationId: string,
  ) => Promise<AgentSourceContext | null>;
}

const MAX_TURN_CONTEXTS = 5;

type AutomationTurnExecutionContext = {
  runId: string;
  signal?: AbortSignal;
  deadlineAtMs?: number;
  runInContext: <T>(fn: () => T) => T;
  resolve: (result: { status: string; summary: string; responseText?: string }) => void;
  reject: (error: unknown) => void;
};

export class GatewayAgentRunner {
  private readonly opts: GatewayAgentRunnerOptions;
  /** Per-run abort for webchat (POST /api/agent/abort or client disconnect). */
  private readonly runAbortControllers = new Map<string, AbortController>();
  private readonly runCompletions = new Map<string, Promise<void>>();
  private readonly resolveRunCompletions = new Map<string, () => void>();
  private readonly automationTurns = new Map<string, AutomationTurnExecutionContext>();
  private readonly ephemeralClarifications = new EphemeralClarificationWaiter();
  /** Maps webchat session key → active `runId` for `clarify` tool routing. */
  private readonly activeWebchatRunBySession = new Map<string, string>();
  private readonly activeExecutionBySession = new Map<string, ActiveExecution>();
  private readonly externalStreamBySession = new Map<string, (event: ClarificationStreamEvent) => void>();
  private readonly externalClarificationResponses = new Map<string, () => boolean>();
  readonly inputs: SessionInputCoordinator;
  readonly nextTurnSuggestions: NextTurnSuggestionService;
  readonly sessionContextCurator: SessionContextCuratorService;
  readonly secretRequests: SecretRequests;
  private readonly reactions = new AgentReactionService();
  private readonly unsubscribeConnectionWait: () => void;
  private readonly unsubscribeAsyncHandles: () => void;

  constructor(opts: GatewayAgentRunnerOptions) {
    this.opts = opts;
    this.secretRequests = opts.secretRequests ?? new SecretRequests();
    this.nextTurnSuggestions = new NextTurnSuggestionService({
      getConfig: opts.getConfig,
      isAcceptingInput: conversationId => this.inputs.isAcceptingInput(conversationId),
      emit: conversationId => opts.publishRealtime('sessions', 'session.next-turn-suggestion.changed', { conversationId }),
    });
    this.sessionContextCurator = new SessionContextCuratorService({
      getConfig: opts.getConfig,
      emit: conversationId => opts.publishRealtime('sessions', 'session.context-updated', { conversationId }),
    });
    this.unsubscribeConnectionWait = onConnectionWaitChanged(conversationId => {
      const revision = this.inputs.snapshot(conversationId).revision;
      opts.emit('session.connection-wait.changed', { conversationId, revision });
      opts.publishRealtime('sessions', 'session.connection-wait.changed', { conversationId, revision });
    });
    this.unsubscribeAsyncHandles = registerAsyncHandleHostHooks({
      onIdleWakeup: async (conversationId, handle, messageText) => {
        if (!conversationId || this.hasActiveRun(conversationId) || this.inputs.isAcceptingInput(conversationId)) {
          return false;
        }
        const state = this.inputs.snapshot(conversationId);
        if (state.activeRunId) return false;
        const exists = Boolean(await opts.sessionIndex.getSessionMetadata(conversationId));
        if (!exists) return false;
        const res = await this.submitSessionInput({
          conversationId,
          clientMessageId: `async-handle:${handle.id}`,
          delivery: 'next',
          content: messageText,
          origin: { type: 'system', source: 'internal' },
        });
        return res.ok;
      },
      onChanged: (conversationId, handle, runningHandles) => {
        const payload = {
          conversationId,
          handleId: handle.id,
          kind: handle.kind,
          status: handle.status,
          activeCount: runningHandles.length,
          handles: runningHandles.map((item) => ({
            id: item.id,
            kind: item.kind,
            label: item.label,
            status: item.status,
            createdAtMs: item.createdAtMs,
            durationMs: item.durationMs,
          })),
        };
        opts.emit('session.async-handles.changed', payload);
        opts.publishRealtime('sessions', 'session.async-handles.changed', payload);
      },
    });
    this.inputs = new SessionInputCoordinator({
      beforeExecute: async input => {
        const wait = input.kind === 'clarification_resume' && input.payload ? getClarification(input.payload.waitId) : undefined;
        if (wait?.deviceInteraction && (currentDeviceExecutionActor(input.conversationId)?.principalId !== wait.deviceInteraction.actorPrincipalId
          || !opts.canResumeDeviceInteraction?.(input.conversationId, wait.deviceInteraction))) {
          const reopened = reopenDeviceInteraction(input);
          if (reopened) opts.emit('clarification.updated', reopened);
          return false;
        }
        if (input.kind === 'secret_resume' && input.payload?.waitId) {
          const record = getSecretRequest(input.payload.waitId);
          if (record?.view.delivery === 'file' && record.view.status === 'saved') {
            await this.secretRequests.saveToFile({ conversationId: input.conversationId, request: record.view });
          }
        }
        return await opts.validateConnectionResume?.(input) ?? true;
      },
      continueConnection: opts.continueConnection,
      cancelConnection: opts.cancelConnection,
      onSecretRequestsUpdated: (requests) => {
        for (const req of requests) {
          this.publishSecretRequestUpdate(req);
        }
      },
      prioritizeInput: input => (input.origin.type !== 'system' || input.origin.source === 'cli') && isAssistantConversation(input.conversationId),
      resolveRunId: input => this.automationTurns.get(input.clientMessageId)?.runId,
      onInputSettled: (input, status, error) => {
        const automationCtx = this.automationTurns.get(input.clientMessageId);
        if (!automationCtx) return;
        automationCtx.resolve({
          status: status === 'completed'
            ? 'ok'
            : status === 'suspended'
              ? 'suspended'
              : status === 'cancelled'
                ? 'aborted'
                : 'error',
          summary: error ?? '',
        });
      },
      interrupt: async (conversationId, runId, reason) => {
        const execution = this.activeExecutionBySession.get(conversationId);
        if (reason !== 'connection_cancel' && reason !== 'user_stop' && reason !== 'browser_suspend' && execution && execution.kind !== 'chat') return;
        await this.abortAgentRun(runId);
      },
      sessionExists: async (conversationId) => Boolean(await opts.sessionIndex.getSessionMetadata(conversationId)),
      execute: async (input) => {
        const automationCtx = this.automationTurns.get(input.inputIdentity.clientMessageId);
        const runTurn = async () => {
          const generator = this.runAgent(
            input.content,
            'webchat',
            input.conversationId,
            input.origin,
            input.attachments,
            input.thinking,
            {
              inputReceivedAtMs: input.inputReceivedAtMs,
              inputIdentity: input.inputIdentity,
              runId: input.runId,
              taskRunId: input.taskRunId,
              sourceContexts: input.sourceContexts,
              replyTo: input.replyTo,
              ...(automationCtx?.signal ? { signal: automationCtx.signal } : {}),
              ...(automationCtx?.deadlineAtMs !== undefined ? { deadlineAtMs: automationCtx.deadlineAtMs } : {}),
              ...(input.origin.type === 'channel' && input.origin.channel === 'voice' ? { presentation: 'voice' as const } : {}),
            },
          );
          while (true) {
            const step = await generator.next();
            if (step.done) return step.value;
          }
        };
        let result: { status: string; summary: string; responseText?: string } | undefined;
        let runError: string | undefined;
        try {
          result = automationCtx ? await automationCtx.runInContext(runTurn) : await runTurn();
          if (result) automationCtx?.resolve(result);
        } catch (err) {
          runError = err instanceof Error ? err.message : String(err);
          automationCtx?.reject(err);
          opts.onSessionInputSettled?.({
            conversationId: input.conversationId,
            sessionInputId: input.inputIdentity.inputId,
            agentRunId: input.runId,
            status: 'error',
            error: runError,
          });
          throw err;
        }
        opts.onSessionInputSettled?.({
          conversationId: input.conversationId,
          sessionInputId: input.inputIdentity.inputId,
          agentRunId: input.runId,
          status: result?.status ?? 'error',
          summary: result?.summary,
          error: runError,
        });
        const persisted = findSessionInputByRunId(input.conversationId, input.runId);
        if (persisted?.clientMessageId.startsWith('mcp-setup:')) await opts.afterConnectionResume?.(persisted, result?.status ?? 'error');
        return result;
      },
      onTurnCompleted: (conversationId, runId, completedAtMs) => {
        // Keep snapshot reads and model selection off the run settlement path.
        setImmediate(() => {
          this.nextTurnSuggestions.completed(conversationId, runId, completedAtMs);
          this.sessionContextCurator.completed(conversationId, runId);
        });
      },
      onInputReceived: conversationId => {
        opts.getAgentService().sessionStore.idleCompaction.interrupt(conversationId);
        this.nextTurnSuggestions.changed(conversationId);
      },
      prepareAttachments: async (conversationId, attachments) => {
        const media = await opts.getAgentService().prepareInboundAttachments(conversationId, attachments);
        if (!media?.length) return undefined;
        return media.map((ref) => ({
          id: ref.id,
          type: ref.type,
          mimeType: ref.mimeType,
          uri: ref.uri,
          name: ref.name,
          size: ref.size,
        }));
      },
      prepareContexts: async (conversationId, refs) => {
        if (!refs?.length) return undefined;
        const unique = new Map<string, TurnContextRef>();
        for (const ref of refs) {
          const sourceId = ref.sourceId.trim();
          if (sourceId) unique.set(`${ref.kind}:${sourceId}`, { ...ref, sourceId });
        }
        if (unique.size > MAX_TURN_CONTEXTS) {
          throw new Error(`A message can reference at most ${MAX_TURN_CONTEXTS} sources`);
        }
        const contexts = await Promise.all(
          [...unique.values()].map(async (ref) => {
            const context = await opts.resolveTurnContext(ref, conversationId);
            return context && ref.refId ? { ...context, refId: ref.refId } : context;
          }),
        );
        if (contexts.some((context) => context === null)) {
          throw new Error('A referenced source is unavailable or has changed; select it again');
        }
        return fitSourceContextsToBudget(
          contexts.filter((context): context is AgentSourceContext => context !== null),
        );
      },
      steer: (conversationId, content, runId, options) => {
        if (hasActiveExternalTurn(conversationId)) {
          return steerExternalTurn(conversationId, content, runId, options);
        }
        return opts.getAgentService().turnDispatcher.steerWebchatSession(conversationId, content, runId, options);
      },
      emit: (type, payload) => {
        opts.emit(type, payload);
        if (type === 'session.input-interrupt') opts.publishRealtime('sessions', type, payload);
      },
    });
  }

  // ── Read-only accessors (so peers don't get a Map ref) ────────────────

  /** True when a webchat agent run is currently in-flight for `conversationId`. */
  hasActiveRun(conversationId: string): boolean {
    return this.activeWebchatRunBySession.has(conversationId);
  }

  getActiveRunId(conversationId: string): string | undefined {
    return this.activeWebchatRunBySession.get(conversationId)
      ?? this.inputs.snapshot(conversationId).activeRunId;
  }

  listActiveRuns(): Array<{ conversationId: string; runId: string }> {
    const runs = new Map(
      listActiveSessionInputRuns().map(({ conversationId, runId }) => [conversationId, runId]),
    );
    for (const [conversationId, runId] of this.activeWebchatRunBySession) {
      runs.set(conversationId, runId);
    }
    return [...runs].map(([conversationId, runId]) => ({ conversationId, runId }));
  }

  listActiveExecutions(): ActiveExecution[] {
    const executions = new Map(
      listActiveSessionInputExecutions().map((run) => [
        run.conversationId,
        describeActiveExecution(run),
      ]),
    );
    for (const [conversationId, execution] of this.activeExecutionBySession) {
      executions.set(conversationId, execution);
    }
    return [...executions.values()];
  }

  disposeClarifications(): void {
    this.nextTurnSuggestions.dispose();
    this.sessionContextCurator.dispose();
    this.ephemeralClarifications.dispose();
    this.unsubscribeConnectionWait();
    this.unsubscribeAsyncHandles();
  }

  registerExternalWebchatRun(
    conversationId: string,
    runId: string,
    publish: (event: ClarificationStreamEvent) => void,
    options?: { beforeClarificationResponse?: () => boolean; kind?: ActiveExecutionKind },
  ): void {
    this.activeWebchatRunBySession.set(conversationId, runId);
    this.activeExecutionBySession.set(conversationId, describeActiveExecution({
      conversationId,
      runId,
      origin: { type: 'endpoint', endpointId: 'electron-side-chat' },
      kind: options?.kind,
    }));
    this.externalStreamBySession.set(conversationId, publish);
    if (options?.beforeClarificationResponse) this.externalClarificationResponses.set(conversationId, options.beforeClarificationResponse);
  }

  unregisterExternalWebchatRun(conversationId: string, runId: string): void {
    if (this.activeWebchatRunBySession.get(conversationId) === runId) {
      this.activeWebchatRunBySession.delete(conversationId);
      this.activeExecutionBySession.delete(conversationId);
      this.externalStreamBySession.delete(conversationId);
      this.externalClarificationResponses.delete(conversationId);
    }
  }

  cancelClarificationForRun(runId: string): void {
    this.ephemeralClarifications.cancelForRun(runId);
  }

  // ── runAgent (webchat HTTP POST) ──────────────────────────────────────

  async *runAgent(
    message: string,
    channel: string,
    chatId: string,
    origin: TurnOrigin,
    attachments?: UserTurnAttachment[],
    thinking?: string,
    runOptions?: RunGatewayAgentOptions,
  ): AsyncGenerator<
    { type: string; [key: string]: unknown },
    { status: string; summary: string; responseText?: string },
    unknown
  > {
    const trackedRunId = runOptions?.runId;
    const cancellation = channel === 'webchat' && trackedRunId
      ? reserveEmbeddedRunCancellation({ conversationId: chatId, runId: trackedRunId }) : undefined;
    if (trackedRunId) {
      // Publish cancellation control before the generator's first asynchronous setup.
      if (channel === 'webchat' && !this.runAbortControllers.has(trackedRunId)) {
        this.runAbortControllers.set(trackedRunId, new AbortController());
      }
      let resolve = () => {};
      this.runCompletions.set(trackedRunId, new Promise<void>((done) => { resolve = done; }));
      this.resolveRunCompletions.set(trackedRunId, resolve);
    }
    try {
      const iter = runGatewayAgent(
        {
          getConfig: () => this.opts.getConfig(),
          agentService: this.opts.getAgentService(),
          bus: this.opts.bus,
          runAbortControllers: this.runAbortControllers,
          activeWebchatRunBySession: this.activeWebchatRunBySession,
          activeExecutionBySession: this.activeExecutionBySession,
          sessionIndex: this.opts.sessionIndex,
          emit: this.opts.emit,
          publishRealtime: this.opts.publishRealtime,
          completeRealtimeTopic: this.opts.completeRealtimeTopic,
          reactions: this.reactions,
        },
        message,
        channel,
        chatId,
        origin,
        attachments,
        thinking,
        cancellation ? { ...runOptions, signal: runOptions?.signal
          ? AbortSignal.any([runOptions.signal, cancellation.signal]) : cancellation.signal } : runOptions,
      );

      // Delegate return/throw so interrupted consumers also run the inner cleanup.
      return yield* iter as unknown as ReturnType<GatewayAgentRunner['runAgent']>;
    } finally {
      cancellation?.release();
      if (trackedRunId) {
        this.runAbortControllers.delete(trackedRunId);
        this.resolveRunCompletions.get(trackedRunId)?.();
        this.resolveRunCompletions.delete(trackedRunId);
        this.runCompletions.delete(trackedRunId);
      }
    }
  }

  async runAutomationTurn(input: {
    message: string;
    conversationId: string;
    origin: TurnOrigin;
    thinking?: string;
    signal?: AbortSignal;
    runId?: string;
    deadlineAtMs?: number;
  }): Promise<string> {
    if (input.signal?.aborted) {
      throw input.signal.reason instanceof Error
        ? input.signal.reason
        : new Error('Automation run was cancelled');
    }
    const conversationId = input.conversationId.trim();
    const session = await this.opts.sessionIndex.getSessionMetadata(conversationId);
    if (!session) {
      throw new Error('Automation session is unavailable');
    }
    const runId = input.runId?.trim() || crypto.randomUUID();
    const clientMessageId = `automation:${runId}:${crypto.randomUUID()}`;
    const runInContext = AsyncLocalStorage.snapshot();

    let resolveTurn!: (result: { status: string; summary: string; responseText?: string }) => void;
    let rejectTurn!: (error: unknown) => void;
    const turnDone = new Promise<{ status: string; summary: string; responseText?: string }>((resolve, reject) => {
      resolveTurn = resolve;
      rejectTurn = reject;
    });

    this.automationTurns.set(clientMessageId, {
      runId,
      signal: input.signal,
      deadlineAtMs: input.deadlineAtMs,
      runInContext,
      resolve: resolveTurn,
      reject: rejectTurn,
    });

    const onAbort = () => {
      const row = findSessionInput(conversationId, clientMessageId);
      if (row && row.status === 'queued') {
        this.inputs.remove(conversationId, row.id, row.version);
        rejectTurn(input.signal?.reason instanceof Error
          ? input.signal.reason
          : new Error('Automation run was cancelled'));
        return;
      }
      if (row && row.status === 'running' && row.runId) {
        void this.abortAgentRun(row.runId).catch(() => {});
      }
    };
    input.signal?.addEventListener('abort', onAbort, { once: true });

    try {
      insertSessionInput({
        id: crypto.randomUUID(),
        conversationId,
        clientMessageId,
        expectedTranscriptId: session.transcriptId,
        requestedDelivery: 'next',
        effectiveDelivery: 'next',
        status: 'queued',
        content: input.message,
        thinking: input.thinking,
        origin: input.origin,
      });
      this.inputs.notifyStateChanged(conversationId);
      void this.inputs.drain(conversationId);

      if (input.signal?.aborted) {
        onAbort();
      }

      const outcome = await turnDone;
      if (outcome.status === 'aborted') {
        throw input.signal?.aborted && input.signal.reason instanceof Error
          ? input.signal.reason
          : new Error('Automation run was cancelled');
      }
      if (outcome.status !== 'ok' && outcome.status !== 'suspended') {
        throw new Error(outcome.summary || 'Automation agent turn failed');
      }
      return outcome.responseText ?? '';
    } finally {
      input.signal?.removeEventListener('abort', onAbort);
      this.automationTurns.delete(clientMessageId);
    }
  }

  async submitSessionInput(...args: Parameters<SessionInputCoordinator['submit']>) {
    return this.inputs.submit(...args);
  }

  replaceLatestSessionTurn(input: ReplaceLatestTurnInput, actor?: GatewayPrincipal) {
    return this.inputs.replaceLatestTurn(input, async allowAbort => {
      const activeRunId = this.activeWebchatRunBySession.get(input.conversationId)
        ?? this.inputs.snapshot(input.conversationId).activeRunId;
      if (activeRunId && allowAbort) await this.abortAgentRun(activeRunId);

      const { evictEmbeddedSessionRunner } = await import('../../agent/embedded/session-runner.js');
      if (!allowAbort && (this.activeWebchatRunBySession.has(input.conversationId) || this.inputs.snapshot(input.conversationId).activeRunId)) return;
      evictEmbeddedSessionRunner(input.conversationId, 'gateway_user_turn_replaced');
      this.opts.getAgentService().evictSessionAgent(input.conversationId);
    }, actor);
  }

  getSessionInputState(conversationId: string) {
    return this.inputs.snapshot(conversationId);
  }

  updateSessionInput(conversationId: string, id: string, body: {
    version: number; content?: string; attachments?: UserTurnAttachment[]; contextRefs?: TurnContextRef[];
    replyTo?: MessageReplyToInput | null;
    thinking?: string; position?: number;
  }) {
    return this.inputs.update(conversationId, id, body);
  }

  removeSessionInput(conversationId: string, id: string, version: number) {
    return this.inputs.remove(conversationId, id, version);
  }

  recoverSessionInputs(): void {
    this.inputs.recover();
  }

  /** Abort an in-flight webchat agent run. */
  async abortAgentRun(runId: string): Promise<{ aborted: boolean; idle: boolean }> {
    this.ephemeralClarifications.cancelForRun(runId);
    const keysToMark: string[] = [];
    for (const [sk, id] of this.activeWebchatRunBySession) {
      if (id === runId) {
        keysToMark.push(sk);
      }
    }
    const c = this.runAbortControllers.get(runId);
    if (!c) {
      return { aborted: false, idle: true };
    }
    const completion = this.runCompletions.get(runId);
    for (const sk of keysToMark) {
      const clarification = getClarificationSnapshot(sk)?.clarification;
      if (clarification?.originRunId === runId) supersedeActiveClarification(sk);
      const cancelledSecrets = cancelActiveSecretRequests(sk, runId);
      for (const req of cancelledSecrets) {
        this.publishSecretRequestUpdate(req);
      }
      void this.opts.sessionIndex
        .appendTranscriptContextEntry(sk, {
          text: 'Webchat agent run aborted',
          data: { runId },
        })
        .catch(() => {});
    }
    c.abort(new AgentRunCancelledError());
    const embeddedAbort = Promise.all(
      keysToMark.map((conversationId) => abortEmbeddedRun(conversationId, 'user_cancelled', runId).catch(() => false)),
    );
    if (completion) {
      void embeddedAbort.catch(() => {});
      await completion;
    } else {
      await embeddedAbort;
    }
    return { aborted: true, idle: true };
  }

  answerEphemeralClarification(requestId: string, answer: ClarificationSubmission): boolean {
    return this.ephemeralClarifications.answer(requestId, answer);
  }

  getClarificationState(conversationId: string, actor?: GatewayPrincipal) {
    const external = getActiveExternalInteractionSnapshot(conversationId);
    if (external?.clarification) {
      return canAccessExternalInteraction(external.clarification.id, actor) ? external : { ...external, clarification: null };
    }
    const parked = listActiveDelegatedExternalWaitsForOrigin(conversationId)
      .find((wait) => readExternalPromptCondition(wait)?.mode === 'parked');
    if (parked) {
      const cond = readExternalPromptCondition(parked)!;
      const canAccess = !actor || (actor.kind === 'owner' && actor.scopes.includes('workspace.write'));
      if (canAccess) {
        const isApproval = cond.externalKind === 'approval';
        return {
          transcriptId: '',
          revision: 1,
          serverTime: Date.now(),
          clarification: {
            id: cond.promptId,
            principalId: 'local-owner',
            conversationId: cond.originConversationId,
            transcriptId: '',
            objectiveId: parked.taskId,
            objectiveRevision: 1,
            originRunId: parked.taskRunId ?? parked.id,
            originInputId: parked.taskRunId ?? parked.id,
            originToolCallId: `external-prompt:${cond.promptId}`,
            kind: isApproval ? ('approval' as const) : ('input' as const),
            question: cond.request.question,
            ...(isApproval
              ? {
                  approval: {
                    operation: cond.request.title ?? cond.request.actionKind ?? 'Approve action',
                    ...(cond.request.detail ? { target: cond.request.detail } : {}),
                    riskTier: cond.riskTier ?? ('tier2' as const),
                    allowedDecisions: cond.riskTier === 'tier3'
                      ? (['approve', 'deny'] as Array<'approve' | 'approve_session' | 'deny'>)
                      : (['approve', 'approve_session', 'deny'] as Array<'approve' | 'approve_session' | 'deny'>),
                  },
                }
              : cond.request.questions?.length
                ? {
                    schemaVersion: 2 as const,
                    questions: cond.request.questions,
                  }
                : {
                    ...(cond.request.choices?.length ? { choiceDetails: cond.request.choices } : {}),
                    ...(cond.request.recommendedChoiceId ? { recommendedChoiceId: cond.request.recommendedChoiceId } : {}),
                  }),
            checkpoint: {
              objectiveSummary: cond.request.question,
              completedSteps: [],
              pendingSteps: [],
              originalRequestAt: parked.createdAt,
            },
            status: 'open' as const,
            version: 1,
            createdAt: parked.createdAt,
            updatedAt: parked.createdAt,
          },
        };
      }
    }
    return getClarificationSnapshot(conversationId);
  }

  resolveClarificationResponse(input: ClarificationSubmission & {
    id: string;
    expectedVersion: number;
    idempotencyKey: string;
    action: ClarificationResponseAction;
    responseActor?: GatewayPrincipal;
  }) {
    if (hasExternalInteraction(input.id) && !canAccessExternalInteraction(input.id, input.responseActor)) {
      return { ok: false as const, code: 'NOT_FOUND' as const, clarification: undefined };
    }
    const external = resolveExternalInteraction(input);
    if (external) {
      if (external.ok) {
        this.opts.emit('clarification.updated', external.clarification);
        if (external.clarification.kind === 'approval' && external.clarification.decision === 'approve_session') {
          this.opts.emit('session.approvals.updated', { conversationId: external.clarification.conversationId });
        }
      }
      return external;
    }
    const parkedWait = findActiveDelegatedExternalWaitByPromptId(input.id);
    if (parkedWait) {
      const cond = readExternalPromptCondition(parkedWait);
      if (cond?.mode === 'parked') {
        if (input.responseActor && !input.responseActor.scopes.includes('workspace.write')) {
          return { ok: false as const, code: 'NOT_FOUND' as const, clarification: undefined };
        }
        const rawDecision = input.decision ?? input.response?.choiceId;
        const isCancelled = input.action === 'cancel';
        const isAgentDecide = input.action === 'agent_decide';
        if (isAgentDecide && cond.externalKind === 'approval') {
          return { ok: false as const, code: 'INVALID' as const, clarification: undefined };
        }
        let answerText = '';
        if (isAgentDecide) {
          answerText = 'Use your best judgment and continue without additional user input.';
        } else if (!isCancelled && cond.externalKind !== 'approval') {
          if (cond.request.questions?.length) {
            try {
              answerText = normalizeQuestionAnswers(cond.request.questions, input.answers).answer;
            } catch {
              return { ok: false as const, code: 'INVALID' as const, clarification: undefined };
            }
          } else {
            const matchedChoice = input.response?.choiceId
              ? cond.request.choices?.find((choice) => choice.id === input.response?.choiceId)
              : undefined;
            const freeText = input.response?.text?.trim() ?? '';
            answerText = matchedChoice && freeText
              ? `Choice: ${matchedChoice.label}\nAdditional information: ${freeText}`
              : matchedChoice?.label
                ?? freeText
                ?? input.response?.choiceId
                ?? '';
          }
        }
        const settled = settleDelegatedExternalTaskWait({
          promptId: input.id,
          status: isCancelled ? 'cancelled' : 'resolved',
          resolution: isCancelled
            ? { kind: 'external_parked_cancelled' }
            : cond.externalKind === 'approval'
              ? { kind: 'external_approval', decision: rawDecision ?? 'deny' }
              : { kind: 'external_question', text: answerText, ...(isAgentDecide ? { agentDecide: true } : {}) },
          resolvedBy: { kind: 'user', id: input.responseActor?.principalId },
        });
        if (settled) {
          if (
            !isCancelled
            && cond.externalKind === 'approval'
            && rawDecision === 'approve_session'
            && cond.riskTier !== 'tier3'
            && cond.request.rememberScope
          ) {
            const workerMeta = getSessionMetadata(cond.workerConversationId);
            if (workerMeta?.transcriptId) {
              rememberExternalTaskApprovalBySignature({
                conversationId: cond.workerConversationId,
                transcriptId: workerMeta.transcriptId,
                taskId: parkedWait.taskId,
                signature: cond.request.rememberScope,
                label: cond.request.title ?? cond.request.actionKind ?? 'Approved for this task',
                principalId: input.responseActor?.principalId ?? 'local-owner',
                toolName: cond.request.actionKind,
              });
            }
          }
          if (!isCancelled) {
            const resumePrompt = formatParkedPromptResumeMessage({
              wait: parkedWait,
              decision: rawDecision,
              answer: answerText,
            });
            try {
              new TaskCollaborationRepository().append({
                taskId: parkedWait.taskId,
                taskRunId: parkedWait.taskRunId,
                authorKind: 'user',
                authorId: input.responseActor?.principalId ?? 'local-owner',
                kind: 'answer',
                body: cond.externalKind === 'approval'
                  ? `Approval decision: ${rawDecision ?? 'deny'}`
                  : (answerText || 'Answered'),
                deliverToWorker: false,
                idempotencyKey: `external-hitl-answer:${input.id}`,
              });
            } catch { /* non-fatal collaboration board write */ }
            void this.submitSessionInput({
              conversationId: cond.workerConversationId,
              clientMessageId: `parked-resume:${input.id}`,
              delivery: 'next',
              content: resumePrompt,
              origin: { type: 'system', source: 'task' },
            }).catch(() => undefined);
          }
          const now = Date.now();
          const hitlResolvedPayload = {
            waitId: parkedWait.id,
            promptId: input.id,
            taskId: parkedWait.taskId,
            taskRunId: parkedWait.taskRunId,
            originConversationId: cond.originConversationId,
            decision: isCancelled ? 'cancelled' : (rawDecision ?? 'answered'),
          };
          this.opts.publishRealtime('sessions', 'session.task_hitl_resolved', hitlResolvedPayload);
          this.opts.emit('task.hitl.resolved', hitlResolvedPayload);
          const clarification = {
            id: input.id,
            principalId: input.responseActor?.principalId ?? 'local-owner',
            conversationId: cond.originConversationId,
            transcriptId: '',
            objectiveId: parkedWait.taskId,
            objectiveRevision: 1,
            originRunId: parkedWait.taskRunId ?? parkedWait.id,
            originInputId: parkedWait.taskRunId ?? parkedWait.id,
            originToolCallId: `external-prompt:${input.id}`,
            kind: cond.externalKind === 'approval' ? ('approval' as const) : ('input' as const),
            question: cond.request.question,
            checkpoint: {
              objectiveSummary: cond.request.question,
              completedSteps: [],
              pendingSteps: [],
              originalRequestAt: parkedWait.createdAt,
            },
            status: isCancelled ? ('cancelled' as const) : ('resolved' as const),
            resolution: isCancelled ? ('cancelled' as const) : ('answered' as const),
            version: input.expectedVersion + 1,
            createdAt: parkedWait.createdAt,
            updatedAt: now,
            resolvedAt: now,
          };
          this.opts.emit('clarification.updated', clarification);
          return { ok: true as const, clarification, idempotent: false, queued: false };
        }
      }
    }
    const wait = getClarification(input.id);
    if (wait?.deviceInteraction && wait.status === 'open' && input.action === 'answer' && input.responseActor
      && deviceExecutionPrincipalId(input.responseActor) === wait.deviceInteraction.actorPrincipalId
      && !this.opts.canResumeDeviceInteraction?.(wait.conversationId, wait.deviceInteraction)) {
      return { ok: false as const, code: 'CONFLICT' as const, clarification: wait };
    }
    if (wait?.deviceGrantRequest && wait.status === 'open' && input.action === 'answer' && input.responseActor) {
      const isOwner = input.responseActor.kind === 'owner' && input.responseActor.scopes.includes('gateway.admin');
      const actorMatches = isOwner && deviceExecutionPrincipalId(input.responseActor) === wait.deviceGrantRequest.actorPrincipalId;
      if (actorMatches) {
        if (wait.kind === 'approval' && input.decision === 'approve') {
          const grantResult = this.opts.issueDeviceGrantForApproval?.(wait.conversationId, wait.deviceGrantRequest);
          if (grantResult?.status === 'unavailable') {
            return { ok: false as const, code: 'CONFLICT' as const, clarification: wait };
          }
          if (grantResult?.status === 'needs_foreground') {
            const approved = resolveClarification({ ...input, skipResume: true });
            if (!approved.ok) return approved;
            this.opts.emit('clarification.updated', approved.clarification);
            const fgWait = createClarificationWait({
              conversationId: wait.conversationId,
              runId: wait.originRunId,
              toolCallId: `${wait.originToolCallId}:foreground`,
              kind: 'input',
              question: `Open xopc on ${grantResult.displayName} to continue automatically.`,
              choiceDetails: [{ id: 'device_ready', label: 'Opened xopc, continue' }],
              deviceGrantRequest: {
                ...wait.deviceGrantRequest,
                waitForForeground: true,
                preApproved: true,
              },
            });
            this.opts.emit('clarification.created', fgWait);
            return { ok: true as const, clarification: fgWait, idempotent: false, queued: false };
          }
        } else if (wait.deviceGrantRequest.waitForForeground) {
          if (this.opts.isDeviceForeground && !this.opts.isDeviceForeground(wait.deviceGrantRequest.targetEndpointId)) {
            return { ok: false as const, code: 'CONFLICT' as const, clarification: wait };
          }
          if (wait.deviceGrantRequest.preApproved) {
            const grantResult = this.opts.issueDeviceGrantForApproval?.(wait.conversationId, wait.deviceGrantRequest);
            if (grantResult && grantResult.status !== 'issued') {
              return { ok: false as const, code: 'CONFLICT' as const, clarification: wait };
            }
          }
        }
      }
    }
    const isVaultManualTakeover = Boolean(
      wait?.kind === 'approval'
      && wait.status === 'open'
      && input.action === 'answer'
      && wait.approval?.operation === 'Fill saved login'
      && input.decision === 'deny'
      && this.opts.canTransitionBrowserVaultDenyToTakeover?.(wait.conversationId),
    );
    const result = resolveClarification(isVaultManualTakeover ? { ...input, skipResume: true } : input);
    if (result.ok) {
      this.opts.emit('clarification.updated', result.clarification);
      if (
        !result.idempotent
        && result.clarification.kind === 'approval'
        && result.clarification.approval?.operation === 'Fill saved login'
        && (
          result.clarification.decision === 'approve'
          || result.clarification.decision === 'approve_session'
          || result.clarification.decision === 'deny'
        )
      ) {
        this.opts.onBrowserVaultApprovalDecision?.(result.clarification, result.clarification.decision);
      }
      if (result.clarification.kind === 'approval' && result.clarification.decision === 'approve_session') {
        this.opts.emit('session.approvals.updated', { conversationId: result.clarification.conversationId });
      }
      if (result.queued) void this.inputs.drain(result.clarification.conversationId);
    }
    return result;
  }

  handleEndpointAvailabilityChange(endpointId: string, availability: 'foreground' | 'background'): void {
    if (availability !== 'foreground') return;
    const waits = listOpenForegroundDeviceWaits(endpointId);
    for (const wait of waits) {
      const request = wait.deviceGrantRequest;
      if (!request) continue;
      this.resolveClarificationResponse({
        id: wait.id,
        expectedVersion: wait.version,
        idempotencyKey: `auto-foreground:${wait.id}:${wait.version}`,
        action: 'answer',
        response: { choiceId: 'device_ready' },
        responseActor: {
          kind: 'owner',
          principalId: request.actorPrincipalId,
          scopes: ['gateway.admin'],
        },
      });
    }
  }

  getClarificationById(id: string) {
    return getClarification(id);
  }

  private matchesClarificationChannelContext(
    conversationId: string,
    channelContext?: ClarificationChannelContext,
  ): boolean {
    if (!channelContext) return true;
    const chatId = channelContext.chatId.trim();
    if (!chatId) return false;
    const routing = getConversationRouting(conversationId);
    if (!routing) return false;
    if (routing.source !== channelContext.channel) return false;
    if (channelContext.accountId && routing.accountId && routing.accountId !== channelContext.accountId) {
      return false;
    }
    if (!routing.peerId) return false;
    return routing.peerId === chatId || routing.peerId.startsWith(`${chatId}:`);
  }

  answerClarificationChoice(
    requestId: string,
    choiceIndex: number,
    idempotencyKey: string,
    channelContext?: ClarificationChannelContext,
  ): boolean {
    const wait = getClarification(requestId);
    if (!wait || wait.status !== 'open') return false;
    if (!this.matchesClarificationChannelContext(wait.conversationId, channelContext)) return false;
    if (wait.schemaVersion === 2 && wait.questions?.length === 1) {
      const q = wait.questions[0]!;
      if (q.type === 'text') return false;
      const choice = q.choices[choiceIndex];
      if (!choice) return false;
      const answer = q.type === 'multi_choice'
        ? { questionId: q.id, choiceIds: [choice.id] }
        : { questionId: q.id, choiceId: choice.id };
      return this.resolveClarificationResponse({
        id: wait.id, expectedVersion: wait.version, idempotencyKey, action: 'answer',
        schemaVersion: 2, answers: [answer],
      }).ok;
    }
    const choice = wait.choiceDetails?.[choiceIndex];
    if (!choice) return false;
    return this.resolveClarificationResponse({ id: wait.id, expectedVersion: wait.version,
      idempotencyKey, action: 'answer', response: { choiceId: choice.id } }).ok;
  }

  answerClarificationDecision(
    requestId: string,
    decision: 'approve' | 'deny',
    idempotencyKey: string,
    options?: {
      conversationId?: string;
      responseActor?: GatewayPrincipal;
      channelContext?: ClarificationChannelContext;
    },
  ): boolean {
    const wait = getClarification(requestId);
    if (!wait || wait.kind !== 'approval' || wait.status !== 'open') return false;
    if (options?.conversationId && wait.conversationId !== options.conversationId) return false;
    if (!this.matchesClarificationChannelContext(wait.conversationId, options?.channelContext)) return false;
    return this.resolveClarificationResponse({
      id: wait.id,
      expectedVersion: wait.version,
      idempotencyKey,
      action: 'answer',
      decision,
      ...(options?.responseActor ? { responseActor: options.responseActor } : {}),
    }).ok;
  }

  answerClarificationText(conversationId: string, text: string, idempotencyKey: string): boolean {
    const wait = getClarificationSnapshot(conversationId)?.clarification;
    if (!wait || wait.kind === 'approval' || wait.status !== 'open' || !text.trim()) return false;
    if (wait.schemaVersion === 2) {
      if (wait.questions?.length !== 1) return false;
      return this.resolveClarificationResponse({
        id: wait.id, expectedVersion: wait.version, idempotencyKey, action: 'answer',
        schemaVersion: 2, answers: [{ questionId: wait.questions[0]!.id, text }],
      }).ok;
    }
    return this.resolveClarificationResponse({ id: wait.id, expectedVersion: wait.version,
      idempotencyKey, action: 'answer', response: { text } }).ok;
  }

  /** Same execution path as scheduled continuation, but lets callers observe failures. */
  async runScheduledWebchatTurn(conversationId: string, userTurn: UserTurnInput): Promise<void> {
    const clientMessageId = crypto.randomUUID();
    const accepted = await this.inputs.submit({
      conversationId,
      clientMessageId,
      delivery: 'next',
      content: userTurn.text,
      attachments: userTurn.attachments,
      origin: { type: 'system', source: 'task' },
    });
    if (accepted.ok === false) throw new Error(`Scheduled session input was rejected: ${accepted.code}`);
    await this.inputs.waitForCompletion(conversationId, clientMessageId);
  }

  async runScheduledWebchatContinuation(conversationId: string, message: string): Promise<void> {
    await this.runScheduledWebchatTurn(conversationId, { text: message });
  }

  /** Background drain for extension-initiated webchat turns (`scheduleWebchatContinuation`). */
  async drainScheduledWebchatContinuation(conversationId: string, message: string): Promise<void> {
    try {
      await this.runScheduledWebchatContinuation(conversationId, message);
    } catch (err) {
      log.warn({ err, conversationId }, 'Scheduled webchat continuation failed');
    }
  }

  publishSecretRequestsUpdated(requests: readonly SecretRequestView[]): void {
    for (const req of requests) {
      this.publishSecretRequestUpdate(req);
    }
  }

  private publishSecretRequestUpdate(request: SecretRequestView): void {
    this.opts.emit('secret_request.updated', request);
    this.opts.publishRealtime(`session:${request.conversationId}`, 'secret_request', request);
  }

  private maskSecretRequestForActor(request: SecretRequestView, actor?: GatewayPrincipal): SecretRequestView {
    const canUseReference = actor
      ? hasGatewayScope(actor.scopes, 'gateway.admin')
      : true;
    return {
      ...request,
      supportsReference: request.supportsReference && canUseReference && this.secretRequests.hasConfiguredProviders(),
    };
  }

  async listSecretRequests(conversationId: string, actor?: GatewayPrincipal): Promise<SecretRequestView[] | undefined> {
    const metadata = await this.opts.sessionIndex.getSessionMetadata(conversationId).catch(() => null);
    if (!metadata) return undefined;
    return listSecretRequests(conversationId).map((req) => this.maskSecretRequestForActor(req, actor));
  }

  async resolveSecretRequestResponse(input: {
    requestId: string;
    submission: SecretSubmissionPayload;
    actor?: GatewayPrincipal;
  }): Promise<
    | { ok: true; request: SecretRequestView }
    | { ok: false; code: string; message: string }
  > {
    const record = getSecretRequest(input.requestId);
    if (!record) {
      return { ok: false, code: 'not_found', message: 'Secret request not found' };
    }
    const canUseReference = input.actor
      ? hasGatewayScope(input.actor.scopes, 'gateway.admin')
      : true;
    if (input.submission.action === 'save' && input.submission.reference && !canUseReference) {
      return {
        ok: false,
        code: 'forbidden',
        message: 'Password manager references require gateway.admin scope',
      };
    }

    try {
      const answered = await this.secretRequests.answer({
        request: record.view,
        loadRequest: () => getSecretRequest(input.requestId)?.view,
        submission: input.submission,
        canUseReference,
        materializeFiles: true,
        recordAnswer: ({ status, ref, refs, filePaths }) => {
          const resolved = resolveSecretRequest({
            requestId: input.requestId,
            status,
            deliveryResult: {
              ...(ref ? { ref } : {}),
              ...(refs ? { refs } : {}),
              ...(filePaths ?? {}),
            },
          });
          if (resolved.ok === false) {
            return { ok: false, reason: resolved.reason };
          }
          return { ok: true, request: resolved.request };
        },
      });

      this.publishSecretRequestUpdate(answered.request);
      void this.inputs.drain(answered.request.conversationId);
      return {
        ok: true,
        request: this.maskSecretRequestForActor(answered.request, input.actor),
      };
    } catch (error) {
      if (error instanceof SecretRequestError) {
        return { ok: false, code: error.code, message: error.message };
      }
      const message = error instanceof Error ? error.message : String(error);
      return { ok: false, code: 'record_failed', message };
    }
  }

  async requestSecret(opts: {
    conversationId: string;
    runId: string;
    toolCallId: string;
    request: RequestSecretPayload;
    publishStreamFor: (runId: string) => (event: ClarificationStreamEvent) => void;
  }): Promise<RequestSecretResult> {
    const { conversationId, request, publishStreamFor } = opts;
    const metadata = await this.opts.sessionIndex.getSessionMetadata(conversationId).catch(() => null);
    if (!metadata) {
      throw new Error('Secret request requires a persisted session.');
    }
    const view = createSecretRequest({
      conversationId,
      runId: opts.runId,
      toolCallId: opts.toolCallId,
      label: request.label,
      reason: request.reason,
      url: request.url,
      placeholder: request.placeholder,
      delivery: request.delivery,
      fields: request.fields,
      // Shared realtime broadcasts carry server provider availability; GET masks per caller (gateway.admin) and POST enforces 403 forbidden.
      supportsReference: request.supportsReference ?? this.secretRequests.hasConfiguredProviders(),
    });
    this.opts.emit('secret_request.created', view);
    const runId = this.activeWebchatRunBySession.get(conversationId) ?? opts.runId;
    const publishStream = this.externalStreamBySession.get(conversationId)
      ?? (runId ? publishStreamFor(runId) : undefined);
    if (this.activeWebchatRunBySession.has(conversationId)) {
      publishStream?.({ type: 'secret_request', ...view });
    }
    this.opts.publishRealtime(`session:${conversationId}`, 'secret_request', view);
    return {
      status: 'waiting',
      requestId: view.requestId,
      expiresAt: view.expiresAt,
    };
  }

  async savePastedSecret(opts: {
    conversationId: string;
    toolCallId: string;
    value: string;
  }): Promise<{ file: string }> {
    const file = await this.secretRequests.savePasted({
      conversationId: opts.conversationId,
      requestNamespace: 'tool',
      requestKey: opts.toolCallId,
      value: opts.value,
    });
    return { file };
  }

  // ── Clarify dispatch (called from AgentService.gatewayClarify) ────────

  /**
   * Persist normal clarification waits and use the lifecycle-bound waiter only
   * for caller-owned ephemeral sessions.
   * Rejects when neither path is available (e.g. CLI without webchat or TG).
   *
   * `publishStreamFor(runId)` is the bridge into AgentService's
   * `turnDispatcher.enqueueWebchatStreamEvent`. We take it as a callback so the
   * runner does not import AgentService statically.
   */
  async requestClarification(opts: {
    conversationId: string;
    runId: string;
    toolCallId: string;
    request: ClarifyRequestPayload;
    publishStreamFor: (runId: string) => (event: ClarificationStreamEvent) => void;
  }): Promise<ClarifyRequestResult> {
    const { conversationId, request, publishStreamFor } = opts;
    const ordinaryInput = request.kind !== 'approval' && !request.deviceInteraction && !request.deviceGrantRequest;
    const taskSession = ordinaryInput || request.schemaVersion === 2
      ? new TaskConversationRepository().resolveActiveExecutionSession(conversationId) : undefined;
    const input = taskSession || request.schemaVersion === 2 ? findSessionInputByRunId(conversationId, opts.runId) : undefined;
    const mcpDelegation = ordinaryInput && taskSession?.runId && taskSession.runId === input?.taskRunId
      && mcpDelegatedRunPrincipal(new TaskRunRepository().get(taskSession.runId));
    if (ordinaryInput && taskSession?.runId && !mcpDelegation) {
      const questionBody = request.questions?.length
        ? request.questions.map(q => `${q.header}: ${q.question}`).join('\n')
        : request.question;
      const entry = runSqliteWriteTransaction(() => {
        const posted = new TaskCollaborationRepository().append({
          taskId: taskSession.taskId,
          taskRunId: taskSession.runId,
          authorKind: 'worker_agent',
          authorId: taskSession.agentId ?? 'worker',
          kind: 'question',
          body: questionBody,
          idempotencyKey: `clarify:${taskSession.runId}:${opts.toolCallId}`,
        });
        const task = new TaskRepository().require(taskSession.taskId);
        const result = new TaskApplicationService().execute({
          taskId: task.id,
          expectedVersion: task.version,
          idempotencyKey: `clarify-wait:${posted.id}`,
          command: { type: 'add_wait', wait: { kind: 'external_event', reason: questionBody,
            condition: { collaborationEntryId: posted.id } } },
          actor: { kind: 'agent', id: taskSession.agentId ?? 'worker' },
        });
        if (!result.ok) throw new Error('Could not pause TaskRun for worker question');
        return posted;
      });
      return { status: 'waiting', waitId: entry.id };
    }
    const runId = this.activeWebchatRunBySession.get(conversationId) ?? opts.runId;
    const publishStream = this.externalStreamBySession.get(conversationId)
      ?? (runId ? publishStreamFor(runId) : undefined);
    const metadata = await this.opts.sessionIndex.getSessionMetadata(conversationId).catch(() => null);
    const routing = metadata?.routing;
    const deliver =
      routing?.source === 'telegram'
        ? async (ctx: {
            conversationId: string;
            requestId: string;
            request: ClarifyRequestPayload;
          }) => {
            await this.deliverTelegramClarify(ctx);
          }
        : undefined;
    const persistedSession = getClarificationSnapshot(conversationId);
    if (!persistedSession && !request.deviceInteraction && !request.deviceGrantRequest && this.externalStreamBySession.has(conversationId)) {
      return this.ephemeralClarifications.start({
        beforeResponse: this.externalClarificationResponses.get(conversationId),
        runId,
        publish: publishStream!,
        request,
      }).then((answer) => ({ status: 'answered' as const, answer }));
    }
    if (!persistedSession) {
      return Promise.reject(
        new Error('Clarify requires a persisted session.'),
      );
    }
    const wait = createClarificationWait({
      conversationId,
      runId: opts.runId,
      toolCallId: opts.toolCallId,
      kind: request.kind === 'approval' ? 'approval' : 'input',
      ...readClarificationPresentation(request),
      question: request.question,


      approvalKey: request.approvalKey,
      deviceInteraction: request.deviceInteraction,
      deviceGrantRequest: request.deviceGrantRequest,
    });
    this.opts.emit('clarification.created', wait);
    const event: ClarificationStreamEvent = {
      type: 'clarify_request',
      requestId: wait.id,
      kind: wait.kind,
      ...readClarificationPresentation(wait),
      question: wait.question,


      expiresAt: wait.expiresAt,
      createdAt: wait.createdAt,
      version: wait.version,
    };
    if (this.activeWebchatRunBySession.has(conversationId)) publishStream?.(event);
    if (deliver) await deliver({ conversationId, requestId: wait.id, request });
    return { status: 'waiting' as const, waitId: wait.id, expiresAt: wait.expiresAt };
  }

  private async deliverTelegramClarify(ctx: {
    conversationId: string;
    requestId: string;
    request: ClarifyRequestPayload;
  }): Promise<void> {
    const metadata = await this.opts.sessionIndex.getSessionMetadata(ctx.conversationId).catch(() => null);
    const routing = metadata?.routing;
    if (!routing || routing.source !== 'telegram') {
      return;
    }

    const singleV2 = ctx.request.schemaVersion === 2 && ctx.request.questions?.length === 1
      ? ctx.request.questions[0]
      : undefined;
    let body = ctx.request.schemaVersion === 2 && ctx.request.questions?.length
      ? ctx.request.questions.map(q => q.question).join('\n')
      : ctx.request.question;
    body += ctx.request.kind === 'approval'
      ? '\n\nFor safety, this approval expires after 10 minutes.'
      : '\n\nThis question remains available until you answer or cancel the task.';
    const choices = singleV2 && singleV2.type !== 'text' ? singleV2.choices : ctx.request.choiceDetails;
    const buttonRows = ctx.request.kind === 'approval'
      ? [[{ text: 'Approve once', callback_data: `clarify:${ctx.requestId}:approve` },
          { text: 'Deny', callback_data: `clarify:${ctx.requestId}:deny` }]]
      : choices?.map((choice, index) => [{ text: choice.label.slice(0, 64), callback_data: `clarify:${ctx.requestId}:${index}` }]);
    body += buttonRows
      ? '\n\nReply with your answer, or tap an option below.'
      : '\n\nReply with your answer.';

    await this.opts.getChannelManager().send({
      channel: 'telegram',
      chat_id: routing.peerId,
      content: body,
      metadata: {
        accountId: routing.accountId,
        ...(routing.threadId ? { threadId: routing.threadId } : {}),
      },
      buttons: buttonRows,
    });
  }
}
