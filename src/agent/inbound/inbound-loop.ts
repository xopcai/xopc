import { withModelUsageOrigin } from '../../providers/model-usage.js';
/**
 * InboundLoop — owns the bus-driven inbound pipeline.
 *
 * Replaces the previous `AgentService.start()` while-loop, `handleInboundMessage`,
 * and `handleSystemMessage` methods. Everything that "a message arrives, run the
 * agent turn, publish the reply" needs is concentrated here; the parent
 * `AgentService` now just constructs the loop with collaborators and forwards
 * start/stop to it.
 *
 * The constructor takes a fairly wide config because handling a single inbound
 * message touches almost every subsystem (router, command handler, lifecycle
 * manager, agent orchestrator, outbound coordinator, session state, etc.). All
 * dependencies are injected so this class is unit-testable and the inbound
 * pipeline can evolve without touching `AgentService`.
 */

import type { AgentMessage } from '@earendil-works/pi-agent-core';

import type { MessageBus, InboundMessage } from '../../infra/bus/index.js';
import { MessageBusShutdownError } from '../../infra/bus/index.js';
import type { Config } from '../../config/schema.js';
import type { ChannelManager } from '../../channels/manager.js';
import { runWithLogContext, updateAsyncLogContext } from '../../utils/logger.js';
import type { ContextualLogger } from '../../utils/logger/types.js';

import type { AgentManager } from '../agent-manager.js';
import type { AgentOrchestrator } from '../orchestration/index.js';
import type { CommandHandler, OutboundCoordinator, StreamManager } from '../messaging/index.js';
import type { MessageRouter } from '../messaging/message-router.js';
import type { ModelManager } from '../models/index.js';
import type {
  SessionContext,
  SessionContextManager,
  SessionHydrator,
  SessionLifecycleManager,
  SessionStateBag,
} from '../session/index.js';
import type { HookHandler } from '../lifecycle/hook-handler.js';
import type { SessionStore } from '../../session/store.js';
import { initSessionTurn } from '../../session/init-session-turn.js';
import { shouldSkipResetOverlapCommand } from '../../session/reset-triggers.js';
import type { StreamHandle } from '../service.types.js';
import { sanitizeAssistantOutput } from '@xopcai/gateway-contract';
import { runEmbeddedTurnForSession } from '../embedded/run-for-session.js';
import {
  getExternalConversationAgent,
  resolveExternalSlashCommandDispositionAsync,
  runExternalDirectTurn,
} from '../external/index.js';
import { isExternalMessagingChannel } from '../../channels/internal-outbound.js';
import { readMediaBuffer } from '../../media/store.js';
import { tryParseMediaUri } from '../../media/uri.js';
import { buildOutboundMediaMetadata, detectToolMediaMimeType, mediaTypeFromMimeType } from '../tools/tool-media.js';
import { verifiedChannelInbound } from '../../channels/verified-inbound.js';
import { isAsyncMediaChatChannel } from '../../media/async-chat-session.js';
import {
  confirmPendingVideoDraft,
  formatVideoDraftConfirmationReply,
  hasPendingVideoDraft,
  isVideoDraftConfirmationText,
} from '../../video-generation/confirm-draft.js';
import { inboundMessageLogRequestId } from '../service-inbound-utils.js';

/** Initial back-off when bus consume fails. Doubles each consecutive failure. */
const INBOUND_CONSUME_BASE_BACKOFF_MS = 1_000;
/** Hard cap on back-off so a long bus outage settles at one retry per 30s. */
const INBOUND_CONSUME_MAX_BACKOFF_MS = 30_000;

export interface InboundLoopConfig {
  log: ContextualLogger;
  agentId: string;
  bus: MessageBus;
  hookHandler: HookHandler;
  messageRouter: MessageRouter;
  commandHandler: CommandHandler;
  sessionContextManager: SessionContextManager;
  agentManager: AgentManager;
  sessionLifecycleManager: SessionLifecycleManager;
  agentOrchestrator: AgentOrchestrator;
  outboundCoordinator: OutboundCoordinator;
  streamManager: StreamManager;
  sessionState: SessionStateBag;
  sessionStore: SessionStore;
  modelManager: ModelManager;

  /** Register a per-session agent-event subscription (idempotent). */
  setupSessionEventHandling: (conversationId: string) => void;
  /** Per-session config hydration (workspace + model override) before a turn runs. */
  sessionHydrator: SessionHydrator;
  /** Returns the visible last assistant text used for outbound delivery. */
  getLastAssistantPlainText: (conversationId: string) => string;
  /** Pre-turn auto-compaction (only used by system messages). */
  /** Fire-and-forget auto-title (no-ops for cron/heartbeat keys). */
  enqueueMaybeAutoTitleAfterPersist: (conversationId: string) => void;
  /** Fire-and-forget provisional + early title from first user text. */
  enqueueProvisionalSessionTitle?: (conversationId: string, userText: string) => void;
  /** Apply a native title emitted by an external runtime (Codex / ACP). */
  applyExternalSessionTitle?: (conversationId: string, rawTitle: string) => void;
  /** Effective merged config snapshot. */
  getConfig: () => Config | undefined;
  /** Archive transcript + new session id (freshness / reset trigger rollover). */
  resetSession: (conversationId: string) => Promise<{ transcriptId: string; previousTranscriptId: string } | null>;
  /** Connect a channel stream handle for partial assistant text rendering. */
  setStreamHandle: (handle: StreamHandle) => void;
}

export class InboundLoop {
  private readonly cfg: InboundLoopConfig;
  private readonly log: ContextualLogger;
  private running = false;
  private channelManagerRef: ChannelManager | null = null;

  constructor(cfg: InboundLoopConfig) {
    this.cfg = cfg;
    this.log = cfg.log;
  }

  setChannelManager(channelManager: ChannelManager | null): void {
    this.channelManagerRef = channelManager;
  }

  isRunning(): boolean {
    return this.running;
  }

  /** Begin consuming inbound messages from the bus until {@link stop} or shutdown. */
  async start(): Promise<void> {
    this.running = true;
    await this.cfg.hookHandler.trigger('session_start', { transcriptId: this.cfg.agentId });

    // Errors fall into two buckets:
    //   1. `bus.consumeInbound()` itself threw → infrastructure problem; back off
    //      exponentially so a flapping bus does not pin the CPU at 100%.
    //   2. `handleInboundMessage(msg)` threw → record interruption for durable
    //      messages and continue processing the independent next message.
    // Shutdown (`MessageBusShutdownError`) is the only signal that breaks the loop.
    let consecutiveConsumeFailures = 0;

    while (this.running) {
      let msg: InboundMessage;
      try {
        msg = await this.cfg.bus.consumeInbound();
        consecutiveConsumeFailures = 0;
      } catch (error) {
        if (error instanceof MessageBusShutdownError) {
          break;
        }
        consecutiveConsumeFailures += 1;
        const delayMs = Math.min(
          INBOUND_CONSUME_MAX_BACKOFF_MS,
          INBOUND_CONSUME_BASE_BACKOFF_MS * 2 ** (consecutiveConsumeFailures - 1),
        );
        const em = error instanceof Error ? error.message : String(error);
        this.log.error(
          {
            err: error,
            errorMessage: em,
            phase: 'inbound_consume',
            consecutiveFailures: consecutiveConsumeFailures,
            backoffMs: delayMs,
          },
          `Bus consume failed (backing off ${delayMs}ms): ${em}`,
        );
        await new Promise((resolve) => setTimeout(resolve, delayMs));
        continue;
      }

      let began = false;
      let completed = false;
      try {
        began = this.cfg.bus.beginInboundProcessing?.(msg) ?? true;
        if (!began) continue;
        await this.handleInboundMessage(msg);
        completed = true;
      } catch (error) {
        const em = error instanceof Error ? error.message : String(error);
        this.log.error(
          {
            err: error,
            errorMessage: em,
            phase: 'inbound_handle',
            channel: msg.channel,
            chatId: msg.chat_id,
          },
          `Inbound message handler failed: ${em}`,
        );
      } finally {
        if (began) {
          try {
            this.cfg.bus.finishInboundProcessing?.(msg, completed);
          } catch (err) {
            this.log.error({ err, channel: msg.channel }, 'Could not record inbound processing outcome');
          }
        }
      }
    }

    await this.cfg.hookHandler.trigger('session_end', {
      transcriptId: this.cfg.agentId,
      messageCount: 0,
    });
  }

  /** Cooperatively stop the loop; the current message (if any) is allowed to finish. */
  stop(): void {
    this.running = false;
  }

  private async handleInboundMessage(msg: InboundMessage): Promise<void> {
    return withModelUsageOrigin(msg.channel === 'system' ? 'background' : 'interactive', () => this.handleInboundMessageScoped(msg));
  }

  private async handleInboundMessageScoped(msg: InboundMessage): Promise<void> {
    const requestId = inboundMessageLogRequestId(msg);

    await runWithLogContext({ requestId }, async () => {
      const routing = await this.cfg.messageRouter.routeMessage(msg);
      const { context, isCommand, command, commandArgs } = routing;

      const sessionContext: SessionContext = {
        conversationId: context.conversationId,
        channel: context.channel,
        chatId: context.chatId,
        senderId: context.senderId || '',
        isGroup: context.isGroup || false,
        origin: { type: 'channel', channel: context.channel },
        metadata: {
          accountId: msg.metadata?.accountId,
          threadId: msg.metadata?.threadId,
          inboundMessageId: msg.metadata?.messageId,
          ...(typeof msg.metadata?.channelReplyId === 'string' ? { channelReplyId: msg.metadata.channelReplyId } : {}),
          transcribedVoice: msg.metadata?.transcribedVoice === true,
          sessionWebhook: msg.metadata?.sessionWebhook,
          conversationId: context.conversationId,
        },
      };

      const sessionMetadata = await this.cfg.sessionStore.getMetadata(sessionContext.conversationId).catch(() => null);
      updateAsyncLogContext({
        conversationId: sessionContext.conversationId,
        ...(sessionMetadata?.transcriptId ? { transcriptId: sessionMetadata.transcriptId } : {}),
      });

      await this.cfg.sessionContextManager.runWith(sessionContext, async () => {
        // `subscribeToSession` requires an Agent instance; without this the first inbound never
        // registers `message_update` streaming (second turn behaved differently).
        this.cfg.agentManager.getOrCreateAgent(sessionContext.conversationId);
        this.cfg.setupSessionEventHandling(sessionContext.conversationId);

        await this.cfg.sessionLifecycleManager.startSession(sessionContext);

        let typingController: ReturnType<OutboundCoordinator['createTypingControllerForInbound']> = null;
        let inboundTurnArmed = false;
        let busProcessFailed: string | undefined;
        let inboundMsg = msg;

        try {
          if (msg.channel === 'system') {
            await this.handleSystemMessage(msg, sessionContext);
            return;
          }

          if (this.channelManagerRef && msg.channel !== 'cli') {
            await this.channelManagerRef.dispatchInboundMessageAction(msg);
          }

          const cfg = this.cfg.getConfig();
          let effectiveContent = msg.content;
          let resetTriggeredAtInit = false;
          const externalAgent = getExternalConversationAgent(sessionContext.conversationId);
          const externalSlash = externalAgent && typeof msg.content === 'string'
            ? await resolveExternalSlashCommandDispositionAsync(externalAgent.execution, msg.content)
            : undefined;
          const externalOwnsSlash = externalSlash?.owner === 'external';

          if (cfg && typeof msg.content === 'string' && !externalOwnsSlash) {
            const turn = await initSessionTurn({
              cfg,
              conversationId: sessionContext.conversationId,
              body: msg.content,
              resetSession: (sk) => this.cfg.resetSession(sk),
            });
            resetTriggeredAtInit = turn.resetTriggered;

            if (turn.bareReset && turn.ackMessage) {
              await this.cfg.bus.publishOutbound({
                channel: sessionContext.channel,
                chat_id: sessionContext.chatId,
                content: turn.ackMessage,
                type: 'message',
              });
              return;
            }

            effectiveContent = turn.bodyStripped;
          }

          if (isCommand && command && !externalOwnsSlash) {
            if (!shouldSkipResetOverlapCommand(command, resetTriggeredAtInit)) {
              const handled = await this.cfg.commandHandler.executeCommand(command, commandArgs || '', {
                conversationId: sessionContext.conversationId,
                channel: sessionContext.channel,
                chatId: sessionContext.chatId,
                senderId: sessionContext.senderId,
                isGroup: sessionContext.isGroup,
                inboundMetadata: msg.metadata,
              });
              if (handled) {
                return;
              }
            }
          }

          if (
            !externalOwnsSlash
            && typeof effectiveContent === 'string'
            && !msg.attachments?.length
            && !msg.media?.length
            && isAsyncMediaChatChannel(sessionContext.channel)
            && isVideoDraftConfirmationText(effectiveContent)
            && hasPendingVideoDraft(sessionContext.conversationId)
          ) {
            const confirmation = await confirmPendingVideoDraft({
              conversationId: sessionContext.conversationId,
            });
            await this.cfg.bus.publishOutbound({
              channel: sessionContext.channel,
              chat_id: sessionContext.chatId,
              content: formatVideoDraftConfirmationReply(effectiveContent, confirmation),
              type: 'message',
              ...(sessionContext.metadata ? { metadata: sessionContext.metadata } : {}),
            });
            return;
          }

          inboundMsg =
            effectiveContent !== msg.content ? { ...msg, content: effectiveContent } : msg;

          // Continuous typing indicator (renews every 5 seconds); stopped only AFTER outbound.
          typingController = this.cfg.outboundCoordinator.createTypingControllerForInbound(msg);
          typingController?.start();

          if (this.channelManagerRef && msg.channel !== 'cli') {
            const meta = msg.metadata as Record<string, unknown> | undefined;
            const streamHandle = this.channelManagerRef.startStream(
              msg.channel,
              msg.chat_id,
              meta?.accountId as string | undefined,
              {
                threadId: meta?.threadId as string | undefined,
                replyToMessageId: meta?.messageId as string | undefined,
              },
            );
            if (streamHandle) {
              this.cfg.setStreamHandle(streamHandle as StreamHandle);
            }
          }

          this.cfg.sessionState.beginInboundTurn(sessionContext.conversationId);
          inboundTurnArmed = true;
          try {
            if (inboundMsg.content.trim()) {
              this.cfg.enqueueProvisionalSessionTitle?.(sessionContext.conversationId, inboundMsg.content);
            }
            if (getExternalConversationAgent(sessionContext.conversationId)) {
              try {
                const extResult = await runExternalDirectTurn({
                  conversationId: sessionContext.conversationId,
                  content: inboundMsg.content,
                  attachments: inboundMsg.attachments,
                  cfg: this.cfg.getConfig(),
                  sessionStore: this.cfg.sessionStore,
                  onTitleUpdated: (title) => {
                    this.cfg.applyExternalSessionTitle?.(sessionContext.conversationId, title);
                  },
                  onTextUpdate: (fullText) => {
                    this.cfg.streamManager.update(fullText);
                  },
                });
                if (extResult) {
                  this.cfg.sessionState.setLastAssistantText(sessionContext.conversationId, extResult.text);
                  if (extResult.status !== 'succeeded') {
                    busProcessFailed = extResult.error.message;
                  } else if (extResult.fallbackDeliverables?.length && isExternalMessagingChannel(sessionContext.channel)) {
                    for (const item of extResult.fallbackDeliverables) {
                      const parsedUri = item.uri ? tryParseMediaUri(item.uri) : null;
                      if (!parsedUri) continue;
                      try {
                        const loaded = await readMediaBuffer(parsedUri.id, parsedUri.bucket);
                        const mimeType = item.mimeType || detectToolMediaMimeType(loaded.buffer, loaded.path);
                        const mediaType = mediaTypeFromMimeType(mimeType);
                        const outboundMetadata = buildOutboundMediaMetadata(msg.metadata, item.title);
                        await this.cfg.bus.publishOutbound({
                          channel: sessionContext.channel,
                          chat_id: sessionContext.chatId,
                          content: '',
                          mediaUrl: `data:${mimeType};base64,${loaded.buffer.toString('base64')}`,
                          mediaType,
                          ...(outboundMetadata ? { metadata: outboundMetadata } : {}),
                        });
                      } catch (mediaErr) {
                        this.log.warn(
                          { err: mediaErr, conversationId: sessionContext.conversationId, uri: item.uri },
                          'Failed to deliver fallback external media to channel',
                        );
                      }
                    }
                  }
                }
              } finally {
                this.cfg.enqueueMaybeAutoTitleAfterPersist(sessionContext.conversationId);
              }
            } else {
              await this.cfg.agentOrchestrator.process(inboundMsg, sessionContext, verifiedChannelInbound(msg));
            }
          } catch (procErr) {
            busProcessFailed = procErr instanceof Error ? procErr.message : String(procErr);
            throw procErr;
          }
        } finally {
          await this.cfg.sessionLifecycleManager.endSession(sessionContext);
          await this.cfg.streamManager.end();
          try {
            await this.cfg.outboundCoordinator.sendFinalResponse(msg, sessionContext);
          } finally {
            // Clear typing AFTER outbound (incl. TTS); otherwise Weixin shows typing_off before the message.
            await typingController?.stop();
          }
          if (inboundTurnArmed) {
            const meta = msg.metadata as Record<string, unknown> | undefined;
            const assistantPlainText = this.cfg.getLastAssistantPlainText(sessionContext.conversationId) ?? '';
            try {
              await this.cfg.outboundCoordinator.emitSessionTurnComplete({
                conversationId: sessionContext.conversationId,
                channel: sessionContext.channel,
                chatId: sessionContext.chatId,
                inboundUserText: inboundMsg.content,
                assistantPlainText,
                aborted: false,
                ...(busProcessFailed !== undefined ? { streamError: busProcessFailed } : {}),
                skipTaskReview: false,
                outboundMetadata: {
                  accountId: meta?.accountId,
                  threadId: meta?.threadId,
                },
              });
            } catch (turnErr) {
              const em = turnErr instanceof Error ? turnErr.message : String(turnErr);
              this.log.warn(
                { err: turnErr, conversationId: sessionContext.conversationId },
                `Session turn complete failed: ${em}`,
              );
            }
            this.cfg.sessionState.endInboundTurn(sessionContext.conversationId);
          }
        }
      });
    });
  }

  private async handleSystemMessage(msg: InboundMessage, context: SessionContext): Promise<void> {
    this.log.debug({ conversationId: context.conversationId }, 'Processing system message');

    await this.cfg.sessionHydrator.workspace(context.conversationId);
    await this.cfg.sessionHydrator.model(context.conversationId);

    const systemMessage: AgentMessage = {
      role: 'user',
      content: [{ type: 'text', text: `[System: ${msg.sender_id}] ${msg.content}` }],
      timestamp: Date.now(),
    };

    try {
      const result = await runEmbeddedTurnForSession({
        conversationId: context.conversationId,
        userMessage: systemMessage,
        sessionStore: this.cfg.sessionStore,
        agentManager: this.cfg.agentManager,
        modelManager: this.cfg.modelManager,
        getConfig: this.cfg.getConfig,
      });

      const rawFinalContent = result.lastAssistantText ?? this.cfg.getLastAssistantPlainText(context.conversationId);
      const finalContent = rawFinalContent ? sanitizeAssistantOutput(rawFinalContent) : '';
      if (finalContent) {
        this.cfg.sessionState.setLastAssistantText(context.conversationId, finalContent);
        const hookResult = await this.cfg.hookHandler.runMessageSending(
          context.chatId,
          finalContent,
          context.channel,
        );
        if (hookResult.send) {
          await this.cfg.bus.publishOutbound({
            channel: context.channel,
            chat_id: context.chatId,
            content: hookResult.content || finalContent,
            type: 'message',
          });
        }
      }
      this.cfg.enqueueMaybeAutoTitleAfterPersist(context.conversationId);
    } catch (error) {
      const em = error instanceof Error ? error.message : String(error);
      this.log.error(
        {
          err: error,
          errorMessage: em,
          conversationId: context.conversationId,
          channel: context.channel,
          chatId: context.chatId,
          senderId: msg.sender_id,
        },
        `System message handling failed: ${em}`,
      );
      await this.cfg.bus.publishOutbound({
        channel: context.channel,
        chat_id: context.chatId,
        content: '❌ An error occurred while processing the system message.',
        type: 'message',
      });
    }
  }
}
