import * as Popover from '@radix-ui/react-popover';
import {
  Archive,
  ChevronDown,
  ChevronRight,
  ExternalLink,
  Folder,
  FolderOpen,
  Loader2,
  MoreHorizontal,
  Pencil,
  Pin,
  PinOff,
  Plus,
  Trash2,
} from 'lucide-react';
import { useContext, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';

import { sidebarSectionLabelClass } from '@/components/shell/sidebar-create-section-header';
import { showComposerNotification } from '@/features/chat/composer/composer-notifications';
import { useChatRunPresenceStore } from '@/features/chat/session/chat-run-presence-store';
import { isSessionSliceLive, useChatSessionStore } from '@/features/chat/session/chat-session-store';
import { useSessionRecoveryStore } from '@/features/chat/session/session-recovery-store';
import type { Project } from '@/features/projects/api';
import { ProjectUnderstandingAction } from '@/features/projects/project-understanding';
import type { SessionMetadata } from '@/features/sessions/session.types';
import type { messages } from '@/i18n/messages';
import { cn } from '@/lib/cn';

import {
  canMoveSessionToProject,
  interpolate,
  type MoveSessionToProjectHandler,
  PROJECT_DEFAULT_VISIBLE_LIMIT,
  PROJECT_PREVIEW_LIMIT,
  type ProjectSidebarGroup,
  readSidebarDragPayload,
  resolvePinnedVisibility,
  SidebarDragContext,
  sidebarSectionButtonClass,
  SidebarSortableItem,
  type SidebarSortSpec,
} from './sidebar-task-list-shared';
import { SidebarTaskRow } from './sidebar-task-row';

function SidebarProjectMenu({
  project,
  menuOpen,
  onMenuOpenChange,
  onNavigate,
  onPinToggle,
  onRequestRename,
  onArchive,
  onRequestRemove,
  sb,
}: {
  project: Project;
  menuOpen: boolean;
  onMenuOpenChange: (open: boolean) => void;
  onNavigate?: () => void;
  onPinToggle: (project: Project) => void;
  onRequestRename: (project: Project) => void;
  onArchive: (project: Project) => void;
  onRequestRemove: (project: Project) => void;
  sb: ReturnType<typeof messages>['sidebar'];
}) {
  const workspaceRoot = project.effectiveWorkspaceRoot?.trim() || project.workspaceRoot?.trim() || '';
  const canOpenWorkspace = Boolean(workspaceRoot && window.electronAPI?.shell?.openPath);
  const isPinned = Boolean(project.pinnedAt);

  const openWorkspace = async () => {
    if (!workspaceRoot || !window.electronAPI?.shell?.openPath) {
      showComposerNotification('warning', sb.projectOpenInExplorerUnavailable, undefined, { duration: 3500 });
      onMenuOpenChange(false);
      return;
    }
    const result = await window.electronAPI.shell.openPath(workspaceRoot);
    onMenuOpenChange(false);
    if (result.ok === false) {
      showComposerNotification('warning', result.error || sb.projectOpenInExplorerFailed, undefined, {
        duration: 4000,
      });
    }
  };

  return (
    <Popover.Root open={menuOpen} onOpenChange={onMenuOpenChange}>
      <Popover.Trigger asChild>
        <button
          type="button"
          className={cn(
            'relative z-10 flex size-6 shrink-0 items-center justify-center rounded-md text-fg-subtle transition-colors',
            'hover:bg-surface-active/70 hover:text-fg',
            'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-1 focus-visible:ring-offset-surface-base',
          )}
          aria-label={sb.projectMenuAria}
          title={sb.projectMenuAria}
          aria-expanded={menuOpen}
        >
          <MoreHorizontal className="size-3.5" strokeWidth={2} aria-hidden />
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          className="z-50 w-[12rem] rounded-lg border border-edge bg-surface-overlay p-1 shadow-elevated dark:border-edge"
          side="bottom"
          align="end"
          sideOffset={4}
          collisionPadding={12}
          onCloseAutoFocus={(e) => e.preventDefault()}
        >
          <Link
            to={`/projects/${encodeURIComponent(project.id)}`}
            className="flex w-full items-center gap-1.5 rounded-md px-2 py-1.5 text-left text-sm font-medium leading-snug text-fg transition-colors hover:bg-surface-hover"
            onClick={() => {
              onMenuOpenChange(false);
              onNavigate?.();
            }}
          >
            <ExternalLink className="size-3.5 shrink-0" strokeWidth={1.75} aria-hidden />
            {sb.projectOpen}
          </Link>
          <ProjectUnderstandingAction
            hasProjectFolder={Boolean(project.workspaceRoot?.trim())}
            projectId={project.id}
            onStarted={() => onMenuOpenChange(false)}
            className="flex w-full rounded-md px-2 py-1.5 text-left text-sm font-medium text-fg hover:bg-surface-hover disabled:opacity-50"
          />
          <button
            type="button"
            className="flex w-full items-center gap-1.5 rounded-md px-2 py-1.5 text-left text-sm font-medium leading-snug text-fg transition-colors hover:bg-surface-hover"
            onClick={() => {
              onMenuOpenChange(false);
              onPinToggle(project);
            }}
          >
            {isPinned ? (
              <PinOff className="size-3.5 shrink-0" strokeWidth={1.75} aria-hidden />
            ) : (
              <Pin className="size-3.5 shrink-0" strokeWidth={1.75} aria-hidden />
            )}
            {isPinned ? sb.projectUnpin : sb.projectPin}
          </button>
          <button
            type="button"
            className="flex w-full items-center gap-1.5 rounded-md px-2 py-1.5 text-left text-sm font-medium leading-snug text-fg transition-colors hover:bg-surface-hover disabled:cursor-not-allowed disabled:text-fg-subtle disabled:hover:bg-transparent"
            onClick={() => void openWorkspace()}
            disabled={!canOpenWorkspace}
            title={!canOpenWorkspace ? sb.projectOpenInExplorerUnavailable : undefined}
          >
            <FolderOpen className="size-3.5 shrink-0" strokeWidth={1.75} aria-hidden />
            {sb.projectOpenInExplorer}
          </button>
          <button
            type="button"
            className="flex w-full items-center gap-1.5 rounded-md px-2 py-1.5 text-left text-sm font-medium leading-snug text-fg transition-colors hover:bg-surface-hover"
            onClick={() => {
              onMenuOpenChange(false);
              onRequestRename(project);
            }}
          >
            <Pencil className="size-3.5 shrink-0" strokeWidth={1.75} aria-hidden />
            {sb.projectRename}
          </button>
          <button
            type="button"
            className="flex w-full items-center gap-1.5 rounded-md px-2 py-1.5 text-left text-sm font-medium leading-snug text-fg transition-colors hover:bg-surface-hover"
            onClick={() => {
              onMenuOpenChange(false);
              onArchive(project);
            }}
          >
            <Archive className="size-3.5 shrink-0" strokeWidth={1.75} aria-hidden />
            {sb.projectArchive}
          </button>
          <button
            type="button"
            className="flex w-full items-center gap-1.5 rounded-md px-2 py-1.5 text-left text-sm font-medium leading-snug text-red-600 transition-colors hover:bg-surface-hover dark:text-red-400"
            onClick={() => {
              onMenuOpenChange(false);
              onRequestRemove(project);
            }}
          >
            <Trash2 className="size-3.5 shrink-0" strokeWidth={1.75} aria-hidden />
            {sb.projectRemove}
          </button>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

export function SidebarProjectSection({
  group,
  isExpanded,
  isCollapsed,
  activeConversationId,
  onToggleExpanded,
  onToggleCollapsed,
  onCreateProjectChat,
  onToggleProjectPin,
  onRequestProjectRename,
  onArchiveProject,
  onRequestProjectRemove,
  onNavigate,
  onRequestRename,
  onRequestMoveToProject,
  onRequestArchive,
  onRequestDelete,
  sb,
  sess,
  clipboard,
  defaultUnnamedTitle,
  excludedConversationIds,
  projectSort,
  onReorder,
  onMoveSessionToProject,
}: {
  group: ProjectSidebarGroup;
  isExpanded: boolean;
  isCollapsed: boolean;
  activeConversationId?: string;
  onToggleExpanded: (projectId: string, hasServerMore: boolean) => void;
  onToggleCollapsed: (projectId: string) => void;
  onCreateProjectChat: (project: Project) => void;
  onToggleProjectPin: (project: Project) => void;
  onRequestProjectRename: (project: Project) => void;
  onArchiveProject: (project: Project) => void;
  onRequestProjectRemove: (project: Project) => void;
  onNavigate?: () => void;
  onRequestRename: (session: SessionMetadata) => void;
  onRequestMoveToProject?: (session: SessionMetadata) => void;
  onRequestArchive?: (key: string) => void;
  onRequestDelete: (key: string) => void;
  sb: ReturnType<typeof messages>['sidebar'];
  sess: ReturnType<typeof messages>['sessions'];
  clipboard: ReturnType<typeof messages>['clipboard'];
  defaultUnnamedTitle: string;
  /** Sessions rendered in the dedicated pinned section stay out of their project list. */
  excludedConversationIds?: ReadonlySet<string>;
  projectSort?: SidebarSortSpec;
  onReorder: (containerId: string, itemIds: string[]) => void;
  onMoveSessionToProject?: MoveSessionToProjectHandler;
}) {
  const { activeDrag, setActiveDrag } = useContext(SidebarDragContext);
  const [isProjectDropTarget, setIsProjectDropTarget] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const unpinnedSessions = group.sessions.filter(
    (session) => session.status !== 'pinned' && !excludedConversationIds?.has(session.key),
  );
  const activeSessionIndex = activeConversationId
    ? unpinnedSessions.findIndex((session) => session.key === activeConversationId)
    : -1;
  const hasActiveSession = activeSessionIndex >= 0;
  const basePreviewLimit = hasActiveSession ? PROJECT_PREVIEW_LIMIT : PROJECT_DEFAULT_VISIBLE_LIMIT;
  const previewLimit = activeSessionIndex >= 0
    ? Math.max(basePreviewLimit, activeSessionIndex + 1)
    : basePreviewLimit;
  const visibleSessions = isExpanded ? unpinnedSessions : unpinnedSessions.slice(0, previewLimit);
  const pinnedInGroupCount = group.sessions.length - unpinnedSessions.length;
  const totalUnpinnedCount = Math.max(unpinnedSessions.length, group.sessionTotal - pinnedInGroupCount);
  const remainingCount = Math.max(0, totalUnpinnedCount - visibleSessions.length);
  const hasHiddenSessions = unpinnedSessions.length > visibleSessions.length;
  const canToggleSessionLimit = group.sessionHasMore || hasHiddenSessions || (isExpanded && unpinnedSessions.length > previewLimit);
  const showLess = isExpanded && !group.sessionHasMore && unpinnedSessions.length > previewLimit;
  const acceptsSessionDrop = Boolean(activeDrag?.canMoveToProject && onMoveSessionToProject);
  const showProjectDropTarget = isProjectDropTarget && acceptsSessionDrop;

  const projectRunPresence = useChatRunPresenceStore((state) => {
    if (!isCollapsed) return null;
    let unreadStatus: 'failed' | 'completed' | null = null;
    for (const session of unpinnedSessions) {
      const entry = state.runs[session.key];
      if (!entry) continue;
      if (entry.status === 'running') return 'running';
      if (entry.unread) {
        if (entry.status === 'failed') unreadStatus = 'failed';
        else if (!unreadStatus) unreadStatus = 'completed';
      }
    }
    return unreadStatus;
  });
  const projectLiveRun = useChatSessionStore((state) => {
    if (!isCollapsed) return false;
    return unpinnedSessions.some((session) => isSessionSliceLive(state.sessions[session.key]));
  });
  const projectRecoveryPending = useSessionRecoveryStore((state) => {
    if (!isCollapsed) return false;
    return unpinnedSessions.some((session) => Boolean(state.byConversationId[session.key]));
  });
  const bubbledStatus = projectLiveRun || projectRunPresence === 'running'
    ? 'running'
    : projectRecoveryPending
      ? 'recovery'
      : projectRunPresence;

  const hasExpandedBody = !isCollapsed && (visibleSessions.length > 0 || canToggleSessionLimit);

  return (
    <SidebarSortableItem spec={projectSort}>
      <section
        className={cn(
          'flex flex-col rounded-lg transition-colors duration-150',
          hasExpandedBody ? 'mb-2.5' : 'mb-0.5',
          showProjectDropTarget && 'bg-accent-soft/50 ring-2 ring-accent/70 ring-inset',
        )}
        aria-label={group.project.name}
        data-project-drop-target={showProjectDropTarget ? 'true' : undefined}
        onDragOver={(event) => {
          if (!acceptsSessionDrop) return;
          event.preventDefault();
          event.stopPropagation();
          event.dataTransfer.dropEffect = 'move';
          setIsProjectDropTarget(true);
        }}
        onDragLeave={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
            setIsProjectDropTarget(false);
          }
        }}
        onDrop={(event) => {
          setIsProjectDropTarget(false);
          if (!onMoveSessionToProject) return;
          const source = readSidebarDragPayload(event.dataTransfer, activeDrag);
          if (!source?.canMoveToProject) return;
          event.preventDefault();
          event.stopPropagation();
          setActiveDrag(null);
          onMoveSessionToProject(source.itemId, group.project.id, undefined, source.sessionPinned);
        }}
      >
        <div
          data-actions-visible={menuOpen ? 'true' : undefined}
          className={cn(
            'sidebar-hover-row group relative flex h-[1.875rem] min-w-0 items-center rounded-lg px-1.5 text-[0.8125rem] font-semibold leading-5 transition-colors duration-150',
            'hover:bg-surface-hover',
            hasActiveSession || showProjectDropTarget ? 'text-fg' : 'text-fg-muted hover:text-fg',
          )}
        >
          <button
            type="button"
            className="flex h-full min-w-0 flex-1 items-center gap-1.5 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-1 focus-visible:ring-offset-surface-base rounded-md"
            onClick={() => onToggleCollapsed(group.project.id)}
            title={showProjectDropTarget
              ? interpolate(sb.taskMoveToProjectDropHint, { project: group.project.name })
              : group.project.name}
            aria-expanded={!isCollapsed}
          >
            <ChevronRight
              className={cn(
                'size-3 shrink-0 text-fg-subtle motion-safe:transition-transform duration-150',
                !isCollapsed && 'rotate-90',
              )}
              strokeWidth={2}
              aria-hidden
            />
            {isCollapsed ? (
              <Folder className="size-3.5 shrink-0 text-fg-subtle" strokeWidth={1.75} aria-hidden />
            ) : (
              <FolderOpen className="size-3.5 shrink-0 text-fg-muted" strokeWidth={1.75} aria-hidden />
            )}
            <span className="sidebar-hover-fade min-w-0 flex-1 truncate">{group.project.name}</span>
            {group.project.pinnedAt ? (
              <Pin className="sidebar-hover-hide size-2.5 shrink-0 rotate-45 text-fg-subtle/75 transition-opacity duration-150" strokeWidth={2} aria-hidden />
            ) : null}
            {isCollapsed && (bubbledStatus || totalUnpinnedCount > 0) ? (
              <span className="sidebar-hover-hide flex shrink-0 items-center gap-1.5 pr-0.5 transition-opacity duration-150">
                {bubbledStatus === 'running' ? (
                  <span
                    className="relative flex size-2 items-center justify-center"
                    title={sb.taskSessionAgentRunning}
                    aria-label={sb.taskSessionAgentRunning}
                  >
                    <span className="absolute size-full animate-ping rounded-full bg-accent/70" aria-hidden />
                    <span className="relative size-1.5 rounded-full bg-accent" aria-hidden />
                  </span>
                ) : bubbledStatus === 'recovery' ? (
                  <span
                    data-project-recovery="pending"
                    className="size-2 rounded-full bg-amber-500 ring-2 ring-amber-500/25"
                    title={sb.taskSessionRecoveryPending}
                    aria-label={sb.taskSessionRecoveryPending}
                  />
                ) : bubbledStatus ? (
                  <span
                    className={cn(
                      'size-2 rounded-full',
                      bubbledStatus === 'failed' ? 'bg-red-500' : 'bg-emerald-500',
                    )}
                    title={bubbledStatus === 'failed' ? sb.taskSessionAgentFailed : sb.taskSessionAgentCompleted}
                    aria-label={bubbledStatus === 'failed' ? sb.taskSessionAgentFailed : sb.taskSessionAgentCompleted}
                  />
                ) : null}
                {totalUnpinnedCount > 0 ? (
                  <span className="text-[11px] font-normal tabular-nums text-fg-subtle">
                    {totalUnpinnedCount}
                  </span>
                ) : null}
              </span>
            ) : null}
          </button>
          <div
            className={cn(
              'pointer-events-none absolute inset-y-0 right-1 z-10 flex items-center gap-0.5 opacity-0 transition-opacity duration-150',
              'group-hover:pointer-events-auto group-hover:opacity-100 focus-within:pointer-events-auto focus-within:opacity-100',
              '[@media(hover:none)]:pointer-events-auto [@media(hover:none)]:opacity-100',
              menuOpen && 'pointer-events-auto opacity-100',
            )}
          >
            <SidebarProjectMenu
              project={group.project}
              menuOpen={menuOpen}
              onMenuOpenChange={setMenuOpen}
              onNavigate={onNavigate}
              onPinToggle={onToggleProjectPin}
              onRequestRename={onRequestProjectRename}
              onArchive={onArchiveProject}
              onRequestRemove={onRequestProjectRemove}
              sb={sb}
            />
            <button
              type="button"
              className={cn(
                'flex size-6 shrink-0 items-center justify-center rounded-md text-fg-subtle transition-colors hover:bg-surface-active/70 hover:text-fg',
                'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-1 focus-visible:ring-offset-surface-base',
              )}
              onClick={() => onCreateProjectChat(group.project)}
              title={sb.projectNewChat}
              aria-label={sb.projectNewChat}
            >
              <Plus className="size-3.5" strokeWidth={1.75} aria-hidden />
            </button>
          </div>
        </div>

        {hasExpandedBody ? (
          <div className="ml-3 flex flex-col gap-0.5 border-l border-edge-subtle pl-2 pt-0.5">
            {visibleSessions.map((session) => (
              <SidebarTaskRow
                key={session.key}
                session={session}
                projectDefaultAgentId={group.project.defaultAgentId}
                isActive={activeConversationId === session.key}
                onNavigate={onNavigate}
                onRequestRename={onRequestRename}
                onRequestMoveToProject={onRequestMoveToProject}
                onRequestArchive={onRequestArchive}
                onRequestDelete={onRequestDelete}
                sb={sb}
                sess={sess}
                clipboard={clipboard}
                defaultUnnamedTitle={defaultUnnamedTitle}
                sort={{
                  containerId: `project:${group.project.id}`,
                  itemId: session.key,
                  itemIds: unpinnedSessions.map((item) => item.key),
                  onReorder,
                  onMoveSessionToProject,
                }}
              />
            ))}
            {canToggleSessionLimit ? (
              <button
                type="button"
                className="flex h-7 w-full items-center gap-1 rounded-lg px-2 text-xs font-medium text-fg-subtle transition-colors hover:bg-surface-hover hover:text-fg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-1 focus-visible:ring-offset-surface-base"
                onClick={() => onToggleExpanded(group.project.id, group.sessionHasMore)}
                data-sidebar-load-more={group.sessionHasMore ? '' : undefined}
                disabled={group.sessionLoading}
                aria-busy={group.sessionLoading || undefined}
              >
                {group.sessionLoading ? (
                  <Loader2 className="size-3 animate-spin" strokeWidth={1.75} aria-hidden />
                ) : (
                  <ChevronDown
                    className={cn(
                      'size-3 transition-transform duration-150 ease-out',
                      showLess && 'rotate-180',
                    )}
                    strokeWidth={1.75}
                    aria-hidden
                  />
                )}
                {showLess
                  ? sb.projectShowLess
                  : remainingCount > 0
                    ? interpolate(sb.projectShowMoreCount, { count: remainingCount })
                    : sb.projectShowMore}
              </button>
            ) : null}
          </div>
        ) : null}
      </section>
    </SidebarSortableItem>
  );
}

export function SidebarInboxSection({
  sessions,
  hasMore,
  loadingMore,
  isCollapsed,
  hasProjectsAbove = false,
  onToggleCollapsed,
  onCreateChat,
  onLoadMore,
  activeConversationId,
  onNavigate,
  onRequestRename,
  onRequestMoveToProject,
  onRequestArchive,
  onRequestDelete,
  sb,
  sess,
  clipboard,
  defaultUnnamedTitle,
  excludedConversationIds,
  onReorder,
  sortable = true,
}: {
  sessions: SessionMetadata[];
  hasMore: boolean;
  loadingMore: boolean;
  isCollapsed: boolean;
  hasProjectsAbove?: boolean;
  onToggleCollapsed: () => void;
  onCreateChat: () => void;
  onLoadMore: () => void;
  activeConversationId?: string;
  onNavigate?: () => void;
  onRequestRename: (session: SessionMetadata) => void;
  onRequestMoveToProject?: (session: SessionMetadata) => void;
  onRequestArchive?: (key: string) => void;
  onRequestDelete: (key: string) => void;
  sb: ReturnType<typeof messages>['sidebar'];
  sess: ReturnType<typeof messages>['sessions'];
  clipboard: ReturnType<typeof messages>['clipboard'];
  defaultUnnamedTitle: string;
  /** Sessions rendered in the dedicated pinned section stay out of the inbox. */
  excludedConversationIds?: ReadonlySet<string>;
  onReorder: (containerId: string, itemIds: string[]) => void;
  sortable?: boolean;
}) {
  const unpinnedSessions = sessions.filter(
    (session) => session.status !== 'pinned' && !excludedConversationIds?.has(session.key),
  );
  if (unpinnedSessions.length === 0 && !hasMore) return null;

  return (
    <section
      className={cn('flex flex-col gap-0.5', hasProjectsAbove && 'mt-1.5 border-t border-edge-subtle pt-2.5')}
      aria-label={sb.inboxHeading}
    >
      <div className="group flex min-w-0 items-center pb-1">
        <button
          type="button"
          className={cn(
            'flex min-w-0 flex-1 items-center gap-1 px-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-surface-base',
            sidebarSectionButtonClass,
          )}
          onClick={onToggleCollapsed}
          aria-expanded={!isCollapsed}
        >
          {sb.inboxHeading}
          <ChevronDown
            className={cn(
              'size-3 transition-transform duration-150 ease-out',
              isCollapsed && '-rotate-90',
            )}
            strokeWidth={1.75}
            aria-hidden
          />
        </button>
        <button
          type="button"
          className={cn(
            'flex size-6 shrink-0 items-center justify-center rounded-md text-fg-subtle transition-opacity hover:bg-surface-hover hover:text-fg-muted',
            'opacity-0 group-hover:opacity-100 focus:opacity-100',
            'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-surface-base',
          )}
          onClick={onCreateChat}
          title={defaultUnnamedTitle}
          aria-label={defaultUnnamedTitle}
        >
          <Plus className="size-3.5" strokeWidth={1.75} aria-hidden />
        </button>
      </div>
      <div className={cn('flex flex-col gap-0.5', isCollapsed && 'hidden')}>
        {unpinnedSessions.map((session) => (
          <SidebarTaskRow
            key={session.key}
            session={session}
            isActive={activeConversationId === session.key}
            onNavigate={onNavigate}
            onRequestRename={onRequestRename}
            onRequestMoveToProject={onRequestMoveToProject}
            onRequestArchive={onRequestArchive}
            onRequestDelete={onRequestDelete}
            sb={sb}
            sess={sess}
            clipboard={clipboard}
            defaultUnnamedTitle={defaultUnnamedTitle}
            sort={sortable
              ? {
                  containerId: 'inbox',
                  itemId: session.key,
                  itemIds: unpinnedSessions.map((item) => item.key),
                  onReorder,
                  canMoveToProject: canMoveSessionToProject(session),
                  sessionPinned: false,
                }
              : undefined}
          />
        ))}
        {hasMore ? (
          <button
            type="button"
            className="flex h-7 w-full items-center gap-1 rounded-lg px-2 text-xs font-medium text-fg-subtle transition-colors hover:bg-surface-hover hover:text-fg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-1 focus-visible:ring-offset-surface-base"
            onClick={onLoadMore}
            data-sidebar-load-more=""
            disabled={loadingMore}
            aria-busy={loadingMore || undefined}
          >
            {loadingMore ? (
              <Loader2 className="size-3 animate-spin" strokeWidth={1.75} aria-hidden />
            ) : (
              <ChevronDown className="size-3" strokeWidth={1.75} aria-hidden />
            )}
            {sb.projectShowMore}
          </button>
        ) : null}
      </div>
    </section>
  );
}

export function SidebarPinnedSection({
  sessions,
  activeConversationId,
  onNavigate,
  onRequestRename,
  onRequestMoveToProject,
  onRequestArchive,
  onRequestDelete,
  sb,
  sess,
  clipboard,
  defaultUnnamedTitle,
  onReorder,
  projectNames,
  headerAction,
}: {
  sessions: SessionMetadata[];
  activeConversationId?: string;
  onNavigate?: () => void;
  onRequestRename: (session: SessionMetadata) => void;
  onRequestMoveToProject?: (session: SessionMetadata) => void;
  onRequestArchive?: (key: string) => void;
  onRequestDelete: (key: string) => void;
  sb: ReturnType<typeof messages>['sidebar'];
  sess: ReturnType<typeof messages>['sessions'];
  clipboard: ReturnType<typeof messages>['clipboard'];
  defaultUnnamedTitle: string;
  onReorder: (containerId: string, itemIds: string[]) => void;
  projectNames?: ReadonlyMap<string, string>;
  headerAction?: ReactNode;
}) {
  const [isExpanded, setIsExpanded] = useState(false);

  if (sessions.length === 0) return null;

  const { visibleSessions, remainingCount, canToggle, showLess } = resolvePinnedVisibility(
    sessions,
    activeConversationId,
    isExpanded,
  );

  return (
    <section
      className="mb-2.5 flex flex-col gap-0.5 border-b border-edge-subtle pb-2.5"
      aria-label={sess.pinnedSessions}
    >
      <div className="flex items-center justify-between gap-1 px-2 pb-1">
        <h2 className={sidebarSectionLabelClass}>
          {sess.pinnedSessions}
        </h2>
        {headerAction}
      </div>
      <div className="flex flex-col gap-0.5">
        {visibleSessions.map((session) => (
          <SidebarTaskRow
            key={session.key}
            session={session}
            contextLabel={session.projectId ? projectNames?.get(session.projectId) : undefined}
            isActive={activeConversationId === session.key}
            onNavigate={onNavigate}
            onRequestRename={onRequestRename}
            onRequestMoveToProject={onRequestMoveToProject}
            onRequestArchive={onRequestArchive}
            onRequestDelete={onRequestDelete}
            sb={sb}
            sess={sess}
            clipboard={clipboard}
            defaultUnnamedTitle={defaultUnnamedTitle}
            sort={{
              containerId: 'pinned',
              itemId: session.key,
              itemIds: sessions.map((item) => item.key),
              onReorder,
              canMoveToProject: canMoveSessionToProject(session),
              sessionPinned: true,
            }}
          />
        ))}
        {canToggle ? (
          <button
            type="button"
            className="flex h-7 w-full items-center gap-1 rounded-lg px-2 text-xs font-medium text-fg-subtle transition-colors hover:bg-surface-hover hover:text-fg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-1 focus-visible:ring-offset-surface-base"
            onClick={() => setIsExpanded((prev) => !prev)}
            aria-expanded={showLess}
          >
            <ChevronDown
              className={cn(
                'size-3 transition-transform duration-150 ease-out',
                showLess && 'rotate-180',
              )}
              strokeWidth={1.75}
              aria-hidden
            />
            {showLess
              ? sb.projectShowLess
              : interpolate(sb.projectShowMoreCount, { count: remainingCount })}
          </button>
        ) : null}
      </div>
    </section>
  );
}
