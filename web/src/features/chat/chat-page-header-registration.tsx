import { ArrowLeft, CornerUpLeft, LoaderCircle, Plus } from 'lucide-react';
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useState } from 'react';
import { useLocation, useNavigate, useParams } from 'react-router-dom';

import { APP_CHROME_NO_DRAG_CLASS } from '@/components/shell/app-chrome';
import { fetchJson } from '@/lib/fetch';
import { apiUrl } from '@/lib/url';
import { getShellChromeRuntime, resolveShellChromeLayout } from '@/components/shell/chrome-layout';
import { ChatAgentSelector } from '@/features/chat/agent-selection/chat-agent-selector';
import type { ChatAgentOption } from '@/features/chat/agent-selection/chat-agents-api';
import { SessionContextPanel, type SessionContextPanelProps } from '@/features/chat/context/session-context-panel';
import { useSessionContext } from '@/features/chat/context/use-session-context';
import { BrowserPreviewButton } from '@/features/browser/browser-preview-button';
import { ChatExecutionTargetPill } from '@/features/endpoint-tools/chat-execution-target-pill';
import { ExecutionDevicePicker } from '@/features/endpoint-tools/execution-device-picker';
import { ChatWorkspaceControl } from '@/features/chat/workspace/chat-workspace-control';
import { matchesTerminalShortcut } from '@/features/chat/terminal/terminal-shortcut';
import {
  matchesSideChatShortcut,
} from '@/features/side-chat/side-chat-shortcut';
import { messages } from '@/i18n/messages';
import { cn } from '@/lib/cn';
import { usePageHeaderStore } from '@/stores/page-header-store';
import { useLocaleStore } from '@/stores/locale-store';
import { useSidebarStore } from '@/stores/sidebar-store';
import { useRightWorkspaceStore } from '@/stores/right-workspace-store';
import { useSideChatStore } from '@/stores/side-chat-store';
import { useMediaQuery } from '@/lib/use-media-query';
import { NewChatLink } from '@/features/chat/session/new-chat-navigation';
import { newChatHrefForProject } from '@/features/chat/session/composer-handoff-params';
import { SessionAgentAvatar } from '@/features/chat/session/session-agent-avatar';
import { ChatSessionMenu } from '@/features/chat/chat-session-menu';

const MAX_MD = '(max-width: 767px)';

type ChatPageHeaderRegistrationProps = {
  inline?: boolean;
  chatHeadline: string;
  avatarState?: { running: boolean; waiting: boolean };
  chatAgents: ChatAgentOption[];
  showChatAgentSelector: boolean;
  chatAgentId: string;
  onChatAgentChange: (agentId: string) => void;
  onStartBlankChatWithAgent?: (agentId: string) => void;
  chatAgentDisabled: boolean;
  conversationId?: string | null;
  hasMessages?: boolean;
  pinned?: boolean;
  archived?: boolean;
  canMoveToProject?: boolean;
  agentRunActive?: boolean;
  workspacePath?: string | null;
  userContextMode?: 'enabled' | 'off' | 'temporary';
  canChangeWorkspace?: boolean;
  workspaceDisabled?: boolean;
  onWorkspaceChange?: (path: string) => Promise<void>;
  prepareTerminalSession?: () => Promise<string | null>;
  terminalDisabled?: boolean;
  showContextControls?: boolean;
  onFindOpen?: () => void;
  projectId?: string | null;
  context?: Pick<SessionContextPanelProps, 'draftRefs' | 'draftAttachments' | 'draftPage' | 'project' | 'onLeaveProject' | 'leaveProjectLabel' | 'onDraftSourceNote' | 'draftSourceNoteLabel'>;
};

/**
 * Shares chat chrome between the shell header and embedded conversation headers.
 */
export const ChatPageHeaderRegistration = memo(function ChatPageHeaderRegistration({
  inline = false,
  chatHeadline,
  avatarState,
  chatAgents,
  showChatAgentSelector,
  chatAgentId,
  onChatAgentChange,
  onStartBlankChatWithAgent,
  chatAgentDisabled,
  conversationId,
  hasMessages = false,
  pinned,
  archived = false,
  canMoveToProject = false,
  agentRunActive = false,
  workspacePath,
  userContextMode = 'enabled',
  canChangeWorkspace = false,
  workspaceDisabled = false,
  onWorkspaceChange,
  prepareTerminalSession,
  terminalDisabled = false,
  showContextControls = true,
  onFindOpen,
  projectId,
  context,
}: ChatPageHeaderRegistrationProps) {
  const language = useLocaleStore((s) => s.language);
  const { conversationId: routeConversationId } = useParams();
  const navigate = useNavigate();
  const { state } = useLocation();
  const linkedChat = !inline && typeof state?.linkedChatOrigin === 'string';
  const backLabel = language === 'zh' ? '返回原对话' : 'Back to previous conversation';
  const routedConversationId = routeConversationId && routeConversationId !== 'new'
    ? decodeURIComponent(routeConversationId)
    : null;
  const activeConversationId = conversationId?.trim() || routedConversationId;
  const { data: contextSummary, error: contextError, mutate: refreshContext } = useSessionContext(activeConversationId ?? null, false);
  const workspaceAvailable = !contextError && (!contextSummary || Boolean(contextSummary.environment?.available));
  const workspaceOpen = useRightWorkspaceStore((s) => s.panes[activeConversationId ?? 'new']?.open === true);
  const m = messages(language);
  const sidebarCollapsed = useSidebarStore((s) => s.collapsed);
  const setSideChatOpen = useSideChatStore((s) => s.setOpen);
  const [terminalPreparing, setTerminalPreparing] = useState(false);
  const [handingOffToAda, setHandingOffToAda] = useState(false);
  const mobileNavOpen = useSidebarStore((s) => s.mobileNavOpen);
  const setPageHeader = usePageHeaderStore((s) => s.setPageHeader);
  const clearPageHeader = usePageHeaderStore((s) => s.clearPageHeader);
  const terminalPlatform = window.electronAPI?.platform;
  const terminalAvailable = Boolean(showContextControls && window.electronAPI?.terminal && (activeConversationId || prepareTerminalSession));

  const openPreparedTerminal = useCallback(() => {
    if (!prepareTerminalSession) return;
    setTerminalPreparing(true);
    void prepareTerminalSession()
      .then((createdConversationId) => {
        if (!createdConversationId) return;
        const workspace = useRightWorkspaceStore.getState();
        workspace.migrateScope('new', createdConversationId);
        workspace.openTerminal(createdConversationId);
      })
      .catch(() => undefined)
      .finally(() => setTerminalPreparing(false));
  }, [prepareTerminalSession]);

  useEffect(() => {
    const available = Boolean(
      !activeConversationId
      && showContextControls
      && window.electronAPI?.terminal
      && prepareTerminalSession
      && !terminalDisabled,
    );
    useRightWorkspaceStore.getState().setNewChatTerminal({
      available,
      preparing: !activeConversationId && terminalPreparing,
    });
    return () => {
      useRightWorkspaceStore.getState().setNewChatTerminal({ available: false, preparing: false });
    };
  }, [activeConversationId, prepareTerminalSession, showContextControls, terminalDisabled, terminalPreparing]);

  const handleTerminalToggle = useCallback(() => {
    if (!terminalAvailable || terminalDisabled || terminalPreparing) return;
    if (activeConversationId) {
      useRightWorkspaceStore.getState().toggleTerminal(activeConversationId);
      return;
    }
    openPreparedTerminal();
  }, [activeConversationId, openPreparedTerminal, terminalAvailable, terminalDisabled, terminalPreparing]);

  const handleWorkspaceOpenTerminal = useCallback(() => {
    if (!terminalAvailable || terminalDisabled || terminalPreparing) return;
    if (activeConversationId) {
      useRightWorkspaceStore.getState().openTerminal(activeConversationId);
      return;
    }
    openPreparedTerminal();
  }, [activeConversationId, openPreparedTerminal, terminalAvailable, terminalDisabled, terminalPreparing]);

  const handleSideChatToggle = useCallback(() => {
    if (!activeConversationId || !hasMessages) return;
    const pane = useRightWorkspaceStore.getState().panes[activeConversationId];
    const requested = useSideChatStore.getState().pendingCreate?.parentConversationId === activeConversationId || Boolean(useSideChatStore.getState().creatingRequests[activeConversationId]);
    const open = pane?.open === true && (pane.activeId?.startsWith('side:') === true || requested);
    setSideChatOpen(activeConversationId, !open);
  }, [activeConversationId, hasMessages, setSideChatOpen]);

  const isMobileLayout = useMediaQuery(MAX_MD);
  const chromeLayout = resolveShellChromeLayout({
    runtime: getShellChromeRuntime(),
    sidebarCollapsed,
    mobileNavOpen,
  });

  const showNewChatLink = isMobileLayout
    ? !mobileNavOpen
    : chromeLayout.collapsedNewChatVisible;

  // Header details change as a session is created. Clear only when this page
  // actually leaves; clearing during an in-place replacement visibly remounts
  // the shell chrome.
  useLayoutEffect(() => {
    if (!inline) return () => clearPageHeader();
  }, [clearPageHeader, inline]);

  useEffect(() => {
    if (!terminalAvailable) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (!matchesTerminalShortcut(event, terminalPlatform)) return;
      event.preventDefault();
      handleTerminalToggle();
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('workspace-open-terminal', handleWorkspaceOpenTerminal);
    return () => { window.removeEventListener('keydown', onKeyDown); window.removeEventListener('workspace-open-terminal', handleWorkspaceOpenTerminal); };
  }, [handleTerminalToggle, handleWorkspaceOpenTerminal, terminalAvailable, terminalPlatform]);

  useEffect(() => {
    if (!activeConversationId || !hasMessages) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (!matchesSideChatShortcut(event, terminalPlatform)) return;
      event.preventDefault();
      handleSideChatToggle();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeConversationId, handleSideChatToggle, hasMessages, terminalPlatform]);

  const selectedChatAgent = useMemo(
    () => chatAgents.find((agent) => agent.id === chatAgentId),
    [chatAgents, chatAgentId],
  );

  const handleHandoffBackToAda = useCallback(() => {
    if (!activeConversationId || handingOffToAda) return;
    setHandingOffToAda(true);
    void fetchJson<{ ok: boolean; targetConversationId?: string }>(
      apiUrl(`/api/sessions/${encodeURIComponent(activeConversationId)}/handoff-back-to-assistant`),
      { method: 'POST', body: JSON.stringify({}) },
    )
      .then((res) => {
        if (res.ok && res.targetConversationId) {
          window.dispatchEvent(new CustomEvent('navigate-to-chat', {
            detail: { conversationId: res.targetConversationId },
          }));
        }
      })
      .catch(() => undefined)
      .finally(() => setHandingOffToAda(false));
  }, [activeConversationId, handingOffToAda]);

  const header = useMemo(() => ({
      startExtra: linkedChat ? (
        <button type="button" title={backLabel} aria-label={backLabel}
          onClick={() => navigate(-1)}
          className={cn('inline-flex size-8 shrink-0 items-center justify-center rounded-lg text-fg hover:bg-surface-hover focus-visible:ring-2 focus-visible:ring-accent', APP_CHROME_NO_DRAG_CLASS)}>
          <ArrowLeft className="size-4" aria-hidden />
        </button>
      ) : showNewChatLink ? (
        <NewChatLink
          to={newChatHrefForProject(projectId)}
          state={{ forceNewChat: true, agentId: chatAgentId, temporary: userContextMode === 'temporary' }}
          className={cn(
            'inline-flex size-8 shrink-0 items-center justify-center rounded-lg bg-surface-panel text-sm font-medium leading-none text-fg transition-colors hover:bg-surface-hover',
            'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-surface-panel',
            APP_CHROME_NO_DRAG_CLASS,
          )}
          title={m.sidebar.newTask}
        >
          <Plus className="size-4 shrink-0 text-accent-fg" strokeWidth={2} aria-hidden />
        </NewChatLink>
      ) : null,
      main: (
        <div className="flex w-full min-w-0 max-w-(--max-width-chat-frame) items-center px-3 sm:px-5 xl:px-6">
          <h1 className={cn(
            'flex h-8 min-w-0 flex-1 items-center px-2 text-[0.9375rem] font-semibold leading-5 tracking-tight text-fg',
            showNewChatLink && 'md:justify-center',
          )}>
            {avatarState && selectedChatAgent ? (
              <SessionAgentAvatar key={activeConversationId ?? 'new'} conversationId={activeConversationId}
                running={avatarState.running} waiting={avatarState.waiting}
                agentId={selectedChatAgent.id} avatar={selectedChatAgent.avatar} runtimeBadge={selectedChatAgent.execution}
                size={24} className="mr-2 shrink-0" />
            ) : null}
            <span className="min-w-0 truncate" title={chatHeadline}>{chatHeadline}</span>
          </h1>
        </div>
      ),
      end: (
        <div className="flex min-w-0 max-w-[min(32rem,calc(100vw-8rem))] shrink-0 items-center justify-end gap-2">
          {!inline && activeConversationId && hasMessages && selectedChatAgent?.execution ? (
            <button
              type="button"
              disabled={handingOffToAda || agentRunActive}
              onClick={handleHandoffBackToAda}
              title={language === 'zh' ? '将当前结论摘要带回 Ada 主对话' : 'Bring this conclusion summary back to Ada'}
              className={cn(
                'inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg border border-edge-subtle bg-surface-panel px-2.5 text-xs font-medium text-fg transition-colors hover:bg-surface-hover disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent',
                APP_CHROME_NO_DRAG_CLASS,
              )}
            >
              {handingOffToAda ? (
                <LoaderCircle className="size-3.5 animate-spin" aria-hidden />
              ) : (
                <CornerUpLeft className="size-3.5 text-accent-fg" aria-hidden />
              )}
              <span className="hidden sm:inline">{language === 'zh' ? '带回 Ada' : 'Send to Ada'}</span>
            </button>
          ) : null}
          {activeConversationId ? <ChatExecutionTargetPill conversationId={activeConversationId} disabled={chatAgentDisabled} /> : null}
          {showChatAgentSelector ? (
            <ChatAgentSelector
              items={chatAgents}
              value={chatAgentId}
              disabled={chatAgentDisabled}
              placeholder={m.chat.agentPlaceholder}
              newChatLabel={activeConversationId ? (hasMessages ? m.chat.handoffSelectorHint : m.chat.agentStartNewChat) : undefined}
              searchPlaceholder={m.chat.agentSearchPlaceholder}
              noMatches={m.chat.agentNoMatches}
              compact
              contentSide="bottom"
              contentAlign="end"
              onChange={onChatAgentChange}
              onStartBlankChat={hasMessages ? onStartBlankChatWithAgent : undefined}
              blankChatLabel={m.chat.handoffBlankChatTooltip}
            />
          ) : null}
          {activeConversationId ? (
            <ChatSessionMenu
              key={`menu:${activeConversationId}`}
              title={chatHeadline}
              conversationId={activeConversationId}
              hasMessages={hasMessages}
              pinned={pinned}
              archived={archived}
              projectId={projectId ?? null}
              canMoveToProject={canMoveToProject}
              agentRunActive={agentRunActive}
              onFindOpen={onFindOpen}
            />
          ) : null}
          {showContextControls ? <SessionContextPanel
            key={`context:${activeConversationId ?? context?.project?.id ?? 'new'}`}
            {...context}
            agentId={chatAgentId}
            agentName={selectedChatAgent?.name || selectedChatAgent?.id}
            externalRuntime={selectedChatAgent?.execution}
            externalContextAccess={selectedChatAgent?.contextAccess}
            executionDeviceAction={activeConversationId ? <ExecutionDevicePicker conversationId={activeConversationId} disabled={chatAgentDisabled} /> : null}
            environmentAction={canChangeWorkspace && onWorkspaceChange ? <ChatWorkspaceControl
              directoryOnly conversationId={activeConversationId} workspacePath={activeConversationId ? workspacePath : context?.project?.workspaceRoot}
              available={workspaceAvailable} canChangeWorkspace disabled={workspaceDisabled}
              onWorkspaceChange={async (path) => { await onWorkspaceChange(path); await refreshContext(); }}
            /> : null}
            temporary={userContextMode === 'temporary'}
            conversationId={activeConversationId ?? null}
          /> : null}
          {showContextControls && !workspaceOpen ? <span aria-hidden className="mx-0.5 h-6 w-px shrink-0 bg-edge-subtle" /> : null}
          {activeConversationId ? <BrowserPreviewButton conversationId={activeConversationId} /> : null}
          {showContextControls && !workspaceOpen ? (
            <ChatWorkspaceControl
              key={`workspace:${activeConversationId ?? projectId}`}
              conversationId={activeConversationId}
              workspacePath={activeConversationId ? workspacePath : context?.project?.workspaceRoot}
              available={workspaceAvailable}
              canChangeWorkspace={false}
              disabled={workspaceDisabled}
              onWorkspaceChange={async (path) => {
                await onWorkspaceChange?.(path);
                await refreshContext();
              }}
            />
          ) : null}
        </div>
      ),
  }), [
    linkedChat,
    avatarState,
    backLabel,
    navigate,
    chatHeadline,
    chatAgents,
    selectedChatAgent,
    showChatAgentSelector,
    chatAgentId,
    onChatAgentChange,
    onStartBlankChatWithAgent,
    chatAgentDisabled,
    showNewChatLink,
    m.chat.agentPlaceholder,
    m.chat.agentStartNewChat,
    m.chat.handoffSelectorHint,
    m.chat.handoffBlankChatTooltip,
    m.chat.agentSearchPlaceholder,
    m.chat.agentNoMatches,
    m.sidebar.newTask,
    projectId,
    context,
    showContextControls,
    workspaceOpen,
    activeConversationId,
    hasMessages,
    pinned,
    onFindOpen,
    workspacePath,
    workspaceAvailable,
    refreshContext,
    userContextMode,
    canChangeWorkspace,
    workspaceDisabled,
    onWorkspaceChange,
    inline,
    agentRunActive,
    handingOffToAda,
    handleHandoffBackToAda,
    language,
  ]);

  useLayoutEffect(() => {
    if (!inline) setPageHeader(header);
  }, [header, inline, setPageHeader]);

  return inline ? <header aria-label={language === 'zh' ? '聊天工具栏' : 'Chat toolbar'} className="flex min-h-14 shrink-0 items-center justify-between gap-2 border-b border-edge-subtle px-3 py-2">
    <div className="min-w-0 flex-1">{header.main}</div>
    {header.end}
  </header> : null;
});
