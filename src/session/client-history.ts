import { PROACTIVE_MESSAGE_TYPE, ProactiveProvenanceSchema, SignalQuickActionSchema, parseProactiveMessage, readRichUiDelivery, type ProactiveProvenance, type SignalQuickAction } from '@xopcai/gateway-contract';
import {
  clarificationChoiceReceiptSchema,
  isAsyncHandleClientMessageId,
  isBrowserToolActivityId,
  isUserTurnDocument,
  normalizeAsyncHandleTrigger,
  parseAsyncHandleCompletionMessage,
  parseTurnOutcome,
  parseTaskResultDelivery,
  projectBrowserActivityDetails,
  sanitizeAssistantOutput,
  toDisplayMessageReplyTo,
  toolActivityId,
  stripUserMessageForDisplay,
  TASK_RESULT_DELIVERY_TYPE,
  type AsyncHandleTrigger,
  type ClarificationChoiceReceipt,
  type MessageReplyTo,
  type TaskResultDelivery,
  type TurnOutcome,
  type UserTurnDocument,
} from '@xopcai/gateway-contract';

import type { Message } from './types.js';
import { storedTranscriptEntryId } from '../storage/sqlite/row-mappers.js';
import type { TaskUpdateTrigger } from '../storage/sqlite/session-input-repository.js';
import type { TranscriptStoredRow } from './session-context-for-llm.js';
import { isRoutineTaskAllocationStatus } from './task-allocation-status.js';
import { buildTranscriptOutline } from './transcript-outline.js';
import { isVoiceConversationMessage, VOICE_CHAT_MESSAGE_TYPE } from './voice-transcript.js';

/** Transcript row for TUI and HTTP clients (flattened from persisted session messages). */
export interface ClientHistoryMessage {
  id?: string;
  transcriptEntryId?: string;
  savedSpaceItemId?: string;
  agentReaction?: import('@xopcai/gateway-contract').SessionAgentReaction;
  turnId?: string;
  /** A background Agent turn starts a new visible assistant bubble without a visible user row. */
  startsNewBubble?: boolean;
  role: 'user' | 'assistant' | 'system' | 'task';
  content: string;
  taskTrigger?: TaskUpdateTrigger;
  asyncHandleTrigger?: AsyncHandleTrigger;
  displayIndex?: number;
  rawContent?: string | unknown[];
  /** Preserve interruption semantics for clients rendering the final reply. */
  stopReason?: 'aborted' | 'error';
  /** Persisted inbound attachment metadata used by chat clients to reload media. */
  media?: Message['media'];
  deliveries?: import('@xopcai/gateway-contract').ProductDeliveryEnvelope[];
  generatedMediaIds?: string[];
  timestamp?: number;
  /** Whitelisted display metadata; never includes source snapshot text. */
  metadata?: {
    /** Stable client-generated id used to reconcile optimistic sends exactly. */
    clientMessageId?: string;
    steered?: true;
    sourceContexts?: Array<{
      refId?: string;
      kind: 'result' | 'note' | 'task' | 'file' | 'session' | 'browser_tab' | 'browser_page' | 'mcp_resource';
      sourceId: string;
      version: string;
      title: string;
      tokenEstimate?: number;
      truncated?: boolean;
      url?: string;
      capturedAt?: number;
      documentId?: string;
      fileKind?: 'file' | 'directory';
    }>;
    userTurnDocument?: UserTurnDocument;
    replyTo?: MessageReplyTo;
    turnOutcome?: TurnOutcome;
    taskResultDelivery?: TaskResultDelivery;
    voiceCallSummary?: Record<string, unknown>;
    personalProvenance?: ProactiveProvenance;
    quickActions?: SignalQuickAction[];
    clarificationChoice?: ClarificationChoiceReceipt;
    sessionHandoff?: {
      direction: 'incoming' | 'outgoing';
      sourceConversationId: string;
      sourceAgentId: string;
      sourceAgentName?: string;
      sourceSessionName?: string;
      targetConversationId: string;
      targetAgentId: string;
      targetAgentName?: string;
      selectedCount?: number;
      omittedCount?: number;
    };
  };
  kind?: 'message' | 'compaction' | 'context' | 'bash' | 'custom' | 'branch';
  tokensBefore?: number;
  tokensAfter?: number;
  bash?: {
    command: string;
    output?: string;
    exitCode?: number | null;
    signal?: string | null;
    excludeFromContext?: boolean;
    truncated?: boolean;
    fullOutputPath?: string;
  };
  custom?: {
    customType: string;
    details?: unknown;
    state?: boolean;
    display?: boolean;
  };
  branch?: {
    summary: string;
    fromId?: string;
  };
  toolCalls?: Array<{
    id?: string;
    name: string;
    args?: unknown;
    result?: string;
    hasResult?: boolean;
    isError?: boolean;
    details?: unknown;
  }>;
}

export interface ClientToolCallDetail {
  toolCallId: string;
  name: string;
  result?: string;
  details?: unknown;
  isError: boolean;
}

function taskTriggerFromMetadata(metadata: unknown): TaskUpdateTrigger | undefined {
  if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) return undefined;
  const value = (metadata as { taskTrigger?: unknown }).taskTrigger;
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const trigger = value as Record<string, unknown>;
  if (typeof trigger.entryId !== 'string' || typeof trigger.taskId !== 'string'
    || typeof trigger.taskTitle !== 'string' || !trigger.taskTitle.trim()
    || !['progress', 'question', 'result', 'failure'].includes(String(trigger.kind))) return undefined;
  return { entryId: trigger.entryId, taskId: trigger.taskId, taskTitle: trigger.taskTitle,
    kind: trigger.kind as TaskUpdateTrigger['kind'] };
}

function isUiSurfaceContinuation(metadata: unknown): boolean {
  const clientMessageId = (metadata as { clientMessageId?: unknown } | null)?.clientMessageId;
  return typeof clientMessageId === 'string' && /^ui-surface:hc_[0-9a-f-]{36}$/i.test(clientMessageId);
}

function isAssistanceContinuation(metadata: unknown): boolean {
  const clientMessageId = (metadata as { clientMessageId?: unknown } | null)?.clientMessageId;
  return typeof clientMessageId === 'string' && /^(?:browser|computer)-assistance:[0-9a-f-]{36}$/i.test(clientMessageId);
}

function isAsyncHandleWakeup(metadata: unknown): boolean {
  if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) return false;
  const record = metadata as { clientMessageId?: unknown; asyncHandleTrigger?: unknown };
  return isAsyncHandleClientMessageId(record.clientMessageId)
    || normalizeAsyncHandleTrigger(record.asyncHandleTrigger) !== null;
}

function asyncHandleTriggerFromRow(metadata: unknown, content: string | unknown[]): AsyncHandleTrigger | undefined {
  const record = metadata && typeof metadata === 'object' && !Array.isArray(metadata)
    ? metadata as { asyncHandleTrigger?: unknown }
    : undefined;
  return normalizeAsyncHandleTrigger(record?.asyncHandleTrigger)
    ?? parseAsyncHandleCompletionMessage(flattenMessageContent(content))
    ?? undefined;
}

function sourceContextDisplayMetadata(metadata: unknown): ClientHistoryMessage['metadata'] {
  if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) return undefined;
  const record = metadata as Record<string, unknown>;
  const clientMessageId = typeof record.clientMessageId === 'string' && record.clientMessageId.trim()
    ? record.clientMessageId
    : undefined;
  const rows = record.sourceContexts;
  const userTurnDocument = isUserTurnDocument(record.userTurnDocument)
    ? record.userTurnDocument
    : undefined;
  const replyTo = toDisplayMessageReplyTo(record.replyTo);
  const sourceContexts = (Array.isArray(rows) ? rows : []).flatMap((value): NonNullable<NonNullable<ClientHistoryMessage['metadata']>['sourceContexts']>[number][] => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return [];
    const row = value as Record<string, unknown>;
    if (
      (row.kind !== 'note' && row.kind !== 'task' && row.kind !== 'file'
        && row.kind !== 'session' && row.kind !== 'browser_tab' && row.kind !== 'result'
        && row.kind !== 'browser_page' && row.kind !== 'mcp_resource')
      || typeof row.sourceId !== 'string'
      || typeof row.version !== 'string'
      || typeof row.title !== 'string'
    ) return [];
    return [{
      ...(typeof row.refId === 'string' ? { refId: row.refId } : {}),
      kind: row.kind,
      sourceId: row.sourceId,
      version: row.version,
      title: row.title,
      ...(typeof row.tokenEstimate === 'number' ? { tokenEstimate: row.tokenEstimate } : {}),
      ...(row.truncated === true ? { truncated: true } : {}),
      ...(typeof row.url === 'string' ? { url: row.url } : {}),
      ...(typeof row.capturedAt === 'number' ? { capturedAt: row.capturedAt } : {}),
      ...(typeof row.documentId === 'string' ? { documentId: row.documentId } : {}),
      ...(row.kind === 'file' && (row.fileKind === 'file' || row.fileKind === 'directory')
        ? { fileKind: row.fileKind }
        : {}),
    }];
  });
  return clientMessageId || sourceContexts.length || userTurnDocument || replyTo
    ? {
        ...(clientMessageId ? { clientMessageId, ...(record.steered === true ? { steered: true } : {}) } : {}),
        ...(sourceContexts.length ? { sourceContexts } : {}),
        ...(userTurnDocument ? { userTurnDocument } : {}),
        ...(replyTo ? { replyTo } : {}),
      }
    : undefined;
}

export function flattenMessageContent(content: string | unknown[]): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  const parts: string[] = [];
  for (const block of content) {
    if (typeof block !== 'object' || block === null) continue;
    const b = block as Record<string, unknown>;
    if (b.type === 'text' && typeof b.text === 'string') {
      parts.push(b.text);
    }
  }
  return parts.join('');
}

function parseTimestamp(ts: string | undefined): number | undefined {
  if (!ts) return undefined;
  const ms = Date.parse(ts);
  return Number.isFinite(ms) ? ms : undefined;
}

function safeJsonParseArguments(raw: string): unknown {
  const t = raw.trim();
  if (!t) return undefined;
  try {
    return JSON.parse(t) as unknown;
  } catch {
    return raw;
  }
}

type HistoryToolResult = { text: string; isError?: boolean; details?: unknown };

export function projectToolWaitDetails(value: unknown): { status: 'waiting'; kind: 'approval' | 'input' } | undefined {
  const details = value as { status?: unknown; kind?: unknown } | undefined;
  if (details?.status !== 'waiting' || (details.kind !== 'approval' && details.kind !== 'input')) return undefined;
  return { status: 'waiting', kind: details.kind };
}

function projectToolHistoryDetails(tool: string, details: unknown, isError?: boolean) {
  const toolId = toolActivityId(tool);
  if (isBrowserToolActivityId(tool) || toolId === 'delegate_subagent') {
    const browser = projectBrowserActivityDetails(details);
    if (browser) return browser;
  }
  const waiting = projectToolWaitDetails(details);
  const delivery = isError ? null : readRichUiDelivery(details);
  return delivery ? { ...waiting, delivery } : waiting;
}

function projectToolHistoryArgs(tool: string, args: unknown): unknown {
  if (!isBrowserToolActivityId(tool) || !args || typeof args !== 'object' || Array.isArray(args)) return args;
  const input = args as Record<string, unknown>;
  const url = typeof input.url === 'string' ? URL.parse(input.url) : null;
  return {
    ...(typeof input.action === 'string' ? { action: input.action } : {}),
    ...(typeof input.operation === 'string' ? { operation: input.operation } : {}),
    ...(url?.protocol === 'https:' || url?.protocol === 'http:' ? { url: url.origin } : {}),
  };
}

function collectToolResults(messages: Message[]): Map<string, HistoryToolResult> {
  const map = new Map<string, HistoryToolResult>();
  for (const m of messages) {
    if (m.role !== 'tool' && m.role !== 'toolResult') continue;
    const id = m.tool_call_id;
    if (!id || typeof id !== 'string') continue;
    map.set(id, {
      text: flattenMessageContent(m.content),
      isError: m.isError,
      details: m.details,
    });
  }
  return map;
}

type HistoryToolCall = { id?: string; name: string; args?: unknown };

function collectMessageToolCalls(
  content: string | unknown[] | undefined,
  openAiToolCalls: Message['tool_calls'] | undefined,
  rawToolCalls?: unknown,
): HistoryToolCall[] | undefined {
  const out: HistoryToolCall[] = [];
  const seen = new Set<string>();
  const add = (call: HistoryToolCall) => {
    const key = call.id ? `id:${call.id}` : `position:${out.length}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push(call);
  };

  for (const call of openAiToolCalls ?? []) {
    add({
      id: call.id,
      name: call.function.name,
      args: safeJsonParseArguments(call.function.arguments),
    });
  }
  for (const item of Array.isArray(rawToolCalls) ? rawToolCalls : []) {
    if (!item || typeof item !== 'object') continue;
    const call = item as Record<string, unknown>;
    const name = typeof call.name === 'string' ? call.name : undefined;
    if (!name) continue;
    add({
      id: typeof call.id === 'string' ? call.id : undefined,
      name,
      args: call.args ?? call.arguments ?? call.input,
    });
  }
  for (const item of Array.isArray(content) ? content : []) {
    if (!item || typeof item !== 'object') continue;
    const call = item as Record<string, unknown>;
    if (call.type !== 'toolCall' && call.type !== 'tool_use' && call.type !== 'tool_call') continue;
    const fn = call.function && typeof call.function === 'object'
      ? call.function as Record<string, unknown>
      : undefined;
    const name = typeof call.name === 'string'
      ? call.name
      : typeof fn?.name === 'string'
        ? fn.name
        : undefined;
    if (!name) continue;
    const rawArgs = call.arguments ?? call.args ?? call.input ?? fn?.arguments;
    add({
      id: typeof call.id === 'string' ? call.id : undefined,
      name,
      args: typeof rawArgs === 'string' ? safeJsonParseArguments(rawArgs) : rawArgs,
    });
  }
  return out.length ? out : undefined;
}

function toolCallsWithResults(
  toolCalls: HistoryToolCall[] | undefined,
  results: Map<string, HistoryToolResult>,
  includeToolDetails = true,
): ClientHistoryMessage['toolCalls'] | undefined {
  if (!toolCalls?.length) return undefined;
  const out: NonNullable<ClientHistoryMessage['toolCalls']> = [];
  for (const call of toolCalls) {
    const res = call.id ? results.get(call.id) : undefined;
    if (!includeToolDetails) {
      const details = projectToolHistoryDetails(call.name, res?.details, res?.isError);
      out.push({
        id: call.id,
        name: call.name,
        args: projectToolHistoryArgs(call.name, call.args),
        ...(res
          ? {
              hasResult: true,
              ...(details ? { details } : {}),
              ...(res.isError !== undefined ? { isError: res.isError } : {}),
            }
          : {}),
      });
      continue;
    }
    out.push({
      id: call.id,
      name: call.name,
      args: call.args,
      result: res?.text,
      isError: res?.isError,
      details: res?.details,
    });
  }
  return out.length ? out : undefined;
}

export function extractGeneratedMediaId(
  call: { name: string; isError?: boolean; details?: unknown; result?: string },
): string | undefined {
  if (call.isError || (call.name !== 'music_generation' && call.name !== 'video_draft')) {
    return undefined;
  }
  const pattern = call.name === 'video_draft'
    ? /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/
    : /^[a-f0-9]{64}$/;
  const receiptId = (call.details as { id?: unknown } | undefined)?.id;
  if (typeof receiptId === 'string' && pattern.test(receiptId)) return receiptId;
  if (!call.result) return undefined;
  try {
    const id: unknown = JSON.parse(call.result)?.id;
    return typeof id === 'string' && pattern.test(id) ? id : undefined;
  } catch {
    return undefined;
  }
}

function collectGeneratedMediaIds(
  toolCalls: HistoryToolCall[] | undefined,
  results: Map<string, HistoryToolResult>,
): string[] | undefined {
  if (!toolCalls?.length) return undefined;
  const ids = new Set<string>();
  for (const call of toolCalls) {
    const res = call.id ? results.get(call.id) : undefined;
    if (!res) continue;
    const id = extractGeneratedMediaId({
      name: call.name,
      isError: res.isError,
      details: res.details,
      result: res.text,
    });
    if (id) ids.add(id);
  }
  return ids.size ? [...ids] : undefined;
}

/**
 * Strips inline tool call result bodies and details from already-projected client history messages,
 * preserving completion status, generated media IDs and validated Rich UI deliveries for rendering.
 */
export function stripToolDetailsFromClientHistory(
  messages: ClientHistoryMessage[],
): ClientHistoryMessage[] {
  return messages.map((message) => {
    if (!message.toolCalls?.length) return message;
    const mediaIds = new Set<string>(message.generatedMediaIds ?? []);
    for (const call of message.toolCalls) {
      const id = extractGeneratedMediaId(call);
      if (id) mediaIds.add(id);
    }
    return {
      ...message,
      ...(message.rawContent ? { rawContent: rawAssistantContent(message.rawContent, false) ?? message.rawContent } : {}),
      ...(mediaIds.size ? { generatedMediaIds: [...mediaIds] } : {}),
      toolCalls: message.toolCalls.map((call) => {
        const hasResult = call.hasResult === true || call.result !== undefined || call.isError !== undefined;
        const details = projectToolHistoryDetails(call.name, call.details, call.isError);
        const args = projectToolHistoryArgs(call.name, call.args);
        return {
          ...(call.id !== undefined ? { id: call.id } : {}),
          name: call.name,
          ...(args !== undefined ? { args } : {}),
          ...(hasResult ? { hasResult: true } : {}),
          ...(details ? { details } : {}),
          ...(call.isError !== undefined ? { isError: call.isError } : {}),
        };
      }),
    };
  });
}

/**
 * Maps gateway/session API messages into a linear chat history for clients.
 * Tool / toolResult rows are merged into assistant `toolCalls` when ids match; otherwise skipped.
 * Default responses keep presentation metadata and omit the remaining tool results and details.
 */
function extractProactiveMetadata(
  metadata: Record<string, unknown> | undefined,
): Pick<NonNullable<ClientHistoryMessage['metadata']>, 'personalProvenance' | 'quickActions'> | undefined {
  const parsed = ProactiveProvenanceSchema.safeParse(metadata?.personalProvenance);
  if (!parsed.success) return undefined;
  const rawActions = metadata?.quickActions;
  const quickActions = Array.isArray(rawActions)
    ? rawActions
        .map(item => SignalQuickActionSchema.safeParse(item))
        .filter((res): res is { success: true; data: SignalQuickAction } => res.success)
        .map(res => res.data)
    : [];
  return {
    personalProvenance: parsed.data,
    ...(quickActions.length > 0 ? { quickActions } : {}),
  };
}

export function messagesToClientHistory(
  messages: Message[],
  opts?: { limit?: number; includeToolDetails?: boolean },
): ClientHistoryMessage[] {
  const includeToolDetails = opts?.includeToolDetails ?? false;
  const slice =
    opts?.limit !== undefined && messages.length > opts.limit
      ? messages.slice(-opts.limit)
      : messages;

  const results = collectToolResults(slice);
  const out: ClientHistoryMessage[] = [];
  const hiddenTurnIds = new Set(slice.flatMap((message) =>
    ((message.metadata as { hiddenFromClient?: boolean } | undefined)?.hiddenFromClient === true
      || isUiSurfaceContinuation(message.metadata)
      || isAsyncHandleWakeup(message.metadata))
      && typeof (message as unknown as { turnId?: unknown }).turnId === 'string'
      ? [(message as unknown as { turnId: string }).turnId] : []));
  const assistantTurnIds = new Set(slice.filter((message) => message.role === 'assistant')
    .map((message) => (message as { turnId?: string }).turnId)
    .filter((turnId): turnId is string => Boolean(turnId)));

  for (const m of slice) {
    if (isVoiceConversationMessage(m)) continue;
    if (m.role === 'tool' || m.role === 'toolResult') {
      continue;
    }

    if (m.role === 'user' || m.role === 'system') {
      const asyncWakeup = isAsyncHandleWakeup(m.metadata);
      if ((m.metadata as { hiddenFromClient?: boolean } | undefined)?.hiddenFromClient === true
        || isUiSurfaceContinuation(m.metadata) || isAssistanceContinuation(m.metadata) || asyncWakeup) {
        const turnId = (m as { turnId?: string }).turnId;
        const trigger = turnId && assistantTurnIds.has(turnId)
          ? taskTriggerFromMetadata(m.metadata) : undefined;
        if (trigger) {
          out.push({ role: 'task', turnId, content: '', taskTrigger: trigger,
            timestamp: parseTimestamp(m.timestamp) });
          continue;
        }
        if (asyncWakeup && (!turnId || assistantTurnIds.has(turnId))) {
          const asyncTrigger = asyncHandleTriggerFromRow(m.metadata, m.content);
          if (asyncTrigger) {
            out.push({ role: 'task', ...(turnId ? { turnId } : {}), content: '',
              asyncHandleTrigger: asyncTrigger, timestamp: parseTimestamp(m.timestamp) });
          }
        }
        continue;
      }
      const text = flattenMessageContent(m.content);
      out.push({
        role: m.role,
        ...(typeof (m as unknown as { turnId?: unknown }).turnId === 'string'
          ? { turnId: (m as unknown as { turnId: string }).turnId }
          : {}),
        content: m.role === 'user' ? stripUserMessageForDisplay(text) : text,
        ...(m.media?.length ? { media: m.media } : {}),
        ...(sourceContextDisplayMetadata(m.metadata)
          ? { metadata: sourceContextDisplayMetadata(m.metadata) }
          : {}),
        timestamp: parseTimestamp(m.timestamp),
      });
      continue;
    }

    if (m.role === 'assistant') {
      const stopReason = (m as Message & { stopReason?: string }).stopReason;
      const text = sanitizeAssistantOutput(flattenMessageContent(m.content));
      const rawToolCalls = collectMessageToolCalls(m.content, m.tool_calls);
      const toolCalls = toolCallsWithResults(
        rawToolCalls,
        results,
        includeToolDetails,
      );
      const generatedMediaIds = !includeToolDetails
        ? collectGeneratedMediaIds(rawToolCalls, results)
        : undefined;
      const provenanceMeta = extractProactiveMetadata(m.metadata as Record<string, unknown> | undefined);
      out.push({
        role: 'assistant',
        ...(stopReason === 'aborted' || stopReason === 'error' ? { stopReason } : {}),
        ...(provenanceMeta ? { startsNewBubble: true, metadata: provenanceMeta } : {}),
        ...(parseTaskResultDelivery((m.metadata as Record<string, unknown> | undefined)?.taskResultDelivery)
          ? { startsNewBubble: true, metadata: m.metadata as ClientHistoryMessage['metadata'] } : {}),
        ...(typeof (m as unknown as { turnId?: unknown }).turnId === 'string'
          ? { turnId: (m as unknown as { turnId: string }).turnId }
          : {}),
        ...(typeof (m as unknown as { turnId?: unknown }).turnId === 'string'
          && hiddenTurnIds.has((m as unknown as { turnId: string }).turnId)
          ? { startsNewBubble: true } : {}),
        content: text,
        ...(m.media?.length ? { media: m.media } : {}),
        ...(generatedMediaIds?.length ? { generatedMediaIds } : {}),
        timestamp: parseTimestamp(m.timestamp),
        toolCalls,
      });
    }
  }

  return out;
}

type HistoryMessageRow = {
  stopReason?: string;
  role: 'system' | 'user' | 'assistant' | 'tool' | 'toolResult';
  content?: string | unknown[];
  turnId?: string;
  media?: Message['media'];
  timestamp?: string | number;
  tool_call_id?: string;
  toolCallId?: string;
  tool_calls?: Message['tool_calls'];
  toolCalls?: unknown;
  isError?: boolean;
  details?: unknown;
  metadata?: unknown;
};

function asHistoryMessageRow(row: TranscriptStoredRow): HistoryMessageRow | null {
  const role = (row as { role?: unknown }).role;
  if (
    typeof role !== 'string' ||
    !['system', 'user', 'assistant', 'tool', 'toolResult'].includes(role)
  ) {
    return null;
  }
  return row as unknown as HistoryMessageRow;
}

function parseTimestampValue(ts: string | number | undefined): number | undefined {
  if (typeof ts === 'number') return Number.isFinite(ts) ? ts : undefined;
  return parseTimestamp(ts);
}

function collectHistoryToolResults(messages: HistoryMessageRow[]): Map<string, HistoryToolResult> {
  const map = new Map<string, HistoryToolResult>();
  for (const m of messages) {
    if (m.role !== 'tool' && m.role !== 'toolResult') continue;
    const id = m.tool_call_id ?? m.toolCallId;
    if (!id || typeof id !== 'string') continue;
    map.set(id, {
      text: flattenMessageContent(m.content ?? ''),
      isError: m.isError,
      details: m.details,
    });
  }
  return map;
}

function isCompactionRow(row: TranscriptStoredRow): row is TranscriptStoredRow & {
  type: 'compaction';
  summary?: string;
  at?: string;
  tokensBefore?: number;
  tokensAfter?: number;
} {
  return (row as { type?: unknown }).type === 'compaction';
}

function compactionSummaryRowToClientHistory(row: TranscriptStoredRow): ClientHistoryMessage | null {
  const r = row as unknown as Record<string, unknown>;
  if (r.role !== 'compactionSummary') return null;
  const summary = optionalString(r.summary) ?? '';
  return {
    role: 'system',
    kind: 'compaction',
    content: summary,
    timestamp: parseTimestampValue(
      typeof r.timestamp === 'string' || typeof r.timestamp === 'number' ? r.timestamp : undefined,
    ),
    tokensBefore: typeof r.tokensBefore === 'number' ? r.tokensBefore : undefined,
  };
}

function contextRowToClientHistory(row: TranscriptStoredRow): ClientHistoryMessage | null {
  if ((row as { kind?: unknown }).kind !== 'context') return null;
  const text = (row as { text?: unknown }).text;
  if (typeof text !== 'string' || !text.trim()) return null;
  const createdAt = (row as { createdAt?: unknown }).createdAt;
  const data = asRecord((row as { data?: unknown }).data);
  const handoff = data?.type === 'session_handoff'
    && (data.direction === 'incoming' || data.direction === 'outgoing')
    && typeof data.sourceConversationId === 'string'
    && typeof data.sourceAgentId === 'string'
    && typeof data.targetConversationId === 'string'
    && typeof data.targetAgentId === 'string'
    ? {
        direction: data.direction as 'incoming' | 'outgoing',
        sourceConversationId: data.sourceConversationId,
        sourceAgentId: data.sourceAgentId,
        ...(typeof data.sourceAgentName === 'string' ? { sourceAgentName: data.sourceAgentName } : {}),
        ...(typeof data.sourceSessionName === 'string' ? { sourceSessionName: data.sourceSessionName } : {}),
        targetConversationId: data.targetConversationId,
        targetAgentId: data.targetAgentId,
        ...(typeof data.targetAgentName === 'string' ? { targetAgentName: data.targetAgentName } : {}),
        ...(typeof data.selectedCount === 'number' ? { selectedCount: data.selectedCount } : {}),
        ...(typeof data.omittedCount === 'number' ? { omittedCount: data.omittedCount } : {}),
      }
    : undefined;
  return {
    role: 'system',
    kind: 'context',
    content: text,
    timestamp: typeof createdAt === 'string' ? parseTimestamp(createdAt) : undefined,
    ...(handoff ? { metadata: { sessionHandoff: handoff } } : {}),
  };
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function reviewTraceRowToClientHistory(row: TranscriptStoredRow): {
  event: 'tool_start' | 'tool_end';
  toolCallId: string;
  toolName: string;
  input?: unknown;
  resultPreview?: string;
  isError?: boolean;
  timestamp?: number;
} | null {
  if ((row as { kind?: unknown }).kind !== 'context') return null;
  const data = asRecord((row as { data?: unknown }).data);
  if (data?.type !== 'review_trace' || data.scope !== 'review') return null;
  const event = data.event === 'tool_end'
    ? 'tool_end'
    : data.event === 'tool_start'
      ? 'tool_start'
      : null;
  if (!event) return null;
  const toolCallId = optionalString(data.toolCallId);
  const toolName = optionalString(data.toolName);
  if (!toolCallId || !toolName) return null;
  const createdAt = (row as { createdAt?: unknown }).createdAt;
  return {
    event,
    toolCallId,
    toolName,
    input: data.input,
    resultPreview: optionalString(data.resultPreview),
    isError: data.isError === true || data.status === 'error',
    timestamp: typeof createdAt === 'string' ? parseTimestamp(createdAt) : undefined,
  };
}

function optionalString(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

function rawAssistantContent(content: unknown, includeToolDetails: boolean): unknown[] | undefined {
  if (!Array.isArray(content)) return undefined;
  return content.map((value: unknown) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
    const block = value as Record<string, unknown>;
    if (block.type === 'text' && typeof block.text === 'string') {
      const sanitized = sanitizeAssistantOutput(block.text);
      return sanitized === block.text ? value : { ...block, text: sanitized };
    }
    if (includeToolDetails) return value;
    if (block.type !== 'toolCall' || typeof block.name !== 'string' || !isBrowserToolActivityId(block.name)) return value;
    return { ...block, arguments: projectToolHistoryArgs(block.name, block.arguments) };
  });
}

function bashRowToClientHistory(row: TranscriptStoredRow): ClientHistoryMessage | null {
  const r = row as unknown as Record<string, unknown>;
  if (r.role !== 'bashExecution') return null;

  const command = optionalString(r.command) ?? optionalString(r.content)?.trim();
  if (!command) return null;
  const output = Array.isArray(r.output) || typeof r.output === 'string'
    ? flattenMessageContent(r.output)
    : optionalString(r.output);
  const exitCode = typeof r.exitCode === 'number' ? r.exitCode : r.exitCode === null ? null : undefined;
  const signal = typeof r.signal === 'string' ? r.signal : r.signal === null ? null : undefined;
  const excludeFromContext =
    typeof r.excludeFromContext === 'boolean'
      ? r.excludeFromContext
      : typeof r.excludedFromContext === 'boolean'
        ? r.excludedFromContext
        : undefined;

  return {
    role: 'system',
    kind: 'bash',
    content: output || command,
    timestamp: parseTimestampValue(
      typeof r.timestamp === 'string' || typeof r.timestamp === 'number' ? r.timestamp : undefined,
    ),
    bash: {
      command,
      output,
      exitCode,
      signal,
      excludeFromContext,
      truncated: typeof r.truncated === 'boolean' ? r.truncated : undefined,
      fullOutputPath: optionalString(r.fullOutputPath),
    },
  };
}

function customRowToClientHistory(row: TranscriptStoredRow): ClientHistoryMessage | null {
  const r = row as unknown as Record<string, unknown>;
  if (r.role !== 'custom' && r.type !== 'custom_message') return null;

  const transcriptEntryId = storedTranscriptEntryId(row);
  const entryMeta = transcriptEntryId ? { transcriptEntryId } : {};
  const customType = optionalString(r.customType)?.trim();
  if (!customType) return null;
  if (customType === 'secret_resume' || customType === 'secret_request_required' || customType === 'browser_resume') return null;
  if (customType === 'async_handle_completion' && r.display === false) return null;
  if (customType === 'clarification_answers' && r.display !== false) {
    const details = r.details as { waitId?: unknown; choice?: unknown } | undefined;
    const parsed = clarificationChoiceReceiptSchema.safeParse(details?.choice);
    const label = parsed.success ? parsed.data.choices.find(choice => choice.id === parsed.data.choiceId)?.label : undefined;
    if (parsed.success && label && typeof details?.waitId === 'string') {
      return { ...entryMeta, role: 'user', kind: 'message', turnId: `clarification-choice:${details.waitId}`,
        content: label, timestamp: parseTimestampValue(typeof r.timestamp === 'number' ? r.timestamp : undefined),
        metadata: { clarificationChoice: parsed.data } };
    }
  }
  if (customType === 'task_allocation_status' && (r.display === false || isRoutineTaskAllocationStatus(r.details))) return null;
  if (customType === 'task_allocation_status') {
    const content = typeof r.content === 'string' ? r.content : '';
    return { ...entryMeta, role: 'assistant', kind: 'message', startsNewBubble: true,
      content, rawContent: [{ type: 'text', text: content }],
      timestamp: parseTimestampValue(typeof r.timestamp === 'number' ? r.timestamp : undefined) };
  }
  if (customType === PROACTIVE_MESSAGE_TYPE) {
    const message = parseProactiveMessage(r.details);
    if (!message) return null;
    return { ...entryMeta, role: 'assistant', kind: 'message', startsNewBubble: true,
      turnId: `personal-outreach:${message.outreachId}`, content: message.text,
      rawContent: [{ type: 'text', text: message.text }], timestamp: parseTimestampValue(message.createdAt),
      metadata: {
        personalProvenance: message.provenance,
        ...(message.quickActions?.length ? { quickActions: message.quickActions } : {}),
      } };
  }
  if (customType === TASK_RESULT_DELIVERY_TYPE) {
    const delivery = parseTaskResultDelivery(r.details);
    if (!delivery) return null;
    const content = typeof r.content === 'string' ? r.content : '';
    return { ...entryMeta, role: 'assistant', kind: 'message', startsNewBubble: true,
      turnId: `task-result:${delivery.deliveryId}`, content, rawContent: [{ type: 'text', text: content }],
      timestamp: parseTimestampValue(typeof r.timestamp === 'number' ? r.timestamp : undefined),
      metadata: { turnOutcome: delivery.outcome, taskResultDelivery: delivery } };
  }
  if (customType === 'voice_omni_transcript' || customType === VOICE_CHAT_MESSAGE_TYPE) {
    if (r.display === false) return null;
    const details = r.details as Record<string, unknown> | undefined;
    if (details?.role !== 'user' && details?.role !== 'assistant') return null;
    const content = typeof r.content === 'string' ? r.content : '';
    const voiceCallSummary = customType === VOICE_CHAT_MESSAGE_TYPE
      && details.source === 'call_summary'
      && details.summary
      && typeof details.summary === 'object'
      ? (details.summary as Record<string, unknown>)
      : undefined;
    return { ...entryMeta, role: details.role, kind: 'message', content, rawContent: content,
      ...(customType === VOICE_CHAT_MESSAGE_TYPE ? { startsNewBubble: true,
        turnId: `voice-publication:${String(details.publicationId ?? '')}` } : {}),
      ...(voiceCallSummary ? { metadata: { voiceCallSummary } } : {}),
      timestamp: parseTimestampValue(typeof r.timestamp === 'string' || typeof r.timestamp === 'number' ? r.timestamp : undefined) };
  }
  const content = Array.isArray(r.content) || typeof r.content === 'string'
    ? flattenMessageContent(r.content)
    : '';
  const timestamp = parseTimestampValue(
    typeof r.timestamp === 'string' || typeof r.timestamp === 'number' ? r.timestamp : undefined,
  );

  return {
    role: 'system',
    kind: 'custom',
    content,
    rawContent: Array.isArray(r.content) || typeof r.content === 'string' ? r.content : undefined,
    timestamp,
    custom: {
      customType,
      details: r.details,
      display: r.display === false ? false : true,
    },
  };
}

function customStateRowToClientHistory(row: TranscriptStoredRow): ClientHistoryMessage | null {
  const r = row as unknown as Record<string, unknown>;
  if (r.type !== 'custom') return null;

  const customType = optionalString(r.customType)?.trim();
  if (!customType) return null;
  if (customType === 'secret_resume' || customType === 'secret_request_required' || customType === 'browser_resume') return null;
  if (customType === 'async_handle_completion' && r.display === false) return null;
  if (customType === 'turn_outcome') {
    const outcome = parseTurnOutcome(r.data);
    if (!outcome) return null;
    return {
      role: 'assistant',
      kind: 'message',
      turnId: outcome.turnId,
      content: '',
      timestamp: parseTimestampValue(
        typeof r.timestamp === 'string' || typeof r.timestamp === 'number' ? r.timestamp : undefined,
      ),
      metadata: { turnOutcome: outcome },
    };
  }
  return {
    role: 'system',
    kind: 'custom',
    content: '',
    timestamp: parseTimestampValue(
      typeof r.timestamp === 'string' || typeof r.timestamp === 'number' ? r.timestamp : undefined,
    ),
    custom: {
      customType,
      details: r.data,
      state: true,
    },
  };
}

function branchSummaryRowToClientHistory(row: TranscriptStoredRow): ClientHistoryMessage | null {
  const r = row as unknown as Record<string, unknown>;
  if (r.role !== 'branchSummary') return null;
  const summary = optionalString(r.summary)?.trim();
  if (!summary) return null;
  const fromId = optionalString(r.fromId);

  return {
    role: 'system',
    kind: 'branch',
    content: summary,
    timestamp: parseTimestampValue(
      typeof r.timestamp === 'string' || typeof r.timestamp === 'number' ? r.timestamp : undefined,
    ),
    branch: {
      summary,
      fromId,
    },
  };
}

/**
 * Maps persisted transcript rows into linear chat history, preserving non-LLM
 * audit rows that the TUI can render as dedicated components.
 */
export function transcriptRowsToClientHistory(
  rows: TranscriptStoredRow[],
  opts?: { limit?: number; startRowNumber?: number; endRowNumber?: number; rowNumberOffset?: number;
    startsNewBubbleTurnIds?: ReadonlySet<string>;
    taskUpdateTriggers?: ReadonlyMap<string, TaskUpdateTrigger>;
    includeToolDetails?: boolean },
): ClientHistoryMessage[] {
  const includeToolDetails = opts?.includeToolDetails ?? true;
  const displayIndexByRowNumber = new Map(
    buildTranscriptOutline(rows)
      .filter((entry) => entry.displayIndex !== undefined)
      .map((entry) => [entry.rowNumber, entry.displayIndex!] as const),
  );
  const hasRowWindow = opts?.startRowNumber !== undefined || opts?.endRowNumber !== undefined;
  const startIndex = hasRowWindow
    ? Math.max(0, Math.trunc(opts?.startRowNumber ?? 1) - 1)
    : opts?.limit !== undefined && rows.length > opts.limit
      ? rows.length - opts.limit
      : 0;
  const endIndex = hasRowWindow
    ? Math.max(
        startIndex,
        Math.min(rows.length, Math.trunc(opts?.endRowNumber ?? rows.length)),
      )
    : rows.length;
  const slice = hasRowWindow
    ? rows.slice(startIndex, endIndex)
    : opts?.limit !== undefined && rows.length > opts.limit
      ? rows.slice(-opts.limit)
      : rows;
  const messages = slice
    .map(asHistoryMessageRow)
    .filter((row): row is HistoryMessageRow => row !== null);
  const results = collectHistoryToolResults(messages);
  const assistantTurnIds = new Set(messages.filter((message) => message.role === 'assistant')
    .map((message) => message.turnId).filter((turnId): turnId is string => Boolean(turnId)));
  const uiSurfaceTurnIds = new Set(rows.flatMap((row) => {
    const message = asHistoryMessageRow(row);
    return message?.role === 'user' && message.turnId
      && (isUiSurfaceContinuation(message.metadata) || isAsyncHandleWakeup(message.metadata))
      ? [message.turnId] : [];
  }));
  const out: ClientHistoryMessage[] = [];
  const voiceTurnIds = new Set(rows.filter(isVoiceConversationMessage).map(row => (row as { turnId?: string }).turnId).filter(Boolean));
  const reviewTraceToolById = new Map<string, NonNullable<ClientHistoryMessage['toolCalls']>[number]>();

  for (const [offset, row] of slice.entries()) {
    if (isVoiceConversationMessage(row)) continue;
    if ((row as { customType?: string }).customType === 'turn_outcome'
      && voiceTurnIds.has(parseTurnOutcome((row as { data?: unknown }).data)?.turnId)) continue;
    const localRowNumber = startIndex + offset + 1;
    const rowNumber = (opts?.rowNumberOffset ?? 0) + localRowNumber;
    const id = `row-${rowNumber}`;
    const displayIndex = displayIndexByRowNumber.get(localRowNumber);
    if (isCompactionRow(row)) {
      out.push({
        id,
        role: 'system',
        kind: 'compaction',
        content: typeof row.summary === 'string' ? row.summary : '',
        ...(displayIndex !== undefined ? { displayIndex } : {}),
        timestamp: parseTimestamp(row.at),
        tokensBefore: row.tokensBefore,
        tokensAfter: row.tokensAfter,
      });
      continue;
    }

    const compactionSummaryRow = compactionSummaryRowToClientHistory(row);
    if (compactionSummaryRow) {
      out.push({
        id,
        ...compactionSummaryRow,
        ...(displayIndex !== undefined ? { displayIndex } : {}),
      });
      continue;
    }

    const reviewTraceRow = reviewTraceRowToClientHistory(row);
    if (reviewTraceRow) {
      const existing = reviewTraceToolById.get(reviewTraceRow.toolCallId);
      if (reviewTraceRow.event === 'tool_end' && existing) {
        if (includeToolDetails) {
          existing.result = reviewTraceRow.resultPreview ?? '';
        } else {
          existing.hasResult = true;
        }
        existing.isError = reviewTraceRow.isError;
        continue;
      }
      const toolCall: NonNullable<ClientHistoryMessage['toolCalls']>[number] = {
        id: reviewTraceRow.toolCallId,
        name: reviewTraceRow.toolName,
        args: reviewTraceRow.input,
        ...(reviewTraceRow.event === 'tool_end'
          ? includeToolDetails
            ? { result: reviewTraceRow.resultPreview ?? '' }
            : { hasResult: true }
          : {}),
        ...(reviewTraceRow.isError ? { isError: true } : {}),
      };
      reviewTraceToolById.set(reviewTraceRow.toolCallId, toolCall);
      out.push({
        id,
        role: 'assistant',
        content: '',
        timestamp: reviewTraceRow.timestamp,
        toolCalls: [toolCall],
        ...(displayIndex !== undefined ? { displayIndex } : {}),
      });
      continue;
    }

    const contextRow = contextRowToClientHistory(row);
    if (contextRow) {
      out.push({
        id,
        ...contextRow,
        ...(displayIndex !== undefined ? { displayIndex } : {}),
      });
      continue;
    }

    const bashRow = bashRowToClientHistory(row);
    if (bashRow) {
      out.push({
        id,
        ...bashRow,
        ...(displayIndex !== undefined ? { displayIndex } : {}),
      });
      continue;
    }

    const customRow = customRowToClientHistory(row);
    if (customRow) {
      out.push({
        id,
        ...customRow,
        ...(displayIndex !== undefined ? { displayIndex } : {}),
      });
      continue;
    }

    const customStateRow = customStateRowToClientHistory(row);
    if (customStateRow) {
      out.push({
        id,
        ...customStateRow,
        ...(displayIndex !== undefined ? { displayIndex } : {}),
      });
      continue;
    }

    const branchSummaryRow = branchSummaryRowToClientHistory(row);
    if (branchSummaryRow) {
      out.push({
        id,
        ...branchSummaryRow,
        ...(displayIndex !== undefined ? { displayIndex } : {}),
      });
      continue;
    }

    const messageRow = asHistoryMessageRow(row);
    if (!messageRow) continue;
    if (messageRow.role === 'tool' || messageRow.role === 'toolResult') {
      continue;
    }

    if (messageRow.role === 'user' || messageRow.role === 'system') {
      const asyncWakeup = isAsyncHandleWakeup(messageRow.metadata);
      if ((messageRow.metadata as { hiddenFromClient?: boolean } | undefined)?.hiddenFromClient === true
        || isUiSurfaceContinuation(messageRow.metadata) || isAssistanceContinuation(messageRow.metadata) || asyncWakeup) {
        const trigger = messageRow.turnId && assistantTurnIds.has(messageRow.turnId)
          ? taskTriggerFromMetadata(messageRow.metadata)
            ?? opts?.taskUpdateTriggers?.get(messageRow.turnId) : undefined;
        if (trigger) {
          out.push({ id, turnId: messageRow.turnId, role: 'task', kind: 'message',
            content: '', taskTrigger: trigger, timestamp: parseTimestampValue(messageRow.timestamp),
            ...(displayIndex !== undefined ? { displayIndex } : {}) });
          continue;
        }
        if (asyncWakeup && (!messageRow.turnId || assistantTurnIds.has(messageRow.turnId))) {
          const asyncTrigger = asyncHandleTriggerFromRow(messageRow.metadata, messageRow.content ?? '');
          if (asyncTrigger) {
            out.push({ id, ...(messageRow.turnId ? { turnId: messageRow.turnId } : {}), role: 'task', kind: 'message',
              content: '', asyncHandleTrigger: asyncTrigger, timestamp: parseTimestampValue(messageRow.timestamp),
              ...(displayIndex !== undefined ? { displayIndex } : {}) });
          }
        }
        continue;
      }
      const transcriptEntryId = messageRow.role === 'user' ? storedTranscriptEntryId(row) : undefined;
      out.push({
        id,
        ...(transcriptEntryId ? { transcriptEntryId } : {}),
        ...(messageRow.turnId ? { turnId: messageRow.turnId } : {}),
        role: messageRow.role,
        kind: 'message',
        content: messageRow.role === 'user'
          ? stripUserMessageForDisplay(flattenMessageContent(messageRow.content ?? ''))
          : flattenMessageContent(messageRow.content ?? ''),
        ...(messageRow.media?.length ? { media: messageRow.media } : {}),
        ...(sourceContextDisplayMetadata(messageRow.metadata)
          ? { metadata: sourceContextDisplayMetadata(messageRow.metadata) }
          : {}),
        ...(displayIndex !== undefined ? { displayIndex } : {}),
        timestamp: parseTimestampValue(messageRow.timestamp),
      });
      continue;
    }

    const rawContent = rawAssistantContent(messageRow.content, includeToolDetails);
    const transcriptEntryId = storedTranscriptEntryId(row);
    const rawToolCalls = collectMessageToolCalls(
      messageRow.content,
      messageRow.tool_calls,
      messageRow.toolCalls,
    );
    const generatedMediaIds = !includeToolDetails
      ? collectGeneratedMediaIds(rawToolCalls, results)
      : undefined;
    const provenanceMeta = extractProactiveMetadata(messageRow.metadata as Record<string, unknown> | undefined);
    out.push({
      id,
      ...(transcriptEntryId ? { transcriptEntryId } : {}),
      ...(messageRow.stopReason === 'aborted' || messageRow.stopReason === 'error' ? { stopReason: messageRow.stopReason } : {}),
      ...(messageRow.turnId ? { turnId: messageRow.turnId } : {}),
      ...(provenanceMeta ? { startsNewBubble: true, metadata: provenanceMeta } : {}),
      ...(messageRow.turnId && (opts?.startsNewBubbleTurnIds?.has(messageRow.turnId) || uiSurfaceTurnIds.has(messageRow.turnId))
        ? { startsNewBubble: true } : {}),
      role: 'assistant',
      kind: 'message',
      content: sanitizeAssistantOutput(flattenMessageContent(messageRow.content ?? '')),
      ...(messageRow.media?.length ? { media: messageRow.media } : {}),
      ...(rawContent ? { rawContent } : {}),
      ...(generatedMediaIds?.length ? { generatedMediaIds } : {}),
      ...(displayIndex !== undefined ? { displayIndex } : {}),
      timestamp: parseTimestampValue(messageRow.timestamp),
      toolCalls: toolCallsWithResults(
        rawToolCalls,
        results,
        includeToolDetails,
      ),
    });
  }

  return out;
}

export function findToolCallDetailInTranscriptRows(
  rows: TranscriptStoredRow[],
  toolCallId: string,
): ClientToolCallDetail | null {
  const id = toolCallId.trim();
  if (!id) return null;

  let name: string | undefined;
  let result: string | undefined;
  let details: unknown;
  let isError = false;
  let found = false;

  for (const row of rows) {
    const reviewTrace = reviewTraceRowToClientHistory(row);
    if (reviewTrace && reviewTrace.toolCallId === id) {
      found = true;
      name = reviewTrace.toolName;
      if (reviewTrace.event === 'tool_end') {
        result = reviewTrace.resultPreview ?? '';
      }
      isError = Boolean(reviewTrace.isError);
      continue;
    }

    const msg = asHistoryMessageRow(row);
    if (!msg) continue;

    if (msg.role === 'assistant') {
      const calls = collectMessageToolCalls(msg.content, msg.tool_calls, msg.toolCalls);
      const match = calls?.find((call) => call.id === id);
      if (match) {
        found = true;
        name = match.name;
      }
      if (Array.isArray(msg.toolCalls)) {
        for (const item of msg.toolCalls) {
          if (!item || typeof item !== 'object') continue;
          const rec = item as Record<string, unknown>;
          if (rec.id !== id) continue;
          found = true;
          if (typeof rec.name === 'string' && rec.name) name = rec.name;
          if (typeof rec.result === 'string') result = rec.result;
          if (rec.details !== undefined) details = rec.details;
          if (typeof rec.isError === 'boolean') isError = rec.isError;
        }
      }
      continue;
    }

    if (msg.role === 'tool' || msg.role === 'toolResult') {
      const rowCallId = msg.tool_call_id ?? msg.toolCallId;
      if (rowCallId !== id) continue;
      found = true;
      const toolName = (row as { toolName?: unknown }).toolName;
      if (!name && typeof toolName === 'string' && toolName) {
        name = toolName;
      }
      result = flattenMessageContent(msg.content ?? '');
      details = msg.details;
      isError = msg.isError === true;
    }
  }

  if (!found) return null;
  return {
    toolCallId: id,
    name: name ?? 'tool',
    ...(result !== undefined ? { result } : {}),
    ...(details !== undefined ? { details } : {}),
    isError,
  };
}

export function findToolCallDetailInMessages(
  messages: Message[],
  toolCallId: string,
): ClientToolCallDetail | null {
  const id = toolCallId.trim();
  if (!id) return null;

  const results = collectToolResults(messages);
  const res = results.get(id);
  let name: string | undefined;
  let declared = false;

  for (const m of messages) {
    if (m.role !== 'assistant') continue;
    const calls = collectMessageToolCalls(m.content, m.tool_calls);
    const match = calls?.find((call) => call.id === id);
    if (match) {
      declared = true;
      name = match.name;
    }
  }

  if (!declared && !res) return null;
  return {
    toolCallId: id,
    name: name ?? 'tool',
    ...(res ? { result: res.text } : {}),
    ...(res?.details !== undefined ? { details: res.details } : {}),
    isError: Boolean(res?.isError),
  };
}
