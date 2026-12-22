import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import {
  isAutomationConfigurationSession,
  resolveSessionIdentity,
  type SidebarTaskGroup,
} from '@xopcai/gateway-contract';
import {
  ChevronDown,
  Clock,
  Eye,
  Loader2,
  MoreHorizontal,
  Pin,
} from 'lucide-react';
import { memo, useCallback, useContext, useEffect, useRef, useState, type KeyboardEvent, type MouseEvent } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import useSWR from 'swr';

import { externalRuntimeDefaultAvatar } from '@/components/brand/external-runtime-avatar';
import {
  ExternalRuntimeCornerBadge,
  externalRuntimeLabel,
} from '@/components/brand/external-runtime-badge';
import { SessionChannelIcon } from '@/components/shell/session-channel-icon';
import { useAutomationRefresh } from '@/features/automations/use-automation-refresh';
import { automationApi } from '@/features/automations/automation-api';
import { AutomationRunList } from '@/features/automations/automation-run-list';
import { useSessionActiveSchedule } from '@/features/chat/schedules/chat-schedule-presence-store';
import { useChatRunPresenceStore } from '@/features/chat/session/chat-run-presence-store';
import {
  cancelSessionPrefetch,
  prefetchChatSession,
  scheduleSessionPrefetch,
} from '@/features/chat/session/session-prefetch';
import { SessionAgentAvatar } from '@/features/chat/session/session-agent-avatar';
import { useSidebarSessionAgentRun } from '@/features/chat/session/use-sidebar-session-agent-run';
import { resolveSessionAgentId } from '@/features/sessions/session-agent-resolve';
import {
  getSessionDetail,
  markSessionRead,
  markSessionUnread,
  pinSession,
  unpinSession,
} from '@/features/sessions/session-api';
import { sessionIdentityLabel } from '@/features/sessions/session-identity-label';
import {
  SESSION_MENU_CONTENT_CLASS,
  SessionMenuItems,
} from '@/features/sessions/session-menu-content';
import type { SessionMetadata } from '@/features/sessions/session.types';
import { SessionShareButton } from '@/features/shares/session-share-button';
import { AgentAvatarDisplay } from '@/features/settings/agents/agent-avatar-display';
import { taskDetailHref } from '@/features/tasks/task-detail-route';
import { formatTaskRawStatus } from '@/features/tasks/task-status';
import type { messages } from '@/i18n/messages';
import { cn } from '@/lib/cn';
import { isElectron } from '@/lib/electron-env';
import { useLocaleStore } from '@/stores/locale-store';
import { getParentSideChatRunState, useSideChatStore } from '@/stores/side-chat-store';

import {
  canChangeSessionProject,
  chatConversationIdFromPath,
  formatCompactSessionTime,
  rowShellClass,
  sessionTitle,
  SidebarAgentsContext,
  SidebarSortableItem,
  type SidebarSortSpec,
  TaskGroupsContext,
} from './sidebar-task-list-shared';

const SidebarTaskChildRow = memo(function SidebarTaskChildRow({
  child,
  activeTaskId,
  onNavigate,
  sb,
}: {
  child: SidebarTaskGroup['items'][number];
  activeTaskId?: string;
  onNavigate?: () => void;
  sb: ReturnType<typeof messages>['sidebar'];
}) {
  const location = useLocation();
  const language = useLocaleStore((state) => state.language);
  const runPresence = useChatRunPresenceStore((state) => (
    child.activeConversationId ? state.runs[child.activeConversationId] : undefined
  ));
  return (
    <Link
      to={child.activeConversationId ? `/chat/task/${encodeURIComponent(child.taskId)}` : taskDetailHref(`${location.pathname}${location.search}`, child.taskId)}
      className={cn(
        'ml-8 flex min-h-8 items-center gap-2 rounded-lg px-3 text-sm text-fg-muted hover:bg-surface-hover hover:text-fg',
        activeTaskId === child.taskId && 'bg-surface-active text-fg',
      )}
      onClick={() => onNavigate?.()}
    >
      <span className="min-w-0 flex-1 truncate">{child.title}</span>
      {runPresence?.unread ? (
        <span
          className="size-1.5 shrink-0 rounded-full bg-accent"
          aria-label={runPresence.status === 'failed' ? sb.taskSessionAgentFailed : sb.taskSessionAgentCompleted}
        />
      ) : null}
      <span className="shrink-0 text-xs text-fg-subtle">{formatTaskRawStatus(child.runStatus ?? child.phase, language)}</span>
    </Link>
  );
});

type SidebarTaskRowProps = {
  session: SessionMetadata;
  isActive: boolean;
  contextLabel?: string;
  projectDefaultAgentId?: string | null;
  onNavigate?: () => void;
  onRequestRename: (session: SessionMetadata) => void;
  onRequestMoveToProject?: (session: SessionMetadata) => void;
  onRequestArchive?: (key: string) => void;
  onRequestUnarchive?: (key: string) => void;
  onRequestDelete: (key: string) => void;
  sb: ReturnType<typeof messages>['sidebar'];
  sess: ReturnType<typeof messages>['sessions'];
  clipboard: ReturnType<typeof messages>['clipboard'];
  defaultUnnamedTitle: string;
  sort?: SidebarSortSpec;
};

type ExpandableRowState = {
  automationId?: string;
  taskGroup?: SidebarTaskGroup;
  hasExpandableContent: boolean;
  tasksExpanded: boolean;
  toggleExpanded: () => void;
  activeTaskId?: string;
  selectedRunId?: string;
};

function SidebarTaskRowWithExpandable(props: SidebarTaskRowProps & {
  taskGroup?: SidebarTaskGroup;
  automationId?: string;
}) {
  const { session, taskGroup, automationId } = props;
  const location = useLocation();
  const searchParams = new URLSearchParams(location.search);
  const selectedRunId = (location.pathname === '/automations' || location.pathname === '/tasks/automations') && searchParams.get('automation') === automationId
    ? (searchParams.get('run') ?? undefined)
    : undefined;
  const { data: automationHistory, mutate: refreshHistory } = useSWR(
    automationId ? ['sidebar-automation-history', automationId, session.projectId ?? ''] : null,
    () => automationApi.runs(1, automationId, { projectId: session.projectId }),
    { revalidateOnFocus: false, revalidateOnReconnect: false },
  );
  useAutomationRefresh(automationId, refreshHistory);
  const hasExpandableContent = Boolean(taskGroup?.items.length || automationHistory?.runs.length || selectedRunId);
  const activeTaskId = /^\/chat\/task\/([^/]+)$/.exec(location.pathname)?.[1];
  const activeChild = Boolean(selectedRunId) || (taskGroup?.items.some((child) => child.taskId === activeTaskId
    || child.activeConversationId === chatConversationIdFromPath(location.pathname)) ?? false);
  const [tasksExpanded, setTasksExpanded] = useState(activeChild);
  useEffect(() => {
    if (activeChild) setTasksExpanded(true);
  }, [activeChild]);

  return (
    <SidebarTaskRowCore
      {...props}
      expandable={{
        automationId,
        taskGroup,
        hasExpandableContent,
        tasksExpanded,
        toggleExpanded: () => setTasksExpanded((value) => !value),
        activeTaskId,
        selectedRunId,
      }}
    />
  );
}

function sameSortSpec(left?: SidebarSortSpec, right?: SidebarSortSpec): boolean {
  if (left === right) return true;
  if (!left || !right) return false;
  if (
    left.containerId !== right.containerId
    || left.itemId !== right.itemId
    || left.canMoveToProject !== right.canMoveToProject
    || left.sessionPinned !== right.sessionPinned
    || left.onReorder !== right.onReorder
    || left.onMoveSessionToProject !== right.onMoveSessionToProject
    || left.itemIds.length !== right.itemIds.length
  ) {
    return false;
  }
  if (left.itemIds === right.itemIds) return true;
  for (let i = 0; i < left.itemIds.length; i++) {
    if (left.itemIds[i] !== right.itemIds[i]) return false;
  }
  return true;
}

function areSidebarTaskRowPropsEqual(prev: SidebarTaskRowProps, next: SidebarTaskRowProps): boolean {
  return (
    prev.session === next.session
    && prev.isActive === next.isActive
    && prev.contextLabel === next.contextLabel
    && prev.projectDefaultAgentId === next.projectDefaultAgentId
    && prev.onNavigate === next.onNavigate
    && prev.onRequestRename === next.onRequestRename
    && prev.onRequestMoveToProject === next.onRequestMoveToProject
    && prev.onRequestArchive === next.onRequestArchive
    && prev.onRequestUnarchive === next.onRequestUnarchive
    && prev.onRequestDelete === next.onRequestDelete
    && prev.sb === next.sb
    && prev.sess === next.sess
    && prev.clipboard === next.clipboard
    && prev.defaultUnnamedTitle === next.defaultUnnamedTitle
    && sameSortSpec(prev.sort, next.sort)
  );
}

export const SidebarTaskRow = memo(function SidebarTaskRow(props: SidebarTaskRowProps) {
  const taskGroup = useContext(TaskGroupsContext)[props.session.key];
  const setup = isAutomationConfigurationSession(props.session)
    ? (props.session.customData?.automationSetup as { automationId?: unknown })
    : undefined;
  const automationId = typeof setup?.automationId === 'string' && setup.automationId.trim()
    ? setup.automationId
    : undefined;
  if (taskGroup?.items.length || automationId) {
    return <SidebarTaskRowWithExpandable {...props} taskGroup={taskGroup} automationId={automationId} />;
  }
  return <SidebarTaskRowCore {...props} />;
}, areSidebarTaskRowPropsEqual);

function SidebarTaskRowCore({
  session,
  isActive,
  onNavigate,
  onRequestRename,
  onRequestMoveToProject,
  onRequestArchive,
  onRequestUnarchive,
  onRequestDelete,
  sb,
  sess,
  clipboard: _clipboard,
  defaultUnnamedTitle,
  contextLabel,
  projectDefaultAgentId,
  sort,
  expandable,
}: SidebarTaskRowProps & { expandable?: ExpandableRowState }) {
  const sidebarAgents = useContext(SidebarAgentsContext);
  const language = useLocaleStore((state) => state.language);
  const navigate = useNavigate();
  const automationId = expandable?.automationId;
  const taskGroup = expandable?.taskGroup;
  const hasExpandableContent = expandable?.hasExpandableContent ?? false;
  const tasksExpanded = expandable?.tasksExpanded ?? false;
  const activeTaskId = expandable?.activeTaskId;
  const selectedRunId = expandable?.selectedRunId;

  const identity = resolveSessionIdentity(session);
  const showChannelIcon = isAutomationConfigurationSession(session) || identity.source !== 'workbench' || identity.purpose !== 'chat';
  const sessionAgentId = resolveSessionAgentId(session, sidebarAgents.defaultAgentId);
  const sessionAgent = sidebarAgents.byId.get(sessionAgentId);
  const externalRuntime = sessionAgent?.execution;
  const effectiveDefaultAgentId = (projectDefaultAgentId?.trim() || sidebarAgents.defaultAgentId).toLowerCase();
  const effectiveDefaultRuntime = sidebarAgents.byId.get(effectiveDefaultAgentId)?.execution;
  const showRuntimeBadge = Boolean(externalRuntime && externalRuntime !== effectiveDefaultRuntime);
  const runtimeLabel = externalRuntime ? externalRuntimeLabel(externalRuntime, 'full') : undefined;
  const agentName = sessionAgent?.name?.trim();
  const runtimeSummary = runtimeLabel
    ? (agentName && agentName.toLowerCase() !== runtimeLabel.toLowerCase()
        ? `${agentName} (${runtimeLabel})`
        : runtimeLabel)
    : undefined;
  const identityLabel = sessionIdentityLabel(session, sb.sessionFilters);
  const iconTooltip = showChannelIcon && runtimeSummary
    ? `${identityLabel} · ${runtimeSummary}`
    : !showChannelIcon && runtimeSummary
      ? runtimeSummary
      : identityLabel;
  const [menuOpen, setMenuOpen] = useState(false);
  const [pinBusy, setPinBusy] = useState(false);
  const agentRunActive = useSidebarSessionAgentRun(session.key);
  const sideChatRunState = useSideChatStore((state) => getParentSideChatRunState(state.tabs, session.key));
  const showRunningIndicator = agentRunActive || sideChatRunState !== 'idle';
  const runningIndicatorLabel = agentRunActive
    ? sb.taskSessionAgentRunning
    : sideChatRunState === 'waiting'
      ? sb.taskSessionSideChatWaiting
      : sb.taskSessionSideChatRunning;
  const runPresence = useChatRunPresenceStore((state) => state.runs[session.key]);
  const activeSchedule = useSessionActiveSchedule(session.key, session.activeSchedule);
  const activeScheduleLabel = activeSchedule
    ? (activeSchedule.mode === 'direct' ? sb.taskSessionScheduleDirect : sb.taskSessionScheduleWatching)
    : undefined;
  const title = sessionTitle(session, defaultUnnamedTitle);
  const rowTooltip = [title, activeScheduleLabel, showChannelIcon ? identityLabel : undefined, runtimeSummary, contextLabel]
    .filter(Boolean)
    .join(' — ');
  const isPinned = session.status === 'pinned';
  const relativeTime = formatCompactSessionTime(
    session.updatedAt,
    { justNow: sb.relativeTimeJustNow, yesterday: sb.relativeTimeYesterday },
    language,
  );

  const handlePinToggle = async () => {
    if (pinBusy) return;
    setPinBusy(true);
    try {
      if (isPinned) {
        await unpinSession(session.key);
      } else {
        await pinSession(session.key);
      }
      setMenuOpen(false);
    } catch {
      // Preserve the current sidebar state when the action fails.
    } finally {
      setPinBusy(false);
    }
  };

  const [shareOpen, setShareOpen] = useState<boolean | null>(null);
  const menuTriggerRef = useRef<HTMLButtonElement>(null);
  const afterMenuClose = useRef<(() => void) | null>(null);
  const scheduleAfterClose = useCallback((action: () => void) => {
    afterMenuClose.current = action;
  }, []);

  const handleRowContextMenu = (event: MouseEvent<HTMLAnchorElement>) => {
    event.preventDefault();
    event.stopPropagation();
    setMenuOpen(true);
  };

  const handleRowKeyDown = (event: KeyboardEvent<HTMLAnchorElement>) => {
    if (event.metaKey || event.ctrlKey || event.altKey || event.repeat) return;
    const key = event.key.toLowerCase();
    if (key === 'p') {
      event.preventDefault();
      void handlePinToggle();
    } else if (key === 'r') {
      event.preventDefault();
      onRequestRename(session);
    } else if (key === 'a') {
      if (canArchive && !agentRunActive) {
        event.preventDefault();
        onRequestArchive?.(session.key);
      } else if (canUnarchive) {
        event.preventDefault();
        onRequestUnarchive?.(session.key);
      }
    } else if (key === 'u' && hasMessages && session.status !== 'archived') {
      event.preventDefault();
      void (async () => {
        try {
          if (runPresence?.unread) {
            const detail = await getSessionDetail(session.key, { limit: 0 });
            if (detail.transcriptId) {
              await markSessionRead(session.key, detail.transcriptId, detail.messageCount ?? 0);
            }
          } else {
            await markSessionUnread(session.key);
            if (isActive) {
              navigate('/chat/new?projectScope=none', { state: { forceNewChat: true } });
            }
          }
        } catch {
          // Ignore shortcut failure; users can retry via menu for detailed error feedback.
        }
      })();
    } else if (key === 'w') {
      event.preventDefault();
      if (isElectron() && window.electronAPI?.sessionWindow?.open) {
        void window.electronAPI.sessionWindow.open({ conversationId: session.key, title });
      } else {
        const url = `${window.location.origin}${window.location.pathname}#/chat/${encodeURIComponent(session.key)}`;
        window.open(url, '_blank', 'noopener,noreferrer');
      }
    }
  };

  const canMoveToProject = Boolean(canChangeSessionProject(session));
  const hasMessages = (session.messageCount ?? 0) > 0;
  const canArchive = Boolean(onRequestArchive && session.status !== 'archived');
  const canUnarchive = Boolean(onRequestUnarchive && session.status === 'archived');
  const effectiveSort = sort && sort.canMoveToProject && agentRunActive
    ? { ...sort, canMoveToProject: false }
    : sort;

  const activeScheduleBadge = activeSchedule ? (
    <span
      className="flex size-3.5 shrink-0 items-center justify-center text-emerald-600 dark:text-emerald-400"
      title={activeScheduleLabel}
      aria-label={activeScheduleLabel}
      data-session-active-schedule={activeSchedule.mode}
    >
      {activeSchedule.mode === 'direct' ? (
        <Clock className="size-3" strokeWidth={2} aria-hidden />
      ) : (
        <Eye className="size-3" strokeWidth={2} aria-hidden />
      )}
    </span>
  ) : null;

  const trailingBadge = showChannelIcon && showRuntimeBadge && externalRuntime ? (
    <span
      className="relative flex size-3.5 shrink-0 items-center justify-center text-fg-subtle opacity-75"
      title={iconTooltip}
      data-session-runtime={externalRuntime}
    >
      <SessionChannelIcon sourceChannel={session.sourceChannel} session={session} className="size-3.5" />
      <ExternalRuntimeCornerBadge kind={externalRuntime} size={8} ringClassName="ring-surface-rail" />
    </span>
  ) : showChannelIcon ? (
    <span className="flex size-3.5 shrink-0 items-center justify-center text-fg-subtle opacity-75" title={iconTooltip}>
      <SessionChannelIcon sourceChannel={session.sourceChannel} session={session} className="size-3.5" />
    </span>
  ) : showRuntimeBadge && externalRuntime ? (
    <span
      className="flex size-3.5 shrink-0 items-center justify-center opacity-70 grayscale-[35%]"
      title={iconTooltip}
      data-session-runtime={externalRuntime}
    >
      {isActive ? (
        <SessionAgentAvatar conversationId={session.key} running={agentRunActive} agentId={sessionAgentId}
          avatar={sessionAgent?.avatar || externalRuntimeDefaultAvatar(externalRuntime)} runtimeBadge={externalRuntime} size={14} />
      ) : (
        <AgentAvatarDisplay agentId={sessionAgentId} avatar={sessionAgent?.avatar || externalRuntimeDefaultAvatar(externalRuntime)}
          runtimeBadge={externalRuntime} size={14} />
      )}
    </span>
  ) : null;

  return (
    <SidebarSortableItem spec={effectiveSort}>
      <div>
        <div
          data-actions-visible={menuOpen || pinBusy ? 'true' : undefined}
          className={cn(
            rowShellClass(isActive),
            (activeScheduleBadge || trailingBadge || relativeTime) && '[--sidebar-fade-start:2.5rem] [--sidebar-fade-end:1.25rem]',
          )}
        >
          {hasExpandableContent ? (
            <button
              type="button"
              className="ml-0.5 flex size-5 shrink-0 items-center justify-center rounded-md text-fg-subtle hover:bg-surface-active/70 hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-inset"
              aria-label={automationId
                ? (tasksExpanded ? sb.automationRunsCollapse : sb.automationRunsExpand)
                : (tasksExpanded ? sb.delegatedTasksCollapse : sb.delegatedTasksExpand)}
              aria-expanded={tasksExpanded}
              onClick={() => expandable?.toggleExpanded()}
            >
              <ChevronDown
                className={cn('size-3 motion-safe:transition-transform duration-150', !tasksExpanded && '-rotate-90')}
                aria-hidden
              />
            </button>
          ) : null}
          <Link
            to={`/chat/${encodeURIComponent(session.key)}`}
            className={cn(
              'flex min-w-0 flex-1 items-center gap-1.5 self-stretch rounded-lg py-1 outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-1 focus-visible:ring-offset-surface-base',
              hasExpandableContent ? 'pl-0.5 pr-2' : 'px-2',
            )}
            title={rowTooltip}
            aria-label={rowTooltip}
            aria-current={isActive ? 'page' : undefined}
            onPointerEnter={(event) => {
              if (!isActive) scheduleSessionPrefetch(session.key, event.currentTarget);
            }}
            onPointerLeave={() => {
              cancelSessionPrefetch(session.key);
            }}
            onPointerDown={(event) => {
              if (!isActive && event.button === 0) prefetchChatSession(session.key);
            }}
            onFocus={() => {
              if (!isActive) scheduleSessionPrefetch(session.key);
            }}
            onBlur={() => {
              cancelSessionPrefetch(session.key);
            }}
            onClick={() => onNavigate?.()}
            onContextMenu={handleRowContextMenu}
            onKeyDown={handleRowKeyDown}
            onDoubleClick={(event) => {
              event.preventDefault();
              event.stopPropagation();
              onRequestRename(session);
            }}
          >
            {!showChannelIcon && !externalRuntime && sessionAgent ? (
              isActive ? <SessionAgentAvatar conversationId={session.key} running={agentRunActive}
                agentId={sessionAgentId} avatar={sessionAgent.avatar} size={20} className="shrink-0" />
                : <AgentAvatarDisplay agentId={sessionAgentId} avatar={sessionAgent.avatar} size={20} className="shrink-0" />
            ) : null}
            {showRunningIndicator ? (
              <span
                className="relative flex size-2 shrink-0 items-center justify-center"
                title={runningIndicatorLabel}
                aria-label={runningIndicatorLabel}
              >
                <span className="absolute size-full animate-ping rounded-full bg-accent/70" aria-hidden />
                <span className="relative size-1.5 rounded-full bg-accent" aria-hidden />
              </span>
            ) : runPresence?.unread ? (
              <span
                className={cn(
                  'size-2 shrink-0 rounded-full',
                  runPresence.status === 'failed' ? 'bg-red-500' : 'bg-emerald-500',
                )}
                title={runPresence.status === 'failed' ? sb.taskSessionAgentFailed : sb.taskSessionAgentCompleted}
                aria-label={runPresence.status === 'failed' ? sb.taskSessionAgentFailed : sb.taskSessionAgentCompleted}
              />
            ) : null}
            <span className="sidebar-hover-fade flex min-w-0 flex-1 flex-col justify-center">
              <span className="block truncate">{title}</span>
              {contextLabel ? (
                <span className="block truncate text-[11px] font-normal leading-3.5 text-fg-subtle">
                  {contextLabel}
                </span>
              ) : null}
            </span>
            {(activeScheduleBadge || trailingBadge || relativeTime) ? (
              <span className="sidebar-hover-hide flex shrink-0 items-center gap-1 transition-opacity duration-150">
                {activeScheduleBadge}
                {trailingBadge}
                {relativeTime ? (
                  <span className="text-[11px] font-normal leading-none tabular-nums text-fg-subtle/80">
                    {relativeTime}
                  </span>
                ) : null}
              </span>
            ) : null}
          </Link>
          <div
            className={cn(
              'pointer-events-none absolute inset-y-0 right-1 z-10 flex items-center gap-0.5 opacity-0 transition-opacity duration-150',
              'group-hover:pointer-events-auto group-hover:opacity-100 focus-within:pointer-events-auto focus-within:opacity-100',
              '[@media(hover:none)]:pointer-events-auto [@media(hover:none)]:opacity-100',
              (menuOpen || pinBusy) && 'pointer-events-auto opacity-100',
            )}
          >
            <button
              type="button"
              className={cn(
                'flex size-6 shrink-0 items-center justify-center rounded-md text-fg-muted transition-colors',
                'hover:bg-surface-active/70 hover:text-fg',
                'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-1 focus-visible:ring-offset-surface-base',
                'disabled:cursor-wait',
              )}
              aria-label={isPinned ? sess.unpin : sess.pin}
              title={isPinned ? sess.unpin : sess.pin}
              aria-pressed={isPinned}
              disabled={pinBusy}
              onClick={() => void handlePinToggle()}
            >
              {pinBusy ? (
                <Loader2 className="size-3.5 animate-spin" strokeWidth={1.75} aria-hidden />
              ) : (
                <Pin
                  className="size-3.5 rotate-45"
                  fill={isPinned ? 'currentColor' : 'none'}
                  strokeWidth={1.75}
                  aria-hidden
                />
              )}
            </button>
            <DropdownMenu.Root modal={false} open={menuOpen} onOpenChange={setMenuOpen}>
              <DropdownMenu.Trigger asChild>
                <button
                  ref={menuTriggerRef}
                  type="button"
                  className={cn(
                    'flex size-6 shrink-0 items-center justify-center rounded-md text-fg-muted transition-colors',
                    'hover:bg-surface-active/70 hover:text-fg',
                    'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-1 focus-visible:ring-offset-surface-base',
                  )}
                  aria-label={sb.taskSessionMenuAria}
                  title={sb.taskSessionMenuAria}
                  aria-expanded={menuOpen}
                >
                  <MoreHorizontal className="size-3.5" strokeWidth={2} aria-hidden />
                </button>
              </DropdownMenu.Trigger>
              <DropdownMenu.Portal>
                <DropdownMenu.Content
                  className={SESSION_MENU_CONTENT_CLASS}
                  side="bottom"
                  align="end"
                  sideOffset={4}
                  collisionPadding={12}
                  onCloseAutoFocus={(event) => {
                    const action = afterMenuClose.current;
                    if (!action) {
                      event.preventDefault();
                      return;
                    }
                    event.preventDefault();
                    afterMenuClose.current = null;
                    action();
                  }}
                >
                  <SessionMenuItems
                    surface="sidebar"
                    conversationId={session.key}
                    title={title}
                    pinned={isPinned}
                    pinBusy={pinBusy}
                    archived={session.status === 'archived'}
                    isActive={isActive}
                    isUnread={Boolean(runPresence?.unread)}
                    projectId={session.projectId ?? null}
                    hasMessages={hasMessages}
                    agentRunActive={agentRunActive}
                    canEdit
                    canMoveToProject={canMoveToProject}
                    canMarkUnread={session.status !== 'archived'}
                    canFork
                    canArchive={canArchive}
                    canUnarchive={canUnarchive}
                    canDelete
                    scheduleAfterClose={scheduleAfterClose}
                    onRequestRename={() => onRequestRename(session)}
                    onTogglePin={() => void handlePinToggle()}
                    onRequestShare={() => setShareOpen(true)}
                    onRequestMoreProjects={onRequestMoveToProject ? () => onRequestMoveToProject(session) : undefined}
                    onRequestArchive={onRequestArchive ? () => onRequestArchive(session.key) : undefined}
                    onRequestUnarchive={onRequestUnarchive ? () => onRequestUnarchive(session.key) : undefined}
                    onRequestDelete={() => onRequestDelete(session.key)}
                  />
                </DropdownMenu.Content>
              </DropdownMenu.Portal>
            </DropdownMenu.Root>
            {hasMessages && shareOpen !== null ? (
              <SessionShareButton
                conversationId={session.key}
                hideTrigger
                dialogOpen={shareOpen}
                onDialogOpenChange={setShareOpen}
                returnFocusRef={menuTriggerRef}
              />
            ) : null}
          </div>
        </div>
        {tasksExpanded && hasExpandableContent ? (
          <div className="relative before:pointer-events-none before:absolute before:inset-y-0 before:left-3 before:w-px before:bg-edge-subtle">
            {taskGroup?.items.map((child) => (
              <SidebarTaskChildRow key={child.taskId} child={child} activeTaskId={activeTaskId} onNavigate={onNavigate} sb={sb} />
            ))}
            {automationId ? (
              <AutomationRunList
                automationId={automationId}
                projectId={session.projectId}
                language={language}
                selectedRunId={selectedRunId}
                runHref={(run) => {
                  const params = new URLSearchParams({ automation: automationId, view: 'execution', run: run.id });
                  if (session.projectId) params.set('projectId', session.projectId);
                  return `/tasks/automations?${params}`;
                }}
                onSelectRun={() => onNavigate?.()}
              />
            ) : null}
          </div>
        ) : null}
      </div>
    </SidebarSortableItem>
  );
}
