import * as Dialog from '@radix-ui/react-dialog';
import type { TaskPriority } from '@xopcai/gateway-contract';
import { AlertCircle, ChevronDown, Plus, RotateCcw, Search, Target, X } from 'lucide-react';
import { useEffect, useLayoutEffect, useMemo, useState } from 'react';
import { useLocation } from 'react-router-dom';
import useSWR from 'swr';
import useSWRInfinite from 'swr/infinite';

import { Button } from '@/components/ui/button';
import { PageTabs, type PageTabItem } from '@/components/ui/page-tabs';
import { Select, SelectOption } from '@/components/ui/popover-select';
import { Skeleton } from '@/components/ui/skeleton';
import { fetchChatAgents } from '@/features/chat/agent-selection/chat-agents-api';
import { fetchProjects } from '@/features/projects/api';
import { createTask, listTasks, type TaskListItem } from '@/features/tasks/home-api';
import { taskCopy } from '@/features/tasks/task-copy';
import { TaskListRow } from '@/features/tasks/task-list-row';
import { TasksSectionSwitcher } from '@/features/tasks/tasks-section-switcher';
import {
  formatTaskStage,
  taskPresentationStage,
  type TaskPresentationStage,
} from '@/features/tasks/task-status';
import { cn } from '@/lib/cn';
import { showActivity } from '@/stores/activity-store';
import { useLocaleStore } from '@/stores/locale-store';
import { usePageHeaderStore } from '@/stores/page-header-store';

type TaskStageFilter = 'open' | 'needs_user' | 'in_progress' | 'review' | 'ready' | 'closed' | 'all';
type TaskGroupKey = 'needs_user' | 'review' | 'in_progress' | 'ready' | 'closed';

const TASK_PAGE_SIZE = 100;

const GROUP_ORDER: readonly TaskGroupKey[] = ['needs_user', 'review', 'in_progress', 'ready', 'closed'];

const GROUP_DOT_TONES: Record<TaskGroupKey, string> = {
  needs_user: 'bg-warning-solid',
  review: 'bg-accent',
  in_progress: 'bg-accent',
  ready: 'bg-fg-subtle',
  closed: 'bg-success-solid',
};

function matchesStageFilter(item: TaskListItem, filter: TaskStageFilter): boolean {
  const stage: TaskPresentationStage = taskPresentationStage(item.presentation.status);
  if (filter === 'all') return true;
  if (filter === 'open') return stage !== 'completed' && stage !== 'ended';
  if (filter === 'closed') return stage === 'completed' || stage === 'ended';
  if (filter === 'ready') return stage === 'ready' || stage === 'backlog';
  return stage === filter;
}

function groupKeyForStage(stage: TaskPresentationStage): TaskGroupKey {
  if (stage === 'needs_user') return 'needs_user';
  if (stage === 'review') return 'review';
  if (stage === 'in_progress') return 'in_progress';
  if (stage === 'completed' || stage === 'ended') return 'closed';
  return 'ready';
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

const modalInputClass =
  'w-full rounded-lg border border-edge bg-surface-inset px-3 text-sm text-fg placeholder:text-fg-subtle transition-colors hover:border-edge-strong focus-visible:border-accent focus-visible:ring-1 focus-visible:ring-accent';

export function TasksPage() {
  const language = useLocaleStore((state) => state.language);
  const zh = language === 'zh';
  const copy = taskCopy(language);
  const setPageHeader = usePageHeaderStore((state) => state.setPageHeader);
  const clearPageHeader = usePageHeaderStore((state) => state.clearPageHeader);
  const location = useLocation();
  const returnTo = `${location.pathname}${location.search}`;

  const [filter, setFilter] = useState<TaskStageFilter>('open');
  const [search, setSearch] = useState('');
  const [projectId, setProjectId] = useState('');
  const [priority, setPriority] = useState<TaskPriority | ''>('');
  const [collapsedGroups, setCollapsedGroups] = useState<Partial<Record<TaskGroupKey, boolean>>>({});
  const [createOpen, setCreateOpen] = useState(false);

  // Create form state
  const [newTitle, setNewTitle] = useState('');
  const [newBody, setNewBody] = useState('');
  const [newProjectId, setNewProjectId] = useState('');
  const [newPriority, setNewPriority] = useState<TaskPriority>('normal');
  const [newPhase, setNewPhase] = useState<'backlog' | 'ready'>('ready');
  const [newAgentId, setNewAgentId] = useState('');
  const [newCriteriaText, setNewCriteriaText] = useState('');
  const [creating, setCreating] = useState(false);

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
  const hasMore = (data?.length ?? 0) * TASK_PAGE_SIZE < total;
  const hasActiveSecondaryFilters = Boolean(search.trim() || projectId || priority);

  const counts = useMemo(() => {
    const map: Record<TaskStageFilter, number> = {
      open: 0,
      needs_user: 0,
      in_progress: 0,
      review: 0,
      ready: 0,
      closed: 0,
      all: allItems.length,
    };
    for (const item of allItems) {
      const stage = taskPresentationStage(item.presentation.status);
      if (stage === 'completed' || stage === 'ended') {
        map.closed += 1;
      } else {
        map.open += 1;
        if (stage === 'needs_user') map.needs_user += 1;
        else if (stage === 'in_progress') map.in_progress += 1;
        else if (stage === 'review') map.review += 1;
        else map.ready += 1;
      }
    }
    return map;
  }, [allItems]);

  const filteredItems = useMemo(() => {
    const list = allItems.filter((item) => matchesStageFilter(item, filter));
    const rank = (item: TaskListItem) => {
      const stage = taskPresentationStage(item.presentation.status);
      if (stage === 'needs_user') return 0;
      if (stage === 'review') return 1;
      if (stage === 'in_progress') return 2;
      if (stage === 'ready') return 3;
      if (stage === 'backlog') return 4;
      return 5;
    };
    return [...list].sort((a, b) => rank(a) - rank(b) || b.task.updatedAt - a.task.updatedAt);
  }, [allItems, filter]);

  const groupLabels: Record<TaskGroupKey, string> = useMemo(() => ({
    needs_user: formatTaskStage('needs_user', language),
    review: formatTaskStage('review', language),
    in_progress: formatTaskStage('in_progress', language),
    ready: zh ? '待开始' : 'Ready & Backlog',
    closed: zh ? '已关闭' : 'Closed',
  }), [language, zh]);

  const shouldGroup = filter === 'open' || filter === 'all';

  const groupedItems = useMemo(() => {
    if (!shouldGroup) return [];
    const buckets: Record<TaskGroupKey, TaskListItem[]> = {
      needs_user: [],
      review: [],
      in_progress: [],
      ready: [],
      closed: [],
    };
    for (const item of filteredItems) {
      const key = groupKeyForStage(taskPresentationStage(item.presentation.status));
      buckets[key].push(item);
    }
    return GROUP_ORDER
      .filter((key) => buckets[key].length > 0)
      .map((key) => ({ key, label: groupLabels[key], items: buckets[key] }));
  }, [filteredItems, groupLabels, shouldGroup]);

  const tabItems = useMemo<PageTabItem<TaskStageFilter>[]>(() => {
    const definitions: Array<{ id: TaskStageFilter; label: string }> = [
      { id: 'open', label: zh ? '进行中与待办' : 'Open' },
      { id: 'needs_user', label: formatTaskStage('needs_user', language) },
      { id: 'in_progress', label: formatTaskStage('in_progress', language) },
      { id: 'review', label: formatTaskStage('review', language) },
      { id: 'ready', label: zh ? '待开始' : 'Ready & Backlog' },
      { id: 'closed', label: zh ? '已关闭' : 'Closed' },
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
  }, [counts, filter, hasMore, language, zh]);

  const clearSecondaryFilters = () => {
    setSearch('');
    setProjectId('');
    setPriority('');
  };

  const toggleGroup = (key: TaskGroupKey) => {
    setCollapsedGroups((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const handleCreate = async (event: React.FormEvent) => {
    event.preventDefault();
    const title = newTitle.trim();
    if (!title || creating) return;
    setCreating(true);
    try {
      const criteria = newCriteriaText
        .split('\n')
        .map((line) => line.trim())
        .filter(Boolean);
      await createTask({
        idempotencyKey: crypto.randomUUID(),
        title,
        ...(newBody.trim() ? { body: newBody.trim() } : {}),
        ...(newProjectId ? { projectId: newProjectId } : {}),
        ...(newAgentId ? { delegateAgentId: newAgentId } : {}),
        priority: newPriority,
        contract: {
          objective: newBody.trim() || title,
          expectedOutputs: [],
          acceptanceCriteria: criteria,
          constraints: [],
          approvalRequired: [],
          assumptions: [],
          risks: [],
          acceptancePolicy: criteria.length > 0 ? 'verified_then_review' : 'manual',
          outputDestinations: [],
        },
        dependencies: [],
        context: [],
        authorityGrants: [],
        activation: { mode: 'capture', phase: newPhase },
      });
      setNewTitle('');
      setNewBody('');
      setNewCriteriaText('');
      setNewProjectId('');
      setNewAgentId('');
      setNewPriority('normal');
      setNewPhase('ready');
      setCreateOpen(false);
      await mutate();
      showActivity({ title: zh ? '任务已创建' : 'Task created', tone: 'success' });
    } catch (cause) {
      showActivity({
        title: cause instanceof Error ? cause.message : (zh ? '创建任务失败' : 'Failed to create task'),
        tone: 'error',
      });
    } finally {
      setCreating(false);
    }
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
        ) : error ? (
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
              />
            ))}
          </ul>
        )}

        {!error && hasMore ? (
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
      </div>

      {/* Create Task Dialog */}
      <Dialog.Root open={createOpen} onOpenChange={setCreateOpen}>
        <Dialog.Portal>
          <Dialog.Overlay className="xopc-dialog-overlay fixed inset-0 z-[80] bg-scrim" />
          <Dialog.Content className="xopc-dialog-content fixed left-1/2 top-1/2 z-[90] flex h-[min(37rem,calc(100dvh-2rem))] w-[min(36rem,calc(100vw-2rem))] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-2xl border border-edge bg-surface-overlay shadow-float focus:outline-none">
            <div className="flex shrink-0 items-center justify-between border-b border-edge px-5 py-4">
              <div>
                <Dialog.Title className="text-base font-semibold text-fg">
                  {zh ? '新建任务' : 'New task'}
                </Dialog.Title>
                <Dialog.Description className="sr-only">
                  {zh ? '创建一个新任务并指定目标、项目和验收标准。' : 'Create a new task with objective, project, and acceptance criteria.'}
                </Dialog.Description>
              </div>
              <Dialog.Close asChild>
                <Button
                  type="button"
                  variant="ghost"
                  className="size-8 p-0"
                  aria-label={zh ? '关闭' : 'Close'}
                >
                  <X className="size-4" aria-hidden />
                </Button>
              </Dialog.Close>
            </div>
            <form onSubmit={(event) => void handleCreate(event)} className="flex min-h-0 flex-1 flex-col">
              <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4">
                <div>
                  <label className="mb-1.5 block text-xs font-medium text-fg-muted" htmlFor="new-task-title">
                    {zh ? '标题' : 'Title'}
                  </label>
                  <input
                    id="new-task-title"
                    required
                    autoComplete="off"
                    value={newTitle}
                    onChange={(event) => setNewTitle(event.target.value)}
                    placeholder={zh ? '要完成什么目标？' : 'What needs to get done?'}
                    className={cn(modalInputClass, 'h-9')}
                  />
                </div>
                <div>
                  <label className="mb-1.5 block text-xs font-medium text-fg-muted" htmlFor="new-task-body">
                    {zh ? '说明与背景（可选）' : 'Details (optional)'}
                  </label>
                  <textarea
                    id="new-task-body"
                    rows={3}
                    value={newBody}
                    onChange={(event) => setNewBody(event.target.value)}
                    placeholder={zh ? '补充上下文、交付要求或约束条件…' : 'Background, scope, or delivery notes…'}
                    className={cn(modalInputClass, 'resize-y py-2')}
                  />
                </div>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div>
                    <span className="mb-1.5 block text-xs font-medium text-fg-muted">{zh ? '初始阶段' : 'Initial stage'}</span>
                    <Select
                      value={newPhase}
                      onChange={(event) => setNewPhase(event.target.value as 'backlog' | 'ready')}
                      triggerClassName="h-9 w-full rounded-lg border border-edge bg-surface-inset px-2.5 text-sm text-fg"
                    >
                      <SelectOption value="ready">{zh ? '就绪（待开始）' : 'Ready'}</SelectOption>
                      <SelectOption value="backlog">{zh ? '待规划' : 'Backlog'}</SelectOption>
                    </Select>
                  </div>
                  <div>
                    <span className="mb-1.5 block text-xs font-medium text-fg-muted">{copy.priority}</span>
                    <Select
                      value={newPriority}
                      onChange={(event) => setNewPriority(event.target.value as TaskPriority)}
                      triggerClassName="h-9 w-full rounded-lg border border-edge bg-surface-inset px-2.5 text-sm text-fg"
                    >
                      <SelectOption value="low">{copy.priorityLabels.low}</SelectOption>
                      <SelectOption value="normal">{copy.priorityLabels.normal}</SelectOption>
                      <SelectOption value="high">{copy.priorityLabels.high}</SelectOption>
                      <SelectOption value="critical">{copy.priorityLabels.critical}</SelectOption>
                    </Select>
                  </div>
                  <div>
                    <span className="mb-1.5 block text-xs font-medium text-fg-muted">{zh ? '所属项目' : 'Project'}</span>
                    <Select
                      value={newProjectId}
                      onChange={(event) => setNewProjectId(event.target.value)}
                      triggerClassName="h-9 w-full rounded-lg border border-edge bg-surface-inset px-2.5 text-sm text-fg"
                    >
                      <SelectOption value="">{zh ? '无（独立任务）' : 'None (standalone)'}</SelectOption>
                      {(projectsData?.items ?? []).map((project) => (
                        <SelectOption key={project.id} value={project.id}>{project.name}</SelectOption>
                      ))}
                    </Select>
                  </div>
                  <div>
                    <span className="mb-1.5 block text-xs font-medium text-fg-muted">{copy.executorLabel}</span>
                    <Select
                      value={newAgentId}
                      onChange={(event) => setNewAgentId(event.target.value)}
                      triggerClassName="h-9 w-full rounded-lg border border-edge bg-surface-inset px-2.5 text-sm text-fg"
                    >
                      <SelectOption value="">{copy.unassigned}</SelectOption>
                      {(agentsData?.items ?? []).map((agent) => (
                        <SelectOption key={agent.id} value={agent.id}>{agent.name || agent.id}</SelectOption>
                      ))}
                    </Select>
                  </div>
                </div>
                <div>
                  <label className="mb-1.5 block text-xs font-medium text-fg-muted" htmlFor="new-task-criteria">
                    {zh ? '验收标准（每行一条，可选）' : 'Acceptance criteria (one per line, optional)'}
                  </label>
                  <textarea
                    id="new-task-criteria"
                    rows={3}
                    value={newCriteriaText}
                    onChange={(event) => setNewCriteriaText(event.target.value)}
                    placeholder={zh ? '例如：\n输出结构化对比表格\n附带原始来源链接' : 'e.g.\nStructured comparison table\nIncludes source links'}
                    className={cn(modalInputClass, 'resize-y py-2')}
                  />
                </div>
              </div>
              <div className="flex shrink-0 items-center justify-end gap-2 border-t border-edge px-5 py-3.5">
                <Dialog.Close asChild>
                  <Button type="button" variant="ghost">
                    {zh ? '取消' : 'Cancel'}
                  </Button>
                </Dialog.Close>
                <Button type="submit" variant="primary" disabled={!newTitle.trim() || creating}>
                  {creating ? (zh ? '创建中…' : 'Creating…') : (zh ? '创建任务' : 'Create task')}
                </Button>
              </div>
            </form>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </div>
  );
}
