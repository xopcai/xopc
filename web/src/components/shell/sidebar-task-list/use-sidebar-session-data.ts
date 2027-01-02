import { matchesSidebarSessionFilter, resolveSessionIdentity, type SidebarSessionFilter, type SidebarTaskGroup } from '@xopcai/gateway-contract';
import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from 'react';
import useSWR, { useSWRConfig } from 'swr';
import useSWRInfinite from 'swr/infinite';

import { shouldRefreshSidebarForTranscriptUpdate } from '@/components/shell/sidebar-session-refresh';
import { createSessionRefresh } from '@/features/chat/session/session-refresh';
import { showComposerNotification } from '@/features/chat/composer/composer-notifications';
import {
  fetchSidebarChatList,
  listSessions,
  saveSidebarLayout,
} from '@/features/sessions/session-api';
import { useSessionDeletions } from '@/features/sessions/session-deletions';
import { allProjectOptions } from '@/features/sessions/session-filter-projects';
import type { SessionMetadata } from '@/features/sessions/session.types';

import {
  groupRecentSessions,
  isSidebarConversation,
  MORE_ROWS,
  OLDER_SESSION_PREVIEW_LIMIT,
  orderSidebarItems,
  PAGE_SIZE,
  PROJECT_EXPAND_STEP,
  PROJECT_LIMIT,
  PROJECT_PREVIEW_LIMIT,
  type ProjectSidebarGroup,
  type SessionView,
  sessionUpdatedAtMs,
  SIDEBAR_STALE_DAYS,
  type SidebarSessionPage,
  type SidebarSortMode,
} from './sidebar-task-list-shared';

// Keep the first viewport cheap, then fetch enough rows to scroll through
// without stopping for a request every few frames.
function pageRange(page: number) {
  return page < 2
    ? { offset: page * PAGE_SIZE, limit: PAGE_SIZE }
    : { offset: 2 * PAGE_SIZE + (page - 2) * MORE_ROWS, limit: MORE_ROWS };
}

function isRecentSession(session: SessionMetadata, filter: SidebarSessionFilter) {
  const { source } = resolveSessionIdentity(session);
  return source !== 'system' && matchesSidebarSessionFilter(session, filter);
}

const EMPTY_GROUPS: Record<string, SidebarTaskGroup> = {};

type ExpandedList = {
  page?: SidebarSessionPage;
  pending: boolean;
  revalidate?: () => void;
};

export function useSidebarSessionData({
  gateway,
  token,
  language,
  view,
  sortMode,
  sidebarFilter,
  archivedOnly,
  activeConversationId,
  showAllLoadedOlder,
  sessionFilterErrorText,
}: {
  gateway: string;
  token: string | undefined;
  language: string;
  view: SessionView;
  sortMode: SidebarSortMode;
  sidebarFilter: SidebarSessionFilter;
  archivedOnly: boolean;
  activeConversationId: string | undefined;
  showAllLoadedOlder: boolean;
  sessionFilterErrorText: string;
}) {
  const sidebarUpdatedAfter = useMemo(
    () => Date.now() - SIDEBAR_STALE_DAYS * 24 * 60 * 60 * 1000,
    [],
  );

  const deletions = useSessionDeletions();
  const includedConversationId = useRef(activeConversationId);
  const [expandedSessionLists, setExpandedSessionLists] = useState<Record<string, SidebarSessionPage>>({});
  const [loadingSessionLists, setLoadingSessionLists] = useState<Set<string>>(() => new Set());
  const sessionListScopes = useRef(new Map<string, ExpandedList>());
  const pageWindows = useRef({ recent: { size: Infinity }, projects: { size: Infinity } });
  const { mutate: mutateCache } = useSWRConfig();
  const [pendingOrders, setPendingOrders] = useState<Record<string, string[]>>({});
  const reorderBusyRef = useRef(new Set<string>());

  const fetchSidebarPage = useCallback(async <T,>(
    targetView: SessionView,
    pageIndex: number,
    fetchPage: () => Promise<T>,
  ): Promise<T> => {
    if (pageIndex === 0) return fetchPage();

    const pageWindow = pageWindows.current[targetView];
    if (pageIndex >= pageWindow.size) throw new DOMException('Sidebar pagination reset', 'AbortError');
    const page = await fetchPage();
    // SWR caches individual pages even if its combined response has been superseded.
    if (pageWindow !== pageWindows.current[targetView]) throw new DOMException('Sidebar pagination reset', 'AbortError');
    return page;
  }, []);

  const {
    data,
    error: projectsError,
    size,
    setSize,
    isValidating,
    mutate,
  } = useSWRInfinite<Awaited<ReturnType<typeof fetchSidebarChatList>>>(
    (pageIndex, previousPageData) => {
      if (!token) return null;
      if (previousPageData && !previousPageData.projects.hasMore) return null;
      return ['sidebar-chat-list', gateway, token, sidebarFilter, pageIndex] as const;
    },
    async ([, , , filter, pageIndex]: readonly [
      'sidebar-chat-list',
      string,
      string,
      SidebarSessionFilter,
      number,
    ]) => {
      return fetchSidebarPage('projects', pageIndex, () => fetchSidebarChatList({
        projectLimit: PROJECT_LIMIT,
        projectOffset: pageIndex * PROJECT_LIMIT,
        sessionPreviewLimit: PROJECT_PREVIEW_LIMIT,
        inboxLimit: pageIndex === 0 ? PAGE_SIZE : 1,
        inboxOffset: 0,
        staleDays: SIDEBAR_STALE_DAYS,
        includeConversationId: includedConversationId.current,
        sidebarFilter: filter,
      }));
    },
    { revalidateOnFocus: false, revalidateFirstPage: false },
  );

  const {
    data: recentPages,
    error: recentError,
    size: recentSize,
    setSize: setRecentSize,
    isValidating: validatingRecent,
    mutate: mutateRecent,
  } = useSWRInfinite<Awaited<ReturnType<typeof listSessions>>>(
    (page, previous) => (!token || (previous && !previous.hasMore)
      ? null
      : (['sidebar-recent-sessions', gateway, token, sidebarFilter, page] as const)),
    ([, , , filter, page]: readonly ['sidebar-recent-sessions', string, string, SidebarSessionFilter, number]) => fetchSidebarPage('recent', page, () => listSessions({
      ...pageRange(page),
      sidebarOrder: 'recent',
      excludeArchived: true,
      rootConversationsOnly: true,
      sidebarFilter: filter,
    })),
    { revalidateOnFocus: false, revalidateFirstPage: false },
  );

  const {
    data: archivedPages,
    size: archivedSize,
    setSize: setArchivedSize,
    isValidating: validatingArchived,
    mutate: mutateArchived,
  } = useSWRInfinite<Awaited<ReturnType<typeof listSessions>>>(
    (page, previous) => (!token || !archivedOnly || (previous && !previous.hasMore)
      ? null
      : (['sidebar-archived-sessions', gateway, token, sidebarFilter, page] as const)),
    ([, , , filter, page]: readonly ['sidebar-archived-sessions', string, string, SidebarSessionFilter, number]) => listSessions({
      status: 'archived',
      ...pageRange(page),
      sidebarOrder: 'recent',
      rootConversationsOnly: true,
      sidebarFilter: filter,
    }),
    { revalidateOnFocus: false, revalidateFirstPage: false },
  );

  const archivedItems = useMemo(() => {
    const sessions = new Map<string, SessionMetadata>();
    for (const page of archivedPages ?? []) {
      for (const session of page.items) {
        if (!deletions.has(session.key) && !sessions.has(session.key) && isRecentSession(session, sidebarFilter)) {
          sessions.set(session.key, session);
        }
      }
    }
    return [...sessions.values()].sort((a, b) => sessionUpdatedAtMs(b) - sessionUpdatedAtMs(a));
  }, [archivedPages, deletions, sidebarFilter]);
  const archivedLoadingFirst = Boolean(token && archivedOnly && !archivedPages && validatingArchived);
  const archivedHasMore = archivedPages?.at(-1)?.hasMore ?? false;
  const archivedLoadingMore = Boolean(validatingArchived && archivedPages && archivedSize > archivedPages.length);
  const loadMoreArchived = useCallback(() => {
    if (archivedHasMore && !validatingArchived) void setArchivedSize(archivedSize + 1);
  }, [archivedHasMore, archivedSize, setArchivedSize, validatingArchived]);

  const recentItems = useMemo(() => {
    const sessions = new Map<string, SessionMetadata>();
    for (const page of recentPages ?? []) {
      for (const session of page.items) {
        if (!deletions.has(session.key) && !sessions.has(session.key) && session.status !== 'archived'
          && isRecentSession(session, sidebarFilter)) {
          sessions.set(session.key, session);
        }
      }
    }
    return [...sessions.values()].sort((a, b) => sessionUpdatedAtMs(b) - sessionUpdatedAtMs(a));
  }, [deletions, recentPages, sidebarFilter]);

  const projectGroups = useMemo(() => {
    const pages = data ?? [];
    const groups: ProjectSidebarGroup[] = [];
    const seenProjects = new Set<string>();
    for (const p of pages) {
      for (const entry of p.projects.items) {
        if (seenProjects.has(entry.project.id)) continue;
        seenProjects.add(entry.project.id);
        const containerId = `project:${entry.project.id}`;
        const expanded = expandedSessionLists[containerId];
        const sessions = expanded?.items ?? entry.sessions;
        const rawSessions = sessions.filter((row) => !deletions.has(row.key) && isSidebarConversation(row, sidebarFilter));
        if ((sidebarFilter === 'automation' || sidebarFilter === 'channel') && rawSessions.length === 0 && !(expanded?.hasMore ?? entry.sessionHasMore)) {
          continue;
        }
        const removedCount = sessions.filter((row) => deletions.has(row.key)).length;
        const orderedSessions = sortMode === 'recent'
          ? [...rawSessions].sort((a, b) => sessionUpdatedAtMs(b) - sessionUpdatedAtMs(a))
          : orderSidebarItems(
              rawSessions,
              pendingOrders[containerId] ?? p.layouts[containerId]?.itemIds,
              (session) => session.key,
            );
        groups.push({
          project: entry.project,
          sessions: orderedSessions,
          sessionTotal: Math.max((expanded?.total ?? entry.sessionTotal ?? sessions.length) - removedCount, rawSessions.length),
          sessionHasMore: expanded?.hasMore ?? entry.sessionHasMore,
          sessionLoading: loadingSessionLists.has(containerId),
        });
      }
    }
    if (sortMode === 'recent') {
      const latestActivity = (group: ProjectSidebarGroup): number => {
        let best = 0;
        for (const s of group.sessions) {
          const ts = sessionUpdatedAtMs(s);
          if (ts > best) best = ts;
        }
        const projectTs = group.project.updatedAt ? new Date(group.project.updatedAt).getTime() : 0;
        return Math.max(best, Number.isFinite(projectTs) ? projectTs : 0);
      };
      return [...groups].sort((a, b) => {
        const aPinned = Boolean(a.project.pinnedAt);
        const bPinned = Boolean(b.project.pinnedAt);
        if (aPinned !== bPinned) return aPinned ? -1 : 1;
        return latestActivity(b) - latestActivity(a);
      });
    }
    return orderSidebarItems(groups, pendingOrders.projects, (group) => group.project.id);
  }, [data, deletions, expandedSessionLists, loadingSessionLists, pendingOrders, sidebarFilter, sortMode]);

  const taskGroups = useMemo((): Record<string, SidebarTaskGroup> => {
    const groups: Record<string, SidebarTaskGroup> = {};
    for (const page of recentPages ?? []) Object.assign(groups, page.childrenByConversationId);
    for (const page of data ?? []) Object.assign(groups, page.childrenByConversationId);
    for (const page of Object.values(expandedSessionLists)) Object.assign(groups, page.childrenByConversationId);
    // Avoid invalidating every row's context when paging through ordinary chats.
    return Object.values(groups).some(group => group.items.length) ? groups : EMPTY_GROUPS;
  }, [data, expandedSessionLists, recentPages]);

  const firstInbox = data?.[0]?.inbox;
  const expandedInbox = expandedSessionLists.inbox;
  const inboxItems = useMemo(() => {
    const out = (expandedInbox?.items ?? firstInbox?.items ?? []).filter(
      (row) => !deletions.has(row.key) && isSidebarConversation(row, sidebarFilter),
    );
    out.sort((a, b) => sessionUpdatedAtMs(b) - sessionUpdatedAtMs(a));
    if (sortMode === 'recent') return out;
    return orderSidebarItems(
      out,
      pendingOrders.inbox ?? data?.[0]?.layouts.inbox?.itemIds,
      (session) => session.key,
    );
  }, [data, deletions, expandedInbox, firstInbox?.items, pendingOrders.inbox, sidebarFilter, sortMode]);
  const inboxHasMore = expandedInbox?.hasMore ?? firstInbox?.hasMore ?? false;
  const loadingInboxMore = loadingSessionLists.has('inbox');

  const items = useMemo(() => {
    const out: SessionMetadata[] = [];
    const seen = new Set<string>();
    for (const group of projectGroups) {
      for (const session of group.sessions) {
        if (seen.has(session.key)) continue;
        seen.add(session.key);
        out.push(session);
      }
    }
    for (const session of inboxItems) {
      if (seen.has(session.key)) continue;
      seen.add(session.key);
      out.push(session);
    }
    return out;
  }, [inboxItems, projectGroups]);

  const visibleConversationIds = useMemo(
    () => new Set([...items, ...recentItems].map((session) => session.key)),
    [items, recentItems],
  );

  const hasGroupedItems = projectGroups.length > 0 || inboxItems.length > 0 || inboxHasMore;

  const pinnedSessions = useMemo(
    () => orderSidebarItems((data?.[0]?.pinned ?? []).filter((row) => !deletions.has(row.key) && isSidebarConversation(row, sidebarFilter)), pendingOrders.pinned, (session) => session.key),
    [data, deletions, pendingOrders.pinned, sidebarFilter],
  );
  const pinnedConversationIds = useMemo(
    () => new Set(pinnedSessions.map((session) => session.key)),
    [pinnedSessions],
  );

  const loadedProjectNames = useMemo(
    () => new Map(projectGroups.map(({ project }) => [project.id, project.name])),
    [projectGroups],
  );
  const needsProjectNames = useMemo(() => [recentItems, pinnedSessions, archivedItems].some(rows =>
    rows.some(({ projectId }) => projectId && !loadedProjectNames.has(projectId))),
  [recentItems, pinnedSessions, archivedItems, loadedProjectNames]);
  const [chatListSettledOnce, setChatListSettledOnce] = useState(false);
  useEffect(() => {
    if (!token) {
      setChatListSettledOnce(false);
      return;
    }
    if (data || projectsError || !isValidating) {
      setChatListSettledOnce(true);
    }
  }, [data, isValidating, projectsError, token]);
  const canFetchProjectNames = chatListSettledOnce || Boolean(data || projectsError || !isValidating);
  const { data: projectOptions, mutate: mutateProjectOptions } = useSWR(
    token && canFetchProjectNames && needsProjectNames ? ['sidebar-project-names', gateway, token] : null,
    allProjectOptions,
    { revalidateOnFocus: false, keepPreviousData: true },
  );
  const projectNames = useMemo(
    () => new Map([...(projectOptions?.map((project) => [project.id, project.name] as const) ?? []), ...loadedProjectNames]),
    [loadedProjectNames, projectOptions],
  );

  const recentGroups = useMemo(() => groupRecentSessions(recentItems.filter(
    (session) => session.status !== 'pinned' && !pinnedConversationIds.has(session.key),
  )), [recentItems, pinnedConversationIds]);
  const activeOlderIndex = recentGroups.older.findIndex((session) => session.key === activeConversationId);
  const visibleOlder = showAllLoadedOlder
    ? recentGroups.older
    : recentGroups.older.slice(0, Math.max(OLDER_SESSION_PREVIEW_LIMIT, activeOlderIndex + 1));

  const loadingMore = Boolean(isValidating && data && size > data.length);
  const lastPage = data?.[data.length - 1];
  const hasMorePages = lastPage?.projects.hasMore ?? false;
  const loadingFirst = Boolean(token && !data && (isValidating || !projectsError));

  const setViewPageCount = useCallback((targetView: SessionView, pageCount: number) => {
    pageWindows.current[targetView].size = pageCount;
    void (targetView === 'recent' ? setRecentSize : setSize)(pageCount);
  }, [setRecentSize, setSize]);

  const resetPaginatedWindowOnLeave = useCallback((leavingView: SessionView) => {
    pageWindows.current[leavingView] = { size: 1 };
    setViewPageCount(leavingView, 1);
    const pageKey = leavingView === 'recent' ? 'sidebar-recent-sessions' : 'sidebar-chat-list';
    void mutateCache(
      (key) => Array.isArray(key) && key[0] === pageKey && key[1] === gateway && key[2] === token && key[3] === sidebarFilter && key.at(-1) > 0,
      undefined,
      { revalidate: false },
    );
  }, [gateway, mutateCache, setViewPageCount, sidebarFilter, token]);

  const releaseSessionLists = useCallback((containerId?: string) => {
    if (containerId === undefined) {
      sessionListScopes.current.clear();
      setExpandedSessionLists({});
      setLoadingSessionLists(new Set());
      return;
    }
    sessionListScopes.current.delete(containerId);
    setExpandedSessionLists((current) => {
      if (!current[containerId]) return current;
      const next = { ...current };
      delete next[containerId];
      return next;
    });
    setLoadingSessionLists((current) => {
      if (!current.has(containerId)) return current;
      const next = new Set(current);
      next.delete(containerId);
      return next;
    });
  }, []);

  const loadSessionList = useCallback(async function loadSessionList(containerId: string, background = false) {
    const scope: ExpandedList = sessionListScopes.current.get(containerId) ?? { pending: false };
    if (scope.pending) {
      if (background) scope.revalidate = () => void loadSessionList(containerId, true);
      return;
    }

    const previous = scope.page;
    const loaded = previous ? previous.offset + previous.limit : 0;
    scope.pending = true;
    sessionListScopes.current.set(containerId, scope);
    if (!background) setLoadingSessionLists((current) => new Set(current).add(containerId));
    try {
      const result = await listSessions({
        ...(containerId === 'inbox' ? { unassigned: true } : { projectId: containerId.slice('project:'.length) }),
        sidebarOrder: sortMode,
        // Re-read the five preview rows once so a changed sort or new chat
        // cannot leave a gap between the preview and the first expansion.
        limit: previous ? (background ? loaded : PROJECT_EXPAND_STEP) : PROJECT_PREVIEW_LIMIT + PROJECT_EXPAND_STEP,
        offset: background ? 0 : loaded,
        updatedAfter: sidebarUpdatedAfter,
        includePinned: containerId === 'inbox',
        includeConversationId: activeConversationId,
        rootConversationsOnly: true,
        sidebarFilter,
      });
      if (sessionListScopes.current.get(containerId) !== scope) return;
      // A new conversation can shift offsets between requests. Preserve the
      // original position and never mount the same conversation twice.
      const page = !previous || background ? result : {
        ...result,
        items: [...new Map([...previous.items, ...result.items].map(row => [row.key, row])).values()],
        childrenByConversationId: { ...previous.childrenByConversationId, ...result.childrenByConversationId },
      };
      scope.page = page;
      setExpandedSessionLists((current) => ({ ...current, [containerId]: page }));
    } catch {
      if (!background && sessionListScopes.current.get(containerId) === scope) {
        showComposerNotification('warning', sessionFilterErrorText);
      }
    } finally {
      if (sessionListScopes.current.get(containerId) === scope) {
        scope.pending = false;
        if (!scope.page) sessionListScopes.current.delete(containerId);
        if (!background) {
          setLoadingSessionLists((current) => {
            const next = new Set(current);
            next.delete(containerId);
            return next;
          });
        }
        const revalidate = scope.revalidate;
        scope.revalidate = undefined;
        revalidate?.();
      }
    }
  }, [activeConversationId, sessionFilterErrorText, sidebarFilter, sidebarUpdatedAfter, sortMode]);

  const revalidateExpandedSessionLists = useCallback(() => {
    // Keep expanded rows mounted while their data is refreshed.
    for (const containerId of sessionListScopes.current.keys()) void loadSessionList(containerId, true);
  }, [loadSessionList]);

  const refreshSidebar = useCallback(() => {
    revalidateExpandedSessionLists();
    void mutate();
    void mutateRecent();
    if (archivedOnly) void mutateArchived();
  }, [archivedOnly, mutate, mutateArchived, mutateRecent, revalidateExpandedSessionLists]);

  const reorderSidebar = useCallback((containerId: string, itemIds: string[]) => {
    if (reorderBusyRef.current.has(containerId)) return;
    const expectedRevision = data?.find(page => page.layouts[containerId])?.layouts[containerId].revision ?? 0;
    setPendingOrders((current) => ({ ...current, [containerId]: itemIds }));
    reorderBusyRef.current.add(containerId);
    void (async () => {
      try {
        await saveSidebarLayout({ containerId, itemIds, expectedRevision });
        await mutate();
      } catch {
        showComposerNotification(
          'warning',
          language === 'zh' ? '未能保存侧栏顺序，已恢复原位置' : 'Could not save sidebar order; the previous order was restored',
          undefined,
          { duration: 3500 },
        );
      } finally {
        reorderBusyRef.current.delete(containerId);
        setPendingOrders((current) => {
          const next = { ...current };
          delete next[containerId];
          return next;
        });
      }
    })();
  }, [data, language, mutate]);

  // The visible set changes after each fetch. Preserve the throttle across those renders.
  const refreshOnUpdate = useEffectEvent(refreshSidebar);
  useEffect(() => {
    if (!token) return;
    const refresh = createSessionRefresh(() => refreshOnUpdate());
    window.addEventListener('session-updated', refresh.schedule);
    window.addEventListener('session-schedule-updated', refresh.schedule);
    return () => {
      refresh.cancel();
      window.removeEventListener('session-updated', refresh.schedule);
      window.removeEventListener('session-schedule-updated', refresh.schedule);
    };
  }, [token, gateway]);

  useEffect(() => {
    if (!token) return;
    const onSessionListRefresh = () => {
      refreshSidebar();
    };
    const onProjectUpdated = () => {
      refreshSidebar();
      void mutateProjectOptions();
    };
    const onRunCompleted = () => void mutateRecent();
    const onSessionTranscriptUpdated = (e: Event) => {
      if (shouldRefreshSidebarForTranscriptUpdate(
        (e as CustomEvent<unknown>).detail,
        visibleConversationIds,
      )) {
        refreshSidebar();
      }
    };
    window.addEventListener('session-deleted', onSessionListRefresh);
    window.addEventListener('session-created', onSessionListRefresh);
    window.addEventListener('project-updated', onProjectUpdated);
    window.addEventListener('task-updated', onSessionListRefresh);
    window.addEventListener('session-transcript-updated', onSessionTranscriptUpdated);
    window.addEventListener('run-completed', onRunCompleted);
    window.addEventListener('agent-run-ended', onRunCompleted);
    return () => {
      window.removeEventListener('session-deleted', onSessionListRefresh);
      window.removeEventListener('session-created', onSessionListRefresh);
      window.removeEventListener('project-updated', onProjectUpdated);
      window.removeEventListener('task-updated', onSessionListRefresh);
      window.removeEventListener('session-transcript-updated', onSessionTranscriptUpdated);
      window.removeEventListener('run-completed', onRunCompleted);
      window.removeEventListener('agent-run-ended', onRunCompleted);
    };
  }, [token, refreshSidebar, mutateProjectOptions, mutateRecent, visibleConversationIds]);

  useEffect(() => {
    if (view !== 'projects' || !token || !activeConversationId || !data) return;
    if (deletions.has(activeConversationId)) return;
    if (includedConversationId.current === activeConversationId) return;
    if (items.some((session) => session.key === activeConversationId)) return;
    includedConversationId.current = activeConversationId;
    void mutate();
    revalidateExpandedSessionLists();
  }, [activeConversationId, data, deletions, items, mutate, revalidateExpandedSessionLists, token, view]);

  const recentHasMore = recentPages?.at(-1)?.hasMore ?? false;
  const pendingRecentPage = Boolean(recentPages && recentSize > recentPages.length);
  // A busy account may have thousands of rows from just today. Do not
  // drain every page on mount looking for four older conversations.
  const needsOlderPreview = recentSize === 1 && recentGroups.older.length < OLDER_SESSION_PREVIEW_LIMIT
    && recentGroups.today.length + recentGroups.yesterday.length < PAGE_SIZE;
  const hasHiddenOlder = visibleOlder.length < recentGroups.older.length;
  const hasMoreOlder = hasHiddenOlder || (recentHasMore && !needsOlderPreview && !recentError);
  const canLoadRecentPage = recentHasMore && !recentError && !validatingRecent && !pendingRecentPage;

  useEffect(() => {
    if (!archivedOnly && view === 'recent' && needsOlderPreview && canLoadRecentPage) {
      setViewPageCount('recent', recentSize + 1);
    }
  }, [archivedOnly, canLoadRecentPage, needsOlderPreview, recentSize, setViewPageCount, view]);

  return {
    data,
    projectsError,
    mutateProjects: mutate,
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
  };
}
