import { readClarificationPresentation } from '@xopcai/gateway-contract';
import type { ClarificationSubmission } from '@xopcai/gateway-contract';
import { randomUUID } from 'node:crypto';

import { formatAgentRunErrorForClient } from '../../agent/client-error-format.js';
import {
  cancelExternalInteractionsForConversation,
  getExternalAgent,
  hasExternalInteraction,
  resolveExternalInteraction,
} from '../../agent/external/index.js';
import type { AgentService } from '../../agent/service.js';
import { abortEmbeddedRun } from '../../agent/embedded/runs.js';
import { splitProviderModelRef } from '../../providers/model-ref.js';
import { ChatStreamMapper } from '../chat-stream/mapper.js';
import type { ClarificationStreamEvent } from '../ephemeral-clarification-waiter.js';
import type { GatewayAgentRunner } from '../service/agent-runner.js';
import { runSideChatExternalTurn } from './external-runner.js';
import { SideChatError, type EphemeralSideChatManager } from './manager.js';
import { createLogger } from '../../utils/logger.js';
import type { UserTurnAttachment } from '../user-turn-input.js';
import type { SideChatConfig } from './types.js';

const log = createLogger('Gateway:SideChatRun');

interface ActiveSideChatRun {
  sideChatId: string;
  clientInstanceId: string;
  executionConversationId: string;
  runId: string;
  abortController: AbortController;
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
    input: { content: string; attachments?: UserTurnAttachment[] },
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

    const run: ActiveSideChatRun = {
      sideChatId,
      clientInstanceId,
      executionConversationId: this.options.manager.getRuntime(sideChatId, clientInstanceId).runtimeId,
      runId: randomUUID(),
      abortController: new AbortController(),
    };
    this.activeBySideChat.set(sideChatId, run);
    this.options.manager.setStatus(sideChatId, clientInstanceId, 'running', run.runId);
    void this.execute(run, { content: text, attachments: input.attachments }, sideChat.config).catch((err) => {
      log.error({ err, sideChatId, runId: run.runId }, 'Side chat run cleanup failed');
    });
    return { runId: run.runId };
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
    input: { content: string; attachments?: UserTurnAttachment[] },
    config: SideChatConfig,
  ): Promise<void> {
    const topic = `run:${run.runId}`;
    const mapper = new ChatStreamMapper({
      runId: run.runId,
      conversationId: run.sideChatId,
      channel: 'side-chat',
    });
    const publish = (event: ReturnType<ChatStreamMapper['start']>[number]) => {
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

    try {
      for (const event of mapper.start()) publish(event);
      publishMapped({
        type: 'user_message',
        content: input.content,
        media: input.attachments?.map(({ data: _data, ...attachment }) => attachment),
        timestamp: Date.now(),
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
      const externalAgent = config.agentId ? getExternalAgent(config.agentId) : undefined;
      const result = externalAgent
        ? await runSideChatExternalTurn({
            executionConversationId: run.executionConversationId,
            parentConversationId: snapshot.parentConversationId,
            runId: run.runId,
            externalAgent,
            workspacePath: snapshot.workspacePath,
            content: input.content,
            attachments: input.attachments,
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
      });
      for (const event of mapper.error(formatted)) publish(event);
      for (const event of mapper.end('error', message)) publish(event);
    } finally {
      this.options.agentRunner.unregisterExternalWebchatRun(run.executionConversationId, run.runId);
      this.activeBySideChat.delete(run.sideChatId);
      try {
        this.options.manager.getMessages(run.sideChatId, run.clientInstanceId);
        this.options.manager.setStatus(run.sideChatId, run.clientInstanceId, 'idle');
      } catch {
        // The side chat may have been closed while the run was stopping.
      }
      this.options.completeRealtimeTopic(topic);
    }
  }
}
