/**
 * TurnDispatcher — single entry point for direct (non-bus) agent turns.
 *
 * Wraps the two existing direct-turn runners (one-shot and streaming) so the
 * parent `AgentService` no longer carries a pair of huge `createXxxDeps()`
 * factories. The public surface — `processDirect`, `processDirectStreaming`,
 * `steerWebchatSession`, `enqueueWebchatStreamEvent`,
 * `notifyWebchatTranscriptAppend` — matches what `AgentService` exposed
 * previously, so callers (gateway, CLI) are unchanged.
 *
 * Like `OutboundCoordinator` and `InboundLoop`, this class accepts a wide
 * dependency bag in its constructor (the direct-turn pipeline touches almost
 * every other subsystem). The win is that AgentService becomes the only place
 * that wires those dependencies together; individual responsibilities now live
 * in their own classes and are unit-testable.
 */

import type { TurnOrigin } from '@xopcai/endpoint-tools-protocol';
import { prependQuotedMessageToContent, type ResolvedMessageReplyTo, type UserTurnDocument } from '@xopcai/gateway-contract';

import type { Config } from '../../config/schema.js';
import type { ContextualLogger } from '../../utils/logger/types.js';

import type { AgentManager } from '../agent-manager.js';
import type { CommandHandler } from '../messaging/command-handler.js';
import type { ModelManager } from '../models/index.js';
import type { SessionConfigStore } from '../../session/index.js';
import type { SessionStore } from '../../session/store.js';
import type {
  SessionContext,
  SessionHydrator,
  SessionStateBag,
} from '../session/index.js';
import { queueEmbeddedSteer } from '../embedded/runs.js';
import { getExternalConversationAgent, runExternalDirectTurn } from '../external/index.js';
import type {
  InboundAttachmentInput,
  MediaRef,
} from '../../channels/attachments/inbound-persist.js';
import {
  buildDirectUserMessageContent,
} from '../service/build-direct-message-content.js';
import {
  runProcessDirectStreaming,
  type ProcessDirectStreamingDeps,
  type ProcessDirectStreamEvent,
} from '../service/process-direct-streaming.js';
import {
  runProcessDirect,
  type RunProcessDirectDeps,
} from '../service/process-direct-one-shot.js';
import { maybeEmitWebchatTts, type WebchatTtsResult } from '../service/webchat-tts.js';
import type { AgentSourceContext, AgentSourceContextResolver } from '../source-context/types.js';
import { summarizeSourceContext } from '../source-context/types.js';
import { hydrateUserTurnForLlm } from './attachment-pipeline.js';
import { resolveImageHandlingStrategy } from '../image/vision-detection.js';
import { waitForExpectedCloudCompanions } from '../../gateway/cloud-cell/cloud-cell-companion-hint.js';

export interface TurnDispatcherConfig {
  log: ContextualLogger;
  agentManager: AgentManager;
  sessionStore: SessionStore;
  modelManager: ModelManager;
  sessionConfigStore: SessionConfigStore;
  sessionState: SessionStateBag;
  commandHandler: CommandHandler;
  getConfig: () => Config | undefined;
  /** Strict accessor — required for direct-turn paths that must have a config. */
  requireConfig: () => Config;
  resolveSessionEndpoint: (conversationId: string) => Promise<{ channel: string; chatId: string }>;
  /** Establish per-session context (also creates the Agent + subscribes to events). */
  initSessionContext: (
    conversationId: string,
    channel: string,
    chatId: string,
    origin: TurnOrigin,
  ) => SessionContext;
  /** Per-session config hydration: workspace, model, thinking. */
  sessionHydrator: SessionHydrator;
  prepareInboundAttachments: (
    conversationId: string,
    attachments?: InboundAttachmentInput[],
  ) => Promise<MediaRef[] | undefined>;
  enqueueMaybeAutoTitleAfterPersist: (conversationId: string) => void;
  enqueueProvisionalSessionTitle?: (conversationId: string, userText: string) => void;
  applyExternalSessionTitle?: (conversationId: string, rawTitle: string) => void;
  endDirectRequestContext: () => void;
  /** Gateway hook fired after assistant text lands on disk (UI refetch). */
  onSessionTranscriptUpdated?: (conversationId: string) => void;
  resetSession: (conversationId: string) => Promise<{ transcriptId: string; previousTranscriptId: string } | null>;
  sourceContextResolver?: AgentSourceContextResolver;
}

export type DirectAttachment = InboundAttachmentInput;

export interface ProcessDirectOptions {
  signal?: AbortSignal;
  runId?: string;
  deadlineAtMs?: number;
  sourceContexts?: AgentSourceContext[];
}

export class TurnDispatcher {
  private readonly cfg: TurnDispatcherConfig;
  private readonly log: ContextualLogger;

  constructor(cfg: TurnDispatcherConfig) {
    this.cfg = cfg;
    this.log = cfg.log;
  }

  /** One-shot direct turn (CLI / embedded TUI / Automations). */
  async processDirect(
    content: string,
    conversationId: string,
    origin: TurnOrigin,
    attachments?: DirectAttachment[],
    thinking?: string,
    options?: ProcessDirectOptions,
  ): Promise<string> {
    if (content.trim()) {
      this.cfg.enqueueProvisionalSessionTitle?.(conversationId, content);
    }
    const barrier = await waitForExpectedCloudCompanions(
      this.cfg.agentManager.getEndpointTools()?.registry,
      { timeoutMs: 2_000, signal: options?.signal },
    );
    if (barrier.waitedMs > 0) {
      this.log.debug({ conversationId, ...barrier }, 'Turn-1 companion attach barrier completed');
    }
    if (getExternalConversationAgent(conversationId)) {
      let result: Awaited<ReturnType<typeof runExternalDirectTurn>> = null;
      try {
        result = await runExternalDirectTurn({
          conversationId,
          content,
          attachments,
          thinking,
          runId: options?.runId,
          signal: options?.signal,
          deadlineAtMs: options?.deadlineAtMs,
          cfg: this.cfg.getConfig(),
          sessionStore: this.cfg.sessionStore,
          sessionConfigStore: this.cfg.sessionConfigStore,
          onTitleUpdated: (title) => {
            this.cfg.applyExternalSessionTitle?.(conversationId, title);
          },
        });
      } finally {
        this.cfg.enqueueMaybeAutoTitleAfterPersist(conversationId);
      }
      if (result) {
        this.cfg.onSessionTranscriptUpdated?.(conversationId);
        if (result.status !== 'succeeded') throw result.error;
        return result.text;
      }
    }
    return runProcessDirect(this.buildOneShotDeps(), {
      content,
      conversationId,
      origin,
      attachments,
      thinking,
      signal: options?.signal,
      runId: options?.runId,
      deadlineAtMs: options?.deadlineAtMs,
    });
  }

  /** Streaming direct turn (webchat realtime / CLI streaming). */
  async *processDirectStreaming(
    content: string,
    conversationId: string,
    origin: TurnOrigin,
    attachments?: DirectAttachment[],
    thinking?: string,
    options?: {
      signal?: AbortSignal;
      runId?: string;
      deadlineAtMs?: number;
      gatewayRunStartedMonotonic?: number;
      sourceContexts?: AgentSourceContext[];
      replyTo?: ResolvedMessageReplyTo;
      clientMessageId?: string;
      presentation?: 'voice';
      onDeferredAudio?: (audio: WebchatTtsResult) => void;
    },
  ): AsyncGenerator<ProcessDirectStreamEvent, void, unknown> {
    const barrier = await waitForExpectedCloudCompanions(
      this.cfg.agentManager.getEndpointTools()?.registry,
      { timeoutMs: 2_000, signal: options?.signal },
    );
    if (barrier.waitedMs > 0) {
      this.log.debug({ conversationId, ...barrier }, 'Turn-1 companion attach barrier completed');
    }
    yield* runProcessDirectStreaming(this.buildStreamingDeps(), {
      content,
      conversationId,
      origin,
      attachments,
      thinking,
      signal: options?.signal,
      runId: options?.runId,
      deadlineAtMs: options?.deadlineAtMs,
      gatewayRunStartedMonotonic: options?.gatewayRunStartedMonotonic,
      sourceContexts: options?.sourceContexts,
      replyTo: options?.replyTo,
      clientMessageId: options?.clientMessageId,
      presentation: options?.presentation,
      onDeferredAudio: options?.onDeferredAudio,
    });
  }

  /** Push an out-of-band event into the live webchat stream for a session. */
  enqueueWebchatStreamEvent(
    conversationId: string,
    event: { type: string; [key: string]: unknown },
  ): void {
    const pub = this.cfg.sessionState.getWebchatPublisher(conversationId);
    if (pub) {
      pub(event);
    }
  }

  /** Stream assistant text to live webchat session + notify transcript listeners. */
  notifyWebchatTranscriptAppend(conversationId: string, assistantText: string): void {
    const trimmed = assistantText.trim();
    if (trimmed) {
      const message = {
        role: 'assistant',
        content: [{ type: 'text', text: trimmed }],
        timestamp: Date.now(),
      };
      this.enqueueWebchatStreamEvent(conversationId, { type: 'message_start', message });
      this.enqueueWebchatStreamEvent(conversationId, { type: 'message_update', message });
      this.enqueueWebchatStreamEvent(conversationId, { type: 'message_end', message });
    }
    this.cfg.onSessionTranscriptUpdated?.(conversationId);
  }

  /**
   * Queue a steering user message into pi-agent's in-flight run (delivered
   * after current tool work, before the next LLM call). See `Agent.steer`
   * in `@earendil-works/pi-agent-core`.
   */
  async steerWebchatSession(conversationId: string, text: string, expectedRunId?: string, options?: {
    attachments?: DirectAttachment[];
    sourceContexts?: AgentSourceContext[];
    replyTo?: ResolvedMessageReplyTo;
    voiceAgentInstruction?: boolean;
    clientMessageId?: string;
    userTurnDocument?: UserTurnDocument;
    onHandled?: () => void;
  }): Promise<boolean> {
    const trimmed = text.trim();
    if (!trimmed && !options?.attachments?.length && !options?.sourceContexts?.length) return false;
    try {
      if (options?.voiceAgentInstruction) {
        return await queueEmbeddedSteer(conversationId, trimmed, expectedRunId, { voiceAgentInstruction: true });
      }
      if (options?.attachments?.length || options?.sourceContexts?.length) {
        const c = this.cfg;
        const modelRef = c.modelManager.getModelForSession(conversationId);
        const prepared = await c.prepareInboundAttachments(conversationId, options.attachments);
        const message = await buildDirectUserMessageContent({
          content: trimmed, attachments: prepared, conversationId, config: c.requireConfig(),
          agentManager: c.agentManager, modelManager: c.modelManager,
        });
        const transcriptMessage = {
          ...message,
          metadata: {
            ...(options.clientMessageId ? { clientMessageId: options.clientMessageId, steered: true } : {}),
            ...(options.userTurnDocument ? { userTurnDocument: options.userTurnDocument } : {}),
            ...(options.sourceContexts?.length ? { sourceContexts: options.sourceContexts.map(summarizeSourceContext) } : {}),
            ...(options.replyTo ? { replyTo: options.replyTo } : {}),
          },
        };
        const hydrated = await hydrateUserTurnForLlm({ message: transcriptMessage, modelRef });
        const contextImages = resolveImageHandlingStrategy(modelRef) === 'native'
          ? options.sourceContexts?.flatMap(context => context.images ?? []) ?? [] : [];
        const llmSteerText = prependQuotedMessageToContent(hydrated.text, options.replyTo);
        return await queueEmbeddedSteer(conversationId, llmSteerText, expectedRunId, {
          images: [...hydrated.images, ...contextImages], transcriptMessage, onHandled: options.onHandled,
        });
      }
      if (options?.clientMessageId || options?.replyTo) {
        const transcriptMessage = {
          role: 'user' as const,
          content: trimmed,
          timestamp: Date.now(),
          metadata: {
            ...(options.clientMessageId ? { clientMessageId: options.clientMessageId, steered: true } : {}),
            ...(options.userTurnDocument ? { userTurnDocument: options.userTurnDocument } : {}),
            ...(options.replyTo ? { replyTo: options.replyTo } : {}),
          },
        };
        const llmSteerText = prependQuotedMessageToContent(trimmed, options.replyTo);
        return await queueEmbeddedSteer(conversationId, llmSteerText, expectedRunId, { transcriptMessage, onHandled: options.onHandled });
      }
      return await queueEmbeddedSteer(conversationId, trimmed, expectedRunId);
    } catch (err) {
      this.log.warn({ err, conversationId }, 'steerWebchatSession failed');
      if (expectedRunId !== undefined) throw err;
      return false;
    }
  }

  private buildStreamingDeps(): ProcessDirectStreamingDeps {
    const c = this.cfg;
    return {
      log: this.log,
      resolveSessionEndpoint: c.resolveSessionEndpoint,
      initDirectStreamingSession: c.initSessionContext,
      registerWebchatStreamPublisher: (sk, publisher) =>
        c.sessionState.registerWebchatPublisher(sk, publisher),
      unregisterWebchatStreamPublisher: (sk) => c.sessionState.unregisterWebchatPublisher(sk),
      agentManager: c.agentManager,
      hydrateSessionWorkspaceFromStore: (sk) => c.sessionHydrator.workspace(sk),
      hydrateSessionModelFromStore: (sk) => c.sessionHydrator.model(sk),
      sessionStore: c.sessionStore,
      modelManager: c.modelManager,
      applyResolvedThinkingLevel: (sk, t) => c.sessionHydrator.thinking(sk, t),
      getConfig: c.getConfig,
      sessionConfigStore: c.sessionConfigStore,
      commandHandler: c.commandHandler,
      prepareInboundAttachments: c.prepareInboundAttachments,
      buildTranscriptUserMessage: async (text, prepared, sk, options) =>
        buildDirectUserMessageContent({
          content: text,
          attachments: prepared,
          conversationId: sk,
          config: c.requireConfig(),
          agentManager: c.agentManager,
          modelManager: c.modelManager,
          suppressMediaPromptUris: options?.suppressMediaPromptUris,
        }),
      recordTaskReviewStreamHint: (sk, o) =>
        c.sessionState.recordTaskReviewStreamHint(sk, o),
      enqueueProvisionalSessionTitle: (sk, userText) => {
        c.enqueueProvisionalSessionTitle?.(sk, userText);
      },
      onTurnComplete: (sk, text) => {
        if (text) {
          c.sessionState.setLastAssistantText(sk, text);
        }
        c.enqueueMaybeAutoTitleAfterPersist(sk);
      },
      reloadWebchatTranscript: (sk) => {
        c.onSessionTranscriptUpdated?.(sk);
      },
      sourceContextResolver: c.sourceContextResolver,
      maybeEmitWebchatTts: (sk, hadVoice) =>
        maybeEmitWebchatTts(
          {
            config: c.getConfig(),
            getLastAssistantPlainText: (conversationId) =>
              c.sessionState.getLastAssistantText(conversationId) ??
              c.agentManager.getLastAssistantContent(conversationId) ??
              '',
            log: this.log,
          },
          sk,
          hadVoice,
        ),
      endDirectRequestContext: c.endDirectRequestContext,
      resetSession: c.resetSession,
    };
  }

  private buildOneShotDeps(): RunProcessDirectDeps {
    const c = this.cfg;
    const cfg = c.requireConfig();
    return {
      log: this.log,
      config: cfg,
      resolveSessionEndpoint: c.resolveSessionEndpoint,
      initSessionContext: (sk, channel, chatId, origin) => {
        void c.initSessionContext(sk, channel, chatId, origin);
      },
      hydrateSessionWorkspaceFromStore: (sk) => c.sessionHydrator.workspace(sk),
      hydrateSessionModelFromStore: (sk) => c.sessionHydrator.model(sk),
      agentManager: c.agentManager,
      sessionStore: c.sessionStore,
      modelManager: c.modelManager,
      applyResolvedThinkingLevel: (sk, t) => c.sessionHydrator.thinking(sk, t),
      prepareInboundAttachments: c.prepareInboundAttachments,
      commandHandler: c.commandHandler,
      onTurnComplete: (sk, text) => {
        if (text) {
          c.sessionState.setLastAssistantText(sk, text);
        }
        c.enqueueMaybeAutoTitleAfterPersist(sk);
      },
      endDirectRequestContext: c.endDirectRequestContext,
      resetSession: c.resetSession,
    };
  }
}
