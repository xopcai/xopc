import type { ClarificationSubmission } from '@xopcai/gateway-contract';
import { readClarificationPresentation } from '@xopcai/gateway-contract';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import type { Attachment } from '@/features/chat/attachments/attachment-utils';
import { showComposerNotification } from '@/features/chat/composer/composer-notifications';
import { MAX_PENDING_FOLLOW_UPS, type PendingFollowUp } from '@/features/chat/follow-up/pending-follow-up.types';
import { normalizeAgentMessages } from '@/features/chat/messages/agent-messages';
import type { Message } from '@/features/chat/messages/messages.types';
import {
  appendTextDelta,
  appendThinkingDelta,
  appendToolStart,
  completeTool,
  finalizeStreamingThinking,
} from '@/features/chat/messages/streaming';
import { userMessageFromStreamPayload } from '@/features/chat/messages/user-message-from-stream';
import { subscribeRealtimeTopic } from '@/features/gateway/gateway-realtime';
import type { ChatMessages, SideChatMessages } from '@/i18n/messages';
import { useGatewayStore } from '@/stores/gateway-store';
import { useSideChatStore } from '@/stores/side-chat-store';

import {
  abortSideChat,
  answerSideChatClarification,
  createSideChat,
  extendSideChat,
  getSideChat,
  getSideChatClientInstanceId,
  getSideChatMessages,
  heartbeatSideChat,
  pauseSideChatQueue,
  promoteSideChat,
  removeSideChatFollowUp,
  resumeSideChatQueue,
  sendSideChatFollowUp,
  sendSideChatInput,
  steerSideChatFollowUp,
  updateSideChatConfig,
  updateSideChatFollowUp,
} from './side-chat-api';
import {
  attachmentNames,
  isConfirmedSideChatExpired,
  isConfirmedSideChatNotFound,
  isRetryableSideChatFailure,
  reconcilePendingUserMessages,
  sideChatErrorMessage,
  userMessageText,
  type SideChatClarifyPrompt,
  type SideChatFailure,
} from './side-chat-helpers';
import { buildSideChatReading, SIDE_CHAT_DRAFT_BYTES, textBytes } from './side-chat-reading';
import type { SideChatTab, SideChatView } from './side-chat.types';

export interface UseSideChatSessionParams {
  sideChatId: string;
  initialRunId?: string;
  onRunIdChange: (id: string, runId?: string) => void;
  parentConversationId?: string;
  visible: boolean;
  chatMessages: ChatMessages;
  sideChatMessages: SideChatMessages;
  setDraftText: (text: string) => void;
  setDraftAttachments: (next: Attachment[]) => void;
}

export interface SubmitSideChatTurnArgs {
  currentText: string;
  sentAttachments: Attachment[];
  wireAttachments: NonNullable<Parameters<typeof sendSideChatInput>[2]>;
  onClearComposer: () => void;
  onRestoreComposer: (restored: { text: string; attachments: Attachment[] }) => void;
}

/**
 * Manages the stateful lifecycle, heartbeat, realtime subscriptions, optimistic
 * user-message reconciliation, and actions for a single side-chat session.
 *
 * Callers should key the hosting component by `sideChatId` so switching tabs
 * remounts cleanly; if `sideChatId` changes without remounting, state and refs
 * are defensively reset to avoid cross-tab leakage.
 */
export function useSideChatSession({
  sideChatId,
  initialRunId,
  onRunIdChange,
  parentConversationId,
  visible,
  chatMessages,
  sideChatMessages,
  setDraftText,
  setDraftAttachments,
}: UseSideChatSessionParams) {
  const [view, setView] = useState<SideChatView | null>(null);
  const [messages, setMessages] = useState<Message[]>(() => useSideChatStore.getState().readings[sideChatId]?.messages ?? []);
  const [ended, setEnded] = useState<SideChatTab['ended']>(() => useSideChatStore.getState().tabs.find((tab) => tab.id === sideChatId)?.ended);
  const [loading, setLoading] = useState(!ended);
  const [connectionLost, setConnectionLost] = useState(false);
  const connectionLostRef = useRef(connectionLost);
  connectionLostRef.current = connectionLost;
  const [connectionError, setConnectionError] = useState<string | null>(null);
  const connectionUnavailable = connectionLost || connectionError !== null;
  const [extending, setExtending] = useState(false);
  const [recreating, setRecreating] = useState(false);
  const [promoting, setPromoting] = useState(false);
  const [promotedConversationId, setPromotedConversationId] = useState(() => (
    useSideChatStore.getState().tabs.find((tab) => tab.id === sideChatId)?.promotedConversationId
  ));
  const [parentMissing, setParentMissing] = useState(false);
  const [notice, setNotice] = useState('');
  const [now, setNow] = useState(Date.now);
  const [clockOffset, setClockOffset] = useState(0);
  const [agentSwitching, setAgentSwitching] = useState(false);

  const activeRef = useRef(true);
  const endedRef = useRef(ended);
  const gatewayIdentity = useRef(useGatewayStore.getState());
  const sameGateway = useCallback(() => gatewayIdentity.current.conversationId === useGatewayStore.getState().conversationId
    && gatewayIdentity.current.baseUrl === useGatewayStore.getState().baseUrl, []);
  const isCurrent = useCallback(() => activeRef.current && sameGateway(), [sameGateway]);
  useEffect(() => { activeRef.current = true; return () => { activeRef.current = false; }; }, []);

  const [running, setRunning] = useState(Boolean(initialRunId));
  const [stopping, setStopping] = useState(false);
  const stoppingRef = useRef(false);
  useEffect(() => {
    if (!running) {
      stoppingRef.current = false;
      setStopping(false);
    }
  }, [running]);

  const [runId, setRunId] = useState<string | undefined>(initialRunId);
  const runIdRef = useRef<string | undefined>(runId);
  runIdRef.current = runId;
  const [error, setError] = useState<string | null>(null);
  const [clarify, setClarify] = useState<SideChatClarifyPrompt | null>(null);
  const [clarifySubmitting, setClarifySubmitting] = useState(false);
  const [clarifyError, setClarifyError] = useState<string | null>(null);
  const [steeringFollowUpId, setSteeringFollowUpId] = useState<string | null>(null);

  const pendingFollowUps = useMemo<PendingFollowUp[]>(
    () => (view?.pendingFollowUps ?? []).map((item) => ({
      id: item.id,
      clientMessageId: item.clientMessageId,
      text: item.content,
      attachments: item.attachments,
      version: item.version,
      delivery: 'next' as const,
      status: item.status,
    })),
    [view?.pendingFollowUps],
  );
  const pendingFollowUpsRef = useRef<PendingFollowUp[]>(pendingFollowUps);
  pendingFollowUpsRef.current = pendingFollowUps;
  const queuePaused = Boolean(view?.queuePaused);

  const mountedSideChatIdRef = useRef(sideChatId);
  const messageRevisionRef = useRef(0);
  const lastViewAt = useRef(0);
  const submittingRef = useRef(false);
  const promotingRef = useRef(false);
  const pendingUserMessagesRef = useRef(new Map<string, Message>());
  const pendingSteerIdsRef = useRef(new Set<string>());

  useEffect(() => {
    if (mountedSideChatIdRef.current === sideChatId) return;
    mountedSideChatIdRef.current = sideChatId;
    const state = useSideChatStore.getState();
    const tab = state.tabs.find((candidate) => candidate.id === sideChatId);
    const nextEnded = tab?.ended;
    endedRef.current = nextEnded;
    lastViewAt.current = 0;
    messageRevisionRef.current += 1;
    pendingUserMessagesRef.current.clear();
    pendingSteerIdsRef.current.clear();
    submittingRef.current = false;
    promotingRef.current = false;
    stoppingRef.current = false;
    setView(null);
    setMessages(state.readings[sideChatId]?.messages ?? []);
    setEnded(nextEnded);
    setLoading(!nextEnded);
    setConnectionLost(false);
    setConnectionError(null);
    setExtending(false);
    setRecreating(false);
    setPromoting(false);
    setPromotedConversationId(tab?.promotedConversationId);
    setParentMissing(false);
    setNotice('');
    setRunning(Boolean(initialRunId));
    setStopping(false);
    setRunId(initialRunId);
    setError(null);
    setClarify(null);
    setClarifySubmitting(false);
    setClarifyError(null);
    setSteeringFollowUpId(null);
  }, [initialRunId, sideChatId]);

  useEffect(() => {
    if (mountedSideChatIdRef.current !== sideChatId) return;
    if (isCurrent() && (messages.length || !loading)) useSideChatStore.getState().rememberMessages(sideChatId, messages);
  }, [messages, loading, sideChatId, isCurrent]);

  const finish = useCallback((reason: NonNullable<SideChatTab['ended']>) => {
    if (!isCurrent() || endedRef.current) return;
    endedRef.current = reason;
    messageRevisionRef.current += 1;
    setEnded(reason);
    setRunning(false);
    setRunId(undefined);
    setClarify(null);
    setView(null);
    setNotice('');
    setError(null);
    setConnectionLost(false);
    setConnectionError(null);
    setLoading(false);
    pendingSteerIdsRef.current.clear();
    setMessages((current) => buildSideChatReading(current).messages);
    useSideChatStore.getState().markEnded(sideChatId, reason);
  }, [isCurrent, sideChatId]);

  const handleFailure = useCallback((cause: unknown) => {
    if (!isCurrent()) return;
    if (promotingRef.current) return;
    const failure = cause as SideChatFailure | null;
    if (isConfirmedSideChatExpired(cause)) {
      finish(failure?.body?.reason === 'waiting' ? 'waiting' : 'idle');
    } else if (isConfirmedSideChatNotFound(cause)) {
      finish('unavailable');
    } else {
      const retryable = isRetryableSideChatFailure(cause);
      setConnectionLost(retryable);
      setConnectionError(retryable ? null : sideChatErrorMessage(cause, sideChatMessages));
    }
    setLoading(false);
  }, [finish, isCurrent, sideChatMessages]);

  const applyView = useCallback((sideChat: SideChatView) => {
    if (!isCurrent() || endedRef.current) return;
    const receivedAt = sideChat.serverNow ? Date.parse(sideChat.serverNow) : 0;
    if (receivedAt && receivedAt < lastViewAt.current) return;
    lastViewAt.current = receivedAt;
    setView(sideChat);
    setConnectionLost(false);
    setConnectionError(null);
    if (sideChat.serverNow) setClockOffset(Date.parse(sideChat.serverNow) - Date.now());
    setNow(Date.now());
    setRunning(sideChat.status !== 'idle');
    setRunId(sideChat.runId);
    runIdRef.current = sideChat.runId;
    useSideChatStore.getState().setTabRunId(sideChatId, sideChat.runId);
    onRunIdChange(sideChatId, sideChat.runId);
    setClarify(sideChat.clarification ?? null);
  }, [isCurrent, onRunIdChange, sideChatId]);

  const reload = useCallback(async () => {
    const revision = messageRevisionRef.current;
    try {
      const [sideChat, wireMessages] = await Promise.all([getSideChat(sideChatId), getSideChatMessages(sideChatId)]);
      if (!isCurrent() || endedRef.current) return;
      if (messageRevisionRef.current === revision) {
        applyView(sideChat);
        setMessages(reconcilePendingUserMessages(
          normalizeAgentMessages(wireMessages),
          pendingUserMessagesRef.current,
          pendingSteerIdsRef.current,
        ));
      }
      setLoading(false);
    } catch (cause) { handleFailure(cause); }
  }, [applyView, handleFailure, isCurrent, sideChatId]);

  useEffect(() => {
    if (ended) return;
    void reload();
    let polling = false;
    const sync = async () => {
      if (polling || endedRef.current) return;
      polling = true;
      const revision = messageRevisionRef.current;
      try {
        if (connectionLostRef.current) {
          await reload();
        } else {
          const sideChat = await heartbeatSideChat(sideChatId);
          if (sideChat && revision === messageRevisionRef.current) applyView(sideChat);
        }
      } catch (cause) { handleFailure(cause); }
      finally { polling = false; }
    };
    const timer = window.setInterval(() => { setNow(Date.now()); void sync(); }, 30_000);
    const resume = () => { if (document.visibilityState !== 'hidden') void reload(); };
    window.addEventListener('online', resume);
    window.addEventListener('pageshow', resume);
    window.addEventListener('gateway-realtime-connected', resume);
    document.addEventListener('visibilitychange', resume);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('online', resume);
      window.removeEventListener('pageshow', resume);
      window.removeEventListener('gateway-realtime-connected', resume);
      document.removeEventListener('visibilitychange', resume);
    };
  }, [ended, reload, applyView, handleFailure, sideChatId]);

  useEffect(() => {
    if (ended || !connectionLost) return;
    let retrying = false;
    const timer = window.setInterval(() => {
      if (retrying || endedRef.current || document.visibilityState === 'hidden') return;
      retrying = true;
      void reload().finally(() => { retrying = false; });
    }, 5_000);
    return () => window.clearInterval(timer);
  }, [connectionLost, ended, reload]);

  useEffect(() => {
    if (ended) return;
    return subscribeRealtimeTopic(`side-chat:${getSideChatClientInstanceId()}:${sideChatId}`, {
      onEvent: (event) => {
        if (event.event === 'expired') {
          finish((event.data as { reason?: string })?.reason === 'waiting' ? 'waiting' : 'idle');
        } else if (event.event === 'updated') {
          const updated = (event.data as { sideChat?: SideChatView } | undefined)?.sideChat;
          if (updated) applyView(updated);
        }
      },
      onGap: () => reload(),
    });
  }, [applyView, ended, finish, reload, sideChatId]);

  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(''), 5000);
    return () => window.clearTimeout(timer);
  }, [notice]);

  const lastReadCount = useRef(0);
  const visibleRef = useRef(visible);
  visibleRef.current = visible;
  const receivedWhileHidden = useRef(false);
  useEffect(() => {
    if (visible) { lastReadCount.current = messages.length; receivedWhileHidden.current = false; }
    useSideChatStore.getState().setTabStatus(sideChatId, {
      waiting: Boolean(clarify),
      disconnected: connectionLost,
      unread: !visible && (receivedWhileHidden.current || messages.length > lastReadCount.current),
    });
  }, [clarify, connectionLost, messages, runId, sideChatId, visible]);

  const mutateAssistant = useCallback((change: (message: Message) => void) => {
    messageRevisionRef.current += 1;
    setMessages((current) => {
      const next = structuredClone(current);
      const pendingSteerIndex = next.findIndex((message) => (
        Boolean(message.clientMessageId && pendingSteerIdsRef.current.has(message.clientMessageId))
      ));
      const end = pendingSteerIndex >= 0 ? pendingSteerIndex : next.length;
      let assistant = end > 0 ? next[end - 1] : undefined;
      if (assistant?.role !== 'assistant') {
        assistant = { role: 'assistant', content: [], timestamp: Date.now() };
        next.splice(end, 0, assistant);
      }
      change(assistant);
      return next;
    });
  }, []);

  useEffect(() => {
    if (!runId || ended) return;
    return subscribeRealtimeTopic(`run:${runId}`, {
      onEvent: (event) => {
        if (!isCurrent() || endedRef.current) return;
        if (!visibleRef.current) receivedWhileHidden.current = true;
        const envelope = event.data as { payload?: Record<string, unknown> } | undefined;
        const payload = envelope?.payload ?? {};
        if (event.event === 'user_message') {
          const rawMessage = payload.message && typeof payload.message === 'object'
            ? payload.message as Record<string, unknown>
            : {};
          const userMsg = userMessageFromStreamPayload({
            ...rawMessage,
            turnId: typeof rawMessage.turnId === 'string' ? rawMessage.turnId : runId,
          });
          if (userMsg) {
            messageRevisionRef.current += 1;
            if (userMsg.clientMessageId) {
              pendingSteerIdsRef.current.delete(userMsg.clientMessageId);
            }
            setMessages((current) => {
              const next = [...current];
              let matchIndex = userMsg.clientMessageId
                ? next.findIndex((msg) => msg.role === 'user' && msg.clientMessageId === userMsg.clientMessageId)
                : -1;
              if (matchIndex >= 0) {
                for (const [id, pending] of pendingUserMessagesRef.current) {
                  if (pending.clientMessageId === userMsg.clientMessageId) {
                    pendingUserMessagesRef.current.delete(id);
                    break;
                  }
                }
              } else {
                const text = userMessageText(userMsg);
                const names = attachmentNames(userMsg);
                const ts = userMsg.timestamp ?? Date.now();
                for (const [id, pending] of pendingUserMessagesRef.current) {
                  if (
                    userMessageText(pending) === text
                    && attachmentNames(pending) === names
                    && Math.abs((pending.timestamp ?? ts) - ts) < 60_000
                  ) {
                    matchIndex = next.findIndex((msg) => msg.renderKey === pending.renderKey);
                    pendingUserMessagesRef.current.delete(id);
                    if (pending.clientMessageId) pendingSteerIdsRef.current.delete(pending.clientMessageId);
                    break;
                  }
                }
              }
              if (matchIndex < 0) {
                const text = userMessageText(userMsg);
                const names = attachmentNames(userMsg);
                const ts = userMsg.timestamp ?? Date.now();
                for (let idx = next.length - 1; idx >= 0; idx -= 1) {
                  const candidate = next[idx];
                  if (candidate.role !== 'user') continue;
                  const sameTurn = Boolean(userMsg.turnId && candidate.turnId === userMsg.turnId);
                  if (
                    userMessageText(candidate) === text
                    && attachmentNames(candidate) === names
                    && (sameTurn || (idx === next.length - 1 && Math.abs((candidate.timestamp ?? ts) - ts) < 60_000))
                  ) {
                    matchIndex = idx;
                  }
                  break;
                }
              }
              if (matchIndex >= 0) {
                const existing = next[matchIndex];
                next[matchIndex] = {
                  ...userMsg,
                  renderKey: existing.renderKey,
                  attachments: userMsg.attachments?.length ? userMsg.attachments : existing.attachments,
                };
                return next;
              }
              const pendingSteerIndex = next.findIndex((msg) => (
                Boolean(msg.clientMessageId && pendingSteerIdsRef.current.has(msg.clientMessageId))
              ));
              if (pendingSteerIndex >= 0) next.splice(pendingSteerIndex, 0, userMsg);
              else next.push(userMsg);
              return next;
            });
          }
        }
        else if (event.event === 'assistant_message_start') mutateAssistant(() => {});
        else if (event.event === 'assistant_delta') mutateAssistant((message) => appendTextDelta(message.content, String(payload.delta ?? ''), String(payload.messageId ?? '')));
        else if (event.event === 'thinking_delta') mutateAssistant((message) => appendThinkingDelta(message.content, String(payload.delta ?? ''), true));
        else if (event.event === 'thinking_end') mutateAssistant((message) => finalizeStreamingThinking(message.content));
        else if (event.event === 'tool_start') mutateAssistant((message) => appendToolStart(message.content, String(payload.toolName ?? 'tool'), payload.args, String(payload.toolCallId ?? ''), Date.now(), payload.activity as never));
        else if (event.event === 'tool_end') mutateAssistant((message) => completeTool(message.content, String(payload.toolName ?? 'tool'), payload.status === 'error', payload.result, String(payload.toolCallId ?? ''), Date.now(), payload.activity as never));
        else if (event.event === 'clarify_request') {
          setClarify({
            ...readClarificationPresentation(payload),
            expiresAt: typeof payload.expiresAt === 'number' ? payload.expiresAt : undefined,
            requestId: String(payload.requestId ?? ''),
            kind: payload.kind === 'approval' ? 'approval' : 'input',
            question: String(payload.question ?? ''),
          });
          setClarifyError(null);
          void reload();
        } else if (event.event === 'error') setError(String(payload.message ?? sideChatMessages.failed));
        else if (event.event === 'run_end') {
          pendingSteerIdsRef.current.clear();
          if (runIdRef.current === runId) {
            setRunning(false);
            setRunId(undefined);
            runIdRef.current = undefined;
            onRunIdChange(sideChatId, undefined);
            setClarify(null);
          }
          void reload();
        }
      },
      onGap: () => reload(),
    });
  }, [ended, isCurrent, mutateAssistant, onRunIdChange, reload, runId, sideChatId, sideChatMessages.failed]);

  const remainingMs = view?.expiresAt ? Date.parse(view.expiresAt) - (now + clockOffset) : Infinity;
  const warning = !ended && !connectionUnavailable && remainingMs <= 5 * 60_000;

  const extend = useCallback(async () => {
    if (extending || endedRef.current) return;
    setExtending(true);
    try {
      const sideChat = await extendSideChat(sideChatId);
      if (!isCurrent() || endedRef.current) return;
      applyView(sideChat);
      setError(null);
      setNotice(sideChatMessages.extended);
    } catch (cause) {
      if (isConfirmedSideChatNotFound(cause) || isConfirmedSideChatExpired(cause)) handleFailure(cause);
      if (!endedRef.current) setError(sideChatMessages.extendFailed);
    } finally { setExtending(false); }
  }, [applyView, extending, handleFailure, isCurrent, sideChatId, sideChatMessages.extendFailed, sideChatMessages.extended]);

  const recreate = useCallback(async () => {
    const parent = parentConversationId ?? useSideChatStore.getState().tabs.find((tab) => tab.id === sideChatId)?.parentConversationId;
    if (!parent || recreating) return;
    setRecreating(true);
    setError(null);
    try {
      const next = await createSideChat(parent, []);
      if (!sameGateway()) return;
      useSideChatStore.getState().replaceTab(sideChatId, { id: next.id, parentConversationId: parent, title: 'Side chat' });
    } catch (cause) {
      if (!isCurrent()) return;
      if ((cause as { body?: { code?: string } }).body?.code === 'PARENT_NOT_FOUND') setParentMissing(true);
      setError(sideChatErrorMessage(cause, sideChatMessages));
    } finally { setRecreating(false); }
  }, [isCurrent, parentConversationId, recreating, sameGateway, sideChatId, sideChatMessages]);

  const submitTurn = useCallback(({
    currentText,
    sentAttachments,
    wireAttachments,
    onClearComposer,
    onRestoreComposer,
  }: SubmitSideChatTurnArgs) => {
    const content = currentText.trim();
    if ((!content && wireAttachments.length === 0) || stoppingRef.current || submittingRef.current || endedRef.current || connectionUnavailable) return;
    if (textBytes(content) > SIDE_CHAT_DRAFT_BYTES) { setError(sideChatMessages.draftTooLong); return; }
    const isSteer = running;
    const sentDraft = {
      text: currentText,
      attachments: [...sentAttachments],
    };
    submittingRef.current = true;
    onClearComposer();
    setError(null);
    messageRevisionRef.current += 1;
    const optimisticId = crypto.randomUUID();
    const optimisticMessage: Message = {
      role: 'user',
      content: content ? [{ type: 'text', text: content }] : [],
      attachments: sentDraft.attachments,
      timestamp: Date.now(),
      renderKey: `side-chat-user:${optimisticId}`,
      ...(isSteer ? { clientMessageId: optimisticId } : {}),
    };
    pendingUserMessagesRef.current.set(optimisticId, optimisticMessage);
    if (isSteer) pendingSteerIdsRef.current.add(optimisticId);
    setMessages((current) => [...current, optimisticMessage]);
    if (!isSteer) setRunning(true);
    const request = isSteer
      ? sendSideChatInput(sideChatId, content, wireAttachments, {
          delivery: 'steer',
          clientMessageId: optimisticId,
        })
      : sendSideChatInput(sideChatId, content, wireAttachments);
    void request
      .then((result) => {
        const nextRunId = typeof result === 'string' ? result : result.runId;
        const effectiveDelivery = typeof result === 'string' ? 'next' : result.delivery;
        if (effectiveDelivery === 'next') {
          pendingSteerIdsRef.current.delete(optimisticId);
        }
        if (!sameGateway() || endedRef.current) return;
        if (nextRunId) useSideChatStore.getState().setTabRunId(sideChatId, nextRunId);
        if (!isCurrent()) return;
        if (isSteer) setClarify(null);
        setRunning(true);
        setRunId(nextRunId);
        runIdRef.current = nextRunId;
        onRunIdChange(sideChatId, nextRunId);
      })
      .catch((cause: unknown) => {
        pendingSteerIdsRef.current.delete(optimisticId);
        if (!sameGateway()) return;
        const state = useSideChatStore.getState();
        if (!isCurrent() && !state.tabs.some((tab) => tab.id === sideChatId)) return;
        const currentDraft = useSideChatStore.getState().drafts[sideChatId] ?? { text: '', attachments: [] };
        const restoredDraft = {
          text: currentDraft.text ? `${sentDraft.text}\n${currentDraft.text}` : sentDraft.text,
          attachments: [...sentDraft.attachments, ...currentDraft.attachments],
        };
        if (isCurrent()) {
          onRestoreComposer(restoredDraft);
        } else {
          setDraftText(restoredDraft.text);
          setDraftAttachments(restoredDraft.attachments);
        }
        pendingUserMessagesRef.current.delete(optimisticId);
        const reading = state.readings[sideChatId];
        if (reading) state.rememberMessages(sideChatId, reading.messages.filter((message) => message.renderKey !== optimisticMessage.renderKey));
        if (!isCurrent()) return;
        setMessages((current) => current.filter((message) => message.renderKey !== optimisticMessage.renderKey));
        if (!isSteer) setRunning(false);
        if (isConfirmedSideChatNotFound(cause) || isConfirmedSideChatExpired(cause)) handleFailure(cause);
        else setError(sideChatErrorMessage(cause, sideChatMessages));
      }).finally(() => { submittingRef.current = false; });
  }, [connectionUnavailable, handleFailure, isCurrent, onRunIdChange, running, sameGateway, setDraftAttachments, setDraftText, sideChatId, sideChatMessages]);

  const queueFollowUp = useCallback(({
    currentText,
    sentAttachments,
    wireAttachments,
    onClearComposer,
    onRestoreComposer,
  }: SubmitSideChatTurnArgs) => {
    const content = currentText.trim();
    if ((!content && wireAttachments.length === 0) || stoppingRef.current || submittingRef.current || endedRef.current || connectionUnavailable) return;
    if (textBytes(content) > SIDE_CHAT_DRAFT_BYTES) { setError(sideChatMessages.draftTooLong); return; }
    if (pendingFollowUpsRef.current.length >= MAX_PENDING_FOLLOW_UPS) {
      showComposerNotification('warning', chatMessages.followUpQueueMaxReached, { max: MAX_PENDING_FOLLOW_UPS });
      return;
    }
    const sentDraft = {
      text: currentText,
      attachments: [...sentAttachments],
    };
    const clientMessageId = crypto.randomUUID();
    submittingRef.current = true;
    onClearComposer();
    setError(null);
    void sendSideChatInput(sideChatId, content, wireAttachments, {
      delivery: 'next',
      clientMessageId,
    })
      .then((result) => {
        if (!sameGateway() || endedRef.current) return;
        if (result.sideChat) {
          applyView(result.sideChat);
        } else if (result.runId && !result.queued) {
          useSideChatStore.getState().setTabRunId(sideChatId, result.runId);
          if (isCurrent()) {
            setRunning(true);
            setRunId(result.runId);
            runIdRef.current = result.runId;
            onRunIdChange(sideChatId, result.runId);
          }
        }
        if (!result.queued && result.runId && isCurrent()) {
          messageRevisionRef.current += 1;
          const optimisticMessage: Message = {
            role: 'user',
            content: content ? [{ type: 'text', text: content }] : [],
            attachments: sentDraft.attachments,
            timestamp: Date.now(),
            renderKey: `side-chat-user:${clientMessageId}`,
            clientMessageId,
          };
          pendingUserMessagesRef.current.set(clientMessageId, optimisticMessage);
          setMessages((current) => (
            current.some((msg) => msg.role === 'user' && msg.clientMessageId === clientMessageId)
              ? current
              : [...current, optimisticMessage]
          ));
        }
      })
      .catch((cause: unknown) => {
        if (!sameGateway()) return;
        const state = useSideChatStore.getState();
        if (!isCurrent() && !state.tabs.some((tab) => tab.id === sideChatId)) return;
        const currentDraft = useSideChatStore.getState().drafts[sideChatId] ?? { text: '', attachments: [] };
        const restoredDraft = {
          text: currentDraft.text ? `${sentDraft.text}\n${currentDraft.text}` : sentDraft.text,
          attachments: [...sentDraft.attachments, ...currentDraft.attachments],
        };
        if (isCurrent()) {
          onRestoreComposer(restoredDraft);
        } else {
          setDraftText(restoredDraft.text);
          setDraftAttachments(restoredDraft.attachments);
        }
        if (!isCurrent()) return;
        if (isConfirmedSideChatNotFound(cause) || isConfirmedSideChatExpired(cause)) handleFailure(cause);
        else setError(sideChatErrorMessage(cause, sideChatMessages));
      })
      .finally(() => { submittingRef.current = false; });
  }, [applyView, chatMessages.followUpQueueMaxReached, connectionUnavailable, handleFailure, isCurrent, onRunIdChange, sameGateway, setDraftAttachments, setDraftText, sideChatId, sideChatMessages]);

  const commitEditFollowUp = useCallback(async (
    inputId: string,
    payload: { text: string; wireAttachments: NonNullable<Parameters<typeof sendSideChatInput>[2]> },
  ): Promise<boolean> => {
    const content = payload.text.trim();
    if ((!content && payload.wireAttachments.length === 0) || endedRef.current || connectionUnavailable) return false;
    if (textBytes(content) > SIDE_CHAT_DRAFT_BYTES) {
      setError(sideChatMessages.draftTooLong);
      return false;
    }
    const row = pendingFollowUpsRef.current.find((item) => item.id === inputId);
    setError(null);
    try {
      const updated = await updateSideChatFollowUp(sideChatId, inputId, {
        version: row?.version,
        content,
        attachments: payload.wireAttachments,
      });
      if (isCurrent() && !endedRef.current) applyView(updated);
      return true;
    } catch (cause) {
      if (!isCurrent()) return false;
      if (isConfirmedSideChatNotFound(cause) || isConfirmedSideChatExpired(cause)) handleFailure(cause);
      else setError(sideChatErrorMessage(cause, sideChatMessages));
      void reload();
      return false;
    }
  }, [applyView, connectionUnavailable, handleFailure, isCurrent, reload, sideChatId, sideChatMessages]);

  const removeFollowUp = useCallback((inputId: string) => {
    if (endedRef.current || connectionUnavailable) return;
    const row = pendingFollowUpsRef.current.find((item) => item.id === inputId);
    if (!row) return;
    setError(null);
    void removeSideChatFollowUp(sideChatId, inputId, row.version)
      .then((updated) => {
        if (isCurrent() && !endedRef.current) applyView(updated);
      })
      .catch((cause: unknown) => {
        if (!isCurrent()) return;
        if (isConfirmedSideChatNotFound(cause) || isConfirmedSideChatExpired(cause)) handleFailure(cause);
        else setError(sideChatErrorMessage(cause, sideChatMessages));
        void reload();
      });
  }, [applyView, connectionUnavailable, handleFailure, isCurrent, reload, sideChatId, sideChatMessages]);

  const moveFollowUp = useCallback((inputId: string, dir: 'up' | 'down') => {
    if (endedRef.current || connectionUnavailable) return;
    const rows = pendingFollowUpsRef.current;
    const index = rows.findIndex((item) => item.id === inputId);
    if (index < 0) return;
    const target = dir === 'up' ? index - 1 : index + 1;
    if (target < 0 || target >= rows.length) return;
    const row = rows[index];
    if (!row) return;
    setError(null);
    void updateSideChatFollowUp(sideChatId, row.id, { version: row.version, position: target })
      .then((updated) => {
        if (isCurrent() && !endedRef.current) applyView(updated);
      })
      .catch((cause: unknown) => {
        if (!isCurrent()) return;
        if (isConfirmedSideChatNotFound(cause) || isConfirmedSideChatExpired(cause)) handleFailure(cause);
        else setError(sideChatErrorMessage(cause, sideChatMessages));
        void reload();
      });
  }, [applyView, connectionUnavailable, handleFailure, isCurrent, reload, sideChatId, sideChatMessages]);

  const reorderFollowUp = useCallback((fromIndex: number, toIndex: number) => {
    if (endedRef.current || connectionUnavailable) return;
    const rows = pendingFollowUpsRef.current;
    const row = rows[fromIndex];
    if (!row || toIndex < 0 || toIndex >= rows.length || fromIndex === toIndex) return;
    setError(null);
    void updateSideChatFollowUp(sideChatId, row.id, { version: row.version, position: toIndex })
      .then((updated) => {
        if (isCurrent() && !endedRef.current) applyView(updated);
      })
      .catch((cause: unknown) => {
        if (!isCurrent()) return;
        if (isConfirmedSideChatNotFound(cause) || isConfirmedSideChatExpired(cause)) handleFailure(cause);
        else setError(sideChatErrorMessage(cause, sideChatMessages));
        void reload();
      });
  }, [applyView, connectionUnavailable, handleFailure, isCurrent, reload, sideChatId, sideChatMessages]);

  const steerFollowUp = useCallback((inputId: string) => {
    if (endedRef.current || connectionUnavailable) return;
    const row = pendingFollowUpsRef.current.find((item) => item.id === inputId);
    if (!row) return;
    setSteeringFollowUpId(inputId);
    setError(null);
    void steerSideChatFollowUp(sideChatId, inputId, row.version)
      .then((result) => {
        if (!sameGateway() || endedRef.current) return;
        if (result.sideChat) applyView(result.sideChat);
        if (!isCurrent()) return;
        if (result.delivery === 'steer') setClarify(null);
        setRunning(true);
        setRunId(result.runId);
        runIdRef.current = result.runId;
        useSideChatStore.getState().setTabRunId(sideChatId, result.runId);
        onRunIdChange(sideChatId, result.runId);
      })
      .catch((cause: unknown) => {
        if (!isCurrent()) return;
        if (isConfirmedSideChatNotFound(cause) || isConfirmedSideChatExpired(cause)) handleFailure(cause);
        else setError(sideChatErrorMessage(cause, sideChatMessages));
        void reload();
      })
      .finally(() => {
        if (isCurrent()) setSteeringFollowUpId((current) => (current === inputId ? null : current));
      });
  }, [applyView, connectionUnavailable, handleFailure, isCurrent, onRunIdChange, reload, sameGateway, sideChatId, sideChatMessages]);

  const sendFollowUp = useCallback((inputId: string) => {
    if (endedRef.current || connectionUnavailable) return;
    const row = pendingFollowUpsRef.current.find((item) => item.id === inputId);
    if (!row) return;
    setSteeringFollowUpId(inputId);
    setError(null);
    void sendSideChatFollowUp(sideChatId, inputId, row.version)
      .then((result) => {
        if (!sameGateway() || endedRef.current) return;
        if (result.sideChat) applyView(result.sideChat);
        if (!isCurrent()) return;
        setRunning(true);
        setRunId(result.runId);
        runIdRef.current = result.runId;
        useSideChatStore.getState().setTabRunId(sideChatId, result.runId);
        onRunIdChange(sideChatId, result.runId);
      })
      .catch((cause: unknown) => {
        if (!isCurrent()) return;
        if (isConfirmedSideChatNotFound(cause) || isConfirmedSideChatExpired(cause)) handleFailure(cause);
        else setError(sideChatErrorMessage(cause, sideChatMessages));
        void reload();
      })
      .finally(() => {
        if (isCurrent()) setSteeringFollowUpId((current) => (current === inputId ? null : current));
      });
  }, [applyView, connectionUnavailable, handleFailure, isCurrent, onRunIdChange, reload, sameGateway, sideChatId, sideChatMessages]);

  const pauseQueue = useCallback(async () => {
    if (endedRef.current || connectionUnavailable) return;
    try {
      const updated = await pauseSideChatQueue(sideChatId);
      if (isCurrent() && !endedRef.current) applyView(updated);
    } catch (cause) {
      if (!isCurrent()) return;
      if (isConfirmedSideChatNotFound(cause) || isConfirmedSideChatExpired(cause)) handleFailure(cause);
    }
  }, [applyView, connectionUnavailable, handleFailure, isCurrent, sideChatId]);

  const resumeQueue = useCallback(async () => {
    if (endedRef.current || connectionUnavailable) return;
    setError(null);
    try {
      const updated = await resumeSideChatQueue(sideChatId);
      if (isCurrent() && !endedRef.current) applyView(updated);
    } catch (cause) {
      if (!isCurrent()) return;
      if (isConfirmedSideChatNotFound(cause) || isConfirmedSideChatExpired(cause)) handleFailure(cause);
      else setError(sideChatErrorMessage(cause, sideChatMessages));
    }
  }, [applyView, connectionUnavailable, handleFailure, isCurrent, sideChatId, sideChatMessages]);

  const answerClarify = useCallback(async (submission: ClarificationSubmission) => {
    if (!clarify || endedRef.current) return;
    setClarifySubmitting(true);
    setClarifyError(null);
    try {
      await answerSideChatClarification(sideChatId, clarify.requestId, submission);
      setClarify(null);
      void reload();
    } catch (cause) {
      if (isConfirmedSideChatExpired(cause)) handleFailure(cause);
      else setClarifyError(sideChatErrorMessage(cause, sideChatMessages));
    } finally {
      setClarifySubmitting(false);
    }
  }, [clarify, handleFailure, reload, sideChatId, sideChatMessages]);

  const stopRun = useCallback(async () => {
    if (stoppingRef.current) return;
    stoppingRef.current = true;
    setStopping(true);
    try {
      await abortSideChat(sideChatId, runId);
      if (isCurrent()) setClarify(null);
    } catch (cause) {
      if (!isCurrent()) return;
      stoppingRef.current = false;
      setStopping(false);
      if (isConfirmedSideChatNotFound(cause) || isConfirmedSideChatExpired(cause)) handleFailure(cause);
      else setError(sideChatErrorMessage(cause, sideChatMessages));
    }
  }, [handleFailure, isCurrent, runId, sideChatId, sideChatMessages]);

  const saveAsChat = useCallback(async () => {
    if (promotingRef.current || running || endedRef.current || messages.length === 0) return;
    promotingRef.current = true;
    setPromoting(true);
    setError(null);
    try {
      const result = await promoteSideChat(sideChatId);
      if (!sameGateway()) return;
      endedRef.current = 'promoted';
      setEnded('promoted');
      setPromotedConversationId(result.conversationId);
      setRunning(false);
      setRunId(undefined);
      setClarify(null);
      setView(null);
      onRunIdChange(sideChatId, undefined);
      useSideChatStore.getState().markPromoted(sideChatId, result.conversationId);
      showComposerNotification('success', sideChatMessages.savedTitle, undefined, {
        href: `/chat/${encodeURIComponent(result.conversationId)}`,
      });
    } catch (cause) {
      if (!isCurrent()) return;
      setError(sideChatErrorMessage(cause, sideChatMessages) || sideChatMessages.saveFailed);
    } finally {
      promotingRef.current = false;
      if (isCurrent()) setPromoting(false);
    }
  }, [isCurrent, messages.length, onRunIdChange, running, sameGateway, sideChatId, sideChatMessages]);

  const saveModelConfig = useCallback(async (patch: { modelRef?: string; thinkingLevel?: string; serviceTier?: string | null }) => {
    const next = await updateSideChatConfig(sideChatId, patch);
    if (isCurrent() && !endedRef.current) setView(next);
  }, [isCurrent, sideChatId]);

  const handleAgentChange = useCallback(async (nextAgentId: string) => {
    const normalized = nextAgentId.trim().toLowerCase();
    if (!normalized || normalized === view?.config.agentId || agentSwitching || running || endedRef.current) return;
    setAgentSwitching(true);
    setError(null);
    try {
      const next = await updateSideChatConfig(sideChatId, { agentId: normalized });
      if (isCurrent() && !endedRef.current) setView(next);
    } catch (cause) {
      if (!isCurrent()) return;
      if (isConfirmedSideChatNotFound(cause) || isConfirmedSideChatExpired(cause)) handleFailure(cause);
      else setError(sideChatErrorMessage(cause, sideChatMessages));
    } finally {
      if (isCurrent()) setAgentSwitching(false);
    }
  }, [agentSwitching, handleFailure, isCurrent, running, sideChatId, sideChatMessages, view?.config.agentId]);

  return {
    view,
    messages,
    ended,
    loading,
    connectionLost,
    connectionError,
    connectionUnavailable,
    extending,
    recreating,
    promoting,
    promotedConversationId,
    parentMissing,
    notice,
    remainingMs,
    warning,
    running,
    stopping,
    error,
    setError,
    clarify,
    clarifySubmitting,
    clarifyError,
    agentSwitching,
    pendingFollowUps,
    queuePaused,
    steeringFollowUpId,
    extend,
    recreate,
    submitTurn,
    queueFollowUp,
    commitEditFollowUp,
    removeFollowUp,
    moveFollowUp,
    reorderFollowUp,
    steerFollowUp,
    sendFollowUp,
    pauseQueue,
    resumeQueue,
    answerClarify,
    stopRun,
    saveAsChat,
    saveModelConfig,
    handleAgentChange,
  };
}
