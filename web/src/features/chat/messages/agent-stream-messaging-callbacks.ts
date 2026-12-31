import { recordResponseText } from './response-latency';
import type { AgentStreamRunStatus } from '@xopcai/gateway-contract';

import type { CompactionState, MessagingCallbacks } from '@/features/chat/messages/message-sender';
import type { Message } from '@/features/chat/messages/messages.types';
import { dedupeTaskTriggerMessages } from '@/features/chat/messages/task-trigger-messages';
import { claimLatestUnassignedUserTurn } from '@/features/chat/messages/user-message-from-stream';
import { chatRunManager } from '@/features/chat/session/chat-run-manager';
import {
  isSessionSliceLive,
  useChatSessionStore,
  type SessionSnapshotRequest,
} from '@/features/chat/session/chat-session-store';
import type { SessionManager } from '@/features/chat/session/session-manager';
import { patchSessionAgentConfigView } from '@/features/chat/session/patch-session-agent-config-view';
import {
  clearChatRunPresence,
  markChatRunCompleted,
  markChatRunFailed,
  markChatRunRunning,
  markChatRunWaiting,
} from '@/features/chat/session/chat-run-presence-store';
import {
  appendThinkingDelta,
  appendReview,
  appendReviewDelta,
  cloneMessageForRender,
  appendToolStart,
  completeTool,
  finishTextSegment,
  finalizeRunningReviews,
  finalizeRunningTools,
  finalizeStreamingThinking,
  hasRenderableAssistantContent,
  startThinkingSegment,
  startReview,
  finishReview,
  updateToolDetails,
} from '@/features/chat/messages/streaming';
import { messages } from '@/i18n/messages';
import { useLocaleStore } from '@/stores/locale-store';

export type AgentStreamFqCallbacks = {
  dismissClarifyForSession: (chatId: string) => void;
  makeOnClarifyRequest: (chatId: string) => MessagingCallbacks['onClarifyRequest'];
  makeOnSecretRequest?: (chatId: string) => MessagingCallbacks['onSecretRequest'];
  refreshSecretRequestsForSession?: (chatId: string) => void;
};

export function shouldDismissClarificationForTerminal(status: AgentStreamRunStatus): boolean {
  return status !== 'suspended';
}

/**
 * Shared run-event handlers for {@link MessageSender.send} and {@link MessageSender.resume}.
 * Stream UI updates go to {@link useChatSessionStore} only; focused view subscribes via Zustand.
 */
export function createAgentStreamMessagingCallbacks(opts: {
  chatId: string;
  isCurrentRun?: () => boolean;
  shouldApplyStreamUpdate: (streamConversationId: string) => boolean;
  beforeAssistantDelta: () => void;
  reconcileHydratedAssistantText: boolean;
  setStreamingOnStreamStart: boolean;
  clearResumeRunIdOnBackgroundTerminal: boolean;
  clearResumeRunIdOnVisibleError: boolean;

  setError: (msg: string) => void;

  sessionMgrRef: { current: SessionManager };
  applyLoadedSessionSnapshot: (
    chatId: string,
    data: { messages: Message[]; hasMore: boolean; name?: string },
    request?: SessionSnapshotRequest,
  ) => boolean | void;
  finalizeMessage: (conversationId: string, terminalStatus?: AgentStreamRunStatus) => void;
  fq: AgentStreamFqCallbacks;
}): MessagingCallbacks {
  const {
    chatId,
    shouldApplyStreamUpdate,
    beforeAssistantDelta,
    reconcileHydratedAssistantText,
    setStreamingOnStreamStart: _setStreamingOnStreamStart,
    clearResumeRunIdOnBackgroundTerminal,
    clearResumeRunIdOnVisibleError,
    setError,
    sessionMgrRef,
    applyLoadedSessionSnapshot,
    finalizeMessage,
    fq,
  } = opts;

  const isCurrentRun = opts.isCurrentRun ?? (() => true);
  const store = () => useChatSessionStore.getState();
  const clearRecoveryProgress = () => {
    if (store().sessions[chatId]?.progress?.stage.startsWith('model_')) store().setSessionProgress(chatId, null);
  };

  const reloadSessionSnapshot: NonNullable<MessagingCallbacks['onReplayGap']> = (recovery) => {
    const runId = recovery?.runId;
    const slice = store().sessions[chatId];
    const request = { messages: slice?.messages, completedRunId: recovery?.terminal ? runId : undefined,
      recoveringRunId: recovery?.terminal ? undefined : runId };
    const liveLoadOptions = !recovery?.terminal && isSessionSliceLive(slice)
      ? { sessionLiveAtRequest: true }
      : undefined;
    return (liveLoadOptions
      ? sessionMgrRef.current.loadSession(chatId, 0, undefined, undefined, request.messages, liveLoadOptions)
      : sessionMgrRef.current.loadSession(chatId, 0, undefined, undefined, request.messages))
      .then(data => {
        if (!isCurrentRun() || recovery?.signal.aborted || applyLoadedSessionSnapshot(chatId, data, request) === false) return;
        if (runId && store().sessions[chatId]?.messages.some(message => message.role === 'assistant' && message.turnId === runId
          && message.content.some(part => part.type === 'text' && part.text.trim() && part.text.trim() !== 'NO_REPLY'))) {
          recordResponseText(runId, 'history');
        }
      })
      .catch(() => {});
  };

  // Reviewer tokens can arrive much faster than a user can read them. Batch
  // them so the review card reads like a normal response instead of repainting
  // the whole streaming bubble for every token.
  const pendingReviewDeltas = new Map<string, string>();
  let reviewDeltaTimer: number | undefined;
  const flushReviewDeltas = () => {
    if (reviewDeltaTimer !== undefined) {
      window.clearTimeout(reviewDeltaTimer);
      reviewDeltaTimer = undefined;
    }
    if (!isCurrentRun()) { pendingReviewDeltas.clear(); return; }
    if (pendingReviewDeltas.size === 0) return;
    const deltas = Array.from(pendingReviewDeltas.entries());
    pendingReviewDeltas.clear();
    beforeAssistantDelta();
    store().mutateSessionStreaming(chatId, (msg) => {
      for (const [reviewId, delta] of deltas) {
        appendReviewDelta(msg.content, reviewId, delta);
      }
    });
  };
  const enqueueReviewDelta = (reviewId: string, delta: string) => {
    pendingReviewDeltas.set(reviewId, `${pendingReviewDeltas.get(reviewId) ?? ''}${delta}`);
    if (reviewDeltaTimer === undefined) {
      reviewDeltaTimer = window.setTimeout(flushReviewDeltas, 120);
    }
  };

  const onBackgroundTerminal = (status: AgentStreamRunStatus) => {
    const existing = store().sessions[chatId]?.streamingMsg;
    if (existing) {
      const msg = cloneMessageForRender(existing);
      finalizeStreamingThinking(msg.content);
      if (status !== 'suspended') finalizeRunningTools(msg.content, status === 'success');
      finalizeRunningReviews(msg.content);
      msg.completedAt = status !== 'suspended' ? Date.now() : undefined;
      if (hasRenderableAssistantContent(msg)) {
        store().finalizeStreamingTurn(chatId, msg);
      } else {
        store().clearStreamingState(chatId);
      }
    } else {
      store().clearStreamingState(chatId);
    }
    if (clearResumeRunIdOnBackgroundTerminal) {
      chatRunManager.setResumeRunId(chatId, null);
    }
    store().setSessionFlags(chatId, { sending: false, streaming: false });
    store().setSessionProgress(chatId, null);
    store().markSessionHistoryStale(chatId);
    if (shouldDismissClarificationForTerminal(status)) {
      fq.dismissClarifyForSession(chatId);
      fq.refreshSecretRequestsForSession?.(chatId);
    }
    void reloadSessionSnapshot();
  };

  const callbacks: MessagingCallbacks = {
    onTextSurface: (textSurface) => {
      if (store().sessions[chatId]?.streamingMsg?.textSurface === textSurface) return;
      beforeAssistantDelta();
      store().mutateSessionStreaming(chatId, (message) => { message.textSurface = textSurface; });
    },
    onReplayGap: reloadSessionSnapshot,
    onUserMessage: (message) => {
      if (message.clientMessageId) {
        flushReviewDeltas();
      } else if (!shouldApplyStreamUpdate(chatId)) return;
      store().appendUserMessageIfMissing(chatId, message);
    },
    onStreamStart: (turnId, startsNewBubble, taskTrigger, asyncHandleTrigger) => {
      markChatRunRunning(chatId);
      beforeAssistantDelta();
      if (taskTrigger) store().updateSessionMessages(chatId, (messages) =>
        dedupeTaskTriggerMessages([...messages, { role: 'task', content: [], taskTrigger, turnId, timestamp: Date.now() }]));
      if (asyncHandleTrigger) store().updateSessionMessages(chatId, (messages) =>
        dedupeTaskTriggerMessages([...messages, { role: 'task', content: [], asyncHandleTrigger, turnId, timestamp: Date.now() }]));
      store().updateSessionMessages(
        chatId,
        (messages) => claimLatestUnassignedUserTurn(messages, turnId),
      );
      store().mutateSessionStreaming(chatId, (message) => {
        message.turnId = turnId;
        if (startsNewBubble) message.startsNewBubble = true;
      });
      store().setSessionFlags(chatId, { streaming: true });
    },
    onToken: (delta, messageId, offset) => {
      clearRecoveryProgress();
      beforeAssistantDelta();
      store().appendStreamingText(chatId, delta, messageId, offset, reconcileHydratedAssistantText);
    },
    onAssistantMessageEnd: (messageId, presentation, usage) => {
      beforeAssistantDelta();
      store().mutateSessionStreaming(chatId, (msg) => {
        finishTextSegment(msg.content, messageId, presentation);
        if (usage) msg.usage = usage;
      });
    },
    onThinking: (c, isDelta, messageId) => {
      clearRecoveryProgress();
      beforeAssistantDelta();
      store().mutateSessionStreaming(chatId, (msg) => {
        if (!isDelta && c === '') startThinkingSegment(msg.content);
        else appendThinkingDelta(msg.content, c, isDelta, messageId);
      });
    },
    onThinkingEnd: (messageId) => {
      beforeAssistantDelta();
      store().mutateSessionStreaming(chatId, (msg) => {
        finalizeStreamingThinking(msg.content, messageId);
      });
    },
    onToolStart: (toolName, args, toolCallId, startedAt, activity, metadata) => {
      clearRecoveryProgress();
      beforeAssistantDelta();
      store().mutateSessionStreaming(chatId, (msg) => {
        appendToolStart(msg.content, toolName, args, toolCallId, startedAt, activity, metadata);
      });
      store().setSessionFlags(chatId, { streaming: true });
    },
    onToolEnd: (toolName, isErr, result, toolCallId, completedAt, activity, metadata, generatedMediaId) => {
      beforeAssistantDelta();
      store().mutateSessionStreaming(chatId, (msg) => {
        completeTool(msg.content, toolName, isErr, result, toolCallId, completedAt, activity, metadata);
        if (!isErr && generatedMediaId && !msg.generatedMediaIds?.includes(generatedMediaId)) {
          msg.generatedMediaIds = [...(msg.generatedMediaIds ?? []), generatedMediaId];
        }
      });
    },
    onToolUpdate: (toolName, toolCallId, details) => {
      beforeAssistantDelta();
      store().mutateSessionStreaming(chatId, (msg) => {
        updateToolDetails(msg.content, toolName, toolCallId, details);
      });
    },
    onTaskPlanUpdated: (taskPlan) => {
      store().setSessionTaskPlan(chatId, taskPlan);
    },
    onTurnOutcome: (outcome) => {
      beforeAssistantDelta();
      store().mutateSessionStreaming(chatId, (message) => {
        message.outcome = outcome;
      });
    },
    onReview: ({ review }) => {
      beforeAssistantDelta();
      store().mutateSessionStreaming(chatId, (msg) => {
        appendReview(msg.content, review);
      });
      if (shouldApplyStreamUpdate(chatId)) {
        store().setSessionFlags(chatId, { streaming: true });
      }
    },
    onReviewStart: (review) => {
      beforeAssistantDelta();
      store().mutateSessionStreaming(chatId, (msg) => {
        startReview(msg.content, review);
      });
      if (shouldApplyStreamUpdate(chatId)) {
        store().setSessionFlags(chatId, { streaming: true });
      }
    },
    onReviewDelta: ({ reviewId, delta }) => {
      enqueueReviewDelta(reviewId, delta);
    },
    onReviewEnd: ({ reviewId, status, message }) => {
      flushReviewDeltas();
      beforeAssistantDelta();
      store().mutateSessionStreaming(chatId, (msg) => {
        finishReview(msg.content, reviewId, status, message);
      });
    },
    onProgress: (p) => {
      store().setSessionProgress(chatId, p);
    },
    onTtsAudio: (p) => {
      if (!shouldApplyStreamUpdate(chatId)) return;
      store().appendAttachmentToCurrentAssistant(chatId, {
        name: p.name,
        mimeType: p.mimeType,
        type: 'voice' as const,
        uri: p.uri,
        size: 0,
      }, {
        attachTo: p.attachTo,
        messageId: p.messageId,
      });
    },
    onCompaction: (state: CompactionState) => {
      if (!shouldApplyStreamUpdate(chatId)) return;
      const m = messages(useLocaleStore.getState().language).chat;
      if (state.status === 'started') {
        store().setSessionProgress(chatId, {
          stage: 'compaction',
          message: m.compactingContext,
          timestamp: Date.now(),
        });
      } else if (state.status === 'completed') {
        const saved =
          state.tokensBefore && state.tokensAfter
            ? ` (${m.contextTokensFreed.replace(
                '{{count}}',
                String(Math.round((state.tokensBefore - state.tokensAfter) / 1000)),
              )})`
            : '';
        store().setSessionProgress(chatId, {
          stage: 'compaction',
          message: `${m.contextCompacted}${saved}`,
          timestamp: Date.now(),
        });
      } else {
        store().setSessionProgress(chatId, null);
      }
    },
    onClarifyRequest: fq.makeOnClarifyRequest(chatId),
    onSecretRequest: fq.makeOnSecretRequest?.(chatId),
    onSessionConfigUpdated: () => {
      store().patchSessionMeta(chatId, { modelConfigSaving: true });
      void sessionMgrRef.current.loadSessionAgentConfig(chatId)
        .then((cfg) => patchSessionAgentConfigView(chatId, cfg))
        .catch(() => {})
        .finally(() => store().patchSessionMeta(chatId, { modelConfigSaving: false }));
    },
    onResult: ({ status }) => {
      flushReviewDeltas();
      const visible = shouldApplyStreamUpdate(chatId);
      if (chatRunManager.takeUserAborted(chatId) || status === 'cancelled') {
        clearChatRunPresence(chatId);
        if (visible) finalizeMessage(chatId, status);
        else onBackgroundTerminal(status);
        return;
      }
      if (status === 'error') {
        markChatRunFailed(chatId, !visible);
        if (!visible) {
          onBackgroundTerminal(status);
          return;
        }
        finalizeMessage(chatId, status);
        reloadSessionSnapshot();
        return;
      }
      if (status === 'suspended') markChatRunWaiting(chatId);
      else markChatRunCompleted(chatId, !visible);
      if (!visible) {
        onBackgroundTerminal(status);
        return;
      }
      if (shouldDismissClarificationForTerminal(status)) {
        fq.refreshSecretRequestsForSession?.(chatId);
      }
      finalizeMessage(chatId, status);
    },
    onError: (msg) => {
      flushReviewDeltas();
      const visible = shouldApplyStreamUpdate(chatId);
      markChatRunFailed(chatId, !visible);
      if (!visible) {
        onBackgroundTerminal('error');
        return;
      }
      // Preserve partial output when the final failure arrives.
      finalizeMessage(chatId, 'error');
      if (clearResumeRunIdOnVisibleError) {
        chatRunManager.setResumeRunId(chatId, null);
      }
      store().setSessionFlags(chatId, { sending: false, streaming: false });
      store().setSessionProgress(chatId, null);
      setError(msg);
      fq.dismissClarifyForSession(chatId);
      fq.refreshSecretRequestsForSession?.(chatId);
    },
  };
  return Object.fromEntries(Object.entries(callbacks).map(([name, callback]) => [name, (...args: unknown[]) => {
    if (isCurrentRun()) return Reflect.apply(callback, undefined, args);
  }])) as MessagingCallbacks;
}

/** Read streaming bubble from store (for finalize / tests). */
export function readStreamingBubbleFromStore(chatId: string): Message | null {
  const bubble = useChatSessionStore.getState().sessions[chatId]?.streamingMsg;
  return bubble ? cloneMessageForRender(bubble) : null;
}
