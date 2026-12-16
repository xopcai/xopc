import { resolveSessionIdentity, type SidebarTaskGroup } from '@xopcai/gateway-contract';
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
  OLDER_SESSION_PREVIEW_LIMIT,
  orderSidebarItems,
  PAGE_SIZE,
  PROJECT_LIMIT,
  PROJECT_PREVIEW_LIMIT,
  type ProjectSidebarGroup,
  type SessionView,
  sessionUpdatedAtMs,
  SIDEBAR_STALE_DAYS,
  type SidebarSessionPage,
  type SidebarSortMode,
} from './sidebar-task-list-shared';

export function useSidebarSessionData({
  gateway,
  token,
  language,
  view,
  sortMode,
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
  const sessionListScopes = useRef(new Map<string, { revalidate?: () => void } | null>());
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

  const { data, size, setSize, isValidating, mutate } = useSWRInfinite<Awaited<ReturnType<typeof fetchSidebarChatList>>>(
    (pageIndex, previousPageData) => {
      if (!token) return null;
      if (previousPageData && !previousPageData.projects.hasMore) return null;
      return ['sidebar-chat-list', gateway, token, pageIndex] as const;
    },
    async ([, , , pageIndex]: readonly [
      'sidebar-chat-list',
      string,
      string,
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
      }));
    },
    { revalidateOnFocus: false },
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
      : (['sidebar-recent-sessions', gateway, token, page] as const)),
    ([, , , page]: readonly ['sidebar-recent-sessions', string, string, number]) => fetchSidebarPage('recent', page, () => listSessions({
      limit: PAGE_SIZE,
      offset: page * PAGE_SIZE,
      excludeArchived: true,
      rootConversationsOnly: true,
      excludeAutomationRuns: true,
    })),
    { revalidateOnFocus: false },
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
      : (['sidebar-archived-sessions', gateway, token, page] as const)),
    ([, , , page]: readonly ['sidebar-archived-sessions', string, string, number]) => listSessions({
      status: 'archived',
      limit: PAGE_SIZE,
      offset: page * PAGE_SIZE,
      rootConversationsOnly: true,
      excludeAutomationRuns: true,
    }),
    { revalidateOnFocus: false },
  );

  const archivedItems = useMemo(() => {
    const sessions = new Map<string, SessionMetadata>();
    for (const page of archivedPages ?? []) {
      for (const session of page.items) {
        if (!deletions.has(session.key) && !sessions.has(session.key) && isSidebarConversation(session) && resolveSessionIdentity(session).source !== 'system') {
          sessions.set(session.key, session);
        }
      }
    }
    return [...sessions.values()].sort((a, b) => sessionUpdatedAtMs(b) - sessionUpdatedAtMs(a));
  }, [archivedPages, deletions]);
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
          && isSidebarConversation(session) && resolveSessionIdentity(session).source !== 'system') {
          sessions.set(session.key, session);
        }
      }
    }
    return [...sessions.values()].sort((a, b) => sessionUpdatedAtMs(b) - sessionUpdatedAtMs(a));
  }, [deletions, recentPages]);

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
        const rawSessions = sessions.filter((row) => !deletions.has(row.key) && isSidebarConversation(row));
        const removedCount = sessions.filter((row) => deletions.has(row.key)).length;
        const orderedSessions = sortMode === 'recent'
          ? [...rawSessions].sort((a, b) => sessionUpdatedAtMs(b) - sessionUpdatedAtMs(a))
          : orderSidebarItems(
              rawSessions,
              pendingOrders[containerId] ?? data?.[0]?.layouts[containerId]?.itemIds,
              (session) => session.key,
            );
        groups.push({
          project: entry.project,
          sessions: orderedSessions,
          sessionTotal: expanded ? rawSessions.length : Math.max((entry.sessionTotal ?? sessions.length) - removedCount, rawSessions.length),
          sessionHasMore: !expanded && entry.sessionHasMore,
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
  }, [data, deletions, expandedSessionLists, loadingSessionLists, pendingOrders, sortMode]);

  const taskGroups = useMemo((): Record<string, SidebarTaskGroup> => {
    const groups: Record<string, SidebarTaskGroup> = {};
    for (const page of recentPages ?? []) Object.assign(groups, page.childrenByConversationId);
    for (const page of data ?? []) Object.assign(groups, page.childrenByConversationId);
    for (const page of Object.values(expandedSessionLists)) Object.assign(groups, page.childrenByConversationId);
    return groups;
  }, [data, expandedSessionLists, recentPages]);

  const firstInbox = data?.[0]?.inbox;
  const expandedInbox = expandedSessionLists.inbox;
  const inboxItems = useMemo(() => {
    const out = (expandedInbox?.items ?? firstInbox?.items ?? []).filter(
      (row) => !deletions.has(row.key) && isSidebarConversation(row),
    );
    out.sort((a, b) => sessionUpdatedAtMs(b) - sessionUpdatedAtMs(a));
    if (sortMode === 'recent') return out;
    return orderSidebarItems(
      out,
      pendingOrders.inbox ?? data?.[0]?.layouts.inbox?.itemIds,
      (session) => session.key,
    );
  }, [data, deletions, expandedInbox, firstInbox?.items, pendingOrders.inbox, sortMode]);
  const inboxHasMore = !expandedInbox && (firstInbox?.hasMore ?? false);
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
    () => orderSidebarItems((data?.[0]?.pinned ?? []).filter((row) => !deletions.has(row.key) && isSidebarConversation(row)), pendingOrders.pinned, (session) => session.key),
    [data, deletions, pendingOrders.pinned],
  );
  const pinnedConversationIds = useMemo(
    () => new Set(pinnedSessions.map((session) => session.key)),
    [pinnedSessions],
  );

  const loadedProjectNames = useMemo(
    () => new Map(projectGroups.map(({ project }) => [project.id, project.name])),
    [projectGroups],
  );
  const needsProjectNames = [...recentItems, ...pinnedSessions, ...archivedItems].some(
    ({ projectId }) => projectId && !loadedProjectNames.has(projectId),
  );
  const { data: projectOptions, mutate: mutateProjectOptions } = useSWR(
    token && (data || !isValidating) && needsProjectNames ? ['sidebar-project-names', gateway, token] : null,
    allProjectOptions,
    { revalidateOnFocus: false },
  );
  const projectNames = useMemo(
    () => new Map([...(projectOptions?.map((project) => [project.id, project.name] as const) ?? []), ...loadedProjectNames]),
    [loadedProjectNames, projectOptions],
  );

  const recentGroups = groupRecentSessions(recentItems.filter(
    (session) => session.status !== 'pinned' && !pinnedConversationIds.has(session.key),
  ));
  const activeOlderIndex = recentGroups.older.findIndex((session) => session.key === activeConversationId);
  const visibleOlder = showAllLoadedOlder
    ? recentGroups.older
    : recentGroups.older.slice(0, Math.max(OLDER_SESSION_PREVIEW_LIMIT, activeOlderIndex + 1));

  const loadingMore = Boolean(isValidating && data && size > data.length);
  const lastPage = data?.[data.length - 1];
  const hasMorePages = lastPage?.projects.hasMore ?? false;
  const loadingFirst = Boolean(token && !data && isValidating);

  const setViewPageCount = useCallback((targetView: SessionView, pageCount: number) => {
    pageWindows.current[targetView].size = pageCount;
    void (targetView === 'recent' ? setRecentSize : setSize)(pageCount);
  }, [setRecentSize, setSize]);

  const resetPaginatedWindowOnLeave = useCallback((leavingView: SessionView) => {
    pageWindows.current[leavingView] = { size: 1 };
    setViewPageCount(leavingView, 1);
    const pageKey = leavingView === 'recent' ? 'sidebar-recent-sessions' : 'sidebar-chat-list';
    void mutateCache(
      (key) => Array.isArray(key) && key[0] === pageKey && key[1] === gateway && key[2] === token && key.at(-1) > 0,
      undefined,
      { revalidate: false },
    );
  }, [gateway, mutateCache, setViewPageCount, token]);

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
    const pending = sessionListScopes.current.get(containerId);
    if (pending) {
      if (background) pending.revalidate = () => void loadSessionList(containerId, true);
      return;
    }

    let loaded = pending === null;
    const request: { revalidate?: () => void } = {};
    sessionListScopes.current.set(containerId, request);
    if (!background) setLoadingSessionLists((current) => new Set(current).add(containerId));
    try {
      const result = await listSessions({
        ...(containerId === 'inbox' ? { unassigned: true } : { projectId: containerId.slice('project:'.length) }),
        limit: 5000,
        offset: 0,
        updatedAfter: sidebarUpdatedAfter,
        includePinned: true,
        includeConversationId: activeConversationId,
        rootConversationsOnly: true,
        excludeAutomationRuns: true,
      });
      if (sessionListScopes.current.get(containerId) === request) {
        loaded = true;
        setExpandedSessionLists((current) => ({ ...current, [containerId]: result }));
      }
    } catch {
      if (!background && sessionListScopes.current.get(containerId) === request) {
        showComposerNotification('warning', sessionFilterErrorText);
      }
    } finally {
      if (sessionListScopes.current.get(containerId) === request) {
        if (loaded) sessionListScopes.current.set(containerId, null);
        else sessionListScopes.current.delete(containerId);
        if (!background) {
          setLoadingSessionLists((current) => {
            const next = new Set(current);
            next.delete(containerId);
            return next;
          });
        }
        request.revalidate?.();
      }
    }
  }, [activeConversationId, sessionFilterErrorText, sidebarUpdatedAfter]);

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
    const expectedRevision = data?.[0]?.layouts[containerId]?.revision ?? 0;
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
    return () => {
      refresh.cancel();
      window.removeEventListener('session-updated', refresh.schedule);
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
  const needsOlderPreview = recentGroups.older.length < OLDER_SESSION_PREVIEW_LIMIT;
  const hasHiddenOlder = visibleOlder.length < recentGroups.older.length;
  const hasMoreOlder = hasHiddenOlder || (recentHasMore && !needsOlderPreview && !recentError);
  const canLoadRecentPage = recentHasMore && !recentError && !validatingRecent && !pendingRecentPage;

  useEffect(() => {
    if (view === 'recent' && needsOlderPreview && canLoadRecentPage) {
      setViewPageCount('recent', recentSize + 1);
    }
  }, [canLoadRecentPage, needsOlderPreview, recentSize, setViewPageCount, view]);

  return {
    data,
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
