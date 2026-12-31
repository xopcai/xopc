import { create } from 'zustand';
import { produce } from 'immer';

import { inheritPartIdentity, partRenderKey } from '@/features/chat/rendering/part-identity';

import type {
  Message,
  MessageAttachment,
  ProgressState,
  ReasoningLevel,
} from '@/features/chat/messages/messages.types';
import { hasPendingAgentRunForChat } from '@/features/chat/messages/message-sender';
import type { TaskPlanState } from '@/features/chat/messages/message-sender';
import {
  assistantTurnVisuallyEquivalent,
  mergeConsecutiveAssistantMessages,
} from '@/features/chat/messages/agent-messages';
import { mergeMissingUserMessagesFromServer } from '@/features/chat/messages/merge-missing-user-messages';
import {
  shouldReplaceOptimisticUserRow,
  userMessagesEquivalent,
} from '@/features/chat/messages/user-message-from-stream';
import { isUiUserMessage } from '@/features/chat/messages/user-round-index';
import { defaultSessionMeta } from '@/features/chat/session/chat-session-defaults';
import { chatRunManager } from '@/features/chat/session/chat-run-manager';
import { appendTextDelta, cloneMessageForRender, hasRenderableAssistantContent } from '@/features/chat/messages/streaming';
import { assistantAnswerContent } from '@/features/chat/messages/assistant-turn-content';
import { attachmentFromDeliverable } from '@/features/chat/attachments/attachment-utils-core';
import { useRightWorkspaceStore } from '@/stores/right-workspace-store';

import { prepareHistoryText } from './history-text';
import { markAppendedText } from '../rendering/text-visibility';
import { compactHistory, pruneIdleHistory } from './history-residency';

/** Per-session chat UI and agent config. @see docs/web/chat-session-semantics.md */
export type SessionHistoryStatus = 'unknown' | 'loading' | 'ready';

export type SessionSnapshotRequest = { messages: Message[] | undefined; completedRunId?: string; recoveringRunId?: string };

export function shouldShowHistoryLoading(status: SessionHistoryStatus | undefined): boolean {
  return status !== 'ready';
}

export type ChatSessionSlice = {
  name: string | null;
  model: string;
  configVersion?: number;
  localDraft?: boolean;
  modelConfigSaving?: boolean;
  thinkingLevel: string;
  reasoningLevel: ReasoningLevel;
  modelSupportsThinking: boolean;
  effectiveWorkspacePath: string;
  workspaceSource: 'execution_environment' | 'project' | 'session_override' | 'agent_default_root' | 'agent_workspace';
  userContextMode: 'enabled' | 'off' | 'temporary';
  interactionMode?: 'default' | 'plan';
  serviceTier?: string;
  historyStatus: SessionHistoryStatus;
  historyStale?: boolean;
  beforeCursor?: string;
  tailPage?: { key: string; cursor: string };
  messages: Message[];
  hasMore: boolean;
  streamingMsg: Message | null;
  progress: ProgressState | null;
  taskPlan: TaskPlanState | null;
  sending: boolean;
  streaming: boolean;
};

type ChatSessionStoreState = {
  focusedConversationId: string | null;
  initLoading: boolean;
  loadingHistory: ReadonlySet<string>;
  shellError: string | null;
  sessions: Record<string, ChatSessionSlice>;
};

type ChatSessionStoreActions = {
  setFocusedConversationId: (key: string | null) => void;
  trimPrefetchedHistory: (key: string) => void;
  setInitLoading: (loading: boolean) => void;
  setLoadingMore: (key: string, loading: boolean) => void;
  setShellError: (error: string | null) => void;
  setSessionHistoryStatus: (conversationId: string, status: SessionHistoryStatus) => void;
  markSessionHistoryStale: (conversationId: string) => void;
  markNonFocusedSessionsStale: () => void;
  patchSessionMeta: (
    conversationId: string,
    partial: Partial<
      Pick<
        ChatSessionSlice,
        | 'name'
        | 'model'
        | 'configVersion'
        | 'localDraft'
        | 'modelConfigSaving'
        | 'thinkingLevel'
        | 'reasoningLevel'
        | 'modelSupportsThinking'
        | 'effectiveWorkspacePath'
        | 'workspaceSource'
        | 'userContextMode'
        | 'interactionMode'
        | 'serviceTier'
      >
    >,
  ) => void;
  initSessionSnapshot: (conversationId: string, snapshot: ChatSessionSlice) => void;
  setCommittedSnapshot: (
    conversationId: string,
    data: { messages: Message[]; hasMore: boolean; name?: string | null },
  ) => void;
  updateSessionMessages: (
    conversationId: string,
    updater: (prev: Message[]) => Message[],
  ) => void;
  finalizeStreamingTurn: (conversationId: string, message: Message) => void;
  completeProgressiveRender: (conversationId: string, renderKey: string) => void;
  clearStreamingState: (conversationId: string, options?: { preservePendingResponse?: boolean }) => void;
  clearSession: (conversationId: string) => void;
  getSessionSnapshot: (conversationId: string) => ChatSessionSlice | undefined;
  seedSessionIfEmpty: (
    conversationId: string,
    messages: Message[],
    sending: boolean,
    streaming: boolean,
    hasMore?: boolean,
  ) => void;
  setSessionFlags: (
    conversationId: string,
    partial: Partial<Pick<ChatSessionSlice, 'sending' | 'streaming'>>,
  ) => void;
  setSessionProgress: (conversationId: string, progress: ProgressState | null) => void;
  setPendingResponseStatus: (conversationId: string, status: 'sending' | 'waiting') => void;
  setSessionTaskPlan: (conversationId: string, taskPlan: TaskPlanState) => void;
  appendStreamingText: (key: string, delta: string, segmentId?: string, offset?: number, reconcileHydratedSegment?: boolean) => void;
  mutateSessionStreaming: (
    conversationId: string,
    mutator: (msg: Message) => void,
    timestamp?: number,
  ) => void;
  appendAttachmentToCurrentAssistant: (
    conversationId: string,
    attachment: MessageAttachment,
    target?: { messageId?: string; attachTo?: 'last_assistant' },
  ) => void;
  applyHydratedTail: (
    conversationId: string,
    messagesWithoutTail: Message[],
    tail: Message | null,
  ) => void;
  compactHistoryAtBottom: (key: string) => void;
  prependHistoryMessages: (conversationId: string, older: Message[], hasMore: boolean, beforeCursor?: string) => void;
  appendUserMessageIfMissing: (conversationId: string, message: Message) => void;
  mergeCommittedFromServer: (
    conversationId: string,
    serverMessages: Message[],
    hasMore?: boolean,
    completedRunId?: string,
    recoveringRunId?: string,
    beforeCursor?: string,
  ) => void;
};

const IDLE_STREAM: Pick<
  ChatSessionSlice,
  'streamingMsg' | 'progress' | 'taskPlan' | 'sending' | 'streaming'
> = {
  streamingMsg: null,
  progress: null,
  taskPlan: null,
  sending: false,
  streaming: false,
};

function createEmptySessionSlice(historyStatus: SessionHistoryStatus): ChatSessionSlice {
  return {
    ...defaultSessionMeta(),
    historyStatus,
    messages: [],
    hasMore: false,
    ...IDLE_STREAM,
  };
}

let nextMessageRenderKey = 0;

function cloneSessionMessage(message: Message): Message {
  const next = cloneMessageForRender(message);
  next.renderKey ??= `chat-row:${++nextMessageRenderKey}`;
  return next;
}

function cloneMessages(messages: Message[]): Message[] {
  return messages.map(cloneSessionMessage);
}

function cloneHistoryPage(messages: Message[]) {
  const page = cloneMessages(messages);
  page.forEach(prepareHistoryText);
  return page;
}

function messagesEqualForRender(left: Message, right: Message): boolean {
  if (left === right) return true;
  if (left.role !== right.role || left.timestamp !== right.timestamp) return false;
  if (right.renderKey !== undefined && left.renderKey !== right.renderKey) return false;
  // Server snapshots do not carry the client-only row identity.
  return JSON.stringify({ ...left, renderKey: undefined }) === JSON.stringify({ ...right, renderKey: undefined });
}

function preserveLocalUserDisplayPayload(existing: Message, incoming: Message): Message {
  if (existing.turnId && incoming.turnId && existing.turnId !== incoming.turnId) return incoming;
  if (!userMessagesEquivalent(existing, incoming) && !shouldReplaceOptimisticUserRow(existing, incoming)) return incoming;
  const attachments = incoming.attachments?.length ? incoming.attachments : existing.attachments;
  const contextRefs = incoming.contextRefs?.length ? incoming.contextRefs : existing.contextRefs;
  const userTurnDocument = incoming.userTurnDocument ?? existing.userTurnDocument;
  return { ...incoming, attachments, contextRefs, userTurnDocument,
    renderKey: existing.renderKey, clientSubmissionId: existing.clientSubmissionId };
}

function samePersistedRow(existing: Message, incoming: Message): boolean {
  if (existing.role !== incoming.role) return false;
  if (existing.transcriptEntryId && incoming.transcriptEntryId) return existing.transcriptEntryId === incoming.transcriptEntryId;
  if (existing.clientMessageId || incoming.clientMessageId) return existing.clientMessageId === incoming.clientMessageId;
  if (existing.turnId && incoming.turnId) {
    return existing.turnId === incoming.turnId && existing.startsNewBubble === incoming.startsNewBubble;
  }
  return existing.timestamp !== undefined && existing.timestamp === incoming.timestamp;
}

/** Keep row identities stable when a background history refresh returns unchanged data. */
function reconcileMessages(current: Message[], incoming: Message[]): Message[] {
  let changed = current.length !== incoming.length;
  let cursor = 0;
  const byClientId = new Map(current.flatMap((message, index) => message.clientMessageId
    ? [[message.clientMessageId, index] as const] : []));
  const next = incoming.map((incomingMessage, index) => {
    const identified = incomingMessage.clientMessageId ? byClientId.get(incomingMessage.clientMessageId) : undefined;
    // Start at the unconsumed suffix. findIndex rescans the entire prefix on every row.
    let matchIndex = identified ?? cursor;
    if (identified === undefined) {
      while (matchIndex < current.length && !samePersistedRow(current[matchIndex], incomingMessage)) matchIndex++;
      if (matchIndex === current.length) matchIndex = -1;
    }
    if (matchIndex >= 0 && current[matchIndex] === incomingMessage) {
      cursor = Math.max(cursor, matchIndex + 1);
      if (matchIndex !== index) changed = true;
      return incomingMessage;
    }
    const atIndex = index >= cursor ? current[index] : undefined;
    const equivalentAtIndex = matchIndex < 0 && atIndex && (
      shouldReplaceOptimisticUserRow(atIndex, incomingMessage)
      || ((!atIndex.turnId || !incomingMessage.turnId || atIndex.turnId === incomingMessage.turnId)
        && assistantTurnVisuallyEquivalent(atIndex, incomingMessage))
    );
    const existingIndex = matchIndex >= 0 ? matchIndex : equivalentAtIndex ? index : -1;
    const existing = current[existingIndex];
    if (existing) cursor = Math.max(cursor, existingIndex + 1);
    const message = existing && isUiUserMessage(existing.role) && isUiUserMessage(incomingMessage.role)
      ? preserveLocalUserDisplayPayload(existing, incomingMessage)
      : incomingMessage;
    if (existing && messagesEqualForRender(existing, message)) {
      if (existingIndex !== index) changed = true;
      return existing;
    }
    changed = true;
    const nextMessage = cloneSessionMessage(message);
    if (message.fromHistory) prepareHistoryText(nextMessage);
    if (
      existing?.renderKey
      && existing.role === message.role
      && (
        samePersistedRow(existing, message)
        || (message.role === 'assistant' && assistantTurnVisuallyEquivalent(existing, message))
      )
    ) {
      nextMessage.renderKey = existing.renderKey;
      const finalText = (row: Message) => assistantAnswerContent(row.content)
        .flatMap(part => part.type === 'text' ? [part.text] : []).join('\n\n');
      const sameCompletedAnswer = existing.runStatus && message.fromHistory && samePersistedRow(existing, message)
        && (!existing.outcome || !message.outcome || existing.outcome.runId === message.outcome.runId)
        && Boolean(finalText(existing)) && finalText(existing) === finalText(message);
      if ((existing.beforeSteer && message.beforeSteer) || sameCompletedAnswer || assistantTurnVisuallyEquivalent(existing, message)) {
        nextMessage.startedAt = existing.startedAt ?? (existing.completedAt != null ? existing.timestamp : undefined)
          ?? nextMessage.startedAt;
        nextMessage.completedAt ??= existing.completedAt;
        if (!nextMessage.outcome || nextMessage.outcome.status === existing.outcome?.status) {
          nextMessage.runStatus ??= existing.runStatus;
        }
      }
      const matchedParts = new Set<Message['content'][number]>();
      nextMessage.content.forEach((part, partIndex) => {
        const prior = part.type === 'text' && part.hydrated
          ? existing.content.find(candidate => candidate.type === 'text' && candidate.text === part.text && !matchedParts.has(candidate))
          : part.type === 'tool_use'
            ? existing.content.find(candidate => candidate.type === 'tool_use'
              && (candidate.toolCallId ?? candidate.id) === (part.toolCallId ?? part.id))
            : existing.content[partIndex];
        if (!prior || prior.type !== part.type) return;
        matchedParts.add(prior);
        if (part.type === 'text' && prior.type === 'text' && part.hydrated && prior.segmentId) {
          part.segmentId = prior.segmentId;
          delete part.hydrated;
        }
        if (part.type === 'text' && prior.type === 'text'
          && prior.segmentId && part.segmentId && prior.segmentId !== part.segmentId) return;
        if (part.type === 'tool_use' && prior.type === 'tool_use'
          && (prior.toolCallId ?? prior.id) !== (part.toolCallId ?? part.id)) return;
        inheritPartIdentity(prior, part);
        if (JSON.stringify(prior) === JSON.stringify(part)) nextMessage.content[partIndex] = prior;
      });
    }
    return nextMessage;
  });
  return changed ? next : current;
}

function preservePendingSteers(current: Message[], incoming: Message[]): Message[] {
  const serverIds = new Set(incoming.map(message => message.clientMessageId));
  const steers = current.filter(message => message.pendingSteer && !serverIds.has(message.clientMessageId));
  return steers.length ? [...incoming, ...steers] : incoming;
}

function preserveOptimisticMessages(current: Message[], incoming: Message[]): Message[] {
  const pending = current.filter((message) => isUiUserMessage(message.role) && message.deliveryStatus);
  if (pending.length === 0) return preservePendingSteers(current, incoming);
  const knownLocalUserCount = current.filter(
    (message) => isUiUserMessage(message.role) && !message.deliveryStatus && !message.pendingSteer,
  ).length;
  const unmatchedServerUsers = incoming
    .filter((message) => isUiUserMessage(message.role))
    .slice(knownLocalUserCount);
  const missing = pending.filter((message) => {
    const matchIndex = unmatchedServerUsers.findIndex(
      (serverMessage) => shouldReplaceOptimisticUserRow(message, serverMessage),
    );
    if (matchIndex < 0) return true;
    unmatchedServerUsers.splice(matchIndex, 1);
    return false;
  });
  return preservePendingSteers(current, missing.length ? [...incoming, ...missing] : incoming);
}

export function findHistoryPageStart(current: Message[], incoming: Message[]): number {
  const first = incoming[0];
  return first ? current.findIndex(message => samePersistedRow(message, first)) : -1;
}

/** A tail-page refresh must not evict older pages already displayed in this session. */
function retainLoadedHistory(current: Message[], incoming: Message[], hasMore: boolean): Message[] {
  const start = hasMore ? findHistoryPageStart(current, incoming) : -1;
  return start > 0 ? [...current.slice(0, start), ...incoming] : incoming;
}

function appendFinalAssistantMessage(current: Message[], message: Message): Message[] {
  const last = current[current.length - 1];
  const finalMessage = last?.role === 'assistant' ? cloneMessageForRender(message) : cloneSessionMessage(message);
  prepareHistoryText(finalMessage);
  if (last?.role !== 'assistant') {
    return [...current, finalMessage];
  }
  const mergedTail = mergeConsecutiveAssistantMessages([last, finalMessage]);
  return [...current.slice(0, -1), ...mergedTail];
}

function appendDeliveredSteer(current: ChatSessionSlice, message: Message): ChatSessionSlice {
  const existing = current.messages.find(row => row.clientMessageId === message.clientMessageId);
  if (existing && !existing.pendingSteer) return current;
  const boundary = current.messages.findLastIndex(row => !row.pendingSteer) + 1;
  const prefix = current.messages.slice(0, boundary);
  const bubble = current.streamingMsg;
  const messages = bubble && (hasRenderableAssistantContent(bubble) || bubble.attachments?.length)
    ? appendFinalAssistantMessage(prefix, { ...bubble, beforeSteer: true, completedAt: Date.now() })
    : prefix;
  const previous = messages.at(-1);
  if (previous?.role === 'assistant' && previous.turnId === message.turnId && !previous.beforeSteer) {
    messages[messages.length - 1] = { ...previous, beforeSteer: true };
  }
  return {
    ...current,
    messages: [...messages, cloneSessionMessage(existing ? preserveLocalUserDisplayPayload(existing, message) : message),
      ...current.messages.slice(boundary).filter(row => row.clientMessageId !== message.clientMessageId)],
    streamingMsg: {
      role: 'assistant',
      turnId: message.turnId,
      content: [],
      timestamp: message.timestamp,
      textSurface: bubble?.textSurface,
      renderKey: `assistant-stream:${++nextMessageRenderKey}`,
    },
  };
}

function attachmentKey(att: MessageAttachment): string {
  const uri = att.uri?.trim();
  if (uri) return `uri:${uri}`;
  if (att.id) return `id:${att.id}`;
  return `name:${att.name ?? 'file'}|${att.mimeType ?? ''}`;
}

function appendAttachmentDeduped(
  attachments: MessageAttachment[] | undefined,
  attachment: MessageAttachment,
): MessageAttachment[] {
  const next = [...(attachments ?? [])];
  const key = attachmentKey(attachment);
  if (!next.some((att) => attachmentKey(att) === key)) {
    next.push({ ...attachment });
  }
  return next;
}

function cloneSlice(slice: ChatSessionSlice, previous?: Message[]): ChatSessionSlice {
  return {
    name: slice.name,
    model: slice.model,
    configVersion: slice.configVersion,
    modelConfigSaving: slice.modelConfigSaving,
    thinkingLevel: slice.thinkingLevel,
    reasoningLevel: slice.reasoningLevel,
    modelSupportsThinking: slice.modelSupportsThinking,
    effectiveWorkspacePath: slice.effectiveWorkspacePath,
    workspaceSource: slice.workspaceSource,
    userContextMode: slice.userContextMode,
    interactionMode: slice.interactionMode,
    serviceTier: slice.serviceTier,
    historyStatus: slice.historyStatus,
    historyStale: slice.historyStale,
    localDraft: slice.localDraft,
    beforeCursor: slice.beforeCursor,
    tailPage: slice.tailPage && { ...slice.tailPage },
    messages: slice.messages.map((row, index) => row === previous?.[index] ? row : cloneSessionMessage(row)),
    hasMore: slice.hasMore,
    streamingMsg: slice.streamingMsg ? cloneSessionMessage(slice.streamingMsg) : null,
    progress: slice.progress,
    taskPlan: slice.taskPlan
      ? { ...slice.taskPlan, items: slice.taskPlan.items.map((item) => ({ ...item })) }
      : null,
    sending: slice.sending,
    streaming: slice.streaming,
  };
}

function normalizeKey(conversationId: string): string {
  return String(conversationId ?? '').trim();
}

function metaFrom(current: ChatSessionSlice | undefined): Pick<
  ChatSessionSlice,
  | 'name'
  | 'model'
        | 'configVersion'
        | 'modelConfigSaving'
  | 'thinkingLevel'
  | 'reasoningLevel'
  | 'modelSupportsThinking'
  | 'effectiveWorkspacePath'
  | 'workspaceSource'
  | 'userContextMode'
  | 'interactionMode'
  | 'serviceTier'
> {
  if (!current) return defaultSessionMeta();
  return {
    name: current.name,
    model: current.model,
    configVersion: current.configVersion,
    modelConfigSaving: current.modelConfigSaving,
    thinkingLevel: current.thinkingLevel,
    reasoningLevel: current.reasoningLevel,
    modelSupportsThinking: current.modelSupportsThinking,
    effectiveWorkspacePath: current.effectiveWorkspacePath,
    workspaceSource: current.workspaceSource,
    userContextMode: current.userContextMode,
    interactionMode: current.interactionMode,
    serviceTier: current.serviceTier,
  };
}

export const useChatSessionStore = create<ChatSessionStoreState & ChatSessionStoreActions>(
  (set, get) => ({
    focusedConversationId: null,
    initLoading: true,
    loadingHistory: new Set<string>(),
    shellError: null,
    sessions: {},

    setFocusedConversationId: (key) => set(state => ({
      focusedConversationId: key,
      sessions: pruneIdleHistory(state.sessions, state.focusedConversationId, key, isSessionAgentRunActive),
    })),
    trimPrefetchedHistory: key => set(state => {
      if (state.focusedConversationId === key || state.sessions[key]?.historyStatus !== 'ready') return state;
      const sessions = pruneIdleHistory(state.sessions, key, state.focusedConversationId, isSessionAgentRunActive);
      return sessions === state.sessions ? state : { sessions };
    }),
    compactHistoryAtBottom: key => set(state => {
      const slice = state.sessions[key];
      if (!slice || state.loadingHistory.has(key) || isSessionAgentRunActive(key)) return state;
      const next = compactHistory(key, slice);
      return next === slice ? state : { sessions: { ...state.sessions, [key]: next } };
    }),
    setInitLoading: (loading) => set({ initLoading: loading }),
    setLoadingMore: (key, loading) => set(state => {
      if (state.loadingHistory.has(key) === loading) return state;
      const loadingHistory = new Set(state.loadingHistory);
      if (loading) loadingHistory.add(key);
      else loadingHistory.delete(key);
      return { loadingHistory };
    }),
    setShellError: (error) => set({ shellError: error }),

    setSessionHistoryStatus: (conversationId, historyStatus) => {
      const key = normalizeKey(conversationId);
      if (!key) return;
      set((state) => {
        const current = state.sessions[key];
        if (current?.historyStatus === historyStatus) return state;
        const base = current ?? createEmptySessionSlice('unknown');
        return {
          sessions: {
            ...state.sessions,
            [key]: { ...base, historyStatus },
          },
        };
      });
    },

    markSessionHistoryStale: (conversationId) => {
      const key = normalizeKey(conversationId);
      if (!key) return;
      set((state) => {
        const current = state.sessions[key];
        if (!current || current.historyStatus !== 'ready' || current.historyStale) return state;
        return {
          sessions: {
            ...state.sessions,
            [key]: { ...current, historyStale: true },
          },
        };
      });
    },

    markNonFocusedSessionsStale: () => {
      set((state) => {
        let changed = false;
        const nextSessions: Record<string, ChatSessionSlice> = { ...state.sessions };
        for (const [key, slice] of Object.entries(state.sessions)) {
          if (key === state.focusedConversationId || slice.historyStatus !== 'ready' || slice.historyStale) continue;
          nextSessions[key] = { ...slice, historyStale: true };
          changed = true;
        }
        return changed ? { sessions: nextSessions } : state;
      });
    },

    patchSessionMeta: (conversationId, partial) => {
      const key = normalizeKey(conversationId);
      if (!key) return;
      set((state) => {
        const current = state.sessions[key];
        if (current && Object.entries(partial).every(([field, value]) => current[field as keyof ChatSessionSlice] === value)) return state;
        const base = current ?? createEmptySessionSlice('unknown');
        return {
          sessions: {
            ...state.sessions,
            [key]: { ...base, ...partial },
          },
        };
      });
    },

    initSessionSnapshot: (conversationId, snapshot) => {
      const key = normalizeKey(conversationId);
      if (!key) return;
      set((state) => ({
        sessions: { ...state.sessions, [key]: cloneSlice(snapshot, state.sessions[key]?.messages) },
      }));
    },

    setCommittedSnapshot: (conversationId, data) => {
      const key = normalizeKey(conversationId);
      if (!key) return;
      set((state) => {
        const current = state.sessions[key];
        const hasMore = data.hasMore;
        const meta = metaFrom(current);
        if (data.name !== undefined) {
          meta.name = data.name;
        }
        if (!current) {
          const messages = cloneMessages(data.messages);
          return {
            sessions: {
              ...state.sessions,
              [key]: { ...meta, historyStatus: 'ready', historyStale: false, messages, hasMore, ...IDLE_STREAM },
            },
          };
        }
        if (isSessionSliceLive(current)) {
          const known = new Set(current.messages.map(message => message.taskResultDelivery?.deliveryId));
          const deliveries = data.messages.filter(message => message.taskResultDelivery
            && !known.has(message.taskResultDelivery.deliveryId));
          return {
            sessions: {
              ...state.sessions,
              [key]: { ...current, ...meta, messages: [...current.messages, ...cloneMessages(deliveries)],
                historyStatus: 'ready', hasMore },
            },
          };
        }
        const messages = reconcileMessages(current.messages, data.messages);
        return {
          sessions: {
            ...state.sessions,
            [key]: { ...current, ...meta, historyStatus: 'ready', historyStale: false, messages, hasMore, beforeCursor: undefined, tailPage: undefined, ...IDLE_STREAM },
          },
        };
      });
      // Living Page sync: refresh any open RightWorkspace report tab when a newer task revision arrives.
      const workspace = useRightWorkspaceStore.getState();
      for (const message of data.messages) {
        const delivery = message.taskResultDelivery;
        if (!delivery) continue;
        for (const item of delivery.outcome.deliverables) {
          if (item.availability === 'available' && item.sourceFileId?.startsWith('personal-report:') && item.uri) {
            workspace.syncDeliverableAttachment(
              key,
              { ...attachmentFromDeliverable(item), taskId: delivery.taskId },
              delivery.resultRevision,
            );
          }
        }
      }
    },

    updateSessionMessages: (conversationId, updater) => {
      const key = normalizeKey(conversationId);
      if (!key) return;
      set((state) => {
        const current = state.sessions[key];
        if (!current) return state;
        return {
          sessions: {
            ...state.sessions,
            [key]: { ...current, messages: reconcileMessages(current.messages, updater(current.messages)) },
          },
        };
      });
    },

    finalizeStreamingTurn: (conversationId, message) => {
      const key = normalizeKey(conversationId);
      if (!key) return;
      set((state) => {
        const current = state.sessions[key];
        const meta = metaFrom(current);
        const hasMore = current?.hasMore ?? false;
        return {
          sessions: {
            ...state.sessions,
            [key]: {
              ...meta,
              historyStatus: 'ready',
              messages: appendFinalAssistantMessage(current?.messages.filter(row => !row.pendingSteer) ?? [], message),
              beforeCursor: current?.beforeCursor,
              tailPage: current?.tailPage,
              hasMore,
              ...IDLE_STREAM,
            },
          },
        };
      });
    },

    completeProgressiveRender: (conversationId, renderKey) => {
      const key = normalizeKey(conversationId);
      if (!key || !renderKey) return;
      set((state) => {
        const current = state.sessions[key];
        if (!current) return state;
        let changed = false;
        const clearHint = (message: Message): Message => {
          if (message.renderKey !== renderKey || !message.progressiveRender) return message;
          changed = true;
          const next = { ...message };
          delete next.progressiveRender;
          return next;
        };
        const messages = current.messages.map(clearHint);
        const streamingMsg = current.streamingMsg ? clearHint(current.streamingMsg) : null;
        if (!changed) return state;
        return {
          sessions: {
            ...state.sessions,
            [key]: { ...current, messages, streamingMsg },
          },
        };
      });
    },

    clearStreamingState: (conversationId, options) => {
      const key = normalizeKey(conversationId);
      if (!key) return;
      set((state) => {
        const current = state.sessions[key];
        if (!current) return state;
        if (options?.preservePendingResponse && current.streamingMsg?.pendingResponseStatus) return state;
        const messages = current.messages.some(row => row.pendingSteer)
          ? current.messages.filter(row => !row.pendingSteer)
          : current.messages;
        return {
          sessions: {
            ...state.sessions,
            [key]: { ...current, messages, ...IDLE_STREAM },
          },
        };
      });
    },

    clearSession: (conversationId) => {
      const key = normalizeKey(conversationId);
      if (!key) return;
      set((state) => {
        if (!(key in state.sessions)) return state;
        const { [key]: _removed, ...rest } = state.sessions;
        return { sessions: rest };
      });
    },

    getSessionSnapshot: (conversationId) => {
      const key = normalizeKey(conversationId);
      if (!key) return undefined;
      const slice = get().sessions[key];
      return slice ? cloneSlice(slice) : undefined;
    },

    seedSessionIfEmpty: (conversationId, messages, sending, streaming, hasMore = false) => {
      const key = normalizeKey(conversationId);
      if (!key || get().sessions[key]) return;
      get().initSessionSnapshot(key, {
        ...defaultSessionMeta(),
        historyStatus: 'ready',
        messages,
        hasMore,
        streamingMsg: null,
        progress: null,
        taskPlan: null,
        sending,
        streaming,
      });
    },

    setSessionFlags: (conversationId, partial) => {
      const key = normalizeKey(conversationId);
      if (!key) return;
      set((state) => {
        const current = state.sessions[key];
        if (!current || ((partial.sending === undefined || partial.sending === current.sending)
          && (partial.streaming === undefined || partial.streaming === current.streaming))) return state;
        return {
          sessions: {
            ...state.sessions,
            [key]: {
              ...current,
              ...(partial.sending !== undefined ? { sending: partial.sending } : {}),
              ...(partial.streaming !== undefined ? { streaming: partial.streaming } : {}),
            },
          },
        };
      });
    },

    setSessionProgress: (conversationId, progress) => {
      const key = normalizeKey(conversationId);
      if (!key) return;
      set((state) => {
        const current = state.sessions[key];
        if (!current) return state;
        return {
          sessions: {
            ...state.sessions,
            [key]: { ...current, progress },
          },
        };
      });
    },

    setPendingResponseStatus: (conversationId, status) => {
      const key = normalizeKey(conversationId);
      if (!key) return;
      set((state) => {
        const current = state.sessions[key];
        if (!current?.streamingMsg || current.streamingMsg.content.length > 0 || current.streaming) return state;
        return {
          sessions: {
            ...state.sessions,
            [key]: { ...current, streamingMsg: { ...current.streamingMsg, pendingResponseStatus: status } },
          },
        };
      });
    },

    setSessionTaskPlan: (conversationId, taskPlan) => {
      const key = normalizeKey(conversationId);
      if (!key) return;
      set((state) => {
        const current = state.sessions[key];
        if (!current || taskPlan.revision <= (current.taskPlan?.revision ?? 0)) return state;
        return {
          sessions: {
            ...state.sessions,
            [key]: {
              ...current,
              taskPlan: {
                ...taskPlan,
                items: taskPlan.items.map((item) => ({ ...item })),
              },
            },
          },
        };
      });
    },

    appendStreamingText: (conversationId, delta, segmentId, offset, reconcileHydratedSegment) => {
      const key = normalizeKey(conversationId);
      const state = get();
      const current = state.sessions[key];
      const bubble = current?.streamingMsg;
      const last = bubble?.content.at(-1);
      if (!current?.streaming || !bubble?.progressiveRender || bubble.fromHistory || bubble.runStatus
        || bubble.pendingResponseStatus || last?.type !== 'text' || last.segmentId !== segmentId) {
        state.mutateSessionStreaming(key, msg => {
          appendTextDelta(msg.content, delta, segmentId, { offset, reconcileHydratedSegment });
        });
        return;
      }
      // A continuation can only touch the final text block. Keep every previous part immutable.
      const part = { ...last };
      const content = bubble.content.slice();
      content[content.length - 1] = part;
      appendTextDelta(content, delta, segmentId, { offset });
      if (last.text === part.text) return;
      markAppendedText(last, part);
      inheritPartIdentity(last, part);
      const streamingMsg = { ...bubble, content };
      set({ sessions: { ...state.sessions, [key]: { ...current, streamingMsg } } });
    },

    mutateSessionStreaming: (conversationId, mutator, timestamp = Date.now()) => {
      const key = normalizeKey(conversationId);
      if (!key) return;
      set((state) => {
        const current = state.sessions[key];
        if (!current) return state;
        const base = current.streamingMsg ?? { role: 'assistant' as const, content: [], timestamp };
        const shell = produce(base, draft => {
          delete draft.fromHistory;
          delete draft.runStatus;
          draft.renderKey ??= `assistant-stream:${key}:${++nextMessageRenderKey}`;
          draft.progressiveRender = true;
          delete draft.pendingResponseStatus;
          mutator(draft);
        });
        if (shell === current.streamingMsg && current.streaming) return state;
        shell.content.forEach((part, index) => {
          const previous = base.content[index];
          if (previous?.type === part.type) inheritPartIdentity(previous, part);
          else partRenderKey(part);
        });
        return {
          sessions: {
            ...state.sessions,
            [key]: {
              ...current,
              streamingMsg: shell,
              streaming: true,
            },
          },
        };
      });
    },

    appendAttachmentToCurrentAssistant: (conversationId, attachment, _target) => {
      const key = normalizeKey(conversationId);
      if (!key) return;
      set((state) => {
        const current = state.sessions[key];
        if (!current) return state;

        if (current.streamingMsg?.role === 'assistant') {
          const streamingMsg = { ...current.streamingMsg,
            attachments: appendAttachmentDeduped(current.streamingMsg.attachments, attachment) };
          return {
            sessions: {
              ...state.sessions,
              [key]: { ...current, streamingMsg },
            },
          };
        }

        const messages = [...current.messages];
        for (let i = messages.length - 1; i >= 0; i--) {
          const msg = messages[i];
          if (msg?.role !== 'assistant') continue;
          messages[i] = {
            ...msg,
            attachments: appendAttachmentDeduped(msg.attachments, attachment),
          };
          return {
            sessions: {
              ...state.sessions,
              [key]: { ...current, messages },
            },
          };
        }

        return state;
      });
    },

    applyHydratedTail: (conversationId, messagesWithoutTail, tail) => {
      const key = normalizeKey(conversationId);
      if (!key) return;
      set((state) => {
        const current = state.sessions[key];
        if (!current) return state;
        return {
          sessions: {
            ...state.sessions,
            [key]: {
              ...current,
              messages: reconcileMessages(current.messages, preservePendingSteers(current.messages, messagesWithoutTail)),
              streamingMsg: tail ? cloneMessageForRender(tail) : null,
              streaming: true,
              sending: true,
            },
          },
        };
      });
    },

    appendUserMessageIfMissing: (conversationId, message) => {
      const key = normalizeKey(conversationId);
      if (!key || !isUiUserMessage(message.role)) return;
      set((state) => {
        const current = state.sessions[key];
        const meta = metaFrom(current);
        if (!current) {
          return {
            sessions: {
              ...state.sessions,
              [key]: {
                ...meta,
                historyStatus: 'ready',
                messages: cloneMessages([message]),
                hasMore: false,
                ...IDLE_STREAM,
              },
            },
          };
        }
        if (message.clientMessageId) {
          const next = appendDeliveredSteer(current, message);
          return next === current ? state : { sessions: { ...state.sessions, [key]: next } };
        }
        const last = current.messages.findLast(message => !message.pendingSteer);
        if (last && shouldReplaceOptimisticUserRow(last, message)) {
          const replacement = preserveLocalUserDisplayPayload(last, message);
          return {
            sessions: {
              ...state.sessions,
              [key]: {
                ...current,
                messages: current.messages.map(row => row === last ? cloneSessionMessage(replacement) : row),
              },
            },
          };
        }
        const hasDup = current.messages.some((m) => userMessagesEquivalent(m, message));
        if (hasDup) return state;
        return {
          sessions: {
            ...state.sessions,
            [key]: {
              ...current,
              messages: [...current.messages.filter(row => !row.pendingSteer), cloneSessionMessage(message),
                ...current.messages.filter(row => row.pendingSteer)],
            },
          },
        };
      });
    },

    mergeCommittedFromServer: (conversationId, serverMessages, hasMore, completedRunId, recoveringRunId, beforeCursor) => {
      const key = normalizeKey(conversationId);
      if (!key) return;
      set((state) => {
        const current = state.sessions[key];
        const meta = metaFrom(current);
        const nextHasMore = hasMore ?? current?.hasMore ?? false;
        // Only bookmark a complete turn. A leading assistant can merge with an older page.
        const bookmark = (row?: Message) => nextHasMore && beforeCursor && row?.role === 'user' && row.renderKey
          ? { key: row.renderKey, cursor: beforeCursor } : undefined;
        if (!current) {
          const messages = cloneHistoryPage(serverMessages);
          return {
            sessions: {
              ...state.sessions,
              [key]: {
                ...meta,
                historyStatus: 'ready',
                historyStale: false,
                messages, beforeCursor, tailPage: bookmark(messages[0]),
                hasMore: nextHasMore,
                ...IDLE_STREAM,
              },
            },
          };
        }
        const retained = retainLoadedHistory(current.messages, serverMessages, nextHasMore);
        const mergedHasMore = retained !== serverMessages ? current.hasMore : nextHasMore;
        const bubble = current.streamingMsg;
        const recoveredIndex = completedRunId && (bubble?.turnId === completedRunId || (bubble && !bubble.turnId))
          ? retained.findLastIndex(message => message.role === 'assistant' && message.turnId === completedRunId) : -1;
        if (!isSessionSliceLive(current) || recoveredIndex >= 0) {
          // Install the durable answer and retire its placeholder in the same store update.
          const recovered = bubble?.renderKey && recoveredIndex >= 0
            ? retained.map((message, index) => index === recoveredIndex ? { ...message, renderKey: bubble.renderKey } : message)
            : retained;
          const messages = reconcileMessages(current.messages, preserveOptimisticMessages(current.messages, recovered));
          return {
            sessions: {
              ...state.sessions,
              [key]: { ...current, ...meta, historyStatus: 'ready', historyStale: false, messages,
                beforeCursor: retained === serverMessages ? beforeCursor : current.beforeCursor,
                tailPage: bookmark(messages[retained.length - serverMessages.length]),
                hasMore: mergedHasMore, ...IDLE_STREAM },
            },
          };
        }
        // The ordered run stream confirms steer delivery after the preceding tool events.
        // A routine REST refresh can see that row before the client has received the boundary.
        const settled = current.messages.some(message => message.pendingSteer)
          ? current.messages.filter(message => !message.pendingSteer) : current.messages;
        const known = new Set(settled.map(message => message.clientMessageId));
        const missedBoundary = recoveringRunId && (!bubble?.turnId || bubble.turnId === recoveringRunId)
          ? retained.findLastIndex(message => message.turnId === recoveringRunId
            && message.clientMessageId && !known.has(message.clientMessageId)) : -1;
        if (missedBoundary >= 0) {
          const prefix = retained.slice(0, missedBoundary + 1);
          return {
            sessions: {
              ...state.sessions,
              [key]: { ...current, ...meta, historyStatus: 'ready', hasMore: mergedHasMore,
                messages: reconcileMessages(current.messages, preservePendingSteers(current.messages, prefix)),
                streamingMsg: null },
            },
          };
        }
        const throughKnownSteers = retained.filter(message => !message.clientMessageId || known.has(message.clientMessageId));
        const recovered = mergeMissingUserMessagesFromServer(
          settled,
          throughKnownSteers,
          current.streamingMsg?.turnId,
        );
        const merged = recovered === settled ? current.messages : preservePendingSteers(current.messages, recovered);
        if (
          merged === current.messages &&
          mergedHasMore === current.hasMore &&
          current.historyStatus === 'ready'
        ) {
          return state;
        }
        return {
          sessions: {
            ...state.sessions,
            [key]: {
              ...current,
              historyStatus: 'ready',
              messages: reconcileMessages(current.messages, merged),
              hasMore: mergedHasMore,
            },
          },
        };
      });
    },

    prependHistoryMessages: (conversationId, older, hasMore, beforeCursor) => {
      const key = normalizeKey(conversationId);
      if (!key) return;
      set((state) => {
        const current = state.sessions[key];
        const meta = metaFrom(current);
        if (!current) {
          return {
            sessions: {
              ...state.sessions,
              [key]: { ...meta, historyStatus: 'ready', messages: cloneHistoryPage(older), hasMore, beforeCursor, ...IDLE_STREAM },
            },
          };
        }
        // Millisecond timestamps can collide across a raw page boundary.
        const ids = new Set<string>();
        for (const row of current.messages) if (row.transcriptEntryId) ids.add(row.transcriptEntryId);
        const prepended = older.filter(m => !m.transcriptEntryId || !ids.has(m.transcriptEntryId));
        // Only the seam can merge. Reconciling older rows against the tail can steal a
        // render key when a user repeats an identical prompt on two different pages.
        const first = current.messages[0];
        const prefix = cloneHistoryPage(prepended);
        if (first) prefix.push(first);
        const merged = mergeConsecutiveAssistantMessages(prefix).concat(current.messages.slice(1));
        return {
          sessions: {
            ...state.sessions,
            [key]: {
              ...current,
              messages: merged,
              hasMore, beforeCursor,
            },
          },
        };
      });
    },
  }),
);

/** True when a slice has an active or resumable in-flight turn. */
export function isSessionSliceLive(slice: ChatSessionSlice | undefined): boolean {
  if (!slice) return false;
  return slice.streaming || slice.sending || Boolean(slice.streamingMsg);
}

/** Imperative snapshot read for run callbacks and resume paths. */
export function getChatSessionSnapshot(conversationId: string): ChatSessionSlice | undefined {
  return useChatSessionStore.getState().getSessionSnapshot(conversationId);
}

/** Committed messages for a session (empty when not loaded). */
export function getSessionMessages(conversationId: string): Message[] {
  return useChatSessionStore.getState().sessions[normalizeKey(conversationId)]?.messages ?? [];
}

/** Sidebar / background run indicator (store slice, realtime run, or pending run id). */
export function isSessionAgentRunActive(conversationId: string): boolean {
  const key = normalizeKey(conversationId);
  if (!key) return false;
  const slice = useChatSessionStore.getState().sessions[key];
  if (isSessionSliceLive(slice)) return true;
  if (chatRunManager.isStreamingFor(key)) return true;
  return hasPendingAgentRunForChat(key);
}
