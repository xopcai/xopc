import { resolveSessionIdentity } from '@xopcai/gateway-contract';
import { Clock3, Folder } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode, type UIEvent } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import useSWR from 'swr';

import { SidebarCreateSectionHeader, sidebarSectionLabelClass } from '@/components/shell/sidebar-create-section-header';
import { Button } from '@/components/ui/button';
import { SlidingSegmented } from '@/components/ui/sliding-segmented';
import { fetchChatAgents } from '@/features/chat/agent-selection/chat-agents-api';
import { showComposerNotification } from '@/features/chat/composer/composer-notifications';
import { newChatHrefForProject } from '@/features/chat/session/composer-handoff-params';
import { navigateToNewChat } from '@/features/chat/session/new-chat-navigation';
import { useDirectoryPicker } from '@/features/fs/use-directory-picker';
import {
  archiveProject,
  createProject,
  deleteProject,
  pinProject,
  renameProject,
  unpinProject,
  type Project,
} from '@/features/projects/api';
import { deleteSession, patchSessionProject, saveSidebarLayout } from '@/features/sessions/session-api';
import { allProjectOptions } from '@/features/sessions/session-filter-projects';
import type { SessionMetadata } from '@/features/sessions/session.types';
import { messages } from '@/i18n/messages';
import { cn } from '@/lib/cn';
import { useGatewayStore } from '@/stores/gateway-store';
import { useLocaleStore } from '@/stores/locale-store';
import {
  isWorkSectionVisible,
  useWorkspaceDisclosureStore,
} from '@/stores/workspace-disclosure-store';

import {
  SidebarInboxSection,
  SidebarPinnedSection,
  SidebarProjectSection,
} from './sidebar-task-list/sidebar-sections';
import { SidebarTaskListDialogs } from './sidebar-task-list/sidebar-task-list-dialogs';
import {
  chatConversationIdFromPath,
  interpolate,
  moveSidebarItem,
  type MoveSessionPlacement,
  readSessionView,
  readSessionViewOrder,
  SESSION_VIEW_ORDER_STORAGE_KEY,
  SESSION_VIEW_STORAGE_KEY,
  type SessionView,
  sessionTitle,
  SIDEBAR_LOAD_MORE_THRESHOLD_PX,
  SidebarAgentsContext,
  SidebarDragContext,
  type SidebarDragPayload,
  SidebarSessionSkeletonRow,
  SidebarTaskListSkeleton,
  TaskGroupsContext,
} from './sidebar-task-list/sidebar-task-list-shared';
import { SidebarTaskRow } from './sidebar-task-list/sidebar-task-row';
import { useSidebarSessionData } from './sidebar-task-list/use-sidebar-session-data';

export function SidebarTaskList({
  onNavigate,
  scrollHeader,
}: {
  onNavigate?: () => void;
  scrollHeader?: ReactNode;
}) {
  const gateway = useGatewayStore((state) => state.baseUrl);
  return <SidebarTaskListContent key={gateway} gateway={gateway} onNavigate={onNavigate} scrollHeader={scrollHeader} />;
}

function SidebarTaskListContent({
  onNavigate,
  gateway,
  scrollHeader,
}: {
  onNavigate?: () => void;
  gateway: string;
  scrollHeader?: ReactNode;
}) {
  const language = useLocaleStore((s) => s.language);
  const disclosure = useWorkspaceDisclosureStore((s) => s.disclosure);
  const showProjectsView = isWorkSectionVisible(disclosure, 'work-projects');
  const m = messages(language);
  const sb = m.sidebar;
  const sess = m.sessions;
  const projectsText = m.projectsPage;
  const token = useGatewayStore((s) => s.conversationId);
  const openTokenDialog = useGatewayStore((s) => s.openTokenDialog);

  const { data: chatAgents, mutate: mutateChatAgents } = useSWR(
    token ? (['gateway-chat-agents', token] as const) : null,
    fetchChatAgents,
    { revalidateOnFocus: false },
  );
  const defaultAgentId = chatAgents?.defaultId ?? 'main';
  const sidebarAgentsCtx = useMemo(() => ({
    defaultAgentId,
    byId: new Map((chatAgents?.items ?? []).map((item) => [item.id.trim().toLowerCase(), item] as const)),
  }), [chatAgents?.items, defaultAgentId]);

  useEffect(() => {
    const onConfigReload = () => void mutateChatAgents();
    window.addEventListener('config-reload', onConfigReload);
    return () => window.removeEventListener('config-reload', onConfigReload);
  }, [mutateChatAgents]);

  const { pathname } = useLocation();
  const navigate = useNavigate();
  const activeConversationId = chatConversationIdFromPath(pathname);

  const [renameTarget, setRenameTarget] = useState<{ key: string; name: string } | null>(null);
  const [moveTarget, setMoveTarget] = useState<{ key: string; name: string; pinned: boolean } | null>(null);
  const [selectedMoveProjectId, setSelectedMoveProjectId] = useState<string | null>(null);
  const [movingSession, setMovingSession] = useState(false);
  const [moveSessionError, setMoveSessionError] = useState<string | null>(null);
  const [activeDrag, setActiveDrag] = useState<SidebarDragPayload | null>(null);
  const [deleteKey, setDeleteKey] = useState<string | null>(null);
  const [renameProjectId, setRenameProjectId] = useState<string | null>(null);
  const [renameProjectDraft, setRenameProjectDraft] = useState('');
  const [removeProjectId, setRemoveProjectId] = useState<string | null>(null);
  const [createProjectOpen, setCreateProjectOpen] = useState(false);
  const [createProjectName, setCreateProjectName] = useState('');
  const [createProjectWorkspace, setCreateProjectWorkspace] = useState('');
  const [createProjectError, setCreateProjectError] = useState<string | null>(null);
  const [creatingProject, setCreatingProject] = useState(false);
  const [autoUnderstand, setAutoUnderstand] = useState(false);

  const [view, setView] = useState<SessionView>(readSessionView);
  const [viewOrder, setViewOrder] = useState(readSessionViewOrder);
  const [showAllLoadedOlder, setShowAllLoadedOlder] = useState(false);
  const [inboxCollapsed, setInboxCollapsed] = useState(false);
  const [collapsedProjectIds, setCollapsedProjectIds] = useState<Set<string>>(() => new Set());
  const scrollRegionRef = useRef<HTMLDivElement>(null);
  const previousScrollTop = useRef(0);
  const movingSessionKeysRef = useRef(new Set<string>());
  const sidebarDragCtx = useMemo(() => ({ activeDrag, setActiveDrag }), [activeDrag]);

  const workspacePicker = useDirectoryPicker({
    initialPath: createProjectWorkspace,
    onPicked: setCreateProjectWorkspace,
  });

  const {
    data,
    recentPages,
    recentError,
    recentSize,
    mutateRecent,
    recentItems,
    projectGroups,
    taskGroups,
    inboxItems,
    inboxHasMore,
    loadingInboxMore,
    items,
    hasGroupedItems,
    pinnedSessions,
    pinnedConversationIds,
    projectNames,
    recentGroups,
    visibleOlder,
    loadingMore,
    hasMorePages,
    loadingFirst,
    recentHasMore,
    pendingRecentPage,
    hasHiddenOlder,
    hasMoreOlder,
    canLoadRecentPage,
    expandedSessionLists,
    setViewPageCount,
    resetPaginatedWindowOnLeave,
    releaseSessionLists,
    loadSessionList,
    refreshSidebar,
    reorderSidebar,
  } = useSidebarSessionData({
    gateway,
    token,
    language,
    view,
    activeConversationId,
    showAllLoadedOlder,
    sessionFilterErrorText: sb.sessionFilters.error,
  });

  const onScroll = useCallback((e: UIEvent<HTMLDivElement>) => {
    const el = e.currentTarget;
    const lastScrollTop = previousScrollTop.current;
    previousScrollTop.current = el.scrollTop;
    if (el.scrollTop <= lastScrollTop) return;

    const bottom = el.getBoundingClientRect().top + el.clientHeight;
    const controls = el.querySelectorAll<HTMLButtonElement>('button[data-sidebar-load-more]');
    // Prefer the lowest control near the viewport edge when multiple groups are visible.
    for (const control of Array.from(controls).reverse()) {
      const bounds = control.getBoundingClientRect();
      if (bounds.height === 0 || bounds.top > bottom + SIDEBAR_LOAD_MORE_THRESHOLD_PX
        || bounds.bottom < bottom - SIDEBAR_LOAD_MORE_THRESHOLD_PX) continue;
      if (!control.disabled) control.click();
      break;
    }
  }, []);

  const openRename = useCallback((session: SessionMetadata) => {
    setRenameTarget({ key: session.key, name: sessionTitle(session, m.chat.newSession) });
  }, [m.chat.newSession]);

  const { data: fetchedMoveProjects, isValidating: loadingMoveProjects } = useSWR(
    token && moveTarget ? (['sidebar-move-project-options', gateway, token] as const) : null,
    allProjectOptions,
    { revalidateOnFocus: false },
  );

  const moveProjects = useMemo(() => {
    const byId = new Map<string, Project>();
    for (const group of projectGroups) {
      if (group.project.status !== 'archived') byId.set(group.project.id, group.project);
    }
    for (const project of fetchedMoveProjects ?? []) {
      if (project.status !== 'archived') byId.set(project.id, project);
    }
    return [...byId.values()];
  }, [fetchedMoveProjects, projectGroups]);

  const openMoveToProject = useCallback((session: SessionMetadata) => {
    setMoveSessionError(null);
    setSelectedMoveProjectId(null);
    setMoveTarget({
      key: session.key,
      name: sessionTitle(session, m.chat.newSession),
      pinned: session.status === 'pinned',
    });
  }, [m.chat.newSession]);

  const performMoveSessionToProject = useCallback(async (
    sessionKey: string,
    projectId: string,
    options?: {
      placement?: MoveSessionPlacement;
      sourcePinned?: boolean;
      showErrorToast?: boolean;
    },
  ): Promise<{ ok: true } | { ok: false; error: string }> => {
    if (movingSessionKeysRef.current.has(sessionKey)) {
      return { ok: false, error: sb.taskMoveToProjectFailed };
    }
    movingSessionKeysRef.current.add(sessionKey);
    try {
      await patchSessionProject(sessionKey, projectId);
      if (options?.placement && !options.sourcePinned) {
        const containerId = `project:${projectId}`;
        const group = projectGroups.find((entry) => entry.project.id === projectId);
        const existingIds = (group?.sessions ?? [])
          .filter((session) => !pinnedConversationIds.has(session.key) && session.key !== sessionKey)
          .map((session) => session.key);
        const orderedIds = moveSidebarItem(
          [...existingIds, sessionKey],
          sessionKey,
          options.placement.targetSessionKey,
          options.placement.after,
        );
        const expectedRevision = data?.[0]?.layouts[containerId]?.revision ?? 0;
        await saveSidebarLayout({ containerId, itemIds: orderedIds, expectedRevision }).catch(() => undefined);
      }
      if (!options?.sourcePinned) {
        setCollapsedProjectIds((current) => {
          if (!current.has(projectId)) return current;
          const next = new Set(current);
          next.delete(projectId);
          return next;
        });
      }
      refreshSidebar();
      const projectName = projectNames.get(projectId)
        ?? moveProjects.find((project) => project.id === projectId)?.name
        ?? projectId;
      showComposerNotification(
        'success',
        interpolate(sb.taskMoveToProjectSuccess, { project: projectName }),
        undefined,
        { duration: 2500 },
      );
      return { ok: true };
    } catch (cause) {
      const errorMessage = cause instanceof Error && cause.message.trim()
        ? cause.message
        : sb.taskMoveToProjectFailed;
      if (options?.showErrorToast !== false) {
        showComposerNotification('warning', errorMessage, undefined, { duration: 4000 });
      }
      return { ok: false, error: errorMessage };
    } finally {
      movingSessionKeysRef.current.delete(sessionKey);
    }
  }, [
    data,
    moveProjects,
    pinnedConversationIds,
    projectGroups,
    projectNames,
    refreshSidebar,
    sb.taskMoveToProjectFailed,
    sb.taskMoveToProjectSuccess,
  ]);

  const handleDropMoveSessionToProject = useCallback((
    sessionKey: string,
    projectId: string,
    placement?: MoveSessionPlacement,
    sourcePinned?: boolean,
  ) => {
    void performMoveSessionToProject(sessionKey, projectId, {
      placement,
      sourcePinned,
      showErrorToast: true,
    });
  }, [performMoveSessionToProject]);

  const confirmMoveSessionFromDialog = useCallback(async (explicitProjectId?: string) => {
    if (!moveTarget || movingSession) return;
    const targetProjectId = explicitProjectId ?? selectedMoveProjectId;
    if (!targetProjectId) return;
    setMovingSession(true);
    setMoveSessionError(null);
    const result = await performMoveSessionToProject(moveTarget.key, targetProjectId, {
      sourcePinned: moveTarget.pinned,
      showErrorToast: false,
    });
    setMovingSession(false);
    if (result.ok) {
      setMoveTarget(null);
      setSelectedMoveProjectId(null);
    } else {
      setMoveSessionError(result.error);
    }
  }, [moveTarget, movingSession, performMoveSessionToProject, selectedMoveProjectId]);

  const runDelete = async (key: string) => {
    try {
      await deleteSession(key);
      if (activeConversationId === key) {
        navigate('/chat/new?projectScope=none', { state: { forceNewChat: true } });
      }
      refreshSidebar();
    } catch {
      // Preserve the current sidebar state when the action fails.
    }
  };

  const openProjectRename = useCallback((project: Project) => {
    setRenameProjectId(project.id);
    setRenameProjectDraft(project.name.trim());
  }, []);

  const renameProjectTarget = renameProjectId
    ? projectGroups.find((group) => group.project.id === renameProjectId)?.project
    : undefined;
  const removeProjectTarget = removeProjectId
    ? projectGroups.find((group) => group.project.id === removeProjectId)?.project
    : undefined;

  const runProjectRename = async () => {
    if (!renameProjectId || !renameProjectTarget) return;
    const name = renameProjectDraft.trim();
    if (!name) return;
    try {
      await renameProject(renameProjectId, name, renameProjectTarget.version);
      setRenameProjectId(null);
      refreshSidebar();
      window.dispatchEvent(new CustomEvent('project-updated', { detail: { id: renameProjectId } }));
    } catch {
      // Preserve the current sidebar state when the action fails.
    }
  };

  const runProjectArchive = useCallback(async (project: Project) => {
    try {
      await archiveProject(project.id, project.version);
      if (pathname === `/projects/${encodeURIComponent(project.id)}`) {
        navigate('/projects');
      }
      refreshSidebar();
      window.dispatchEvent(new CustomEvent('project-updated', { detail: { id: project.id } }));
    } catch {
      // Preserve the current sidebar state when the action fails.
    }
  }, [navigate, pathname, refreshSidebar]);

  const toggleProjectPin = useCallback(async (project: Project) => {
    try {
      if (project.pinnedAt) {
        await unpinProject(project.id, project.version);
      } else {
        await pinProject(project.id, project.version);
      }
      refreshSidebar();
      window.dispatchEvent(new CustomEvent('project-updated', { detail: { id: project.id } }));
    } catch {
      // Preserve the current sidebar state when the action fails.
    }
  }, [refreshSidebar]);

  const runProjectRemove = async (project: Project) => {
    const projectId = project.id;
    try {
      await deleteProject(projectId, project.version);
      if (pathname === `/projects/${encodeURIComponent(projectId)}`) {
        navigate('/projects');
      }
      refreshSidebar();
      window.dispatchEvent(new CustomEvent('project-updated', { detail: { id: projectId } }));
    } catch {
      // Preserve the current sidebar state when the action fails.
    }
  };

  const toggleProjectExpanded = useCallback((projectId: string) => {
    const containerId = `project:${projectId}`;
    if (expandedSessionLists[containerId]) releaseSessionLists(containerId);
    else void loadSessionList(containerId);
  }, [expandedSessionLists, loadSessionList, releaseSessionLists]);

  const toggleProjectCollapsed = useCallback((projectId: string) => {
    if (!collapsedProjectIds.has(projectId)) releaseSessionLists(`project:${projectId}`);
    setCollapsedProjectIds((prev) => {
      const next = new Set(prev);
      if (next.has(projectId)) next.delete(projectId);
      else next.add(projectId);
      return next;
    });
  }, [collapsedProjectIds, releaseSessionLists]);

  const toggleInboxCollapsed = () => {
    if (!inboxCollapsed) releaseSessionLists('inbox');
    setInboxCollapsed(!inboxCollapsed);
  };

  const loadMoreInbox = useCallback(() => {
    if (inboxHasMore) void loadSessionList('inbox');
  }, [inboxHasMore, loadSessionList]);

  const createRecentChat = useCallback(() => {
    navigateToNewChat(navigate, '/chat/new', { state: { forceNewChat: true } }, onNavigate);
  }, [navigate, onNavigate]);

  const createProjectChat = useCallback((project: Project) => {
    navigateToNewChat(navigate, newChatHrefForProject(project.id), {
      state: { forceNewChat: true, agentId: project.defaultAgentId ?? defaultAgentId },
    }, onNavigate);
  }, [defaultAgentId, navigate, onNavigate]);

  const submitCreateProject = useCallback(async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const name = createProjectName.trim();
    const workspaceRoot = createProjectWorkspace.trim();
    if (!name || creatingProject) return;

    setCreatingProject(true);
    setCreateProjectError(null);
    try {
      const project = await createProject({
        name,
        ...(workspaceRoot ? { workspaceRoot } : {}),
        autoUnderstand: Boolean(workspaceRoot) && autoUnderstand,
      });
      setCreateProjectName('');
      setCreateProjectWorkspace('');
      setAutoUnderstand(false);
      setCreateProjectOpen(false);
      refreshSidebar();
      window.dispatchEvent(new CustomEvent('project-updated', { detail: { id: project.id } }));
    } catch (cause) {
      setCreateProjectError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setCreatingProject(false);
    }
  }, [createProjectName, createProjectWorkspace, creatingProject, refreshSidebar, autoUnderstand]);

  const recentLoadError = recentError ? (
    <div role="alert" className="space-y-2 p-2 text-xs text-fg-muted">
      <p>{sb.sessionFilters.error}</p>
      <Button variant="secondary" onClick={() => void mutateRecent()}>{sb.sessionFilters.retry}</Button>
    </div>
  ) : null;

  const sessionRowProps = {
    onNavigate,
    onRequestRename: openRename,
    onRequestMoveToProject: openMoveToProject,
    onRequestDelete: setDeleteKey,
    sb,
    sess,
    clipboard: m.clipboard,
    defaultUnnamedTitle: m.chat.newSession,
  };

  const reorderViews = (order: SessionView[]) => {
    setViewOrder(order);
    try {
      globalThis.localStorage?.setItem(SESSION_VIEW_ORDER_STORAGE_KEY, JSON.stringify(order));
    } catch {
      // The new order still applies to this window.
    }
  };

  const viewOptions = {
    recent: { label: sb.sessionViewRecent, icon: Clock3 },
    projects: { label: sb.sessionViewProjects, icon: Folder },
  };

  const changeView = (next: SessionView) => {
    if (next === view) return;
    resetPaginatedWindowOnLeave(view);
    if (view === 'recent') setShowAllLoadedOlder(false);
    if (view === 'projects') releaseSessionLists();
    if (scrollRegionRef.current) scrollRegionRef.current.scrollTop = 0;
    previousScrollTop.current = 0;
    setView(next);
    try {
      globalThis.localStorage?.setItem(SESSION_VIEW_STORAGE_KEY, next);
    } catch {
      /* Optional preference; storage may be unavailable. */
    }
    if (next !== 'projects' || !activeConversationId) return;
    const active = recentItems.find((session) => session.key === activeConversationId)
      ?? items.find((session) => session.key === activeConversationId);
    const projectId = active?.projectId;
    if (projectId) {
      setCollapsedProjectIds((current) => {
        if (!current.has(projectId)) return current;
        const expanded = new Set(current);
        expanded.delete(projectId);
        return expanded;
      });
    } else if (active) {
      setInboxCollapsed(false);
    }
  };

  const renderRecentRows = (sessions: SessionMetadata[]) => (
    <div className="flex flex-col gap-0.5">
      {sessions.map((session) => (
        <SidebarTaskRow
          key={session.key}
          session={session}
          contextLabel={session.projectId ? projectNames.get(session.projectId) : undefined}
          isActive={activeConversationId === session.key}
          {...sessionRowProps}
        />
      ))}
    </div>
  );

  const renderRecentPeriod = (label: string, sessions: SessionMetadata[], footer?: ReactNode) =>
    (sessions.length > 0 || footer ? (
      <section aria-label={label}>
        <h2 className={cn('px-2 pb-1', sidebarSectionLabelClass)}>{label}</h2>
        {renderRecentRows(sessions)}
        {footer}
      </section>
    ) : null);

  if (!token) {
    return (
      <div className="app-sidebar-nav-scroll min-h-0 flex-1 overflow-y-auto overscroll-y-contain pb-2">
        {scrollHeader}
        <div className="flex flex-col gap-1.5 px-4 pt-4">
          <div className="rounded-xl bg-surface-panel p-3">
            <p className="text-xs leading-relaxed text-fg-muted">{sb.taskListNeedToken}</p>
            <Button
              type="button"
              variant="secondary"
              className="mt-3 h-8 w-full text-xs font-medium"
              onClick={() => {
                openTokenDialog();
                onNavigate?.();
              }}
            >
              {sb.taskListAddToken}
            </Button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <TaskGroupsContext value={taskGroups}>
      <SidebarAgentsContext value={sidebarAgentsCtx}>
        <SidebarDragContext value={sidebarDragCtx}>
          <div className="flex min-h-0 flex-1 flex-col">
          <div
            ref={scrollRegionRef}
            className="app-sidebar-nav-scroll min-h-0 flex-1 overflow-y-auto overscroll-y-contain pb-2"
            onScroll={onScroll}
          >
            {scrollHeader}
            {showProjectsView || projectGroups.length > 0 || view === 'projects' ? (
              <div className="px-4 pb-2">
                <SlidingSegmented<SessionView>
                  aria-label={sb.sessionViewLabel}
                  value={view}
                  onChange={changeView}
                  onReorder={reorderViews}
                  flush
                  buttonClassName="h-8 min-w-0 px-1 text-[0.8125rem]"
                  options={viewOrder.map((value) => ({ value, ...viewOptions[value] }))}
                />
              </div>
            ) : null}
            <div className="px-2">
              <SidebarPinnedSection
                sessions={pinnedSessions}
                projectNames={view === 'recent' ? projectNames : undefined}
                activeConversationId={activeConversationId}
                {...sessionRowProps}
                onReorder={reorderSidebar}
              />
            </div>
            {view === 'recent' ? (
              <div>
                <SidebarCreateSectionHeader
                  label={sb.sessionViewRecent}
                  createLabel={sb.newTask}
                  onCreate={createRecentChat}
                />
                <div className="flex flex-col gap-2 px-2">
                  {!recentPages && !recentError ? <SidebarTaskListSkeleton /> : null}
                  {!pendingRecentPage ? recentLoadError : null}
                  {recentPages && !recentError && !recentItems.length && !pinnedSessions.length && !recentHasMore
                    ? <p className="px-2 py-3 text-[0.8125rem] text-fg-muted">{sb.taskListEmpty}</p>
                    : null}
                  {renderRecentPeriod(sb.timelineToday, recentGroups.today)}
                  {renderRecentPeriod(sb.timelineYesterday, recentGroups.yesterday)}
                  {renderRecentPeriod(
                    sb.timelineOlder,
                    visibleOlder,
                    pendingRecentPage || hasMoreOlder ? (
                      <>
                        {pendingRecentPage ? (recentLoadError ?? <SidebarSessionSkeletonRow />) : null}
                        {hasMoreOlder ? (
                          <button
                            type="button"
                            className="min-h-8 w-full rounded-lg px-2 text-left text-[0.8125rem] text-fg-muted hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-50"
                            data-sidebar-load-more=""
                            disabled={!hasHiddenOlder && !canLoadRecentPage}
                            onClick={() => {
                              setShowAllLoadedOlder(true);
                              if (!hasHiddenOlder && canLoadRecentPage) setViewPageCount('recent', recentSize + 1);
                            }}
                          >
                            {sb.timelineViewMore}
                          </button>
                        ) : null}
                      </>
                    ) : null,
                  )}
                </div>
              </div>
            ) : (
              <div>
                <SidebarCreateSectionHeader
                  label={sb.sessionViewProjects}
                  createLabel={projectsText.createTitle}
                  onCreate={() => setCreateProjectOpen(true)}
                />
                {loadingFirst ? (
                  <SidebarTaskListSkeleton />
                ) : hasGroupedItems ? (
                  <div className="flex flex-col px-2">
                    {projectGroups.length > 0 ? (
                      <div className="pb-1">
                        {projectGroups.map((group) => (
                          <SidebarProjectSection
                            key={group.project.id}
                            group={group}
                            isExpanded={Boolean(expandedSessionLists[`project:${group.project.id}`])}
                            isCollapsed={collapsedProjectIds.has(group.project.id)}
                            activeConversationId={activeConversationId}
                            onToggleExpanded={toggleProjectExpanded}
                            onToggleCollapsed={toggleProjectCollapsed}
                            onCreateProjectChat={(project) => void createProjectChat(project)}
                            onToggleProjectPin={(project) => void toggleProjectPin(project)}
                            onRequestProjectRename={openProjectRename}
                            onArchiveProject={(project) => void runProjectArchive(project)}
                            onRequestProjectRemove={(project) => setRemoveProjectId(project.id)}
                            onNavigate={onNavigate}
                            onRequestRename={openRename}
                            onRequestMoveToProject={openMoveToProject}
                            onRequestDelete={setDeleteKey}
                            sb={sb}
                            sess={sess}
                            clipboard={m.clipboard}
                            defaultUnnamedTitle={m.chat.newSession}
                            excludedConversationIds={pinnedConversationIds}
                            projectSort={{
                              containerId: 'projects',
                              itemId: group.project.id,
                              itemIds: projectGroups.map((item) => item.project.id),
                              onReorder: reorderSidebar,
                            }}
                            onReorder={reorderSidebar}
                            onMoveSessionToProject={handleDropMoveSessionToProject}
                          />
                        ))}
                      </div>
                    ) : null}

                    <SidebarInboxSection
                      sessions={inboxItems.filter((session) => resolveSessionIdentity(session).source !== 'system')}
                      hasMore={inboxHasMore}
                      loadingMore={loadingInboxMore}
                      isCollapsed={inboxCollapsed}
                      onToggleCollapsed={toggleInboxCollapsed}
                      onCreateChat={() => {
                        navigateToNewChat(navigate, '/chat/new?projectScope=none', { state: { forceNewChat: true } }, onNavigate);
                      }}
                      onLoadMore={loadMoreInbox}
                      activeConversationId={activeConversationId}
                      onNavigate={onNavigate}
                      onRequestRename={openRename}
                      onRequestMoveToProject={openMoveToProject}
                      onRequestDelete={setDeleteKey}
                      sb={sb}
                      sess={sess}
                      clipboard={m.clipboard}
                      defaultUnnamedTitle={m.chat.newSession}
                      excludedConversationIds={pinnedConversationIds}
                      onReorder={reorderSidebar}
                    />
                    {inboxItems.some((session) => resolveSessionIdentity(session).source === 'system') ? (
                      <details
                        className="mt-3"
                        open={inboxItems.some((session) => session.key === activeConversationId && resolveSessionIdentity(session).source === 'system')}
                      >
                        <summary className="cursor-pointer px-2 py-2 text-[0.8125rem] font-medium text-fg-muted">
                          {language === 'zh' ? '系统活动' : 'System activity'}
                        </summary>
                        <SidebarInboxSection
                          sessions={inboxItems.filter((session) => resolveSessionIdentity(session).source === 'system')}
                          hasMore={false}
                          loadingMore={loadingInboxMore}
                          isCollapsed={false}
                          onToggleCollapsed={() => undefined}
                          onCreateChat={() => {
                            navigateToNewChat(navigate, '/chat/new?projectScope=none', { state: { forceNewChat: true } }, onNavigate);
                          }}
                          onLoadMore={loadMoreInbox}
                          activeConversationId={activeConversationId}
                          onNavigate={onNavigate}
                          onRequestRename={openRename}
                          onRequestDelete={setDeleteKey}
                          sb={sb}
                          sess={sess}
                          clipboard={m.clipboard}
                          defaultUnnamedTitle={m.chat.newSession}
                          excludedConversationIds={pinnedConversationIds}
                          onReorder={reorderSidebar}
                          sortable={false}
                        />
                      </details>
                    ) : null}
                  </div>
                ) : (
                  <div className="px-4 pb-2">
                    <p className="rounded-xl bg-surface-panel p-3 text-[0.8125rem] leading-relaxed text-fg-muted">
                      {sb.taskListEmpty}
                    </p>
                  </div>
                )}

                {loadingMore ? (
                  <SidebarSessionSkeletonRow />
                ) : hasMorePages ? (
                  <button
                    type="button"
                    className="mx-4 rounded-lg px-2 py-1.5 text-[0.8125rem] text-fg-muted hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                    data-sidebar-load-more=""
                    onClick={() => setViewPageCount('projects', (data?.length ?? 0) + 1)}
                  >
                    {sb.sessionFilters.more}
                  </button>
                ) : null}
              </div>
            )}
          </div>

          <SidebarTaskListDialogs
            createProjectOpen={createProjectOpen}
            creatingProject={creatingProject}
            createProjectName={createProjectName}
            createProjectWorkspace={createProjectWorkspace}
            createProjectError={createProjectError}
            autoUnderstand={autoUnderstand}
            onCreateProjectOpenChange={(open) => {
              if (creatingProject) return;
              setCreateProjectOpen(open);
              if (!open) setCreateProjectError(null);
            }}
            onCreateProjectNameChange={setCreateProjectName}
            onAutoUnderstandChange={setAutoUnderstand}
            onSubmitCreateProject={(event) => void submitCreateProject(event)}
            workspacePicker={workspacePicker}
            renameTarget={renameTarget}
            onCloseRenameTarget={() => setRenameTarget(null)}
            moveTarget={moveTarget}
            moveProjects={moveProjects}
            moveProjectsLoading={loadingMoveProjects}
            selectedMoveProjectId={selectedMoveProjectId}
            movingSession={movingSession}
            moveSessionError={moveSessionError}
            onSelectMoveProjectId={(projectId) => {
              setSelectedMoveProjectId(projectId);
              setMoveSessionError(null);
            }}
            onCloseMoveTarget={() => {
              setMoveTarget(null);
              setSelectedMoveProjectId(null);
              setMoveSessionError(null);
            }}
            onConfirmMoveSession={(projectId) => void confirmMoveSessionFromDialog(projectId)}
            deleteKey={deleteKey}
            onCloseDeleteKey={() => setDeleteKey(null)}
            onConfirmDeleteKey={(key) => void runDelete(key)}
            items={items}
            renameProjectId={renameProjectId}
            renameProjectDraft={renameProjectDraft}
            renameProjectTarget={renameProjectTarget}
            onCloseRenameProject={() => setRenameProjectId(null)}
            onRenameProjectDraftChange={setRenameProjectDraft}
            onConfirmRenameProject={() => void runProjectRename()}
            removeProjectId={removeProjectId}
            removeProjectTarget={removeProjectTarget}
            onCloseRemoveProject={() => setRemoveProjectId(null)}
            onConfirmRemoveProject={(project) => void runProjectRemove(project)}
            m={m}
          />
        </div>
        </SidebarDragContext>
      </SidebarAgentsContext>
    </TaskGroupsContext>
  );
}
