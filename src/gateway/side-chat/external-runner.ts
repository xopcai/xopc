import type { AgentMessage, ThinkingLevel } from '@earendil-works/pi-agent-core';
import type { AssistantMessage, ToolResultMessage, UserMessage } from '@earendil-works/pi-ai';

import { expandAtFileMentionsInPlainText } from '../../agent/context/expand-at-file-mentions.js';
import type { InMemoryTranscriptRuntime } from '../../agent/embedded/transcript-runtime.js';
import { prepareExternalAttachments } from '../../agent/external/attachments.js';
import {
  buildExternalWarmContextBrief,
  cancelExternalInteractionsForConversation,
  ensureExternalSessionWorkspaceCwd,
  getExternalAgentDriver,
  isExternalLeadingSlashCommand,
  normalizeExternalPlanSteps,
  resolveExternalPermissionMode,
  resolveExternalTurnMcpContext,
  resolveValidExternalSessionModel,
  waitForExternalInteraction,
  type ExternalRuntimeEvent,
  type ExternalRuntimeToolCall,
  type ExternalRuntimeToolResult,
  type ExternalRuntimeUsage,
  type ExternalSessionBinding,
  type ExternalStoredAgent,
  type ExternalTurnSteerHandler,
} from '../../agent/external/index.js';
import { resolveExternalContextAccess } from '../../agent/external/mcp-bridge.js';
import { getSessionInteractionPolicy } from '../../agent/session/interaction-policy-state.js';
import { extractExternalToolProductDelivery } from '../../mcp/product-delivery.js';
import { getProjectForSession } from '../../projects/workspace.js';
import { isXopcDatabaseOpen } from '../../storage/sqlite/connection.js';
import type { UserTurnAttachment } from '../user-turn-input.js';
import { SideChatError, type SideChatExternalBindingState } from './manager.js';

const MAX_EXTERNAL_CONTEXT_CHARS = 24_000;
const MAX_MESSAGE_SNIPPET_CHARS = 4_000;
const NATIVE_STEER_READY_TIMEOUT_MS = 5_000;

export interface SideChatExternalSteerInput {
  content: string;
  attachments?: UserTurnAttachment[];
  clientMessageId?: string;
}

export interface RunSideChatExternalTurnInput {
  executionConversationId: string;
  parentConversationId: string;
  runId: string;
  externalAgent: ExternalStoredAgent;
  workspacePath: string;
  content: string;
  attachments?: UserTurnAttachment[];
  clientMessageId?: string;
  modelRef?: string;
  thinkingLevel?: ThinkingLevel;
  serviceTier?: string;
  transcriptRuntime: InMemoryTranscriptRuntime;
  existingBindingState?: SideChatExternalBindingState;
  onBindingUpdated: (state: SideChatExternalBindingState | undefined) => void;
  abortSignal: AbortSignal;
  onEvent: (event: { type: string; [key: string]: unknown }) => void;
  registerSteerHandler?: (handler: ((input: SideChatExternalSteerInput) => Promise<boolean>) | null) => void;
}

export interface RunSideChatExternalTurnResult {
  ok: boolean;
  errorMessage?: string;
}

function extractMessagePlainText(message: AgentMessage): string {
  const raw = (message as { content?: unknown }).content;
  if (typeof raw === 'string') return raw.trim();
  if (!Array.isArray(raw)) return '';
  return raw
    .filter((part): part is { type: 'text'; text: string } => (
      Boolean(part && typeof part === 'object' && (part as { type?: unknown }).type === 'text'
        && typeof (part as { text?: unknown }).text === 'string')
    ))
    .map((part) => part.text.trim())
    .filter(Boolean)
    .join('\n')
    .trim();
}

function formatMessagesForHandoff(messages: readonly AgentMessage[]): string {
  const lines: string[] = [];
  for (const message of messages) {
    const role = (message as { role?: unknown }).role;
    if (role !== 'user' && role !== 'assistant' && role !== 'custom') continue;
    const text = extractMessagePlainText(message);
    if (!text) continue;
    const snippet = text.length > MAX_MESSAGE_SNIPPET_CHARS
      ? `${text.slice(0, MAX_MESSAGE_SNIPPET_CHARS)}\n[...truncated]`
      : text;
    const speaker = role === 'user' ? 'User' : role === 'assistant' ? 'Assistant' : 'Context';
    lines.push(`[${speaker}]\n${snippet}`);
  }
  const joined = lines.join('\n\n');
  if (joined.length <= MAX_EXTERNAL_CONTEXT_CHARS) return joined;
  return `[...earlier messages omitted]\n\n${joined.slice(joined.length - MAX_EXTERNAL_CONTEXT_CHARS)}`;
}

/**
 * Build a concise handoff prompt from the side chat's baseline parent snapshot
 * (including any user selections) plus prior side-chat messages so an external
 * runtime starting a fresh native session has the full side-chat context.
 */
export function buildSideChatExternalContextPrompt(runtime: InMemoryTranscriptRuntime): string | undefined {
  const baselineText = formatMessagesForHandoff(runtime.loadBaselineMessages());
  const priorSideChatText = formatMessagesForHandoff(runtime.loadConversationMessages());
  const sections: string[] = [];
  if (baselineText) {
    sections.push(`<parent_conversation_context>\n${baselineText}\n</parent_conversation_context>`);
  }
  if (priorSideChatText) {
    sections.push(`<prior_side_chat_messages>\n${priorSideChatText}\n</prior_side_chat_messages>`);
  }
  if (sections.length === 0) return undefined;
  return [
    '<side_chat_context>',
    'This is a side chat branching from the parent conversation below. Answer the current user request using this context.',
    ...sections,
    '</side_chat_context>',
  ].join('\n\n');
}

export async function runSideChatExternalTurn(
  input: RunSideChatExternalTurnInput,
): Promise<RunSideChatExternalTurnResult> {
  const {
    executionConversationId,
    parentConversationId,
    runId,
    externalAgent,
    workspacePath,
    transcriptRuntime,
    abortSignal,
    onEvent,
  } = input;

  const execution = externalAgent.execution;
  const driver = getExternalAgentDriver(execution.kind);
  if (!externalAgent.enabled || externalAgent.deletedAt) {
    return { ok: false, errorMessage: `This ${driver.label} Agent is unavailable.` };
  }

  const hasAttachments = Boolean(input.attachments?.length);
  if (!driver.capabilities.supportsAttachments && hasAttachments) {
    return { ok: false, errorMessage: `${driver.label} sessions currently accept text messages only.` };
  }

  const cwd = await ensureExternalSessionWorkspaceCwd({
    conversationId: parentConversationId,
    agentId: externalAgent.id,
    workspaceOverride: workspacePath,
  });
  abortSignal.throwIfAborted();

  const currentRowCount = transcriptRuntime.loadConversationRows().length;
  const canReuseBinding = Boolean(
    input.existingBindingState
    && input.existingBindingState.agentId === externalAgent.id
    && input.existingBindingState.binding.cwd === cwd
    && input.existingBindingState.syncedRowCount === currentRowCount,
  );
  const existingBinding = canReuseBinding ? input.existingBindingState!.binding : undefined;
  const contextPrompt = !existingBinding
    ? buildSideChatExternalContextPrompt(transcriptRuntime)
    : undefined;

  const sessionManager = transcriptRuntime.openSessionManager(cwd);
  const media = input.attachments?.filter((attachment) => attachment.uri);
  const userMessage: UserMessage & {
    media?: UserTurnAttachment[];
    turnId: string;
    metadata?: { clientMessageId?: string };
  } = {
    role: 'user',
    content: input.content,
    ...(media?.length ? { media } : {}),
    timestamp: Date.now(),
    turnId: runId,
    ...(input.clientMessageId ? { metadata: { clientMessageId: input.clientMessageId } } : {}),
  };
  sessionManager.appendMessage(userMessage);

  const preparedAttachments = await prepareExternalAttachments({
    attachments: input.attachments,
    cwd,
  });
  const attachmentCleanups: Array<() => Promise<void>> = [preparedAttachments.cleanup];
  const cleanupAttachments = async () => {
    await Promise.allSettled(attachmentCleanups.map((cleanup) => cleanup()));
  };

  const project = isXopcDatabaseOpen() ? getProjectForSession(parentConversationId) : null;
  const sessionPolicy = getSessionInteractionPolicy(parentConversationId);
  const permissionMode = resolveExternalPermissionMode({
    conversationId: parentConversationId,
    sessionPolicy,
    execution,
  });

  const resolvedOverride = input.modelRef?.trim()
    ? resolveValidExternalSessionModel(execution, input.modelRef)
    : undefined;
  const isPlaceholderName = (value: string | undefined): boolean =>
    !value || value === execution.kind || (value === driver.defaultModelName && value === 'codex') || value === 'antigravity';
  const sanitizedModelOverride = isPlaceholderName(resolvedOverride) ? undefined : resolvedOverride;
  let model = sanitizedModelOverride || execution.model?.trim() || driver.defaultModelName;
  let usage: ExternalRuntimeUsage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0 };

  const assistant = (
    messageContent: AssistantMessage['content'],
    stopReason: AssistantMessage['stopReason'] = 'stop',
  ): AssistantMessage & { turnId: string } => ({
    role: 'assistant',
    content: messageContent,
    api: driver.transcriptApi,
    provider: driver.transcriptProvider,
    model,
    stopReason,
    timestamp: Date.now(),
    turnId: runId,
    usage: {
      input: usage.input,
      output: usage.output,
      cacheRead: usage.cacheRead ?? 0,
      cacheWrite: usage.cacheWrite ?? 0,
      totalTokens: usage.totalTokens ?? (usage.input + usage.output),
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
  });

  const messages = new Map<string, string>();
  const thoughts = new Map<string, string>();
  const tools = new Map<string, { toolCallId: string; tool: ExternalRuntimeToolCall }>();
  const finishedTools = new Set<string>();
  const finishedMessages = new Set<string>();
  const finishedThoughts = new Set<string>();
  let attemptSeq = 0;
  let planUpdateSeq = 0;
  let fullText = '';
  let lastTextId: string | undefined;
  let bubbleStarted = false;
  let attemptProducedOutput = false;
  let failure: string | undefined;
  let interrupted = false;
  let latestBinding: ExternalSessionBinding | undefined = existingBinding;

  const mergeRestartPromptContent = (existing: string, incoming: string): string => {
    if (!existing) return incoming;
    if (!incoming) return existing;
    return `${existing}\n\n${incoming}`;
  };

  const entryId = (suffix: string) =>
    `${execution.kind}:${runId}:${attemptSeq > 0 ? `r${attemptSeq}:` : ''}${suffix}`;

  const startBubble = () => {
    attemptProducedOutput = true;
    if (bubbleStarted) return;
    bubbleStarted = true;
    onEvent({ type: 'message_start', message: assistant([]) });
  };

  const closeActiveBubble = (stopReason: AssistantMessage['stopReason'] = 'stop') => {
    if (!bubbleStarted) return;
    onEvent({ type: 'message_end', message: assistant(fullText ? [{ type: 'text', text: fullText }] : [], stopReason) });
    bubbleStarted = false;
    fullText = '';
    lastTextId = undefined;
  };

  const finishThinking = (id: string, final?: string) => {
    if (finishedThoughts.has(id)) return;
    const value = (final ?? thoughts.get(id) ?? '').trim();
    if (value) {
      attemptProducedOutput = true;
      sessionManager.appendMessage(assistant([{ type: 'thinking', thinking: value }], 'stop'));
    }
    finishedThoughts.add(id);
    thoughts.delete(id);
  };

  const flushAllThinking = () => {
    for (const id of [...thoughts.keys()]) {
      finishThinking(id);
    }
  };

  const appendThinking = (id: string, delta: string) => {
    if (!delta || finishedThoughts.has(id)) return;
    startBubble();
    thoughts.set(id, (thoughts.get(id) ?? '') + delta);
    onEvent({ type: 'message_update', message: assistant([]), assistantMessageEvent: { type: 'thinking_delta', delta } });
  };

  const appendText = (id: string, delta: string) => {
    if (!delta || finishedMessages.has(id)) return;
    flushAllThinking();
    startBubble();
    const appended = fullText && lastTextId !== id ? `\n\n${delta}` : delta;
    lastTextId = id;
    fullText += appended;
    messages.set(id, (messages.get(id) ?? '') + delta);
    onEvent({ type: 'message_update', message: assistant([]), assistantMessageEvent: { type: 'text_delta', delta: appended } });
  };

  const finishMessage = (id: string, final?: string, stopReason?: AssistantMessage['stopReason']) => {
    if (finishedMessages.has(id)) return;
    const partial = messages.get(id) ?? '';
    if (final?.startsWith(partial)) appendText(id, final.slice(partial.length));
    const value = final || partial;
    if (value) {
      attemptProducedOutput = true;
      sessionManager.appendMessage(assistant([{ type: 'text', text: value }], stopReason));
    }
    finishedMessages.add(id);
    messages.delete(id);
  };

  const startTool = (tool: ExternalRuntimeToolCall) => {
    if (finishedTools.has(tool.id) || tools.has(tool.id)) return;
    flushAllThinking();
    const toolCallId = entryId(`tool:${tool.id}`);
    tools.set(tool.id, { toolCallId, tool });
    sessionManager.appendMessage(
      assistant([{ type: 'toolCall', id: toolCallId, name: tool.toolName, arguments: tool.args }], 'toolUse'),
    );
    startBubble();
    onEvent({ type: 'tool_execution_start', toolCallId, toolName: tool.toolName, args: tool.args });
  };

  const updateTool = (tool: ExternalRuntimeToolCall) => {
    const tracked = tools.get(tool.id);
    if (!tracked || finishedTools.has(tool.id)) return;
    const prevName = tracked.tool.toolName;
    const prevArgs = tracked.tool.args;
    const nextName = tool.toolName || prevName;
    const mergedArgs = { ...prevArgs, ...tool.args };
    const changed = nextName !== prevName
      || Object.entries(tool.args).some(([key, value]) => prevArgs[key] !== value);
    tracked.tool = {
      ...tracked.tool,
      toolName: nextName,
      args: mergedArgs,
    };
    if (changed) {
      onEvent({
        type: 'tool_execution_update',
        toolCallId: tracked.toolCallId,
        toolName: tracked.tool.toolName,
        args: mergedArgs,
      });
    }
  };

  const finishTool = (id: string, result?: ExternalRuntimeToolResult) => {
    const tracked = tools.get(id);
    if (!tracked || finishedTools.has(id)) return;
    const isError = result ? result.isError : true;
    const baseDetails = result ? { ...result.details } : {};
    const content = result ? result.content : [];
    if (!isError && !baseDetails.delivery) {
      const embedded = extractExternalToolProductDelivery({
        toolName: tracked.tool.toolName,
        content,
        details: baseDetails,
      });
      if (embedded) baseDetails.delivery = embedded;
    }
    const normalized = {
      content,
      details: baseDetails,
    };
    const toolResultMsg: ToolResultMessage = {
      role: 'toolResult',
      toolCallId: tracked.toolCallId,
      toolName: tracked.tool.toolName,
      content: normalized.content,
      details: normalized.details as ToolResultMessage['details'],
      isError,
      timestamp: Date.now(),
    };
    sessionManager.appendMessage(toolResultMsg);
    onEvent({
      type: 'tool_execution_end',
      toolCallId: tracked.toolCallId,
      toolName: tracked.tool.toolName,
      isError,
      result: normalized,
    });
    finishedTools.add(id);
    tools.delete(id);
  };

  const recordPlanUpdate = (explanation: string | undefined, rawSteps: Array<{ id?: string; step: string; status: string }>) => {
    const plan = normalizeExternalPlanSteps(rawSteps);
    if (plan.length === 0) return;
    const seq = ++planUpdateSeq;
    const toolCallId = entryId(`tool:plan-${seq}`);
    const text = [explanation?.trim(), ...plan.map((item) => `- [${item.status}] ${item.step}`)].filter(Boolean).join('\n');
    const args = {
      ...(explanation?.trim() ? { explanation: explanation.trim() } : {}),
      plan: plan.map((item) => ({ ...(item.id ? { id: item.id } : {}), step: item.step, status: item.status })),
    };
    sessionManager.appendMessage(
      assistant([{ type: 'toolCall', id: toolCallId, name: 'update_plan', arguments: args }], 'toolUse'),
    );
    startBubble();
    onEvent({ type: 'tool_execution_start', toolCallId, toolName: 'update_plan', args });
    const normalized = { content: [{ type: 'text' as const, text }], details: args };
    const planResultMsg: ToolResultMessage = {
      role: 'toolResult',
      toolCallId,
      toolName: 'update_plan',
      content: normalized.content,
      details: normalized.details as ToolResultMessage['details'],
      isError: false,
      timestamp: Date.now(),
    };
    sessionManager.appendMessage(planResultMsg);
    onEvent({ type: 'tool_execution_end', toolCallId, toolName: 'update_plan', isError: false, result: normalized });
  };

  const handleEvent = (event: ExternalRuntimeEvent) => {
    switch (event.type) {
      case 'session_bound':
        if (event.model) model = event.model;
        latestBinding = {
          transcriptId: transcriptRuntime.transcriptId,
          runtimeKind: execution.kind,
          agentId: externalAgent.id,
          cwd,
          nativeSessionId: event.nativeSessionId,
          ...(event.resumeCursor ? { resumeCursor: event.resumeCursor } : {}),
          ...(event.metadata ? { metadata: event.metadata } : {}),
        };
        return;
      case 'text_delta':
        appendText(event.itemId, event.delta);
        return;
      case 'text_done':
        finishMessage(event.itemId, event.text);
        return;
      case 'thinking_delta':
        appendThinking(event.itemId, event.delta);
        return;
      case 'thinking_done':
        finishThinking(event.itemId, event.text);
        return;
      case 'tool_start':
        startTool(event.tool);
        return;
      case 'tool_update':
        updateTool(event.tool);
        return;
      case 'tool_output_delta': {
        const tracked = tools.get(event.id);
        if (!tracked || !event.delta) return;
        onEvent({
          type: 'tool_execution_update',
          toolCallId: tracked.toolCallId,
          toolName: tracked.tool.toolName,
          partialResult: {
            details: { kind: 'command_output_delta', stream: event.stream ?? 'stdout', delta: event.delta },
          },
        });
        return;
      }
      case 'tool_end':
        finishTool(event.result.id, event.result);
        return;
      case 'plan_updated':
        recordPlanUpdate(event.explanation, event.steps);
        return;
      case 'usage':
        usage = event.usage;
        return;
      case 'turn_done':
        if (event.status === 'completed') {
          attemptProducedOutput = true;
        } else if (event.status === 'interrupted') {
          interrupted = true;
        } else if (event.status === 'failed') {
          failure = event.errorMessage || `${driver.label} did not complete the turn.`;
        }
        return;
      case 'title_updated':
        return;
    }
  };

  const { servers: mcpServers, builtInMounted } = resolveExternalTurnMcpContext({
    workspaceDir: cwd,
    agentId: externalAgent.id,
    conversationId: executionConversationId,
    projectId: project?.id,
    contextAccess: execution.contextAccess,
  });
  const warmBrief = isXopcDatabaseOpen()
    ? buildExternalWarmContextBrief({
        conversationId: parentConversationId,
        projectId: project?.id,
        contextAccess: resolveExternalContextAccess(parentConversationId, execution.contextAccess),
        builtInMcpMounted: builtInMounted,
      })
    : '';
  const effectiveInstructions = [externalAgent.profile?.instructions?.trim(), warmBrief].filter(Boolean).join('\n\n') || undefined;
  const steeringMode = driver.capabilities.steeringMode ?? 'interrupt_restart';
  let acceptingSteers = true;
  let nativeSteerHandler: ExternalTurnSteerHandler | null = null;
  let nativeSteerWaiters: Array<() => void> = [];
  const notifyNativeSteerState = () => {
    const waiters = nativeSteerWaiters;
    nativeSteerWaiters = [];
    for (const wake of waiters) wake();
  };
  let currentAttemptAbort: AbortController | null = null;
  const pendingRestartSteers: SideChatExternalSteerInput[] = [];

  const emitAndPersistSteeredUser = (
    steer: SideChatExternalSteerInput,
    closeOpenBubble = true,
  ) => {
    if (closeOpenBubble) {
      flushAllThinking();
      for (const id of [...messages.keys()]) finishMessage(id);
      closeActiveBubble('stop');
    }
    const steeredMedia = steer.attachments?.filter((attachment) => attachment.uri);
    const metadata = {
      steered: true as const,
      ...(steer.clientMessageId ? { clientMessageId: steer.clientMessageId } : {}),
    };
    const steeredUser: UserMessage & {
      media?: UserTurnAttachment[];
      turnId: string;
      metadata: { steered: true; clientMessageId?: string };
    } = {
      role: 'user',
      content: steer.content,
      ...(steeredMedia?.length ? { media: steeredMedia } : {}),
      timestamp: Date.now(),
      turnId: runId,
      metadata,
    };
    sessionManager.appendMessage(steeredUser);
    onEvent({
      type: 'user_message',
      content: steeredUser.content,
      media: steer.attachments?.map(({ data: _data, ...attachment }) => attachment),
      timestamp: steeredUser.timestamp,
      metadata,
    });
  };

  const handleSteerRequest = async (steerInput: SideChatExternalSteerInput): Promise<boolean> => {
    if (!acceptingSteers || abortSignal.aborted) return false;
    if (!driver.capabilities.supportsAttachments && steerInput.attachments?.length) {
      throw new SideChatError(`${driver.label} sessions currently accept text messages only.`, 'INVALID_REQUEST');
    }
    const steerText = steerInput.content.trim();
    if (!steerText && !steerInput.attachments?.length) return false;

    if (steeringMode === 'native') {
      if (!nativeSteerHandler && acceptingSteers && !abortSignal.aborted) {
        await new Promise<void>((resolve) => {
          const timer = setTimeout(() => {
            nativeSteerWaiters = nativeSteerWaiters.filter((fn) => fn !== wake);
            resolve();
          }, NATIVE_STEER_READY_TIMEOUT_MS);
          timer.unref?.();
          const wake = () => {
            clearTimeout(timer);
            resolve();
          };
          nativeSteerWaiters.push(wake);
        });
      }
      if (!nativeSteerHandler || !acceptingSteers || abortSignal.aborted) return false;

      const preparedSteerAttachments = await prepareExternalAttachments({
        attachments: steerInput.attachments,
        cwd,
      });
      if (!nativeSteerHandler || !acceptingSteers || abortSignal.aborted) {
        await preparedSteerAttachments.cleanup().catch(() => {});
        return false;
      }
      attachmentCleanups.push(preparedSteerAttachments.cleanup);
      const expandedSteerText = await expandAtFileMentionsInPlainText(steerText, cwd);
      try {
        await nativeSteerHandler({
          content: expandedSteerText,
          attachments: preparedSteerAttachments.attachments,
          clientMessageId: steerInput.clientMessageId,
        });
      } catch {
        return false;
      }

      if (!acceptingSteers || abortSignal.aborted) return false;

      emitAndPersistSteeredUser({
        content: steerText,
        attachments: steerInput.attachments,
        clientMessageId: steerInput.clientMessageId,
      });
      return true;
    }

    pendingRestartSteers.push({
      content: steerText,
      attachments: steerInput.attachments,
      clientMessageId: steerInput.clientMessageId,
    });
    currentAttemptAbort?.abort();
    return true;
  };

  const expandedInitialContent = await expandAtFileMentionsInPlainText(input.content, cwd);
  let activeContent = expandedInitialContent;
  let activeContextPrompt = contextPrompt;
  let activeAttachments = preparedAttachments.attachments;
  let activeClientMessageId = input.clientMessageId;

  input.registerSteerHandler?.(handleSteerRequest);
  try {
    while (!abortSignal.aborted) {
      while (!abortSignal.aborted && pendingRestartSteers.length > 0) {
        const queuedSteer = pendingRestartSteers.shift()!;
        const preparedQueued = await prepareExternalAttachments({
          attachments: queuedSteer.attachments,
          cwd,
        });
        attachmentCleanups.push(preparedQueued.cleanup);
        if (abortSignal.aborted) break;
        emitAndPersistSteeredUser(queuedSteer, false);
        const expandedQueuedSteer = await expandAtFileMentionsInPlainText(queuedSteer.content, cwd);
        activeContent = mergeRestartPromptContent(activeContent, expandedQueuedSteer);
        activeAttachments = [...activeAttachments, ...preparedQueued.attachments];
        activeClientMessageId = queuedSteer.clientMessageId;
      }
      if (abortSignal.aborted) break;

      const attemptAbort = new AbortController();
      currentAttemptAbort = attemptAbort;
      const attemptSignal = AbortSignal.any([abortSignal, attemptAbort.signal]);
      let attemptFailure: string | undefined;
      attemptProducedOutput = false;

      const leadingSlashSkill = Boolean(activeContextPrompt && isExternalLeadingSlashCommand(activeContent));
      const promptForAttempt = activeContextPrompt && !leadingSlashSkill
        ? `${activeContextPrompt}\n\n<current_user_request>\n${activeContent}\n</current_user_request>`
        : activeContent;
      const attemptInstructions = leadingSlashSkill
        ? [effectiveInstructions, activeContextPrompt].filter(Boolean).join('\n\n') || undefined
        : effectiveInstructions;

      try {
        await driver.runTurn({
          conversationId: executionConversationId,
          transcriptId: transcriptRuntime.transcriptId,
          agentId: externalAgent.id,
          execution,
          permissionMode,
          sessionPolicy,
          modelOverride: sanitizedModelOverride,
          thinkingLevel: input.thinkingLevel,
          serviceTierOverride: input.serviceTier,
          runId,
          clientMessageId: activeClientMessageId,
          cwd,
          content: promptForAttempt,
          attachments: activeAttachments,
          ...(mcpServers.length > 0 ? { mcpServers } : {}),
          instructions: attemptInstructions,
          existingBinding: latestBinding,
          signal: attemptSignal,
          emit: handleEvent,
          requestInteraction: (request) => waitForExternalInteraction({
            conversationId: executionConversationId,
            transcriptId: transcriptRuntime.transcriptId,
            runId,
            request,
            signal: attemptSignal,
            emitClarifyEvent: onEvent,
          }),
          registerSteerHandler: (handler) => {
            nativeSteerHandler = handler;
            notifyNativeSteerState();
          },
        });
      } catch (error) {
        if (!attemptSignal.aborted) {
          attemptFailure = error instanceof Error ? error.message : String(error);
        }
      } finally {
        nativeSteerHandler = null;
        currentAttemptAbort = null;
        cancelExternalInteractionsForConversation(executionConversationId);
      }

      if (!abortSignal.aborted && pendingRestartSteers.length > 0) {
        const nextSteer = pendingRestartSteers.shift()!;
        const carryForwardActivePrompt = !attemptProducedOutput;
        flushAllThinking();
        for (const id of [...messages.keys()]) finishMessage(id, undefined, 'aborted');
        for (const id of [...tools.keys()]) finishTool(id, undefined);
        closeActiveBubble('aborted');

        messages.clear();
        thoughts.clear();
        tools.clear();
        finishedTools.clear();
        finishedMessages.clear();
        finishedThoughts.clear();
        interrupted = false;
        failure = undefined;
        attemptSeq += 1;

        if (!carryForwardActivePrompt) {
          activeContextPrompt = !latestBinding
            ? buildSideChatExternalContextPrompt(transcriptRuntime)
            : undefined;
        }
        const preparedNext = await prepareExternalAttachments({
          attachments: nextSteer.attachments,
          cwd,
        });
        attachmentCleanups.push(preparedNext.cleanup);
        if (abortSignal.aborted) break;
        emitAndPersistSteeredUser(nextSteer, false);
        const expandedNextSteer = await expandAtFileMentionsInPlainText(nextSteer.content, cwd);
        activeContent = carryForwardActivePrompt
          ? mergeRestartPromptContent(activeContent, expandedNextSteer)
          : expandedNextSteer;
        activeAttachments = carryForwardActivePrompt
          ? [...activeAttachments, ...preparedNext.attachments]
          : preparedNext.attachments;
        activeClientMessageId = nextSteer.clientMessageId;
        continue;
      }

      acceptingSteers = false;
      notifyNativeSteerState();
      if (attemptFailure) {
        failure = attemptFailure;
      } else if (interrupted && !abortSignal.aborted) {
        interrupted = false;
        failure = `${driver.label} cancelled the turn unexpectedly.`;
      }
      break;
    }
  } catch (error) {
    if (!abortSignal.aborted) {
      failure = error instanceof Error ? error.message : String(error);
    }
  } finally {
    acceptingSteers = false;
    nativeSteerHandler = null;
    notifyNativeSteerState();
    input.registerSteerHandler?.(null);
    cancelExternalInteractionsForConversation(executionConversationId);
    await cleanupAttachments();
  }

  interrupted ||= abortSignal.aborted;
  const stopReason = interrupted ? 'aborted' : failure ? 'error' : 'stop';
  flushAllThinking();
  for (const id of [...messages.keys()]) finishMessage(id, undefined, stopReason);
  for (const id of [...tools.keys()]) finishTool(id, undefined);
  closeActiveBubble(stopReason);

  if (latestBinding) {
    input.onBindingUpdated({
      agentId: externalAgent.id,
      binding: latestBinding,
      syncedRowCount: transcriptRuntime.loadConversationRows().length,
    });
  }

  if (interrupted) {
    return { ok: false, errorMessage: 'Interrupted' };
  }
  if (failure) {
    return { ok: false, errorMessage: failure };
  }
  return { ok: true };
}
