import { resolveSessionIdentity, type SidebarSessionFilter } from '@xopcai/gateway-contract';
import { FolderPlus, X } from 'lucide-react';
import { memo, useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode, type UIEvent } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import useSWR from 'swr';

import { sidebarSectionLabelClass } from '@/components/shell/sidebar-create-section-header';
import { Button } from '@/components/ui/button';
import { fetchChatAgents } from '@/features/chat/agent-selection/chat-agents-api';
import { showComposerNotification } from '@/features/chat/composer/composer-notifications';
import { formatProjectDeleteError } from '@/features/projects/detail/project-detail-shared';
import { newChatHrefForProject } from '@/features/chat/session/composer-handoff-params';
import { navigateToNewChat } from '@/features/chat/session/new-chat-navigation';
import { noteSidebarScroll } from '@/features/chat/session/session-prefetch';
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
import { archiveSession, patchSessionProject, saveSidebarLayout, unarchiveSession } from '@/features/sessions/session-api';
import { deleteSessionOptimistically, useSessionDeletions } from '@/features/sessions/session-deletions';
import { allProjectOptions } from '@/features/sessions/session-filter-projects';
import type { SessionMetadata } from '@/features/sessions/session.types';
import { messages } from '@/i18n/messages';
import { cn } from '@/lib/cn';
import { useGatewayStore } from '@/stores/gateway-store';
import { useLocaleStore } from '@/stores/locale-store';

import { SidebarDisplayOptionsMenu } from './sidebar-task-list/sidebar-display-options';
import {
  SidebarInboxSection,
  SidebarPinnedSection,
  SidebarProjectSection,
} from './sidebar-task-list/sidebar-sections';
import { directoryName } from '@/features/projects/detail/project-detail-shared';
import { useProjectCreateCodingAgent } from '@/features/projects/use-project-create-coding-agent';
import { SidebarTaskListDialogs } from './sidebar-task-list/sidebar-task-list-dialogs';
import {
  chatConversationIdFromPath,
  interpolate,
  isProjectCollapsed,
  moveSidebarItem,
  type MoveSessionPlacement,
  type ProjectCollapseState,
  readProjectCollapseState,
  readSessionView,
  readSidebarFilter,
  readSidebarSortMode,
  SESSION_VIEW_STORAGE_KEY,
  type SessionView,
  sessionTitle,
  SIDEBAR_LOAD_MORE_THRESHOLD_PX,
  type SidebarSortMode,
  SidebarAgentsContext,
  SidebarDragContext,
  type SidebarDragPayload,
  SidebarSessionSkeletonRow,
  SidebarTaskListSkeleton,
  TaskGroupsContext,
  writeProjectCollapseState,
  writeSidebarFilter,
  writeSidebarSortMode,
} from './sidebar-task-list/sidebar-task-list-shared';
import { SidebarSessionRows } from './sidebar-task-list/sidebar-session-rows';
import { SidebarTaskRow } from './sidebar-task-list/sidebar-task-row';
import { useSidebarSessionData } from './sidebar-task-list/use-sidebar-session-data';

export const SidebarTaskList = memo(function SidebarTaskList({
  onNavigate,
  scrollHeader,
}: {
  onNavigate?: () => void;
  scrollHeader?: ReactNode;
}) {
  const gateway = useGatewayStore((state) => state.baseUrl);
  return <SidebarTaskListContent key={gateway} gateway={gateway} onNavigate={onNavigate} scrollHeader={scrollHeader} />;
});

const SidebarTaskListContent = memo(function SidebarTaskListContent({
  onNavigate,
  gateway,
  scrollHeader,
}: {
  onNavigate?: () => void;
  gateway: string;
  scrollHeader?: ReactNode;
}) {
  const language = useLocaleStore((s) => s.language);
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
  const activeConversationIdRef = useRef(activeConversationId);
  activeConversationIdRef.current = activeConversationId;
  const deletions = useSessionDeletions();
  const activeDeleted = activeConversationId !== undefined && deletions.get(activeConversationId) === 'deleted';

  useEffect(() => {
    if (activeDeleted) {
      navigate('/chat/new?projectScope=none', { replace: true, state: { forceNewChat: true } });
      onNavigate?.();
    }
  }, [activeDeleted, navigate, onNavigate]);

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

  const [view, setView] = useState<SessionView>(readSessionView);
  const [sortMode, setSortMode] = useState<SidebarSortMode>(readSidebarSortMode);
  const [sidebarFilter, setSidebarFilter] = useState<SidebarSessionFilter>(readSidebarFilter);
  const [archivedOnly, setArchivedOnly] = useState(false);
  const [showAllLoadedOlder, setShowAllLoadedOlder] = useState(false);
  const [inboxCollapsed, setInboxCollapsed] = useState(false);
  const [projectCollapseState, setProjectCollapseState] = useState<ProjectCollapseState>(() => readProjectCollapseState(gateway));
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
    projectsError,
    mutateProjects,
    recentPages,
    recentError,
    recentSize,
    mutateRecent,
    recentItems,
    archivedItems,
    archivedLoadingFirst,
    archivedHasMore,
    archivedLoadingMore,
    loadMoreArchived,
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
    sortMode,
    sidebarFilter,
    archivedOnly,
    activeConversationId,
    showAllLoadedOlder,
    sessionFilterErrorText: sb.sessionFilters.error,
  });

  const updateProjectCollapseState = useCallback((updater: (current: ProjectCollapseState) => ProjectCollapseState) => {
    setProjectCollapseState((current) => {
      const next = updater(current);
      writeProjectCollapseState(gateway, next);
      return next;
    });
  }, [gateway]);

  const expandProject = useCallback((projectId: string) => {
    updateProjectCollapseState((current) => {
      if (!current.collapsed.has(projectId) && current.expanded.has(projectId)) return current;
      const collapsed = new Set(current.collapsed);
      const expanded = new Set(current.expanded);
      collapsed.delete(projectId);
      expanded.add(projectId);
      return { collapsed, expanded };
    });
  }, [updateProjectCollapseState]);

  const activeProjectId = useMemo(() => {
    if (!activeConversationId) return undefined;
    const active = recentItems.find((session) => session.key === activeConversationId)
      ?? items.find((session) => session.key === activeConversationId)
      ?? pinnedSessions.find((session) => session.key === activeConversationId);
    if (active) return active.projectId ?? undefined;
    if (deletions.get(activeConversationId) !== undefined) {
      // An optimistic deletion should not collapse the current project while the chat stays open.
      const cachedProject = data?.flatMap((page) => page.projects.items)
        .find(({ sessions }) => sessions.some(({ key }) => key === activeConversationId));
      if (cachedProject) return cachedProject.project.id;
      const expandedMatch = Object.values(expandedSessionLists)
        .flatMap(({ items: rows }) => rows)
        .find(({ key }) => key === activeConversationId)?.projectId;
      if (expandedMatch) return expandedMatch;
      const pinnedMatch = data?.[0]?.pinned?.find(({ key }) => key === activeConversationId)?.projectId;
      if (pinnedMatch) return pinnedMatch;
      return recentPages?.flatMap((page) => page.items)
        .find(({ key }) => key === activeConversationId)?.projectId ?? undefined;
    }
    return undefined;
  }, [activeConversationId, data, deletions, expandedSessionLists, items, pinnedSessions, recentItems, recentPages]);

  const resolvedCollapsedProjectIds = useMemo(() => {
    const collapsed = new Set<string>();
    projectGroups.forEach((group, index) => {
      if (isProjectCollapsed(group.project.id, index, activeProjectId, projectCollapseState)) {
        collapsed.add(group.project.id);
      }
    });
    return collapsed;
  }, [activeProjectId, projectCollapseState, projectGroups]);

  const allProjectsCollapsed = projectGroups.length > 0 && resolvedCollapsedProjectIds.size === projectGroups.length;

  const onScroll = useCallback((e: UIEvent<HTMLDivElement>) => {
    const el = e.currentTarget;
    noteSidebarScroll();
    const lastScrollTop = previousScrollTop.current;
    previousScrollTop.current = el.scrollTop;
    if (el.scrollTop <= lastScrollTop) return;

    const bottom = el.getBoundingClientRect().top + el.clientHeight;
    const selector = view === 'projects' && !archivedOnly
      ? 'button[data-sidebar-projects-more]'
      : 'button[data-sidebar-load-more]';
    const controls = el.querySelectorAll<HTMLButtonElement>(selector);
    // Prefer the lowest control near the viewport edge when multiple groups are visible.
    for (const control of Array.from(controls).reverse()) {
      const bounds = control.getBoundingClientRect();
      if (bounds.height === 0 || bounds.top > bottom + SIDEBAR_LOAD_MORE_THRESHOLD_PX
        || bounds.bottom < bottom - SIDEBAR_LOAD_MORE_THRESHOLD_PX) continue;
      if (!control.disabled) control.click();
      break;
    }
  }, [archivedOnly, view]);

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
        const expectedRevision = data?.find(page => page.layouts[containerId])?.layouts[containerId].revision ?? 0;
        await saveSidebarLayout({ containerId, itemIds: orderedIds, expectedRevision }).catch(() => undefined);
      }
      if (!options?.sourcePinned) {
        expandProject(projectId);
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
    expandProject,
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

  const runArchive = useCallback(async (key: string) => {
    try {
      await archiveSession(key);
      if (activeConversationIdRef.current === key) {
        navigate('/chat/new?projectScope=none', { state: { forceNewChat: true } });
      }
      refreshSidebar();
      showComposerNotification('success', sb.taskArchivedSuccess, undefined, { duration: 2500 });
    } catch {
      showComposerNotification('warning', sb.taskArchiveFailed, undefined, { duration: 3500 });
    }
  }, [navigate, refreshSidebar, sb.taskArchivedSuccess, sb.taskArchiveFailed]);

  const runUnarchive = useCallback(async (key: string) => {
    try {
      await unarchiveSession(key);
      refreshSidebar();
      showComposerNotification('success', sb.taskUnarchivedSuccess, undefined, { duration: 2500 });
    } catch {
      showComposerNotification('warning', sb.taskUnarchiveFailed, undefined, { duration: 3500 });
    }
  }, [refreshSidebar, sb.taskUnarchivedSuccess, sb.taskUnarchiveFailed]);

  const runDelete = async (key: string) => {
    try {
      await deleteSessionOptimistically(key);
    } catch {
      showComposerNotification('warning', sess.deleteError);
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
      refreshSidebar();
      window.dispatchEvent(new CustomEvent('project-updated', { detail: { id: project.id } }));
      const projectBasePath = `/projects/${encodeURIComponent(project.id)}`;
      if (pathname === projectBasePath || pathname.startsWith(`${projectBasePath}/`)) {
        navigate('/projects');
      }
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
      refreshSidebar();
      window.dispatchEvent(new CustomEvent('project-updated', { detail: { id: projectId } }));
      const projectBasePath = `/projects/${encodeURIComponent(projectId)}`;
      if (pathname === projectBasePath || pathname.startsWith(`${projectBasePath}/`)) {
        navigate('/projects');
      }
    } catch (err) {
      showComposerNotification(
        'warning',
        formatProjectDeleteError(err, m.projectDetailPage.settings),
        undefined,
        { duration: 4000 },
      );
    }
  };

  const toggleProjectCollapsed = useCallback((projectId: string) => {
    const currentlyCollapsed = resolvedCollapsedProjectIds.has(projectId);
    if (!currentlyCollapsed) releaseSessionLists(`project:${projectId}`);
    updateProjectCollapseState((current) => {
      const collapsed = new Set(current.collapsed);
      const expanded = new Set(current.expanded);
      if (currentlyCollapsed) {
        collapsed.delete(projectId);
        expanded.add(projectId);
      } else {
        expanded.delete(projectId);
        collapsed.add(projectId);
      }
      return { collapsed, expanded };
    });
  }, [releaseSessionLists, resolvedCollapsedProjectIds, updateProjectCollapseState]);

  const toggleAllProjectsCollapsed = useCallback(() => {
    if (allProjectsCollapsed) {
      updateProjectCollapseState(() => ({
        collapsed: new Set(),
        expanded: new Set(projectGroups.map((group) => group.project.id)),
      }));
      return;
    }
    for (const group of projectGroups) releaseSessionLists(`project:${group.project.id}`);
    updateProjectCollapseState(() => ({
      collapsed: new Set(projectGroups.map((group) => group.project.id)),
      expanded: new Set(),
    }));
  }, [allProjectsCollapsed, projectGroups, releaseSessionLists, updateProjectCollapseState]);

  const toggleInboxCollapsed = () => {
    if (!inboxCollapsed) releaseSessionLists('inbox');
    setInboxCollapsed(!inboxCollapsed);
  };

  const createProjectChat = useCallback((project: Project) => {
    navigateToNewChat(navigate, newChatHrefForProject(project.id), {
      state: { forceNewChat: true, agentId: project.defaultAgentId ?? defaultAgentId },
    }, onNavigate);
  }, [defaultAgentId, navigate, onNavigate]);

  const createProjectCodingAgent = useProjectCreateCodingAgent({
    open: createProjectOpen,
    workspaceRoot: createProjectWorkspace,
  });

  const submitCreateProject = useCallback(async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const name = createProjectName.trim();
    const workspaceRoot = createProjectWorkspace.trim();
    const effectiveName = name || directoryName(workspaceRoot);
    if (!effectiveName || creatingProject) return;

    setCreatingProject(true);
    setCreateProjectError(null);
    try {
      const project = await createProject({
        ...(name ? { name } : {}),
        ...(workspaceRoot ? { workspaceRoot } : {}),
        ...(createProjectCodingAgent.effectiveAgentId ? { defaultAgentId: createProjectCodingAgent.effectiveAgentId } : {}),
      });
      setCreateProjectName('');
      setCreateProjectWorkspace('');
      createProjectCodingAgent.resetSelectedAgentId();
      setCreateProjectOpen(false);
      refreshSidebar();
      window.dispatchEvent(new CustomEvent('project-updated', { detail: { id: project.id } }));
    } catch (cause) {
      setCreateProjectError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setCreatingProject(false);
    }
  }, [createProjectCodingAgent, createProjectName, createProjectWorkspace, creatingProject, refreshSidebar]);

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
    onRequestArchive: runArchive,
    onRequestUnarchive: runUnarchive,
    onRequestDelete: setDeleteKey,
    sb,
    sess,
    clipboard: m.clipboard,
    defaultUnnamedTitle: m.chat.newSession,
  };

  const changeSortMode = useCallback((next: SidebarSortMode) => {
    if (sortMode === next) return;
    releaseSessionLists();
    setSortMode(next);
    writeSidebarSortMode(next);
  }, [releaseSessionLists, sortMode]);

  const changeSidebarFilter = useCallback((next: SidebarSessionFilter) => {
    if (sidebarFilter === next) return;
    releaseSessionLists();
    setShowAllLoadedOlder(false);
    if (scrollRegionRef.current) scrollRegionRef.current.scrollTop = 0;
    previousScrollTop.current = 0;
    setSidebarFilter(next);
    writeSidebarFilter(next);
  }, [releaseSessionLists, sidebarFilter]);

  const changeView = (next: SessionView) => {
    if (next === view) return;
    resetPaginatedWindowOnLeave(view);
    if (view === 'recent') setShowAllLoadedOlder(false);
    if (view === 'projects') releaseSessionLists();
    if (scrollRegionRef.current) scrollRegionRef.current.scrollTop = 0;
    previousScrollTop.current = 0;
    setView(next);
    if (next === 'projects' && !data && projectsError) {
      void mutateProjects();
    }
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
      expandProject(projectId);
    } else if (active) {
      setInboxCollapsed(false);
    }
  };

  const projectIds = useMemo(() => projectGroups.map(group => group.project.id), [projectGroups]);
  const [chats, system] = useMemo(() => {
    const chats: SessionMetadata[] = [];
    const system: SessionMetadata[] = [];
    for (const session of inboxItems) {
      (resolveSessionIdentity(session).source === 'system' ? system : chats).push(session);
    }
    return [chats, system];
  }, [inboxItems]);
  const renderRecentRows = (sessions: SessionMetadata[]) => (
    <div className="flex flex-col gap-0.5">
      <SidebarSessionRows sessions={sessions}>{(session) => (
        <SidebarTaskRow
          key={session.key}
          session={session}
          contextLabel={session.projectId ? projectNames.get(session.projectId) : undefined}
          isActive={activeConversationId === session.key}
          {...sessionRowProps}
        />
      )}</SidebarSessionRows>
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
      <div className="app-sidebar-nav-scroll min-h-0 flex-1 overflow-y-auto overscroll-y-contain pb-9">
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

  const hasPinned = pinnedSessions.length > 0;
  const displayOptionsControl = (
    <SidebarDisplayOptionsMenu
      view={view}
      onChangeView={changeView}
      sortMode={sortMode}
      onChangeSortMode={changeSortMode}
      sidebarFilter={sidebarFilter}
      onChangeSidebarFilter={changeSidebarFilter}
      archivedOnly={archivedOnly}
      onChangeArchivedOnly={(next) => {
        setArchivedOnly(next);
        if (scrollRegionRef.current) scrollRegionRef.current.scrollTop = 0;
        previousScrollTop.current = 0;
      }}
      canToggleCollapseAll={projectGroups.length > 1}
      allProjectsCollapsed={allProjectsCollapsed}
      onToggleAllProjectsCollapsed={toggleAllProjectsCollapsed}
      sb={sb}
    />
  );

  const activeFilterLabel = sidebarFilter === 'chat'
    ? sb.displayOptionsFilterChat
    : sidebarFilter === 'automation'
      ? sb.displayOptionsFilterAutomation
      : sidebarFilter === 'channel' ? sb.displayOptionsFilterChannel : null;
  const activeFilterBanner = activeFilterLabel ? (
    <div className="mb-1.5 flex items-center justify-between gap-2 px-4">
      <span className="inline-flex min-w-0 items-center gap-1 rounded-full bg-accent-soft px-2 py-0.5 text-[11px] font-medium text-accent-fg">
        <span className="truncate">{`${sb.displayOptionsFilterBy}: ${activeFilterLabel}`}</span>
        <button
          type="button"
          className="flex size-3.5 shrink-0 items-center justify-center rounded-full hover:bg-accent/15 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
          aria-label={sb.displayOptionsFilterClear}
          title={sb.displayOptionsFilterClear}
          onClick={() => changeSidebarFilter('all')}
        >
          <X className="size-2.5" strokeWidth={2.25} aria-hidden />
        </button>
      </span>
    </div>
  ) : null;

  const createProjectButton = (
    <button
      type="button"
      className="flex size-6 shrink-0 items-center justify-center rounded-md text-fg-subtle transition-colors hover:bg-surface-hover hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-1 focus-visible:ring-offset-surface-base"
      aria-label={projectsText.createTitle}
      title={projectsText.createTitle}
      onClick={() => setCreateProjectOpen(true)}
    >
      <FolderPlus className="size-3.5" strokeWidth={1.75} aria-hidden />
    </button>
  );

  return (
    <TaskGroupsContext value={taskGroups}>
      <SidebarAgentsContext value={sidebarAgentsCtx}>
        <SidebarDragContext value={sidebarDragCtx}>
          <div className="flex min-h-0 flex-1 flex-col">
          <div
            ref={scrollRegionRef}
            className="app-sidebar-nav-scroll min-h-0 flex-1 overflow-y-auto overscroll-y-contain pb-9"
            onScroll={onScroll}
          >
            {scrollHeader}
            <div className="[contain:layout_style]">
              {activeFilterBanner}
            {archivedOnly ? (
              <div className="px-2">
                <div className="flex items-center justify-between gap-1 px-2 pb-1">
                  <h2 className={sidebarSectionLabelClass}>{sb.archivedHeading}</h2>
                  {displayOptionsControl}
                </div>
                {archivedLoadingFirst ? (
                  <SidebarTaskListSkeleton />
                ) : archivedItems.length === 0 ? (
                  <p className="px-2 py-3 text-[0.8125rem] text-fg-muted">{sb.archivedEmpty}</p>
                ) : (
                  <div className="flex flex-col gap-0.5">
                    {renderRecentRows(archivedItems)}
                    {archivedLoadingMore ? (
                      <SidebarSessionSkeletonRow />
                    ) : archivedHasMore ? (
                      <button
                        type="button"
                        className="min-h-7 w-full rounded-lg px-2 text-left text-xs font-medium text-fg-subtle hover:bg-surface-hover hover:text-fg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                        data-sidebar-load-more=""
                        onClick={loadMoreArchived}
                      >
                        {sb.timelineViewMore}
                      </button>
                    ) : null}
                  </div>
                )}
              </div>
            ) : (
              <>
                <div className="px-2">
                  <SidebarPinnedSection
                    sessions={pinnedSessions}
                    projectNames={projectNames}
                    activeConversationId={activeConversationId}
                    headerAction={displayOptionsControl}
                    {...sessionRowProps}
                    onReorder={reorderSidebar}
                  />
                </div>
                {view === 'recent' ? (
                  <div>
                    {!hasPinned ? (
                      <div className="flex items-center justify-between gap-1 px-4 pb-1">
                        <h2 className={sidebarSectionLabelClass}>{sb.sessionViewRecent}</h2>
                        {displayOptionsControl}
                      </div>
                    ) : null}
                    <div className="flex flex-col gap-2.5 px-2">
                      {!recentPages && !recentError ? <SidebarTaskListSkeleton /> : null}
                      {!pendingRecentPage ? recentLoadError : null}
                      {recentPages && !recentError && !recentItems.length && !pinnedSessions.length && !recentHasMore
                        ? <p className="px-2 py-3 text-[0.8125rem] text-fg-muted">{sidebarFilter === 'all' ? sb.taskListEmpty : sb.sessionFilters.empty}</p>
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
                                className="min-h-7 w-full rounded-lg px-2 text-left text-xs font-medium text-fg-subtle hover:bg-surface-hover hover:text-fg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-50"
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
                    <div className="flex items-center justify-between gap-1 px-4 pb-1">
                      <h2 className={sidebarSectionLabelClass}>{sb.sessionViewProjects}</h2>
                      <div className="flex items-center gap-0.5">
                        {createProjectButton}
                        {!hasPinned ? displayOptionsControl : null}
                      </div>
                    </div>
                    {loadingFirst ? (
                      <SidebarTaskListSkeleton />
                    ) : projectsError && !data ? (
                      <div role="alert" className="space-y-2 px-4 py-2 text-xs text-fg-muted">
                        <p>{sb.sessionFilters.error}</p>
                        <Button variant="secondary" onClick={() => void mutateProjects()}>{sb.sessionFilters.retry}</Button>
                      </div>
                    ) : hasGroupedItems ? (
                      <div className="flex flex-col px-2">
                        {projectGroups.length > 0 ? (
                          <div className="pb-1">
                            {projectGroups.map((group) => (
                              <SidebarProjectSection
                                key={group.project.id}
                                group={group}
                                isExpanded={Boolean(expandedSessionLists[`project:${group.project.id}`])}
                                isCollapsed={resolvedCollapsedProjectIds.has(group.project.id)}
                                activeConversationId={activeConversationId}
                                onLoadMore={() => void loadSessionList(`project:${group.project.id}`)}
                                onCollapse={() => releaseSessionLists(`project:${group.project.id}`)}
                                onToggleCollapsed={toggleProjectCollapsed}
                                onCreateProjectChat={(project) => void createProjectChat(project)}
                                onToggleProjectPin={(project) => void toggleProjectPin(project)}
                                onRequestProjectRename={openProjectRename}
                                onArchiveProject={(project) => void runProjectArchive(project)}
                                onRequestProjectRemove={(project) => setRemoveProjectId(project.id)}
                                onNavigate={onNavigate}
                                onRequestRename={openRename}
                                onRequestMoveToProject={openMoveToProject}
                                onRequestArchive={runArchive}
                                onRequestDelete={setDeleteKey}
                                sb={sb}
                                sess={sess}
                                clipboard={m.clipboard}
                                defaultUnnamedTitle={m.chat.newSession}
                                excludedConversationIds={pinnedConversationIds}
                                projectSort={{
                                  containerId: 'projects',
                                  itemId: group.project.id,
                                  itemIds: projectIds,
                                  onReorder: reorderSidebar,
                                }}
                                onReorder={reorderSidebar}
                                onMoveSessionToProject={handleDropMoveSessionToProject}
                              />
                            ))}
                          </div>
                        ) : null}

                        <SidebarInboxSection
                          sessions={chats}
                          hasMore={inboxHasMore}
                          loadingMore={loadingInboxMore}
                          isCollapsed={inboxCollapsed}
                          hasProjectsAbove={projectGroups.length > 0}
                          onToggleCollapsed={toggleInboxCollapsed}
                          onCreateChat={() => {
                            navigateToNewChat(navigate, '/chat/new?projectScope=none', { state: { forceNewChat: true } }, onNavigate);
                          }}
                          isExpanded={Boolean(expandedSessionLists.inbox)}
                          onLoadMore={() => void loadSessionList('inbox')}
                          onCollapse={() => releaseSessionLists('inbox')}
                          activeConversationId={activeConversationId}
                          onNavigate={onNavigate}
                          onRequestRename={openRename}
                          onRequestMoveToProject={openMoveToProject}
                          onRequestArchive={runArchive}
                          onRequestDelete={setDeleteKey}
                          sb={sb}
                          sess={sess}
                          clipboard={m.clipboard}
                          defaultUnnamedTitle={m.chat.newSession}
                          excludedConversationIds={pinnedConversationIds}
                          onReorder={reorderSidebar}
                        />
                        {system.length > 0 ? (
                          <details
                            className="mt-3"
                            open={system.some((session) => session.key === activeConversationId)}
                          >
                            <summary className="cursor-pointer px-2 py-1.5 text-xs font-medium text-fg-subtle">
                              {language === 'zh' ? '系统活动' : 'System activity'}
                            </summary>
                            <SidebarInboxSection
                              sessions={system}
                              hasMore={false}
                              loadingMore={loadingInboxMore}
                              isCollapsed={false}
                              onToggleCollapsed={() => undefined}
                              onCreateChat={() => {
                                navigateToNewChat(navigate, '/chat/new?projectScope=none', { state: { forceNewChat: true } }, onNavigate);
                              }}
                              activeConversationId={activeConversationId}
                              onNavigate={onNavigate}
                              onRequestRename={openRename}
                              onRequestArchive={runArchive}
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
                          {sidebarFilter === 'all' ? sb.taskListEmpty : sb.sessionFilters.empty}
                        </p>
                      </div>
                    )}

                    {loadingMore ? (
                      <SidebarSessionSkeletonRow />
                    ) : hasMorePages ? (
                      <button
                        type="button"
                        className="mx-4 rounded-lg px-2 py-1.5 text-xs font-medium text-fg-subtle hover:bg-surface-hover hover:text-fg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                        data-sidebar-projects-more=""
                        onClick={() => setViewPageCount('projects', (data?.length ?? 0) + 1)}
                      >
                        {sb.sessionFilters.more}
                      </button>
                    ) : null}
                  </div>
                )}
              </>
            )}
            </div>
          </div>

          <SidebarTaskListDialogs
            createProjectOpen={createProjectOpen}
            creatingProject={creatingProject}
            createProjectName={createProjectName}
            createProjectWorkspace={createProjectWorkspace}
            createProjectError={createProjectError}
            onCreateProjectOpenChange={(open) => {
              if (creatingProject) return;
              setCreateProjectOpen(open);
              if (!open) setCreateProjectError(null);
            }}
            onCreateProjectNameChange={setCreateProjectName}
            onSubmitCreateProject={(event) => void submitCreateProject(event)}
            createProjectCodingAgent={createProjectCodingAgent}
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
});
