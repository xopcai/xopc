import { getAsyncHandleWakeupInput } from '../async-handles/wakeup.js';
import { getMcpSetupResumeInput } from '../mcp/continuation-input.js';
/**
 * Shared building blocks for the two direct-turn entry points (streaming
 * webchat realtime and one-shot CLI). Both flows do the same hydrate → maybe-slash
 * → run-embedded-turn → after-turn dance; this module captures that core so
 * the entry points only manage their I/O specifics (event sink, voice STT,
 * TTS, transcript persistence).
 */

import crypto from 'node:crypto';

import { isAssistantConversation } from '../../assistant/repository.js';
import { isXopcDatabaseOpen } from '../../storage/sqlite/index.js';
import { getBrowserResumeInput } from '../../browser/assistance.js';
import { getConnectionResumeInput } from '../../storage/sqlite/connection-wait-repository.js';
import { getClarificationResumeInput } from '../../storage/sqlite/clarification-wait-repository.js';
import { getSecretResumeInput } from '../../storage/sqlite/secret-request-repository.js';
import { getTaskContinuation } from '../../tasks/task-continuation.js';

import type { TurnOrigin } from '@xopcai/endpoint-tools-protocol';
import type { AgentMessage } from '@earendil-works/pi-agent-core';
import type { ImageContent } from '@earendil-works/pi-ai';
import { prependQuotedMessageToContent, type ResolvedMessageReplyTo } from '@xopcai/gateway-contract';
import type { AgentSourceContext } from '../source-context/types.js';
import { injectSourceContextsIntoUserMessage } from '../source-context/injector.js';

import { commandRegistry } from '../../chat-commands/registry.js';
import { shouldSkipResetOverlapCommand } from '../../session/reset-triggers.js';
import { hydrateUserTurnForLlm, type TranscriptUserMessage } from '../inbound/attachment-pipeline.js';
import type { CommandHandler } from '../messaging/command-handler.js';
import type { CommandStreamEvent } from '../../chat-commands/types.js';
import type { SessionStore } from '../../session/index.js';
import type { Config } from '../../config/schema.js';
import type { AgentInstanceGateway } from '../agent-instance-gateway.js';
import type { ModelManager } from '../models/index.js';
import { runEmbeddedTurnForSession } from '../embedded/run-for-session.js';
import type { EmbeddedStreamEvent } from '../embedded/types.js';
import { resolveImageHandlingStrategy } from '../image/vision-detection.js';
import * as taskContextAssembler from '../../tasks/task-context-assembler.js';

export interface HydratePerTurnStateDeps {
  hydrateSessionWorkspaceFromStore: (conversationId: string) => Promise<void>;
  hydrateSessionModelFromStore: (conversationId: string) => Promise<void>;
  applyResolvedThinkingLevel: (conversationId: string, thinking?: string | null) => Promise<void>;
}

/** Workspace + model + thinking level — common prep before any direct turn. */
export async function hydratePerTurnState(
  deps: HydratePerTurnStateDeps,
  conversationId: string,
  thinking?: string,
): Promise<void> {
  await deps.hydrateSessionWorkspaceFromStore(conversationId);
  await deps.hydrateSessionModelFromStore(conversationId);
  await deps.applyResolvedThinkingLevel(conversationId, thinking);
}

export interface SlashCommandTask {
  /** True if the input parsed as a registered slash command (handled or not). */
  matched: boolean;
  /** Aggregated user-visible reply text (assistant view). */
  aggregatedText: string;
  /** The parsed command name when matched. */
  command?: string;
  /** Structured command result metadata for webchat and other rich clients. */
  metadata?: Record<string, unknown>;
}

export interface TryRunSlashCommandDeps {
  commandHandler: Pick<CommandHandler, 'executeCommandAndAggregateReply'>;
  log: { warn: (obj: Record<string, unknown>, msg: string) => void };
}

/**
 * Detect a slash command and, if registered, execute it and aggregate the reply
 * text. Errors thrown inside the command surface as `aggregatedText` so callers
 * can persist the receipt or stream it as a token.
 */
export async function tryRunSlashCommand(
  deps: TryRunSlashCommandDeps,
  ctx: {
    conversationId: string;
    channel: string;
    chatId: string;
    senderId?: string;
    isGroup?: boolean;
    inboundMetadata?: Record<string, unknown>;
  },
  content: string,
  options?: {
    origin?: TurnOrigin;
    skipResetCommands?: boolean;
    emitEvent?: (event: CommandStreamEvent) => void | Promise<void>;
    sourceContexts?: AgentSourceContext[];
  },
): Promise<SlashCommandTask> {
  // Background task material is data, even when a line starts with an absolute path or a control command.
  if (options?.origin?.type === 'system' && options.origin.source === 'task') return { matched: false, aggregatedText: '' };

  const parsed = commandRegistry.parseRegisteredSlashCommand(content);
  if (!parsed) {
    return { matched: false, aggregatedText: '' };
  }
  if (options?.skipResetCommands && shouldSkipResetOverlapCommand(parsed.command, true)) {
    return { matched: false, aggregatedText: '' };
  }
  const explicitSourceContexts = options?.sourceContexts?.filter(
    (context) => context.kind !== 'device_context' && context.kind !== 'chat_schedule',
  );
  if (explicitSourceContexts?.length && !parsed.definition.acceptsContext) {
    return {
      matched: true,
      aggregatedText: `Command /${parsed.command} does not accept Note context. Remove the Note reference or use it with a regular prompt.`,
      command: parsed.command,
    };
  }
  try {
    const { handled, aggregatedText, metadata } = await deps.commandHandler.executeCommandAndAggregateReply(
      parsed.command,
      parsed.args,
      {
        conversationId: ctx.conversationId,
        channel: ctx.channel,
        chatId: ctx.chatId,
        senderId: ctx.senderId ?? '',
        isGroup: ctx.isGroup ?? false,
        inboundMetadata: ctx.inboundMetadata ?? {},
        sourceContexts: explicitSourceContexts?.length ? explicitSourceContexts : undefined,
      },
      { emitEvent: options?.emitEvent },
    );
    if (!handled) return { matched: false, aggregatedText: '' };
    return { matched: true, aggregatedText, command: parsed.command, metadata };
  } catch (err) {
    const em = err instanceof Error ? err.message : String(err);
    deps.log.warn(
      { err, conversationId: ctx.conversationId, command: parsed.command },
      `Slash command failed: ${em}`,
    );
    return { matched: true, aggregatedText: `Command error: ${em}`, command: parsed.command };
  }
}

export interface RunDirectAgentTurnDeps {
  sessionStore: SessionStore;
  agentManager: AgentInstanceGateway;
  modelManager: ModelManager;
  config: Config | undefined;
}

export interface RunDirectAgentTurnInput {
  conversationId: string;
  runId?: string;
  gatewayRunStartedMonotonic?: number;
  userMessage: AgentMessage;
  abortSignal?: AbortSignal;
  deadlineAtMs?: number;
  sourceImages?: ImageContent[];
  sourceContexts?: AgentSourceContext[];
  replyTo?: ResolvedMessageReplyTo;
  presentation?: 'voice';
  requireVisibleReply?: boolean;
  disableDeepRecall?: boolean;
  onEvent?: (event: EmbeddedStreamEvent) => void;
}

export interface RunDirectAgentTurnResult {
  ok: boolean;
  errorMessage?: string;
  lastAssistantText?: string;
}

/**
 * Convert a user message into an embedded turn, including structured context
 * planning and background-review wiring used by every direct entry point.
 */
export async function runDirectAgentTurn(
  deps: RunDirectAgentTurnDeps,
  input: RunDirectAgentTurnInput,
): Promise<RunDirectAgentTurnResult> {
  const directStartedAt = performance.now();
  const turnId = input.runId ?? crypto.randomUUID();
  const isConnectionResume = Boolean(getConnectionResumeInput(input.conversationId, turnId));
  const isClarificationResume = Boolean(getClarificationResumeInput(input.conversationId, turnId));
  const isSecretResume = Boolean(getSecretResumeInput(input.conversationId, turnId));
  const isBrowserResume = Boolean(getBrowserResumeInput(input.conversationId, turnId));
  const isAsyncHandleWakeup = Boolean(getAsyncHandleWakeupInput(input.conversationId, turnId))
    || Boolean((input.userMessage as { metadata?: { asyncHandleTrigger?: unknown } }).metadata?.asyncHandleTrigger);
  const isResume = isConnectionResume || isClarificationResume || isSecretResume || isBrowserResume || isAsyncHandleWakeup
    || Boolean(getTaskContinuation(input.conversationId, turnId))
    || Boolean(getMcpSetupResumeInput(input.conversationId, turnId));
  const modelRef = deps.modelManager.getModelForSession(input.conversationId);
  // Media hydration does not depend on memory retrieval. Settle both before
  // returning an error so context preparation cannot outlive this turn.
  const preparationTimings: Record<string, number> = {};
  const contextStartedAt = performance.now();
  const context = Promise.resolve(
    input.disableDeepRecall
      ? deps.agentManager.prepareUserTurnContext(input.userMessage, input.conversationId, turnId, { disableDeepRecall: true })
      : deps.agentManager.prepareUserTurnContext(input.userMessage, input.conversationId, turnId),
  ).finally(() => {
    preparationTimings.userContextMs = performance.now() - contextStartedAt;
  });
  const mediaStartedAt = performance.now();
  const media = Promise.resolve(hydrateUserTurnForLlm({ message: input.userMessage as TranscriptUserMessage, modelRef })).finally(() => {
    preparationTimings.mediaHydrationMs = performance.now() - mediaStartedAt;
  });
  const [contextResult, mediaResult] = await Promise.allSettled([context, media]);
  if (contextResult.status === 'rejected') throw contextResult.reason;
  if (mediaResult.status === 'rejected') throw mediaResult.reason;
  const userContext = contextResult.value;
  const llmTurn = mediaResult.value;
  const sourceContexts = input.sourceContexts ?? [];
  const sourceEnrichedMessageBase = injectSourceContextsIntoUserMessage(
    input.userMessage,
    sourceContexts,
  );
  const sourceEnrichedMessage = input.replyTo
    ? ({
        ...sourceEnrichedMessageBase,
        content: prependQuotedMessageToContent(
          (sourceEnrichedMessageBase as { content: string | unknown[] }).content,
          input.replyTo,
        ),
      } as AgentMessage)
    : sourceEnrichedMessageBase;
  const skipDelegatedDirective = isXopcDatabaseOpen() && isAssistantConversation(input.conversationId);
  const taskStableGuidance = taskContextAssembler.buildTaskExecutionStaticGuidance?.(input.conversationId) ?? '';
  const taskContext = [
    taskContextAssembler.buildTaskExecutionDirective(
      input.conversationId,
      taskStableGuidance ? { includeStaticGuidance: false } : undefined,
    ),
    skipDelegatedDirective ? '' : taskContextAssembler.buildDelegatedTaskDirective(input.conversationId),
  ].filter(Boolean).join('\n');
  const contextImages = sourceContexts.flatMap((context) => context.images ?? []);
  const sourceImages = resolveImageHandlingStrategy(modelRef) === 'native'
    ? [...(input.sourceImages ?? []), ...contextImages]
    : [];
  const llmImages = [...llmTurn.images, ...sourceImages];

  const combinedStableSystemContext = [userContext.stableSystemContext, taskStableGuidance]
    .filter(Boolean)
    .join('\n\n');

  const result = await runEmbeddedTurnForSession({
    conversationId: input.conversationId,
    runId: turnId,
    gatewayRunStartedMonotonic: input.gatewayRunStartedMonotonic,
    preparationTimings: { ...preparationTimings, directPreparationMs: performance.now() - directStartedAt },
    userMessage: sourceEnrichedMessage,
    ...(combinedStableSystemContext ? { stableSystemContext: combinedStableSystemContext } : {}),
    dynamicSystemContext: [userContext.dynamicSystemContext, taskContext].filter(Boolean).join('\n\n'),
    llmImages,
    presentation: input.presentation,
    requireVisibleReply: input.requireVisibleReply,
    sessionStore: deps.sessionStore,
    agentManager: deps.agentManager,
    modelManager: deps.modelManager,
    getConfig: () => deps.config,
    abortSignal: input.abortSignal,
    deadlineAtMs: input.deadlineAtMs,
    beforeTurn: isResume ? undefined : () => deps.agentManager.beginBackgroundReviewUserTurn(input.conversationId),
    onEvent: input.onEvent,
  });

  if (!isResume && result.stopReason !== 'connection_required' && result.stopReason !== 'clarification_required'
    && result.stopReason !== 'secret_request_required' && result.stopReason !== 'browser_assistance_required') {
    deps.agentManager.scheduleBackgroundReviewAfterUserTurn(input.conversationId);
  }

  return result;
}
