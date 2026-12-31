import { useGatewayStore } from '@/stores/gateway-store';
import { readPendingAgentRunId } from '../messages/message-sender';
import { readInputControl } from './session-input-control';
import { useCallback, type RefObject } from 'react';
import {
  parseUserTurnDocument,
  renderUserTurnDocument,
  serializeUserTurnDocument,
  type AgentStreamRunStatus,
  type AppContextEnvelope,
} from '@xopcai/gateway-contract';

import { trackInputAcceptance } from '../messages/input-acceptance';
import {
  toOptimisticReplyTo,
  toWireReplyTo,
  type ComposerReplyTarget,
} from '@/features/chat/reply/message-reply-utils';
import { setOptimisticUserMessageDelivery } from '@/features/chat/messages/optimistic-user-message';
import {
  createAgentStreamMessagingCallbacks,
  readStreamingBubbleFromStore,
  shouldDismissClarificationForTerminal,
} from '@/features/chat/messages/agent-stream-messaging-callbacks';
import type { ComposerContextRef, WireAttachment } from '@/features/chat/composer/composer.types';
import type { Message } from '@/features/chat/messages/messages.types';
import { extractUserMessagePlainText, messageAttachmentsToWire } from '@/features/chat/messages/user-message-plain-text';
import {
  isUiUserMessage,
  uiDeleteCountForUserRound,
  userRoundIndexFromUiMessageIndex,
  userMessageTurnTarget,
} from '@/features/chat/messages/user-round-index';
import { chatRunManager } from '@/features/chat/session/chat-run-manager';
import {
  getSessionMessages,
  isSessionSliceLive,
  useChatSessionStore,
  type SessionSnapshotRequest,
} from '@/features/chat/session/chat-session-store';
import {
  clearChatRunPresence,
  markChatRunRunning,
} from '@/features/chat/session/chat-run-presence-store';
import { defaultSessionMeta } from '@/features/chat/session/chat-session-defaults';
import {
  dispatchSessionTitleUpdated,
  provisionalTitleFromUserText,
} from '@/lib/provisional-session-title';
import { resolveResumeRunId } from '@/features/chat/session/resolve-resume-run-id';
import { extractResumeTailForRun } from '@/features/chat/session/chat-session-view';
import type { PendingFollowUp } from '@/features/chat/follow-up/pending-follow-up.types';
import type { SessionManager } from '@/features/chat/session/session-manager';
import {
  cloneMessageForRender,
  ensureAssistantMessage,
  finalizeRunningReviews,
  finalizeRunningTools,
  finalizeStreamingThinking,
  finalizePendingText,
  hasRenderableAssistantContent,
} from '@/features/chat/messages/streaming';
import type { ChatFollowUpClarifyApi } from '@/features/chat/session/use-chat-follow-up-clarify';
import { hasCachedExternalRuntimeCommand } from '@/features/chat/api/registry-api';
import {
  isBareResetCommand,
  isTaskDestructiveCommand,
  parseLeadingSlashCommand,
} from '@/features/chat/session/slash-command-semantics';

export function useChatSessionStreaming(deps: {
  conversationId: string | null;
  taskId?: string;
  externalAgentId?: string | null;
  thinkingLevel: string;
  modelSupportsThinking: boolean;

  conversationIdRef: RefObject<string | null>;
  sendingRef: RefObject<boolean>;
  streamingRef: RefObject<boolean>;
  sessionMgrRef: RefObject<SessionManager>;

  sendMessageRef: RefObject<
    (
      content: string,
      attachments?: PendingFollowUp['attachments'],
      levelOverride?: string,
      contextRefs?: ComposerContextRef[],
      replaceTurnId?: string,
      appContext?: AppContextEnvelope,
      onDispatched?: (clientSubmissionId: string, messageRenderKey?: string) => void,
      replaceClientSubmissionId?: string,
      submittedAt?: number,
    ) => Promise<void | boolean>
  >;

  shouldApplyStreamUpdate: (streamConversationId: string) => boolean;
  fq: ChatFollowUpClarifyApi;

  applyLoadedSessionSnapshot: (
    chatId: string,
    data: { messages: Message[]; hasMore: boolean; name?: string },
    request?: SessionSnapshotRequest,
  ) => boolean | void;
  loadSessionById: (key: string, offset?: number) => Promise<Message[] | undefined>;
  resetCurrentSession: () => Promise<void>;
  pollSessionNameAfterTurn: () => void;
}) {
  const {
    conversationId,
    taskId,
    externalAgentId,
    thinkingLevel,
    modelSupportsThinking,
    conversationIdRef,
    sendingRef,
    streamingRef,
    sessionMgrRef,
    sendMessageRef,
    shouldApplyStreamUpdate,
    fq,
    applyLoadedSessionSnapshot,
    loadSessionById,
    resetCurrentSession,
    pollSessionNameAfterTurn,
  } = deps;

  const store = () => useChatSessionStore.getState();
  const setShellError = (msg: string) => store().setShellError(msg);
  const clearShellError = () => store().setShellError(null);

  const finalizeMessage = useCallback(
    (chatId: string, terminalStatus?: AgentStreamRunStatus) => {
      if (!shouldApplyStreamUpdate(chatId)) return;
      const cachedBubble = readStreamingBubbleFromStore(chatId);
      let finalMsg: Message | null = null;
      if (cachedBubble) {
        const msg = ensureAssistantMessage(cachedBubble, Date.now());
        msg.runStatus = terminalStatus;
        finalizePendingText(msg.content, terminalStatus === 'success');
        finalizeStreamingThinking(msg.content);
        if (terminalStatus !== 'suspended') finalizeRunningTools(msg.content, terminalStatus === 'success');
        finalizeRunningReviews(msg.content);
        msg.completedAt = terminalStatus && terminalStatus !== 'suspended' ? Date.now() : undefined;
        finalMsg = cloneMessageForRender(msg);
      }
      if (finalMsg && hasRenderableAssistantContent(finalMsg)) {
        store().finalizeStreamingTurn(chatId, finalMsg);
      } else {
        store().clearStreamingState(chatId);
      }
      sendingRef.current = false;
      streamingRef.current = false;
      chatRunManager.resetRunTracking(chatId);
      if (!terminalStatus || shouldDismissClarificationForTerminal(terminalStatus)) fq.dismissClarify();
      void pollSessionNameAfterTurn();
      // The task details can close while this run's callbacks are still subscribed.
      window.setTimeout(() => {
        if (!shouldApplyStreamUpdate(chatId) || sendingRef.current || streamingRef.current) return;
        void loadSessionById(chatId, 0);
      }, 400);
    },
    [
      sendingRef,
      streamingRef,
      fq.dismissClarify,
      fq.pendingFollowUpsRef,
      pollSessionNameAfterTurn,
      loadSessionById,
      shouldApplyStreamUpdate,
    ],
  );

  const tryResumeAgentRun = useCallback(
    async (chatId: string, loadedMessages?: Message[]) => {
      if (!shouldApplyStreamUpdate(chatId) || chatRunManager.isSubmittingFor(chatId)) return;

      const browserScope = useGatewayStore.getState().conversationId;
      const sameBrowserScope = () => useGatewayStore.getState().conversationId === browserScope;
      let resumeGeneration = chatRunManager.getGeneration(chatId);
      const responseAtLookup = store().sessions[chatId]?.streamingMsg;
      const inputAtLookup = store().sessions[chatId]?.messages.findLast(message => message.role === 'user')?.clientSubmissionId;
      const runId = await resolveResumeRunId(chatId);
      if (!sameBrowserScope() || chatRunManager.getGeneration(chatId) !== resumeGeneration || chatRunManager.isSubmittingFor(chatId)) return;
      if (!runId) {
        const currentResponse = store().sessions[chatId]?.streamingMsg;
        if (
          currentResponse?.pendingResponseStatus ||
          (currentResponse && currentResponse !== responseAtLookup) ||
          chatRunManager.isStreamingFor(chatId)
        ) return;
        const staleRunId = chatRunManager.getResumeRunId(chatId);
        if (staleRunId) chatRunManager.reconcileInactive(chatId, staleRunId);
        const currentSlice = store().sessions[chatId];
        const hadLiveOrStaleState = Boolean(
          staleRunId
          || responseAtLookup
          || currentSlice?.historyStale
          || isSessionSliceLive(currentSlice),
        );
        store().clearStreamingState(chatId, { preservePendingResponse: true });
        clearChatRunPresence(chatId);
        if (hadLiveOrStaleState) {
          void loadSessionById(chatId, 0);
        }
        return;
      }
      const resumeSuperseded = () => {
        const currentResponse = store().sessions[chatId]?.streamingMsg;
        const currentInput = store().sessions[chatId]?.messages.findLast(message => message.role === 'user')?.clientSubmissionId;
        return !sameBrowserScope() || chatRunManager.getGeneration(chatId) !== resumeGeneration || chatRunManager.isSubmittingFor(chatId)
          || Boolean(currentInput && currentInput !== inputAtLookup)
          || Boolean(readPendingAgentRunId(chatId) && readPendingAgentRunId(chatId) !== runId)
          || Boolean(currentResponse?.turnId && currentResponse.turnId !== runId && currentResponse.turnId !== responseAtLookup?.turnId)
          || Boolean(currentResponse?.pendingResponseStatus && currentResponse !== responseAtLookup);
      };
      if (resumeSuperseded() || chatRunManager.isTrackingRun(chatId, runId)) return;

      const retirePredecessorBubble = () => {
        const previous = store().sessions[chatId]?.streamingMsg;
        if (!previous?.turnId || previous.turnId === runId || previous.turnId !== responseAtLookup?.turnId) return;
        if (hasRenderableAssistantContent(previous)) store().finalizeStreamingTurn(chatId, cloneMessageForRender(previous));
        else store().clearStreamingState(chatId);
      };
      let seedMessages = loadedMessages ?? getSessionMessages(chatId);
      let seedHasMore = useChatSessionStore.getState().sessions[chatId]?.hasMore ?? false;
      try {
        const currentSlice = store().sessions[chatId];
        const liveLoadOptions = isSessionSliceLive(currentSlice)
          ? { sessionLiveAtRequest: true }
          : undefined;
        const fresh = liveLoadOptions
          ? await sessionMgrRef.current.loadSession(chatId, 0, undefined, taskId, currentSlice?.messages, liveLoadOptions)
          : await sessionMgrRef.current.loadSession(chatId, 0, undefined, taskId, currentSlice?.messages);
        if (resumeSuperseded() || chatRunManager.isTrackingRun(chatId, runId)) return;
        retirePredecessorBubble();
        store().mergeCommittedFromServer(chatId, fresh.messages, fresh.hasMore, undefined, undefined, fresh.nextBeforeCursor);
        seedMessages = fresh.messages;
        seedHasMore = fresh.hasMore;
      } catch {
        /* use cached seed */
      }
      if (resumeSuperseded() || chatRunManager.isTrackingRun(chatId, runId)) return;

      retirePredecessorBubble();
      resumeGeneration = chatRunManager.advanceGeneration(chatId);
      chatRunManager.setUserAborted(chatId, false);
      chatRunManager.setResumeRunId(chatId, runId);
      sendingRef.current = true;
      streamingRef.current = true;
      store().seedSessionIfEmpty(chatId, seedMessages, true, true, seedHasMore);
      store().setSessionFlags(chatId, { sending: true, streaming: true });
      store().setSessionProgress(chatId, null);
      markChatRunRunning(chatId);

      let hydratedResumeTail = false;
      const replayFromStart = responseAtLookup?.turnId !== runId || !hasRenderableAssistantContent(responseAtLookup);
      // Replay only the portion after the last steer already present in history.
      const lastSteerId = replayFromStart ? seedMessages.findLast(message => message.turnId === runId
        && message.clientMessageId && !message.pendingSteer)?.clientMessageId : undefined;
      if (lastSteerId) {
        const resumeTail = extractResumeTailForRun(seedMessages, runId);
        store().applyHydratedTail(chatId, resumeTail?.messagesWithoutTail ?? seedMessages, resumeTail?.tail ?? null);
        if (!resumeTail) store().mutateSessionStreaming(chatId, message => { message.turnId = runId; });
        hydratedResumeTail = true;
      }
      const hydrateResumeTailAssistant = () => {
        if (hydratedResumeTail) return;
        if (!shouldApplyStreamUpdate(chatId)) return;
        hydratedResumeTail = true;
        const prev = getSessionMessages(chatId);
        const extracted = extractResumeTailForRun(prev, runId);
        if (!extracted) return;
        store().applyHydratedTail(
          chatId,
          extracted.messagesWithoutTail,
          cloneMessageForRender(extracted.tail),
        );
      };

      const clearFailedResumeState = () => {
        store().clearStreamingState(chatId);
        if (chatRunManager.getResumeRunId(chatId) === runId) {
          chatRunManager.setResumeRunId(chatId, null);
        }
        if (!shouldApplyStreamUpdate(chatId)) {
          return;
        }
        sendingRef.current = false;
        streamingRef.current = false;
      };

      try {
        const resumeStreamCallbacks = createAgentStreamMessagingCallbacks({
          chatId,
          shouldApplyStreamUpdate,
          isCurrentRun: () => sameBrowserScope() && chatRunManager.getGeneration(chatId) === resumeGeneration,
          beforeAssistantDelta: hydrateResumeTailAssistant,
          reconcileHydratedAssistantText: true,
          setStreamingOnStreamStart: false,
          clearResumeRunIdOnBackgroundTerminal: true,
          clearResumeRunIdOnVisibleError: true,
          setError: setShellError,
          sessionMgrRef,
          applyLoadedSessionSnapshot,
          finalizeMessage,
          fq,
        });

        const resumed = await chatRunManager.senderFor(chatId).resume(runId, chatId, resumeStreamCallbacks, {
          // A persisted cursor is useful only with the corresponding in-memory
          // bubble. After a page reload, replay the missing presentation too.
          replayFromStart,
          ...(lastSteerId ? { afterSteerId: lastSteerId } : {}),
        });
        if (!sameBrowserScope() || chatRunManager.getGeneration(chatId) !== resumeGeneration) return;
        if (!resumed) {
          clearChatRunPresence(chatId);
          clearFailedResumeState();
          await loadSessionById(chatId, 0).catch(() => undefined);
        }
      } catch (err) {
        if (!sameBrowserScope() || chatRunManager.getGeneration(chatId) !== resumeGeneration) return;
        if ((err as Error).name !== 'AbortError') {
          console.error('[chat] resume failed:', err);
        }
        clearChatRunPresence(chatId);
        clearFailedResumeState();
      } finally {
        chatRunManager.releaseIdleSender(chatId);
      }
    },
    [
      sendingRef,
      streamingRef,
      shouldApplyStreamUpdate,
      sessionMgrRef,
      applyLoadedSessionSnapshot,
      finalizeMessage,
      loadSessionById,
      taskId,
    ],
  );

  const sendMessage = useCallback(
    async (
      content: string,
      attachments?: WireAttachment[],
      levelOverride?: string,
      contextRefs?: ComposerContextRef[],
      replaceTurnId?: string,
      appContext?: AppContextEnvelope,
      onDispatched?: (clientSubmissionId: string, messageRenderKey?: string) => void,
      replaceClientSubmissionId?: string,
      submittedAt?: number,
      replyTo?: ComposerReplyTarget | null,
    ) => {
      if (!conversationId) return false;
      if (!shouldApplyStreamUpdate(conversationId)) return false;
      if (
        (!content.trim() && !attachments?.length && !contextRefs?.length) ||
        (sendingRef.current || streamingRef.current || chatRunManager.isStreamingFor(conversationId))
      ) {
        return false;
      }

      const trimmed = content.trim();
      if (taskId && isTaskDestructiveCommand(trimmed)) {
        setShellError('A task has one continuous conversation.');
        return false;
      }
      const leadingSlash = parseLeadingSlashCommand(trimmed);
      const externalOwnsReset = Boolean(
        externalAgentId && leadingSlash && hasCachedExternalRuntimeCommand(externalAgentId, leadingSlash.name),
      );
      if (isBareResetCommand(trimmed) && !attachments?.length && !externalOwnsReset) {
        await resetCurrentSession();
        return;
      }

      const effectiveThinking = modelSupportsThinking ? (levelOverride ?? thinkingLevel) : 'off';
      const chatId = conversationId;
      const generation = chatRunManager.advanceGeneration(chatId);
      const browserScope = useGatewayStore.getState().conversationId;
      const isCurrentSubmission = () => useGatewayStore.getState().conversationId === browserScope
        && chatRunManager.getGeneration(chatId) === generation;
      const clientSubmissionId = crypto.randomUUID();
      const pendingRenderKey = `assistant-stream:${chatId}:${clientSubmissionId}`;
      const storedMessages = getSessionMessages(chatId);
      const currentMessages = replaceClientSubmissionId
        ? storedMessages.filter((message) => message.clientSubmissionId !== replaceClientSubmissionId)
        : storedMessages;
      const replaceIndex = replaceTurnId
        ? currentMessages.findIndex(
            (message) => userMessageTurnTarget(message) === replaceTurnId,
          )
        : -1;
      if (replaceTurnId && replaceIndex < 0) return false;
      chatRunManager.setUserAborted(chatId, false);
      sendingRef.current = true;
      streamingRef.current = false;

      const userTurnDocument = parseUserTurnDocument(content) ?? undefined;
      const contextTitles = new Map(contextRefs?.flatMap(ref => ref.refId ? [[ref.refId, ref.title] as const] : []) ?? []);
      const displayContent = userTurnDocument
        ? renderUserTurnDocument(userTurnDocument, refId => contextTitles.get(refId))
        : content;
      const optimisticReplyTo = toOptimisticReplyTo(replyTo);
      const wireReplyTo = toWireReplyTo(replyTo);
      const buildNextMessages = (deliveryStatus: 'sending' | 'accepted') => {
        const latestStored = getSessionMessages(chatId);
        const filtered = replaceClientSubmissionId
          ? latestStored.filter((message) => message.clientSubmissionId !== replaceClientSubmissionId)
          : latestStored;
        const latestReplaceIndex = replaceTurnId
          ? filtered.findIndex((message) => userMessageTurnTarget(message) === replaceTurnId)
          : -1;
        const baseMessages = latestReplaceIndex >= 0
          ? filtered.slice(0, latestReplaceIndex)
          : filtered;
        return [
          ...baseMessages,
          {
            role: 'user',
            content: displayContent ? [{ type: 'text', text: displayContent }] : [],
            userTurnDocument,
            ...(optimisticReplyTo ? { replyTo: optimisticReplyTo } : {}),
            deliveryStatus,
            clientSubmissionId,
            pendingAppContext: appContext === undefined ? undefined : structuredClone(appContext),
            attachments,
            contextRefs: contextRefs?.map((ref) => ({
              refId: ref.refId,
              kind: ref.kind,
              sourceId: ref.sourceId,
              version: ref.expectedVersion,
              title: ref.title,
              fileKind: ref.fileKind,
            })),
            timestamp: Date.now(),
          },
        ] as Message[];
      };

      const applyTurnSnapshot = (
        deliveryStatus: 'sending' | 'accepted',
        pendingResponseStatus: 'sending' | 'waiting',
      ) => {
        const existing = useChatSessionStore.getState().sessions[chatId];
        store().initSessionSnapshot(chatId, {
          ...(existing ?? {
            ...defaultSessionMeta(),
            historyStatus: 'ready',
            hasMore: false,
            streamingMsg: null,
            progress: null,
            taskPlan: null,
            sending: false,
            streaming: false,
          }),
          messages: buildNextMessages(deliveryStatus),
          hasMore: existing?.hasMore ?? false,
          streamingMsg: {
            role: 'assistant',
            content: [],
            timestamp: Date.now(),
            renderKey: pendingRenderKey,
            pendingResponseStatus,
          },
          progress: null,
          sending: true,
          streaming: false,
        });
        markChatRunRunning(chatId);

        if (!existing?.name?.trim() && displayContent.trim()) {
          const provisional = provisionalTitleFromUserText(displayContent.trim());
          if (provisional) {
            store().patchSessionMeta(chatId, { name: provisional });
            dispatchSessionTitleUpdated(chatId, provisional);
          }
        }
      };

      // Defer optimistic message replacement until the gateway confirms the replace/rollback
      // so a rejected retry or edit does not tear down the failed round, flash a sending state,
      // and snap back via a full history reload.
      let snapshotApplied = false;
      if (!replaceTurnId) {
        clearShellError();
        fq.dismissClarify();
        onDispatched?.(clientSubmissionId);
        applyTurnSnapshot('sending', 'sending');
        snapshotApplied = true;
      }

      const updateDeliveryStatus = (status: 'accepted' | 'failed') => {
        store().updateSessionMessages(
          chatId,
          (messages) => setOptimisticUserMessageDelivery(messages, clientSubmissionId, status),
        );
      };

      return trackInputAcceptance(async (onInputAccepted) => {
        let inputAccepted = false;
        let caughtError = false;
        try {

          const sendStreamCallbacks = createAgentStreamMessagingCallbacks({
            chatId,
            shouldApplyStreamUpdate,
            isCurrentRun: isCurrentSubmission,
            beforeAssistantDelta: () => {},
            reconcileHydratedAssistantText: false,
            setStreamingOnStreamStart: true,
            clearResumeRunIdOnBackgroundTerminal: false,
            clearResumeRunIdOnVisibleError: false,
            setError: setShellError,
            sessionMgrRef,
            applyLoadedSessionSnapshot,
            finalizeMessage,
            fq,
          });
          sendStreamCallbacks.onInputAccepted = () => {
            inputAccepted = true;
            if (!snapshotApplied) {
              clearShellError();
              fq.dismissClarify();
              onDispatched?.(clientSubmissionId);
              applyTurnSnapshot('accepted', 'waiting');
              snapshotApplied = true;
            } else {
              updateDeliveryStatus('accepted');
              if (isCurrentSubmission()) store().setPendingResponseStatus(chatId, 'waiting');
            }
            onInputAccepted();
          };

          await chatRunManager.senderFor(chatId).send(
            content,
            chatId,
            attachments,
            effectiveThinking,
            sendStreamCallbacks,
            taskId,
            replaceTurnId,
            contextRefs,
            appContext,
            submittedAt,
            wireReplyTo,
          );
        } catch (err) {
          caughtError = true;
          if (!isCurrentSubmission()) return;
          if ((err as Error).name !== 'AbortError') {
            if (snapshotApplied) {
              store().clearStreamingState(chatId);
              clearChatRunPresence(chatId);
            }
            if (shouldApplyStreamUpdate(chatId)) {
              setShellError(err instanceof Error ? err.message : String(err));
            }
            if (replaceTurnId && snapshotApplied) void loadSessionById(chatId, 0);
          } else {
            if (snapshotApplied) {
              clearChatRunPresence(chatId);
              const pending = useChatSessionStore.getState().sessions[chatId]?.streamingMsg;
              if (pending?.renderKey === pendingRenderKey && pending.pendingResponseStatus) {
                store().clearStreamingState(chatId);
              }
            }
          }
        } finally {
          if (isCurrentSubmission()) {
            if (!inputAccepted && snapshotApplied) updateDeliveryStatus('failed');
            if (shouldApplyStreamUpdate(chatId)) {
              sendingRef.current = false;
              streamingRef.current = false;
            }
            if (snapshotApplied) {
              const liveSlice = store().sessions[chatId];
              if (isSessionSliceLive(liveSlice) && !chatRunManager.isStreamingFor(chatId)) {
                // Settle any placeholder left behind when send() returns without a terminal callback
                // so future server history snapshots are never blocked by isSessionSliceLive().
                const existingBubble = liveSlice?.streamingMsg;
                if (existingBubble) {
                  const msg = cloneMessageForRender(existingBubble);
                  finalizeStreamingThinking(msg.content);
                  finalizeRunningTools(msg.content, !caughtError);
                  finalizeRunningReviews(msg.content);
                  msg.completedAt = Date.now();
                  if (hasRenderableAssistantContent(msg)) {
                    store().finalizeStreamingTurn(chatId, msg);
                  } else {
                    store().clearStreamingState(chatId);
                  }
                } else {
                  store().clearStreamingState(chatId);
                }
                clearChatRunPresence(chatId);
                if (inputAccepted) {
                  if (shouldApplyStreamUpdate(chatId)) void loadSessionById(chatId, 0);
                  else store().markSessionHistoryStale(chatId);
                }
              } else {
                store().setSessionFlags(chatId, { sending: false });
              }
            }
            chatRunManager.releaseIdleSender(chatId);
          }
        }
      });
    },
    [
      conversationId,
      thinkingLevel,
      modelSupportsThinking,
      sendingRef,
      streamingRef,
      shouldApplyStreamUpdate,
      sessionMgrRef,
      applyLoadedSessionSnapshot,
      finalizeMessage,
      fq.dismissClarify,
      resetCurrentSession,
      taskId,
      externalAgentId,
      loadSessionById,
    ],
  );

  const replaceLatestUserTurn = useCallback(
    (
      turnId: string,
      content: string,
      attachments?: WireAttachment[],
      levelOverride?: string,
      contextRefs?: ComposerContextRef[],
      submittedAt?: number,
    ) => sendMessage(content, attachments, levelOverride, contextRefs, turnId, undefined, undefined, undefined, submittedAt),
    [sendMessage],
  );

  const settleStoppedRun = useCallback((expectedGeneration: number, expectedRunId: string | null) => {
    const key = conversationIdRef.current;
    if (!key || readInputControl(key).phase !== 'idle' || chatRunManager.getGeneration(key) !== expectedGeneration) return;
    const currentRunId = chatRunManager.getResumeRunId(key);
    const bubbleRunId = store().sessions[key]?.streamingMsg?.turnId;
    if (currentRunId && currentRunId !== expectedRunId || bubbleRunId && bubbleRunId !== expectedRunId) return;
    fq.dismissClarify();
    chatRunManager.abort(key, false);
    clearChatRunPresence(key);
    sendingRef.current = false;
    streamingRef.current = false;
    finalizeMessage(key, 'cancelled');
    void loadSessionById(key, 0);
  }, [fq.dismissClarify, sendingRef, streamingRef, finalizeMessage, conversationIdRef, loadSessionById]);

  const abort = useCallback(async () => {
    const key = conversationIdRef.current;
    if (!key) return;
    const generation = chatRunManager.getGeneration(key);
    const runId = chatRunManager.getResumeRunId(key) ?? store().sessions[key]?.streamingMsg?.turnId ?? null;
    await fq.stopSession();
    if (conversationIdRef.current === key) settleStoppedRun(generation, runId);
  }, [fq.stopSession, conversationIdRef, settleStoppedRun]);

  const deleteMessageRound = useCallback(
    (messageIndex: number, options?: { failedOnly?: boolean }) => {
      const key = conversationIdRef.current;
      if (!key) return;
      if (sendingRef.current || streamingRef.current) return;

      const messages = getSessionMessages(key);
      const msg = messages[messageIndex];
      if (!msg || !isUiUserMessage(msg.role) || msg.pendingSteer) return;

      if (msg.deliveryStatus === 'failed') {
        const updated = [...messages];
        updated.splice(messageIndex, 1);
        store().updateSessionMessages(key, () => updated);
        return;
      }
      if (options?.failedOnly) return;

      const userRoundIndex = userRoundIndexFromUiMessageIndex(messages, messageIndex);
      if (userRoundIndex === null) return;

      const deleteCount = uiDeleteCountForUserRound(messages, messageIndex);
      const updated = [...messages];
      updated.splice(messageIndex, deleteCount);

      store().updateSessionMessages(key, () => updated);

      const target = msg.clientMessageId ? { steerId: msg.clientMessageId } : { userRoundIndex };
      void sessionMgrRef.current.deleteMessages(key, target).catch(() => {
        void loadSessionById(key, 0);
      });
    },
    [conversationIdRef, sendingRef, streamingRef, sessionMgrRef, loadSessionById],
  );

  const retryUserMessageRound = useCallback(
    (messageIndex: number, options?: { failedOnly?: boolean }) => {
      const key = conversationIdRef.current;
      if (!key) return;
      if (sendingRef.current || streamingRef.current) return;

      const messages = getSessionMessages(key);
      const msg = messages[messageIndex];
      if (!msg || !isUiUserMessage(msg.role) || msg.pendingSteer) return;
      const isFailedMessage = msg.deliveryStatus === 'failed';
      if (options?.failedOnly && !isFailedMessage) return;
      for (let j = messageIndex + 1; j < messages.length; j++) {
        const nextMsg = messages[j];
        if (nextMsg && isUiUserMessage(nextMsg.role) && !(isFailedMessage && nextMsg.deliveryStatus === 'failed')) return;
      }

      const text = msg.userTurnDocument
        ? serializeUserTurnDocument(msg.userTurnDocument)
        : extractUserMessagePlainText(msg.content);
      const wireAtt = messageAttachmentsToWire(msg.attachments);
      if (!text.trim() && !wireAtt?.length && !msg.contextRefs?.length) return;

      const contextRefs = msg.contextRefs?.flatMap((ref) => ref.kind === 'mcp_resource' ? [] : [{
        refId: ref.refId,
        kind: ref.kind,
        sourceId: ref.sourceId,
        expectedVersion: ref.version,
        title: ref.title,
        fileKind: ref.fileKind,
      }]);
      const failedSubmissionId = msg.deliveryStatus === 'failed' ? msg.clientSubmissionId : undefined;
      const target = userMessageTurnTarget(msg);
      if (!failedSubmissionId && !target) {
        return;
      }
      void sendMessageRef.current(
        text,
        wireAtt,
        undefined,
        contextRefs,
        target,
        msg.pendingAppContext,
        undefined,
        failedSubmissionId,
      ).catch(() => {
        void loadSessionById(key, 0);
      });
    },
    [conversationIdRef, sendingRef, streamingRef, loadSessionById, sendMessageRef],
  );

  return {
    finalizeMessage,
    tryResumeAgentRun,
    sendMessage,
    replaceLatestUserTurn,
    abort,
    settleStoppedRun,
    deleteMessageRound,
    retryUserMessageRound,
  };
}
