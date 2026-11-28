import { chatRunManager } from '@/features/chat/session/chat-run-manager';
import { useInitialTurnNavigation } from '@/features/chat/session/use-initial-turn-navigation';
import { AutomationConfigurationContext } from '@/features/automations/automation-configuration-context';
import { AutomationConfigurationPanel } from '@/features/automations/automation-task-card';
import { chatVirtualScroll, pauseChatTailFollowing } from '@/features/chat/scroll/chat-virtual-scroll';
import * as Dialog from '@radix-ui/react-dialog';
import { DeviceInteractionPanel } from '@/features/endpoint-tools/device-interaction-panel';
import { serializeUserTurnDocument } from '@xopcai/gateway-contract';
import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { FileText } from 'lucide-react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import useSWR from 'swr';

import { agentRuntimeModelsSwrKey, fetchAgentRuntimeModelsCached } from '@/features/chat/api/registry-api';
import { ReadAloudDock } from '@/features/voice/read-aloud-dock';
import { fetchCommandsCached } from '@/features/chat/palette/command-palette-api';
import { startsWithRegisteredSlashCommand } from '@/features/chat/palette/slash-command-wire';
import { Skeleton } from '@/components/ui/skeleton';
import { SkillDiscoveryWelcome } from '@/features/skills/skill-discovery-welcome';
import { ChatComposer } from '@/features/chat/composer/chat-composer';
import type { ComposerDraftSeed } from '@/features/chat/composer/use-composer-editor';
import { PageContextPreview } from '@/features/chat/context/page-context-preview';
import { pageContextDrafts, pageContextDraftKey } from '@/features/chat/context/page-context-draft';
import { usePersonalUnread } from '@/features/personal-agent/use-personal-unread';
import { useChatSessionStore } from '@/features/chat/session/chat-session-store';
import { ProjectDirectoryStatus } from '@/features/chat/composer/project-directory-status';
import { useProjectSessionComposer } from '@/features/chat/composer/use-project-session-composer';
import { dispatchFillChatComposer } from '@/features/chat/composer/fill-composer-dispatch';
import { MAX_COMPOSER_CONTEXT_REFS } from '@/features/chat/composer/composer.types';
import type {
  ComposerAttachmentSummary,
  ComposerContextRef,
  ComposerSendHandler,
} from '@/features/chat/composer/composer.types';
import { useChatProjectScope } from '@/features/chat/scope/use-chat-project-scope';
import { ChatPageHeaderRegistration } from '@/features/chat/chat-page-header-registration';
import { AgentHandoffDialog } from '@/features/chat/agent-selection/agent-handoff-dialog';
import { ChatAgentSelector } from '@/features/chat/agent-selection/chat-agent-selector';
import { ChatRealtimeStatus } from '@/features/chat/agent-selection/chat-realtime-status';
import {
  SessionHandoffIncomingBanner,
  SessionHandoffOutgoingStrip,
  SessionHandoffWelcomeCard,
} from '@/features/chat/agent-selection/session-handoff-banner';
import { transferComposerDraft } from '@/features/chat/composer/use-persisted-composer';
import { ConversationPlanDock } from '@/features/chat/messages/conversation-plan-dock';
import { TaskSessionBanner } from '@/features/chat/task/task-session-banner';
import {
  conversationPlanFromTaskPlanState,
  extractActiveTurnConversationPlan,
} from '@/features/chat/messages/conversation-plan';
import { useChatMusicGeneration } from '@/features/chat/music/chat-music-generation';
import { useChatImageGeneration } from '@/features/chat/image/chat-image-generation';
import { isVideoDraftConfirmation, useChatVideoGeneration } from '@/features/chat/video/chat-video-generation';
import { MessageList, type ChatTimelineEntry } from '@/features/chat/messages/message-list';
import { chatScrollBehavior, chatTimelineAnchorIndex } from '@/features/chat/scroll/chat-scroll-geometry';
import { usePersonalSendTransition } from '@/features/chat/messages/use-personal-send-transition';
import type { Message } from '@/features/chat/messages/messages.types';
import {
  extractUserMessagePlainText,
  messageAttachmentsToWire,
} from '@/features/chat/messages/user-message-plain-text';
import { userMessageTurnTarget } from '@/features/chat/messages/user-round-index';
import { ScrollToBottomDock } from '@/features/chat/scroll/scroll-to-bottom-button';
import { useChatScrollViewport } from '@/features/chat/scroll/use-chat-scroll-viewport';
import { ChatFindBar } from '@/features/chat/find/chat-find-bar';
import { useChatFind } from '@/features/chat/find/use-chat-find';
import { useChatSession } from '@/features/chat/session/use-chat-session';
import { useChatSessionMetadata } from '@/features/chat/session/use-chat-session-metadata';
import { buildComposerDraftSeed, newChatHrefForProject } from '@/features/chat/session/composer-handoff-params';
import { ChatTimelinePanel } from '@/features/chat/timeline/chat-timeline-panel';
import { ChatTimelineRail } from '@/features/chat/timeline/chat-timeline-rail';
import { ClarifyPrompt } from '@/features/chat/composer/clarify-prompt';
import { SecretRequestCard } from '@/features/chat/secrets/secret-request-card';
import { messages } from '@/i18n/messages';
import { cn } from '@/lib/cn';
import { useGatewayStore } from '@/stores/gateway-store';
import { useLocaleStore } from '@/stores/locale-store';
import { wireTextForSlashCommandEntry } from '@/features/chat/palette/slash-command-wire-text';
import { useWelcomeSuggestionContext } from '@/features/chat/welcome/use-welcome-suggestion-context';
import {
  buildWelcomeSpotlight,
  type WelcomeSuggestionSelection,
} from '@/features/chat/welcome/welcome-suggestions';
import { ProductAutomationFeedback } from '@/features/automations/product-automation-feedback';
import { appendNoteContent, createTaskNote, getNote, quickCapture } from '@/features/notes/notes-api';
import { noteDetailHref } from '@/features/notes/note-detail-route';
import { useWorkspacePanelStore } from '@/stores/workspace-panel-store';
import { useWorkspaceEditorAgentStore } from '@/stores/workspace-editor-agent-store';
import { useChatRunPresenceStore } from '@/features/chat/session/chat-run-presence-store';
import { AgentRunErrorBanner } from '@/features/chat/messages/agent-run-error-banner';
import { AgentSetupWelcome } from '@/features/chat/agent-setup-welcome';
import { parseAgentRunError } from '@/features/chat/messages/agent-run-error-parser';
import { agentsAppDetailPath } from '@/features/settings/agents/agents-app-path';
import { agentListDisplayName } from '@/features/settings/agents/agent-display-names';
import { showComposerNotification } from '@/features/chat/composer/composer-notifications';
import { showActivity } from '@/stores/activity-store';
import { Button } from '@/components/ui/button';
import { useTaskDetail } from '@/features/tasks/use-task-detail';
import { peekComposerAttachmentHandoff } from '@/features/chat/composer/composer-attachment-handoff';
import { takeComposerPayloadHandoff } from '@/features/chat/composer/composer-payload-handoff';

const ChatTerminalDock = lazy(async () => {
  const module = await import('@/features/chat/terminal/chat-terminal-dock');
  return { default: module.ChatTerminalDock };
});

type PendingSourceNoteSave = {
  sourceNoteId: string;
  resolve: () => void;
  reject: () => void;
};

type SourceNoteSaveDraft = {
  heading: string;
  content: string;
};

export function ChatPage({ beforeSend, prepareSendContext, onRunSettled, composerPlaceholder, embeddedAttachmentHandoffId, draftSeed, sourceNoteInView = false, embedded = false, conversationId, taskId: boundTaskId, personal = false, personalWelcome, automationWorkspace = false, automationTimelineEntries, readOnly = false, onHistoryReady, automationExecution = false, initialTurnId, onInitialTurnLocated }: {
  embedded?: boolean;
  beforeSend?: () => Promise<boolean>;
  prepareSendContext?: () => Promise<ComposerContextRef | null>;
  onRunSettled?: () => void;
  composerPlaceholder?: string;
  embeddedAttachmentHandoffId?: string;
  draftSeed?: { id: number; text: string } | null;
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
  personalWelcome?: { name: string; addressAs?: string; opening?: string;
    };
} = {}) {
  const language = useLocaleStore((s) => s.language);
  const m = messages(language);
  const token = useGatewayStore((s) => s.conversationId);
  const navigate = useNavigate();
  const location = useLocation();
  const { pathname } = location;
  const usesHeaderOverlay = personal || (!embedded && /^\/chat(?:\/|$)/.test(pathname));
  const [searchParams, setSearchParams] = useSearchParams();
  /** Dedupe applying the same `?skill=` / `?slash=` seed for a session (StrictMode-safe). */
  const routeComposerSeedMarkerRef = useRef<string | null>(null);

  const welcomeDraftSeq = useRef(0);
  const pendingSourceNoteSaveRef = useRef<PendingSourceNoteSave | null>(null);
  const [welcomeDraftSeed, setWelcomeDraftSeed] = useState<ComposerDraftSeed | null>(null);
  const [injectedDraftSeed, setInjectedDraftSeed] = useState<{ id: number; text: string } | null>(null);
  useEffect(() => { setInjectedDraftSeed(draftSeed ?? null); }, [draftSeed]);
  const [personalCalibrationDismissed, setPersonalCalibrationDismissed] = useState(() =>
    Boolean(conversationId && window.localStorage.getItem(`personal-calibration:${conversationId}`)));
  const [sourceNoteLoadedTitle, setSourceNoteLoadedTitle] = useState<string | null>(null);
  const [sourceNoteSaveDraft, setSourceNoteSaveDraft] = useState<SourceNoteSaveDraft | null>(null);
  const [sourceNoteSaveSubmitting, setSourceNoteSaveSubmitting] = useState(false);
  const [sourceNoteSaveError, setSourceNoteSaveError] = useState<string | null>(null);
  const [handoffSubmitting, setHandoffSubmitting] = useState(false);
  const [handoffError, setHandoffError] = useState<string | null>(null);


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
  const editingUserTurn = followUp.composerMode.kind === 'editTurn' ? followUp.composerMode : null;

  const readableHistoryReady = useChatSessionStore(state => Boolean(session.conversationId && !state.shellError
    && state.sessions[session.conversationId]?.historyStatus === 'ready'));
  useEffect(() => {
    if (readableHistoryReady && msgSlice.items.length > 0) onHistoryReady?.();
  }, [readableHistoryReady, msgSlice.items.length, onHistoryReady]);

  useLayoutEffect(() => {
    if ((!automationWorkspace && !automationExecution) || !session.conversationId) return;
    const id = session.conversationId;
    useWorkspacePanelStore.setState({ conversationIdOverride: id });
    return () => {
      if (useWorkspacePanelStore.getState().conversationIdOverride === id) {
        useWorkspacePanelStore.setState({ conversationIdOverride: null });
      }
    };
  }, [automationWorkspace, automationExecution, session.conversationId]);

  const skillDiscovery = !personal && !embedded && !taskId && searchParams.get('scene') === 'find-skills';
  const automationSetupRequested = automationWorkspace || searchParams.get('setup') === 'automation';
  const agentSetup = !embedded && !taskId && searchParams.get('agentSetup') === '1';
  const skillQuery = personal ? '' : searchParams.get('skill')?.trim() ?? '';
  const slashQuery = personal ? '' : searchParams.get('slash')?.trim() ?? '';
  useEffect(() => {
    if (!personal || (!searchParams.has('skill') && !searchParams.has('slash'))) return;
    const next = new URLSearchParams(searchParams);
    next.delete('skill');
    next.delete('slash');
    setSearchParams(next, { replace: true });
  }, [personal, searchParams, setSearchParams]);

  const draftQuery = searchParams.get(automationWorkspace ? 'chatDraft' : 'draft') ?? '';
  const autoSendQuery = searchParams.get('autoSend') === '1';
  const attachmentHandoffId = searchParams.get('attachmentHandoff');
  const attachmentsHandoffId = searchParams.get('attachmentsHandoff');
  const chatConversationId = session.decodedKey ?? session.conversationId;
  const [launchFile, setLaunchFile] = useState<Pick<File, 'name' | 'type'> | null>(null);
  const launchFileSessionRef = useRef<string | null>(null);
  useEffect(() => {
    if (attachmentHandoffId) {
      const file = peekComposerAttachmentHandoff(attachmentHandoffId);
      if (file) setLaunchFile(file);
      launchFileSessionRef.current = chatConversationId;
      return;
    }
    if (launchFileSessionRef.current !== chatConversationId) {
      launchFileSessionRef.current = chatConversationId;
      setLaunchFile(null);
    }
  }, [attachmentHandoffId, chatConversationId]);
  const markChatRunViewed = useChatRunPresenceStore((state) => state.markViewed);
  const chatRunUnread = useChatRunPresenceStore((state) => (
    chatConversationId ? state.runs[chatConversationId]?.unread : false
  ));
  useEffect(() => {
    if (chatConversationId && chatRunUnread) markChatRunViewed(chatConversationId);
  }, [chatConversationId, chatRunUnread, markChatRunViewed]);
  const { data: sessionMetadata } = useChatSessionMetadata(chatConversationId);
  const automationSetup = automationSetupRequested || Boolean(sessionMetadata?.identity?.customData?.automationSetup);
  const videoAvailable = (!embedded || personal) && !taskId && !agentSetup && !automationSetup;
  const videoConversationId = videoAvailable ? chatConversationId : null;
  const adjustVideoDraft = useCallback(() => {
    welcomeDraftSeq.current += 1;
    setWelcomeDraftSeed({ id: welcomeDraftSeq.current, preserveDraft: true,
      text: language === 'zh' ? '把视频草稿改成' : 'Adjust the video draft to ' });
  }, [language]);
  const videoGeneration = useChatVideoGeneration(videoConversationId, language, msgSlice.items, {
    chatBusy: stream.streaming || stream.sending, readOnly, onAdjust: adjustVideoDraft,
  });
  const musicTimeline = useChatMusicGeneration(videoConversationId, language, stream.streaming || stream.sending, msgSlice.items);
  const imageTimeline = useChatImageGeneration(videoConversationId, language, stream.streaming || stream.sending, msgSlice.items);
  const secretTimelineEntries = useMemo<ChatTimelineEntry[]>(() => {
    if (!secretRequests.answered.length) return [];
    const respondNoop = async () => ({ ok: true as const });
    return secretRequests.answered.map((request) => {
      const afterMessageIndex = msgSlice.items.findLastIndex(
        (message) => message.role === 'assistant' && message.turnId === request.runId,
      );
      return {
        id: `secret-request:${request.requestId}`,
        timestamp: request.updatedAt || request.createdAt,
        ...(afterMessageIndex >= 0 ? { afterMessageIndex } : {}),
        content: (
          <SecretRequestCard
            request={request}
            labels={m.chat.secretRequest}
            onSubmit={respondNoop}
          />
        ),
      };
    });
  }, [secretRequests.answered, m.chat.secretRequest, msgSlice.items]);
  const chatTimelineEntries = useMemo(() => [...(automationTimelineEntries ?? []), ...videoGeneration.timelineEntries, ...musicTimeline, ...imageTimeline, ...secretTimelineEntries],
    [automationTimelineEntries, videoGeneration.timelineEntries, musicTimeline, imageTimeline, secretTimelineEntries]);
  const mediaSource = personalSourceTurnId?.startsWith('music-generation:') || personalSourceTurnId?.startsWith('video-generation:') || personalSourceTurnId?.startsWith('image-generation:');
  const mediaSourceIndex = mediaSource ? chatTimelineEntries.findIndex(entry => entry.id === personalSourceTurnId) : -1;
  const { draft: pendingVideoDraft, confirmDraft: confirmVideoDraft } = videoGeneration;
  const automationSetupBound = Boolean((sessionMetadata?.identity?.customData?.automationSetup as { automationId?: string } | undefined)?.automationId);
  const handleForkAssistantTurn = useCallback(async (lastTurnId: string) => {
    if (!chatConversationId) return;
    try {
      const fork = await session.sessionManager.forkSessionAtTurn(chatConversationId, lastTurnId);
      window.dispatchEvent(new CustomEvent('session-created', {
        detail: { key: fork.conversationId, conversationId: fork.conversationId },
      }));
      showComposerNotification('success', m.chat.messageForkCreated);
      navigate(`/chat/${encodeURIComponent(fork.conversationId)}`);
    } catch (err) {
      showComposerNotification(
        'error',
        err instanceof Error ? err.message : m.chat.messageForkFailed,
      );
      throw err;
    }
  }, [chatConversationId, m.chat.messageForkCreated, m.chat.messageForkFailed, navigate, session.sessionManager]);

  useEffect(() => {
    setHandoffError(null);
  }, [agents.pendingHandoffTargetAgentId]);

  const executeAgentHandoff = useCallback(async (targetAgentId: string, options?: { fromDialog?: boolean }) => {
    if (!chatConversationId || !targetAgentId || handoffSubmitting) return;
    setHandoffSubmitting(true);
    setHandoffError(null);
    try {
      const res = await session.sessionManager.handoffSessionToAgent(chatConversationId, {
        targetAgentId,
        confirmRestrictedContext: true,
      });
      await transferComposerDraft(chatConversationId, res.conversationId).catch(() => false);
      window.dispatchEvent(new CustomEvent('session-created', {
        detail: { key: res.conversationId, conversationId: res.conversationId },
      }));
      window.dispatchEvent(new CustomEvent('session-updated', {
        detail: { key: chatConversationId, handoffUpdated: true },
      }));
      const targetOpt = agents.selectableAgents.find((a) => a.id === targetAgentId);
      const targetName = targetOpt
        ? agentListDisplayName(targetOpt, m.agentsSettings)
        : targetAgentId;
      const toastText = res.selectedCount > 0
        ? m.chat.handoffCreatedWithCountToast
            .replace('{{count}}', String(res.selectedCount))
            .replace('{{target}}', targetName)
        : m.chat.handoffCreatedToast.replace('{{target}}', targetName);
      showComposerNotification('success', toastText);
      agents.completePendingHandoffNavigation(res.conversationId, targetAgentId);
    } catch (err) {
      const message = err instanceof Error ? err.message : m.chat.handoffFailedToast;
      if (options?.fromDialog) {
        setHandoffError(message);
      } else {
        showComposerNotification('error', message);
      }
    } finally {
      setHandoffSubmitting(false);
    }
  }, [
    agents,
    chatConversationId,
    handoffSubmitting,
    m.agentsSettings,
    m.chat.handoffCreatedToast,
    m.chat.handoffCreatedWithCountToast,
    m.chat.handoffFailedToast,
    session.sessionManager,
  ]);

  const handleConfirmAgentHandoff = useCallback(async () => {
    const targetAgentId = agents.pendingHandoffTargetAgentId;
    if (!targetAgentId) return;
    await executeAgentHandoff(targetAgentId, { fromDialog: true });
  }, [agents.pendingHandoffTargetAgentId, executeAgentHandoff]);
  const latestMessage = msgSlice.items.at(-1);
  const showPersonalCalibration = personal && !personalCalibrationDismissed && !stream.streaming && !stream.sending
    && latestMessage?.role === 'assistant'
    && msgSlice.items.filter(item => item.role === 'user').length === 1
    && msgSlice.items.filter(item => item.role === 'assistant').length === 1
    && !msgSlice.items.some(item => item.role === 'task');
  const dismissPersonalCalibration = (draft?: string) => {
    setPersonalCalibrationDismissed(true);
    if (conversationId) window.localStorage.setItem(`personal-calibration:${conversationId}`, '1');
    if (draft) {
      welcomeDraftSeq.current += 1;
      setWelcomeDraftSeed({ id: welcomeDraftSeq.current, text: draft });
    }
  };




  useEffect(() => {
    routeComposerSeedMarkerRef.current = null;
  }, [session.conversationId]);

  useEffect(() => {
    if (!auth.hasToken) return;
    if (!skillQuery && !slashQuery && !draftQuery && !(session.projectPreparation && attachmentsHandoffId)) return;
    if (autoSendQuery && !session.projectPreparation) return;
    if (session.showSessionLoading || session.sessionRoutePending) return;
    if (!session.conversationId && !session.projectPreparation) return;

    const preparedAttachments = session.projectPreparation && attachmentsHandoffId
      ? takeComposerPayloadHandoff(attachmentsHandoffId) ?? undefined : undefined;

    const stripRouteComposerParams = () => {
      const next = new URLSearchParams(searchParams);
      next.delete('skill');
      next.delete('slash');
      next.delete(automationWorkspace ? 'chatDraft' : 'draft');
      if (session.projectPreparation) {
        next.delete('autoSend');
        next.delete('attachmentsHandoff');
      }
      const qs = next.toString();
      navigate({ pathname, search: qs ? `?${qs}` : '' }, { replace: true });
    };

    /** After session + clear effect; same idea as `fillChatComposerWithNavigate` (rAF / microtask). */
    const applyWireSeed = (text: string, marker: string) => {
      if (routeComposerSeedMarkerRef.current === marker) return;
      routeComposerSeedMarkerRef.current = marker;
      queueMicrotask(() => {
        if (preparedAttachments?.length) {
          dispatchFillChatComposer(text, preparedAttachments);
        } else {
          welcomeDraftSeq.current += 1;
          setWelcomeDraftSeed({ id: welcomeDraftSeq.current, text });
        }
        stripRouteComposerParams();
      });
    };

    const composerDraftSeed = buildComposerDraftSeed(skillQuery, draftQuery);
    if (composerDraftSeed || preparedAttachments?.length) {
      const marker = `${session.conversationId}:draft:${composerDraftSeed}`;
      applyWireSeed(composerDraftSeed ?? '', marker);
      return;
    }

    if (skillQuery) {
      stripRouteComposerParams();
      return;
    }

    const slashNameRe = /^[a-zA-Z][a-zA-Z0-9_-]*$/;
    if (!slashNameRe.test(slashQuery)) {
      stripRouteComposerParams();
      return;
    }
    const marker = `${session.conversationId}:slash:${slashQuery}`;
    if (routeComposerSeedMarkerRef.current === marker) return;
    queueMicrotask(() => {
      void (async () => {
        try {
          const cmds = await fetchCommandsCached();
          const needle = slashQuery.toLowerCase();
          const c = cmds.find(
            (x) =>
              x.name.toLowerCase() === needle ||
              (Array.isArray(x.aliases) && x.aliases.some((a) => a.toLowerCase() === needle)),
          );
          if (c) {
            if (routeComposerSeedMarkerRef.current === marker) return;
            routeComposerSeedMarkerRef.current = marker;
            welcomeDraftSeq.current += 1;
            setWelcomeDraftSeed({ id: welcomeDraftSeq.current, text: wireTextForSlashCommandEntry(c) });
          }
        } finally {
          stripRouteComposerParams();
        }
      })();
    });
  }, [
    auth.hasToken,
    automationWorkspace,
    skillQuery,
    slashQuery,
    draftQuery,
    autoSendQuery,
    attachmentsHandoffId,
    session.projectPreparation,
    searchParams,
    session.showSessionLoading,
    session.sessionRoutePending,
    session.conversationId,
    navigate,
    pathname,
  ]);

  const {
    scrollRef,
    composerDockRef,
    atBottom,
    registerListContentRef,
    scrollToBottom,
    showScrollToBottom,
    replySpaceRef,
    reserveReplySpace,
    onScroll: onChatViewportScroll,
  } = useChatScrollViewport({
    hasToken: auth.hasToken,
    showSessionLoading: session.showSessionLoading,
    conversationId: session.conversationId,
    chatMessages: msgSlice.items,
    streaming: stream.streaming,
    hasMore: session.hasMore,
    loadingMore: session.loadingMore,
    loadMoreMessages: session.loadMoreMessages,
  });
  useEffect(() => {
    if (!automationWorkspace || !atBottom || !automationTimelineEntries?.length) return;
    const frame = requestAnimationFrame(() => scrollToBottom(false));
    return () => cancelAnimationFrame(frame);
  }, [automationWorkspace, automationTimelineEntries, atBottom, scrollToBottom]);
  const onPersonalSendDispatched = usePersonalSendTransition({
    enabled: personal,
    conversationId: session.conversationId,
    messages: msgSlice.items,
    viewportRef: scrollRef,
  });
  const [activeMessageIndex, setActiveMessageIndex] = useState(0);
  const timelineRafRef = useRef<number | null>(null);
  const pendingTimelineDisplayIndexRef = useRef<number | null>(null);
  const timelineDisplayOffset = useMemo(() => {
    let maxDisplayIndex = -1;
    for (const item of timeline.items) {
      if (typeof item.displayIndex === 'number' && Number.isFinite(item.displayIndex)) {
        maxDisplayIndex = Math.max(maxDisplayIndex, item.displayIndex);
      }
    }
    if (maxDisplayIndex < 0) return 0;
    return Math.max(0, maxDisplayIndex + 1 - msgSlice.items.length);
  }, [msgSlice.items.length, timeline.items]);

  const scrollToLocalMessageIndex = useCallback(
    (localMessageIndex: number) => {
      const root = scrollRef.current;
      if (!root) return false;
      const target = root.querySelector<HTMLElement>(
        `[data-chat-message-index="${localMessageIndex}"], [data-chat-timeline-index="${localMessageIndex}"]`,
      );
      if (!target) {
        const revealed = chatVirtualScroll(root)?.reveal(localMessageIndex) ?? false;
        if (revealed && localMessageIndex < msgSlice.items.length) setActiveMessageIndex(localMessageIndex);
        return revealed;
      }
      pauseChatTailFollowing(root);
      if (localMessageIndex < msgSlice.items.length) setActiveMessageIndex(localMessageIndex);
      const rootRect = root.getBoundingClientRect();
      const targetRect = target.getBoundingClientRect();
      const scrollTop = root.scrollTop + targetRect.top - rootRect.top - 16;
      root.scrollTo({ top: Math.max(0, scrollTop), behavior: chatScrollBehavior() });
      return true;
    },
    [msgSlice.items.length, scrollRef],
  );

  const updateActiveMessageIndex = useCallback(() => {
    const root = scrollRef.current;
    if (!root) return;
    const next = chatTimelineAnchorIndex(root);
    setActiveMessageIndex((prev) => (prev === next ? prev : next));
  }, [scrollRef]);

  const scheduleTimelineActiveUpdate = useCallback(() => {
    if (timelineRafRef.current != null) return;
    timelineRafRef.current = requestAnimationFrame(() => {
      timelineRafRef.current = null;
      updateActiveMessageIndex();
    });
  }, [updateActiveMessageIndex]);

  const handleChatScroll = useCallback(() => {
    onChatViewportScroll();
    scheduleTimelineActiveUpdate();
  }, [onChatViewportScroll, scheduleTimelineActiveUpdate]);

  const handleTimelineSelect = useCallback(
    (messageIndex: number) => {
      const localMessageIndex = messageIndex - timelineDisplayOffset;
      if (localMessageIndex < 0 || localMessageIndex >= msgSlice.items.length) {
        if (localMessageIndex < 0 && session.hasMore && !session.loadingMore) {
          pendingTimelineDisplayIndexRef.current = messageIndex;
          void session.loadMoreMessages();
        }
        return;
      }
      pendingTimelineDisplayIndexRef.current = null;
      scrollToLocalMessageIndex(localMessageIndex);
    },
    [
      msgSlice.items.length,
      scrollToLocalMessageIndex,
      session.hasMore,
      session.loadMoreMessages,
      session.loadingMore,
      timelineDisplayOffset,
    ],
  );
  useInitialTurnNavigation({
    conversationId: session.conversationId, turnId: mediaSource ? undefined : personalSourceTurnId ?? initialTurnId,
    requestKey: personalSourceTurnId ? location.key : undefined, assistantOnly: Boolean(personalSourceTurnId),
    messages: msgSlice.items, ready: readableHistoryReady,
    hasMore: session.hasMore, loadingMore: session.loadingMore, loadMore: session.loadMoreMessages,
    reveal: scrollToLocalMessageIndex, onLocated: onInitialTurnLocated,
  });
  const locatedMediaSource = useRef<string | undefined>(undefined);
  const mediaSourceNavigationKey = location.key;
  useEffect(() => {
    if (!readableHistoryReady || mediaSourceIndex < 0 || locatedMediaSource.current === mediaSourceNavigationKey) return;
    const frame = requestAnimationFrame(() => {
      if (scrollToLocalMessageIndex(msgSlice.items.length + mediaSourceIndex)) locatedMediaSource.current = mediaSourceNavigationKey;
    });
    return () => cancelAnimationFrame(frame);
  }, [mediaSourceNavigationKey, mediaSourceIndex, msgSlice.items.length, readableHistoryReady, scrollToLocalMessageIndex]);
  const chatFind = useChatFind({
    conversationId: session.conversationId,
    taskId,
    messages: msgSlice.items,
    displayOffset: timelineDisplayOffset,
    viewportRef: scrollRef,
    onRevealDisplayIndex: handleTimelineSelect,
  });

  useEffect(() => {
    const pending = pendingTimelineDisplayIndexRef.current;
    if (pending == null) return;
    const localMessageIndex = pending - timelineDisplayOffset;
    if (localMessageIndex >= 0 && localMessageIndex < msgSlice.items.length) {
      pendingTimelineDisplayIndexRef.current = null;
      requestAnimationFrame(() => scrollToLocalMessageIndex(localMessageIndex));
      return;
    }
    if (localMessageIndex < 0 && session.hasMore && !session.loadingMore) {
      void session.loadMoreMessages();
      return;
    }
    if (localMessageIndex >= msgSlice.items.length || !session.hasMore) {
      pendingTimelineDisplayIndexRef.current = null;
    }
  }, [
    msgSlice.items.length,
    scrollToLocalMessageIndex,
    session.hasMore,
    session.loadMoreMessages,
    session.loadingMore,
    timelineDisplayOffset,
  ]);

  useEffect(() => {
    scheduleTimelineActiveUpdate();
  }, [msgSlice.items.length, scheduleTimelineActiveUpdate, session.conversationId, timelineDisplayOffset]);

  useEffect(() => {
    return () => {
      if (timelineRafRef.current != null) {
        cancelAnimationFrame(timelineRafRef.current);
      }
    };
  }, []);

  useEffect(() => {
    setWelcomeDraftSeed(null);
  }, [session.conversationId]);

  const onPickWelcomePrompt = useCallback((selection: WelcomeSuggestionSelection) => {
    welcomeDraftSeq.current += 1;
    setWelcomeDraftSeed({ id: welcomeDraftSeq.current, text: selection.prompt });
  }, []);
  const canChangeWorkingDirectory = Boolean(
    session.conversationId &&
    !session.showSessionLoading &&
    !session.sessionRoutePending &&
    session.workspaceSource !== 'project' &&
    session.workspaceSource !== 'execution_environment' &&
    msgSlice.items.length === 0,
  );

  const setWorkspaceEditorAgentId = useWorkspaceEditorAgentStore((s) => s.setAgentId);

  useEffect(() => {
    if (!auth.hasToken) return;
    setWorkspaceEditorAgentId(agents.displayAgentId);
    return () => setWorkspaceEditorAgentId('');
  }, [auth.hasToken, agents.displayAgentId, setWorkspaceEditorAgentId]);

  const isCreatingSession = session.conversationPhase === 'creating-session';
  const isLoadingHistory = session.conversationPhase === 'loading-history';
  usePersonalUnread(personal && !isLoadingHistory ? chatConversationId : null, personal);
  const isSessionTransitioning = isCreatingSession || isLoadingHistory;
  const handleChatAgentSelect = useCallback((nextAgentId: string) => {
    const next = nextAgentId.trim().toLowerCase();
    if (!next) return;
    const hasConversationMessages = Boolean(
      chatConversationId && !isSessionTransitioning && msgSlice.items.length > 0,
    );
    if (!hasConversationMessages || next === agents.displayAgentId) {
      agents.onChatAgentChange(next);
      return;
    }
    const targetOpt = agents.selectableAgents.find((a) => a.id === next);
    const needsConfirmation = Boolean(
      targetOpt?.execution
      || session.userContextMode === 'temporary'
      || session.userContextMode === 'off'
      || stream.streaming
      || stream.sending,
    );
    if (needsConfirmation) {
      agents.onChatAgentChange(next);
      return;
    }
    void executeAgentHandoff(next, { fromDialog: false });
  }, [
    agents,
    chatConversationId,
    executeAgentHandoff,
    isSessionTransitioning,
    msgSlice.items.length,
    session.userContextMode,
    stream.sending,
    stream.streaming,
  ]);
  /** Match `MessageList` empty welcome: tighter vertical padding so the first screen fits without scrolling. */
  const showConversationLoading = isLoadingHistory;
  const compactWelcomeLayout =
    !showConversationLoading && msgSlice.items.length === 0 && !automationTimelineEntries?.length && !videoGeneration.timelineEntries.length && !musicTimeline.length && !stream.streaming;
  const latestConversationPlan = useMemo(
    () => {
      if (stream.taskPlan) {
        const livePlan = conversationPlanFromTaskPlanState(stream.taskPlan);
        if (!livePlan) return null;
        const fallback = extractActiveTurnConversationPlan(msgSlice.items, stream.streaming);
        return { plan: livePlan, changeSummary: fallback?.changeSummary ?? null };
      }
      return extractActiveTurnConversationPlan(msgSlice.items, stream.streaming);
    },
    [msgSlice.items, stream.streaming, stream.taskPlan],
  );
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
  const loadedProject = useChatProjectScope(chatConversationId, searchParams.get('projectId'));
  const scopedProject = session.projectPreparation?.project ?? loadedProject;
  const [composerContextRefs, setComposerContextRefs] = useState<ComposerContextRef[]>([]);
  const [composerAttachmentSummaries, setComposerAttachmentSummaries] = useState<ComposerAttachmentSummary[]>([]);
  const contextGatewayUrl = useGatewayStore(state => state.baseUrl);
  const pageContextKey = chatConversationId ? pageContextDraftKey(contextGatewayUrl, token, chatConversationId) : null;
  const pageContextDraft = pageContextDrafts.store(state => pageContextKey ? state.drafts[pageContextKey] : undefined);
  const contextSwitchSourceRef = useRef<string | null | undefined>(undefined);
  const [updatingContext, setUpdatingContext] = useState(false);
  useLayoutEffect(() => {
    if (chatConversationId && chatConversationId !== contextSwitchSourceRef.current) {
      contextSwitchSourceRef.current = undefined;
    }
  }, [chatConversationId]);
  useEffect(() => {
    let cancelled = false;
    setSourceNoteLoadedTitle(null);
    if (!sourceNoteId) return undefined;
    void getNote(sourceNoteId)
      .then((note) => {
        if (cancelled) return;
        setSourceNoteLoadedTitle(note?.title?.trim() || null);
      })
      .catch(() => {
        if (!cancelled) setSourceNoteLoadedTitle(null);
      });
    return () => {
      cancelled = true;
    };
  }, [sourceNoteId]);

  const sourceNoteTitle =
    sourceNoteLoadedTitle || sessionMetadata?.sourceNoteTitle || m.chat.sourceNoteFallbackTitle;
  const welcomeContextState = useWelcomeSuggestionContext({
    enabled:
      auth.hasToken &&
      Boolean(chatConversationId || scopedProject) &&
      !agentSetup &&
      msgSlice.items.length === 0 &&
      !session.showSessionLoading &&
      !session.sessionRoutePending,
    conversationId: chatConversationId,
    suppressProjectContext: Boolean(
      sourceNoteId ||
      launchFile ||
      session.workspaceSource === 'execution_environment' ||
      session.workspaceSource === 'session_override' ||
      session.workspaceSource === 'agent_workspace'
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
    { revalidateOnFocus: false, shouldRetryOnError: false },
  );
  const canEditExternalTurns = !welcomeAgent.execution || externalRuntimeMeta?.supportsRollback === true;
  const canForkExternalTurns = !welcomeAgent.execution || externalRuntimeMeta?.supportsFork !== false;
  const welcomeSpotlight = useMemo(
    () =>
      buildWelcomeSpotlight(welcomeContextState.context, m.chat.welcomeSpotlight, {
        contextStatus: welcomeContextState.status,
      }),
    [
      m.chat.welcomeSpotlight,
      welcomeContextState.context,
      welcomeContextState.status,
    ],
  );
  const welcomeSelection = useMemo<WelcomeSuggestionSelection | null>(
    () =>
      welcomeSpotlight.recommendation
        ? {
            suggestionId: welcomeSpotlight.recommendation.id,
            contextKind: welcomeSpotlight.contextKind,
            prompt: welcomeSpotlight.recommendation.prompt,
          }
        : null,
    [welcomeSpotlight],
  );

  const sendScope = useRef(0);
  useEffect(() => {
    sendScope.current++;
    return () => { sendScope.current++; };
  }, [conversationId, token]);
  const wasRunning = useRef(false);
  const running = stream.sending || stream.streaming;
  useEffect(() => {
    const settled = wasRunning.current && !running;
    wasRunning.current = running;
    if (settled) onRunSettled?.();
  }, [onRunSettled, running]);

  const prepareContext = useCallback(async (refs: ComposerContextRef[] | undefined) => {
    const scope = sendScope.current;
    if (beforeSend && !await beforeSend()) return null;
    if (scope !== sendScope.current) return null;
    if (!prepareSendContext) return { refs };
    const ref = await prepareSendContext();
    if (scope !== sendScope.current) return null;
    if (!ref) {
      showComposerNotification('error', language === 'zh' ? '工作簿暂不可用，请检查左侧的编辑或保存状态后重试。' : 'Check the workbook’s edit or save status and try again.');
      return null;
    }
    const existing = refs?.find(other => other.kind === ref.kind && other.sourceId === ref.sourceId);
    if (existing) return { refs: refs?.map(other => other === existing ? { ...ref, refId: existing.refId } : other) };
    if ((refs?.length ?? 0) >= MAX_COMPOSER_CONTEXT_REFS) {
      showComposerNotification('warning', m.chat.commandPalette.contextLimitReached, { max: MAX_COMPOSER_CONTEXT_REFS - 1 });
      return null;
    }
    return { refs: [...(refs ?? []), ref] };
  }, [beforeSend, language, m.chat.commandPalette.contextLimitReached, prepareSendContext]);

  const handleComposerSend = useCallback(
    (...[text, attachments, thinkingLevel, refs, sendOptions]: Parameters<ComposerSendHandler>) => {
      const dispatch = (contextRefs: ComposerContextRef[] | undefined) => {
        if (pageContextDraft && (editingUserTurn || startsWithRegisteredSlashCommand(text))) {
          useChatSessionStore.getState().setShellError(m.chat.pageContext.pending);
          return false;
        }
        if (editingUserTurn) {
          return stream.replaceLatestUserTurn(
            editingUserTurn.turnId,
            text,
            attachments,
            thinkingLevel,
            contextRefs,
            sendOptions?.submittedAt,
          );
        }
        if (pendingVideoDraft && !attachments?.length && !contextRefs?.length && !pageContextDraft && isVideoDraftConfirmation(text)) {
          return confirmVideoDraft();
        }
        let dispatched = false;
        const acceptance = stream.sendMessage(
          text,
          attachments,
          thinkingLevel,
          contextRefs,
          undefined,
          pageContextDraft?.envelope,
          (clientSubmissionId, messageRenderKey) => {
            dispatched = true;
            reserveReplySpace(messageRenderKey ?? clientSubmissionId);
            sendOptions?.onDispatched?.({ clientSubmissionId, messageRenderKey });
          },
          undefined,
          sendOptions?.submittedAt,
        );
        if (!dispatched) return acceptance;
        if (pageContextKey && pageContextDraft) pageContextDrafts.remove(pageContextKey, pageContextDraft);
        return true;
      };
      if (!beforeSend && !prepareSendContext) return dispatch(refs);
      return prepareContext(refs).then(prepared => prepared ? dispatch(prepared.refs) : false);
    },
    [beforeSend, prepareSendContext, prepareContext, editingUserTurn, stream.replaceLatestUserTurn, stream.sendMessage, pageContextDraft, pageContextKey, m.chat.pageContext.pending, reserveReplySpace, pendingVideoDraft, confirmVideoDraft],
  );

  const projectComposer = useProjectSessionComposer({
    preparation: session.projectPreparation,
    conversationId: chatConversationId,
    ready: session.modelConfigReady && !isSessionTransitioning,
    onSend: handleComposerSend,
  });

  const handleEditUserMessage = useCallback((message: Message) => {
    const target = userMessageTurnTarget(message);
    if (!target || !session.conversationId) return;
    const generation = chatRunManager.getGeneration(session.conversationId);
    const runId = chatRunManager.getResumeRunId(session.conversationId);
    void followUp.beginEditTurn(target, {
      text: message.userTurnDocument ? serializeUserTurnDocument(message.userTurnDocument) : extractUserMessagePlainText(message.content),
      attachments: messageAttachmentsToWire(message.attachments) ?? [],
      contextRefs: message.contextRefs?.flatMap(ref => ref.kind === 'mcp_resource' ? [] : [{
        refId: ref.refId, kind: ref.kind, sourceId: ref.sourceId, expectedVersion: ref.version, title: ref.title, fileKind: ref.fileKind,
      }]) ?? [],
    }).then(accepted => { if (accepted) stream.settleStoppedRun(generation, runId); });
  }, [followUp.beginEditTurn, stream.settleStoppedRun, session.conversationId]);

  const handleReacquireEdit = useCallback((draft: import('@/features/chat/composer/composer.types').ComposerDraft) => {
    if (followUp.composerMode.kind === 'editFollowUp') {
      void followUp.beginEditFollowUp(followUp.composerMode.inputId);
    } else if (followUp.composerMode.kind === 'editTurn' && session.conversationId) {
      const generation = chatRunManager.getGeneration(session.conversationId);
      const runId = chatRunManager.getResumeRunId(session.conversationId);
      void followUp.beginEditTurn(followUp.composerMode.turnId, draft)
        .then(accepted => { if (accepted) stream.settleStoppedRun(generation, runId); });
    }
  }, [followUp.composerMode, followUp.beginEditFollowUp, followUp.beginEditTurn, session.conversationId, stream.settleStoppedRun]);

  const handleCancelUserMessageEdit = followUp.cancelEditor;

  useEffect(() => {
    if (!autoSendQuery || (!draftQuery.trim() && !attachmentsHandoffId)) return;
    if (!auth.hasToken || session.showSessionLoading || session.sessionRoutePending) return;
    if (!session.conversationId || !session.modelConfigReady || session.modelConfigSaving || stream.sending || stream.streaming) return;
    const message = buildComposerDraftSeed(skillQuery, draftQuery);
    const attachments = attachmentsHandoffId
      ? takeComposerPayloadHandoff(attachmentsHandoffId)
      : undefined;
    if (!message && !attachments?.length) return;
    const marker = `${session.conversationId}:auto-send:${message ?? ''}:${attachmentsHandoffId ?? ''}`;
    if (routeComposerSeedMarkerRef.current === marker) return;
    routeComposerSeedMarkerRef.current = marker;
    const next = new URLSearchParams(searchParams);
    next.delete('skill');
    next.delete('slash');
    next.delete('draft');
    next.delete('autoSend');
    next.delete('attachmentsHandoff');
    const query = next.toString();
    navigate({ pathname, search: query ? `?${query}` : '' }, { replace: true });
    void handleComposerSend(message ?? '', attachments ?? undefined);
  }, [
    auth.hasToken,
    autoSendQuery,
    attachmentsHandoffId,
    draftQuery,
    handleComposerSend,
    navigate,
    pathname,
    searchParams,
    session.conversationId,
    session.modelConfigReady,
    session.modelConfigSaving,
    session.sessionRoutePending,
    session.showSessionLoading,
    skillQuery,
    stream.sending,
    stream.streaming,
  ]);
  const closeSourceNoteSaveDialog = useCallback(() => {
    pendingSourceNoteSaveRef.current?.reject();
    pendingSourceNoteSaveRef.current = null;
    setSourceNoteSaveDraft(null);
    setSourceNoteSaveSubmitting(false);
  }, []);

  useEffect(() => {
    closeSourceNoteSaveDialog();
  }, [closeSourceNoteSaveDialog, sourceNoteId]);

  const timelineLabels = useMemo(
    () => ({
      title: m.chat.timelineTitle,
      turn: m.chat.timelineTurn,
      messageFallback: m.chat.timelineMessageFallback,
      toolCount_one: m.chat.timelineToolCount_one,
      toolCount_other: m.chat.timelineToolCount_other,
      searchedWeb: m.chat.stepSearchedWeb,
      searchedMemory: m.chat.stepSearchedMemory,
      searchedCode: m.chat.stepSearchedCode,
      searched: m.chat.stepSearched,
      readFile: m.chat.stepReadFile,
      runCommand: m.chat.stepRunCommand,
      listDirectory: m.chat.stepListDirectory,
      writeFile: m.chat.stepWriteFile,
      editFile: m.chat.stepEditFile,
      openUrl: m.chat.stepOpenUrl,
      fetchUrl: m.chat.stepFetchUrl,
      unknownTool: m.chat.stepUnknownTool,
    }),
    [
      m.chat.timelineTitle,
      m.chat.timelineTurn,
      m.chat.timelineMessageFallback,
      m.chat.timelineToolCount_one,
      m.chat.timelineToolCount_other,
      m.chat.stepSearchedWeb,
      m.chat.stepSearchedMemory,
      m.chat.stepSearchedCode,
      m.chat.stepSearched,
      m.chat.stepReadFile,
      m.chat.stepRunCommand,
      m.chat.stepListDirectory,
      m.chat.stepWriteFile,
      m.chat.stepEditFile,
      m.chat.stepOpenUrl,
      m.chat.stepFetchUrl,
      m.chat.stepUnknownTool,
    ],
  );

  const handleSaveAssistantToSourceNote = useCallback(
    async (content: string) => {
      if (!sourceNoteId) return;
      pendingSourceNoteSaveRef.current?.reject();
      setSourceNoteSaveSubmitting(false);
      const sourceLine = m.chat.sourceNoteAppendSourceLine.replace(
        '{{time}}',
        new Date().toLocaleString(language),
      );
      setSourceNoteSaveDraft({
        heading: m.chat.sourceNoteAppendHeading,
        content: `${sourceLine}\n\n${content.trim()}`,
      });
      return new Promise<void>((resolve, reject) => {
        pendingSourceNoteSaveRef.current = {
          sourceNoteId,
          resolve,
          reject,
        };
      });
    },
    [language, m.chat.sourceNoteAppendHeading, m.chat.sourceNoteAppendSourceLine, sourceNoteId],
  );

  const currentPath = `${location.pathname}${location.search}`;
  const handleSaveAssistantAsNote = useCallback(async (content: string) => {
    try {
      const note = await quickCapture(content.trim(), 'web');
      showComposerNotification('success', m.chat.messageSavedToNote, undefined, {
        href: noteDetailHref(currentPath, note.id),
      });
    } catch (err) {
      showComposerNotification('error', err instanceof Error ? err.message : m.notes.quickCaptureFailed);
      throw err;
    }
  }, [currentPath, m.chat.messageSavedToNote, m.notes.quickCaptureFailed]);

  const handleConfirmSourceNoteSave = useCallback(async () => {
    const pending = pendingSourceNoteSaveRef.current;
    if (!pending || !sourceNoteSaveDraft) return;
    const heading = sourceNoteSaveDraft.heading.trim() || m.chat.sourceNoteAppendHeading;
    const content = sourceNoteSaveDraft.content.trim();
    if (!content) return;

    setSourceNoteSaveSubmitting(true);
    setSourceNoteSaveError(null);
    try {
      await appendNoteContent(pending.sourceNoteId, content, heading);
      window.dispatchEvent(
        new CustomEvent('note-updated', {
          detail: {
            noteId: pending.sourceNoteId,
            source: 'chat',
            conversationId: chatConversationId,
          },
        }),
      );
      pending.resolve();
      pendingSourceNoteSaveRef.current = null;
      setSourceNoteSaveDraft(null);
    } catch (err) {
      setSourceNoteSaveError(err instanceof Error ? err.message : m.chat.sourceNoteSaveFailed);
    } finally {
      setSourceNoteSaveSubmitting(false);
    }
  }, [
    chatConversationId,
    m.chat.sourceNoteAppendHeading,
    m.chat.sourceNoteSaveFailed,
    m.chat.sourceNoteSaveSuccess,
    sourceNoteSaveDraft,
  ]);

  const handleExtractAssistantTask = useCallback(
    async (content: string) => {
      if (!sourceNoteId) return;
      const title = content.trim().split(/\n+/)[0]?.replace(/^[-#*>\s]+/, '').trim() || m.chat.sourceNoteTaskFallbackTitle;
      try {
        await createTaskNote(title.slice(0, 120), {
          sourceNoteId,
          sourceConversationId: chatConversationId,
        });
      } catch (err) {
        showComposerNotification('error', err instanceof Error ? err.message : m.chat.sourceNoteTaskFailed);
        throw err;
      }
    },
    [
      chatConversationId,
      m.chat.sourceNoteTaskFailed,
      m.chat.sourceNoteTaskFallbackTitle,
      m.chat.sourceNoteTaskSuccess,
      sourceNoteId,
    ],
  );

  const handleDraftSourceNoteDigest = useCallback(async () => {
    if (!sourceNoteId) return;
    const scope = sendScope.current;
    if (beforeSend && (!await beforeSend() || scope !== sendScope.current)) return;
    const prompt = m.chat.sourceNoteDigestPrompt.replace('{{title}}', sourceNoteTitle);
    if (stream.streaming || stream.sending) {
      void followUp.addPendingFollowUp(prompt);
      showActivity({
        tone: 'info',
        status: 'done',
        title: m.chat.sourceNoteDigestQueued,
        source: language === 'zh' ? '笔记整理' : 'Note digest',
        dedupeKey: sourceNoteId ? `note-digest:${sourceNoteId}` : undefined,
      });
      return;
    }
    void stream.sendMessage(prompt);
  }, [
    beforeSend,
    followUp,
    language,
    m.chat.sourceNoteDigestPrompt,
    m.chat.sourceNoteDigestQueued,
    sourceNoteId,
    sourceNoteTitle,
    stream,
  ]);

  const handleProjectChange = useCallback(async (projectId: string | null) => {
    if (updatingContext || projectComposer.busy) return;
    if (session.projectPreparation) {
      navigate(newChatHrefForProject(projectId), { state: { forceNewChat: true, agentId: agents.displayAgentId, temporary: session.userContextMode === 'temporary' } });
      return;
    }
    if (contextSwitchSourceRef.current !== undefined || stream.sending || stream.streaming || isSessionTransitioning) return;
    contextSwitchSourceRef.current = chatConversationId;
    setUpdatingContext(true);
    try {
      if (projectId) {
        navigate(newChatHrefForProject(projectId), { state: { forceNewChat: true, agentId: agents.displayAgentId, temporary: session.userContextMode === 'temporary' } });
      } else {
        await session.createNewSession({ forceNew: true, projectId, temporary: session.userContextMode === 'temporary' });
      }
    } catch (error) {
      contextSwitchSourceRef.current = undefined;
      showComposerNotification('error', m.chat.composerContext.changeFailed, {
        error: error instanceof Error ? error.message : String(error),
      });
    } finally {
      setUpdatingContext(false);
    }
  }, [chatConversationId, isSessionTransitioning, m.chat.composerContext.changeFailed, updatingContext, projectComposer.busy, session.createNewSession, session.projectPreparation, session.userContextMode, stream.sending, stream.streaming, navigate, agents.displayAgentId]);

  const handleRemoveProject = useCallback(() => handleProjectChange(null), [handleProjectChange]);
  const handleComposerWorkspaceChange = useCallback(async (path: string) => {
    if (updatingContext || isSessionTransitioning || stream.sending || stream.streaming || !canChangeWorkingDirectory) return;
    setUpdatingContext(true);
    try {
      await session.onSessionWorkingDirectoryChange(path);
    } finally {
      setUpdatingContext(false);
    }
  }, [updatingContext, isSessionTransitioning, stream.sending, stream.streaming, canChangeWorkingDirectory, session.onSessionWorkingDirectoryChange]);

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
  }), [updatingContext, projectComposer.busy, scopedProject, composerContextRefs, composerAttachmentSummaries, pageContextDraft, language, handleRemoveProject, m.chat.scopeRemoveProject, sourceNoteId, handleDraftSourceNoteDigest, m.chat.sourceNoteDigestAction]);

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

      {!embedded || automationWorkspace ? <ChatPageHeaderRegistration
        inline={automationWorkspace}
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
      /> : null}

      <div className="relative flex min-h-0 w-full flex-1 flex-col">
        {embedded && sourceNoteId && !sourceNoteInView ? (
          <div className="shrink-0 border-b border-edge-subtle bg-surface-panel/80 px-3 py-1.5 sm:px-5 xl:px-6">
            <div className="flex min-w-0 flex-wrap items-center justify-between gap-2 text-xs text-fg-muted">
              <span className="min-w-0 truncate">
                {m.chat.sourceNoteBanner.replace('{{title}}', sourceNoteTitle)}
              </span>
              <div className="flex shrink-0 items-center gap-2">
                <button
                  type="button"
                  className="inline-flex h-7 items-center gap-1.5 rounded-md border border-edge-subtle px-2 font-medium text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent"
                  onClick={handleDraftSourceNoteDigest}
                >
                  <FileText className="size-3.5" strokeWidth={1.75} aria-hidden />
                  <span>{m.chat.sourceNoteDigestAction}</span>
                </button>
                <Link
                  to={noteDetailHref(`${location.pathname}${location.search}`, sourceNoteId)}
                  className="font-medium text-accent transition-colors hover:text-accent-fg"
                >
                  {m.chat.sourceNoteOpen}
                </Link>
              </div>
            </div>
          </div>
        ) : null}
        <div className={cn(
          'relative flex min-h-0 min-w-0 flex-1 flex-col',
          personal ? '[--chat-composer-bottom-radius:1.65rem]' : '[--chat-composer-bottom-radius:1rem]',
          compactWelcomeLayout
            ? '[--chat-composer-bottom-space:max(0.625rem,env(safe-area-inset-bottom))]'
            : '[--chat-composer-bottom-space:max(0.5rem,env(safe-area-inset-bottom))] sm:[--chat-composer-bottom-space:max(1rem,env(safe-area-inset-bottom))]',
        )}>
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
          {!embedded || automationWorkspace ? (
            <div className={cn(
              'pointer-events-none absolute bottom-0 left-1/2 z-20 hidden w-full max-w-[calc(var(--max-width-chat-frame)+8rem)] -translate-x-1/2 xl:block',
              usesHeaderOverlay ? 'top-[var(--app-chat-header-height,0px)]' : 'top-0',
            )}>
              <div className="pointer-events-auto absolute inset-y-0 right-0">
                <ChatTimelineRail
                  items={timeline.items}
                  activeMessageIndex={activeMessageIndex + timelineDisplayOffset}
                  labels={timelineLabels}
                  onSelectMessage={handleTimelineSelect}
                />
              </div>
            </div>
          ) : null}
          <div
            ref={scrollRef}
            data-chat-scroll-viewport
            data-app-chat-scroll={usesHeaderOverlay ? '' : undefined}
            className={cn(
              'chat-messages chat-messages--wide-viewport chat-messages--composer-fade relative min-h-0 flex-1 overflow-y-auto overflow-x-hidden [overflow-anchor:none] [scrollbar-gutter:stable_both-edges]',
              compactWelcomeLayout ? 'chat-messages--compact-welcome pt-5 pb-2' : 'py-4',
            )}
            onScroll={handleChatScroll}
            tabIndex={0}
            data-chat-find-open={chatFind.open ? '' : undefined}
          >
            {usesHeaderOverlay ? <ChatRealtimeStatus /> : null}
            {!embedded && sessionMetadata?.handoffFrom && msgSlice.items.length > 0 ? (
              <SessionHandoffIncomingBanner
                handoffFrom={sessionMetadata.handoffFrom}
                agents={agents.selectableAgents}
              />
            ) : !embedded && !sessionMetadata?.handoffFrom && sessionMetadata?.parentConversationId ? (
              <div className="shrink-0 border-b border-edge-subtle bg-surface-panel/80 px-3 py-2 text-xs text-fg-muted sm:px-5 xl:px-6">
                <Link
                  to={`/chat/${encodeURIComponent(sessionMetadata.parentConversationId)}`}
                  className="font-medium text-accent transition-colors hover:text-accent-fg"
                >
                  {m.chat.forkedFromConversation.replace(
                    '{{name}}',
                    sessionMetadata.forkedFromSessionName || m.chat.forkedFromConversationFallback,
                  )}
                </Link>
                <span className="ms-2">{m.chat.forkSharedWorkspaceNotice}</span>
              </div>
            ) : null}
            {(location.state as { fromAgentEditor?: boolean } | null)?.fromAgentEditor &&
            agents.displayAgentId ? (
              <div className="shrink-0 border-b border-edge-subtle bg-surface-panel/80 px-3 py-1.5 sm:px-5 xl:px-6">
                <Link
                  to={agentsAppDetailPath(agents.displayAgentId)}
                  className="inline-flex items-center gap-1 text-xs font-medium text-accent transition-colors hover:text-accent-fg"
                >
                  <span aria-hidden>←</span>
                  {m.agentsSettings.backToEditor}
                </Link>
              </div>
            ) : null}
            <div className={embedded && !personal ? 'px-3' : 'px-3 sm:px-5 xl:px-6'}>
              <div
                data-chat-message-frame
                className={cn('mx-auto w-full min-w-0', (!embedded || personal || automationWorkspace) && 'max-w-[var(--max-width-chat-frame)]')}
              >
              {isLoadingHistory ? (
                <div className="flex min-h-[min(40vh,20rem)] w-full flex-col gap-10 py-8" aria-busy="true">
                  <div className="flex justify-end">
                    <Skeleton className="h-11 w-[min(70%,22rem)] rounded-2xl" />
                  </div>
                  <div className="flex flex-col gap-3">
                    <Skeleton className="h-4 w-24" />
                    <Skeleton className="h-4 w-[min(82%,36rem)]" />
                    <Skeleton className="h-4 w-[min(74%,32rem)]" />
                    <Skeleton className="h-4 w-[min(48%,22rem)]" />
                  </div>
                  <div className="flex justify-end">
                    <Skeleton className="h-11 w-[min(62%,18rem)] rounded-2xl" />
                  </div>
                </div>
              ) : (
                <>
                  {session.loadingMore ? (
                    <div className="mb-3 text-center text-xs text-fg-muted">{m.chat.loadOlder}</div>
                  ) : null}
                  {automationSetup && !automationWorkspace && chatConversationId ? <AutomationConfigurationPanel conversationId={chatConversationId} language={language} running={stream.streaming || stream.sending} /> : null}
                  {automationSetup && !automationWorkspace && msgSlice.items.length > 0 ? <Link className="mb-4 inline-block rounded-md px-2 py-1 text-xs text-fg-muted hover:bg-surface-hover" to="/automations">{language === 'zh' ? '← 定时任务' : '← Scheduled tasks'}</Link> : null}
                  {!embedded && taskId ? (
                    <div className="hidden md:block">
                      <TaskSessionBanner taskId={taskId} />
                    </div>
                  ) : null}
                  {null}
                  {null}
                  {!embedded && chatConversationId ? (
                    <ProductAutomationFeedback
                      eventType="session.transcript.updated"
                      source="sessions"
                      payloadKey="conversationId"
                      payloadValue={chatConversationId}
                      className="mb-6"
                    />
                  ) : null}
                  <MessageList
                    key={chatConversationId}
                    scrollRef={scrollRef}
                    messages={msgSlice.items}
                    timelineEntries={chatTimelineEntries}
                    personal={personal}
                    authToken={token ?? undefined}
                    conversationId={session.decodedKey ?? session.conversationId}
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
                    welcomeSpotlight={welcomeSpotlight}
                    welcomeOverlay={
                      personal && personalWelcome ? (
                        <div className="mx-auto flex w-full max-w-2xl flex-col items-start gap-3 px-4 py-8 text-fg">
                          <h2 className="text-2xl font-semibold">{language === 'zh' ? `你好${personalWelcome.addressAs ? `，${personalWelcome.addressAs}` : ''}。我们从哪里开始？` : `Hello${personalWelcome.addressAs ? `, ${personalWelcome.addressAs}` : ''}. Where should we start?`}</h2>
                          <p className="max-w-xl text-sm leading-relaxed text-fg-muted">{personalWelcome.opening ?? (language === 'zh' ? '想讨论问题、整理思路或推进工作，都可以直接说。' : 'Bring a question, an idea, or work to move forward.')}</p>
                          <button
                            type="button"
                            disabled={session.sessionRoutePending || session.showSessionLoading}
                            className="min-h-11 rounded-lg border border-edge px-3 py-2 text-left text-sm text-fg hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-50"
                            onClick={() => {
                              welcomeDraftSeq.current += 1;
                              setWelcomeDraftSeed({ id: welcomeDraftSeq.current, text: m.chat.personalStarterPrompt });
                            }}
                          >
                            {m.chat.personalStarterPrompt}
                          </button>
                        </div>
                      ) : automationSetup ? (
                        <div className="mx-auto max-w-xl px-4 py-10 text-center">
                          <h2 className="text-xl font-semibold text-fg">{automationSetupBound ? (language === 'zh' ? '想怎么调整这个任务？' : 'What would you like to change?') : (language === 'zh' ? '你想安排什么任务？' : 'What would you like to schedule?')}</h2>
                          <p className="mt-2 text-sm leading-6 text-fg-muted">{automationSetupBound ? (language === 'zh' ? '直接说要改的内容、时间，或告诉我暂停、恢复。' : 'Change what it does or when it runs, or ask to pause or resume.') : (language === 'zh' ? '说说要做的事，时间和细节我们一起确定。' : 'Tell us what to do. We’ll work out the timing and details together.')}</p>
                          {!automationWorkspace ? <Link className="mt-4 inline-block text-xs text-fg-muted hover:text-fg" to="/automations">{language === 'zh' ? '← 返回定时任务' : '← Back to scheduled tasks'}</Link> : null}
                        </div>
                      ) : agentSetup ? (
                        <AgentSetupWelcome
                          agentName={welcomeAgent.name?.trim() || agents.displayAgentId}
                          messages={m.agentsSettings}
                          disabled={session.sessionRoutePending || session.showSessionLoading}
                          onPick={(text) => {
                            welcomeDraftSeq.current += 1;
                            setWelcomeDraftSeed({ id: welcomeDraftSeq.current, text });
                          }}
                        />
                      ) : skillDiscovery ? (
                        <SkillDiscoveryWelcome sk={m.skills}
                          disabled={session.sessionRoutePending || session.showSessionLoading}
                          onPick={(text) => {
                            welcomeDraftSeq.current += 1;
                            setWelcomeDraftSeed({ id: welcomeDraftSeq.current, text: buildComposerDraftSeed('find-skills', text)! });
                          }} />
                      ) : !embedded && sessionMetadata?.handoffFrom ? (
                        <SessionHandoffWelcomeCard
                          handoffFrom={sessionMetadata.handoffFrom}
                          targetAgentId={agents.displayAgentId}
                          agents={agents.selectableAgents}
                        />
                      ) : undefined
                    }
                    compactWelcome={embedded}
                    onDeleteRound={taskId || !canEditExternalTurns ? undefined : stream.deleteMessageRound}
                    onRetryUserMessageRound={taskId || !canEditExternalTurns ? undefined : stream.retryUserMessageRound}
                    deleteRoundDisabled={stream.streaming || stream.sending}
                    onEditUserMessage={taskId || !canEditExternalTurns ? undefined : handleEditUserMessage}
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
                    trailingContent={showPersonalCalibration ? (
                      <div className="mx-auto w-full max-w-2xl rounded-2xl border border-edge-subtle bg-surface-panel px-4 py-3 text-sm">
                        <p className="text-fg-muted">{language === 'zh' ? '这个回答合适吗？点选后可以在输入框修改，再发给我。' : 'Did that response work for you? Pick an adjustment, edit it, then send.'}</p>
                        <div className="mt-3 flex flex-wrap gap-2">
                          {([
                            [language === 'zh' ? '再短一点' : 'Make it shorter', language === 'zh' ? '这次回答再短一点。' : 'Please make this answer shorter.'],
                            [language === 'zh' ? '更温和一点' : 'A little gentler', language === 'zh' ? '这次回答的语气更温和一点。' : 'Please make this answer a little gentler.'],
                          ] as const).map(([label, draft]) => <button key={label} type="button" onClick={() => dismissPersonalCalibration(draft)} className="rounded-full border border-edge px-3 py-1.5 text-xs text-fg transition-colors hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent">{label}</button>)}
                          <button type="button" onClick={() => dismissPersonalCalibration()} className="rounded-full px-3 py-1.5 text-xs text-fg-muted transition-colors hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent">{language === 'zh' ? '这样就好' : 'Looks good'}</button>
                        </div>
                      </div>
                    ) : !embedded && sessionMetadata?.handoffs.length ? (
                      <SessionHandoffOutgoingStrip
                        handoffs={sessionMetadata.handoffs}
                        agents={agents.selectableAgents}
                      />
                    ) : null}
                  />
                </>
              )}
              </div>
            </div>
          </div>

          <div
            ref={composerDockRef}
            className="pointer-events-none absolute inset-x-0 bottom-0 z-10"
          >
            <div className={embedded && !personal ? 'px-3' : 'px-3 sm:px-5 xl:px-6'}>
              <div
                data-chat-composer-frame
                data-primary-chat-composer={!embedded || undefined}
                className={cn(
                  'pointer-events-auto relative mx-auto w-full min-w-0 pb-[var(--chat-composer-bottom-space)]',
                  (!embedded || personal || automationWorkspace) && 'max-w-[calc(var(--max-width-chat-frame)+14px)]',
                  compactWelcomeLayout ? 'pt-2.5' : 'pt-2 sm:pt-4',
                )}
              >
              <ScrollToBottomDock
                visible={!session.showSessionLoading && showScrollToBottom}
                onClick={() => scrollToBottom(true)}
                running={stream.streaming || stream.sending}
              />
              <div
                className="absolute bottom-full right-0 z-20 mb-2 flex items-center rounded-full border border-edge-subtle bg-surface-overlay p-1 shadow-elevated backdrop-blur-sm empty:hidden xl:hidden"
              >
                {!embedded || automationWorkspace ? <ChatTimelinePanel
                  items={timeline.items}
                  activeMessageIndex={activeMessageIndex + timelineDisplayOffset}
                  labels={timelineLabels}
                  openLabel={m.chat.timelineOpen}
                  closeLabel={m.chat.timelineClose}
                  currentLabel={m.chat.timelineCurrent}
                  onSelectMessage={handleTimelineSelect}
                /> : null}
              </div>
              <ClarifyPrompt
                prompt={clarify.clarifyPrompt}
                focusRequestKey={focusClarification && focusClarification === clarify.clarifyPrompt?.requestId ? location.key : undefined}
                submitting={clarify.clarifySubmitting}
                submitError={clarify.clarifySubmitError}
                labels={m.chat}
                onSubmit={clarify.submitClarifyAnswer}
                onAgentDecide={clarify.letAgentDecideClarification}
                onCancel={clarify.cancelClarification}
              />
              {!readOnly ? secretRequests.pending.map((request) => (
                <SecretRequestCard
                  key={request.requestId}
                  request={request}
                  submitting={Boolean(secretRequests.submittingById[request.requestId])}
                  submitError={secretRequests.errorsById[request.requestId] ?? null}
                  labels={m.chat.secretRequest}
                  onSubmit={(payload) => secretRequests.respond(request.requestId, payload)}
                  onClearError={secretRequests.clearError}
                />
              )) : null}
              {latestConversationPlan ? (
                <ConversationPlanDock
                  plan={latestConversationPlan.plan}
                  changeSummary={latestConversationPlan.changeSummary}
                  isStreaming={stream.streaming}
                  labels={{
                    heading: m.chat.planHeading,
                    stepProgress: m.chat.planStepProgress,
                    completedProgress: m.chat.planCompletedProgress,
                    finished: m.chat.planFinished,
                    ended: m.chat.planEnded,
                    planned: m.chat.planPlanned,
                    filesChangedOne: m.chat.planFilesChanged_one,
                    filesChangedOther: m.chat.planFilesChanged_other,
                  }}
                />
              ) : null}
              {skillDiscovery && msgSlice.items.length > 0 ? (
                <div className="mb-2 text-right">
                  <Link to="/capabilities/skills" className="text-xs text-accent-fg hover:underline">
                    {m.skills.findBack}
                  </Link>
                </div>
              ) : null}
              <ReadAloudDock />
              <DeviceInteractionPanel conversationId={session.conversationId} active={stream.streaming || stream.sending} />
              <div className={cn((clarify.clarifyPrompt || (!readOnly && secretRequests.pending.length > 0)) && 'opacity-55 transition-opacity duration-150 hover:opacity-100 focus-within:opacity-100')}>
              <ChatComposer
                personal={personal}
                addActions={!readOnly && (videoAvailable || Boolean(window.electronAPI?.screenshot)) ? {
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
                        welcomeDraftSeq.current += 1;
                        setWelcomeDraftSeed({ id: welcomeDraftSeq.current, preserveDraft: true,
                          text: language === 'zh' ? '帮我生成一段视频：' : 'Generate a video: ' });
                      },
                    },
                    {
                      kind: 'music' as const,
                      label: language === 'zh' ? '创作音乐' : 'Create music',
                      onSelect: () => {
                        welcomeDraftSeq.current += 1;
                        setWelcomeDraftSeed({ id: welcomeDraftSeq.current, preserveDraft: true,
                          text: language === 'zh' ? '帮我做一段轻快的纯音乐，适合旅行视频。' : 'Make an upbeat instrumental track for a travel video.' });
                      },
                    },
                    ] : []),
                  ],
                } : undefined}
                nextTurnSuggestionsEnabled={!stream.streaming}
                onPersonalSendDispatched={personal ? onPersonalSendDispatched : undefined}
                placeholder={composerPlaceholder ?? (personal
                  ? stream.streaming || stream.sending
                    ? m.chat.inputPlaceholderSteering
                    : language === 'zh' ? `发消息给「${personalWelcome?.name || 'Personal AI'}」…` : `Message ${personalWelcome?.name || 'Personal AI'}…`
                  : agentSetup ? m.agentsSettings.setupComposerPlaceholder : skillDiscovery ? m.skills.findPlaceholder : undefined)}
                composerContext={!agentSetup && !embedded && !taskId && !editingUserTurn && !showConversationLoading && msgSlice.items.length === 0 ? {
                  project: scopedProject,
                  disabled: updatingContext || projectComposer.busy || (isSessionTransitioning && !session.projectPreparation),
                  directoryStatus: session.projectPreparation ? (
                    <ProjectDirectoryStatus composer={projectComposer} />
                  ) : undefined,
                  workspacePath: session.effectiveWorkspacePath,
                  canChangeWorkspace: canChangeWorkingDirectory,
                  onProjectChange: handleProjectChange,
                  onWorkspaceChange: handleComposerWorkspaceChange,
                } : undefined}
                contextRefs={composerContextRefs}
                pageContextPreview={pageContextDraft && pageContextKey ? <PageContextPreview draft={pageContextDraft} disabled={stream.sending} waiting={stream.streaming}
                  onRemove={() => pageContextDrafts.remove(pageContextKey, pageContextDraft)} /> : undefined}
                setContextRefs={setComposerContextRefs}
                maxContextRefs={prepareSendContext ? MAX_COMPOSER_CONTEXT_REFS - 1 : undefined}
                onDraftAttachmentsChange={setComposerAttachmentSummaries}
                disabled={readOnly || isLoadingHistory || projectComposer.busy || updatingContext}
                sendDisabled={
                  followUp.controlPending || followUp.control.phase === 'stopping' || readOnly || !session.modelConfigReady || (!session.projectPreparation && isSessionTransitioning) ||
                  Boolean(session.projectPreparation && !projectComposer.allowed) ||
                  session.modelConfigSaving || projectComposer.busy || updatingContext
                }
                sending={stream.sending}
                streaming={stream.streaming}
                conversationId={session.conversationId}
                embeddedAttachmentHandoffId={embeddedAttachmentHandoffId}
                attachmentHandoffReady={(!embedded || personal || Boolean(embeddedAttachmentHandoffId)) && !taskId && !readOnly &&
                  (Boolean(session.projectPreparation) || Boolean(session.conversationId && !isSessionTransitioning))}
                unboundDraftKey={session.conversationId ? undefined : JSON.stringify([pathname, searchParams.get('projectId')])}
                getDraftHandoffTarget={projectComposer.getDraftHandoffTarget}
                prepareContextSession={session.projectPreparation ? projectComposer.prepareSession : undefined}
                welcomeDraftSeed={injectedDraftSeed ?? welcomeDraftSeed}
                welcomeSuggestion={!skillDiscovery && compactWelcomeLayout ? welcomeSelection : null}
                onAcceptWelcomeSuggestion={onPickWelcomePrompt}
                thinkingLevel={session.thinkingLevel}
                modelSupportsThinking={session.modelSupportsThinking}
                onThinkingChange={session.onSessionThinkingLevelChange}
                onSend={projectComposer.send}
                composerMode={followUp.composerMode}
                onRestoreEditor={followUp.restoreEditor}
                onComposerHydrated={followUp.markComposerHydrated}
                onReacquireEdit={handleReacquireEdit}
                inputControl={followUp.control}
                onResumeQueue={() => void followUp.resumeQueue().catch(() => {})}
                editingUserTurnId={editingUserTurn?.turnId}
                onCancelUserMessageEdit={handleCancelUserMessageEdit}
                onAbort={() => void stream.abort().catch(() => {})}
                onAddPendingFollowUp={async (text, atts, contextRefs, interrupt, delivery) => {
                  const prepared = beforeSend || prepareSendContext ? await prepareContext(contextRefs) : { refs: contextRefs };
                  if (!prepared) {
                    throw new Error(prepareSendContext
                      ? (language === 'zh' ? '工作簿还未就绪，请重试。' : 'The workbook is not ready. Try again.')
                      : (language === 'zh' ? '请先保存笔记，再发送消息。' : 'Save the note before sending.'));
                  }
                  await followUp.addPendingFollowUp(text, atts, prepared.refs, pageContextDraft?.envelope, interrupt, delivery);
                  if (pageContextKey && pageContextDraft) pageContextDrafts.remove(pageContextKey, pageContextDraft);
                }}
                onSteeringInterrupt={pageContextDraft ? undefined : async (text, atts, contextRefs) => {
                  const prepared = beforeSend || prepareSendContext ? await prepareContext(contextRefs) : { refs: contextRefs };
                  if (!prepared) return false;
                  return stream.interruptAndSend(text, atts, undefined, prepared.refs);
                }}
                pendingFollowUps={followUp.pendingFollowUps}
                editingFollowUpId={followUp.editingFollowUpId}
                onBeginEditFollowUp={followUp.beginEditFollowUp}
                onCancelEditFollowUp={followUp.cancelEditFollowUp}
                onCommitEditFollowUp={async (id, text, atts, level, contextRefs) => {
                  const prepared = prepareSendContext ? await prepareContext(contextRefs) : { refs: contextRefs };
                  return prepared ? followUp.commitEditFollowUp(id, text, atts, level, prepared.refs) : false;
                }}
                onPendingFollowUpRemove={followUp.removePendingFollowUp}
                onPendingFollowUpMove={followUp.movePendingFollowUp}
                onPendingFollowUpReorder={followUp.reorderPendingFollowUp}
                onPendingFollowUpSteer={(id) => void followUp.steerPendingFollowUp(id).catch(() => {})}
                onPendingFollowUpSend={(id) => void followUp.sendQueuedInput(id).catch(() => {})}
                steeringFollowUpId={followUp.steeringFollowUpId}
                sessionModel={session.sessionModel}
                showModelSelector={!personal}
                onModelChange={session.onSessionModelChange}
                agentSelector={
                  !embedded && !personal && !automationWorkspace && !agentSetup && !taskId && agents.showChatAgentSelector ? (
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
                    />
                  ) : undefined
                }
                externalAgentId={welcomeAgent.execution ? agents.displayAgentId : undefined}
                serviceTier={session.serviceTier}
                onServiceTierChange={
                  !personal && (session.projectPreparation || session.conversationId) && welcomeAgent.execution
                    ? session.onSessionServiceTierChange
                    : undefined
                }
                modelDisabled={
                  (isSessionTransitioning && !session.projectPreparation) || projectComposer.busy || session.modelConfigSaving
                }
                onChatAgentChange={
                  !personal && !agentSetup && !taskId && agents.showChatAgentSelector ? handleChatAgentSelect : undefined
                }
                currentAgentId={agents.displayAgentId}
                voiceAgentName={personal && personalWelcome ? personalWelcome.name : welcomeAgent.name}
                voiceTaskId={taskId ?? undefined}
                prepareVoiceSession={session.projectPreparation ? projectComposer.prepareSession : undefined}
              />
              </div>
              </div>
            </div>
          </div>
        </div>
      </div>
      {(!embedded || automationWorkspace) && chatConversationId && window.electronAPI?.terminal ? (
        <Suspense fallback={null}>
          <ChatTerminalDock key={chatConversationId} conversationId={chatConversationId} />
        </Suspense>
      ) : null}

      <Dialog.Root
        open={sourceNoteSaveDraft !== null}
        onOpenChange={(open) => {
          if (!open && !sourceNoteSaveSubmitting) closeSourceNoteSaveDialog();
        }}
      >
        <Dialog.Portal>
          <Dialog.Overlay className="xopc-dialog-overlay fixed inset-0 z-[80] bg-scrim" />
          <Dialog.Content className="xopc-dialog-content fixed left-1/2 top-1/2 z-[90] flex h-[min(82vh,42rem)] w-[min(100%-2rem,44rem)] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-xl border border-edge bg-surface-overlay shadow-popover outline-none">
            <div className="shrink-0 border-b border-edge-subtle px-5 py-4">
              <Dialog.Title className="text-base font-semibold text-fg">
                {m.chat.sourceNoteSaveDialogTitle}
              </Dialog.Title>
              <Dialog.Description className="mt-1 text-sm text-fg-muted">
                {m.chat.sourceNoteSaveDialogDescription.replace('{{title}}', sourceNoteTitle)}
              </Dialog.Description>
            </div>
            <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-5 py-4">
              {sourceNoteSaveError ? <p className="rounded-lg border border-danger/25 bg-danger-soft px-3 py-2 text-sm text-danger" role="alert">{m.chat.sourceNoteSaveFailed}: {sourceNoteSaveError}</p> : null}
              <label className="flex flex-col gap-1.5 text-sm font-medium text-fg">
                <span>{m.chat.sourceNoteSaveDialogHeadingLabel}</span>
                <input
                  value={sourceNoteSaveDraft?.heading ?? ''}
                  onChange={(event) =>
                    setSourceNoteSaveDraft((draft) =>
                      draft ? { ...draft, heading: event.target.value } : draft,
                    )
                  }
                  className="h-10 rounded-lg border border-edge bg-surface-base px-3 text-sm font-normal text-fg outline-none transition-colors focus:border-accent focus:ring-2 focus:ring-accent/20"
                  disabled={sourceNoteSaveSubmitting}
                />
              </label>
              <label className="flex min-h-0 flex-1 flex-col gap-1.5 text-sm font-medium text-fg">
                <span>{m.chat.sourceNoteSaveDialogContentLabel}</span>
                <textarea
                  value={sourceNoteSaveDraft?.content ?? ''}
                  onChange={(event) =>
                    setSourceNoteSaveDraft((draft) =>
                      draft ? { ...draft, content: event.target.value } : draft,
                    )
                  }
                  className="min-h-[18rem] flex-1 resize-none rounded-lg border border-edge bg-surface-base px-3 py-2 font-mono text-xs leading-relaxed text-fg outline-none transition-colors focus:border-accent focus:ring-2 focus:ring-accent/20"
                  disabled={sourceNoteSaveSubmitting}
                />
              </label>
            </div>
            <div className="flex shrink-0 justify-end gap-2 border-t border-edge-subtle px-5 py-4">
              <Button
                type="button"
                variant="secondary"
                onClick={closeSourceNoteSaveDialog}
                disabled={sourceNoteSaveSubmitting}
              >
                {m.chat.sourceNoteSaveDialogCancel}
              </Button>
              <Button
                type="button"
                variant="primary"
                onClick={() => void handleConfirmSourceNoteSave()}
                disabled={sourceNoteSaveSubmitting || !sourceNoteSaveDraft?.content.trim()}
              >
                {sourceNoteSaveSubmitting
                  ? m.chat.sourceNoteSaveDialogSaving
                  : m.chat.sourceNoteSaveDialogConfirm}
              </Button>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>

      <AgentHandoffDialog
        open={agents.pendingHandoffTargetAgentId !== null}
        sourceAgentId={agents.displayAgentId}
        targetAgentId={agents.pendingHandoffTargetAgentId}
        agents={agents.selectableAgents}
        sessionBusy={stream.streaming || stream.sending}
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
