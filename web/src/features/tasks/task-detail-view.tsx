import { TaskDeliverySummary, hasTaskDeliveryContent } from '@/features/tasks/task-delivery-summary';
import { TaskDetailDisclosure, setTaskPanelOpen } from '@/features/tasks/task-detail-disclosure';
import { TaskExecutionReport } from '@/features/tasks/task-execution-report';
import { TaskSchedulePanel } from '@/features/tasks/task-schedule-panel';
import { TaskScheduleDialog } from '@/features/tasks/task-schedule-dialog';
import { TaskCurrentAction } from '@/features/tasks/task-current-action';
import { TaskDelegationBoundary } from '@/features/tasks/task-delegation-boundary';
import { TaskExternalActions } from '@/features/tasks/task-external-actions';
import { TaskLiveActivityPanel } from '@/features/tasks/task-live-activity-panel';
import { TaskHeaderTitle } from '@/features/tasks/task-header-title';
import { findTaskScroller } from '@/features/tasks/task-section-scroll';
import type { TaskChangedEvent, TaskCommand, TaskPatchRequest, TaskPriority } from '@xopcai/gateway-contract';
import { taskRunResultKind } from '@xopcai/gateway-contract';
import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import { ArrowLeft, ExternalLink, FolderKanban, FolderOpen, LoaderCircle, MessageSquare } from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import useSWR from 'swr';

import { TaskExpandableContent } from '@/features/tasks/task-expandable-content';
import { TaskExpandableList } from '@/features/tasks/task-expandable-list';
import { automationApi, type Automation } from '@/features/automations/automation-api';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { Skeleton } from '@/components/ui/skeleton';
import { TaskDetailSkeleton } from '@/features/tasks/task-detail-skeleton';
import { fetchChatAgents, type ChatAgentOption } from '@/features/chat/agent-selection/chat-agents-api';
import { ChatPage } from '@/features/chat/chat-page';
import { fetchProjectOperatingView } from '@/features/projects/api';
import { AgentAvatarDisplay } from '@/features/agents/agent-avatar-display';
import { agentListDisplayName } from '@/features/agents/agent-display-names';
import { messages } from '@/i18n/messages';
import { taskChatHref } from '@/features/tasks/task-detail-route';
import { cancelTask, commandTask, deleteTask, followUpTask, handoffTask, resumeTask, retryTask, updateTask, type TaskDetail } from '@/features/tasks/home-api';
import { taskRetryMessage } from '@/features/tasks/home-task-actions';
import { taskCopy } from '@/features/tasks/task-copy';
import { currentTaskReceipt, detailStatusKey, detailStatusTone } from '@/features/tasks/task-detail-summary';
import { hasTaskEditConflict, optimisticallyPatchTask, type TaskEditBase } from '@/features/tasks/task-detail-sync';
import { useTaskDetail } from '@/features/tasks/use-task-detail';
import { useRightWorkspaceStore } from '@/stores/right-workspace-store';
import { formatMediumDateTime } from '@/lib/date-formatters';
import { cn } from '@/lib/cn';
import { safeInternalReturnPath } from '@/lib/navigation-return';
import { useGatewayStore } from '@/stores/gateway-store';
import { useLocaleStore } from '@/stores/locale-store';
import { usePageHeaderStore } from '@/stores/page-header-store';
import { PageContextCaptureButton } from '@/features/chat/context/page-context-capture-button';

import {
  clampTaskChatPanelPercent,
  dateInputValue,
  DEFAULT_TASK_CHAT_PANEL_PERCENT,
  dueAtFromInput,
  readTaskChatPanelPercent,
  TASK_CHAT_PANEL_STORAGE_KEY,
  TaskDueDateField,
  TaskExecutorField,
  TaskPriorityField,
  TextList,
} from './task-detail-fields';
import { TaskDetailToolbar } from './task-detail-toolbar';

type TaskEditConflict = 'title' | 'description' | null;
type TaskPendingOperation = 'command' | 'priority' | 'dueAt' | 'delegateAgentId' | 'delete' | 'title';

export type TaskHeaderState = { taskId: string; title?: string; compact: boolean };

export function TaskDetailView({ taskId, presentation, onDeleted, onHeaderChange }: {
  taskId: string;
  presentation: 'page' | 'modal';
  backgroundPath?: string;
  onDeleted?: () => void;
  onHeaderChange?: (state: TaskHeaderState) => void;
}) {
  const [searchParams, setSearchParams] = useSearchParams();
  const navigate = useNavigate();
  const language = useLocaleStore((state) => state.language);
  const token = useGatewayStore((state) => state.conversationId);
  const copy = useMemo(() => taskCopy(language), [language]);
  const setPageHeader = usePageHeaderStore((state) => state.setPageHeader);
  const clearPageHeader = usePageHeaderStore((state) => state.clearPageHeader);
  const workspacePanes = useRightWorkspaceStore((state) => state.panes);
  const {
    data: detail,
    error: loadError,
    mutate: mutateDetail,
    lastChange,
    createConversation,
    awaitingAssignment,
    conversationLoading,
    conversationError,
  } = useTaskDetail(taskId);
  const { data: automationList, error: automationListError, mutate: mutateAutomations } = useSWR(taskId ? ['task-detail-automations', token] : null, () => automationApi.list(), { refreshInterval: 30_000 });
  const [error, setError] = useState<string | null>(null);
  const [pendingOperations, setPendingOperations] = useState<ReadonlySet<TaskPendingOperation>>(() => new Set());
  const [projectName, setProjectName] = useState<string | null>(null);
  const [agents, setAgents] = useState<ChatAgentOption[]>([]);
  const [editingTitle, setEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState('');
  const [editingDescription, setEditingDescription] = useState(false);
  const [descriptionDraft, setDescriptionDraft] = useState('');
  const [chatPanelPercent, setChatPanelPercent] = useState(readTaskChatPanelPercent);
  const [resizingPanels, setResizingPanels] = useState(false);
  const resultsRef = useRef<HTMLElement>(null);
  const currentActionRef = useRef<HTMLElement>(null);
  const { state: navigationState } = useLocation();
  const focusTaskResults = (navigationState as { focusTaskResults?: string } | null)?.focusTaskResults;
  const resultsReady = Boolean(detail);
  const focusedResultsTaskIdRef = useRef<string | null>(null);
  useEffect(() => {
    if (focusTaskResults !== taskId) {
      focusedResultsTaskIdRef.current = null;
      return;
    }
    if (!resultsReady || focusedResultsTaskIdRef.current === taskId) return;
    focusedResultsTaskIdRef.current = taskId;
    const frame = requestAnimationFrame(() => {
      resultsRef.current?.scrollIntoView?.({ block: 'start' });
      resultsRef.current?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [focusTaskResults, resultsReady, taskId]);
  const splitPaneRef = useRef<HTMLDivElement>(null);
  const heroRef = useRef<HTMLElement>(null);
  const [compactHeader, setCompactHeader] = useState(false);
  const skipTitleSaveRef = useRef(false);
  const skipDescriptionSaveRef = useRef(false);
  const initialDescriptionDraftRef = useRef('');
  const titleEditBaseRef = useRef<TaskEditBase | null>(null);
  const descriptionEditBaseRef = useRef<TaskEditBase | null>(null);
  const projectNameProjectIdRef = useRef<string | null>(null);
  const detailRef = useRef<TaskDetail | undefined>(detail);
  const [editConflict, setEditConflict] = useState<TaskEditConflict>(null);
  const [recentChange, setRecentChange] = useState<TaskChangedEvent | null>(null);
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  const [scheduleDialogOpen, setScheduleDialogOpen] = useState(false);
  const [editingSchedule, setEditingSchedule] = useState<Automation | null>(null);
  const [infoOpen, setInfoOpen] = useState(false);
  const [mobilePane, setMobilePane] = useState<'overview' | 'chat'>('overview');
  const schedulePanelRef = useRef<HTMLDetailsElement>(null);
  const returnPath = useMemo(() => safeInternalReturnPath(
    searchParams.get('returnTo'),
    '/tasks',
    ['/tasks', '/projects', '/chat', '/notes', '/assistant'],
  ), [searchParams]);
  detailRef.current = detail;

  const setOperationPending = useCallback((operation: TaskPendingOperation, pending: boolean) => {
    setPendingOperations((current) => {
      const next = new Set(current);
      if (pending) next.add(operation);
      else next.delete(operation);
      return next;
    });
  }, []);

  useEffect(() => {
    setError(null);
    setEditConflict(null);
    setEditingTitle(false);
    titleEditBaseRef.current = null;
    setEditingDescription(false);
    setRecentChange(null);
    setDeleteDialogOpen(false);
    setScheduleDialogOpen(false);
    setEditingSchedule(null);
    setInfoOpen(false);
    setMobilePane('overview');
  }, [taskId]);

  useEffect(() => {
    let active = true;
    void fetchChatAgents().then((payload) => { if (active) setAgents(payload.items); }).catch(() => undefined);
    return () => { active = false; };
  }, [token]);

  useEffect(() => {
    if (!lastChange || lastChange.source === 'user') return;
    setRecentChange(lastChange);
    const timer = window.setTimeout(() => setRecentChange(null), 3_500);
    return () => window.clearTimeout(timer);
  }, [lastChange]);

  useEffect(() => {
    const projectId = detail?.task.projectId;
    if (!projectId) {
      projectNameProjectIdRef.current = null;
      setProjectName(null);
      return;
    }
    if (projectNameProjectIdRef.current !== projectId) {
      projectNameProjectIdRef.current = projectId;
      setProjectName(null);
    }
    let active = true;
    void fetchProjectOperatingView(projectId).then((view) => {
      if (!active) return;
      setProjectName(view.project.name);
    }).catch(() => undefined);
    return () => { active = false; };
  }, [detail?.task.projectId, taskId]);

  const execute = useCallback(async (command: TaskCommand, operation: TaskPendingOperation = 'command') => {
    const currentDetail = detailRef.current;
    if (!currentDetail) return;
    setOperationPending(operation, true);
    setError(null);
    try {
      await mutateDetail(await commandTask(taskId, command, currentDetail.task.version), { revalidate: false });
    } catch {
      setError(copy.actionFailed);
    } finally {
      setOperationPending(operation, false);
    }
  }, [copy.actionFailed, mutateDetail, setOperationPending, taskId]);

  const handleResume = useCallback(async () => {
    setOperationPending('command', true);
    setError(null);
    try {
      await mutateDetail(await resumeTask(taskId), { revalidate: false });
    } catch {
      setError(copy.actionFailed);
    } finally {
      setOperationPending('command', false);
    }
  }, [copy.actionFailed, mutateDetail, setOperationPending, taskId]);

  const handleCancelTask = useCallback(async () => {
    setOperationPending('command', true);
    setError(null);
    try {
      await mutateDetail(await cancelTask(taskId), { revalidate: false });
    } catch {
      setError(copy.actionFailed);
    } finally {
      setOperationPending('command', false);
    }
  }, [copy.actionFailed, mutateDetail, setOperationPending, taskId]);

  const handleQuickFollowUp = useCallback(async (instruction: string) => {
    setOperationPending('command', true);
    setError(null);
    try {
      await mutateDetail(await followUpTask(taskId, instruction), { revalidate: false });
    } catch {
      setError(copy.actionFailed);
    } finally {
      setOperationPending('command', false);
    }
  }, [copy.actionFailed, mutateDetail, setOperationPending, taskId]);

  const retry = async (runId: string) => {
    setOperationPending('command', true);
    setError(null);
    try {
      const result = await retryTask(taskId, runId);
      await mutateDetail();
      if (result.status === 'waiting_connection' && result.connectionConversationId) {
        navigate(`/chat/${encodeURIComponent(result.connectionConversationId)}`);
      } else if (!['queued', 'running', 'verifying', 'succeeded'].includes(result.status)) {
        setError(taskRetryMessage(result, language));
      }
    } catch {
      setError(copy.actionFailed);
    } finally {
      setOperationPending('command', false);
    }
  };

  const savePatch = useCallback(async (
    patch: Omit<TaskPatchRequest, 'expectedVersion'>,
    operation?: TaskPendingOperation,
  ): Promise<boolean> => {
    const currentDetail = detailRef.current;
    if (!currentDetail) return false;
    if (operation) setOperationPending(operation, true);
    setError(null);
    try {
      const request = updateTask(taskId, patch, currentDetail.task.version);
      await mutateDetail(request, {
        optimisticData: optimisticallyPatchTask(currentDetail, patch),
        populateCache: true,
        revalidate: false,
        rollbackOnError: true,
      });
      return true;
    } catch {
      setError(copy.actionFailed);
      return false;
    } finally {
      if (operation) setOperationPending(operation, false);
    }
  }, [copy.actionFailed, mutateDetail, setOperationPending, taskId]);

  const beginTitleEdit = () => {
    if (!detail) return;
    titleEditBaseRef.current = { value: detail.task.title, version: detail.task.version };
    setEditConflict(null);
    setTitleDraft(detail.task.title);
    setEditingTitle(true);
  };

  const cancelTitleEdit = () => {
    skipTitleSaveRef.current = true;
    setTitleDraft(detailRef.current?.task.title ?? '');
    titleEditBaseRef.current = null;
    setEditConflict(null);
    setEditingTitle(false);
    queueMicrotask(() => { skipTitleSaveRef.current = false; });
  };

  const saveTitle = async (keepMyChanges = false) => {
    if (skipTitleSaveRef.current) {
      skipTitleSaveRef.current = false;
      return;
    }
    const currentDetail = detailRef.current;
    if (!currentDetail || pendingOperations.has('title')) return;
    const title = titleDraft.trim();
    if (!title) {
      cancelTitleEdit();
      return;
    }
    const editBase = titleEditBaseRef.current;
    if (!keepMyChanges && hasTaskEditConflict(editBase, currentDetail.task.version, currentDetail.task.title, title)) {
      setEditConflict('title');
      return;
    }
    if (title === currentDetail.task.title) {
      cancelTitleEdit();
      return;
    }
    if (await savePatch({ title }, 'title')) {
      titleEditBaseRef.current = null;
      setEditConflict(null);
      setEditingTitle(false);
    }
  };

  const saveDescriptionOnBlur = async () => {
    if (!detail) return;
    if (skipDescriptionSaveRef.current) {
      skipDescriptionSaveRef.current = false;
      return;
    }
    const body = descriptionDraft.trim();
    const editBase = descriptionEditBaseRef.current;
    if (hasTaskEditConflict(
      editBase,
      detail.task.version,
      detail.task.body ?? '',
      body,
    )) {
      setEditConflict('description');
      return;
    }
    if (descriptionDraft === initialDescriptionDraftRef.current || body === (detail.task.body ?? '').trim()) {
      setEditingDescription(false);
      return;
    }
    if (await savePatch({ body: body || null })) {
      setEditConflict(null);
      setEditingDescription(false);
    }
  };

  const changePriority = useCallback((priority: TaskPriority) => {
    void savePatch({ priority }, 'priority');
  }, [savePatch]);

  const changeDueDate = useCallback((value: string) => {
    void savePatch({ dueAt: dueAtFromInput(value) }, 'dueAt');
  }, [savePatch]);

  const commitChatPanelPercent = useCallback((percent: number) => {
    setChatPanelPercent(percent);
    try {
      window.localStorage.setItem(TASK_CHAT_PANEL_STORAGE_KEY, String(percent));
    } catch {
      /* Resizing still works when storage is unavailable. */
    }
  }, []);

  const resizePanelsWithKeyboard = useCallback((event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight' && event.key !== 'Home') return;
    event.preventDefault();
    const width = splitPaneRef.current?.clientWidth ?? 0;
    const next = event.key === 'Home'
      ? DEFAULT_TASK_CHAT_PANEL_PERCENT
      : chatPanelPercent + (event.key === 'ArrowLeft' ? 2 : -2);
    commitChatPanelPercent(clampTaskChatPanelPercent(next, width));
  }, [chatPanelPercent, commitChatPanelPercent]);

  const beginPanelResize = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    const container = splitPaneRef.current;
    if (!container) return;
    event.preventDefault();
    const handle = event.currentTarget;
    const pointerId = event.pointerId;
    handle.setPointerCapture(pointerId);
    setResizingPanels(true);
    let nextPercent = chatPanelPercent;
    let rafId = 0;
    const apply = () => {
      rafId = 0;
      container.style.setProperty('--task-chat-panel-width', `${nextPercent}%`);
    };
    const onMove = (moveEvent: PointerEvent) => {
      const bounds = container.getBoundingClientRect();
      nextPercent = clampTaskChatPanelPercent(((bounds.right - moveEvent.clientX) / bounds.width) * 100, bounds.width);
      if (rafId === 0) rafId = window.requestAnimationFrame(apply);
    };
    const onDone = () => {
      if (rafId !== 0) {
        window.cancelAnimationFrame(rafId);
        apply();
      }
      try { handle.releasePointerCapture(pointerId); } catch { /* ignore */ }
      setResizingPanels(false);
      commitChatPanelPercent(nextPercent);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onDone);
      window.removeEventListener('pointercancel', onDone);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onDone);
    window.addEventListener('pointercancel', onDone);
  }, [chatPanelPercent, commitChatPanelPercent]);

  const switchExecutor = useCallback(async (toAgentId: string) => {
    const currentDetail = detailRef.current;
    if (!currentDetail || !toAgentId || toAgentId === currentDetail.conversation.currentExecutorAgentId) return;
    setOperationPending('delegateAgentId', true);
    setError(null);
    try {
      await mutateDetail(await handoffTask(taskId, toAgentId, currentDetail.task.version), { revalidate: false });
    } catch {
      setError(copy.actionFailed);
    } finally {
      setOperationPending('delegateAgentId', false);
    }
  }, [copy.actionFailed, mutateDetail, setOperationPending, taskId]);

  const removeTask = useCallback(async () => {
    setOperationPending('delete', true);
    setError(null);
    try {
      await deleteTask(taskId);
      if (onDeleted) onDeleted();
      else navigate(returnPath, { replace: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : copy.actionFailed);
    } finally {
      setOperationPending('delete', false);
    }
  }, [copy.actionFailed, navigate, onDeleted, returnPath, setOperationPending, taskId]);

  const taskTitle = detail?.task.title;
  const hasTaskTitle = taskTitle !== undefined;
  useLayoutEffect(() => {
    const hero = heroRef.current;
    const pane = hero?.parentElement;
    if (!hasTaskTitle || !hero || !pane || typeof IntersectionObserver === 'undefined') return;
    const scroller = findTaskScroller(pane);
    const observer = new IntersectionObserver(([entry]) => {
      const activeScroller = findTaskScroller(pane);
      const top = activeScroller ? activeScroller.getBoundingClientRect().top + activeScroller.clientTop : 0;
      setCompactHeader(!entry.isIntersecting && entry.boundingClientRect.bottom <= top);
    }, scroller ? { root: scroller } : undefined);
    observer.observe(hero);
    return () => observer.disconnect();
  }, [hasTaskTitle, taskId]);

  useLayoutEffect(() => {
    onHeaderChange?.({ taskId, title: taskTitle, compact: compactHeader });
  }, [compactHeader, onHeaderChange, taskId, taskTitle]);

  useLayoutEffect(() => {
    if (presentation === 'modal') return;
    setPageHeader({
      startExtra: <Link to={returnPath} className="flex size-9 items-center justify-center rounded-lg text-fg-muted hover:bg-surface-hover" aria-label={copy.backToWork}><ArrowLeft className="size-4" /></Link>,
      main: hasTaskTitle ? <div className="min-w-0 text-sm font-semibold text-fg">
        <TaskHeaderTitle label={projectName ? `${projectName} / ${copy.taskLabel}` : copy.taskLabel} title={taskTitle} compact={compactHeader} />
      </div> : null,
      end: taskId ? <Link to={`/space?taskId=${encodeURIComponent(taskId)}`} className="rounded-lg px-2.5 py-2 text-sm text-fg-muted hover:bg-surface-hover">
        {language === 'zh' ? '成果' : 'Results'}
      </Link> : null,
    });
    return clearPageHeader;
  }, [clearPageHeader, compactHeader, copy.backToWork, copy.taskLabel, hasTaskTitle, language, presentation, projectName, returnPath, setPageHeader, taskId, taskTitle]);

  if (loadError && !detail) return <div className={presentation === 'modal' ? 'p-5 text-sm text-danger' : 'mx-auto max-w-3xl p-6 text-sm text-danger'}>{copy.taskNotFound}</div>;
  if (!detail) return <div className={presentation === 'modal' ? 'p-5' : 'mx-auto max-w-4xl p-4 sm:p-6'}><TaskDetailSkeleton /></div>;

  const activeWait = detail.waits[0];
  const activeRun = detail.runs.find((run) => !run.parentRunId && ['queued', 'running', 'waiting', 'verifying'].includes(run.status));
  const pausedWait = detail.waits.find((wait) => wait.kind === 'paused');
  const latestReceipt = currentTaskReceipt(detail);
  const statusKey = detailStatusKey(detail);
  const resultKind = latestReceipt ? taskRunResultKind(latestReceipt) : undefined;
  const statusLabel = resultKind && resultKind !== 'passed' && statusKey === 'failed'
    ? copy.resultStatuses[resultKind] : copy.detailStatuses[statusKey];
  const objective = detail.task.body?.trim() || detail.task.contract?.objective.trim() || '';
  const canStart = detail.allowedCommands.includes('start');
  const canPause = detail.allowedCommands.includes('add_wait');
  const canReopen = detail.allowedCommands.includes('reopen');
  const conversationConversationId = detail.conversation.activeConversationId;
  const conversationAgentId = detail.conversation.currentExecutorAgentId
    ?? detail.task.delegateAgentId
    ?? detail.task.ownerId;
  const conversationAgent = agents.find((agent) => agent.id === conversationAgentId);
  const agentsSettings = messages(language).agentsSettings;
  const conversationAgentName = conversationAgent ? agentListDisplayName(conversationAgent, agentsSettings) : undefined;
  const activeExecutor = activeRun?.executorKind === 'agent'
    ? agents.find((agent) => agent.id === (activeRun.executorRef.agentId ?? detail.conversation.currentExecutorAgentId))
    : undefined;
  const activeExecutorName = activeExecutor ? agentListDisplayName(activeExecutor, agentsSettings) : undefined;
  const taskWorkspaceOpen = Boolean(
    conversationConversationId
    && workspacePanes[conversationConversationId]?.open,
  );
  const referenceContext = detail.context.filter((item) => item.role !== 'deliverable');
  const linkedAutomations = automationList?.automations.filter((automation) => automation.action.kind === 'task_command' && automation.action.taskId === taskId) ?? [];
  const taskSchedules = linkedAutomations.filter((automation) => automation.trigger.kind === 'schedule' && automation.action.kind === 'task_command' && automation.action.command.type === 'start');
  const nextScheduledRun = taskSchedules.filter((item) => item.enabled && item.state.nextRunAtMs !== undefined)
    .map((item) => item.state.nextRunAtMs!)
    .sort((left, right) => left - right)[0];
  const saveScheduledAutomation = (automation: Automation) => {
    void mutateAutomations((current) => ({ automations: [automation, ...(current?.automations ?? []).filter((item) => item.id !== automation.id)] }), { revalidate: false });
  };
  const editSchedule = (automation: Automation) => {
    setEditingSchedule(automation);
    setScheduleDialogOpen(true);
  };
  const openSchedule = () => {
    if (!automationList) return;
    if (taskSchedules.length === 1) editSchedule(taskSchedules[0]);
    else if (taskSchedules.length > 1) {
      if (schedulePanelRef.current) schedulePanelRef.current.open = true;
      setSearchParams((current) => setTaskPanelOpen(current, 'schedule', true), { preventScrollReset: true });
      schedulePanelRef.current?.scrollIntoView({ block: 'start', behavior: 'smooth' });
      schedulePanelRef.current?.focus({ preventScroll: true });
    } else {
      setEditingSchedule(null);
      setScheduleDialogOpen(true);
    }
  };
  const linkedSessions = detail.sessions.filter((session, index, sessions) => sessions.findIndex((entry) => entry.conversationId === session.conversationId) === index);
  const expectedOutputs = detail.task.contract?.expectedOutputs ?? [];
  const constraints = detail.task.contract?.constraints ?? [];
  const hasSupportingContext = constraints.length > 0;
  const recentlyChanged = (...fields: TaskChangedEvent['changedFields']): boolean => Boolean(
    recentChange?.changedFields.some((field) => fields.includes(field)),
  );
  const commandPending = pendingOperations.has('command');
  const deletePending = pendingOperations.has('delete');
  const deleteBlocked = activeRun !== undefined;

  const showResults = () => {
    setInfoOpen(false);
    setMobilePane('overview');
    resultsRef.current?.scrollIntoView({ block: 'start', behavior: 'smooth' });
    resultsRef.current?.focus({ preventScroll: true });
  };
  const discussWithPersonal = () => {
    navigate('/assistant', {
      state: {
        attachTaskContext: {
          kind: 'task' as const,
          sourceId: detail.task.id,
          expectedVersion: String(detail.task.version),
          title: detail.task.title,
        },
      },
    });
  };
  const hasInlineWait = detail.allowedCommands.includes('resolve_wait') && !pausedWait && detail.waits.some(
    (wait) => (wait.kind === 'user_input' || (wait.kind === 'approval' && typeof wait.condition.capability === 'string'))
      && wait.condition.type !== 'connection',
  );
  const hasDeliveryContent = hasTaskDeliveryContent(detail);
  const hasExecutionReport = Boolean(latestReceipt) || detail.receipts.length > 0;
  const isTerminal = detail.status === 'completed' || detail.status === 'cancelled';
  const showCurrentAction = Boolean(
    detail.presentation.status === 'waiting_user'
    || detail.waits.length > 0
    || detail.attention.length > 0
    || (detail.oneShotFollowUps?.length ?? 0) > 0
    || activeRun
    || statusKey === 'failed'
    || (isTerminal && !latestReceipt),
  );
  const goalDominates = !hasDeliveryContent && !hasInlineWait && !showCurrentAction;

  const taskChatLabel = language === 'zh' ? '任务会话' : 'Task conversation';
  const mobilePaneSwitcher = (
    <div className="inline-flex rounded-lg bg-surface-inset p-0.5" role="tablist" aria-label={language === 'zh' ? '切换视图' : 'Switch view'}>
      <button
        type="button"
        role="tab"
        aria-selected={mobilePane === 'overview'}
        className={cn('rounded-md px-3 py-1 text-xs font-medium transition-colors', mobilePane === 'overview' ? 'bg-surface-panel text-fg shadow-xs' : 'text-fg-muted hover:text-fg')}
        onClick={() => setMobilePane('overview')}
      >
        {language === 'zh' ? '概览' : 'Overview'}
      </button>
      <button
        type="button"
        role="tab"
        aria-selected={mobilePane === 'chat'}
        className={cn('inline-flex items-center gap-1.5 rounded-md px-3 py-1 text-xs font-medium transition-colors', mobilePane === 'chat' ? 'bg-surface-panel text-fg shadow-xs' : 'text-fg-muted hover:text-fg')}
        onClick={() => setMobilePane('chat')}
      >
        {language === 'zh' ? '对话' : 'Chat'}
        {activeRun ? <span className="size-1.5 rounded-full bg-accent" aria-hidden /> : null}
      </button>
    </div>
  );

  const descriptionEditor = (
    <div className={cn(recentlyChanged('body') && 'task-detail-live-update')}>
      {editingDescription ? (
        <textarea
          autoFocus
          data-task-inline-editor
          rows={5}
          value={descriptionDraft}
          onChange={(event) => setDescriptionDraft(event.target.value)}
          onBlur={() => void saveDescriptionOnBlur()}
          onKeyDown={(event) => {
            if (event.key === 'Escape') {
              event.preventDefault();
              event.stopPropagation();
              skipDescriptionSaveRef.current = true;
              setDescriptionDraft(detail.task.body ?? detail.task.contract?.objective ?? '');
              setEditingDescription(false);
              queueMicrotask(() => { skipDescriptionSaveRef.current = false; });
            }
          }}
          className="mt-2 w-full resize-y rounded-lg bg-surface-hover px-3 py-2 text-sm leading-6 text-fg outline-none ring-2 ring-accent/20 focus:ring-accent/50"
        />
      ) : (
        <div className="mt-2">
          {objective && objective !== detail.task.title
            ? <TaskExpandableContent content={objective} contentKey={`${taskId}:description`} language={language} />
            : <p className="text-sm leading-6 text-fg-muted">{copy.noTaskDescription}</p>}
          <button type="button" className="mt-2 rounded-md px-2 py-1 text-xs text-accent hover:bg-surface-hover focus-visible:bg-surface-hover" onClick={() => { const draft = detail.task.body ?? detail.task.contract?.objective ?? ''; initialDescriptionDraftRef.current = draft; descriptionEditBaseRef.current = { value: detail.task.body ?? '', version: detail.task.version }; setEditConflict(null); setDescriptionDraft(draft); setEditingDescription(true); }}>{language === 'zh' ? '编辑说明' : 'Edit description'}</button>
        </div>
      )}
      {editConflict === 'description' ? (
        <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-warning" role="alert">
          <span>{language === 'zh' ? 'Agent 在你编辑期间更新了描述。' : 'The Agent updated the description while you were editing.'}</span>
          <button type="button" className="rounded-md bg-surface-hover px-2 py-1 text-fg" onClick={() => { setDescriptionDraft(detail.task.body ?? ''); setEditConflict(null); setEditingDescription(false); }}>{language === 'zh' ? '使用 Agent 版本' : 'Use Agent version'}</button>
          <button type="button" className="rounded-md bg-accent-soft px-2 py-1 text-accent-fg" onClick={() => void savePatch({ body: descriptionDraft.trim() || null }).then((saved) => { if (saved) { setEditConflict(null); setEditingDescription(false); } })}>{language === 'zh' ? '保留我的修改' : 'Keep my changes'}</button>
        </div>
      ) : null}
    </div>
  );

  return (
    <div
      ref={splitPaneRef}
      className={`@container/task-detail flex h-full min-h-0 flex-col overflow-hidden ${resizingPanels ? 'cursor-col-resize select-none' : ''}`}
      style={{ '--task-chat-panel-width': `${chatPanelPercent}%` } as CSSProperties}
    >
      <div className="shrink-0 border-b border-edge-subtle bg-surface-panel px-4 py-2 @min-[52.5rem]/task-detail:hidden">{mobilePaneSwitcher}</div>
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden @min-[52.5rem]/task-detail:flex-row">
      <div className={cn('task-detail-scroll min-h-0 min-w-0 flex-1 flex-col overflow-y-auto overscroll-contain bg-surface-base @min-[52.5rem]/task-detail:flex', mobilePane === 'overview' ? 'flex' : 'hidden')}>
      <header ref={heroRef} className={cn('shrink-0 px-4 pt-4 pb-2.5 sm:px-6 sm:pt-5 sm:pb-3', recentlyChanged('title') && 'task-detail-live-update')}>
        <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2.5">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2 text-xs text-fg-muted">
              {projectName ? <span className="inline-flex items-center gap-1.5"><FolderKanban className="size-3.5" aria-hidden />{projectName}</span> : null}
              {projectName ? <span aria-hidden="true">/</span> : null}<span>{copy.taskLabel}</span>
              {recentChange ? (
                <span className="rounded-full bg-accent-soft px-2 py-0.5 text-[11px] font-medium text-accent-fg" role="status">
                  {recentChange.source === 'agent'
                    ? (language === 'zh' ? 'Agent 刚刚更新' : 'Updated by Agent')
                    : (language === 'zh' ? '执行结果已同步' : 'Execution result synced')}
                </span>
              ) : null}
            </div>
            {editingTitle ? (
              <textarea
                autoFocus
                data-task-inline-editor
                aria-label={language === 'zh' ? '任务标题' : 'Task title'}
                rows={2}
                value={titleDraft}
                onFocus={(event) => {
                  if (titleEditBaseRef.current?.value === titleDraft) {
                    event.currentTarget.setSelectionRange(0, 0);
                    event.currentTarget.scrollTop = 0;
                  }
                }}
                onChange={(event) => setTitleDraft(event.target.value)}
                onBlur={() => void saveTitle()}
                onKeyDown={(event) => {
                  if (event.nativeEvent.isComposing) return;
                  if (event.key === 'Escape') {
                    event.preventDefault();
                    event.stopPropagation();
                    cancelTitleEdit();
                  } else if (event.key === 'Enter' && !event.shiftKey) {
                    event.preventDefault();
                    event.currentTarget.blur();
                  }
                }}
                className="mt-2 block max-h-56 min-h-14 w-full max-w-3xl resize-none overflow-y-auto bg-transparent p-0 text-xl font-semibold leading-7 tracking-tight text-fg sm:text-2xl outline-none [field-sizing:content]"
              />
            ) : (
              <TaskExpandableContent content={detail.task.title} contentKey={`${taskId}:title`} language={language} previewHeight={56} className="mt-1.5 max-w-3xl">
                <h1 className="break-words text-xl font-semibold leading-7 tracking-tight text-fg sm:text-2xl">
                  <button type="button" className="max-w-full whitespace-pre-wrap break-words [overflow-wrap:anywhere] rounded-sm text-left outline-none hover:bg-surface-hover/60 focus-visible:ring-2 focus-visible:ring-accent/40" title={detail.task.title} onClick={beginTitleEdit}>{detail.task.title}</button>
                </h1>
              </TaskExpandableContent>
            )}
            {editConflict === 'title' ? (
              <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-warning" role="alert">
                <span>{language === 'zh' ? 'Agent 在你编辑期间更新了标题。' : 'The Agent updated the title while you were editing.'}</span>
                <button type="button" className="rounded-md bg-surface-hover px-2 py-1 text-fg" onClick={cancelTitleEdit}>{language === 'zh' ? '使用 Agent 版本' : 'Use Agent version'}</button>
                <button type="button" className="rounded-md bg-accent-soft px-2 py-1 text-accent-fg" disabled={pendingOperations.has('title')} onClick={() => void saveTitle(true)}>{language === 'zh' ? '保留我的修改' : 'Keep my changes'}</button>
              </div>
            ) : null}
          </div>
          <span className={cn('shrink-0 rounded-full px-2.5 py-1 text-xs font-medium', detailStatusTone(statusKey))}>{statusLabel}</span>
        </div>
        <div className="mt-2.5 flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-fg-muted">
          <span className="inline-flex min-w-0 items-center gap-2">
            {conversationAgentId ? <AgentAvatarDisplay agentId={conversationAgentId} avatar={conversationAgent?.avatar} size={20} className="shrink-0" /> : null}
            <span className="min-w-0 break-words [overflow-wrap:anywhere]">{copy.executorLabel} · {conversationAgentName ?? conversationAgentId ?? copy.unassigned}</span>
          </span>
          <span className="text-fg-subtle">{copy.updatedAt.replace('{{date}}', formatMediumDateTime(detail.task.updatedAt, language))}</span>
        </div>
      </header>
      <TaskDetailToolbar
        taskId={taskId}
        detail={detail}
        statusKey={statusKey}
        language={language}
        copy={copy}
        conversationAgentId={conversationAgentId}
        activeRun={activeRun}
        activeWait={activeWait}
        pausedWait={pausedWait}
        canStart={canStart}
        canPause={canPause}
        canReopen={canReopen}
        hasDeliveryContent={hasDeliveryContent}
        automationListLoaded={Boolean(automationList)}
        taskSchedules={taskSchedules}
        infoOpen={infoOpen}
        commandPending={commandPending}
        deletePending={deletePending}
        deleteBlocked={deleteBlocked}
        error={error}
        onExecute={(command) => void execute(command)}
        onResume={() => void handleResume()}
        onCancelTask={() => void handleCancelTask()}
        onRetry={(runId) => void retry(runId)}
        onShowResults={showResults}
        onInspectPendingIssue={() => { setInfoOpen(false); setMobilePane('overview'); currentActionRef.current?.focus(); }}
        onNavigateToChat={(href) => navigate(href)}
        onDiscussWithPersonal={discussWithPersonal}
        onOpenSchedule={openSchedule}
        onToggleInfo={() => { setMobilePane('overview'); setInfoOpen((open) => !open); }}
        onRequestDelete={() => {
          if (deleteBlocked) {
            setError(copy.deleteActiveTaskBlocked);
            return;
          }
          setDeleteDialogOpen(true);
        }}
      />

      {infoOpen ? (
        <section id="task-info-panel" aria-label={language === 'zh' ? '任务管理' : 'Task management'} className="min-w-0 space-y-4 border-b border-edge-subtle bg-surface-panel/45 p-4 sm:p-5">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-sm font-semibold text-fg">{language === 'zh' ? '任务信息与管理' : 'Task info & settings'}</h2>
            <Button type="button" variant="ghost" className="min-h-8 px-2.5 text-xs" onClick={() => setInfoOpen(false)}>
              {language === 'zh' ? '返回任务' : 'Back to task'}
            </Button>
          </div>

          <section className={cn('rounded-xl bg-surface-panel p-4 sm:p-5', recentlyChanged('status', 'priority', 'dueAt', 'delegateAgentId') && 'task-detail-live-update')}>
            <h3 className="text-sm font-semibold text-fg">{copy.taskProperties}</h3>
            <div className="mt-3 grid gap-3 sm:grid-cols-2">
              <TaskPriorityField value={detail.task.priority} disabled={pendingOperations.has('priority')} label={copy.priority} labels={copy.priorityLabels} onChange={changePriority} />
              <TaskDueDateField value={dateInputValue(detail.task.dueAt)} disabled={pendingOperations.has('dueAt')} label={copy.dueDate} onChange={changeDueDate} />
              <TaskExecutorField value={detail.conversation.currentExecutorAgentId ?? ''} disabled={pendingOperations.has('delegateAgentId')} label={copy.executorLabel} unassignedLabel={copy.unassigned} agents={agents} language={language} onChange={switchExecutor} />
            </div>
          </section>

          <section className="rounded-xl bg-surface-panel p-4 sm:p-5">
            <h3 className="text-sm font-semibold text-fg">{copy.taskDescription}</h3>
            {descriptionEditor}
            {expectedOutputs.length > 0 ? (
              <div className="mt-4 border-t border-edge-subtle pt-4">
                <h4 className="text-xs font-medium text-fg-muted">{copy.expectedOutputs}</h4>
                <div className="mt-2"><TextList contentKey={`${taskId}:info:expectedOutputs`} items={expectedOutputs} empty={copy.noDefinition} /></div>
              </div>
            ) : null}
            {hasSupportingContext ? (
              <div className={cn('mt-4 border-t border-edge-subtle pt-4 space-y-3', recentlyChanged('contract') && 'task-detail-live-update')}>
                <h4 className="text-xs font-medium text-fg-muted">{language === 'zh' ? '执行边界与背景' : 'Execution boundaries & context'}</h4>
                {constraints.length > 0 ? <details><summary className="cursor-pointer text-xs font-medium text-fg-muted hover:text-fg">{copy.constraints}</summary><div className="mt-2"><TextList contentKey={`${taskId}:constraints`} items={constraints} empty={copy.noDefinition} /></div></details> : null}
              </div>
            ) : null}
          </section>

          <details className="rounded-xl bg-surface-panel p-4 sm:p-5">
            <summary className="cursor-pointer text-sm font-semibold text-fg">{language === 'zh' ? '关联内容与上下文' : 'Related work & context'}</summary>
            {(linkedSessions.length > 0 || linkedAutomations.length > 0) ? <div className="mt-3 grid gap-3 sm:grid-cols-2">
              {linkedSessions.length > 0 ? <div className="rounded-lg bg-surface-hover p-3"><h4 className="text-xs font-medium text-fg-muted">{language === 'zh' ? `对话 · ${linkedSessions.length}` : `Conversations · ${linkedSessions.length}`}</h4><TaskExpandableList contentKey={`${taskId}:sessions`} language={language} className="mt-2">{linkedSessions.map((session) => <li key={session.id}><Link className="block break-words [overflow-wrap:anywhere] text-sm text-accent hover:underline" to={session.conversationId === conversationConversationId ? taskChatHref(taskId) : `/chat/${encodeURIComponent(session.conversationId)}`}>{session.conversationId === conversationConversationId ? (language === 'zh' ? '当前执行对话' : 'Current execution chat') : session.role === 'discussion' ? (language === 'zh' ? '关联讨论' : 'Linked discussion') : (language === 'zh' ? '历史执行对话' : 'Earlier execution chat')}</Link></li>)}</TaskExpandableList></div> : null}
              {linkedAutomations.length > 0 ? <div className="rounded-lg bg-surface-hover p-3"><h4 className="text-xs font-medium text-fg-muted">{language === 'zh' ? `自动化 · ${linkedAutomations.length}` : `Automations · ${linkedAutomations.length}`}</h4><TaskExpandableList contentKey={`${taskId}:automations`} language={language} className="mt-2">{linkedAutomations.map((automation) => <li key={automation.id}><Link className="block break-words [overflow-wrap:anywhere] text-sm text-accent hover:underline" to={`/tasks/automations?automation=${encodeURIComponent(automation.id)}`}>{automation.name}</Link></li>)}</TaskExpandableList></div> : null}
            </div> : <p className="mt-2 text-sm text-fg-muted">{language === 'zh' ? '还没有关联内容' : 'No related work yet'}</p>}
            {referenceContext.length > 0 ? <div className={cn('mt-4 border-t border-edge-subtle pt-4', recentlyChanged('context') && 'task-detail-live-update')}><h4 className="text-xs font-medium text-fg-muted">{copy.contextUsed}</h4><ul className="mt-2 grid gap-2 sm:grid-cols-2">{referenceContext.map((item) => <li key={item.id} className="min-w-0 rounded-lg bg-surface-hover p-2.5"><span className="text-[11px] text-fg-subtle">{copy.contextRoleLabels[item.role]} · {copy.contextKindLabels[item.targetKind]}</span>{item.targetKind === 'url' && /^https?:\/\//.test(item.targetId) ? <a className="mt-1 block break-all text-sm text-accent hover:underline" href={item.targetId} target="_blank" rel="noreferrer">{item.title ?? item.targetId}</a> : <p className="mt-1 break-words text-sm text-fg">{item.title ?? item.targetId}</p>}</li>)}</ul></div> : null}
            <div className="mt-4 border-t border-edge-subtle pt-3"><PageContextCaptureButton resource={{ kind: 'task', id: detail.task.id, revision: String(detail.task.version) }} disabled={editingTitle || editingDescription || pendingOperations.size > 0} /></div>
          </details>
        </section>
      ) : null}

      <section className="min-w-0 space-y-4 p-4 sm:p-5">
          {showCurrentAction ? (
            <TaskCurrentAction ref={currentActionRef} detail={detail} executorName={activeExecutorName} language={language} showDiscussAction={false} onUpdated={(updated) => { void mutateDetail(updated, { revalidate: false }); }} />
          ) : null}
          <TaskLiveActivityPanel key={`live:${taskId}`} taskId={taskId} active={Boolean(activeRun)} language={language} />
          <TaskExternalActions key={taskId} taskId={taskId} language={language} />
          <TaskDelegationBoundary contract={detail.task.contract} dueAt={detail.task.dueAt} language={language} />

          {hasDeliveryContent ? (
            <section data-task-section="results" ref={resultsRef} tabIndex={-1} aria-labelledby="task-results-heading" className="scroll-mt-24 space-y-3">
              <TaskDeliverySummary detail={detail} language={language} />

              {hasExecutionReport ? (
                <TaskDetailDisclosure
                  panelId="report"
                  chevron
                  defaultOpen={false}
                  className="rounded-xl bg-surface-panel px-4 py-3"
                  summaryClassName="cursor-pointer rounded-sm text-xs font-medium text-fg-muted hover:text-fg"
                  title={language === 'zh' ? '查看执行与验证详情' : 'Execution & verification details'}
                >
                  <div className="mt-3">
                    <TaskExecutionReport key={latestReceipt?.runId ?? taskId} detail={detail} language={language} />
                  </div>
                </TaskDetailDisclosure>
              ) : null}
            </section>
          ) : null}

          {!automationList && !automationListError ? <Skeleton className="h-9 rounded-lg" /> : null}
          {automationListError ? <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-danger"><span>{language === 'zh' ? '无法读取执行计划，请重试后再设置时间。' : 'Could not load schedules. Retry before setting a time.'}</span><Button variant="ghost" onClick={() => void mutateAutomations()}>{language === 'zh' ? '重试' : 'Retry'}</Button></div> : null}
          {taskSchedules.length > 0 ? (
            <TaskDetailDisclosure panelId="schedule" chevron defaultOpen ref={schedulePanelRef} tabIndex={-1} aria-label={language === 'zh' ? '执行时间' : 'Execution schedule'} className="scroll-mt-24 rounded-xl bg-surface-panel p-4" summaryClassName="cursor-pointer rounded-sm text-sm text-fg-muted" title={<>{language === 'zh' ? '执行时间' : 'Execution schedule'} · {taskSchedules.length}{nextScheduledRun !== undefined ? ` · ${language === 'zh' ? '下次执行：' : 'Next run: '}${formatMediumDateTime(nextScheduledRun, language)}` : ''}</>}>
              <div className="mt-3"><TaskSchedulePanel schedules={taskSchedules} language={language} onEdit={editSchedule} onUpdated={saveScheduledAutomation} /></div>
            </TaskDetailDisclosure>
          ) : null}

          {goalDominates ? (
            <section className="rounded-xl bg-surface-panel p-4 sm:p-5">
              <h2 className="text-sm font-semibold text-fg">{language === 'zh' ? '任务目标' : 'Task goal'}</h2>
              <TaskExpandableContent content={detail.task.contract?.objective || detail.task.title} contentKey={`${taskId}:goal`} language={language} markdown={false} previewHeight={96} className="mt-2.5 text-sm leading-6 text-fg" />
              {expectedOutputs.length > 0 ? (
                <div className="mt-4 border-t border-edge-subtle pt-3">
                  <h3 className="text-xs font-medium text-fg-muted">{copy.expectedOutputs}</h3>
                  <div className="mt-2"><TextList contentKey={`${taskId}:expectedOutputs`} items={expectedOutputs} empty={copy.noDefinition} /></div>
                </div>
              ) : null}
              {objective && objective !== (detail.task.contract?.objective || detail.task.title) ? (
                <div className="mt-4 border-t border-edge-subtle pt-3">
                  <h3 className="text-xs font-medium text-fg-muted">{copy.taskDescription}</h3>
                  {descriptionEditor}
                </div>
              ) : null}
            </section>
          ) : (
            <TaskDetailDisclosure
              panelId="goal"
              chevron
              defaultOpen={false}
              className="rounded-xl bg-surface-panel px-4 py-3"
              summaryClassName="cursor-pointer rounded-sm text-xs font-medium text-fg-muted hover:text-fg"
              title={language === 'zh' ? '任务目标与背景' : 'Task goal & context'}
            >
              <div className="mt-3 space-y-3 border-t border-edge-subtle pt-3">
                <TaskExpandableContent content={detail.task.contract?.objective || detail.task.title} contentKey={`${taskId}:goal`} language={language} markdown={false} previewHeight={96} className="text-sm leading-6 text-fg" />
                {expectedOutputs.length > 0 ? (
                  <div>
                    <h3 className="text-xs font-medium text-fg-muted">{copy.expectedOutputs}</h3>
                    <div className="mt-1.5"><TextList contentKey={`${taskId}:expectedOutputs`} items={expectedOutputs} empty={copy.noDefinition} /></div>
                  </div>
                ) : null}
                {objective && objective !== (detail.task.contract?.objective || detail.task.title) ? descriptionEditor : null}
              </div>
            </TaskDetailDisclosure>
          )}
        </section>
      </div>

      <div
        role="separator"
        aria-orientation="vertical"
        aria-label={language === 'zh' ? '调整任务信息和 Agent 对话的宽度' : 'Resize task details and Agent chat'}
        aria-valuemin={30}
        aria-valuemax={60}
        aria-valuenow={Math.round(chatPanelPercent)}
        tabIndex={0}
        onPointerDown={beginPanelResize}
        onKeyDown={resizePanelsWithKeyboard}
        onDoubleClick={() => commitChatPanelPercent(DEFAULT_TASK_CHAT_PANEL_PERCENT)}
        className="hidden w-2 shrink-0 cursor-col-resize touch-none bg-surface-panel outline-none focus-visible:bg-accent-soft @min-[52.5rem]/task-detail:block"
      />

      <aside aria-label={taskChatLabel} className={cn('min-h-0 min-w-0 flex-col bg-surface-panel @min-[52.5rem]/task-detail:flex @min-[52.5rem]/task-detail:flex-none @min-[52.5rem]/task-detail:w-[clamp(22rem,var(--task-chat-panel-width),calc(100%-30.5rem))]', mobilePane === 'chat' ? 'flex flex-1' : 'hidden')}>
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-edge-subtle px-4 py-3">
          <div className="flex min-w-0 items-center gap-2">
            <h2 className="text-sm font-medium text-fg">{taskChatLabel}</h2>
            <span className="hidden rounded-md bg-surface-inset px-1.5 py-0.5 text-[11px] font-medium text-fg-subtle sm:inline-flex">
              {language === 'zh' ? '支持随时追问' : 'Follow-up ready'}
            </span>
          </div>
          <div className="flex items-center gap-1">
          {linkedSessions.length > 1 ? <DropdownMenu.Root>
            <DropdownMenu.Trigger asChild><Button type="button" variant="ghost" className="h-8 px-2 text-xs">{language === 'zh' ? `${linkedSessions.length} 段对话` : `${linkedSessions.length} conversations`}</Button></DropdownMenu.Trigger>
            <DropdownMenu.Portal><DropdownMenu.Content align="end" sideOffset={6} className="z-[100] min-w-52 rounded-lg border border-edge bg-surface-overlay p-1 shadow-popover">
              {linkedSessions.map((session) => <DropdownMenu.Item key={session.id} asChild><Link className="block rounded-md px-3 py-2 text-sm text-fg outline-none hover:bg-surface-hover focus:bg-surface-hover" to={session.conversationId === conversationConversationId ? taskChatHref(taskId) : `/chat/${encodeURIComponent(session.conversationId)}`}>{session.conversationId === conversationConversationId ? (language === 'zh' ? '当前执行对话' : 'Current execution chat') : session.role === 'discussion' ? (language === 'zh' ? '关联讨论' : 'Linked discussion') : (language === 'zh' ? '历史执行对话' : 'Earlier execution chat')}</Link></DropdownMenu.Item>)}
            </DropdownMenu.Content></DropdownMenu.Portal>
          </DropdownMenu.Root> : null}
          {conversationConversationId ? <>
            <Button type="button" variant="ghost" className={cn('size-8 p-0', taskWorkspaceOpen && 'bg-surface-hover text-fg')} aria-label={language === 'zh' ? '项目文件' : 'Project files'} aria-pressed={taskWorkspaceOpen} onClick={() => useRightWorkspaceStore.getState().openFiles(conversationConversationId)}><FolderOpen className="size-4" aria-hidden /></Button>
            <Button asChild variant="ghost" className="size-8 p-0"><Link to={taskChatHref(taskId)} aria-label={language === 'zh' ? '全屏打开对话' : 'Open chat full screen'}><ExternalLink className="size-4" aria-hidden /></Link></Button>
          </> : null}
          </div>
        </div>
        {conversationConversationId ? (
          <>
            {(detail.status === 'running' || detail.status === 'failed' || detail.status === 'completed') ? (
              <div
                aria-label={language === 'zh' ? '快捷追问' : 'Quick follow-ups'}
                className="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-edge-subtle bg-surface-base/60 px-3.5 py-2"
              >
                {(detail.status === 'running'
                  ? (language === 'zh'
                    ? ['补充关键对比细节', '结果整理成表格']
                    : ['Include key details', 'Summarize as a table'])
                  : detail.status === 'failed'
                    ? (language === 'zh'
                      ? ['基于已有进展直接总结', '跳过卡住的步骤继续']
                      : ['Summarize confirmed progress', 'Skip the failed step and continue'])
                    : (language === 'zh'
                      ? ['展开补充细节', '整理为项目笔记']
                      : ['Expand with more details', 'Save as a project note'])
                ).map((chip) => (
                  <button
                    key={chip}
                    type="button"
                    disabled={commandPending}
                    onClick={() => void handleQuickFollowUp(chip)}
                    className="rounded-full border border-edge bg-surface-panel px-2.5 py-1 text-[11px] font-medium text-fg-muted transition-colors hover:border-edge-strong hover:bg-surface-hover hover:text-fg disabled:opacity-50"
                  >
                    {chip}
                  </button>
                ))}
              </div>
            ) : null}
            <div className="min-h-0 flex-1"><ChatPage embedded conversationId={conversationConversationId} taskId={taskId} /></div>
          </>
        ) : (
          <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 p-6 text-center">
            {awaitingAssignment ? (
              <p className="text-sm text-fg-muted">{language === 'zh' ? '分配执行者后即可创建会话。' : 'Assign an executor to create a conversation.'}</p>
            ) : (
              <>
                {conversationError ? (
                  <p className="text-sm text-danger" role="alert">{language === 'zh' ? '任务会话创建失败' : 'Could not create task conversation'}</p>
                ) : null}
                <Button variant="primary" disabled={conversationLoading} onClick={() => void createConversation()}>
                  {conversationLoading ? <LoaderCircle className="size-4 animate-spin" aria-hidden /> : <MessageSquare className="size-4" aria-hidden />}
                  {conversationLoading
                    ? (language === 'zh' ? '正在创建会话' : 'Creating conversation')
                    : conversationError
                      ? (language === 'zh' ? '重试创建' : 'Retry creation')
                      : (language === 'zh' ? '创建会话' : 'Create conversation')}
                </Button>
              </>
            )}
          </div>
        )}
      </aside>
      </div>
      {scheduleDialogOpen ? <TaskScheduleDialog key={`${taskId}:${editingSchedule?.id ?? 'new'}`} automation={editingSchedule ?? undefined} taskId={taskId} taskTitle={detail.task.title} projectId={detail.task.projectId} executorAgentId={conversationAgentId} language={language} onClose={() => setScheduleDialogOpen(false)} onCreated={saveScheduledAutomation} /> : null}
      <ConfirmDialog
        open={deleteDialogOpen}
        title={copy.deleteTaskTitle}
        description={copy.deleteTaskDescription.replace('{{title}}', detail.task.title)}
        confirmLabel={copy.confirmDeleteTask}
        cancelLabel={copy.keepTask}
        destructive
        onConfirm={() => {
          setDeleteDialogOpen(false);
          void removeTask();
        }}
        onCancel={() => setDeleteDialogOpen(false)}
      />
    </div>
  );
}
