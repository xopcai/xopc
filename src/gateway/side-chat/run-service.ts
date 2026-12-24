import { readClarificationPresentation } from '@xopcai/gateway-contract';
import type { ClarificationSubmission } from '@xopcai/gateway-contract';
import { randomUUID } from 'node:crypto';

import { formatAgentRunErrorForClient } from '../../agent/client-error-format.js';
import {
  cancelExternalInteractionsForConversation,
  getExternalAgent,
  hasExternalInteraction,
  resolveExternalInteraction,
  type ExternalStoredAgent,
} from '../../agent/external/index.js';
import type { AgentService } from '../../agent/service.js';
import { abortEmbeddedRun } from '../../agent/embedded/runs.js';
import { splitProviderModelRef } from '../../providers/model-ref.js';
import { ChatStreamMapper } from '../chat-stream/mapper.js';
import { runLiveStatusNarrator } from '../chat-stream/live-status-narrator.js';
import type { ClarificationStreamEvent } from '../ephemeral-clarification-waiter.js';
import type { GatewayAgentRunner } from '../service/agent-runner.js';
import {
  runSideChatExternalTurn,
  type SideChatExternalSteerInput,
} from './external-runner.js';
import { SideChatError, type EphemeralSideChatManager } from './manager.js';
import { createLogger } from '../../utils/logger.js';
import type { UserTurnAttachment } from '../user-turn-input.js';
import type { SideChatConfig, SideChatStatus, SideChatView } from './types.js';

const log = createLogger('Gateway:SideChatRun');

export interface SideChatRunInput {
  content: string;
  attachments?: UserTurnAttachment[];
  clientMessageId?: string;
}

interface ActiveSideChatRun {
  sideChatId: string;
  clientInstanceId: string;
  parentConversationId: string;
  executionConversationId: string;
  runId: string;
  config: SideChatConfig;
  isExternal: boolean;
  abortController: AbortController;
  finished: Promise<void>;
  steerExternal: ((input: SideChatExternalSteerInput) => Promise<boolean>) | null;
  externalReady: Promise<void>;
  resolveExternalReady: () => void;
}

export interface SideChatRunServiceOptions {
  manager: EphemeralSideChatManager;
  getAgentService: () => AgentService;
  agentRunner: GatewayAgentRunner;
  publishRealtime: (topic: string, event: string, data: unknown) => void;
  completeRealtimeTopic: (topic: string) => void;
}

export class SideChatRunService {
  private readonly activeBySideChat = new Map<string, ActiveSideChatRun>();

  constructor(private readonly options: SideChatRunServiceOptions) {}

  submit(
    sideChatId: string,
    clientInstanceId: string,
    input: SideChatRunInput,
  ): { runId: string } {
    const text = input.content.trim();
    if (!text && !input.attachments?.length) {
      throw new SideChatError('content or attachments are required', 'INVALID_REQUEST');
    }
    const sideChat = this.options.manager.get(sideChatId, clientInstanceId);
    if (sideChat.status !== 'idle') {
      throw new SideChatError('A side chat run is already active', 'CONFLICT');
    }
    if (this.activeBySideChat.has(sideChatId)) {
      throw new SideChatError('A side chat run is already active', 'CONFLICT');
    }

    const externalAgent = sideChat.config.agentId ? getExternalAgent(sideChat.config.agentId) : undefined;
    let resolveExternalReady!: () => void;
    const externalReady = new Promise<void>((resolve) => {
      resolveExternalReady = resolve;
    });
    const run: ActiveSideChatRun = {
      sideChatId,
      clientInstanceId,
      parentConversationId: sideChat.parentConversationId,
      executionConversationId: this.options.manager.getRuntime(sideChatId, clientInstanceId).runtimeId,
      runId: randomUUID(),
      config: structuredClone(sideChat.config),
      isExternal: Boolean(externalAgent),
      abortController: new AbortController(),
      finished: Promise.resolve(),
      steerExternal: null,
      externalReady,
      resolveExternalReady,
    };
    this.activeBySideChat.set(sideChatId, run);
    this.options.manager.setStatus(sideChatId, clientInstanceId, 'running', run.runId);
    run.finished = this.execute(
      run,
      { content: text, attachments: input.attachments, clientMessageId: input.clientMessageId },
      run.config,
      externalAgent,
    ).catch((err) => {
      log.error({ err, sideChatId, runId: run.runId }, 'Side chat run cleanup failed');
    });
    return { runId: run.runId };
  }

  enqueue(
    sideChatId: string,
    clientInstanceId: string,
    input: SideChatRunInput,
  ): { runId?: string; delivery: 'next'; queued: boolean; inputId?: string; sideChat: SideChatView } {
    const text = input.content.trim();
    if (!text && !input.attachments?.length) {
      throw new SideChatError('content or attachments are required', 'INVALID_REQUEST');
    }
    const sideChat = this.options.manager.get(sideChatId, clientInstanceId);
    if (sideChat.status === 'promoting' || sideChat.status === 'closing') {
      throw new SideChatError('A side chat run is already active', 'CONFLICT');
    }
    if (sideChat.status === 'idle' && !this.activeBySideChat.has(sideChatId) && !sideChat.queuePaused) {
      const { runId } = this.submit(sideChatId, clientInstanceId, input);
      const nextView = this.options.manager.get(sideChatId, clientInstanceId);
      return { runId, delivery: 'next', queued: false, sideChat: nextView };
    }
    const { item, view } = this.options.manager.enqueueFollowUp(sideChatId, clientInstanceId, input);
    this.publishUpdated(sideChatId, clientInstanceId, view);
    return {
      runId: view.runId,
      delivery: 'next',
      queued: true,
      inputId: item.id,
      sideChat: view,
    };
  }

  updateFollowUp(
    sideChatId: string,
    clientInstanceId: string,
    inputId: string,
    patch: {
      version?: number;
      content?: string;
      attachments?: UserTurnAttachment[];
      position?: number;
    },
  ): SideChatView {
    const view = this.options.manager.updateFollowUp(sideChatId, clientInstanceId, inputId, patch);
    this.publishUpdated(sideChatId, clientInstanceId, view);
    return view;
  }

  removeFollowUp(
    sideChatId: string,
    clientInstanceId: string,
    inputId: string,
    version?: number,
  ): SideChatView {
    const view = this.options.manager.removeFollowUp(sideChatId, clientInstanceId, inputId, version);
    this.publishUpdated(sideChatId, clientInstanceId, view);
    return view;
  }

  pauseQueue(sideChatId: string, clientInstanceId: string): SideChatView {
    const view = this.options.manager.setQueuePaused(sideChatId, clientInstanceId, true);
    this.publishUpdated(sideChatId, clientInstanceId, view);
    return view;
  }

  resumeQueue(sideChatId: string, clientInstanceId: string): SideChatView {
    let view = this.options.manager.setQueuePaused(sideChatId, clientInstanceId, false);
    if (view.status === 'idle' && !this.activeBySideChat.has(sideChatId)) {
      const nextItem = this.options.manager.takeNextFollowUp(sideChatId, clientInstanceId);
      if (nextItem) {
        this.submit(sideChatId, clientInstanceId, {
          content: nextItem.content,
          attachments: nextItem.attachments,
          clientMessageId: nextItem.clientMessageId,
        });
        view = this.options.manager.get(sideChatId, clientInstanceId);
      }
    }
    this.publishUpdated(sideChatId, clientInstanceId, view);
    return view;
  }

  sendFollowUp(
    sideChatId: string,
    clientInstanceId: string,
    inputId: string,
    version?: number,
  ): { runId: string; delivery: 'next'; sideChat: SideChatView } {
    const sideChat = this.options.manager.get(sideChatId, clientInstanceId);
    if (sideChat.status !== 'idle' || this.activeBySideChat.has(sideChatId)) {
      throw new SideChatError('A side chat run is already active', 'CONFLICT');
    }
    const item = this.options.manager.takeFollowUpById(sideChatId, clientInstanceId, inputId, version);
    try {
      const { runId } = this.submit(sideChatId, clientInstanceId, {
        content: item.content,
        attachments: item.attachments,
        clientMessageId: item.clientMessageId,
      });
      const view = this.options.manager.get(sideChatId, clientInstanceId);
      this.publishUpdated(sideChatId, clientInstanceId, view);
      return { runId, delivery: 'next', sideChat: view };
    } catch (error) {
      this.options.manager.restoreFollowUpToFront(sideChatId, clientInstanceId, item);
      throw error;
    }
  }

  async steerFollowUp(
    sideChatId: string,
    clientInstanceId: string,
    inputId: string,
    version?: number,
  ): Promise<{ runId: string; delivery: 'steer' | 'next'; sideChat: SideChatView }> {
    const item = this.options.manager.takeFollowUpById(sideChatId, clientInstanceId, inputId, version);
    try {
      const result = await this.steer(sideChatId, clientInstanceId, {
        content: item.content,
        attachments: item.attachments,
        clientMessageId: item.clientMessageId,
      });
      const view = this.options.manager.get(sideChatId, clientInstanceId);
      this.publishUpdated(sideChatId, clientInstanceId, view);
      return { ...result, sideChat: view };
    } catch (error) {
      const restored = this.options.manager.restoreFollowUpToFront(sideChatId, clientInstanceId, item);
      if (restored) this.publishUpdated(sideChatId, clientInstanceId, restored);
      throw error;
    }
  }

  private publishUpdated(sideChatId: string, clientInstanceId: string, view: SideChatView): void {
    this.options.publishRealtime(`side-chat:${clientInstanceId}:${sideChatId}`, 'updated', { sideChat: view });
  }

  async steer(
    sideChatId: string,
    clientInstanceId: string,
    input: SideChatRunInput,
  ): Promise<{ runId: string; delivery: 'steer' | 'next' }> {
    const text = input.content.trim();
    if (!text && !input.attachments?.length) {
      throw new SideChatError('content or attachments are required', 'INVALID_REQUEST');
    }
    const sideChat = this.options.manager.get(sideChatId, clientInstanceId);
    if (sideChat.status === 'promoting' || sideChat.status === 'closing') {
      throw new SideChatError('A side chat run is already active', 'CONFLICT');
    }
    const active = this.activeBySideChat.get(sideChatId);
    if (sideChat.status === 'idle' && !active) {
      const { runId } = this.submit(sideChatId, clientInstanceId, input);
      return { runId, delivery: 'next' };
    }
    if (!active || active.clientInstanceId !== clientInstanceId) {
      throw new SideChatError('A side chat run is already active', 'CONFLICT');
    }

    let accepted = false;
    if (!active.abortController.signal.aborted) {
      if (active.isExternal) {
        await Promise.race([active.externalReady, active.finished]);
        if (active.steerExternal && !active.abortController.signal.aborted) {
          accepted = await active.steerExternal({
            content: text,
            attachments: input.attachments,
            clientMessageId: input.clientMessageId,
          });
        }
      } else {
        const agentService = this.options.getAgentService();
        if (typeof agentService.steerEphemeralTurn === 'function') {
          accepted = await agentService.steerEphemeralTurn({
            executionConversationId: active.executionConversationId,
            parentConversationId: active.parentConversationId,
            agentId: active.config.agentId,
            runId: active.runId,
            content: text,
            attachments: input.attachments,
            modelRef: active.config.modelRef,
            clientMessageId: input.clientMessageId,
          });
        }
      }
    }

    if (accepted) {
      let currentStatus: SideChatStatus = sideChat.status;
      try {
        currentStatus = this.options.manager.get(sideChatId, clientInstanceId).status;
      } catch {
        // Side chat may have closed concurrently.
      }
      if (currentStatus === 'waiting-input' || currentStatus === 'waiting-approval') {
        this.options.agentRunner.cancelClarificationForRun(active.runId);
        cancelExternalInteractionsForConversation(active.executionConversationId);
        try {
          this.options.manager.setStatus(sideChatId, clientInstanceId, 'running');
        } catch {
          // Side chat may have closed concurrently.
        }
      }
      return { runId: active.runId, delivery: 'steer' };
    }

    await active.finished.catch(() => {});
    const latest = this.options.manager.get(sideChatId, clientInstanceId);
    if (latest.status === 'idle' && !this.activeBySideChat.has(sideChatId)) {
      const { runId } = this.submit(sideChatId, clientInstanceId, input);
      return { runId, delivery: 'next' };
    }
    throw new SideChatError('A side chat run is already active', 'CONFLICT');
  }

  async abort(sideChatId: string, clientInstanceId: string, runId?: string): Promise<boolean> {
    this.options.manager.get(sideChatId, clientInstanceId);
    return this.cancelRun(sideChatId, clientInstanceId, runId);
  }

  /** Disposal has already removed the transcript from the public manager. */
  async cancelRun(sideChatId: string, clientInstanceId: string, runId?: string): Promise<boolean> {
    const active = this.activeBySideChat.get(sideChatId);
    if (!active || active.clientInstanceId !== clientInstanceId || (runId && active.runId !== runId)) return false;
    this.options.agentRunner.cancelClarificationForRun(active.runId);
    cancelExternalInteractionsForConversation(active.executionConversationId);
    this.options.agentRunner.unregisterExternalWebchatRun(active.executionConversationId, active.runId);
    active.abortController.abort();
    const embeddedAbort = abortEmbeddedRun(active.executionConversationId).catch(() => false);
    const SIDE_CHAT_STOP_WAIT_MS = 400;
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      embeddedAbort,
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, SIDE_CHAT_STOP_WAIT_MS);
        timer.unref();
      }),
    ]);
    if (timer) clearTimeout(timer);
    return true;
  }

  async dispose(sideChatId: string, clientInstanceId: string): Promise<boolean> {
    await this.abort(sideChatId, clientInstanceId).catch(() => false);
    return this.options.manager.dispose(sideChatId, clientInstanceId);
  }

  submitClarification(sideChatId: string, clientInstanceId: string, requestId: string, answer: ClarificationSubmission): boolean {
    const sideChat = this.options.manager.get(sideChatId, clientInstanceId);
    if (sideChat.clarification?.requestId !== requestId) return false;
    const handled = this.options.agentRunner.answerEphemeralClarification(requestId, answer)
      || (hasExternalInteraction(requestId)
        && Boolean(resolveExternalInteraction({ id: requestId, action: 'answer', ...answer })?.ok));
    if (handled) this.options.manager.setStatus(sideChatId, clientInstanceId, 'running');
    return handled;
  }

  private async execute(
    run: ActiveSideChatRun,
    input: SideChatRunInput,
    config: SideChatConfig,
    externalAgent: ExternalStoredAgent | undefined,
  ): Promise<void> {
    const topic = `run:${run.runId}`;
    const mapper = new ChatStreamMapper({
      runId: run.runId,
      conversationId: run.sideChatId,
      channel: 'side-chat',
      userText: input.content,
    });
    let activeToolCount = 0;
    let awaitingAnswerText = true;
    let narrationWindow: AbortController | undefined;
    const publish = (event: ReturnType<ChatStreamMapper['start']>[number]) => {
      if (event.type === 'tool_start') {
        activeToolCount += 1;
        awaitingAnswerText = true;
      } else if (event.type === 'tool_end') {
        activeToolCount = Math.max(0, activeToolCount - 1);
      } else if (event.type === 'thinking_delta') {
        awaitingAnswerText = true;
      } else if (event.type === 'assistant_delta' && event.payload.delta.trim() && activeToolCount === 0) {
        awaitingAnswerText = false;
      }
      if (
        event.type === 'clarify_request'
        || event.type === 'secret_request'
        || event.type === 'error'
        || event.type === 'run_end'
      ) {
        narrationWindow?.abort();
      }
      this.options.publishRealtime(topic, event.type, event);
    };
    const publishMapped = (event: { type: string; [key: string]: unknown }) => {
      if (run.abortController.signal.aborted) return;
      if (event.type === 'clarify_request') {
        this.options.manager.waitForInput(run.sideChatId, run.clientInstanceId, {
          ...readClarificationPresentation(event),
          expiresAt: typeof event.expiresAt === 'number' ? event.expiresAt : undefined,
          requestId: String(event.requestId),
          kind: event.kind === 'approval' ? 'approval' : 'input',
          question: String(event.question),


        }, event.kind === 'approval' ? 'waiting-approval' : 'waiting-input');
      }
      for (const mapped of mapper.map(event)) publish(mapped);
    };

    let stopSteerEvents: (() => void) | undefined;
    let runStatus: 'success' | 'cancelled' | 'error' = 'error';
    try {
      for (const event of mapper.start()) publish(event);
      publishMapped({
        type: 'user_message',
        content: input.content,
        media: input.attachments?.map(({ data: _data, ...attachment }) => attachment),
        timestamp: Date.now(),
        ...(input.clientMessageId ? { metadata: { clientMessageId: input.clientMessageId } } : {}),
      });
      this.options.agentRunner.registerExternalWebchatRun(
        run.executionConversationId,
        run.runId,
        (event: ClarificationStreamEvent) => publishMapped(event),
        {
          kind: 'side-chat',
          beforeClarificationResponse: () => {
            try {
              this.options.manager.setStatus(run.sideChatId, run.clientInstanceId, 'running');
              return true;
            } catch { return false; }
          },
        },
      );
      const snapshot = this.options.manager.getExecutionSnapshot(run.sideChatId, run.clientInstanceId);
      if (!input.content.trimStart().startsWith('/') && process.env.XOPC_LIVE_STATUS_LLM !== 'false') {
        narrationWindow = new AbortController();
        const narratorSignal = AbortSignal.any([run.abortController.signal, narrationWindow.signal]);
        void runLiveStatusNarrator({
          conversationId: snapshot.parentConversationId,
          runId: run.runId,
          agentId: config.agentId,
          signal: narratorSignal,
          isActive: () => awaitingAnswerText || activeToolCount > 0,
          getSnapshot: () => mapper.getLiveStatusSnapshot(),
          emit: (narrated) => {
            const event = mapper.emitNarratedLiveStatus(narrated);
            if (event) publish(event);
          },
        }).catch(() => {});
      }
      if (!externalAgent) {
        stopSteerEvents = snapshot.runtime.setOnMessageAppended((message) => {
          const userMsg = message as {
            role?: string;
            content?: unknown;
            media?: UserTurnAttachment[];
            timestamp?: number;
            turnId?: string;
            metadata?: { steered?: boolean; clientMessageId?: string };
          };
          if (userMsg.role !== 'user' || userMsg.turnId !== run.runId || !userMsg.metadata?.steered) {
            return;
          }
          publishMapped({
            type: 'user_message',
            content: userMsg.content,
            media: userMsg.media,
            timestamp: userMsg.timestamp ?? Date.now(),
            metadata: userMsg.metadata,
          });
        });
      }
      const result = externalAgent
        ? await runSideChatExternalTurn({
            executionConversationId: run.executionConversationId,
            parentConversationId: snapshot.parentConversationId,
            runId: run.runId,
            externalAgent,
            workspacePath: snapshot.workspacePath,
            content: input.content,
            attachments: input.attachments,
            clientMessageId: input.clientMessageId,
            modelRef: config.modelRef,
            thinkingLevel: config.thinkingLevel,
            serviceTier: config.serviceTier,
            transcriptRuntime: snapshot.runtime,
            existingBindingState: snapshot.externalBinding,
            onBindingUpdated: (state) => {
              this.options.manager.setExternalBinding(run.sideChatId, run.clientInstanceId, state);
            },
            abortSignal: run.abortController.signal,
            onEvent: publishMapped,
            registerSteerHandler: (handler) => {
              run.steerExternal = handler;
              run.resolveExternalReady();
            },
          })
        : await this.options.getAgentService().runEphemeralTurn({
            executionConversationId: run.executionConversationId,
            parentConversationId: snapshot.parentConversationId,
            agentId: config.agentId,
            runId: run.runId,
            content: input.content,
            attachments: input.attachments,
            modelRef: config.modelRef,
            thinkingLevel: config.thinkingLevel,
            transcriptRuntime: snapshot.runtime,
            abortSignal: run.abortController.signal,
            onEvent: publishMapped,
          });
      const cancelled = run.abortController.signal.aborted;
      const status = cancelled ? 'cancelled' : result.ok ? 'success' : 'error';
      runStatus = status;
      if (!result.ok && result.errorMessage) {
        const formatted = formatAgentRunErrorForClient(result.errorMessage, {
          provider: splitProviderModelRef(config.modelRef)?.provider,
          modelRef: config.modelRef || undefined,
        });
        for (const event of mapper.error(formatted)) publish(event);
      }
      for (const event of mapper.end(status, cancelled ? 'Interrupted' : result.errorMessage)) publish(event);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const formatted = formatAgentRunErrorForClient(message, {
        provider: splitProviderModelRef(config.modelRef)?.provider,
        modelRef: config.modelRef || undefined,
        error,
      });
      for (const event of mapper.error(formatted)) publish(event);
      for (const event of mapper.end('error', message)) publish(event);
    } finally {
      narrationWindow?.abort();
      stopSteerEvents?.();
      run.steerExternal = null;
      run.resolveExternalReady();
      this.options.agentRunner.unregisterExternalWebchatRun(run.executionConversationId, run.runId);
      this.activeBySideChat.delete(run.sideChatId);
      try {
        this.options.manager.getMessages(run.sideChatId, run.clientInstanceId);
        this.options.manager.setStatus(run.sideChatId, run.clientInstanceId, 'idle');
      } catch {
        // The side chat may have been closed while the run was stopping.
      }
      this.options.completeRealtimeTopic(topic);
      try {
        if (runStatus === 'success') {
          const nextItem = this.options.manager.takeNextFollowUp(run.sideChatId, run.clientInstanceId);
          if (nextItem) {
            this.submit(run.sideChatId, run.clientInstanceId, {
              content: nextItem.content,
              attachments: nextItem.attachments,
              clientMessageId: nextItem.clientMessageId,
            });
            const nextView = this.options.manager.get(run.sideChatId, run.clientInstanceId);
            this.publishUpdated(run.sideChatId, run.clientInstanceId, nextView);
          }
        } else if (this.options.manager.hasPendingFollowUps(run.sideChatId, run.clientInstanceId)) {
          const pausedView = this.options.manager.setQueuePaused(run.sideChatId, run.clientInstanceId, true);
          this.publishUpdated(run.sideChatId, run.clientInstanceId, pausedView);
        }
      } catch (err) {
        log.warn({ err, sideChatId: run.sideChatId }, 'Side chat follow-up drain failed');
      }
    }
  }
}
