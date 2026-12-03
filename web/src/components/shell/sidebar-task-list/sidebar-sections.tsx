import * as Popover from '@radix-ui/react-popover';
import {
  Archive,
  ChevronDown,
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
import { useContext, useState } from 'react';
import { Link } from 'react-router-dom';

import { sidebarSectionLabelClass } from '@/components/shell/sidebar-create-section-header';
import { showComposerNotification } from '@/features/chat/composer/composer-notifications';
import type { Project } from '@/features/projects/api';
import { ProjectUnderstandingAction } from '@/features/projects/project-understanding';
import type { SessionMetadata } from '@/features/sessions/session.types';
import type { messages } from '@/i18n/messages';
import { cn } from '@/lib/cn';

import {
  canMoveSessionToProject,
  interpolate,
  type MoveSessionToProjectHandler,
  PROJECT_PREVIEW_LIMIT,
  type ProjectSidebarGroup,
  readSidebarDragPayload,
  SidebarDragContext,
  sidebarSectionButtonClass,
  SidebarSortableItem,
  type SidebarSortSpec,
} from './sidebar-task-list-shared';
import { SidebarTaskRow } from './sidebar-task-row';

function SidebarProjectMenu({
  project,
  onNavigate,
  onPinToggle,
  onRequestRename,
  onArchive,
  onRequestRemove,
  sb,
}: {
  project: Project;
  onNavigate?: () => void;
  onPinToggle: (project: Project) => void;
  onRequestRename: (project: Project) => void;
  onArchive: (project: Project) => void;
  onRequestRemove: (project: Project) => void;
  sb: ReturnType<typeof messages>['sidebar'];
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const workspaceRoot = project.effectiveWorkspaceRoot?.trim() || project.workspaceRoot?.trim() || '';
  const canOpenWorkspace = Boolean(workspaceRoot && window.electronAPI?.shell?.openPath);
  const isPinned = Boolean(project.pinnedAt);

  const openWorkspace = async () => {
    if (!workspaceRoot || !window.electronAPI?.shell?.openPath) {
      showComposerNotification('warning', sb.projectOpenInExplorerUnavailable, undefined, { duration: 3500 });
      setMenuOpen(false);
      return;
    }
    const result = await window.electronAPI.shell.openPath(workspaceRoot);
    setMenuOpen(false);
    if (result.ok === false) {
      showComposerNotification('warning', result.error || sb.projectOpenInExplorerFailed, undefined, {
        duration: 4000,
      });
    }
  };

  return (
    <Popover.Root open={menuOpen} onOpenChange={setMenuOpen}>
      <Popover.Trigger asChild>
        <button
          type="button"
          className={cn(
            'relative z-10 flex size-7 shrink-0 items-center justify-center rounded-lg text-fg-subtle transition-opacity',
            'opacity-0 group-hover:opacity-100 focus:opacity-100',
            menuOpen && 'opacity-100',
            'hover:bg-surface-hover hover:text-fg-muted',
            'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-surface-base',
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
              setMenuOpen(false);
              onNavigate?.();
            }}
          >
            <ExternalLink className="size-3.5 shrink-0" strokeWidth={1.75} aria-hidden />
            {sb.projectOpen}
          </Link>
          <ProjectUnderstandingAction
            hasProjectFolder={Boolean(project.workspaceRoot?.trim())}
            projectId={project.id}
            onStarted={() => setMenuOpen(false)}
            className="flex w-full rounded-md px-2 py-1.5 text-left text-sm font-medium text-fg hover:bg-surface-hover disabled:opacity-50"
          />
          <button
            type="button"
            className="flex w-full items-center gap-1.5 rounded-md px-2 py-1.5 text-left text-sm font-medium leading-snug text-fg transition-colors hover:bg-surface-hover"
            onClick={() => {
              setMenuOpen(false);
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
              setMenuOpen(false);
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
              setMenuOpen(false);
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
              setMenuOpen(false);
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
  onToggleExpanded: (projectId: string) => void;
  onToggleCollapsed: (projectId: string) => void;
  onCreateProjectChat: (project: Project) => void;
  onToggleProjectPin: (project: Project) => void;
  onRequestProjectRename: (project: Project) => void;
  onArchiveProject: (project: Project) => void;
  onRequestProjectRemove: (project: Project) => void;
  onNavigate?: () => void;
  onRequestRename: (session: SessionMetadata) => void;
  onRequestMoveToProject?: (session: SessionMetadata) => void;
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
  const unpinnedSessions = excludedConversationIds
    ? group.sessions.filter((session) => !excludedConversationIds.has(session.key))
    : group.sessions;
  const visibleSessions = isExpanded ? unpinnedSessions : unpinnedSessions.slice(0, PROJECT_PREVIEW_LIMIT);
  const hasLoadedMore = unpinnedSessions.length > PROJECT_PREVIEW_LIMIT;
  const canToggleSessionLimit = group.sessionHasMore || hasLoadedMore;
  const showLess = isExpanded && !group.sessionHasMore && hasLoadedMore;
  const hasActiveSession = unpinnedSessions.some((session) => session.key === activeConversationId);
  const acceptsSessionDrop = Boolean(activeDrag?.canMoveToProject && onMoveSessionToProject);
  const showProjectDropTarget = isProjectDropTarget && acceptsSessionDrop;

  return (
    <SidebarSortableItem spec={projectSort}>
      <section
        className={cn(
          'flex flex-col gap-0.5 rounded-lg transition-colors duration-150',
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
          className={cn(
            'group flex h-8 min-w-0 items-center gap-1.5 rounded-lg px-2 text-[0.9375rem] font-medium leading-[1.375rem]',
            hasActiveSession || showProjectDropTarget ? 'text-fg' : 'text-fg-muted',
          )}
        >
          <button
            type="button"
            className="flex h-8 min-w-0 flex-1 items-center gap-1 text-left hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-surface-base"
            onClick={() => onToggleCollapsed(group.project.id)}
            title={showProjectDropTarget
              ? interpolate(sb.taskMoveToProjectDropHint, { project: group.project.name })
              : group.project.name}
            aria-expanded={!isCollapsed}
          >
            {isCollapsed ? (
              <Folder className="size-3.5 shrink-0 text-fg-subtle" strokeWidth={1.75} aria-hidden />
            ) : (
              <FolderOpen className="size-3.5 shrink-0 text-fg-subtle" strokeWidth={1.75} aria-hidden />
            )}
            <span className="min-w-0 flex-1 truncate">{group.project.name}</span>
          </button>
          <SidebarProjectMenu
            project={group.project}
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
              'flex size-7 shrink-0 items-center justify-center rounded-lg text-fg-subtle transition-opacity hover:bg-surface-hover hover:text-fg-muted',
              'opacity-0 group-hover:opacity-100 focus:opacity-100',
              'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-surface-base',
            )}
            onClick={() => onCreateProjectChat(group.project)}
            title={sb.projectNewChat}
            aria-label={sb.projectNewChat}
          >
            <Plus className="size-3.5" strokeWidth={1.75} aria-hidden />
          </button>
        </div>

        {!isCollapsed ? (
          <div className="flex flex-col gap-0.5">
            {visibleSessions.map((session) => (
              <SidebarTaskRow
                key={session.key}
                session={session}
                isActive={activeConversationId === session.key}
                onNavigate={onNavigate}
                onRequestRename={onRequestRename}
                onRequestMoveToProject={onRequestMoveToProject}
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
                className="ml-4 flex w-fit items-center gap-1 rounded-lg px-2 py-1 text-[0.8125rem] font-medium text-fg-subtle transition-colors hover:bg-surface-hover hover:text-fg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-surface-base"
                onClick={() => onToggleExpanded(group.project.id)}
                data-sidebar-load-more={group.sessionHasMore ? '' : undefined}
                disabled={group.sessionLoading}
                aria-busy={group.sessionLoading || undefined}
              >
                {group.sessionLoading ? (
                  <Loader2 className="size-3.5 animate-spin" strokeWidth={1.75} aria-hidden />
                ) : (
                  <ChevronDown
                    className={cn(
                      'size-3.5 transition-transform duration-150 ease-out',
                      showLess && 'rotate-180',
                    )}
                    strokeWidth={1.75}
                    aria-hidden
                  />
                )}
                {showLess ? sb.projectShowLess : sb.projectShowMore}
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
  onToggleCollapsed,
  onCreateChat,
  onLoadMore,
  activeConversationId,
  onNavigate,
  onRequestRename,
  onRequestMoveToProject,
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
  onToggleCollapsed: () => void;
  onCreateChat: () => void;
  onLoadMore: () => void;
  activeConversationId?: string;
  onNavigate?: () => void;
  onRequestRename: (session: SessionMetadata) => void;
  onRequestMoveToProject?: (session: SessionMetadata) => void;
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
  const unpinnedSessions = excludedConversationIds
    ? sessions.filter((session) => !excludedConversationIds.has(session.key))
    : sessions;
  if (unpinnedSessions.length === 0 && !hasMore) return null;

  return (
    <section className="flex flex-col gap-0.5" aria-label={sb.inboxHeading}>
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
              'size-3.5 transition-transform duration-150 ease-out',
              isCollapsed && '-rotate-90',
            )}
            strokeWidth={1.75}
            aria-hidden
          />
        </button>
        <button
          type="button"
          className={cn(
            'flex size-7 shrink-0 items-center justify-center rounded-lg text-fg-subtle transition-opacity hover:bg-surface-hover hover:text-fg-muted',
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
            className="ml-4 flex w-fit items-center gap-1 rounded-lg px-2 py-1 text-[0.8125rem] font-medium text-fg-subtle transition-colors hover:bg-surface-hover hover:text-fg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-surface-base"
            onClick={onLoadMore}
            data-sidebar-load-more=""
            disabled={loadingMore}
            aria-busy={loadingMore || undefined}
          >
            {loadingMore ? (
              <Loader2 className="size-3.5 animate-spin" strokeWidth={1.75} aria-hidden />
            ) : (
              <ChevronDown className="size-3.5" strokeWidth={1.75} aria-hidden />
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
  onRequestDelete,
  sb,
  sess,
  clipboard,
  defaultUnnamedTitle,
  onReorder,
  projectNames,
}: {
  sessions: SessionMetadata[];
  activeConversationId?: string;
  onNavigate?: () => void;
  onRequestRename: (session: SessionMetadata) => void;
  onRequestMoveToProject?: (session: SessionMetadata) => void;
  onRequestDelete: (key: string) => void;
  sb: ReturnType<typeof messages>['sidebar'];
  sess: ReturnType<typeof messages>['sessions'];
  clipboard: ReturnType<typeof messages>['clipboard'];
  defaultUnnamedTitle: string;
  onReorder: (containerId: string, itemIds: string[]) => void;
  projectNames?: ReadonlyMap<string, string>;
}) {
  if (sessions.length === 0) return null;

  return (
    <section className="mb-3 flex flex-col gap-0.5" aria-label={sess.pinnedSessions}>
      <h2 className={cn('px-2 pb-1', sidebarSectionLabelClass)}>
        {sess.pinnedSessions}
      </h2>
      <div className="flex flex-col gap-0.5">
        {sessions.map((session) => (
          <SidebarTaskRow
            key={session.key}
            session={session}
            contextLabel={session.projectId ? projectNames?.get(session.projectId) : undefined}
            isActive={activeConversationId === session.key}
            onNavigate={onNavigate}
            onRequestRename={onRequestRename}
            onRequestMoveToProject={onRequestMoveToProject}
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
      </div>
    </section>
  );
}
