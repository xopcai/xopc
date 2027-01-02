import type { TaskPriority, TaskStatus } from '@xopcai/gateway-contract';
import { AlertCircle, ChevronDown, Plus, RotateCcw, Search, Target, X } from 'lucide-react';
import { useEffect, useLayoutEffect, useMemo, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import useSWR from 'swr';
import useSWRInfinite from 'swr/infinite';

import { Button } from '@/components/ui/button';
import { PageTabs, type PageTabItem } from '@/components/ui/page-tabs';
import { Select, SelectOption } from '@/components/ui/popover-select';
import { Skeleton } from '@/components/ui/skeleton';
import { navigateToAssistantCreation } from '@/features/chat/composer/assistant-chat-handoff';
import { fetchChatAgents } from '@/features/chat/agent-selection/chat-agents-api';
import { fetchProjects } from '@/features/projects/api';
import {
  buildDefineTaskAssistantHandoff,
  CreateTaskDialog,
} from '@/features/tasks/create-task-dialog';
import { cancelTask, listTasks, resumeTask, type TaskListItem } from '@/features/tasks/home-api';
import { taskCopy } from '@/features/tasks/task-copy';
import { TaskListRow } from '@/features/tasks/task-list-row';
import { TasksSectionSwitcher } from '@/features/tasks/tasks-section-switcher';
import { cn } from '@/lib/cn';
import { useInfiniteScroll } from '@/lib/use-infinite-scroll';
import { showActivity } from '@/stores/activity-store';
import { useLocaleStore } from '@/stores/locale-store';
import { usePageHeaderStore } from '@/stores/page-header-store';

type TaskStatusFilter = 'all' | 'attention' | 'active' | 'completed';
type TaskGroupKey = 'attention' | 'active' | 'completed';

const TASK_PAGE_SIZE = 100;

const GROUP_ORDER: readonly TaskGroupKey[] = ['attention', 'active', 'completed'];

const GROUP_DOT_TONES: Record<TaskGroupKey, string> = {
  attention: 'bg-warning-solid',
  active: 'bg-accent',
  completed: 'bg-success-solid',
};

function matchesStatusFilter(item: TaskListItem, filter: TaskStatusFilter): boolean {
  const status: TaskStatus = item.status;
  if (filter === 'all') return true;
  if (filter === 'attention') return status === 'waiting_user' || status === 'failed';
  if (filter === 'active') return status === 'running' || status === 'queued';
  return status === 'completed' || status === 'cancelled';
}

function groupKeyForStatus(status: TaskStatus): TaskGroupKey {
  if (status === 'waiting_user' || status === 'failed') return 'attention';
  if (status === 'running' || status === 'queued') return 'active';
  return 'completed';
}

function TasksListSkeleton() {
  return (
    <div className="space-y-5" aria-busy="true">
      <div>
        <div className="mb-2 flex items-center gap-2 px-1">
          <Skeleton className="h-3.5 w-16 rounded-md" />
          <Skeleton className="h-3.5 w-6 rounded-md" />
        </div>
        <div className="divide-y divide-edge-subtle overflow-hidden rounded-xl bg-surface-panel">
          {[0, 1, 2, 3, 4, 5].map((index) => (
            <div key={index} className="flex items-center gap-3.5 px-4 py-3.5">
              <Skeleton className="size-4 shrink-0 rounded-full" />
              <div className="min-w-0 flex-1 space-y-2">
                <Skeleton className="h-4 w-2/5 max-w-xs rounded-md" />
                <Skeleton className="h-3 w-3/5 max-w-md rounded-md" />
              </div>
              <Skeleton className="hidden h-5 w-16 shrink-0 rounded-md sm:block" />
              <Skeleton className="hidden h-3.5 w-12 shrink-0 rounded-md sm:block" />
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

export function TasksPage() {
  const language = useLocaleStore((state) => state.language);
  const zh = language === 'zh';
  const copy = taskCopy(language);
  const setPageHeader = usePageHeaderStore((state) => state.setPageHeader);
  const clearPageHeader = usePageHeaderStore((state) => state.clearPageHeader);
  const location = useLocation();
  const navigate = useNavigate();
  const returnTo = `${location.pathname}${location.search}`;

  const [filter, setFilter] = useState<TaskStatusFilter>('all');
  const [search, setSearch] = useState('');
  const [projectId, setProjectId] = useState('');
  const [priority, setPriority] = useState<TaskPriority | ''>('');
  const [collapsedGroups, setCollapsedGroups] = useState<Partial<Record<TaskGroupKey, boolean>>>({});
  const [createOpen, setCreateOpen] = useState(false);

  const { data, isLoading, isValidating, error, mutate, size, setSize } = useSWRInfinite(
    (index, previous: Awaited<ReturnType<typeof listTasks>> | null) => {
      const offset = index * TASK_PAGE_SIZE;
      if (previous && offset >= previous.total) return null;
      return ['global-tasks', search.trim(), projectId, priority, offset] as const;
    },
    ([, query, project, taskPriority, offset]) => listTasks({
      ...(query ? { search: query } : {}),
      ...(project ? { projectId: project } : {}),
      ...(taskPriority ? { priority: taskPriority } : {}),
      limit: TASK_PAGE_SIZE,
      offset,
    }),
    { revalidateAll: true },
  );

  const { data: projectsData } = useSWR('global-tasks-projects', () => fetchProjects({ limit: 100 }));
  const { data: agentsData } = useSWR(createOpen ? 'global-tasks-agents' : null, () => fetchChatAgents());

  useEffect(() => {
    let timer: number | undefined;
    const refresh = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => void mutate(), 120);
    };
    window.addEventListener('task-changed-v2', refresh);
    window.addEventListener('task-changed-v1', refresh);
    window.addEventListener('task-deleted-v1', refresh);
    window.addEventListener('gateway-realtime-connected', refresh);
    window.addEventListener('realtime-gap', refresh);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('task-changed-v2', refresh);
      window.removeEventListener('task-changed-v1', refresh);
      window.removeEventListener('task-deleted-v1', refresh);
      window.removeEventListener('gateway-realtime-connected', refresh);
      window.removeEventListener('realtime-gap', refresh);
    };
  }, [mutate]);

  const projectNames = useMemo(
    () => new Map((projectsData?.items ?? []).map((p) => [p.id, p.name])),
    [projectsData?.items],
  );

  const allItems = useMemo(() => {
    const items = data?.flatMap((page) => page.items) ?? [];
    return [...new Map(items.map((item) => [item.task.id, item])).values()];
  }, [data]);
  const total = data?.[0]?.total ?? 0;
  const hasMore = Boolean(
    data?.length
    && data.at(-1)?.items.length
    && data.length * TASK_PAGE_SIZE < total,
  );
  const loadingMore = Boolean(isValidating && data && size > data.length);
  const { sentinelRef: loadMoreSentinelRef, supported: infiniteScrollSupported } = useInfiniteScroll({
    enabled: !error && hasMore && !isLoading && !isValidating && !loadingMore,
    onLoadMore: () => { void setSize(size + 1); },
    resetKey: `${size}:${data?.length ?? 0}`,
  });
  const hasActiveSecondaryFilters = Boolean(search.trim() || projectId || priority);

  const counts = useMemo(() => {
    const map: Record<TaskStatusFilter, number> = {
      attention: 0,
      active: 0,
      completed: 0,
      all: allItems.length,
    };
    for (const item of allItems) {
      const status = item.status;
      if (status === 'waiting_user' || status === 'failed') map.attention += 1;
      else if (status === 'running' || status === 'queued') map.active += 1;
      else map.completed += 1;
    }
    return map;
  }, [allItems]);

  const filteredItems = useMemo(() => {
    const list = allItems.filter((item) => matchesStatusFilter(item, filter));
    const rank = (item: TaskListItem) => {
      switch (item.status) {
        case 'waiting_user': return 0;
        case 'running': return 1;
        case 'failed': return 2;
        case 'queued': return 3;
        case 'completed': return 4;
        case 'cancelled': return 5;
      }
    };
    return [...list].sort((a, b) => rank(a) - rank(b) || b.task.updatedAt - a.task.updatedAt);
  }, [allItems, filter]);

  const groupLabels: Record<TaskGroupKey, string> = useMemo(() => ({
    attention: zh ? '需关注' : 'Needs attention',
    active: zh ? '进行中' : 'In progress',
    completed: zh ? '已完成' : 'Completed',
  }), [zh]);

  const shouldGroup = filter === 'all';

  const groupedItems = useMemo(() => {
    if (!shouldGroup) return [];
    const buckets: Record<TaskGroupKey, TaskListItem[]> = {
      attention: [],
      active: [],
      completed: [],
    };
    for (const item of filteredItems) {
      const key = groupKeyForStatus(item.status);
      buckets[key].push(item);
    }
    return GROUP_ORDER
      .filter((key) => buckets[key].length > 0)
      .map((key) => ({ key, label: groupLabels[key], items: buckets[key] }));
  }, [filteredItems, groupLabels, shouldGroup]);

  const tabItems = useMemo<PageTabItem<TaskStatusFilter>[]>(() => {
    const definitions: Array<{ id: TaskStatusFilter; label: string }> = [
      { id: 'attention', label: zh ? '需关注' : 'Needs attention' },
      { id: 'active', label: zh ? '进行中' : 'In progress' },
      { id: 'completed', label: zh ? '已完成' : 'Completed' },
      { id: 'all', label: zh ? '全部' : 'All' },
    ];
    return definitions.map((tab) => {
      const count = counts[tab.id];
      const showCount = !hasMore && (count > 0 || filter === tab.id);
      return {
        id: tab.id,
        label: tab.label,
        count: showCount ? count : undefined,
      };
    });
  }, [counts, filter, hasMore, zh]);

  const handleQuickResume = async (taskId: string) => {
    try {
      await resumeTask(taskId);
      await mutate();
      showActivity({
        tone: 'success',
        title: zh ? '已触发断点续跑' : 'Task resumed from checkpoint',
      });
    } catch (err) {
      showActivity({
        tone: 'error',
        title: zh ? '断点续跑失败' : 'Could not resume task',
        message: err instanceof Error ? err.message : undefined,
      });
    }
  };

  const handleQuickCancel = async (taskId: string) => {
    try {
      await cancelTask(taskId);
      await mutate();
      showActivity({
        tone: 'info',
        title: zh ? '已停止任务' : 'Task stopped',
      });
    } catch (err) {
      showActivity({
        tone: 'error',
        title: zh ? '停止任务失败' : 'Could not stop task',
        message: err instanceof Error ? err.message : undefined,
      });
    }
  };

  const clearSecondaryFilters = () => {
    setSearch('');
    setProjectId('');
    setPriority('');
  };

  const toggleGroup = (key: TaskGroupKey) => {
    setCollapsedGroups((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const headerEnd = useMemo(() => (
    <Button type="button" variant="primary" className="h-9 rounded-lg" onClick={() => setCreateOpen(true)}>
      <Plus className="size-4" aria-hidden />
      {zh ? '新建任务' : 'New task'}
    </Button>
  ), [zh]);

  useLayoutEffect(() => {
    setPageHeader({
      startExtra: null,
      main: <TasksSectionSwitcher active="tasks" />,
      end: headerEnd,
    });
    return () => clearPageHeader();
  }, [clearPageHeader, headerEnd, setPageHeader]);

  const now = new Date();

  return (
    <div className="workbench-content-width flex min-h-0 flex-1 flex-col pt-3 lg:pt-4">
      {/* Unified filter & search toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2.5">
        <PageTabs
          items={tabItems}
          activeTab={filter}
          onChange={setFilter}
          ariaLabel={zh ? '任务状态筛选' : 'Task status filter'}
          scrollActiveIntoView
          className="min-w-0 max-w-full py-0.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
          buttonClassName="px-2.5 py-1.5 text-xs"
          selectedClassName="bg-surface-panel text-fg shadow-surface"
          unselectedClassName="text-fg-muted hover:bg-surface-hover/70 hover:text-fg"
          countClassName="bg-transparent px-0 py-0 text-[11px] font-normal text-fg-subtle"
        />

        <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto sm:flex-nowrap">
          <div className="relative min-w-0 flex-1 sm:w-52 sm:flex-none lg:w-60">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-fg-subtle" aria-hidden />
            <input
              type="text"
              role="searchbox"
              autoComplete="off"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder={zh ? '搜索任务…' : 'Search tasks…'}
              aria-label={zh ? '搜索任务标题或目标' : 'Search tasks by title or objective'}
              className="h-9 w-full rounded-lg border border-edge bg-surface-panel pl-8 pr-7 text-xs text-fg placeholder:text-fg-subtle transition-colors hover:border-edge-strong focus-visible:border-accent focus-visible:ring-1 focus-visible:ring-accent sm:text-sm"
            />
            {search ? (
              <button
                type="button"
                onClick={() => setSearch('')}
                aria-label={zh ? '清除搜索' : 'Clear search'}
                className="absolute right-1.5 top-1/2 flex size-6 -translate-y-1/2 items-center justify-center rounded-md text-fg-subtle transition-colors hover:bg-surface-hover hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
              >
                <X className="size-3.5" aria-hidden />
              </button>
            ) : null}
          </div>

          <Select
            value={projectId}
            onChange={(event) => setProjectId(event.target.value)}
            aria-label={zh ? '按项目筛选' : 'Filter by project'}
            triggerClassName="h-9 min-w-[7.5rem] max-w-[11rem] rounded-lg border border-edge bg-surface-panel px-2.5 text-xs font-medium text-fg hover:border-edge-strong"
            contentClassName="min-w-44"
            align="end"
          >
            <SelectOption value="">{zh ? '全部项目' : 'All projects'}</SelectOption>
            {(projectsData?.items ?? []).map((project) => (
              <SelectOption key={project.id} value={project.id}>{project.name}</SelectOption>
            ))}
          </Select>

          <Select
            value={priority}
            onChange={(event) => setPriority(event.target.value as TaskPriority | '')}
            aria-label={zh ? '按优先级筛选' : 'Filter by priority'}
            triggerClassName="h-9 min-w-[6.75rem] rounded-lg border border-edge bg-surface-panel px-2.5 text-xs font-medium text-fg hover:border-edge-strong"
            contentClassName="min-w-36"
            align="end"
          >
            <SelectOption value="">{zh ? '全部优先级' : 'All priorities'}</SelectOption>
            <SelectOption value="critical">{copy.priorityLabels.critical}</SelectOption>
            <SelectOption value="high">{copy.priorityLabels.high}</SelectOption>
            <SelectOption value="normal">{copy.priorityLabels.normal}</SelectOption>
            <SelectOption value="low">{copy.priorityLabels.low}</SelectOption>
          </Select>

          {hasActiveSecondaryFilters ? (
            <Button
              type="button"
              variant="ghost"
              className="h-9 shrink-0 px-2.5 text-xs"
              onClick={clearSecondaryFilters}
            >
              <RotateCcw className="size-3.5" aria-hidden />
              {zh ? '重置' : 'Reset'}
            </Button>
          ) : null}
        </div>
      </div>

      {/* Task list canvas */}
      <div className="mt-4 min-h-0 flex-1 overflow-y-auto pb-8">
        {isLoading ? (
          <TasksListSkeleton />
        ) : error && allItems.length === 0 ? (
          <div
            role="alert"
            className="flex items-center justify-between gap-3 rounded-xl border border-danger/25 bg-danger-soft px-4 py-3 text-sm text-danger-fg"
          >
            <span className="inline-flex items-center gap-2">
              <AlertCircle className="size-4 shrink-0" aria-hidden />
              {zh ? '加载任务列表失败' : 'Failed to load tasks'}
            </span>
            <Button type="button" variant="ghost" className="h-8 px-2.5 text-xs" onClick={() => void mutate()}>
              {zh ? '重试' : 'Retry'}
            </Button>
          </div>
        ) : filteredItems.length === 0 ? (
          <div className="flex flex-col items-center justify-center rounded-xl bg-surface-panel px-6 py-16 text-center">
            {hasActiveSecondaryFilters ? (
              <Search className="size-10 text-fg-disabled" strokeWidth={1.5} aria-hidden />
            ) : (
              <Target className="size-10 text-fg-disabled" strokeWidth={1.5} aria-hidden />
            )}
            <p className="mt-4 text-base font-semibold text-fg">
              {hasMore
                ? (zh ? '已加载的任务中没有匹配项' : 'No matching tasks in loaded results')
                : hasActiveSecondaryFilters
                  ? (zh ? '没有匹配的任务' : 'No matching tasks')
                  : (zh ? '当前视图下暂无任务' : 'No tasks in this view')}
            </p>
            <p className="mt-1.5 max-w-sm text-sm text-fg-muted">
              {hasActiveSecondaryFilters
                ? (zh ? '试试更换关键词，或清除当前的项目与优先级筛选。' : 'Try a different keyword or clear the active filters.')
                : (zh ? '点击右上角“新建任务”，或在对话中直接交办给智能体。' : 'Create a task above or delegate one directly in chat.')}
            </p>
            <div className="mt-5 flex items-center gap-2">
              {hasActiveSecondaryFilters ? (
                <Button type="button" variant="secondary" onClick={clearSecondaryFilters}>
                  {zh ? '清除筛选' : 'Clear filters'}
                </Button>
              ) : !hasMore ? (
                <Button type="button" variant="tonal" onClick={() => setCreateOpen(true)}>
                  <Plus className="size-4" aria-hidden />
                  {zh ? '新建任务' : 'New task'}
                </Button>
              ) : null}
            </div>
          </div>
        ) : shouldGroup ? (
          <div className="space-y-5">
            {groupedItems.map((group) => {
              const collapsed = Boolean(collapsedGroups[group.key]);
              return (
                <section key={group.key} aria-label={group.label}>
                  <button
                    type="button"
                    aria-expanded={!collapsed}
                    onClick={() => toggleGroup(group.key)}
                    className="mb-2 inline-flex items-center gap-2 rounded-md px-1 py-0.5 text-xs font-medium text-fg-muted transition-colors hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                  >
                    <ChevronDown
                      className={cn(
                        'size-3.5 text-fg-subtle transition-transform duration-150 motion-reduce:transition-none',
                        collapsed && '-rotate-90',
                      )}
                      aria-hidden
                    />
                    <span className={cn('size-1.5 rounded-full', GROUP_DOT_TONES[group.key])} aria-hidden />
                    <span>{group.label}</span>
                    <span className="tabular-nums text-fg-subtle">{group.items.length}</span>
                  </button>

                  {!collapsed ? (
                    <ul className="divide-y divide-edge-subtle overflow-hidden rounded-xl bg-surface-panel">
                      {group.items.map((item) => (
                        <TaskListRow
                          key={item.task.id}
                          item={item}
                          projectName={item.task.projectId ? projectNames.get(item.task.projectId) : undefined}
                          language={language}
                          returnTo={returnTo}
                          now={now}
                          onResume={handleQuickResume}
                          onCancel={handleQuickCancel}
                        />
                      ))}
                    </ul>
                  ) : null}
                </section>
              );
            })}
          </div>
        ) : (
          <ul className="divide-y divide-edge-subtle overflow-hidden rounded-xl bg-surface-panel">
            {filteredItems.map((item) => (
              <TaskListRow
                key={item.task.id}
                item={item}
                projectName={item.task.projectId ? projectNames.get(item.task.projectId) : undefined}
                language={language}
                returnTo={returnTo}
                now={now}
                onResume={handleQuickResume}
                onCancel={handleQuickCancel}
              />
            ))}
          </ul>
        )}

        {hasMore ? (
          <>
            <div ref={loadMoreSentinelRef} className="h-1" aria-hidden />
            {loadingMore ? (
              <div className="mt-3 space-y-2" aria-busy="true" aria-label={zh ? '正在加载更多任务' : 'Loading more tasks'}>
                {[0, 1].map((key) => <Skeleton key={key} className="h-14 w-full rounded-xl" />)}
              </div>
            ) : error ? (
              <div className="mt-4 flex flex-col items-center gap-2 text-center" role="alert">
                <p className="text-xs text-fg-muted">{zh ? '加载更多任务失败' : 'Failed to load more tasks'}</p>
                <Button
                  type="button"
                  variant="secondary"
                  className="h-9 text-xs"
                  disabled={isValidating}
                  onClick={() => void mutate()}
                >
                  {zh ? '重试' : 'Retry'}
                </Button>
              </div>
            ) : !infiniteScrollSupported ? (
              <div className="mt-5 flex justify-center">
                <Button
                  type="button"
                  variant="secondary"
                  className="h-9 text-xs"
                  disabled={isValidating}
                  onClick={() => void setSize(size + 1)}
                >
                  {zh ? `加载更多（${allItems.length}/${total}）` : `Load more (${allItems.length}/${total})`}
                </Button>
              </div>
            ) : null}
          </>
        ) : null}
      </div>

      <CreateTaskDialog
        open={createOpen}
        onOpenChange={setCreateOpen}
        language={language}
        projects={projectsData?.items ?? []}
        agents={agentsData?.items ?? []}
        defaultProjectId={projectId}
        onCreated={async () => {
          await mutate();
        }}
        onDefineInChat={(draft) => {
          navigateToAssistantCreation(navigate, buildDefineTaskAssistantHandoff(draft, language));
        }}
      />
    </div>
  );
}
