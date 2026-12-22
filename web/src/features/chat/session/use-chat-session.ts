import useSWR from 'swr';
import {
  CONFIGURED_MODELS_SWR_KEY,
  fetchConfiguredModelsCached,
  getCachedAgentRuntimeModelsSync,
  getCachedConfiguredModelsSync,
} from '../api/registry-api';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useGatewayStore } from '@/stores/gateway-store';
import { chooseModelThinking, modelPreferenceForAgent, type AppContextEnvelope } from '@xopcai/gateway-contract';

import {
  DEFAULT_THINKING,
} from '@/features/chat/session/chat-session-defaults';
import {
  detachChatViewOnly,
  selectDisplayMessages,
  shouldApplyStreamUpdateToView,
  shouldRestoreLiveCacheToView,
} from '@/features/chat/session/chat-session-view';
import { useChatSessionShell } from '@/features/chat/rendering/use-chat-render-state';
import { chatRunManager } from '@/features/chat/session/chat-run-manager';
import {
  getSessionMessages,
  isSessionSliceLive,
  useChatSessionStore,
} from '@/features/chat/session/chat-session-store';
import { hasPendingAgentRunForChat, setPendingAgentRun } from '@/features/chat/messages/message-sender';
import type { PendingFollowUp } from '@/features/chat/follow-up/pending-follow-up.types';
import type { ComposerContextRef } from '@/features/chat/composer/composer.types';
import { SessionManager, type SessionTimelineItem } from '@/features/chat/session/session-manager';
import { patchSessionAgentConfigView } from '@/features/chat/session/patch-session-agent-config-view';
import { isSessionModelReady } from './session-model-ready';
import { resetChatViewState } from '@/features/chat/session/reset-chat-view-state';
import { resolveChatConversationPhase } from '@/features/chat/session/chat-conversation-phase';
import { useChatFollowUpClarify } from '@/features/chat/session/use-chat-follow-up-clarify';
import { useChatSecretRequests } from '@/features/chat/secrets/use-chat-secret-requests';
import { useChatSessionAgents } from '@/features/chat/session/use-chat-session-agents';
import { useChatSessionInit } from '@/features/chat/session/use-chat-session-init';
import { usePreparedSessionModel } from '@/features/chat/session/use-prepared-session-model';
import { useChatSessionLoad } from '@/features/chat/session/use-chat-session-load';
import { focusedConversationIdRef, useChatSessionRoute } from '@/features/chat/session/use-chat-session-route';
import { useChatSessionStreaming } from '@/features/chat/session/use-chat-session-streaming';
import { useChatSessionWindowEvents } from '@/features/chat/session/use-chat-session-window-events';
import { readNewSessionPreferences } from '@/features/chat/session/new-session-preferences';
import type { Project } from '@/features/projects/api';

/** @see docs/design/technical/new-session-preferences.md */
export function useChatSession(options?: { fixedConversationId?: string; taskId?: string; personal?: boolean }) {
  const navigate = useNavigate();
  const {
    isNewRoute,
    forceNewChat,
    decodedKey,
    viewConversationId,
    routedFocusedConversationId,
    routeConversationIdRef,
    locationKey,
    locationSearch,
    locationState,
  } = useChatSessionRoute(options?.fixedConversationId);

  const [sessionManager] = useState(() => new SessionManager());
  const sessionMgrRef = useRef(sessionManager);
  const loadingSessionRef = useRef(false);
  const sendingRef = useRef(false);
  const streamingRef = useRef(false);
  const thinkingSupportGenRef = useRef(0);
  const streamBusyRef = useRef(false);
  const gatewayUrl = useGatewayStore(state => state.baseUrl);
  const [timeline, setTimeline] = useState<{ scope: string; items: SessionTimelineItem[] }>();

  const sendMessageRef = useRef<
    (
      content: string,
      attachments?: PendingFollowUp['attachments'],
      levelOverride?: string,
      contextRefs?: ComposerContextRef[],
      replaceTurnId?: string,
      appContext?: AppContextEnvelope,
      onDispatched?: (clientSubmissionId: string, messageRenderKey?: string) => void,
      replaceClientSubmissionId?: string,
    ) => Promise<void | boolean>
  >(async () => {});
  const onEmptySessionAgentChangeRef = useRef<
    (conversationId: string, agentId: string, nextExternalAgentId?: string | null) => Promise<boolean>
  >(async () => false);
  const updateEmptySessionAgent = useCallback(
    (conversationId: string, agentId: string, nextExternalAgentId?: string | null) =>
      onEmptySessionAgentChangeRef.current(conversationId, agentId, nextExternalAgentId),
    [],
  );

  const focusedConversationId = routedFocusedConversationId;
  const initLoading = useChatSessionStore((s) => s.initLoading);
  const loadingMore = useChatSessionStore((s) => Boolean(focusedConversationId && s.loadingHistory.has(focusedConversationId)));
  const shellError = useChatSessionStore((s) => s.shellError);
  /** URL is visible-session truth; do not read the store via lagging `focusedConversationId`. */
  const visibleConversationId = viewConversationId;
  const sessionSlice = useChatSessionShell(visibleConversationId);

  const streamLive = visibleConversationId ? isSessionSliceLive(sessionSlice) : false;
  const streaming = streamLive ? (sessionSlice?.streaming ?? false) : false;
  const sending = streamLive ? (sessionSlice?.sending ?? false) : false;
  const progress = streamLive ? (sessionSlice?.progress ?? null) : null;
  const taskPlan = streamLive ? (sessionSlice?.taskPlan ?? null) : null;
  const hasMore = sessionSlice?.hasMore ?? false;
  const sessionName = sessionSlice?.name ?? null;
  const sessionModel = sessionSlice?.model ?? '';
  const modelRegistry = useSWR(CONFIGURED_MODELS_SWR_KEY, fetchConfiguredModelsCached, {
    revalidateOnFocus: false,
    fallbackData: getCachedConfiguredModelsSync(),
  });
  const hasConfiguredModels = (modelRegistry.data?.length ?? 0) > 0;
  const modelConfigSaving = sessionSlice?.modelConfigSaving ?? false;
  const thinkingLevel = sessionSlice?.thinkingLevel ?? DEFAULT_THINKING;
  const reasoningLevel = sessionSlice?.reasoningLevel ?? 'on';
  const modelSupportsThinking = sessionSlice?.modelSupportsThinking ?? false;
  const effectiveWorkspacePath = sessionSlice?.effectiveWorkspacePath ?? '';
  const workspaceSource = sessionSlice?.workspaceSource ?? 'agent_default_root';
  const userContextMode = sessionSlice?.userContextMode ?? 'enabled';
  const serviceTier = sessionSlice?.serviceTier ?? 'default';

  const prevHasConfiguredModelsRef = useRef(hasConfiguredModels);
  const prevConfigRunBusyRef = useRef(sending || streaming);
  useEffect(() => {
    const busy = sending || streaming;
    const modelsChanged = prevHasConfiguredModelsRef.current !== hasConfiguredModels;
    const runJustSettled = prevConfigRunBusyRef.current && !busy;
    prevHasConfiguredModelsRef.current = hasConfiguredModels;
    prevConfigRunBusyRef.current = busy;
    if (!visibleConversationId || busy) return;
    // Initial configuration is already requested alongside history.
    if (!modelsChanged && !runJustSettled) return;
    void sessionMgrRef.current.loadSessionAgentConfig(visibleConversationId)
      .then((cfg) => patchSessionAgentConfigView(visibleConversationId, cfg)).catch(() => undefined);
  }, [visibleConversationId, sending, streaming, hasConfiguredModels]);

  useEffect(() => {
    const refresh = (event: Event) => {
      const key = (event as CustomEvent<{ conversationId: string }>).detail.conversationId;
      void sessionMgrRef.current.loadSessionAgentConfig(key).then((cfg) => patchSessionAgentConfigView(key, cfg)).catch(() => undefined);
    };
    const refreshOnProjectChange = (event: Event) => {
      const detail = (event as CustomEvent<{ key?: string; projectId?: string | null }>).detail;
      const sessionKey = detail?.key;
      if (!sessionKey || !('projectId' in detail) || sessionKey !== visibleConversationId) return;
      void sessionMgrRef.current.loadSessionAgentConfig(sessionKey).then((cfg) => patchSessionAgentConfigView(sessionKey, cfg)).catch(() => undefined);
    };
    window.addEventListener('session-model-config-stale', refresh);
    window.addEventListener('session-updated', refreshOnProjectChange);
    return () => {
      window.removeEventListener('session-model-config-stale', refresh);
      window.removeEventListener('session-updated', refreshOnProjectChange);
    };
  }, [visibleConversationId]);

  useEffect(() => {
    sendingRef.current = sending;
    streamingRef.current = streaming;
  }, [sending, streaming]);

  const {
    token,
    chatAgentsData,
    resolveAgentIdForPost,
    onChatAgentChange,
    pendingHandoffTargetAgentId,
    cancelPendingHandoff,
    startBlankChatWithAgent,
    startBlankChatWithPendingAgent,
    completePendingHandoffNavigation,
    displayAgentId,
    showChatAgentSelector,
    selectableAgents,
    currentSessionProjectId,
  } = useChatSessionAgents({
    navigate,
    personal: options?.personal,
    conversationIdRef: focusedConversationIdRef,
    conversationId: focusedConversationId,
    isNewRoute,
    hasMessages: Boolean(sessionSlice && !sessionSlice.localDraft && sessionSlice.messages.length > 0),
    locationState,
    locationSearch,
    onUpdateEmptySessionAgent: updateEmptySessionAgent,
  });
  const currentExternal = chatAgentsData?.items.some(agent => agent.id === displayAgentId && Boolean(agent.execution));
  const modelConfigReady = currentExternal
    ? Boolean(sessionSlice && (sessionSlice.localDraft || sessionSlice.configVersion !== undefined))
    : isSessionModelReady(sessionSlice, modelRegistry.data);

  const sessionRoutePending = Boolean(decodedKey !== undefined && focusedConversationId !== decodedKey);
  const sessionContentLoading = Boolean(
    token && decodedKey && !shellError && sessionSlice?.historyStatus !== 'ready' && !sessionRoutePending,
  );
  const showSessionLoading = useMemo(
    () => initLoading && (focusedConversationId == null || decodedKey === undefined),
    [initLoading, focusedConversationId, decodedKey],
  );
  const conversationPhase = resolveChatConversationPhase({
    isNewRoute,
    sessionRoutePending,
    showSessionLoading,
    sessionContentLoading,
    messageCount: sessionSlice?.messages.length ?? 0,
  });

  const fromAgentEditor = isNewRoute && (locationState as { fromAgentEditor?: boolean } | null)?.fromAgentEditor === true;
  const navigateToSession = useCallback(
    (key: string, replace = false, search?: string) => {
      const s = search ?? '';
      navigate({ pathname: `/chat/${encodeURIComponent(key)}`, search: s }, {
        replace,
        ...(fromAgentEditor ? { state: { fromAgentEditor: true } } : {}),
      });
    },
    [fromAgentEditor, navigate],
  );

  const shouldApplyStreamUpdate = useCallback((streamConversationId: string) => {
    return shouldApplyStreamUpdateToView({
      streamConversationId,
      routeConversationId: routeConversationIdRef.current,
    });
  }, [routeConversationIdRef]);

  const resetVisibleChatShell = useCallback(() => {
    resetChatViewState({ sendingRef, streamingRef });
  }, []);

  const fq = useChatFollowUpClarify({
    conversationId: focusedConversationId,
    personal: options?.personal,
    decodedKey,
    conversationIdRef: focusedConversationIdRef,
    sendingRef,
    streamingRef,
    modelSupportsThinking,
    thinkingLevel,
    shouldApplyStreamUpdate,
  });

  const secretRequests = useChatSecretRequests({
    conversationId: focusedConversationId,
    decodedKey,
    conversationIdRef: focusedConversationIdRef,
    sendingRef,
    streamingRef,
    shouldApplyStreamUpdate,
  });

  const fqForStreaming = useMemo(
    () => ({
      ...fq,
      makeOnSecretRequest: secretRequests.makeOnSecretRequest,
      refreshSecretRequestsForSession: secretRequests.refreshForSession,
    }),
    [fq, secretRequests.makeOnSecretRequest, secretRequests.refreshForSession],
  );

  const detachForNewConversation = useCallback(() => {
    fq.clearVisibleClarify();
    secretRequests.clearVisibleSecretRequests();
    const key = focusedConversationIdRef.current;
    if (key) chatRunManager.resetRunTracking(key);
    detachChatViewOnly(resetVisibleChatShell);
  }, [fq.clearVisibleClarify, secretRequests.clearVisibleSecretRequests, focusedConversationIdRef, resetVisibleChatShell]);

  const {
    refreshModelThinkingSupport,
    pollSessionNameAfterTurn,
    applyLoadedSessionSnapshot,
    loadSessionById,
    loadMoreMessages,
    onSessionModelChange,
    onSessionThinkingLevelChange,
    onSessionWorkingDirectoryChange,
    onSessionServiceTierChange,
    onSessionProjectChange,
    onEmptySessionAgentChange,
    createNewSession,
    resetCurrentSession,
  } = useChatSessionLoad({
    sessionMgrRef,
    routeConversationIdRef,
    sendingRef,
    streamingRef,
    loadingSessionRef,
    thinkingSupportGenRef,
    navigateToSession,
    resolveAgentIdForPost,
    detachForNewConversation,
    conversationId: focusedConversationId,
    sessionAgentId: displayAgentId,
    externalAgentId: currentExternal ? displayAgentId : undefined,
    currentProjectId: currentSessionProjectId,
    hasMore,
    taskId: options?.taskId,
  });

  // Prefetched sessions already have a config and skip the normal load callback.
  useEffect(() => {
    if (focusedConversationId && sessionModel) void refreshModelThinkingSupport(sessionModel);
  }, [focusedConversationId, sessionModel, refreshModelThinkingSupport]);

  const restoreLiveCacheIfNeeded = useCallback((key: string) => {
    if (
      !shouldRestoreLiveCacheToView({
        cacheConversationId: key,
        routeConversationId: routeConversationIdRef.current,
      })
    ) {
      return false;
    }
    const snap = useChatSessionStore.getState().sessions[key];
    if (!snap) return false;
    const cacheLive = isSessionSliceLive(snap);
    if (!cacheLive && !hasPendingAgentRunForChat(key) && !chatRunManager.isStreamingFor(key)) {
      return false;
    }
    sendingRef.current = snap.sending;
    streamingRef.current = snap.streaming;
    return true;
  }, [routeConversationIdRef]);

  const {
    tryResumeAgentRun,
    sendMessage,
    replaceLatestUserTurn,
    abort, settleStoppedRun,
    deleteMessageRound,
    retryUserMessageRound,
  } =
    useChatSessionStreaming({
      conversationId: focusedConversationId,
      taskId: options?.taskId,
      externalAgentId: currentExternal ? displayAgentId : null,
      thinkingLevel,
      modelSupportsThinking,
      conversationIdRef: focusedConversationIdRef,
      sendingRef,
      streamingRef,
      sessionMgrRef,
      sendMessageRef,
      shouldApplyStreamUpdate,
      fq: fqForStreaming,
      applyLoadedSessionSnapshot,
      loadSessionById,
      resetCurrentSession,
      pollSessionNameAfterTurn,
    });

  useEffect(() => {
    if (isNewRoute) {
      detachForNewConversation();
    }
  }, [isNewRoute, detachForNewConversation]);

  const displayMessages = useMemo(
    () =>
      selectDisplayMessages({
        viewConversationId,
        conversationId: visibleConversationId,
        messages: sessionSlice?.messages ?? [],
        streamingMsg: streamLive ? (sessionSlice?.streamingMsg ?? null) : null,
      }),
    [viewConversationId, visibleConversationId, sessionSlice?.messages, sessionSlice?.streamingMsg, streamLive],
  );

  const adoptEmptySession = useCallback((key: string, name: string | null) => {
    useChatSessionStore.getState().setCommittedSnapshot(key, { messages: [], hasMore: false, name });
    resetVisibleChatShell();
  }, [resetVisibleChatShell]);

  const patchInitUi = useCallback((patch: { loading?: boolean; error?: string | null }) => {
    const store = useChatSessionStore.getState();
    if (patch.loading !== undefined) store.setInitLoading(patch.loading);
    if (patch.error !== undefined) store.setShellError(patch.error);
  }, []);

  const timelineScope = JSON.stringify([gatewayUrl, token, focusedConversationId, options?.taskId]);
  const loadTimelineById = useCallback(
    async (key: string) => {
      try {
        const items = await sessionMgrRef.current.loadTimeline(key, options?.taskId);
        if (routeConversationIdRef.current !== key) return;
        const scope = JSON.stringify([gatewayUrl, token, key, options?.taskId]);
        setTimeline(previous => previous?.scope === scope && previous.items === items ? previous : { scope, items });
      } catch {
        if (routeConversationIdRef.current === key) {
          setTimeline(undefined);
        }
      }
    },
    [routeConversationIdRef, options?.taskId, token, gatewayUrl],
  );

  // The outline reads the full transcript on the Gateway. Restore any cached outline immediately
  // and defer the background sync slightly so it never contends with the initial switch paint.
  const historyReady = sessionSlice?.historyStatus === 'ready';
  const timelineItems = useMemo(() => {
    if (isNewRoute || !focusedConversationId || !historyReady) return [];
    if (timeline?.scope === timelineScope) return timeline.items;
    return (!options?.taskId && sessionManager.getCachedTimeline(focusedConversationId)) || [];
  }, [focusedConversationId, historyReady, isNewRoute, options?.taskId, sessionManager, timeline, timelineScope]);
  useEffect(() => {
    if (isNewRoute || !focusedConversationId || !historyReady) return;
    const timer = window.setTimeout(() => {
      void loadTimelineById(focusedConversationId);
    }, 160);
    return () => window.clearTimeout(timer);
  }, [focusedConversationId, historyReady, isNewRoute, loadTimelineById, options?.taskId]);

  useChatSessionWindowEvents({
    conversationId: focusedConversationId,
    conversationIdRef: focusedConversationIdRef,
    sendingRef,
    streamingRef,
    sessionMgrRef,
    loadSessionById,
    loadTimelineById,
    applyAgentConfig: patchSessionAgentConfigView,
  });

  const projectPreparation = useChatSessionInit({
    token,
    isNewRoute,
    forceNewChat,
    temporary: (locationState as { temporary?: boolean } | null)?.temporary === true,
    requestedAgentId: typeof (locationState as { agentId?: unknown } | null)?.agentId === 'string'
      ? (locationState as { agentId: string }).agentId : undefined,
    prefetchedProject: (locationState as { prefetchedProject?: Project | null } | null)?.prefetchedProject ?? null,
    decodedKey,
    locationKey,
    locationSearch,
    sessionMgrRef,
    resolveAgentIdForPost,
    navigateToSession,
    loadSessionById,
    tryResumeAgentRun,
    restoreLiveCacheIfNeeded,
    adoptEmptySession,
    applyAgentConfig: patchSessionAgentConfigView,
    patchInitUi,
  });
  const preparedAgent = chatAgentsData?.items.find(agent => agent.id === projectPreparation?.agentId);
  const preparedExternalRuntime = preparedAgent?.execution;
  const preparedDefaultApprovalTier = preparedAgent?.execution
    ? (preparedAgent.permissionMode === 'ask' ? 'ask' : preparedAgent.permissionMode === 'auto_edit' ? 'auto' : 'full')
    : undefined;
  const preparedModel = usePreparedSessionModel(
    projectPreparation,
    preparedExternalRuntime,
    Boolean(chatAgentsData),
    preparedDefaultApprovalTier,
  );
  useEffect(() => {
    if (projectPreparation && preparedModel.error) {
      useChatSessionStore.getState().setShellError(preparedModel.error instanceof Error
        ? preparedModel.error.message : 'Failed to load model configuration');
    }
  }, [projectPreparation, preparedModel.error]);

  useEffect(() => {
    const onRunStarted = (e: Event) => {
      const detail = (e as CustomEvent<{ conversationId?: string; runId?: string }>).detail;
      const streamConversationId = detail?.conversationId;
      const runId = detail?.runId;
      if (!streamConversationId || !runId?.trim()) return;
      setPendingAgentRun(streamConversationId, runId);
      chatRunManager.setResumeRunId(streamConversationId, runId);
      if (!shouldApplyStreamUpdate(streamConversationId)) return;
      if (chatRunManager.isTrackingRun(streamConversationId, runId)) return;

      queueMicrotask(() => {
        if (!shouldApplyStreamUpdate(streamConversationId)) return;
        if (chatRunManager.isTrackingRun(streamConversationId, runId)) return;
        void tryResumeAgentRun(streamConversationId, getSessionMessages(streamConversationId));
      });
    };
    window.addEventListener('run-started', onRunStarted);
    return () => window.removeEventListener('run-started', onRunStarted);
  }, [tryResumeAgentRun, shouldApplyStreamUpdate]);

  useEffect(() => {
    const busy = streaming || sending;
    const wasBusy = streamBusyRef.current;
    streamBusyRef.current = busy;
    if (!wasBusy || busy) return;

    const key = focusedConversationIdRef.current;
    if (!key) return;
    queueMicrotask(() => {
      if (!key || !shouldApplyStreamUpdate(key)) return;
      if (chatRunManager.isStreamingFor(key)) return;
      if (!hasPendingAgentRunForChat(key)) return;
      void tryResumeAgentRun(key, getSessionMessages(key));
    });
  }, [streaming, sending, tryResumeAgentRun, shouldApplyStreamUpdate]);

  sendMessageRef.current = sendMessage;
  onEmptySessionAgentChangeRef.current = onEmptySessionAgentChange;

  const optimisticNewSessionConfig = useMemo(() => {
    const shouldEstimate = isNewRoute
      || (!sessionModel && sessionSlice?.messages.length === 0 && sessionSlice?.configVersion === undefined);
    if (!shouldEstimate || !displayAgentId) return null;
    const pref = modelPreferenceForAgent(readNewSessionPreferences(), displayAgentId);
    if (currentExternal) {
      const cached = getCachedAgentRuntimeModelsSync(displayAgentId);
      const models = cached?.models ?? [];
      const prefModel = pref?.modelRef ? models.find((m) => m.id === pref.modelRef) : undefined;
      const defaultModel = cached?.defaultModel ? models.find((m) => m.id === cached.defaultModel) : undefined;
      const selected = prefModel ?? defaultModel ?? models[0];
      const model = selected?.id ?? pref?.modelRef ?? cached?.defaultModel ?? '';
      const thinking = selected?.thinking
        ? chooseModelThinking(selected.thinking, pref?.thinkingLevel, pref?.thinkingByModel?.[model])
        : pref?.thinkingLevel ?? DEFAULT_THINKING;
      return model ? { model, thinkingLevel: thinking } : null;
    }
    if (pref?.modelRef) {
      const models = modelRegistry.data ?? getCachedConfiguredModelsSync() ?? [];
      const selected = models.find((m) => m.id === pref.modelRef);
      if (!selected && !pref.modelRef.includes('/')) return null;
      const thinking = selected?.thinking
        ? chooseModelThinking(selected.thinking, pref.thinkingLevel, pref.thinkingByModel?.[selected.id])
        : pref.thinkingLevel ?? DEFAULT_THINKING;
      return { model: selected?.id ?? pref.modelRef, thinkingLevel: thinking };
    }
    return null;
  }, [
    isNewRoute,
    sessionModel,
    sessionSlice?.messages.length,
    sessionSlice?.configVersion,
    displayAgentId,
    currentExternal,
    modelRegistry.data,
  ]);

  return {
    auth: {
      hasToken: Boolean(token),
    },
    session: {
      projectPreparation: preparedModel.preparation,
      localDraft: sessionSlice?.localDraft === true,
      conversationId: focusedConversationId,
      sessionName,
      decodedKey,
      sessionRoutePending,
      sessionContentLoading,
      showSessionLoading,
      conversationPhase,
      loading: initLoading,
      sessionModel: projectPreparation
        ? preparedModel.model
        : isNewRoute
          ? (optimisticNewSessionConfig?.model ?? '')
          : (sessionModel || optimisticNewSessionConfig?.model || ''),
      modelConfigReady: projectPreparation ? preparedModel.ready : modelConfigReady,
      modelConfigSaving,
      thinkingLevel: projectPreparation
        ? preparedModel.thinkingLevel
        : (sessionModel ? thinkingLevel : (optimisticNewSessionConfig?.thinkingLevel ?? thinkingLevel)),
      onSessionThinkingLevelChange: projectPreparation ? preparedModel.onThinkingChange : onSessionThinkingLevelChange,
      onSessionWorkingDirectoryChange,
      onSessionProjectChange,
      serviceTier: projectPreparation ? preparedModel.serviceTier : serviceTier,
      onSessionServiceTierChange: projectPreparation ? preparedModel.onServiceTierChange : onSessionServiceTierChange,
      preparedApprovalPolicy: projectPreparation ? preparedModel.preparedApprovalPolicy : undefined,
      reasoningLevel,
      modelSupportsThinking: projectPreparation ? preparedModel.modelSupportsThinking : modelSupportsThinking,
      effectiveWorkspacePath,
      workspaceSource,
      userContextMode: projectPreparation?.temporary ? 'temporary' as const : userContextMode,
      hasMore,
      loadingMore,
      loadMoreMessages,
      onSessionModelChange: projectPreparation ? preparedModel.onModelChange : onSessionModelChange,
      createNewSession,
      sessionManager: sessionMgrRef.current,
    },
    messages: {
      items: displayMessages,
    },
    timeline: {
      items: timelineItems,
      refresh: loadTimelineById,
    },
    stream: {
      error: shellError,
      streaming,
      sending,
      progress,
      taskPlan,
      sendMessage,
      replaceLatestUserTurn,
      abort, settleStoppedRun,
      deleteMessageRound,
      retryUserMessageRound,
    },
    followUp: {
      composerMode: fq.composerMode, control: fq.control, controlPending: fq.controlPending, stopping: fq.stopping, stoppingForEditTurnId: fq.stoppingForEditTurnId,
      beginEditTurn: fq.beginEditTurn, cancelEditor: fq.cancelEditor, restoreEditor: fq.restoreEditor, markComposerHydrated: fq.markComposerHydrated, resumeQueue: fq.resumeQueue, sendQueuedInput: fq.sendQueuedInput,
      addPendingFollowUp: fq.addPendingFollowUp,
      pendingFollowUps: fq.pendingFollowUps,
      editingFollowUpId: fq.editingFollowUpId,
      beginEditFollowUp: fq.beginEditFollowUp,
      cancelEditFollowUp: fq.cancelEditFollowUp,
      commitEditFollowUp: fq.commitEditFollowUp,
      removePendingFollowUp: fq.removePendingFollowUp,
      movePendingFollowUp: fq.movePendingFollowUp,
      reorderPendingFollowUp: fq.reorderPendingFollowUp,
      steerPendingFollowUp: fq.steerPendingFollowUp,
      steeringFollowUpId: fq.steeringFollowUpId,
    },
    clarify: {
      clarifyPrompt: fq.clarifyPrompt,
      clarifySubmitting: fq.clarifySubmitting,
      clarifySubmitError: fq.clarifySubmitError,
      submitClarifyAnswer: fq.submitClarifyAnswer,
      letAgentDecideClarification: fq.letAgentDecideClarification,
      cancelClarification: fq.cancelClarification,
    },
    secretRequests: {
      requests: secretRequests.requests,
      pending: secretRequests.pending,
      answered: secretRequests.answered,
      submittingById: secretRequests.submittingById,
      errorsById: secretRequests.errorsById,
      respond: secretRequests.respond,
      clearError: secretRequests.clearError,
    },
    agents: {
      chatAgents: chatAgentsData,
      displayAgentId: projectPreparation?.agentId ?? displayAgentId,
      showChatAgentSelector,
      selectableAgents,
      onChatAgentChange,
      pendingHandoffTargetAgentId,
      cancelPendingHandoff,
      startBlankChatWithAgent,
      startBlankChatWithPendingAgent,
      completePendingHandoffNavigation,
    },
  };
}

export type UseChatSessionReturn = ReturnType<typeof useChatSession>;
