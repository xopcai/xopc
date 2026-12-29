import { startTransition, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import useSWR from 'swr';

import { ProgressiveBlur } from '@/components/ui/progressive-blur';
import { AutomationConfigurationContext } from '@/features/automations/automation-configuration-context';
import { AutomationConfigurationPanel } from '@/features/automations/automation-task-card';
import { ProductAutomationFeedback } from '@/features/automations/product-automation-feedback';
import { AssistanceCredentialHost } from '@/features/browser/assistance-credential-host';
import { ChatFloatingBrowserBar } from '@/features/browser/chat-floating-browser-bar';
import { AgentHandoffDialog } from '@/features/chat/agent-selection/agent-handoff-dialog';
import { ChatAgentSelector } from '@/features/chat/agent-selection/chat-agent-selector';
import { ChatRealtimeStatus } from '@/features/chat/agent-selection/chat-realtime-status';
import { SessionHandoffOutgoingStrip } from '@/features/chat/agent-selection/session-handoff-banner';
import {
  agentRuntimeModelsSwrKey,
  fetchAgentRuntimeModelsCached,
  getCachedAgentRuntimeModelsSync,
} from '@/features/chat/api/registry-api';
import { ChatComposerDock } from '@/features/chat/chat-composer-dock';
import { ChatPageHeaderRegistration } from '@/features/chat/chat-page-header-registration';
import {
  buildChatWelcomeOverlay,
  ChatHistoryLoadingSkeleton,
  ChatAssistantCalibrationCard,
  ChatViewportTopBanners,
} from '@/features/chat/chat-viewport-sections';
import { MAX_COMPOSER_CONTEXT_REFS } from '@/features/chat/composer/composer.types';
import { showComposerNotification } from '@/features/chat/composer/composer-notifications';
import type { TouchNextTurnSuggestion } from '@/features/chat/composer/chat-composer';
import type {
  ComposerAttachmentSummary,
  ComposerContextRef,
} from '@/features/chat/composer/composer.types';
import { ProjectDirectoryStatus } from '@/features/chat/composer/project-directory-status';
import type { ComposerDraftSeed } from '@/features/chat/composer/use-composer-editor';
import {
  FIRST_CONNECTION_COMPLETED_EVENT,
  type FirstConnectionCompletedDetail,
} from '@/features/chat/connections/first-connect-event';
import { FirstConnectFollowupCard } from '@/features/chat/connections/first-connect-followup-card';
import { pageContextDraftKey, pageContextDrafts } from '@/features/chat/context/page-context-draft';
import { PageContextPreview } from '@/features/chat/context/page-context-preview';
import { ChatFindBar } from '@/features/chat/find/chat-find-bar';
import { useChatFind } from '@/features/chat/find/use-chat-find';
import { AgentRunErrorBanner } from '@/features/chat/messages/agent-run-error-banner';
import { parseAgentRunError } from '@/features/chat/messages/agent-run-error-parser';
import {
  conversationPlanFromTaskPlanState,
  extractActiveTurnConversationPlan,
} from '@/features/chat/messages/conversation-plan';
import { isMediaTimelineId } from '@/features/chat/media-generation-replies';
import { MessageList, type ChatTimelineEntry } from '@/features/chat/messages/message-list';
import { NextTurnSuggestionChip } from '@/features/chat/messages/next-turn-suggestion-chip';
import { useAssistantSendTransition } from '@/features/chat/messages/use-assistant-send-transition';
import { launchComposerDraftFlyIn } from '@/features/chat/composer/draft-fly-in';
import { useChatProjectScope } from '@/features/chat/scope/use-chat-project-scope';
import { useChatScrollViewport } from '@/features/chat/scroll/use-chat-scroll-viewport';
import { useChatRunPresenceStore } from '@/features/chat/session/chat-run-presence-store';
import { useSessionUnreadAck } from '@/features/chat/session/use-session-unread-ack';
import { useReadAloudStore } from '@/features/voice/read-aloud-store';
import { useChatSessionStore } from '@/features/chat/session/chat-session-store';
import { useChatSession } from '@/features/chat/session/use-chat-session';
import { useChatSessionMetadata } from '@/features/chat/session/use-chat-session-metadata';
import {
  SourceNoteEmbeddedBanner,
  SourceNoteSaveDialog,
  useChatSourceNoteActions,
} from '@/features/chat/source-note-actions';
import { TaskSessionBanner } from '@/features/chat/task/task-session-banner';
import { preloadWorkspaceTerminalTab } from '@/features/chat/terminal/lazy-workspace-terminal-tab';
import { ChatTimelineRail } from '@/features/chat/timeline/chat-timeline-rail';
import { useChatAgentHandoff } from '@/features/chat/use-chat-agent-handoff';
import { useChatComposerSend } from '@/features/chat/use-chat-composer-send';
import { useChatMediaTimeline } from '@/features/chat/use-chat-media-timeline';
import {
  useChatRouteAutoSend,
  useChatRouteComposerHandoff,
} from '@/features/chat/use-chat-route-composer-handoff';
import type { Message } from '@/features/chat/messages/messages.types';
import {
  buildReplyTargetFromMessage,
  findMessageIndexByReplyId,
  type ComposerReplyTarget,
} from '@/features/chat/reply/message-reply-utils';
import { useChatTimelineScrollSync } from '@/features/chat/use-chat-timeline-scroll-sync';
import { useWelcomeIdeas } from '@/features/chat/welcome/use-welcome-ideas';
import { useWelcomeSuggestionContext } from '@/features/chat/welcome/use-welcome-suggestion-context';
import {
  buildWorkspaceBriefPrompt,
  type WelcomeIdeaItem,
} from '@/features/chat/welcome/welcome-ideas';
import { WelcomeIdeasList } from '@/features/chat/welcome/welcome-ideas-list';
import {
  buildWelcomeSpotlight,
  type WelcomeSuggestionSelection,
} from '@/features/chat/welcome/welcome-suggestions';
import {
  useExternalRuntimesFast,
  useQuickConnectExternalRuntime,
} from '@/features/agents/use-external-runtimes-discovery';
import { probeExternalAgentRuntime } from '@/features/settings/agents-admin-api';
import type { ExternalAgentKind } from '@/features/settings/types/agent-gateway';
import { useAssistantUnread } from '@/features/assistant/use-assistant-unread';
import { folderDisplayName } from '@/features/fs/directory-path-utils';
import { useDirectoryPicker } from '@/features/fs/use-directory-picker';
import { WorkingDirectoryPickerModal } from '@/features/fs/working-directory-picker-modal';
import { useTaskDetail } from '@/features/tasks/use-task-detail';
import { messages } from '@/i18n/messages';
import { Skeleton } from '@/components/ui/skeleton';
import { cn } from '@/lib/cn';
import { useMediaQuery } from '@/lib/use-media-query';
import { useGatewayStore } from '@/stores/gateway-store';
import { useLocaleStore } from '@/stores/locale-store';
import { useRightWorkspaceStore } from '@/stores/right-workspace-store';

export function ChatPage({
  beforeSend,
  prepareSendContext,
  onRunSettled,
  onRunningChange,
  composerPlaceholder,
  embeddedAttachmentHandoffId,
  draftSeed,
  autoSendSeed,
  welcomeIdeas: customWelcomeIdeas,
  sourceNoteInView = false,
  embedded = false,
  conversationId,
  taskId: boundTaskId,
  personal = false,
  personalWelcome,
  automationWorkspace = false,
  automationTimelineEntries,
  readOnly = false,
  onHistoryReady,
  automationExecution = false,
  initialTurnId,
  onInitialTurnLocated,
}: {
  embedded?: boolean;
  beforeSend?: () => Promise<boolean>;
  prepareSendContext?: () => Promise<ComposerContextRef | null>;
  onRunSettled?: () => void;
  onRunningChange?: (running: boolean) => void;
  composerPlaceholder?: string;
  embeddedAttachmentHandoffId?: string;
  draftSeed?: { id: number; text: string } | null;
  autoSendSeed?: { id: number; text: string } | null;
  welcomeIdeas?: readonly WelcomeIdeaItem[];
  sourceNoteInView?: boolean;
  automationWorkspace?: boolean;
  automationExecution?: boolean;
  initialTurnId?: string;
  onInitialTurnLocated?: (found: boolean) => void;
  readOnly?: boolean;
  onHistoryReady?: () => void;
  automationTimelineEntries?: ChatTimelineEntry[];
  conversationId?: string;
  taskId?: string;
  personal?: boolean;
  personalWelcome?: { name: string; addressAs?: string; opening?: string };
} = {}) {
  const language = useLocaleStore((s) => s.language);
  const m = messages(language);
  const token = useGatewayStore((s) => s.conversationId);
  const navigate = useNavigate();
  const location = useLocation();
  const { pathname } = location;
  const usesHeaderOverlay = personal || (!embedded && /^\/chat(?:\/|$)/.test(pathname));
  const [searchParams] = useSearchParams();

  const welcomeDraftSeq = useRef(0);
  const [welcomeDraftSeed, setWelcomeDraftSeed] = useState<ComposerDraftSeed | null>(null);
  const [injectedDraftSeed, setInjectedDraftSeed] = useState<{ id: number; text: string } | null>(null);
  useEffect(() => {
    setInjectedDraftSeed(draftSeed ?? null);
  }, [draftSeed]);

  const pushWelcomeDraftSeed = useCallback((text: string, preserveDraft?: boolean) => {
    welcomeDraftSeq.current += 1;
    setWelcomeDraftSeed({
      id: welcomeDraftSeq.current,
      text,
      ...(preserveDraft ? { preserveDraft: true } : {}),
    });
  }, []);

  const [personalCalibrationDismissed, setPersonalCalibrationDismissed] = useState(() =>
    Boolean(conversationId && window.localStorage.getItem(`personal-calibration:${conversationId}`)));

  const taskId = boundTaskId?.trim() || null;
  const { data: taskDetail } = useTaskDetail(taskId ?? '');
  const { auth, session, messages: msgSlice, timeline, stream, followUp, clarify, secretRequests, agents } = useChatSession({
    fixedConversationId: conversationId,
    taskId: taskId ?? undefined,
    personal,
  });
  const chatNavigation = location.state as { focusClarification?: string; personalSourceTurnId?: string } | null;
  const focusClarification = chatNavigation?.focusClarification;
  const personalSourceTurnId = personal ? chatNavigation?.personalSourceTurnId : undefined;
  const mediaTarget = searchParams.get('media');
  const mediaSourceId = isMediaTimelineId(mediaTarget) ? mediaTarget
    : isMediaTimelineId(personalSourceTurnId) ? personalSourceTurnId : undefined;
  const editingUserTurn = followUp.composerMode.kind === 'editTurn' ? followUp.composerMode : null;

  const readableHistoryReady = useChatSessionStore((state) => Boolean(
    session.conversationId
    && !state.shellError
    && state.sessions[session.conversationId]?.historyStatus === 'ready',
  ));
  useEffect(() => {
    if (readableHistoryReady && msgSlice.items.length > 0) onHistoryReady?.();
  }, [readableHistoryReady, msgSlice.items.length, onHistoryReady]);

  useLayoutEffect(() => {
    if ((!automationWorkspace && !automationExecution) || !session.conversationId) return;
    const id = session.conversationId;
    useRightWorkspaceStore.getState().setConversationIdOverride(id);
    return () => {
      if (useRightWorkspaceStore.getState().conversationIdOverride === id) {
        useRightWorkspaceStore.getState().setConversationIdOverride(null);
      }
    };
  }, [automationWorkspace, automationExecution, session.conversationId]);

  const skillDiscovery = !embedded && !taskId && searchParams.get('scene') === 'find-skills';
  const automationSetupRequested = automationWorkspace || searchParams.get('setup') === 'automation';
  const agentSetup = !embedded && !taskId && searchParams.get('agentSetup') === '1';
  const chatConversationId = session.decodedKey ?? session.conversationId;

  // Pre-warm the terminal bundle during idle time so the first terminal tab opens without a chunk stall.
  useEffect(() => {
    if ((embedded && !automationWorkspace) || !window.electronAPI?.terminal) return;
    const win = window as Window & {
      requestIdleCallback?: (callback: () => void, options?: { timeout: number }) => number;
      cancelIdleCallback?: (handle: number) => void;
    };
    if (typeof win.requestIdleCallback === 'function') {
      const handle = win.requestIdleCallback(() => preloadWorkspaceTerminalTab(), { timeout: 1500 });
      return () => win.cancelIdleCallback?.(handle);
    }
    const timer = window.setTimeout(() => preloadWorkspaceTerminalTab(), 600);
    return () => window.clearTimeout(timer);
  }, [automationWorkspace, embedded]);

  const {
    routeComposerSeedMarkerRef,
    skillQuery,
    draftQuery,
    autoSendQuery,
    launchFile,
  } = useChatRouteComposerHandoff({
    hasToken: auth.hasToken,
    automationWorkspace,
    pathname,
    searchParams,
    navigate,
    conversationId: session.conversationId,
    chatConversationId,
    projectPreparation: session.projectPreparation,
    showSessionLoading: session.showSessionLoading,
    sessionRoutePending: session.sessionRoutePending,
    pushWelcomeDraftSeed,
  });

  const markChatRunViewed = useChatRunPresenceStore((state) => state.markViewed);
  const chatRunUnread = useChatRunPresenceStore((state) => (
    chatConversationId ? state.runs[chatConversationId]?.unread : false
  ));
  useEffect(() => {
    if (chatConversationId && chatRunUnread) markChatRunViewed(chatConversationId);
  }, [chatConversationId, chatRunUnread, markChatRunViewed]);

  const { data: sessionMetadata } = useChatSessionMetadata(chatConversationId);
  const automationSetup = automationSetupRequested || Boolean(sessionMetadata?.identity?.customData?.automationSetup);
  // Media jobs and automation feedback start four independent requests. Let
  // the transcript reach paint before mounting them, except on direct links.
  const [paintedSession, setPaintedSession] = useState<string | null>(null);
  useEffect(() => {
    if (!readableHistoryReady || !chatConversationId) return;
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => startTransition(() => setPaintedSession(chatConversationId)));
    });
    return () => cancelAnimationFrame(frame);
  }, [chatConversationId, readableHistoryReady]);
  const showHistoryExtras = readableHistoryReady && (paintedSession === chatConversationId || !msgSlice.items.length);
  const videoAvailable = (!embedded || personal) && !taskId && !agentSetup && !automationSetup;
  const videoConversationId = videoAvailable && (showHistoryExtras || Boolean(mediaSourceId)) ? chatConversationId : null;
  const adjustVideoDraft = useCallback(() => {
    pushWelcomeDraftSeed(
      language === 'zh' ? '把视频草稿改成' : 'Adjust the video draft to ',
      true,
    );
  }, [language, pushWelcomeDraftSeed]);

  const {
    videoGeneration,
    musicTimeline,
    chatTimelineEntries,
    mediaSourceIndex,
    mediaSourceKnown,
  } = useChatMediaTimeline({
    videoConversationId,
    language,
    messages: msgSlice.items,
    chatBusy: stream.streaming || stream.sending,
    readOnly,
    onAdjustVideoDraft: adjustVideoDraft,
    automationTimelineEntries,
    answeredSecretRequests: secretRequests.answered,
    secretRequestLabels: m.chat.secretRequest,
    mediaSourceId,
    historyReady: readableHistoryReady,
    hasMoreHistory: session.hasMore,
  });

  const { draft: pendingVideoDraft, confirmDraft: confirmVideoDraft } = videoGeneration;
  const automationSetupBound = Boolean(
    (sessionMetadata?.identity?.customData?.automationSetup as { automationId?: string } | undefined)?.automationId,
  );

  const isCreatingSession = session.conversationPhase === 'creating-session';
  const isLoadingHistory = session.conversationPhase === 'loading-history';
  useAssistantUnread(personal && !isLoadingHistory ? chatConversationId : null, personal);
  useSessionUnreadAck(!personal && !isLoadingHistory && !isCreatingSession ? chatConversationId : null, !personal);
  const isSessionTransitioning = isCreatingSession || isLoadingHistory;

  const loadedProject = useChatProjectScope(chatConversationId, searchParams.get('projectId'));
  const scopedProject = session.projectPreparation?.project ?? loadedProject;

  const {
    handoffSubmitting,
    handoffError,
    setHandoffError,
    handleForkAssistantTurn,
    handleForkEditUserMessage,
    handleConfirmAgentHandoff,
    handleChatAgentSelect,
  } = useChatAgentHandoff({
    chatConversationId,
    sessionManager: session.sessionManager,
    agents,
    isSessionTransitioning,
    messageCount: msgSlice.items.length,
    userContextMode: session.userContextMode,
    projectId: scopedProject?.id ?? null,
    sessionModel: session.sessionModel,
    thinkingLevel: session.thinkingLevel,
    serviceTier: session.serviceTier,
    streaming: stream.streaming,
    sending: stream.sending,
    navigate,
    m,
  });

  const showComposerAgentSelector = !embedded && !personal && !automationWorkspace && !agentSetup && !taskId && agents.showChatAgentSelector;
  const { installedKinds: installedExternalKinds } = useExternalRuntimesFast(showComposerAgentSelector);
  const {
    connectingKind: connectingExternalKind,
    connect: quickConnectExternalRuntime,
  } = useQuickConnectExternalRuntime();
  const connectableExternalKinds = useMemo<ExternalAgentKind[]>(() => {
    const connectedKinds = new Set(
      agents.selectableAgents
        .map((item) => item.execution)
        .filter((kind): kind is ExternalAgentKind => Boolean(kind)),
    );
    return installedExternalKinds.filter((kind) => !connectedKinds.has(kind));
  }, [agents.selectableAgents, installedExternalKinds]);

  const handleQuickConnectExternalAgent = useCallback(async (kind: ExternalAgentKind) => {
    try {
      const result = await quickConnectExternalRuntime(kind);
      const probe = await probeExternalAgentRuntime({ kind }).catch(() => null);
      if (probe?.status === 'unauthenticated') {
        navigate(`/capabilities/agents/${encodeURIComponent(result.agentId)}`);
        return;
      }
      handleChatAgentSelect(result.agentId);
    } catch {
      navigate('/capabilities/agents?tab=external');
    }
  }, [handleChatAgentSelect, navigate, quickConnectExternalRuntime]);

  const latestMessage = msgSlice.items.at(-1);
  const showPersonalCalibration = personal && !personalCalibrationDismissed && !stream.streaming && !stream.sending
    && latestMessage?.role === 'assistant'
    && msgSlice.items.filter((item) => item.role === 'user').length === 1
    && msgSlice.items.filter((item) => item.role === 'assistant').length === 1
    && !msgSlice.items.some((item) => item.role === 'task');
  const dismissPersonalCalibration = (draft?: string) => {
    setPersonalCalibrationDismissed(true);
    if (conversationId) window.localStorage.setItem(`personal-calibration:${conversationId}`, '1');
    if (draft) pushWelcomeDraftSeed(draft);
  };

  const {
    scrollRef,
    composerDockRef,
    atBottom,
    following,
    registerListContentRef,
    scrollToBottom,
    showScrollToBottom,
    replySpaceRef,
    reserveReplySpace,
    onScroll: onChatViewportScroll,
  } = useChatScrollViewport({
    hasToken: auth.hasToken,
    linkedOriginPath: usesHeaderOverlay ? pathname : undefined,
    showSessionLoading: session.showSessionLoading,
    conversationId: session.conversationId,
    chatMessages: msgSlice.items,
    streaming: stream.streaming,
    hasMore: session.hasMore,
    loadingMore: session.loadingMore,
    loadMoreMessages: session.loadMoreMessages,
  });

  const cancelDraftFlyInRef = useRef<(() => void) | null>(null);
  useEffect(() => () => {
    cancelDraftFlyInRef.current?.();
    cancelDraftFlyInRef.current = null;
  }, [chatConversationId]);

  useEffect(() => {
    if (!automationWorkspace || !atBottom || !automationTimelineEntries?.length) return;
    const frame = requestAnimationFrame(() => scrollToBottom(false));
    return () => cancelAnimationFrame(frame);
  }, [automationWorkspace, automationTimelineEntries, atBottom, scrollToBottom]);

  useEffect(() => {
    const id = session.conversationId;
    if (!id || !atBottom || stream.streaming || session.loadingMore || session.showSessionLoading) return;
    const timer = window.setTimeout(() => {
      const viewport = scrollRef.current;
      if (!viewport || viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight > 8
        || window.getSelection()?.isCollapsed === false) return;
      const playback = useReadAloudStore.getState();
      if (playback.source?.conversationId === id && playback.status !== 'ended') return;
      useChatSessionStore.getState().compactHistoryAtBottom(id);
    }, 2000);
    return () => window.clearTimeout(timer);
  }, [session.conversationId, atBottom, stream.streaming, session.loadingMore, session.showSessionLoading, msgSlice.items.length, scrollRef]);

  const onPersonalSendDispatched = useAssistantSendTransition({
    enabled: personal,
    conversationId: session.conversationId,
    messages: msgSlice.items,
    viewportRef: scrollRef,
  });

  const {
    activeMessageIndexSource,
    timelineDisplayOffset,
    timelineLabels,
    handleChatScroll,
    handleTimelineSelect,
    scrollToLocalMessageIndex,
  } = useChatTimelineScrollSync({
    scrollRef,
    onChatViewportScroll,
    conversationId: session.conversationId,
    messages: msgSlice.items,
    timelineItems: timeline.items,
    hasMore: session.hasMore,
    loadingMore: session.loadingMore,
    loadMoreMessages: session.loadMoreMessages,
    readableHistoryReady,
    mediaSourceId,
    mediaSourceIndex,
    mediaSourceKnown,
    mediaSourceNavigationKey: location.key,
    personalSourceTurnId,
    initialTurnId,
    onInitialTurnLocated,
    chatLabels: m.chat,
  });

  const chatFind = useChatFind({
    conversationId: session.conversationId,
    taskId,
    messages: msgSlice.items,
    displayOffset: timelineDisplayOffset,
    viewportRef: scrollRef,
    onRevealDisplayIndex: handleTimelineSelect,
  });

  useEffect(() => {
    setWelcomeDraftSeed(null);
  }, [session.conversationId]);

  const onPickWelcomePrompt = useCallback((selection: WelcomeSuggestionSelection) => {
    pushWelcomeDraftSeed(selection.prompt);
  }, [pushWelcomeDraftSeed]);

  const canChangeWorkingDirectory = Boolean(
    session.conversationId
    && !session.showSessionLoading
    && !session.sessionRoutePending
    && session.workspaceSource !== 'project'
    && session.workspaceSource !== 'execution_environment'
    && msgSlice.items.length === 0,
  );

  const setWorkspaceEditorAgentId = useRightWorkspaceStore((s) => s.setEditorAgentId);
  useEffect(() => {
    if (!auth.hasToken) return;
    setWorkspaceEditorAgentId(agents.displayAgentId);
    return () => setWorkspaceEditorAgentId('');
  }, [auth.hasToken, agents.displayAgentId, setWorkspaceEditorAgentId]);

  const showConversationLoading = isLoadingHistory;
  const compactWelcomeLayout =
    !showConversationLoading
    && msgSlice.items.length === 0
    && !automationTimelineEntries?.length
    && !videoGeneration.timelineEntries.length
    && !musicTimeline.length
    && !stream.streaming;

  const latestConversationPlan = useMemo(() => {
    if (stream.taskPlan) {
      const livePlan = conversationPlanFromTaskPlanState(stream.taskPlan);
      if (!livePlan) return null;
      const fallback = extractActiveTurnConversationPlan(msgSlice.items, stream.streaming);
      return { plan: livePlan, changeSummary: fallback?.changeSummary ?? null };
    }
    return extractActiveTurnConversationPlan(msgSlice.items, stream.streaming);
  }, [msgSlice.items, stream.streaming, stream.taskPlan]);

  const chatHeadline = useMemo(() => {
    const titleKey =
      session.sessionRoutePending && session.decodedKey ? session.decodedKey : session.conversationId;
    if (!titleKey) return m.nav.chat;
    return session.sessionName?.trim() || m.chat.newSession;
  }, [
    session.conversationId,
    session.sessionName,
    session.sessionRoutePending,
    session.decodedKey,
    m.nav.chat,
    m.chat.newSession,
  ]);

  const sourceNoteId = sessionMetadata?.sourceNoteId ?? null;
  const [composerContextRefs, setComposerContextRefs] = useState<ComposerContextRef[]>([]);
  const [composerAttachmentSummaries, setComposerAttachmentSummaries] = useState<ComposerAttachmentSummary[]>([]);
  const contextGatewayUrl = useGatewayStore((state) => state.baseUrl);
  const pageContextKey = chatConversationId ? pageContextDraftKey(contextGatewayUrl, token, chatConversationId) : null;
  const pageContextDraft = pageContextDrafts.store((state) => (pageContextKey ? state.drafts[pageContextKey] : undefined));

  const sendScope = useRef(0);
  useEffect(() => {
    sendScope.current++;
    return () => {
      sendScope.current++;
    };
  }, [conversationId, token]);

  const currentPath = `${location.pathname}${location.search}`;
  const {
    sourceNoteTitle,
    sourceNoteSaveDraft,
    setSourceNoteSaveDraft,
    sourceNoteSaveSubmitting,
    sourceNoteSaveError,
    closeSourceNoteSaveDialog,
    handleSaveAssistantToSourceNote,
    handleSaveAssistantAsNote,
    handleConfirmSourceNoteSave,
    handleExtractAssistantTask,
    handleDraftSourceNoteDigest,
  } = useChatSourceNoteActions({
    sourceNoteId,
    fallbackSourceNoteTitle: sessionMetadata?.sourceNoteTitle,
    chatConversationId,
    currentPath,
    language,
    m,
    beforeSend,
    sendScopeRef: sendScope,
    streaming: stream.streaming,
    sending: stream.sending,
    addPendingFollowUp: followUp.addPendingFollowUp,
    sendMessage: stream.sendMessage,
  });

  const welcomeContextState = useWelcomeSuggestionContext({
    enabled:
      auth.hasToken
      && Boolean(chatConversationId || scopedProject)
      && !agentSetup
      && msgSlice.items.length === 0
      && !session.showSessionLoading
      && !session.sessionRoutePending,
    conversationId: chatConversationId,
    suppressProjectContext: Boolean(
      sourceNoteId
      || launchFile
      || session.workspaceSource === 'execution_environment'
      || session.workspaceSource === 'session_override'
      || session.workspaceSource === 'agent_workspace',
    ),
    project: scopedProject,
    task: taskDetail,
  });

  const welcomeAgent = useMemo(
    () =>
      agents.chatAgents?.items.find((item) => item.id === agents.displayAgentId) ?? {
        id: agents.displayAgentId,
      },
    [agents.chatAgents?.items, agents.displayAgentId],
  );
  const { data: externalRuntimeMeta } = useSWR(
    welcomeAgent.execution ? agentRuntimeModelsSwrKey(agents.displayAgentId) : null,
    ([, id]) => fetchAgentRuntimeModelsCached(id),
    {
      revalidateOnFocus: false,
      shouldRetryOnError: false,
      fallbackData: welcomeAgent.execution ? getCachedAgentRuntimeModelsSync(agents.displayAgentId) : undefined,
    },
  );
  const canEditExternalTurns = !welcomeAgent.execution || externalRuntimeMeta?.supportsRollback === true;
  const canForkExternalTurns = !welcomeAgent.execution || externalRuntimeMeta?.supportsFork !== false;

  const welcomeSpotlight = useMemo(
    () =>
      buildWelcomeSpotlight(welcomeContextState.context, m.chat.welcomeSpotlight, {
        contextStatus: welcomeContextState.status,
      }),
    [m.chat.welcomeSpotlight, welcomeContextState.context, welcomeContextState.status],
  );

  const hasCustomWelcomeOverlay = Boolean(
    (personal && personalWelcome)
    || automationSetup
    || agentSetup
    || skillDiscovery
    || (!embedded && sessionMetadata?.handoffFrom),
  );
  const hasCustomWelcomeIdeas = Boolean(customWelcomeIdeas?.length);
  const showDefaultWelcomeIdeas = Boolean(
    compactWelcomeLayout
    && !readOnly
    && !embedded
    && !hasCustomWelcomeOverlay
    && !hasCustomWelcomeIdeas
    && !session.showSessionLoading
    && !session.sessionRoutePending,
  );
  const showCustomWelcomeIdeas = Boolean(
    hasCustomWelcomeIdeas
    && compactWelcomeLayout
    && !readOnly
    && !hasCustomWelcomeOverlay
    && !session.showSessionLoading
    && !session.sessionRoutePending,
  );
  const showWelcomeIdeas = showDefaultWelcomeIdeas || showCustomWelcomeIdeas;
  const welcomeWorkspaceName =
    !scopedProject && session.workspaceSource === 'session_override' && session.effectiveWorkspacePath
      ? folderDisplayName(session.effectiveWorkspacePath)
      : null;
  const canPickWelcomeWorkspace = Boolean(
    !scopedProject
    && !welcomeWorkspaceName
    && canChangeWorkingDirectory
    && !agentSetup
    && !embedded
    && !taskId,
  );
  const welcomeIdeas = useWelcomeIdeas({
    enabled: showDefaultWelcomeIdeas,
    language,
    surface: 'chat',
    recommendation: welcomeSpotlight.recommendation,
    projectName: scopedProject?.name ?? null,
    workspaceName: welcomeWorkspaceName,
    canPickWorkspace: canPickWelcomeWorkspace,
    useSkillToken: !welcomeAgent.execution,
    resetKey: chatConversationId ?? scopedProject?.id ?? 'new-chat',
  });
  const [dismissedCustomIdeaIds, setDismissedCustomIdeaIds] = useState<string[]>([]);
  useEffect(() => {
    setDismissedCustomIdeaIds([]);
  }, [chatConversationId]);
  const handleDismissCustomWelcomeIdea = useCallback((item: WelcomeIdeaItem) => {
    setDismissedCustomIdeaIds((current) => (current.includes(item.id) ? current : [...current, item.id]));
  }, []);
  const activeWelcomeIdeaItems = useMemo(
    () => (showCustomWelcomeIdeas && customWelcomeIdeas
      ? customWelcomeIdeas.filter((item) => !dismissedCustomIdeaIds.includes(item.id))
      : showDefaultWelcomeIdeas
        ? welcomeIdeas.items
        : []),
    [customWelcomeIdeas, dismissedCustomIdeaIds, showCustomWelcomeIdeas, showDefaultWelcomeIdeas, welcomeIdeas.items],
  );
  const displayWelcomeSpotlight = useMemo(
    () => (showWelcomeIdeas ? { ...welcomeSpotlight, recommendation: undefined } : welcomeSpotlight),
    [showWelcomeIdeas, welcomeSpotlight],
  );
  const welcomeSelection = useMemo<WelcomeSuggestionSelection | null>(() => {
    const recommendation = welcomeSpotlight.recommendation;
    if (!recommendation) return null;
    if (
      showWelcomeIdeas
      && !activeWelcomeIdeaItems.some((item) => item.suggestionId === recommendation.id)
    ) {
      return null;
    }
    return {
      suggestionId: recommendation.id,
      contextKind: welcomeSpotlight.contextKind,
      prompt: recommendation.prompt,
    };
  }, [activeWelcomeIdeaItems, showWelcomeIdeas, welcomeSpotlight]);

  const wasRunning = useRef(false);
  const running = stream.sending || stream.streaming;
  const waitingForInput = Boolean(clarify.clarifyPrompt || secretRequests.pending.length);
  const avatarState = useMemo(() => ({ running, waiting: waitingForInput }), [running, waitingForInput]);
  useEffect(() => {
    const settled = wasRunning.current && !running;
    wasRunning.current = running;
    if (settled) onRunSettled?.();
  }, [onRunSettled, running]);

  const {
    updatingContext,
    prepareContext,
    handleComposerSend,
    projectComposer,
    handleEditUserMessage,
    handleReacquireEdit,
    handleProjectChange,
    handleRemoveProject,
    handleComposerWorkspaceChange,
  } = useChatComposerSend({
    beforeSend,
    prepareSendContext,
    sendScopeRef: sendScope,
    language,
    m,
    session,
    stream,
    followUp,
    displayAgentId: agents.displayAgentId,
    isExternalAgent: Boolean(welcomeAgent.execution),
    externalSupportsCompact: externalRuntimeMeta?.supportsCompact === true,
    chatConversationId,
    messageCount: msgSlice.items.length,
    scopedProject,
    isSessionTransitioning,
    canChangeWorkingDirectory,
    editingUserTurn,
    pageContextDraft,
    pageContextKey,
    pendingVideoDraft,
    confirmVideoDraft,
    reserveReplySpace,
    navigate,
  });

  const canSendWelcomeIdeaNow = !(
    followUp.controlPending
    || followUp.control.phase === 'stopping'
    || readOnly
    || !session.modelConfigReady
    || (!session.projectPreparation && isSessionTransitioning)
    || Boolean((session.projectPreparation || (session.localDraft && scopedProject?.workspaceRoot?.trim())) && !projectComposer.allowed)
    || session.modelConfigSaving
    || projectComposer.busy
    || updatingContext
    || running
  );

  const handleWelcomeWorkspaceSelected = useCallback(async (path: string) => {
    const trimmed = path.trim();
    if (!trimmed || !canChangeWorkingDirectory || updatingContext || isSessionTransitioning || running) return;
    try {
      await handleComposerWorkspaceChange(trimmed);
    } catch (error) {
      showComposerNotification('error', m.chat.composerContext.changeFailed, {
        error: error instanceof Error ? error.message : String(error),
      });
      return;
    }
    const prompt = buildWorkspaceBriefPrompt({
      folderName: folderDisplayName(trimmed),
      language,
      useSkillToken: !welcomeAgent.execution,
    });
    if (canSendWelcomeIdeaNow) {
      void projectComposer.send(prompt, []);
      return;
    }
    pushWelcomeDraftSeed(prompt);
  }, [
    canChangeWorkingDirectory,
    canSendWelcomeIdeaNow,
    handleComposerWorkspaceChange,
    isSessionTransitioning,
    language,
    m.chat.composerContext.changeFailed,
    projectComposer,
    pushWelcomeDraftSeed,
    running,
    updatingContext,
    welcomeAgent.execution,
  ]);

  const welcomeFolderPicker = useDirectoryPicker({
    initialPath: session.effectiveWorkspacePath || undefined,
    onPicked: handleWelcomeWorkspaceSelected,
  });

  const handleDeleteMessageRound = useCallback(
    (index: number) => stream.deleteMessageRound(index, { failedOnly: !canEditExternalTurns }),
    [canEditExternalTurns, stream.deleteMessageRound],
  );
  const handleRetryUserMessageRound = useCallback(
    (index: number) => stream.retryUserMessageRound(index, { failedOnly: !canEditExternalTurns }),
    [canEditExternalTurns, stream.retryUserMessageRound],
  );

  useChatRouteAutoSend({
    hasToken: auth.hasToken,
    autoSendQuery,
    draftQuery,
    skillQuery,
    showSessionLoading: session.showSessionLoading,
    sessionRoutePending: session.sessionRoutePending,
    conversationId: session.conversationId,
    modelConfigReady: session.modelConfigReady,
    modelConfigSaving: session.modelConfigSaving,
    sending: stream.sending,
    streaming: stream.streaming,
    searchParams,
    pathname,
    navigate,
    routeComposerSeedMarkerRef,
    onSend: handleComposerSend,
  });

  useEffect(() => {
    onRunningChange?.(running);
  }, [onRunningChange, running]);

  const [firstConnectFollowup, setFirstConnectFollowup] = useState<FirstConnectionCompletedDetail | null>(null);
  const [replyTo, setReplyTo] = useState<ComposerReplyTarget | null>(null);
  const [highlightedMessageId, setHighlightedMessageId] = useState<string | null>(null);
  const highlightTimerRef = useRef<number | null>(null);

  useEffect(() => {
    setFirstConnectFollowup(null);
    setReplyTo(null);
    setHighlightedMessageId(null);
  }, [chatConversationId]);

  useEffect(() => () => {
    if (highlightTimerRef.current !== null) window.clearTimeout(highlightTimerRef.current);
  }, []);

  const replyAssistantName = useMemo(() => {
    if (personal && personalWelcome?.name?.trim()) return personalWelcome.name.trim();
    return welcomeAgent.name?.trim() || undefined;
  }, [personal, personalWelcome?.name, welcomeAgent.name]);

  const handleReplyMessage = useCallback((message: Message) => {
    const target = buildReplyTargetFromMessage(message, { assistantName: replyAssistantName });
    if (!target) return;
    setReplyTo(target);
    // Synchronous focus ensures iOS Safari permits opening the soft keyboard from a touch gesture.
    composerDockRef.current?.querySelector<HTMLElement>('[role="textbox"], textarea, [contenteditable="true"]')?.focus({
      preventScroll: true,
    });
  }, [replyAssistantName]);

  const handleClearReplyTo = useCallback(() => {
    setReplyTo(null);
  }, []);

  const triggerMessageHighlight = useCallback((messageId: string) => {
    if (highlightTimerRef.current !== null) window.clearTimeout(highlightTimerRef.current);
    setHighlightedMessageId(null);
    requestAnimationFrame(() => {
      setHighlightedMessageId(messageId);
      highlightTimerRef.current = window.setTimeout(() => {
        setHighlightedMessageId((current) => (current === messageId ? null : current));
        highlightTimerRef.current = null;
      }, 1450);
    });
  }, []);

  const handleJumpToMessage = useCallback(async (targetMessageId: string) => {
    const localIdx = findMessageIndexByReplyId(msgSlice.items, targetMessageId);
    if (localIdx >= 0) {
      scrollToLocalMessageIndex(localIdx, () => triggerMessageHighlight(targetMessageId));
      return;
    }
    const convId = session.decodedKey ?? session.conversationId;
    if (!convId || !session.hasMore) return;
    // Page older history up to 6 times to locate quoted older messages.
    for (let step = 0; step < 6; step += 1) {
      const current = useChatSessionStore.getState().sessions[convId];
      if (!current?.hasMore) break;
      await session.loadMoreMessages();
      const updated = useChatSessionStore.getState().sessions[convId]?.messages ?? [];
      const found = findMessageIndexByReplyId(updated, targetMessageId);
      if (found >= 0) {
        requestAnimationFrame(() => {
          scrollToLocalMessageIndex(found, () => triggerMessageHighlight(targetMessageId));
        });
        return;
      }
    }
  }, [msgSlice.items, scrollToLocalMessageIndex, session, triggerMessageHighlight]);

  useEffect(() => {
    const activeConversationId = session.decodedKey ?? session.conversationId;
    if (!activeConversationId) return;
    const onFirstConnected = (event: Event) => {
      const detail = (event as CustomEvent<FirstConnectionCompletedDetail>).detail;
      if (!detail || detail.conversationId !== activeConversationId) return;
      setFirstConnectFollowup(detail);
    };
    window.addEventListener(FIRST_CONNECTION_COMPLETED_EVENT, onFirstConnected);
    return () => window.removeEventListener(FIRST_CONNECTION_COMPLETED_EVENT, onFirstConnected);
  }, [session.conversationId, session.decodedKey]);

  const handledAutoSendSeedRef = useRef<number | null>(null);
  useEffect(() => {
    if (!autoSendSeed || !autoSendSeed.text.trim()) return;
    if (handledAutoSendSeedRef.current === autoSendSeed.id) return;
    if (
      !auth.hasToken
      || session.showSessionLoading
      || session.sessionRoutePending
      || !session.conversationId
      || !session.modelConfigReady
      || session.modelConfigSaving
      || stream.sending
      || stream.streaming
    ) {
      return;
    }
    handledAutoSendSeedRef.current = autoSendSeed.id;
    void handleComposerSend(autoSendSeed.text, []);
  }, [
    autoSendSeed,
    auth.hasToken,
    session.showSessionLoading,
    session.sessionRoutePending,
    session.conversationId,
    session.modelConfigReady,
    session.modelConfigSaving,
    stream.sending,
    stream.streaming,
    handleComposerSend,
  ]);

  const headerContext = useMemo(() => ({
    project: scopedProject,
    draftRefs: composerContextRefs,
    draftAttachments: composerAttachmentSummaries,
    draftPage: pageContextDraft ? {
      id: `${pageContextDraft.envelope.tabId}:${pageContextDraft.envelope.sequence}`,
      title: pageContextDraft.title || (language === 'zh' ? '当前页面' : 'Current page'),
    } : undefined,
    onLeaveProject: updatingContext || projectComposer.busy ? undefined : handleRemoveProject,
    leaveProjectLabel: m.chat.scopeRemoveProject,
    onDraftSourceNote: sourceNoteId ? handleDraftSourceNoteDigest : undefined,
    draftSourceNoteLabel: m.chat.sourceNoteDigestAction,
  }), [
    updatingContext,
    projectComposer.busy,
    scopedProject,
    composerContextRefs,
    composerAttachmentSummaries,
    pageContextDraft,
    language,
    handleRemoveProject,
    m.chat.scopeRemoveProject,
    sourceNoteId,
    handleDraftSourceNoteDigest,
    m.chat.sourceNoteDigestAction,
  ]);

  const showTimelineRail = useMediaQuery('(min-width: 80rem)');
  const hasFinePointer = useMediaQuery('(hover: hover) and (pointer: fine)');
  const [touchNextTurnSuggestion, setTouchNextTurnSuggestion] = useState<TouchNextTurnSuggestion | null>(null);
  const touchSuggestionSlotAvailable = !running
    && msgSlice.items.at(-1)?.role === 'assistant'
    && !firstConnectFollowup
    && !showPersonalCalibration;
  const hasAssistantMessage = useMemo(
    () => msgSlice.items.some((message) => message.role === 'assistant'),
    [msgSlice.items],
  );
  const hasMessages = msgSlice.items.length > 0;
  const messageListWelcomeOverlay = useMemo(() => {
    if (hasMessages) return undefined;
    return buildChatWelcomeOverlay({
      personal,
      personalWelcome,
      automationSetup,
      automationSetupBound,
      automationWorkspace,
      agentSetup,
      skillDiscovery,
      embedded,
      handoffFrom: sessionMetadata?.handoffFrom,
      agentName: welcomeAgent.name?.trim() || agents.displayAgentId,
      displayAgentId: agents.displayAgentId,
      selectableAgents: agents.selectableAgents,
      disabled: session.sessionRoutePending || session.showSessionLoading,
      language,
      m,
      onSeedDraft: (text) => pushWelcomeDraftSeed(text),
    });
  }, [
    hasMessages,
    personal,
    personalWelcome,
    automationSetup,
    automationSetupBound,
    automationWorkspace,
    agentSetup,
    skillDiscovery,
    embedded,
    sessionMetadata?.handoffFrom,
    welcomeAgent.name,
    agents.displayAgentId,
    agents.selectableAgents,
    session.sessionRoutePending,
    session.showSessionLoading,
    language,
    m,
    pushWelcomeDraftSeed,
  ]);
  const messageListTrailingContent = useMemo(() => (
    firstConnectFollowup ? (
      <FirstConnectFollowupCard
        connectorId={firstConnectFollowup.connectorId}
        label={firstConnectFollowup.label}
        language={language}
        disabled={running}
        onSuggestFirstTask={(prompt) => {
          setFirstConnectFollowup(null);
          void handleComposerSend(prompt, []);
        }}
        onSomethingElse={() => {
          setFirstConnectFollowup(null);
          composerDockRef.current?.querySelector<HTMLElement>('textarea, [contenteditable="true"]')?.focus();
        }}
        onDismiss={() => setFirstConnectFollowup(null)}
        className="mx-auto w-full max-w-[var(--max-width-chat-frame)] px-1 py-3"
      />
    ) : showPersonalCalibration ? (
      <ChatAssistantCalibrationCard
        language={language}
        onDismiss={dismissPersonalCalibration}
      />
    ) : (
      <>
        {!embedded && sessionMetadata?.handoffs.length ? (
          <SessionHandoffOutgoingStrip
            handoffs={sessionMetadata.handoffs}
            agents={agents.selectableAgents}
          />
        ) : null}
        {!hasFinePointer && touchSuggestionSlotAvailable && touchNextTurnSuggestion ? (
          <NextTurnSuggestionChip
            prompt={touchNextTurnSuggestion.prompt}
            disabled={touchNextTurnSuggestion.disabled}
            language={language}
            onAccept={touchNextTurnSuggestion.onAccept}
          />
        ) : null}
      </>
    )
  ), [
    firstConnectFollowup,
    language,
    running,
    handleComposerSend,
    composerDockRef,
    showPersonalCalibration,
    dismissPersonalCalibration,
    embedded,
    readOnly,
    personal,
    automationWorkspace,
    taskId,
    session.conversationId,
    hasAssistantMessage,
    sessionMetadata?.handoffs,
    agents.selectableAgents,
    hasFinePointer,
    touchSuggestionSlotAvailable,
    touchNextTurnSuggestion,
  ]);

  if (!auth.hasToken) {
    return (
      <div className="mx-auto w-full max-w-[var(--max-width-chat-frame)] px-3 py-16 text-center text-sm leading-relaxed text-fg-muted sm:px-5">
        {m.chat.needToken}
      </div>
    );
  }

  const sessionError = stream.error ? parseAgentRunError(stream.error) : null;
  if (sessionError?.code === 'session_not_found') {
    return (
      <div className="flex h-full min-h-0 flex-1 flex-col overflow-hidden bg-surface-panel pt-[var(--app-chat-header-height,0px)]">
        <ChatRealtimeStatus />
        <ChatPageHeaderRegistration
          chatHeadline={m.chat.sessionNotFoundTitle}
          chatAgents={agents.selectableAgents}
          showChatAgentSelector={false}
          chatAgentId={agents.displayAgentId}
          onChatAgentChange={agents.onChatAgentChange}
          chatAgentDisabled
        />
        <main className="mx-auto flex w-full max-w-xl flex-1 items-center px-4 py-12 sm:px-6">
          <div className="w-full">
            <AgentRunErrorBanner errorText={stream.error!} />
          </div>
        </main>
      </div>
    );
  }

  return (
    <AutomationConfigurationContext value={automationSetup}>
      <div className={cn('flex h-full min-h-0 flex-1 flex-col bg-surface-panel', automationWorkspace ? 'overflow-clip' : 'overflow-hidden')}>
        {!usesHeaderOverlay ? <ChatRealtimeStatus /> : null}

        {!embedded || automationWorkspace ? (
          <ChatPageHeaderRegistration
            inline={automationWorkspace}
            personal={personal}
            originatedFromAssistant={sessionMetadata?.originatedFromAssistant === true}
            avatarState={!personal && !automationWorkspace && !agentSetup && !isSessionTransitioning ? avatarState : undefined}
            chatHeadline={agentSetup ? m.agentsSettings.setupTitle : skillDiscovery && msgSlice.items.length === 0 ? m.skills.findTitle : chatHeadline}
            chatAgents={agents.selectableAgents}
            showChatAgentSelector={false}
            chatAgentId={agents.displayAgentId}
            onChatAgentChange={handleChatAgentSelect}
            onStartBlankChatWithAgent={agents.startBlankChatWithAgent}
            chatAgentDisabled={handoffSubmitting || projectComposer.busy || updatingContext || (isSessionTransitioning && !session.projectPreparation)}
            conversationId={session.conversationId}
            hasMessages={!isSessionTransitioning && msgSlice.items.length > 0}
            pinned={!readOnly && session.conversationId === chatConversationId ? sessionMetadata?.pinned : undefined}
            archived={sessionMetadata?.archived === true}
            canMoveToProject={Boolean(!readOnly && !personal && !automationWorkspace && !agentSetup && sessionMetadata && !sessionMetadata.archived)}
            agentRunActive={stream.sending || stream.streaming}
            workspacePath={session.effectiveWorkspacePath}
            userContextMode={session.userContextMode}
            projectId={scopedProject?.id}
            context={headerContext}
            canChangeWorkspace={false}
            workspaceDisabled={isSessionTransitioning || stream.sending || stream.streaming}
            onWorkspaceChange={session.onSessionWorkingDirectoryChange}
            prepareTerminalSession={session.projectPreparation ? projectComposer.prepareSession : undefined}
            terminalDisabled={Boolean(session.projectPreparation && (
              projectComposer.busy || !projectComposer.allowed || projectComposer.checking
            ))}
            showContextControls={!agentSetup}
            onFindOpen={chatFind.show}
          />
        ) : null}

        <div className="relative flex min-h-0 w-full flex-1 flex-col overflow-hidden">
          <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
          {embedded && sourceNoteId && !sourceNoteInView ? (
            <SourceNoteEmbeddedBanner
              sourceNoteId={sourceNoteId}
              sourceNoteTitle={sourceNoteTitle}
              currentPath={currentPath}
              chatLabels={m.chat}
              onDraftDigest={() => void handleDraftSourceNoteDigest()}
            />
          ) : null}

          <div className={cn(
            '@container/chat-viewport relative flex min-h-0 min-w-0 flex-1 flex-col',
            personal ? '[--chat-composer-bottom-radius:1.65rem]' : '[--chat-composer-bottom-radius:1rem]',
            compactWelcomeLayout
              ? '[--chat-composer-bottom-space:max(0.625rem,env(safe-area-inset-bottom))]'
              : '[--chat-composer-bottom-space:max(0.5rem,env(safe-area-inset-bottom))] sm:[--chat-composer-bottom-space:max(1rem,env(safe-area-inset-bottom))]',
          )}>
            <ChatFloatingBrowserBar
              conversationId={session.decodedKey ?? session.conversationId}
              scrollRef={scrollRef}
              enabled={!isLoadingHistory && !readOnly}
              live={running || stream.streaming}
              usesHeaderOverlay={usesHeaderOverlay}
              containerClassName={embedded && !personal ? 'px-3' : 'px-3 sm:px-5 xl:px-6'}
              frameClassName={(!embedded || personal || automationWorkspace) ? 'max-w-[var(--max-width-chat-frame)]' : undefined}
            />

            <ChatFindBar
              className={usesHeaderOverlay ? 'top-[calc(var(--app-chat-header-height,0px)+0.75rem)]' : undefined}
              open={chatFind.open}
              query={chatFind.query}
              activeIndex={chatFind.activeIndex}
              resultCount={chatFind.resultCount}
              searching={chatFind.searching}
              truncated={chatFind.truncated}
              limitedToLoaded={chatFind.limitedToLoaded}
              inputRef={chatFind.inputRef}
              labels={m.chat.find}
              onQueryChange={chatFind.setQuery}
              onPrevious={chatFind.previous}
              onNext={chatFind.next}
              onClose={chatFind.close}
            />

            {showTimelineRail && (!embedded || automationWorkspace) ? (
              <div className={cn(
                'pointer-events-none absolute bottom-0 left-0 z-20 hidden items-center xl:@min-[59rem]/chat-viewport:flex',
                usesHeaderOverlay ? 'top-[var(--app-chat-header-height,0px)]' : 'top-0',
              )}>
                <ChatTimelineRail
                  items={timeline.items}
                  activeMessageIndex={activeMessageIndexSource}
                  activeMessageIndexOffset={timelineDisplayOffset}
                  labels={timelineLabels}
                  onSelectMessage={handleTimelineSelect}
                />
              </div>
            ) : null}

            {usesHeaderOverlay ? (
              <ProgressiveBlur
                direction="top"
                blurLayers={4}
                blurIntensity={1.5}
                className="pointer-events-none absolute inset-x-0 top-[var(--app-chat-header-height,0px)] z-[6] h-7 md:hidden"
              />
            ) : null}

            <div
              ref={scrollRef}
              data-chat-scroll-viewport
              data-chat-conversation-id={session.decodedKey ?? session.conversationId ?? undefined}
              data-app-chat-scroll={usesHeaderOverlay ? '' : undefined}
              className={cn(
                'chat-messages chat-messages--wide-viewport relative min-h-0 flex-1 overflow-y-auto overflow-x-hidden [overflow-anchor:none] [scrollbar-gutter:stable_both-edges]',
                compactWelcomeLayout ? 'chat-messages--compact-welcome pt-5 pb-2' : 'py-4',
              )}
              onScroll={handleChatScroll}
              tabIndex={0}
              data-chat-find-open={chatFind.open ? '' : undefined}
            >
              <div data-chat-viewport-banners className="flow-root">
                {usesHeaderOverlay ? <ChatRealtimeStatus /> : null}

                <ChatViewportTopBanners
                  embedded={embedded}
                  hasMessages={msgSlice.items.length > 0}
                  handoffFrom={sessionMetadata?.handoffFrom}
                  parentConversationId={sessionMetadata?.parentConversationId}
                  forkedFromSessionName={sessionMetadata?.forkedFromSessionName}
                  fromAgentEditor={Boolean((location.state as { fromAgentEditor?: boolean } | null)?.fromAgentEditor)}
                  displayAgentId={agents.displayAgentId}
                  selectableAgents={agents.selectableAgents}
                  m={m}
                />
              </div>

              <div className={embedded && !personal ? 'px-3' : 'px-3 sm:px-5 xl:px-6'}>
                <div
                  data-chat-message-frame
                  className={cn('relative mx-auto w-full min-w-0', (!embedded || personal || automationWorkspace) && 'max-w-[var(--max-width-chat-frame)]')}
                >
                  {isLoadingHistory ? (
                    <ChatHistoryLoadingSkeleton />
                  ) : (
                    <>
                      {session.loadingMore ? (
                        <div role="status" aria-label={m.chat.loadOlder}
                          className="pointer-events-none absolute inset-x-0 bottom-full flex justify-center pb-1">
                          <Skeleton className="h-2 w-24" />
                        </div>
                      ) : null}
                      {automationSetup && !automationWorkspace && chatConversationId ? (
                        <AutomationConfigurationPanel
                          conversationId={chatConversationId}
                          language={language}
                          running={running}
                        />
                      ) : null}
                      {automationSetup && !automationWorkspace && msgSlice.items.length > 0 ? (
                        <Link className="mb-4 inline-block rounded-md px-2 py-1 text-xs text-fg-muted hover:bg-surface-hover" to="/tasks/automations">
                          {language === 'zh' ? '← 自动化' : '← Automations'}
                        </Link>
                      ) : null}
                      {!embedded && taskId ? (
                        <div className="hidden md:block">
                          <TaskSessionBanner taskId={taskId} />
                        </div>
                      ) : null}
                      {!embedded && chatConversationId && showHistoryExtras ? (
                        <ProductAutomationFeedback
                          eventType="session.transcript.updated"
                          source="sessions"
                          payloadKey="conversationId"
                          payloadValue={chatConversationId}
                          className="mb-6"
                        />
                      ) : null}
                      <div
                        key={compactWelcomeLayout ? 'chat-session-welcome' : (chatConversationId ?? 'chat-session-body')}
                        className={compactWelcomeLayout ? 'chat-session-enter' : undefined}
                      >
                      <MessageList
                        scrollRef={scrollRef}
                        messages={msgSlice.items}
                        timelineEntries={chatTimelineEntries}
                        personal={personal}
                        authToken={token ?? undefined}
                        conversationId={session.decodedKey ?? session.conversationId}
                        externalAgentId={welcomeAgent.execution ? agents.displayAgentId : undefined}
                        projectId={scopedProject?.id}
                        streaming={stream.streaming}
                        sending={stream.sending}
                        progress={stream.progress}
                        runError={stream.error}
                        reasoningLevel={session.reasoningLevel}
                        showAssistantWorkLog
                        registerListContentRef={registerListContentRef}
                        replySpaceRef={replySpaceRef}
                        onPickWelcomePrompt={onPickWelcomePrompt}
                        welcomeAgent={welcomeAgent}
                        welcomeSpotlight={displayWelcomeSpotlight}
                        welcomeOverlay={messageListWelcomeOverlay}
                        compactWelcome={embedded}
                        onDeleteRound={taskId ? undefined : handleDeleteMessageRound}
                        onRetryUserMessageRound={taskId ? undefined : handleRetryUserMessageRound}
                        allowCommittedTurnMutation={canEditExternalTurns}
                        deleteRoundDisabled={running}
                        onEditUserMessage={taskId || !canEditExternalTurns ? undefined : handleEditUserMessage}
                        onReplyMessage={readOnly ? undefined : handleReplyMessage}
                        onJumpToMessage={(messageId) => { void handleJumpToMessage(messageId); }}
                        highlightedMessageId={highlightedMessageId}
                        onForkEditUserMessage={
                          !taskId && sessionMetadata?.sessionType === 'chat' && canForkExternalTurns && !running
                            ? handleForkEditUserMessage
                            : undefined
                        }
                        hasMoreHistory={session.hasMore}
                        readingHistory={!atBottom || !following}
                        editingUserTurnId={editingUserTurn?.turnId ?? null}
                        stoppingForEditTurnId={followUp.stoppingForEditTurnId}
                        editLatestUserOnly
                        editRequiresTurnId
                        onSaveAssistantAsNote={handleSaveAssistantAsNote}
                        onSaveAssistantToSourceNote={sourceNoteId ? handleSaveAssistantToSourceNote : undefined}
                        onExtractAssistantTask={sourceNoteId ? handleExtractAssistantTask : undefined}
                        onForkAssistantTurn={
                          !taskId && sessionMetadata?.sessionType === 'chat' && canForkExternalTurns
                            ? handleForkAssistantTurn
                            : undefined
                        }
                        trailingContent={messageListTrailingContent}
                      />
                      </div>
                    </>
                  )}
                </div>
              </div>
            </div>

            <div aria-hidden className="chat-composer-bottom-fade pointer-events-none absolute inset-x-0 bottom-0 z-[5]" />
            <ProgressiveBlur
              direction="bottom"
              blurLayers={4}
              blurIntensity={1.5}
              className="pointer-events-none absolute inset-x-0 bottom-0 z-[6] h-14 md:hidden"
            />

            <ChatComposerDock
              composerDockRef={composerDockRef}
              embedded={embedded}
              personal={personal}
              automationWorkspace={automationWorkspace}
              compactWelcomeLayout={compactWelcomeLayout}
              readOnly={readOnly}
              skillDiscovery={skillDiscovery}
              hasMessages={msgSlice.items.length > 0}
              messageCount={msgSlice.items.length}
              latestMessageKey={
                latestMessage?.renderKey
                ?? latestMessage?.transcriptEntryId
                ?? latestMessage?.clientSubmissionId
                ?? latestMessage?.clientMessageId
                ?? latestMessage?.turnId
                ?? null
              }
              showSessionLoading={session.showSessionLoading}
              showScrollToBottom={showScrollToBottom}
              onScrollToBottom={() => scrollToBottom(true)}
              running={running}
              streaming={stream.streaming}
              conversationId={session.conversationId}
              timelineItems={timeline.items}
              activeTimelineMessageIndex={activeMessageIndexSource}
              activeTimelineMessageIndexOffset={timelineDisplayOffset}
              timelineLabels={timelineLabels}
              onSelectTimelineMessage={handleTimelineSelect}
              clarify={clarify}
              focusClarificationKey={
                focusClarification && focusClarification === clarify.clarifyPrompt?.requestId
                  ? location.key
                  : undefined
              }
              secretRequests={secretRequests}
              latestConversationPlan={latestConversationPlan}
              m={m}
              composerProps={{
                personal,
                addActions: !readOnly && (videoAvailable || Boolean(window.electronAPI?.screenshot)) ? {
                  label: language === 'zh' ? '添加附件或操作' : 'Add attachments or actions',
                  items: [
                    ...(window.electronAPI?.screenshot ? [{
                      kind: 'screenshot' as const,
                      label: language === 'zh' ? '屏幕截图' : 'Screenshot',
                      onSelect: () => {
                        void window.electronAPI?.screenshot?.start();
                      },
                    }] : []),
                    ...(videoAvailable ? [
                      {
                        kind: 'video' as const,
                        label: language === 'zh' ? '生成视频' : 'Generate video',
                        onSelect: () => {
                          pushWelcomeDraftSeed(
                            language === 'zh' ? '帮我生成一段视频：' : 'Generate a video: ',
                            true,
                          );
                        },
                      },
                      {
                        kind: 'music' as const,
                        label: language === 'zh' ? '创作音乐' : 'Create music',
                        onSelect: () => {
                          pushWelcomeDraftSeed(
                            language === 'zh'
                              ? '帮我做一段轻快的纯音乐，适合旅行视频。'
                              : 'Make an upbeat instrumental track for a travel video.',
                            true,
                          );
                        },
                      },
                    ] : []),
                  ],
                } : undefined,
                nextTurnSuggestionsEnabled: !stream.streaming && (hasFinePointer || touchSuggestionSlotAvailable),
                onTouchNextTurnSuggestionChange: setTouchNextTurnSuggestion,
                onPersonalSendDispatched: personal ? onPersonalSendDispatched : undefined,
                placeholder: composerPlaceholder ?? (personal
                  ? running
                    ? m.chat.inputPlaceholderSteering
                    : language === 'zh'
                      ? `发消息给「${personalWelcome?.name || 'Personal AI'}」…`
                      : `Message ${personalWelcome?.name || 'Personal AI'}…`
                  : agentSetup
                    ? m.agentsSettings.setupComposerPlaceholder
                    : skillDiscovery
                      ? m.skills.findPlaceholder
                      : undefined),
                composerContext: !agentSetup && !embedded && !taskId && !editingUserTurn && !showConversationLoading && msgSlice.items.length === 0 ? {
                  project: scopedProject,
                  disabled: updatingContext || projectComposer.busy || (isSessionTransitioning && !session.projectPreparation),
                  directoryStatus: (session.projectPreparation || Boolean(session.localDraft && scopedProject?.workspaceRoot?.trim())) ? (
                    <ProjectDirectoryStatus composer={projectComposer} />
                  ) : undefined,
                  workspacePath: session.effectiveWorkspacePath,
                  canChangeWorkspace: canChangeWorkingDirectory,
                  onProjectChange: handleProjectChange,
                  onWorkspaceChange: handleComposerWorkspaceChange,
                } : undefined,
                contextRefs: composerContextRefs,
                replyTo,
                onClearReplyTo: handleClearReplyTo,
                pageContextPreview: pageContextDraft && pageContextKey ? (
                  <PageContextPreview
                    draft={pageContextDraft}
                    disabled={stream.sending}
                    waiting={stream.streaming}
                    onRemove={() => pageContextDrafts.remove(pageContextKey, pageContextDraft)}
                  />
                ) : undefined,
                setContextRefs: setComposerContextRefs,
                maxContextRefs: prepareSendContext ? MAX_COMPOSER_CONTEXT_REFS - 1 : undefined,
                onDraftAttachmentsChange: setComposerAttachmentSummaries,
                disabled: readOnly || isLoadingHistory || projectComposer.busy,
                sendDisabled:
                  followUp.controlPending
                  || followUp.control.phase === 'stopping'
                  || readOnly
                  || !session.modelConfigReady
                  || (!session.projectPreparation && isSessionTransitioning)
                  || Boolean((session.projectPreparation || (session.localDraft && scopedProject?.workspaceRoot?.trim())) && !projectComposer.allowed)
                  || session.modelConfigSaving
                  || projectComposer.busy
                  || updatingContext,
                sending: stream.sending,
                streaming: stream.streaming,
                conversationId: session.conversationId,
                embeddedAttachmentHandoffId,
                attachmentHandoffReady: (!embedded || personal || Boolean(embeddedAttachmentHandoffId)) && !taskId && !readOnly
                  && (Boolean(session.projectPreparation) || Boolean(session.conversationId && !isSessionTransitioning)),
                unboundDraftKey: session.conversationId || !session.projectPreparation || session.projectPreparation.temporary
                  ? undefined
                  : JSON.stringify([pathname, session.projectPreparation.project.id, session.projectPreparation.agentId]),
                getDraftHandoffTarget: projectComposer.getDraftHandoffTarget,
                shouldPreserveUnboundDraft: projectComposer.shouldPreserveUnboundDraft,
                prepareContextSession: session.projectPreparation ? projectComposer.prepareSession : undefined,
                welcomeDraftSeed: injectedDraftSeed ?? welcomeDraftSeed,
                onDropWorkspaceFolder:
                  showDefaultWelcomeIdeas && canChangeWorkingDirectory && !scopedProject
                    ? handleWelcomeWorkspaceSelected
                    : undefined,
                welcomeIdeas: activeWelcomeIdeaItems.length > 0 ? (
                  <WelcomeIdeasList
                    items={activeWelcomeIdeaItems}
                    language={language}
                    disabled={readOnly || isLoadingHistory || projectComposer.busy || updatingContext || welcomeFolderPicker.picking}
                    className={embedded ? 'mb-2 px-0.5' : 'mb-2.5 px-1 sm:px-2'}
                    onSelect={(item: WelcomeIdeaItem) => {
                      if (item.submitMode === 'pick_workspace') {
                        welcomeFolderPicker.pick();
                        return;
                      }
                      if (item.submitMode === 'navigate' && item.navigateTo) {
                        navigate(item.navigateTo);
                        return;
                      }
                      if (item.submitMode === 'send' && canSendWelcomeIdeaNow) {
                        void projectComposer.send(item.prompt, []);
                        return;
                      }
                      const scopeRoot = composerDockRef.current?.closest('section, main, [data-chat-shell]') ?? document;
                      const sourceElement = Array.from(
                        scopeRoot.querySelectorAll<HTMLElement>('[data-welcome-idea-id]'),
                      ).find((node) => node.dataset.welcomeIdeaId === item.id) ?? null;
                      cancelDraftFlyInRef.current?.();
                      cancelDraftFlyInRef.current = launchComposerDraftFlyIn({
                        text: item.prompt,
                        sourceElement,
                        composerContainer: composerDockRef.current,
                        onCommit: () => {
                          cancelDraftFlyInRef.current = null;
                          pushWelcomeDraftSeed(item.prompt);
                        },
                      });
                    }}
                    onDismiss={showCustomWelcomeIdeas ? handleDismissCustomWelcomeIdea : welcomeIdeas.dismiss}
                  />
                ) : null,
                welcomeSuggestion: !skillDiscovery && compactWelcomeLayout ? welcomeSelection : null,
                onAcceptWelcomeSuggestion: onPickWelcomePrompt,
                thinkingLevel: session.thinkingLevel,
                modelSupportsThinking: session.modelSupportsThinking,
                onThinkingChange: session.onSessionThinkingLevelChange,
                onSend: projectComposer.send,
                composerMode: followUp.composerMode,
                onRestoreEditor: followUp.restoreEditor,
                onComposerHydrated: followUp.markComposerHydrated,
                onReacquireEdit: handleReacquireEdit,
                inputControl: followUp.control,
                stopping: followUp.stopping,
                stoppingForEdit: Boolean(followUp.stoppingForEditTurnId),
                onResumeQueue: () => void followUp.resumeQueue().catch(() => {}),
                editingUserTurnId: editingUserTurn?.turnId,
                onCancelUserMessageEdit: followUp.cancelEditor,
                onAbort: () => void stream.abort().catch(() => {}),
                onAddPendingFollowUp: async (text, atts, contextRefs, interrupt, delivery, followUpReplyTo) => {
                  const prepared = beforeSend || prepareSendContext ? await prepareContext(contextRefs) : { refs: contextRefs };
                  if (!prepared) {
                    throw new Error(prepareSendContext
                      ? (language === 'zh' ? '上下文还未就绪，请重试。' : 'Context is not ready. Try again.')
                      : (language === 'zh' ? '请先保存笔记，再发送消息。' : 'Save the note before sending.'));
                  }
                  await followUp.addPendingFollowUp(text, atts, prepared.refs, pageContextDraft?.envelope, interrupt, delivery, followUpReplyTo);
                  if (pageContextKey && pageContextDraft) pageContextDrafts.remove(pageContextKey, pageContextDraft);
                },
                pendingFollowUps: followUp.pendingFollowUps,
                editingFollowUpId: followUp.editingFollowUpId,
                onBeginEditFollowUp: followUp.beginEditFollowUp,
                onCancelEditFollowUp: followUp.cancelEditFollowUp,
                onCommitEditFollowUp: async (id, text, atts, level, contextRefs) => {
                  const prepared = prepareSendContext ? await prepareContext(contextRefs) : { refs: contextRefs };
                  return prepared ? followUp.commitEditFollowUp(id, text, atts, level, prepared.refs) : false;
                },
                onPendingFollowUpRemove: followUp.removePendingFollowUp,
                onPendingFollowUpMove: followUp.movePendingFollowUp,
                onPendingFollowUpReorder: followUp.reorderPendingFollowUp,
                onPendingFollowUpSteer: (id) => void followUp.steerPendingFollowUp(id).catch(() => {}),
                onPendingFollowUpSend: (id) => void followUp.sendQueuedInput(id).catch(() => {}),
                steeringFollowUpId: followUp.steeringFollowUpId,
                sessionModel: session.sessionModel,
                showModelSelector: true,
                onModelChange: session.onSessionModelChange,
                agentSelector:
                  showComposerAgentSelector ? (
                    <ChatAgentSelector
                      items={agents.selectableAgents}
                      value={agents.displayAgentId}
                      disabled={handoffSubmitting || projectComposer.busy || updatingContext || (isSessionTransitioning && !session.projectPreparation)}
                      placeholder={m.chat.agentPlaceholder}
                      newChatLabel={
                        session.conversationId
                          ? (!isSessionTransitioning && msgSlice.items.length > 0 ? m.chat.handoffSelectorHint : m.chat.agentStartNewChat)
                          : undefined
                      }
                      searchPlaceholder={m.chat.agentSearchPlaceholder}
                      noMatches={m.chat.agentNoMatches}
                      variant="composer"
                      contentSide="top"
                      contentAlign="start"
                      onChange={handleChatAgentSelect}
                      onStartBlankChat={!isSessionTransitioning && msgSlice.items.length > 0 ? agents.startBlankChatWithAgent : undefined}
                      blankChatLabel={m.chat.handoffBlankChatTooltip}
                      connectableExternalKinds={connectableExternalKinds}
                      connectingExternalKind={connectingExternalKind}
                      onQuickConnectExternal={handleQuickConnectExternalAgent}
                      onManageExternalRuntimes={() => navigate('/capabilities/agents?tab=external')}
                    />
                  ) : undefined,
                externalAgentId: welcomeAgent.execution ? agents.displayAgentId : undefined,
                serviceTier: session.serviceTier,
                onServiceTierChange:
                  !personal && (session.projectPreparation || session.conversationId) && welcomeAgent.execution
                    ? session.onSessionServiceTierChange
                    : undefined,
                preparedApprovalPolicy: session.preparedApprovalPolicy,
                modelDisabled:
                  (isSessionTransitioning && !session.projectPreparation) || projectComposer.busy || session.modelConfigSaving,
                onChatAgentChange:
                  !personal && !agentSetup && !taskId && agents.showChatAgentSelector ? handleChatAgentSelect : undefined,
                currentAgentId: agents.displayAgentId,
                voiceAgentName: personal && personalWelcome ? personalWelcome.name : welcomeAgent.name,
                voiceTaskId: taskId ?? undefined,
                prepareVoiceSession: session.projectPreparation ? projectComposer.prepareSession : undefined,
              }}
            />
          </div>
          </div>
        </div>

        {!welcomeFolderPicker.hasNativePicker ? (
          <WorkingDirectoryPickerModal
            open={welcomeFolderPicker.modalOpen}
            onOpenChange={welcomeFolderPicker.setModalOpen}
            initialAbsolutePath={session.effectiveWorkspacePath || undefined}
            onConfirm={welcomeFolderPicker.confirmPick}
            wd={m.chat.workingDirectory}
          />
        ) : null}

        <SourceNoteSaveDialog
          draft={sourceNoteSaveDraft}
          sourceNoteTitle={sourceNoteTitle}
          submitting={sourceNoteSaveSubmitting}
          error={sourceNoteSaveError}
          chatLabels={m.chat}
          onChangeDraft={setSourceNoteSaveDraft}
          onClose={closeSourceNoteSaveDialog}
          onConfirm={() => void handleConfirmSourceNoteSave()}
        />

        <AssistanceCredentialHost conversationId={chatConversationId ?? null} />

        <AgentHandoffDialog
          open={agents.pendingHandoffTargetAgentId !== null}
          sourceAgentId={agents.displayAgentId}
          targetAgentId={agents.pendingHandoffTargetAgentId}
          agents={agents.selectableAgents}
          sessionBusy={running}
          userContextMode={session.userContextMode}
          submitting={handoffSubmitting}
          error={handoffError}
          onCancel={() => {
            setHandoffError(null);
            agents.cancelPendingHandoff();
          }}
          onStartBlankChat={() => {
            setHandoffError(null);
            agents.startBlankChatWithPendingAgent();
          }}
          onConfirmHandoff={() => void handleConfirmAgentHandoff()}
        />
      </div>
    </AutomationConfigurationContext>
  );
}
