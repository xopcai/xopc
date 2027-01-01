import {
  formatQuotedMessageForLlm,
  parseUserTurnDocument,
  renderUserTurnDocument,
  type ResolvedMessageReplyTo,
  type UserTurnDocument,
} from '@xopcai/gateway-contract';
import type { AssistantMessage } from '@earendil-works/pi-ai';

import type { UserTurnAttachment } from '../../gateway/user-turn-input.js';
import { isXopcMetaToolName, resolveCanonicalXopcCapability } from '../../mcp/capability-registry.js';
import { extractExternalToolProductDelivery } from '../../mcp/product-delivery.js';
import { getProjectForSession } from '../../projects/workspace.js';
import { getExternalTurnReplacement } from '../../storage/sqlite/session-turn-replace-repository.js';
import { loadTranscriptRowsForSession } from '../../storage/sqlite/transcript-repository.js';
import {
  isTranscriptSideChatOriginEntry,
  type TranscriptStoredRow,
} from '../../session/session-context-for-llm.js';
import { getSessionInteractionPolicy } from '../session/interaction-policy-state.js';
import { injectSourceContextsIntoUserMessage } from '../source-context/injector.js';
import { summarizeSourceContext, type AgentSourceContext } from '../source-context/types.js';
import { AsyncQueue } from '../service/async-queue.js';
import {
  activeRuns,
  extractMcpMediaDeliverableDetailsFromToolResult,
  PendingMcpBrowserActivities,
  PendingMcpDeliverables,
  PendingMcpSurfaces,
  type SteerExternalTurnOptions,
} from './active-turns.js';
import { clearExternalSessionApprovals } from './approval-memory.js';
import { resolveExternalPermissionMode } from './permission-mode.js';
import { prepareExternalAttachments } from './attachments.js';
import { captureTurnCheckpoint, computeTurnCheckpointDiff, type TurnCheckpointDiff } from './checkpoint.js';
import { buildExternalWarmContextBrief } from './context-brief.js';
import {
  captureNonGitWorkspaceSnapshot,
  collectFallbackExternalMediaDeliverables,
  diffNonGitWorkspaceSnapshots,
  type NonGitWorkspaceSnapshot,
} from './fallback-deliverables.js';
import {
  resolveExternalContextAccess,
  resolveExternalTurnMcpContext,
  revokeAllExternalSessionMcpGrants,
  revokeExternalSessionMcpGrant,
} from './mcp-bridge.js';
import {
  cancelExternalInteractionsForConversation,
  waitForExternalInteraction,
} from './interaction.js';
import { parkDelegatedExternalTaskWait } from './delegated-hitl.js';
import {
  ExternalTurnOutcomeAggregator,
  normalizeExternalPlanSteps,
} from './presentation.js';
import {
  getExternalAgentDriver,
  resolveValidExternalSessionModel,
} from './registry.js';
import {
  appendExternalTranscriptEntry,
  bindExternalSession,
  readExternalSessionBinding,
  updateExternalTranscriptEntry,
} from './session-binding.js';
import {
  disposeAllPooledExternalSessions,
  disposePooledExternalSession,
} from './session-pool.js';
import { compactExternalSession } from './control.js';
import { isExternalLeadingSlashCommand } from './slash-command-parser.js';
import { ensureExternalSessionWorkspaceCwd } from './workspace.js';
import type {
  ExternalRuntimeEvent,
  ExternalRuntimeToolCall,
  ExternalRuntimeToolResult,
  ExternalRuntimeUsage,
  ExternalTurnEvent,
  ExternalTurnSteerHandler,
  RunExternalProjectTurnInput,
} from './types.js';

export { hasActiveExternalTurn, type SteerExternalTurnOptions } from './active-turns.js';

function resolveInitialExternalHandoffPrompt(conversationId: string): string | undefined {
  const rows = loadTranscriptRowsForSession(conversationId);
  let latestOriginPrompt: string | undefined;
  for (const row of rows) {
    if (!isTranscriptSideChatOriginEntry(row)) continue;
    const direct = row.handoffPrompt?.trim();
    if (direct) {
      latestOriginPrompt = direct;
      continue;
    }
    const fallback = row.contextMessages
      .filter((msg) => msg.role === 'user')
      .map((msg) => {
        const raw = (msg as { content?: unknown }).content;
        if (typeof raw === 'string') return raw.trim();
        if (!Array.isArray(raw)) return '';
        return raw
          .filter((part): part is { type: 'text'; text: string } => (
            Boolean(part && typeof part === 'object' && (part as { type?: unknown }).type === 'text'
              && typeof (part as { text?: unknown }).text === 'string')
          ))
          .map((part) => part.text.trim())
          .filter(Boolean)
          .join('\n');
      })
      .filter(Boolean)
      .join('\n\n')
      .trim();
    if (fallback) latestOriginPrompt = fallback;
  }
  return latestOriginPrompt;
}

function mergeSourceContextPayload(
  rawText: string,
  attachments: UserTurnAttachment[] | undefined,
  sourceContexts: readonly AgentSourceContext[] | undefined,
  replyTo?: ResolvedMessageReplyTo,
): {
  promptText: string;
  attachments: UserTurnAttachment[];
  summaryMetadata?: ReturnType<typeof summarizeSourceContext>[];
} {
  const relevant = (sourceContexts ?? []).filter((ctx) => ctx.kind !== 'device_context');
  const combinedAttachments: UserTurnAttachment[] = [...(attachments ?? [])];
  for (const ctx of relevant) {
    if (!ctx.images?.length) continue;
    for (let i = 0; i < ctx.images.length; i += 1) {
      const img = ctx.images[i]!;
      if (!img.data) continue;
      combinedAttachments.push({
        type: 'image',
        name: `${ctx.kind}-${i + 1}.png`,
        mimeType: img.mimeType || 'image/png',
        data: img.data,
      });
    }
  }
  const withQuote = (text: string): string => {
    if (!replyTo) return text;
    const block = formatQuotedMessageForLlm(replyTo);
    return text ? `${block}\n\n${text}` : block;
  };
  if (relevant.length === 0) {
    return { promptText: withQuote(rawText), attachments: combinedAttachments };
  }
  const synthetic = injectSourceContextsIntoUserMessage(
    { role: 'user', content: rawText, timestamp: Date.now() },
    relevant,
  );
  const contentParts = (synthetic as { content?: unknown }).content;
  const promptText =
    Array.isArray(contentParts)
      && typeof (contentParts[0] as { text?: unknown } | undefined)?.text === 'string'
      ? String((contentParts[0] as { text: string }).text)
      : rawText;
  return {
    promptText: withQuote(promptText),
    attachments: combinedAttachments,
    summaryMetadata: relevant.map(summarizeSourceContext),
  };
}

export async function steerExternalTurn(
  conversationId: string,
  content: string,
  expectedRunId?: string,
  options?: SteerExternalTurnOptions,
): Promise<boolean> {
  const run = activeRuns.get(conversationId);
  if (!run) return false;
  if (expectedRunId !== undefined && run.runId !== expectedRunId) return false;
  return run.steer(content, options);
}

export async function abortExternalTurn(conversationId: string): Promise<void> {
  const run = activeRuns.get(conversationId);
  if (run) {
    run.stop.abort();
    await run.finished.catch(() => {});
  }
  await disposePooledExternalSession(conversationId, true);
  revokeExternalSessionMcpGrant(conversationId);
  clearExternalSessionApprovals(conversationId);
}

export async function abortAllExternalTurns(): Promise<void> {
  await Promise.all(Array.from(activeRuns.keys(), abortExternalTurn));
  await disposeAllPooledExternalSessions(true);
  revokeAllExternalSessionMcpGrants();
}

const NATIVE_STEER_READY_TIMEOUT_MS = 5_000;

export async function* runExternalProjectTurn(
  input: RunExternalProjectTurnInput,
): AsyncGenerator<ExternalTurnEvent> {
  const { conversationId, transcriptId, runId, agentId, execution } = input;
  const runtimeKind = execution.kind;
  const driver = getExternalAgentDriver(runtimeKind);
  const stop = new AbortController();
  const signal = AbortSignal.any([input.signal, stop.signal]);

  const project = getProjectForSession(conversationId);
  const hasAttachments = Boolean(input.attachments?.length);
  if (!driver.capabilities.supportsAttachments && (input.hasAttachmentsOrContext || hasAttachments)) {
    throw new Error(`${driver.label} sessions currently accept text messages only.`);
  }
  const document = parseUserTurnDocument(input.content);
  const content = document ? renderUserTurnDocument(document, () => null) : input.content;
  const initialContextMerged = mergeSourceContextPayload(content, input.attachments, input.sourceContexts, input.replyTo);
  if (!content.trim() && !initialContextMerged.attachments.length && !initialContextMerged.summaryMetadata?.length) {
    throw new Error(`Enter a task for ${driver.label}.`);
  }
  const cwd = await ensureExternalSessionWorkspaceCwd({
    conversationId,
    agentId,
    workspaceOverride: input.workspaceOverride,
  });
  signal.throwIfAborted();
  if (activeRuns.has(conversationId)) throw new Error(`${driver.label} is already running in this session.`);
  if (getExternalTurnReplacement(conversationId)) throw new Error('External turn replacement is pending recovery.');

  const sessionPolicy = getSessionInteractionPolicy(conversationId);
  const permissionMode = resolveExternalPermissionMode({
    conversationId,
    sessionPolicy,
    execution,
  });

  const identity = { conversationId, transcriptId, runtimeKind, agentId, cwd };
  let attemptSeq = 0;
  let steerSeq = 0;
  const entry = (suffix: string) =>
    `${runtimeKind}:${runId}:${attemptSeq > 0 ? `r${attemptSeq}:` : ''}${suffix}`;
  const runEntry = (suffix: string) => `${runtimeKind}:${runId}:${suffix}`;
  const queue = new AsyncQueue<ExternalTurnEvent>({ maxBuffered: 4_096 });
  const outcomeAggregator = new ExternalTurnOutcomeAggregator();

  let userPersisted = false;
  let transcriptStale = false;
  const persistWithId = (entryId: string, row: TranscriptStoredRow & { turnId?: string }) => {
    if (transcriptStale || !appendExternalTranscriptEntry(identity, entryId, row)) {
      transcriptStale = true;
      throw new Error(`The session changed while ${driver.label} was running.`);
    }
  };
  const persist = (suffix: string, row: TranscriptStoredRow & { turnId?: string }) => {
    persistWithId(entry(suffix), row);
  };
  const tryPersist = (suffix: string, row: TranscriptStoredRow & { turnId?: string }) => {
    if (!userPersisted || transcriptStale) return;
    if (!appendExternalTranscriptEntry(identity, entry(suffix), row)) transcriptStale = true;
  };
  const tryUpdatePersisted = (suffix: string, row: TranscriptStoredRow & { turnId?: string }) => {
    if (!userPersisted || transcriptStale) return;
    updateExternalTranscriptEntry(identity, entry(suffix), row);
  };
  const emit = (type: string, payload: Record<string, unknown> = {}) => queue.push({ type, runId, ...payload });

  const messages = new Map<string, string>();
  const thoughts = new Map<string, string>();
  const tools = new Map<string, { toolCallId: string; tool: ExternalRuntimeToolCall }>();
  const assistantTexts: string[] = [];
  let pendingMcpSurfaces = new PendingMcpSurfaces();
  let pendingMcpBrowser = new PendingMcpBrowserActivities();
  let pendingMcpDeliverables = new PendingMcpDeliverables();
  let latestCheckpointDiff: TurnCheckpointDiff | null = null;
  let beforeNonGitSnapshot: NonGitWorkspaceSnapshot | null = null;
  const finishedTools = new Set<string>();
  const finishedMessages = new Set<string>();
  const finishedThoughts = new Set<string>();
  let planUpdateSeq = 0;

  const resolvedOverride = input.modelOverride?.trim()
    ? resolveValidExternalSessionModel(execution, input.modelOverride)
    : undefined;
  const isPlaceholderName = (value: string | undefined): boolean =>
    !value || value === execution.kind || value === driver.defaultModelName && value === 'codex' || value === 'antigravity';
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

  let fullText = '';
  let lastTextId: string | undefined;
  let bubbleStarted = false;
  let attemptProducedOutput = false;
  let failure: string | undefined;
  let interrupted = false;
  let parkedForHitl = false;
  let parkedPromptId: string | undefined;
  const effectivePromptMode = input.promptMode
    ?? (input.headless ? 'headless_unattended' : 'interactive_direct');

  const mergeRestartPromptContent = (existing: string, incoming: string): string => {
    if (!existing) return incoming;
    if (!incoming) return existing;
    return `${existing}\n\n${incoming}`;
  };

  const startBubble = () => {
    attemptProducedOutput = true;
    if (bubbleStarted) return;
    bubbleStarted = true;
    emit('message_start', { message: assistant([]) });
  };

  const closeActiveBubble = (stopReason: AssistantMessage['stopReason'] = 'stop') => {
    if (!bubbleStarted) return;
    emit('message_end', { message: assistant(fullText ? [{ type: 'text', text: fullText }] : [], stopReason) });
    bubbleStarted = false;
    fullText = '';
    lastTextId = undefined;
  };

  const finishThinking = (id: string, final?: string, safePersist = false) => {
    if (finishedThoughts.has(id)) return;
    const partial = thoughts.get(id) ?? '';
    const value = (final ?? partial).trim();
    if (value) {
      attemptProducedOutput = true;
      const write = safePersist ? tryPersist : persist;
      write(`thinking:${id}`, assistant([{ type: 'thinking', thinking: value }], 'stop'));
    }
    finishedThoughts.add(id);
    thoughts.delete(id);
  };

  const flushAllThinking = (safePersist = false) => {
    for (const id of [...thoughts.keys()]) {
      finishThinking(id, undefined, safePersist);
    }
  };

  const appendThinking = (id: string, delta: string) => {
    if (!delta || finishedThoughts.has(id)) return;
    startBubble();
    thoughts.set(id, (thoughts.get(id) ?? '') + delta);
    emit('message_update', { message: assistant([]), assistantMessageEvent: { type: 'thinking_delta', delta } });
  };

  const appendText = (id: string, delta: string) => {
    if (!delta || finishedMessages.has(id)) return;
    flushAllThinking();
    startBubble();
    const appended = fullText && lastTextId !== id ? `\n\n${delta}` : delta;
    lastTextId = id;
    fullText += appended;
    messages.set(id, (messages.get(id) ?? '') + delta);
    emit('message_update', { message: assistant([]), assistantMessageEvent: { type: 'text_delta', delta: appended } });
  };

  const finishMessage = (
    id: string,
    final?: string,
    stopReason?: AssistantMessage['stopReason'],
    safePersist = false,
  ) => {
    if (finishedMessages.has(id)) return;
    const partial = messages.get(id) ?? '';
    if (final?.startsWith(partial)) appendText(id, final.slice(partial.length));
    const value = final || partial;
    if (value) {
      attemptProducedOutput = true;
      assistantTexts.push(value);
      const write = safePersist ? tryPersist : persist;
      write(`message:${id}`, assistant([{ type: 'text', text: value }], stopReason));
    }
    finishedMessages.add(id);
    messages.delete(id);
  };

  const startTool = (tool: ExternalRuntimeToolCall) => {
    if (finishedTools.has(tool.id) || tools.has(tool.id)) return;
    flushAllThinking();
    const toolCallId = entry(`tool:${tool.id}`);
    tools.set(tool.id, { toolCallId, tool });
    persist(
      `call:${tool.id}`,
      assistant([{ type: 'toolCall', id: toolCallId, name: tool.toolName, arguments: tool.args }], 'toolUse'),
    );
    startBubble();
    emit('tool_execution_start', { toolCallId, toolName: tool.toolName, args: tool.args });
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
    tracked.tool = { ...tracked.tool, toolName: nextName, args: mergedArgs };
    tryUpdatePersisted(
      `call:${tool.id}`,
      assistant([{ type: 'toolCall', id: tracked.toolCallId, name: tracked.tool.toolName, arguments: mergedArgs }], 'toolUse'),
    );
    if (changed) {
      emit('tool_execution_update', {
        toolCallId: tracked.toolCallId,
        toolName: tracked.tool.toolName,
        args: mergedArgs,
      });
    }
  };

  const finishTool = (id: string, result?: ExternalRuntimeToolResult, safePersist = false) => {
    const tracked = tools.get(id);
    if (!tracked || finishedTools.has(id)) return;
    const isError = result ? result.isError : true;
    const baseDetails = result ? { ...result.details } : {};
    const content = result ? result.content : [];
    const capabilityId = resolveCanonicalXopcCapability(tracked.tool.toolName, tracked.tool.args, baseDetails);
    if (capabilityId && isXopcMetaToolName(tracked.tool.toolName) === 'call') {
      baseDetails.resolvedCapability = capabilityId;
    }
    if (!isError && !baseDetails.delivery) {
      const embedded = extractExternalToolProductDelivery({
        toolName: tracked.tool.toolName,
        args: tracked.tool.args,
        content,
        details: baseDetails,
      });
      if (embedded) baseDetails.delivery = embedded;
    }
    if (!isError) {
      const surface = pendingMcpSurfaces.take(capabilityId, tracked.tool.args, baseDetails);
      if (surface) baseDetails.delivery ??= surface;
    }
    const browserDetails = pendingMcpBrowser.take(capabilityId, tracked.tool.args);
    if (browserDetails) {
      Object.assign(baseDetails, browserDetails);
    }
    if (!isError) {
      const deliverableDetails = pendingMcpDeliverables.take(capabilityId, tracked.tool.args)
        ?? extractMcpMediaDeliverableDetailsFromToolResult(capabilityId, content, baseDetails);
      if (deliverableDetails) {
        Object.assign(baseDetails, deliverableDetails);
      }
    }
    const normalized = { content, details: baseDetails };

    // Enrich persisted toolCall args with primary path when patch targets only became known on completion.
    if (tracked.tool.toolName === 'apply_patch' && !tracked.tool.args.path) {
      const files = Array.isArray(normalized.details.files)
        ? normalized.details.files.filter((f): f is string => typeof f === 'string' && f.trim().length > 0)
        : [];
      if (files.length > 0) {
        const primaryPath = files.length === 1 ? files[0] : `${files[0]} (+${files.length - 1})`;
        tracked.tool = { ...tracked.tool, args: { ...tracked.tool.args, path: primaryPath } };
        tryUpdatePersisted(
          `call:${id}`,
          assistant([{ type: 'toolCall', id: tracked.toolCallId, name: tracked.tool.toolName, arguments: tracked.tool.args }], 'toolUse'),
        );
      }
    }

    if (result) {
      outcomeAggregator.recordToolResult(tracked.tool.toolName, {
        ...result,
        content: normalized.content,
        details: normalized.details,
      });
    }

    const write = safePersist ? tryPersist : persist;
    write(`result:${id}`, {
      role: 'toolResult',
      toolCallId: tracked.toolCallId,
      toolName: tracked.tool.toolName,
      content: normalized.content,
      details: normalized.details,
      isError,
      timestamp: Date.now(),
      turnId: runId,
    } as TranscriptStoredRow);
    emit('tool_execution_end', {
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
    const syntheticId = `plan-${seq}`;
    const toolCallId = entry(`tool:${syntheticId}`);
    const text = [explanation?.trim(), ...plan.map((item) => `- [${item.status}] ${item.step}`)].filter(Boolean).join('\n');
    const args = {
      ...(explanation?.trim() ? { explanation: explanation.trim() } : {}),
      plan: plan.map((item) => ({ ...(item.id ? { id: item.id } : {}), step: item.step, status: item.status })),
    };

    persist(`call:${syntheticId}`, assistant([{ type: 'toolCall', id: toolCallId, name: 'update_plan', arguments: args }], 'toolUse'));
    startBubble();
    emit('tool_execution_start', { toolCallId, toolName: 'update_plan', args });

    const normalized = { content: [{ type: 'text' as const, text }], details: args };
    persist(`result:${syntheticId}`, {
      role: 'toolResult',
      toolCallId,
      toolName: 'update_plan',
      content: normalized.content,
      details: normalized.details,
      isError: false,
      timestamp: Date.now(),
      turnId: runId,
    } as TranscriptStoredRow);
    emit('tool_execution_end', {
      toolCallId,
      toolName: 'update_plan',
      isError: false,
      result: normalized,
    });
  };

  const handleEvent = (event: ExternalRuntimeEvent) => {
    switch (event.type) {
      case 'session_bound':
        if (event.model) model = event.model;
        bindExternalSession(identity, {
          nativeSessionId: event.nativeSessionId,
          inputEntryId: runEntry('user'),
          resumeCursor: event.resumeCursor,
          metadata: event.metadata,
          allowSessionRotation: event.rotated,
        });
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
        emit('tool_execution_update', {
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
      case 'title_updated':
        if (event.title.trim()) input.onTitleUpdated?.(event.title.trim());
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
    }
  };

  const steeringMode = driver.capabilities.steeringMode ?? 'interrupt_restart';
  const attachmentCleanups: Array<() => Promise<void>> = [];
  const cleanupAttachments = async () => {
    await Promise.allSettled(attachmentCleanups.map(cleanup => cleanup()));
  };

  type QueuedRestartSteer = {
    displayContent: string;
    promptContent: string;
    attachments: UserTurnAttachment[] | undefined;
    sourceContextsSummary?: ReturnType<typeof summarizeSourceContext>[];
    replyTo?: ResolvedMessageReplyTo;
    clientMessageId?: string;
    userTurnDocument?: UserTurnDocument;
    onHandled?: () => void;
  };

  let acceptingSteers = true;
  let nativeSteerHandler: ExternalTurnSteerHandler | null = null;
  let nativeSteerWaiters: Array<() => void> = [];
  const notifyNativeSteerState = () => {
    const waiters = nativeSteerWaiters;
    nativeSteerWaiters = [];
    for (const wake of waiters) wake();
  };

  let currentAttemptAbort: AbortController | null = null;
  const pendingRestartSteers: QueuedRestartSteer[] = [];

  const emitAndPersistSteeredUser = (steer: {
    displayContent: string;
    attachments?: UserTurnAttachment[];
    sourceContextsSummary?: ReturnType<typeof summarizeSourceContext>[];
    replyTo?: ResolvedMessageReplyTo;
    clientMessageId?: string;
    userTurnDocument?: UserTurnDocument;
  }) => {
    flushAllThinking(true);
    for (const id of [...messages.keys()]) finishMessage(id, undefined, 'stop', true);
    closeActiveBubble('stop');
    const seq = ++steerSeq;
    const media = steer.attachments?.filter(attachment => attachment.uri);
    const steeredUser = {
      role: 'user' as const,
      content: steer.displayContent,
      ...(media?.length ? { media } : {}),
      timestamp: Date.now(),
      turnId: runId,
      metadata: {
        ...(steer.clientMessageId ? { clientMessageId: steer.clientMessageId, steered: true } : { steered: true }),
        ...(steer.userTurnDocument ? { userTurnDocument: steer.userTurnDocument } : {}),
        ...(steer.sourceContextsSummary?.length ? { sourceContexts: steer.sourceContextsSummary } : {}),
        ...(steer.replyTo ? { replyTo: steer.replyTo } : {}),
      },
    };
    if (userPersisted && !transcriptStale) {
      if (!appendExternalTranscriptEntry(identity, runEntry(`steer:${seq}`), steeredUser)) {
        transcriptStale = true;
      }
    }
    emit('user_message', steeredUser);
  };

  const handleSteerRequest = async (
    rawContent: string,
    options?: SteerExternalTurnOptions,
  ): Promise<boolean> => {
    if (!acceptingSteers || signal.aborted) return false;
    const steerDoc = options?.userTurnDocument ?? parseUserTurnDocument(rawContent);
    const steerText = steerDoc ? renderUserTurnDocument(steerDoc, () => null) : rawContent;
    const mergedSteer = mergeSourceContextPayload(steerText, options?.attachments, options?.sourceContexts, options?.replyTo);
    if (!steerText.trim() && !mergedSteer.attachments.length && !mergedSteer.summaryMetadata?.length) return false;

    if (steeringMode === 'native') {
      // Wait briefly if the driver is still completing initialize / thread/start / turn/start.
      if (!nativeSteerHandler && acceptingSteers && !signal.aborted) {
        await new Promise<void>((resolve) => {
          const timer = setTimeout(() => {
            nativeSteerWaiters = nativeSteerWaiters.filter((fn) => fn !== wake);
            resolve();
          }, NATIVE_STEER_READY_TIMEOUT_MS);
          const wake = () => {
            clearTimeout(timer);
            resolve();
          };
          nativeSteerWaiters.push(wake);
        });
      }
      if (!nativeSteerHandler || !acceptingSteers || signal.aborted) return false;

      try {
        const preparedSteerAttachments = await prepareExternalAttachments({
          attachments: mergedSteer.attachments,
          cwd,
        });
        if (!nativeSteerHandler || !acceptingSteers || signal.aborted) {
          await preparedSteerAttachments.cleanup();
          return false;
        }
        attachmentCleanups.push(preparedSteerAttachments.cleanup);
        await nativeSteerHandler({
          content: mergedSteer.promptText,
          attachments: preparedSteerAttachments.attachments,
          clientMessageId: options?.clientMessageId,
        });
      } catch {
        return false;
      }

      if (!acceptingSteers || signal.aborted) return false;

      emitAndPersistSteeredUser({
        displayContent: steerText,
        attachments: options?.attachments,
        sourceContextsSummary: mergedSteer.summaryMetadata,
        replyTo: options?.replyTo,
        clientMessageId: options?.clientMessageId,
        userTurnDocument: steerDoc ?? undefined,
      });
      options?.onHandled?.();
      return true;
    }

    // `interrupt_restart` steering (ACP/AGY & runtimes without a native mid-turn steer RPC):
    // cancel the active sub-turn and immediately resume the same native session with the steered prompt.
    pendingRestartSteers.push({
      displayContent: steerText,
      promptContent: mergedSteer.promptText,
      attachments: mergedSteer.attachments,
      sourceContextsSummary: mergedSteer.summaryMetadata,
      replyTo: options?.replyTo,
      clientMessageId: options?.clientMessageId,
      userTurnDocument: steerDoc ?? undefined,
      onHandled: options?.onHandled,
    });
    currentAttemptAbort?.abort();
    return true;
  };

  const execute = async () => {
    try {
      const preparedAttachments = await prepareExternalAttachments({ attachments: initialContextMerged.attachments, cwd });
      attachmentCleanups.push(preparedAttachments.cleanup);
      signal.throwIfAborted();
      let existingBinding = readExternalSessionBinding(identity);
      const initialHandoffPrompt = !existingBinding
        ? resolveInitialExternalHandoffPrompt(conversationId)
        : undefined;
      let handoffPromptDelivered = Boolean(existingBinding);
      const userMetadata = {
        ...(document ? { userTurnDocument: document } : {}),
        ...(initialContextMerged.summaryMetadata?.length ? { sourceContexts: initialContextMerged.summaryMetadata } : {}),
        ...(input.replyTo ? { replyTo: input.replyTo } : {}),
      };
      const media = input.attachments?.filter(attachment => attachment.uri);
      const user = {
        role: 'user' as const,
        content,
        ...(media?.length ? { media } : {}),
        timestamp: Date.now(),
        turnId: runId,
        ...(Object.keys(userMetadata).length > 0 ? { metadata: userMetadata } : {}),
      };
      persistWithId(runEntry('user'), user);
      userPersisted = true;
      emit('user_message', user);

      let activeContent = initialContextMerged.promptText;
      let activeAttachments = preparedAttachments.attachments;
      let activeClientMessageId = input.clientMessageId;

      const { servers: mcpServers, builtInMounted, grantedCapabilityIds } = resolveExternalTurnMcpContext({
        workspaceDir: cwd,
        agentId,
        conversationId,
        projectId: project?.id,
        contextAccess: execution.contextAccess,
      });
      const warmBrief = buildExternalWarmContextBrief({
        conversationId,
        agentId,
        projectId: project?.id,
        contextAccess: resolveExternalContextAccess(conversationId, execution.contextAccess),
        builtInMcpMounted: builtInMounted,
        grantedCapabilityIds,
      });
      const effectiveInstructions = [input.instructions?.trim(), warmBrief].filter(Boolean).join('\n\n') || undefined;
      const beforeCheckpoint = await captureTurnCheckpoint({
        cwd,
        conversationId,
        turnId: runId,
        stage: 'before',
        signal,
      });
      if (!beforeCheckpoint && !signal.aborted) {
        beforeNonGitSnapshot = await captureNonGitWorkspaceSnapshot(cwd, signal).catch(() => null);
      }
      signal.throwIfAborted();

      while (!signal.aborted) {
        // Absorb steers queued before this attempt started (e.g. during pre-turn git checkpoint
        // or inter-attempt attachment prep) so they never wait for a stale attempt to finish.
        while (!signal.aborted && pendingRestartSteers.length > 0) {
          const queuedSteer = pendingRestartSteers.shift()!;
          const preparedQueued = await prepareExternalAttachments({
            attachments: queuedSteer.attachments,
            cwd,
          });
          attachmentCleanups.push(preparedQueued.cleanup);
          signal.throwIfAborted();
          emitAndPersistSteeredUser(queuedSteer);
          queuedSteer.onHandled?.();
          activeContent = mergeRestartPromptContent(activeContent, queuedSteer.promptContent);
          activeAttachments = [...activeAttachments, ...preparedQueued.attachments];
          activeClientMessageId = queuedSteer.clientMessageId;
        }
        signal.throwIfAborted();

        if (attemptSeq > 0) existingBinding = readExternalSessionBinding(identity);
        const attemptAbort = new AbortController();
        currentAttemptAbort = attemptAbort;
        const attemptSignal = AbortSignal.any([signal, attemptAbort.signal]);
        let attemptFailure: string | undefined;
        attemptProducedOutput = false;

        try {
          const promptForAttempt = !handoffPromptDelivered && initialHandoffPrompt && !isExternalLeadingSlashCommand(activeContent)
            ? `${initialHandoffPrompt}\n\n<current_user_request>\n${activeContent}\n</current_user_request>`
            : activeContent;
          await driver.runTurn({
            conversationId,
            transcriptId,
            agentId,
            execution,
            permissionMode,
            sessionPolicy,
            modelOverride: sanitizedModelOverride,
            thinkingLevel: input.thinkingLevel,
            serviceTierOverride: input.serviceTierOverride,
            runId,
            clientMessageId: activeClientMessageId,
            cwd,
            content: promptForAttempt,
            attachments: activeAttachments,
            ...(mcpServers.length > 0 ? { mcpServers } : {}),
            instructions: effectiveInstructions,
            existingBinding,
            interactive: effectivePromptMode !== 'headless_unattended',
            signal: attemptSignal,
            emit: handleEvent,
            requestInteraction: (request) => effectivePromptMode === 'headless_unattended'
              ? Promise.resolve(request.kind === 'approval'
                ? { kind: 'approval', decision: 'deny' }
                : { kind: 'question', cancelled: true })
              : waitForExternalInteraction({
                conversationId,
                transcriptId,
                runId,
                actor: input.interactionActor,
                delegatedTask: effectivePromptMode === 'delegated_task' ? input.delegatedTask : undefined,
                cwd,
                softSuspendMs: effectivePromptMode === 'delegated_task' && input.parkedResumeEnabled !== false
                  ? input.softSuspendMs
                  : undefined,
                onPark: effectivePromptMode === 'delegated_task' && input.delegatedTask
                  ? (promptId) => {
                      const latestBinding = readExternalSessionBinding(identity);
                      if (!latestBinding?.nativeSessionId) return false;
                      const parked = parkDelegatedExternalTaskWait({
                        promptId,
                        binding: latestBinding,
                        worktreeEnvironmentId: input.delegatedTask?.worktreeEnvironmentId,
                      });
                      if (parked) {
                        parkedForHitl = true;
                        parkedPromptId = promptId;
                        input.delegatedTask?.onHitlRequested?.({
                          waitId: parked.id,
                          promptId,
                          taskId: input.delegatedTask.taskId,
                          taskRunId: input.delegatedTask.taskRunId,
                          originConversationId: input.delegatedTask.originConversationId,
                          workerConversationId: conversationId,
                          kind: request.kind === 'approval' ? 'approval' : 'input',
                          question: request.question,
                          mode: 'parked',
                        });
                        currentAttemptAbort?.abort();
                        return true;
                      }
                      return false;
                    }
                  : undefined,
                request,
                signal: attemptSignal,
                emitClarifyEvent: (clarifyEvent) => {
                  queue.push({ ...clarifyEvent, runId });
                },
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
          cancelExternalInteractionsForConversation(conversationId, { preserveParked: parkedForHitl });
        }

        if (parkedForHitl) {
          break;
        }

        // If an interrupt_restart steer arrived while this attempt was running, flush the cancelled
        // attempt and immediately continue on the same native session with the steered prompt.
        if (!signal.aborted && pendingRestartSteers.length > 0) {
          const nextSteer = pendingRestartSteers.shift()!;
          // When the aborted attempt never produced any runtime output (e.g. cancelled during
          // startup/session-load or before the first response token), the external runtime may
          // not have received or recorded `activeContent`. Carry it forward with the steer so
          // neither the initial prompt nor an earlier consecutive steer is dropped.
          const carryForwardActivePrompt = !attemptProducedOutput;
          if (attemptProducedOutput && readExternalSessionBinding(identity)) {
            handoffPromptDelivered = true;
          }
          flushAllThinking(true);
          for (const id of [...messages.keys()]) finishMessage(id, undefined, 'aborted', true);
          for (const id of [...tools.keys()]) finishTool(id, undefined, true);
          closeActiveBubble('aborted');

          messages.clear();
          thoughts.clear();
          tools.clear();
          pendingMcpSurfaces = new PendingMcpSurfaces();
          pendingMcpBrowser = new PendingMcpBrowserActivities();
          pendingMcpDeliverables = new PendingMcpDeliverables();
          assistantTexts.length = 0;
          finishedTools.clear();
          finishedMessages.clear();
          finishedThoughts.clear();
          interrupted = false;
          failure = undefined;
          attemptSeq += 1;

          const preparedNext = await prepareExternalAttachments({
            attachments: nextSteer.attachments,
            cwd,
          });
          attachmentCleanups.push(preparedNext.cleanup);
          signal.throwIfAborted();

          emitAndPersistSteeredUser(nextSteer);
          nextSteer.onHandled?.();

          activeContent = carryForwardActivePrompt
            ? mergeRestartPromptContent(activeContent, nextSteer.promptContent)
            : nextSteer.promptContent;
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
        } else if (interrupted && !signal.aborted && !parkedForHitl) {
          interrupted = false;
          failure = `${driver.label} cancelled the turn unexpectedly.`;
        }
        break;
      }

      if (beforeCheckpoint && !signal.aborted) {
        const afterCheckpoint = await captureTurnCheckpoint({
          cwd,
          conversationId,
          turnId: runId,
          stage: 'after',
          signal,
        });
        if (afterCheckpoint && !signal.aborted) {
          const checkpointDiff = await computeTurnCheckpointDiff({
            cwd,
            conversationId,
            turnId: runId,
          }).catch(() => null);
          if (checkpointDiff && checkpointDiff.files.length > 0) {
            latestCheckpointDiff = checkpointDiff;
            outcomeAggregator.applyGitCheckpointDiff(checkpointDiff);
          }
        }
      }
    } catch (error) {
      if (!signal.aborted) failure = error instanceof Error ? error.message : String(error);
    } finally {
      acceptingSteers = false;
      nativeSteerHandler = null;
      notifyNativeSteerState();
      cancelExternalInteractionsForConversation(conversationId, { preserveParked: parkedForHitl });
      await cleanupAttachments();
    }

    if (parkedForHitl) {
      flushAllThinking(true);
      for (const id of messages.keys()) finishMessage(id, undefined, 'stop', true);
      for (const id of tools.keys()) finishTool(id, undefined, true);
      closeActiveBubble('stop');
      emit('external_hitl_parked', { promptId: parkedPromptId });
      return;
    }

    interrupted ||= signal.aborted;
    const stopReason = interrupted ? 'aborted' : failure ? 'error' : 'stop';
    flushAllThinking(true);
    for (const id of messages.keys()) finishMessage(id, undefined, stopReason, true);
    for (const id of tools.keys()) finishTool(id, undefined, true);
    closeActiveBubble(stopReason);
    let fallbackDeliverables: import('@xopcai/gateway-contract').TurnOutcomeDeliverable[] = [];
    if (!interrupted && !failure && !outcomeAggregator.hasDeliverables()) {
      let fallbackFiles = latestCheckpointDiff?.files;
      if (!fallbackFiles && beforeNonGitSnapshot) {
        const afterNonGitSnapshot = await captureNonGitWorkspaceSnapshot(cwd).catch(() => null);
        if (afterNonGitSnapshot) {
          fallbackFiles = diffNonGitWorkspaceSnapshots(beforeNonGitSnapshot, afterNonGitSnapshot);
        }
      }
      fallbackDeliverables = await collectFallbackExternalMediaDeliverables({
        cwd,
        assistantTexts,
        checkpointFiles: fallbackFiles,
      }).catch(() => []);
      if (fallbackDeliverables.length > 0) {
        outcomeAggregator.addDeliverables(fallbackDeliverables);
      }
    }
    const outcome = outcomeAggregator.buildOutcome({
      outcomeId: runEntry('outcome'),
      runId,
      status: interrupted ? 'partial' : failure ? 'failed' : 'succeeded',
      summary: interrupted ? 'aborted' : failure,
    });
    tryPersist('outcome', { type: 'custom', customType: 'turn_outcome', data: outcome, timestamp: outcome.createdAt });
    emit('turn_outcome', {
      outcome,
      ...(fallbackDeliverables.length > 0 ? { fallbackDeliverables } : {}),
      ...(latestCheckpointDiff && latestCheckpointDiff.files.length > 0 ? { checkpointDiff: latestCheckpointDiff } : {}),
    });
    if (failure) emit('error', { content: failure });
  };

  const runPromise = execute().finally(() => queue.close());
  activeRuns.set(conversationId, {
    runId, stop, finished: runPromise, steer: handleSteerRequest,
    get pendingMcpSurfaces() { return pendingMcpSurfaces; },
    get pendingMcpBrowser() { return pendingMcpBrowser; },
    get pendingMcpDeliverables() { return pendingMcpDeliverables; },
  });
  void runPromise.catch(() => {});
  try {
    yield* queue;
    await runPromise;
  } finally {
    stop.abort();
    await runPromise.catch(() => {});
    activeRuns.delete(conversationId);
  }
}

/**
 * Execute host-owned `/compact` on an external runtime that implements `compactSession`
 * (e.g. Codex `thread/compact/start`) when the runtime does not expose a native `/compact` command.
 */
export async function* runExternalHostCompactTurn(input: {
  conversationId: string;
  transcriptId: string;
  agentId: string;
  runtimeKind: RunExternalProjectTurnInput['execution']['kind'];
  content: string;
  runId: string;
  signal: AbortSignal;
}): AsyncGenerator<ExternalTurnEvent> {
  const { conversationId, transcriptId, agentId, runtimeKind, content, runId, signal } = input;
  const driver = getExternalAgentDriver(runtimeKind);
  const cwd = await ensureExternalSessionWorkspaceCwd({ conversationId, agentId });
  const identity = { conversationId, transcriptId, runtimeKind, agentId, cwd };
  const userRow = {
    role: 'user' as const,
    content: content.trim(),
    timestamp: Date.now(),
    turnId: runId,
  };
  appendExternalTranscriptEntry(identity, `${runtimeKind}:${runId}:user`, userRow);
  yield { type: 'user_message', runId, ...userRow };

  const result = await compactExternalSession(conversationId, signal);
  const receiptText = result.compacted
    ? (result.summary?.trim() || `${driver.label} context compacted.`)
    : (result.summary?.trim() || `Nothing to compact yet for ${driver.label}.`);
  const assistantRow: AssistantMessage & { turnId: string } = {
    role: 'assistant',
    content: [{ type: 'text', text: receiptText }],
    api: driver.transcriptApi,
    provider: driver.transcriptProvider,
    model: driver.defaultModelName,
    stopReason: 'stop',
    timestamp: Date.now(),
    turnId: runId,
    usage: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
  };
  appendExternalTranscriptEntry(identity, `${runtimeKind}:${runId}:message:compact`, assistantRow);
  yield { type: 'message_start', runId, message: assistantRow };
  yield { type: 'assistant_snapshot', runId, message: assistantRow };
  yield { type: 'message_end', runId, message: assistantRow };
}
