import { TaskAcceptancePanel } from '@/features/tasks/task-acceptance-panel';
import { TaskDeliverySummary, hasTaskDeliveryContent } from '@/features/tasks/task-delivery-summary';
import { TaskDetailDisclosure, setTaskPanelOpen } from '@/features/tasks/task-detail-disclosure';
import { TaskExecutionReport } from '@/features/tasks/task-execution-report';
import { TaskPhaseHistory } from '@/features/tasks/task-phase-history';
import { TaskSchedulePanel } from '@/features/tasks/task-schedule-panel';
import { TaskScheduleDialog } from '@/features/tasks/task-schedule-dialog';
import { TaskCurrentAction } from '@/features/tasks/task-current-action';
import { TaskDelegationBoundary } from '@/features/tasks/task-delegation-boundary';
import { TaskExternalActions } from '@/features/tasks/task-external-actions';
import { TaskHeaderTitle } from '@/features/tasks/task-header-title';
import { findTaskScroller } from '@/features/tasks/task-section-scroll';
import type { TaskChangedEvent, TaskCommand, TaskCriterionReview, TaskPatchRequest, TaskPhase, TaskPriority } from '@xopcai/gateway-contract';
import { taskCheckId, taskRunResultKind } from '@xopcai/gateway-contract';
import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import { ArrowLeft, CalendarClock, CheckCircle2, Circle, ExternalLink, Eye, FolderKanban, FolderOpen, LoaderCircle, MessageSquare, MoreHorizontal, Pause, Play, RefreshCw, RotateCcw, SlidersHorizontal, Square, Trash2, XCircle } from 'lucide-react';
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react';
import { Link, useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import useSWR from 'swr';

import { TaskExpandableContent } from '@/features/tasks/task-expandable-content';
import { TaskExpandableList } from '@/features/tasks/task-expandable-list';
import { automationApi, type Automation } from '@/features/automations/automation-api';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { DatePicker } from '@/components/ui/date-picker';
import { Select, SelectOption } from '@/components/ui/popover-select';
import { Skeleton } from '@/components/ui/skeleton';
import { TaskDetailSkeleton } from '@/features/tasks/task-detail-skeleton';
import { fetchChatAgents, type ChatAgentOption } from '@/features/chat/agent-selection/chat-agents-api';
import { ChatPage } from '@/features/chat/chat-page';
import { fetchProjectOperatingView } from '@/features/projects/api';
import { AgentAvatarDisplay } from '@/features/settings/agents/agent-avatar-display';
import { agentListDisplayName } from '@/features/settings/agents/agent-display-names';
import { messages } from '@/i18n/messages';
import { DependencyPicker, type DependencyCandidate } from '@/features/tasks/dependency-picker';
import { taskChatHref, taskDetailModalHref } from '@/features/tasks/task-detail-route';
import { cancelTaskRun, commandTask, deleteTask, handoffTask, retryTask, reviewTaskCriterion, updateTask, updateTaskDependencies, type TaskDetail } from '@/features/tasks/home-api';
import { taskRetryMessage } from '@/features/tasks/home-task-actions';
import { taskCopy } from '@/features/tasks/task-copy';
import { currentTaskReceipt, detailStatusKey, detailStatusTone, summarizeTaskCriteria } from '@/features/tasks/task-detail-summary';
import { formatTaskPhase, formatTaskRawStatus } from '@/features/tasks/task-status';
import { hasTaskEditConflict, optimisticallyPatchTask, type TaskEditBase } from '@/features/tasks/task-detail-sync';
import { useTaskDetail } from '@/features/tasks/use-task-detail';
import { useRightWorkspaceStore } from '@/stores/right-workspace-store';
import { formatMediumDateTime } from '@/lib/date-formatters';
import { cn } from '@/lib/cn';
import { safeInternalReturnPath, withReturnTo } from '@/lib/navigation-return';
import { useGatewayStore } from '@/stores/gateway-store';
import { useLocaleStore } from '@/stores/locale-store';
import { usePageHeaderStore } from '@/stores/page-header-store';
import { PageContextCaptureButton } from '@/features/chat/context/page-context-capture-button';

function phaseLabel(phase: TaskPhase, language: 'en' | 'zh'): string {
  return formatTaskPhase(phase, language);
}

function dateInputValue(timestamp: number | undefined): string {
  if (timestamp === undefined) return '';
  const date = new Date(timestamp);
  const local = new Date(date.getTime() - date.getTimezoneOffset() * 60_000);
  return local.toISOString().slice(0, 10);
}

function dueAtFromInput(value: string): number | null {
  return value ? new Date(`${value}T23:59:59.999`).getTime() : null;
}

const TASK_PHASES: TaskPhase[] = ['backlog', 'ready', 'active', 'review', 'closed'];
const TASK_PRIORITIES: TaskPriority[] = ['low', 'normal', 'high', 'critical'];

const TaskPhaseField = memo(function TaskPhaseField({
  value,
  disabled,
  canMove,
  canApprove,
  canReopen,
  language,
  label,
  onChange,
}: {
  value: TaskPhase;
  disabled: boolean;
  canMove: boolean;
  canApprove: boolean;
  canReopen: boolean;
  language: 'en' | 'zh';
  label: string;
  onChange: (phase: TaskPhase) => void;
}) {
  const optionDisabled = (phase: TaskPhase) => phase !== value && (
    !canMove && !(phase === 'closed' ? canApprove : value === 'closed' && canReopen)
  );
  return <label className="grid gap-1.5 text-xs text-fg-muted"><span>{label}</span><Select triggerClassName="border-0 bg-surface-hover shadow-none focus-visible:ring-2 focus-visible:ring-accent/30" contentClassName="border-0" value={value} disabled={disabled} onChange={(event) => onChange(event.target.value as TaskPhase)}>{TASK_PHASES.map((phase) => <SelectOption key={phase} value={phase} disabled={optionDisabled(phase)}>{phaseLabel(phase, language)}</SelectOption>)}</Select></label>;
});

const TaskPriorityField = memo(function TaskPriorityField({
  value,
  disabled,
  label,
  labels,
  onChange,
}: {
  value: TaskPriority;
  disabled: boolean;
  label: string;
  labels: Record<TaskPriority, string>;
  onChange: (priority: TaskPriority) => void;
}) {
  return <label className="grid gap-1.5 text-xs text-fg-muted"><span>{label}</span><Select triggerClassName="border-0 bg-surface-hover shadow-none focus-visible:ring-2 focus-visible:ring-accent/30" contentClassName="border-0" value={value} disabled={disabled} onChange={(event) => onChange(event.target.value as TaskPriority)}>{TASK_PRIORITIES.map((priority) => <SelectOption key={priority} value={priority}>{labels[priority]}</SelectOption>)}</Select></label>;
});

const TaskDueDateField = memo(function TaskDueDateField({
  value,
  disabled,
  label,
  onChange,
}: {
  value: string;
  disabled: boolean;
  label: string;
  onChange: (value: string) => void;
}) {
  return <label className="grid gap-1.5 text-xs text-fg-muted"><span>{label}</span><DatePicker disabled={disabled} value={value} onChange={onChange} ariaLabel={label} /></label>;
});

const TaskExecutorField = memo(function TaskExecutorField({
  value,
  disabled,
  label,
  unassignedLabel,
  agents,
  language,
  onChange,
}: {
  value: string;
  disabled: boolean;
  label: string;
  unassignedLabel: string;
  agents: ChatAgentOption[];
  language: 'en' | 'zh';
  onChange: (agentId: string) => void;
}) {
  const { agentsSettings } = messages(language);
  return <label className="grid gap-1.5 text-xs text-fg-muted"><span>{label}</span><Select triggerClassName="border-0 bg-surface-hover shadow-none focus-visible:ring-2 focus-visible:ring-accent/30" contentClassName="border-0" value={value} disabled={disabled} onChange={(event) => onChange(event.target.value)}><SelectOption value="" disabled>{unassignedLabel}</SelectOption>{agents.map((agent) => <SelectOption key={agent.id} value={agent.id}>{agentListDisplayName(agent, agentsSettings)}</SelectOption>)}</Select></label>;
});

const TaskDependenciesField = memo(function TaskDependenciesField({
  candidates,
  selected,
  disabled,
  labels,
  getTaskHref,
  onChange,
}: {
  candidates: DependencyCandidate[];
  selected: TaskDetail['dependencies'];
  disabled: boolean;
  labels: {
    link: string;
    linked: string;
    searchPlaceholder: string;
    noMatches: string;
    noCandidates: string;
    remove: string;
  };
  getTaskHref: (taskId: string) => string;
  onChange: (taskIds: string[]) => void;
}) {
  return <DependencyPicker borderless candidates={candidates} selectedIds={selected.map((task) => task.id)} disabled={disabled} getTaskHref={getTaskHref} onChange={onChange} labels={labels} />;
}, (previous, next) => (
  previous.disabled === next.disabled
  && previous.labels === next.labels
  && previous.getTaskHref === next.getTaskHref
  && previous.onChange === next.onChange
  && previous.candidates.length === next.candidates.length
  && previous.candidates.every((candidate, index) => candidate.id === next.candidates[index]?.id && candidate.title === next.candidates[index]?.title)
  && previous.selected.length === next.selected.length
  && previous.selected.every((task, index) => task.id === next.selected[index]?.id && task.title === next.selected[index]?.title)
));

const TASK_CHAT_PANEL_STORAGE_KEY = 'xopc.taskDetail.chatPanelPercent';
const DEFAULT_TASK_CHAT_PANEL_PERCENT = 42;

function clampTaskChatPanelPercent(percent: number, containerWidth: number): number {
  const minimum = Math.max(30, (352 / Math.max(containerWidth, 1)) * 100);
  const maximum = Math.min(60, ((containerWidth - 488) / Math.max(containerWidth, 1)) * 100);
  if (maximum < minimum) return DEFAULT_TASK_CHAT_PANEL_PERCENT;
  return Math.min(maximum, Math.max(minimum, percent));
}

function readTaskChatPanelPercent(): number {
  try {
    const stored = Number(window.localStorage.getItem(TASK_CHAT_PANEL_STORAGE_KEY));
    return Number.isFinite(stored) && stored >= 30 && stored <= 60
      ? stored
      : DEFAULT_TASK_CHAT_PANEL_PERCENT;
  } catch {
    return DEFAULT_TASK_CHAT_PANEL_PERCENT;
  }
}


type TaskEditConflict = 'title' | 'description' | null;
type TaskPendingOperation = 'command' | 'phase' | 'priority' | 'dueAt' | 'delegateAgentId' | 'dependencies' | 'acceptance' | 'delete' | 'title';

function TextList({ items, empty, contentKey }: {
  items: string[];
  empty: string;
  contentKey: string;
}) {
  const language = useLocaleStore((state) => state.language);
  if (items.length === 0) return <p className="text-sm leading-6 text-fg-muted">{empty}</p>;
  return <TaskExpandableContent content={items.join('\n')} contentKey={contentKey} language={language} previewHeight={144}><ul className="space-y-2">{items.map((item) => {
    return <li key={item} className="flex gap-2 text-sm leading-6 text-fg"><Circle className="mt-1 size-4 shrink-0 text-fg-subtle" /><span className="min-w-0 whitespace-pre-wrap break-words [overflow-wrap:anywhere]">{item}</span></li>;
  })}</ul></TaskExpandableContent>;
}

export type TaskHeaderState = { taskId: string; title?: string; compact: boolean };

export function TaskDetailView({ taskId, presentation, backgroundPath, onDeleted, onHeaderChange }: {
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
  const [acceptanceError, setAcceptanceError] = useState<string | null>(null);
  const [pendingOperations, setPendingOperations] = useState<ReadonlySet<TaskPendingOperation>>(() => new Set());
  const [dependencyCandidates, setDependencyCandidates] = useState<DependencyCandidate[]>([]);
  const [projectName, setProjectName] = useState<string | null>(null);
  const [agents, setAgents] = useState<ChatAgentOption[]>([]);
  const [editingTitle, setEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState('');
  const [editingDescription, setEditingDescription] = useState(false);
  const [descriptionDraft, setDescriptionDraft] = useState('');
  const [chatPanelPercent, setChatPanelPercent] = useState(readTaskChatPanelPercent);
  const [resizingPanels, setResizingPanels] = useState(false);
  const acceptanceRef = useRef<HTMLDetailsElement>(null);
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
  const dependencyPickerLabels = useMemo(() => ({
    link: copy.linkDependencies,
    linked: copy.linkedDependencies,
    searchPlaceholder: copy.dependencySearchPlaceholder,
    noMatches: copy.noDependencyMatches,
    noCandidates: copy.noDependencyCandidates,
    remove: copy.removeDependency,
  }), [copy.dependencySearchPlaceholder, copy.linkDependencies, copy.linkedDependencies, copy.noDependencyCandidates, copy.noDependencyMatches, copy.removeDependency]);
  const dependencySignature = detail?.dependencies
    .map((dependency) => `${dependency.id}:${dependency.title}`)
    .join('\u0000') ?? '';
  const returnPath = useMemo(() => safeInternalReturnPath(
    searchParams.get('returnTo'),
    '/tasks',
    ['/tasks', '/projects', '/chat', '/notes', '/assistant'],
  ), [searchParams]);
  const taskHref = useCallback((relatedTaskId: string) => presentation === 'modal' && backgroundPath
    ? taskDetailModalHref(backgroundPath, relatedTaskId)
    : withReturnTo(`/tasks/${encodeURIComponent(relatedTaskId)}`, returnPath), [backgroundPath, presentation, returnPath]);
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
    setAcceptanceError(null);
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
    const currentDependencies = detail?.dependencies ?? [];
    if (!projectId) {
      projectNameProjectIdRef.current = null;
      setProjectName(null);
      setDependencyCandidates(currentDependencies);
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
      const candidates = new Map<string, DependencyCandidate>();
      for (const task of [...view.tasks, ...currentDependencies]) {
        if (task.id !== taskId) candidates.set(task.id, { id: task.id, title: task.title });
      }
      setDependencyCandidates([...candidates.values()]);
    }).catch(() => {
      if (active) {
        setDependencyCandidates(currentDependencies);
      }
    });
    return () => { active = false; };
  }, [dependencySignature, detail?.task.projectId, taskId]);

  const execute = useCallback(async (command: TaskCommand, operation: TaskPendingOperation = 'command') => {
    const currentDetail = detailRef.current;
    if (!currentDetail) return;
    setOperationPending(operation, true);
    setError(null);
    if (command.type === 'signoff') setAcceptanceError(null);
    try {
      await mutateDetail(await commandTask(taskId, command, currentDetail.task.version), { revalidate: false });
    } catch {
      setError(copy.actionFailed);
      if (command.type === 'signoff') setAcceptanceError(copy.actionFailed);
    } finally {
      setOperationPending(operation, false);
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

  const changePhase = useCallback(async (phase: TaskPhase) => {
    const currentDetail = detailRef.current;
    if (!currentDetail || phase === currentDetail.task.phase) return;
    await execute({ type: 'move', phase }, 'phase');
  }, [execute]);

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

  const saveDependencies = useCallback(async (dependsOnTaskIds: string[]) => {
    const currentDetail = detailRef.current;
    if (!currentDetail) return;
    setOperationPending('dependencies', true);
    setError(null);
    try {
      await mutateDetail(
        await updateTaskDependencies(taskId, dependsOnTaskIds, currentDetail.task.version),
        { revalidate: false },
      );
    } catch {
      setError(copy.dependencyUpdateFailed);
    } finally {
      setOperationPending('dependencies', false);
    }
  }, [copy.dependencyUpdateFailed, mutateDetail, setOperationPending, taskId]);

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

  const reviewCriterion = useCallback(async (currentDetail: TaskDetail, criterionIndex: number, status: TaskCriterionReview['status']) => {
    if (!currentDetail.acceptanceTarget) return false;
    setOperationPending('acceptance', true);
    setAcceptanceError(null);
    setError(null);
    try {
      await mutateDetail(await reviewTaskCriterion(taskId, taskCheckId(taskId, currentDetail.task.latestContractVersion, criterionIndex), status,
        currentDetail.task.version, currentDetail.task.latestContractVersion, currentDetail.acceptanceTarget.id), { revalidate: false });
      return true;
    } catch {
      setAcceptanceError(copy.actionFailed);
      setError(copy.actionFailed);
      void mutateDetail().catch(() => undefined);
      return false;
    } finally {
      setOperationPending('acceptance', false);
    }
  }, [copy.actionFailed, mutateDetail, setOperationPending, taskId]);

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
  const criterionSummaries = summarizeTaskCriteria(detail);
  const allCriteriaPassed = criterionSummaries.length > 0 && criterionSummaries.every((criterion) => criterion.status === 'passed');
  const pausedWait = detail.waits.find((wait) => wait.kind === 'paused');
  const latestReceipt = currentTaskReceipt(detail);
  const statusKey = detailStatusKey(detail);
  const resultKind = latestReceipt ? taskRunResultKind(latestReceipt) : undefined;
  const statusLabel = resultKind && resultKind !== 'passed' && (statusKey === 'failed' || statusKey === 'review')
    ? copy.resultStatuses[resultKind] : copy.detailStatuses[statusKey];
  const objective = detail.task.body?.trim() || detail.task.contract?.objective.trim() || '';
  const canSchedule = detail.allowedCommands.includes('mark_ready');
  const canStart = detail.allowedCommands.includes('start');
  const canPause = detail.allowedCommands.includes('add_wait');
  const canApprove = !activeWait && !activeRun && allCriteriaPassed && detail.presentation.primaryAction?.type === 'review'
    && detail.allowedCommands.includes('close');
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
  const approvalRequired = detail.task.contract?.approvalRequired ?? [];
  const assumptions = detail.task.contract?.assumptions ?? [];
  const risks = detail.task.contract?.risks ?? [];
  const hasSupportingContext = constraints.length > 0 || approvalRequired.length > 0 || assumptions.length > 0 || risks.length > 0;
  const recentlyChanged = (...fields: TaskChangedEvent['changedFields']): boolean => Boolean(
    recentChange?.changedFields.some((field) => fields.includes(field)),
  );
  const canMovePhase = detail.allowedCommands.includes('move');
  const commandPending = pendingOperations.has('command');
  const deletePending = pendingOperations.has('delete');
  const deleteBlocked = activeRun !== undefined;

  const openAcceptance = () => {
    setInfoOpen(false);
    setMobilePane('overview');
    const panel = acceptanceRef.current;
    if (!panel) return;
    panel.open = true;
    setSearchParams((current) => setTaskPanelOpen(current, 'acceptance', true), { preventScrollReset: true });
    panel.scrollIntoView({ block: 'start', behavior: 'smooth' });
    panel.focus({ preventScroll: true });
  };
  const primaryAction = detail.presentation.primaryAction;
  const runTask = () => {
    if (conversationAgentId) void execute({ type: 'start', executor: { kind: 'agent', agentId: conversationAgentId } });
  };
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
  const hasExecutionReport = Boolean(latestReceipt) || detail.receipts.length > 0 || Boolean(detail.criterionReviewHistory?.length);
  const showAcceptance = criterionSummaries.length > 0 && (
    detail.task.phase === 'review'
    || Boolean(latestReceipt)
    || detail.criterionReviews.length > 0
    || detail.task.phase === 'closed'
  );
  const showCurrentAction = Boolean(
    detail.presentation.status === 'needsUser'
    || detail.waits.length > 0
    || detail.attention.length > 0
    || (detail.oneShotFollowUps?.length ?? 0) > 0
    || activeRun
    || statusKey === 'failed'
    || statusKey === 'blocked'
    || statusKey === 'paused'
    || (detail.task.phase === 'closed' && !latestReceipt),
  );
  const goalDominates = !hasDeliveryContent && !hasInlineWait && !showCurrentAction;
  const actionButton = (() => {
    switch (primaryAction?.type) {
      case 'mark_ready': return { label: copy.scheduleTask, icon: Play, activate: () => void execute({ type: 'mark_ready' }) };
      case 'resume': return { label: copy.resumeTask, icon: Play, activate: () => void execute({ type: 'resolve_wait', waitId: primaryAction.waitId }) };
      case 'resolve_wait': {
        const wait = detail.waits.find(item => item.id === primaryAction.waitId);
        if (wait?.condition.type === 'connection' && wait.taskRunId) {
          return { label: language === 'zh' ? '检查连接并继续' : 'Check connection and resume',
            icon: RefreshCw,
            activate: () => void retry(wait.taskRunId!) };
        }
        const inline = wait && wait.condition.type !== 'connection'
          && (wait.kind === 'user_input' || (wait.kind === 'approval' && typeof wait.condition.capability === 'string'));
        if (inline) return undefined;
        return { label: language === 'zh' ? '处理待办' : 'Resolve pending item',
          icon: MessageSquare,
          activate: () => navigate(taskChatHref(taskId)) };
      }
      case 'inspect_run': return { label: language === 'zh' ? '查看待处理事项' : 'View pending issue',
        icon: Eye,
        activate: () => { setInfoOpen(false); setMobilePane('overview'); currentActionRef.current?.focus(); } };
      case 'review': return showAcceptance ? { label: language === 'zh' ? '去验收' : 'Review results', icon: CheckCircle2, activate: openAcceptance } : undefined;
      case 'signoff': return { label: language === 'zh' ? '确认验收' : 'Accept result',
        icon: CheckCircle2,
        activate: () => void execute({ type: 'signoff', resultId: primaryAction.resultId }) };
      case 'view_results': return hasDeliveryContent ? { label: language === 'zh' ? '查看结果' : 'View results', icon: Eye, activate: showResults } : undefined;
      case 'retry_allocation': return { label: language === 'zh' ? '重新分配' : 'Retry assignment', icon: RotateCcw, activate: () => void execute({ type: 'retry_allocation' }) };
      case 'retry_run': return { label: language === 'zh' ? '重试任务' : 'Retry task', icon: RotateCcw, activate: () => void retry(primaryAction.runId) };
      case 'start': return { label: copy.runTask, icon: Play, activate: runTask, disabled: !conversationAgentId };
    }
  })();

  // State-aware SOP: only surface Pause directly while actively advancing,
  // and only surface Schedule directly before execution (or when a schedule already exists).
  const isActivelyProgressing = Boolean(activeRun) || ['running', 'queued', 'allocating', 'verifying', 'active'].includes(statusKey);
  const isFailureOrBlocked = statusKey === 'failed' || statusKey === 'blocked';
  const showToolbarPause = canPause && !pausedWait && isActivelyProgressing && !isFailureOrBlocked && detail.task.phase !== 'review';
  const canOpenSchedule = !activeWait && !activeRun && detail.task.phase !== 'closed';
  const showToolbarSchedule = canOpenSchedule && (
    taskSchedules.length > 0
    || (!isFailureOrBlocked && detail.task.phase !== 'review')
  );
  const scheduleActionLabel = taskSchedules.length > 0
    ? (language === 'zh' ? '管理执行时间' : 'Manage schedule')
    : (language === 'zh' ? '设置执行时间' : 'Set execution time');
  const ActionIcon = actionButton?.icon;

  const hasSecondaryOverflowItems = Boolean(
    detail.task.phase !== 'closed'
    || (canPause && !pausedWait && !showToolbarPause)
    || (canSchedule && (canStart || activeWait)),
  );

  const primaryActionsGroup = (
    <div className="flex flex-wrap items-center gap-2">
      {actionButton ? (
        <Button
          className="min-h-8 rounded-lg px-3.5 py-1.5 text-xs font-medium"
          variant="primary"
          disabled={commandPending || actionButton.disabled}
          onClick={actionButton.activate}
        >
          {ActionIcon ? <ActionIcon className="size-3.5 shrink-0" aria-hidden /> : null}
          {actionButton.label}
        </Button>
      ) : null}
      {canReopen ? (
        <Button
          className="min-h-8 rounded-lg px-3 py-1.5 text-xs font-medium"
          variant={actionButton ? 'secondary' : 'primary'}
          disabled={commandPending}
          onClick={() => void execute({ type: 'reopen', phase: 'ready' })}
        >
          <RotateCcw className="size-3.5 shrink-0" aria-hidden />
          {copy.reopenTask}
        </Button>
      ) : null}
      {showToolbarPause ? (
        <Button
          variant="secondary"
          className="min-h-8 rounded-lg px-3 py-1.5 text-xs font-medium"
          disabled={commandPending}
          onClick={() => void execute({ type: 'add_wait', wait: { kind: 'paused', reason: 'Paused by user', condition: {} } })}
        >
          <Pause className="size-3.5 shrink-0" aria-hidden />
          {copy.pauseTask}
        </Button>
      ) : null}
      {showToolbarSchedule ? (
        <Button
          variant="secondary"
          className="min-h-8 rounded-lg px-3 py-1.5 text-xs font-medium"
          disabled={!automationList}
          onClick={openSchedule}
        >
          <CalendarClock className="size-3.5 shrink-0" aria-hidden />
          {scheduleActionLabel}
        </Button>
      ) : null}
    </div>
  );

  const utilityActionsGroup = (
    <div className="flex items-center gap-1.5">
      <Button
        type="button"
        variant={infoOpen ? 'tonal' : 'ghost'}
        aria-expanded={infoOpen}
        aria-controls="task-info-panel"
        className={cn(
          'min-h-8 rounded-lg px-2.5 py-1.5 text-xs font-medium',
          infoOpen && 'bg-accent-soft text-accent-fg hover:bg-accent-soft/80',
        )}
        onClick={() => { setMobilePane('overview'); setInfoOpen((open) => !open); }}
      >
        <SlidersHorizontal className="size-3.5 shrink-0" aria-hidden />
        {language === 'zh' ? '任务信息' : 'Task info'}
      </Button>
      <DropdownMenu.Root>
        <DropdownMenu.Trigger asChild>
          <Button
            type="button"
            variant="ghost"
            className="size-8 rounded-lg p-0 text-fg-muted hover:bg-surface-hover hover:text-fg"
            disabled={commandPending || deletePending}
            aria-label={copy.moreActions}
          >
            <MoreHorizontal className="size-4" aria-hidden />
          </Button>
        </DropdownMenu.Trigger>
        <DropdownMenu.Portal>
          <DropdownMenu.Content align="end" sideOffset={6} className="z-[100] min-w-48 rounded-xl border border-edge bg-surface-overlay p-1.5 shadow-popover">
            {detail.task.phase !== 'closed' ? (
              <DropdownMenu.Item className="flex cursor-pointer items-center gap-2 rounded-lg px-2.5 py-2 text-xs font-medium text-fg outline-none focus:bg-surface-hover" onSelect={discussWithPersonal}>
                <MessageSquare className="size-3.5 shrink-0 text-fg-muted" aria-hidden />
                {language === 'zh' ? '和主助理讨论' : 'Discuss with assistant'}
              </DropdownMenu.Item>
            ) : null}
            {canPause && !pausedWait && !showToolbarPause ? (
              <DropdownMenu.Item className="flex cursor-pointer items-center gap-2 rounded-lg px-2.5 py-2 text-xs font-medium text-fg outline-none focus:bg-surface-hover" onSelect={() => void execute({ type: 'add_wait', wait: { kind: 'paused', reason: 'Paused by user', condition: {} } })}>
                <Pause className="size-3.5 shrink-0 text-fg-muted" aria-hidden />
                {copy.pauseTask}
              </DropdownMenu.Item>
            ) : null}
            {canOpenSchedule && !showToolbarSchedule ? (
              <DropdownMenu.Item disabled={!automationList} className="flex cursor-pointer items-center gap-2 rounded-lg px-2.5 py-2 text-xs font-medium text-fg outline-none focus:bg-surface-hover data-[disabled]:opacity-50" onSelect={openSchedule}>
                <CalendarClock className="size-3.5 shrink-0 text-fg-muted" aria-hidden />
                {scheduleActionLabel}
              </DropdownMenu.Item>
            ) : null}
            {detail.task.phase === 'review' && !activeWait && canStart && conversationAgentId ? (
              <DropdownMenu.Item className="flex cursor-pointer items-center gap-2 rounded-lg px-2.5 py-2 text-xs font-medium text-fg outline-none focus:bg-surface-hover" onSelect={() => void execute({ type: 'start', executor: { kind: 'agent', agentId: conversationAgentId } })}>
                <Play className="size-3.5 shrink-0 text-fg-muted" aria-hidden />
                {copy.runTask}
              </DropdownMenu.Item>
            ) : null}
            {canSchedule && (canStart || activeWait || detail.task.phase === 'review') ? (
              <DropdownMenu.Item className="flex cursor-pointer items-center gap-2 rounded-lg px-2.5 py-2 text-xs font-medium text-fg outline-none focus:bg-surface-hover" onSelect={() => void execute({ type: 'mark_ready' })}>
                <Play className="size-3.5 shrink-0 text-fg-muted" aria-hidden />
                {copy.scheduleTask}
              </DropdownMenu.Item>
            ) : null}
            {hasSecondaryOverflowItems ? <DropdownMenu.Separator className="my-1 h-px bg-edge-subtle" /> : null}
            {activeRun ? (
              <DropdownMenu.Item className="flex cursor-pointer items-center gap-2 rounded-lg px-2.5 py-2 text-xs font-medium text-danger outline-none hover:bg-surface-hover focus:bg-surface-hover" onSelect={() => {
                setOperationPending('command', true);
                setError(null);
                void mutateDetail(cancelTaskRun(taskId, activeRun.id, activeRun.version), { revalidate: false })
                  .catch(() => setError(copy.actionFailed))
                  .finally(() => setOperationPending('command', false));
              }}>
                <Square className="size-3.5 shrink-0" aria-hidden />
                {copy.cancelActiveRun}
              </DropdownMenu.Item>
            ) : null}
            {detail.task.phase !== 'closed' ? (
              <DropdownMenu.Item className="flex cursor-pointer items-center gap-2 rounded-lg px-2.5 py-2 text-xs font-medium text-danger outline-none hover:bg-surface-hover focus:bg-surface-hover" onSelect={() => void execute({ type: 'close', resolution: 'cancelled' })}>
                <XCircle className="size-3.5 shrink-0" aria-hidden />
                {copy.cancelTask}
              </DropdownMenu.Item>
            ) : null}
            <DropdownMenu.Item className="flex cursor-pointer items-center gap-2 rounded-lg px-2.5 py-2 text-xs font-medium text-danger outline-none hover:bg-surface-hover focus:bg-surface-hover" onSelect={() => {
              if (deleteBlocked) {
                setError(copy.deleteActiveTaskBlocked);
                return;
              }
              setDeleteDialogOpen(true);
            }}>
              <Trash2 className="size-3.5 shrink-0" aria-hidden />
              {copy.deleteTask}
            </DropdownMenu.Item>
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root>
    </div>
  );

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
      <div className="sticky top-0 z-10 flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-edge-subtle/70 bg-surface-base/90 px-4 py-2.5 backdrop-blur-sm sm:px-6" aria-label={language === 'zh' ? '任务操作' : 'Task actions'}>
        {primaryActionsGroup}
        {utilityActionsGroup}
        {error ? <p role="alert" className="basis-full text-sm text-danger">{error}</p> : null}
      </div>

      {infoOpen ? (
        <section id="task-info-panel" aria-label={language === 'zh' ? '任务管理' : 'Task management'} className="min-w-0 space-y-4 p-4 sm:p-5">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-sm font-semibold text-fg">{language === 'zh' ? '任务信息与管理' : 'Task info & settings'}</h2>
            <Button type="button" variant="ghost" className="min-h-8 px-2.5 text-xs" onClick={() => setInfoOpen(false)}>
              {language === 'zh' ? '返回任务' : 'Back to task'}
            </Button>
          </div>

          <section className={cn('rounded-xl bg-surface-panel p-4 sm:p-5', recentlyChanged('phase', 'resolution', 'priority', 'dueAt', 'delegateAgentId') && 'task-detail-live-update')}>
            <h3 className="text-sm font-semibold text-fg">{copy.taskProperties}</h3>
            <div className="mt-3 grid gap-3 sm:grid-cols-2">
              <TaskPhaseField value={detail.task.phase} disabled={pendingOperations.has('phase')} canMove={canMovePhase} canApprove={canApprove} canReopen={canReopen} language={language} label={copy.taskPhase} onChange={changePhase} />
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
                {approvalRequired.length > 0 ? <details><summary className="cursor-pointer text-xs font-medium text-fg-muted hover:text-fg">{copy.approvalRequired}</summary><div className="mt-2"><TextList contentKey={`${taskId}:approvalRequired`} items={approvalRequired} empty={copy.noDefinition} /></div></details> : null}
                {assumptions.length > 0 ? <details><summary className="cursor-pointer text-xs font-medium text-fg-muted hover:text-fg">{copy.contextAssumptions}</summary><div className="mt-2"><TextList contentKey={`${taskId}:assumptions`} items={assumptions} empty={copy.noDefinition} /></div></details> : null}
                {risks.length > 0 ? <details><summary className="cursor-pointer text-xs font-medium text-fg-muted hover:text-fg">{copy.contextRisks}</summary><div className="mt-2"><TextList contentKey={`${taskId}:risks`} items={risks} empty={copy.noDefinition} /></div></details> : null}
              </div>
            ) : null}
          </section>

          <details className={cn('rounded-xl bg-surface-panel p-4 sm:p-5', recentlyChanged('dependencies') && 'task-detail-live-update')} open={Boolean(detail.parentTask || (detail.children?.length ?? 0) > 0 || detail.dependencies.length > 0 || detail.dependents.length > 0)}>
            <summary className="cursor-pointer text-sm font-semibold text-fg">{copy.taskRelations} · {detail.dependencies.length} / {detail.dependents.length}{(detail.children?.length ?? 0) > 0 ? ` · ${language === 'zh' ? `${detail.children!.length} 个子任务` : `${detail.children!.length} subtasks`}` : ''}</summary>
            <div className="mt-4 space-y-4">
              {detail.parentTask ? (
                <div>
                  <p className="mb-2 text-xs text-fg-muted">{language === 'zh' ? '所属父任务' : 'Parent task'}</p>
                  <Link to={taskHref(detail.parentTask.id)} className="block rounded-lg bg-surface-hover p-2.5 text-sm text-accent hover:underline">
                    {detail.parentTask.title}
                  </Link>
                </div>
              ) : null}
              {(detail.children?.length ?? 0) > 0 ? (
                <div>
                  <p className="mb-2 text-xs text-fg-muted">{language === 'zh' ? '子任务' : 'Subtasks'} ({detail.children!.length})</p>
                  <div className="space-y-1.5">
                    {detail.children!.map((child) => (
                      <Link key={child.id} to={taskHref(child.id)} className="flex items-center justify-between gap-2 rounded-lg bg-surface-hover p-2.5 text-sm text-fg transition-colors hover:bg-surface-active">
                        <span className="min-w-0 flex-1 truncate">{child.title}</span>
                        <span className="shrink-0 text-xs text-fg-muted">{formatTaskRawStatus(child.operationalState !== 'idle' ? child.operationalState : child.phase, language, child.resolution)}</span>
                      </Link>
                    ))}
                  </div>
                </div>
              ) : null}
              <div>
                <p className="mb-2 text-xs text-fg-muted">{copy.dependencies}</p>
                <TaskDependenciesField candidates={dependencyCandidates} selected={detail.dependencies} disabled={pendingOperations.has('dependencies')} labels={dependencyPickerLabels} getTaskHref={taskHref} onChange={saveDependencies} />
              </div>
              <div><p className="mb-2 text-xs text-fg-muted">{copy.dependents}</p>{detail.dependents.length > 0 ? <div className="space-y-1.5">{detail.dependents.map((task) => <TaskExpandableContent key={task.id} content={task.title} contentKey={`${taskId}:dependent:${task.id}`} language={language} previewHeight={72} className="rounded-lg bg-surface-hover p-2.5"><Link to={taskHref(task.id)} className="block break-words [overflow-wrap:anywhere] text-sm text-fg-muted transition-colors hover:text-fg">{task.title}</Link></TaskExpandableContent>)}</div> : <p className="text-sm text-fg-subtle">{copy.noDependents}</p>}</div>
            </div>
          </details>

          <details className="rounded-xl bg-surface-panel p-4 sm:p-5">
            <summary className="cursor-pointer text-sm font-semibold text-fg">{language === 'zh' ? '关联内容与上下文' : 'Related work & context'}</summary>
            {(linkedSessions.length > 0 || linkedAutomations.length > 0) ? <div className="mt-3 grid gap-3 sm:grid-cols-2">
              {linkedSessions.length > 0 ? <div className="rounded-lg bg-surface-hover p-3"><h4 className="text-xs font-medium text-fg-muted">{language === 'zh' ? `对话 · ${linkedSessions.length}` : `Conversations · ${linkedSessions.length}`}</h4><TaskExpandableList contentKey={`${taskId}:sessions`} language={language} className="mt-2">{linkedSessions.map((session) => <li key={session.id}><Link className="block break-words [overflow-wrap:anywhere] text-sm text-accent hover:underline" to={session.conversationId === conversationConversationId ? taskChatHref(taskId) : `/chat/${encodeURIComponent(session.conversationId)}`}>{session.conversationId === conversationConversationId ? (language === 'zh' ? '当前执行对话' : 'Current execution chat') : session.role === 'discussion' ? (language === 'zh' ? '关联讨论' : 'Linked discussion') : (language === 'zh' ? '历史执行对话' : 'Earlier execution chat')}</Link></li>)}</TaskExpandableList></div> : null}
              {linkedAutomations.length > 0 ? <div className="rounded-lg bg-surface-hover p-3"><h4 className="text-xs font-medium text-fg-muted">{language === 'zh' ? `自动化 · ${linkedAutomations.length}` : `Automations · ${linkedAutomations.length}`}</h4><TaskExpandableList contentKey={`${taskId}:automations`} language={language} className="mt-2">{linkedAutomations.map((automation) => <li key={automation.id}><Link className="block break-words [overflow-wrap:anywhere] text-sm text-accent hover:underline" to={`/tasks/automations?automation=${encodeURIComponent(automation.id)}`}>{automation.name}</Link></li>)}</TaskExpandableList></div> : null}
            </div> : <p className="mt-2 text-sm text-fg-muted">{language === 'zh' ? '还没有关联内容' : 'No related work yet'}</p>}
            {referenceContext.length > 0 ? <div className={cn('mt-4 border-t border-edge-subtle pt-4', recentlyChanged('context') && 'task-detail-live-update')}><h4 className="text-xs font-medium text-fg-muted">{copy.contextUsed}</h4><ul className="mt-2 grid gap-2 sm:grid-cols-2">{referenceContext.map((item) => <li key={item.id} className="min-w-0 rounded-lg bg-surface-hover p-2.5"><span className="text-[11px] text-fg-subtle">{copy.contextRoleLabels[item.role]} · {copy.contextKindLabels[item.targetKind]}</span>{item.targetKind === 'url' && /^https?:\/\//.test(item.targetId) ? <a className="mt-1 block break-all text-sm text-accent hover:underline" href={item.targetId} target="_blank" rel="noreferrer">{item.title ?? item.targetId}</a> : <p className="mt-1 break-words text-sm text-fg">{item.title ?? item.targetId}</p>}</li>)}</ul></div> : null}
            <div className="mt-4 border-t border-edge-subtle pt-3"><PageContextCaptureButton resource={{ kind: 'task', id: detail.task.id, revision: String(detail.task.version) }} disabled={editingTitle || editingDescription || pendingOperations.size > 0} /></div>
          </details>

          <TaskPhaseHistory changes={detail.phaseChanges} language={language} />
        </section>
      ) : (
        <section className="min-w-0 space-y-4 p-4 sm:p-5">
          {showCurrentAction ? (
            <TaskCurrentAction ref={currentActionRef} detail={detail} executorName={activeExecutorName} language={language} showDiscussAction={false} onUpdated={(updated) => { void mutateDetail(updated, { revalidate: false }); }} />
          ) : null}
          <TaskExternalActions key={taskId} taskId={taskId} language={language} />
          <TaskDelegationBoundary contract={detail.task.contract} dueAt={detail.task.dueAt} language={language} />

          {hasDeliveryContent ? (
            <section data-task-section="results" ref={resultsRef} tabIndex={-1} aria-labelledby="task-results-heading" className="scroll-mt-24 space-y-3">
              <TaskDeliverySummary detail={detail} language={language} />

              {showAcceptance ? (
                <TaskDetailDisclosure
                  panelId="acceptance"
                  chevron
                  defaultOpen={detail.task.phase === 'review' && !allCriteriaPassed}
                  ref={acceptanceRef}
                  tabIndex={-1}
                  aria-label={copy.successDefinition}
                  className="scroll-mt-24 overflow-hidden rounded-xl bg-surface-panel"
                  summaryClassName="min-h-11 cursor-pointer px-4 py-2 text-sm font-semibold text-fg outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent"
                  title={<span className="flex items-center justify-between gap-2">
                    {language === 'zh' ? '验收项' : 'Acceptance'}
                    <span aria-live="polite" className="rounded-full bg-surface-inset px-2 py-0.5 text-xs font-medium tabular-nums text-fg-muted">{criterionSummaries.filter((criterion) => criterion.status === 'passed').length}/{criterionSummaries.length}</span>
                  </span>}
                >
                  <TaskAcceptancePanel
                    key={`${taskId}:${detail.task.latestContractVersion}:${detail.acceptanceTarget?.id ?? ''}`}
                    criteria={criterionSummaries}
                    language={language}
                    closed={detail.task.phase === 'closed'}
                    pending={pendingOperations.has('acceptance')}
                    error={acceptanceError}
                    reviewDisabled={!detail.acceptanceTarget || detail.presentation.primaryAction?.type === 'inspect_run'}
                    blockedReason={activeWait ? (language === 'zh' ? '请先处理待办事项' : 'Resolve the pending request first')
                      : activeRun ? (language === 'zh' ? '请等待当前执行结束' : 'Wait for the current run to finish') : undefined}
                    onReview={(index, status) => reviewCriterion(detail, index, status)}
                    projectId={detail.task.projectId}
                    conversationId={conversationConversationId ?? undefined}
                  />
                </TaskDetailDisclosure>
              ) : null}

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
      )}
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
          <h2 className="text-sm font-medium text-fg">{taskChatLabel}</h2>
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
          <div className="min-h-0 flex-1"><ChatPage embedded conversationId={conversationConversationId} taskId={taskId} /></div>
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

export function TaskDetailPage() {
  const { taskId = '' } = useParams();
  return <TaskDetailView taskId={taskId} presentation="page" />;
}
