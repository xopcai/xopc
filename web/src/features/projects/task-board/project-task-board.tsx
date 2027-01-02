import * as Dialog from '@radix-ui/react-dialog';
import type { ProjectTaskCard, TaskPriority, TaskStatus } from '@xopcai/gateway-contract';
import {
  AlertCircle,
  ArrowRight,
  Ban,
  CalendarClock,
  CheckCircle2,
  Circle,
  CircleCheck,
  CircleDot,
  ListChecks,
  Paperclip,
  Search,
  Sparkles,
  UserRound,
  XCircle,
} from 'lucide-react';
import { type FormEvent, type PointerEvent, type Ref, useCallback, useImperativeHandle, useMemo, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';

import { Button } from '@/components/ui/button';
import { DatePicker } from '@/components/ui/date-picker';
import { Select, SelectOption } from '@/components/ui/popover-select';
import { navigateToAssistantCreation } from '@/features/chat/composer/assistant-chat-handoff';
import { ComposerAttachmentChips } from '@/features/chat/composer/composer-attachment-chips';
import { useComposerAttachments } from '@/features/chat/composer/use-composer-attachments';
import { buildDefineTaskAssistantHandoff } from '@/features/tasks/create-task-dialog';
import { taskDetailModalHref } from '@/features/tasks/task-detail-route';
import { formatTaskStatus } from '@/features/tasks/task-status';
import { messages } from '@/i18n/messages';
import { cn } from '@/lib/cn';
import { formatMediumDateTime } from '@/lib/date-formatters';
import { useLocaleStore } from '@/stores/locale-store';

import {
  groupProjectTasks,
  primaryTaskAction,
  PROJECT_TASK_STATUSES,
  type TaskBoardAction,
} from './task-board-model';

type BoardCopy = {
  title: string;
  description: string;
  empty: string;
  actionFailed: string;
  create: string;
  createTitle: string;
  createDescription: string;
  objective: string;
  objectivePlaceholder: string;
  priority: string;
  priorityOptions: Record<TaskPriority, string>;
  dueDate: string;
  addFiles: string;
  attachmentsDescription: string;
  optional: string;
  cancel: string;
  creating: string;
  createFailed: string;
  actions: Record<TaskBoardAction, string>;
  statuses?: Partial<Record<TaskStatus, string>>;
};

export type CreateProjectTaskInput = {
  requestId: string;
  objective: string;
  priority: TaskPriority;
  dueAt?: number;
  attachments: Array<{ name?: string; uri?: string; mimeType?: string; size?: number; data?: string }>;
};

export type ProjectTaskBoardHandle = {
  openCreate: () => void;
};

type BoardPanState = {
  pointerId: number;
  startX: number;
  scrollLeft: number;
  active: boolean;
};

function shouldIgnoreBoardPan(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return true;
  return Boolean(target.closest('a,button,input,select,textarea,[contenteditable="true"],[data-board-pan-skip="true"]'));
}

const LANE_ICONS = {
  running: ListChecks,
  waiting_user: UserRound,
  queued: CircleDot,
  failed: XCircle,
  completed: CheckCircle2,
  cancelled: Ban,
} satisfies Record<TaskStatus, typeof CircleDot>;

const LANE_TONES: Record<TaskStatus, string> = {
  running: 'bg-accent-soft text-accent-fg',
  waiting_user: 'bg-amber-500/10 text-amber-700 dark:text-amber-300',
  queued: 'bg-surface-panel text-fg-muted',
  failed: 'bg-red-500/10 text-red-700 dark:text-red-300',
  completed: 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300',
  cancelled: 'bg-surface-hover text-fg-subtle',
};

function TaskCard({ task, returnTo, copy, busy, onAction }: {
  task: ProjectTaskCard;
  returnTo: string;
  copy: BoardCopy;
  busy: boolean;
  onAction: (task: ProjectTaskCard, action: TaskBoardAction) => void;
}) {
  const primaryAction = primaryTaskAction(task);
  const isTerminal = task.status === 'completed' || task.status === 'cancelled';
  const overdue = Boolean(task.dueAt && task.dueAt < Date.now() && !isTerminal);
  const TaskStatusIcon = task.status === 'completed' ? CircleCheck : Circle;
  const showPriority = task.priority !== 'normal';
  const showMetadata = showPriority
    || Boolean(task.dueAt)
    || Boolean(task.nextCheckAt);

  return (
    <article
      className="group relative min-h-max min-w-0 shrink-0 overflow-hidden rounded-xl bg-surface-panel transition-colors hover:bg-surface-panel-hover motion-reduce:transition-none"
    >
      <Link
        to={taskDetailModalHref(returnTo, task.id)}
        className={cn(
          'block min-w-0 p-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent',
          primaryAction && 'pr-11',
        )}
      >
        <div className="flex items-start gap-2.5">
          <TaskStatusIcon
            className={cn(
              'mt-0.5 size-4 shrink-0',
              task.status === 'completed' ? 'text-emerald-600 dark:text-emerald-400' : 'text-fg-subtle',
            )}
            aria-hidden
          />
          <h3 className={cn('min-w-0 break-words text-sm font-semibold leading-5', isTerminal ? 'text-fg-subtle' : 'text-fg')}>
            {task.title}
          </h3>
        </div>
        {task.attention[0] ? (
          <p className="ml-6.5 mt-2.5 flex items-start gap-1.5 text-xs leading-5 text-fg-muted">
            <AlertCircle className="mt-0.5 size-3.5 shrink-0 text-amber-600 dark:text-amber-400" aria-hidden />
            <span className="line-clamp-2">{task.attention[0].summary}</span>
          </p>
        ) : null}
        {showMetadata ? (
          <div className="ml-6.5 mt-2.5 flex flex-wrap items-center gap-1.5 text-[11px]">
            {showPriority ? (
              <span className={cn(
                'inline-flex min-h-6 items-center rounded-md border px-2 font-medium',
                task.priority === 'critical'
                  ? 'border-red-500/20 bg-red-500/10 text-red-700 dark:text-red-300'
                  : task.priority === 'high'
                    ? 'border-amber-500/20 bg-amber-500/10 text-amber-700 dark:text-amber-300'
                    : 'border-edge-subtle bg-surface-hover text-fg-muted',
              )}>
                {copy.priorityOptions[task.priority]}
              </span>
            ) : null}
            {task.dueAt ? (
              <span className={cn(
                'inline-flex min-h-6 items-center gap-1 rounded-md border px-2',
                overdue
                  ? 'border-red-500/20 bg-red-500/10 text-red-700 dark:text-red-300'
                  : 'border-edge-subtle bg-surface-hover text-fg-muted',
              )}>
                <CalendarClock className="size-3" aria-hidden />
                {formatMediumDateTime(new Date(task.dueAt))}
              </span>
            ) : null}
            {task.nextCheckAt ? (
              <span className="inline-flex min-h-6 items-center gap-1 rounded-md border border-accent/20 bg-accent-soft px-2 text-accent-fg">
                <CalendarClock className="size-3" aria-hidden />
                {formatMediumDateTime(new Date(task.nextCheckAt))}
              </span>
            ) : null}
          </div>
        ) : null}
      </Link>
      {primaryAction ? (
        <div className="absolute right-2.5 top-2.5 z-10 flex items-center gap-1 opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100 [@media(hover:none)]:opacity-100">
          <button
            type="button"
            disabled={busy}
            onClick={() => onAction(task, primaryAction)}
            className="inline-flex size-7 items-center justify-center rounded-md bg-accent-soft text-accent-fg hover:bg-accent-soft/80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:cursor-wait disabled:opacity-50"
            aria-label={copy.actions[primaryAction]}
            title={copy.actions[primaryAction]}
          >
            <ArrowRight className="size-3.5" aria-hidden />
          </button>
        </div>
      ) : null}
    </article>
  );
}

export function ProjectTaskBoard({ projectId, tasks, returnTo, copy, onAction, onCreate, actionBusyId, ref }: {
  projectId?: string;
  tasks: ProjectTaskCard[];
  returnTo: string;
  copy: BoardCopy;
  onAction: (task: ProjectTaskCard, action: TaskBoardAction) => Promise<boolean>;
  onCreate: (input: CreateProjectTaskInput) => Promise<void>;
  actionBusyId?: string | null;
  ref?: Ref<ProjectTaskBoardHandle>;
}) {
  const navigate = useNavigate();
  const boardScrollerRef = useRef<HTMLDivElement | null>(null);
  const boardPanRef = useRef<BoardPanState | null>(null);
  const [isPanningBoard, setIsPanningBoard] = useState(false);
  const [boardSearch, setBoardSearch] = useState('');
  const [priorityFilter, setPriorityFilter] = useState<TaskPriority | ''>('');
  const [attentionOnly, setAttentionOnly] = useState(false);
  const [hideTerminal, setHideTerminal] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);
  const [createRequestId, setCreateRequestId] = useState(() => crypto.randomUUID());
  const [objective, setObjective] = useState('');
  const [priority, setPriority] = useState<TaskPriority>('normal');
  const [dueDate, setDueDate] = useState('');
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const language = useLocaleStore((state) => state.language);
  const attachmentState = useComposerAttachments({ chat: messages(language).chat });

  const filteredTasks = useMemo(() => {
    const query = boardSearch.trim().toLowerCase();
    return tasks.filter((task) => {
      if (hideTerminal && (task.status === 'completed' || task.status === 'cancelled')) return false;
      if (priorityFilter && task.priority !== priorityFilter) return false;
      if (attentionOnly && task.attention.length === 0 && task.status !== 'waiting_user' && task.status !== 'failed') return false;
      if (query && !task.title.toLowerCase().includes(query) && !task.attention.some((item) => item.summary.toLowerCase().includes(query))) return false;
      return true;
    });
  }, [attentionOnly, boardSearch, hideTerminal, priorityFilter, tasks]);

  const visibleStatuses = hideTerminal
    ? PROJECT_TASK_STATUSES.filter((status) => status !== 'completed' && status !== 'cancelled')
    : PROJECT_TASK_STATUSES;
  const grouped = groupProjectTasks(filteredTasks);
  const performAction = (task: ProjectTaskCard, action: TaskBoardAction) => void onAction(task, action);

  const submitCreate = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmed = objective.trim();
    if (!trimmed || creating) return;
    setCreating(true);
    setCreateError(null);
    try {
      const dueAt = dueDate ? new Date(`${dueDate}T23:59:59.999`).getTime() : undefined;
      await onCreate({
        requestId: createRequestId,
        objective: trimmed,
        priority,
        attachments: attachmentState.wireAttachmentsPayload(),
        ...(dueAt === undefined ? {} : { dueAt }),
      });
      setObjective('');
      setPriority('normal');
      setDueDate('');
      attachmentState.clearAttachments();
      setCreateRequestId(crypto.randomUUID());
      setCreateOpen(false);
    } catch (error) {
      setCreateError(error instanceof Error ? error.message : copy.createFailed);
    } finally {
      setCreating(false);
    }
  };

  const openCreate = () => {
    setCreateRequestId(crypto.randomUUID());
    setObjective('');
    setPriority('normal');
    setDueDate('');
    attachmentState.clearAttachments();
    setCreateError(null);
    setCreateOpen(true);
  };

  useImperativeHandle(ref, () => ({ openCreate }));

  const endBoardPan = useCallback((event: PointerEvent<HTMLDivElement>) => {
    const pan = boardPanRef.current;
    if (!pan || pan.pointerId !== event.pointerId) return;
    boardPanRef.current = null;
    setIsPanningBoard(false);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  }, []);

  const handleBoardPointerDown = useCallback((event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || event.pointerType === 'touch' || shouldIgnoreBoardPan(event.target)) return;
    const scroller = boardScrollerRef.current;
    if (!scroller || scroller.scrollWidth <= scroller.clientWidth) return;
    boardPanRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      scrollLeft: scroller.scrollLeft,
      active: false,
    };
    event.currentTarget.setPointerCapture(event.pointerId);
  }, []);

  const handleBoardPointerMove = useCallback((event: PointerEvent<HTMLDivElement>) => {
    const pan = boardPanRef.current;
    const scroller = boardScrollerRef.current;
    if (!pan || !scroller || pan.pointerId !== event.pointerId) return;
    const deltaX = event.clientX - pan.startX;
    if (!pan.active && Math.abs(deltaX) < 5) return;
    if (!pan.active) {
      pan.active = true;
      setIsPanningBoard(true);
    }
    event.preventDefault();
    scroller.scrollLeft = pan.scrollLeft - deltaX;
  }, []);

  return (
    <section id="project-panel-tasks" role="tabpanel" aria-labelledby="project-primary-tab-tasks" className="flex h-full min-h-0 flex-col overflow-hidden">
      <div className="mb-4 flex shrink-0 flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-base font-semibold text-fg">{copy.title}</h2>
          <p className="mt-1 text-sm leading-6 text-fg-muted">{copy.description}</p>
        </div>
      </div>

      <div className="mb-3 flex shrink-0 flex-wrap items-center gap-2">
        <div className="relative min-w-[12rem] flex-1 sm:max-w-xs">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-fg-subtle" aria-hidden />
          <input
            type="search"
            value={boardSearch}
            onChange={(event) => setBoardSearch(event.target.value)}
            placeholder={language === 'zh' ? '筛选任务…' : 'Filter tasks…'}
            className="h-8 w-full rounded-lg border border-edge bg-surface-panel pl-8 pr-2.5 text-xs text-fg placeholder:text-fg-subtle focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
          />
        </div>
        <Select
          value={priorityFilter}
          onChange={(event) => setPriorityFilter(event.target.value as TaskPriority | '')}
          aria-label={copy.priority}
          triggerClassName="h-8 min-w-[7rem] rounded-lg border border-edge bg-surface-panel px-2 text-xs text-fg"
        >
          <SelectOption value="">{language === 'zh' ? '全部优先级' : 'All priorities'}</SelectOption>
          <SelectOption value="critical">{copy.priorityOptions.critical}</SelectOption>
          <SelectOption value="high">{copy.priorityOptions.high}</SelectOption>
          <SelectOption value="normal">{copy.priorityOptions.normal}</SelectOption>
          <SelectOption value="low">{copy.priorityOptions.low}</SelectOption>
        </Select>
        <button
          type="button"
          aria-pressed={attentionOnly}
          onClick={() => setAttentionOnly((value) => !value)}
          className={cn(
            'h-8 rounded-lg border px-2.5 text-xs font-medium transition-colors',
            attentionOnly ? 'border-warning/40 bg-warning/10 text-warning' : 'border-edge bg-surface-panel text-fg-muted hover:text-fg',
          )}
        >
          {language === 'zh' ? '仅看需处理' : 'Needs attention'}
        </button>
        <button
          type="button"
          aria-pressed={hideTerminal}
          onClick={() => setHideTerminal((value) => !value)}
          className={cn(
            'h-8 rounded-lg border px-2.5 text-xs font-medium transition-colors',
            hideTerminal ? 'border-accent/40 bg-accent-soft text-accent-fg' : 'border-edge bg-surface-panel text-fg-muted hover:text-fg',
          )}
        >
          {language === 'zh' ? '隐藏已结束' : 'Hide ended'}
        </button>
      </div>

      <div
        ref={boardScrollerRef}
        className={cn(
          'min-h-0 w-full min-w-0 flex-1 overflow-x-auto overflow-y-hidden overscroll-x-contain pb-2 [scrollbar-width:thin]',
          isPanningBoard ? 'cursor-grabbing select-none' : 'cursor-grab',
        )}
        onPointerDown={handleBoardPointerDown}
        onPointerMove={handleBoardPointerMove}
        onPointerUp={endBoardPan}
        onPointerCancel={endBoardPan}
        onLostPointerCapture={(event) => {
          if (boardPanRef.current?.pointerId === event.pointerId) {
            boardPanRef.current = null;
            setIsPanningBoard(false);
          }
        }}
      >
        <div className="grid h-full w-max min-h-0 grid-flow-col auto-cols-[20rem] gap-3">
          {visibleStatuses.map((status) => {
            const Icon = LANE_ICONS[status];
            const items = grouped[status];
            const laneLabel = copy.statuses?.[status] ?? formatTaskStatus(status, language);
            return (
              <section
                key={status}
                className="flex min-h-0 min-w-0 flex-col overflow-hidden rounded-xl bg-surface-inset p-2.5"
              >
                <header className="mb-2.5 flex shrink-0 items-center gap-2 px-0.5">
                  <div className={cn('flex items-center gap-1.5 rounded-md px-2 py-1', LANE_TONES[status])}>
                    <Icon className="size-3.5" aria-hidden />
                    <h3 className="text-sm font-semibold">{laneLabel}</h3>
                  </div>
                  <span className="text-xs text-fg-subtle">{items.length}</span>
                </header>
                <div className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-y-contain pr-1 [scrollbar-gutter:stable] [scrollbar-width:thin]">
                  <div className="flex flex-col gap-2">
                    {items.map((task) => (
                      <TaskCard
                        key={task.id}
                        task={task}
                        returnTo={returnTo}
                        copy={copy}
                        busy={actionBusyId === task.id}
                        onAction={performAction}
                      />
                    ))}
                  </div>
                </div>
              </section>
            );
          })}
        </div>
      </div>

      <Dialog.Root open={createOpen} onOpenChange={(open) => { if (!creating) setCreateOpen(open); }}>
        <Dialog.Portal>
          <Dialog.Overlay className="xopc-dialog-overlay fixed inset-0 z-[80] bg-scrim" />
          <Dialog.Content className="xopc-dialog-content fixed left-1/2 top-1/2 z-[90] flex h-[min(34rem,calc(100vh-2rem))] w-[min(38rem,calc(100vw-2rem))] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-xl border border-edge bg-surface-overlay shadow-float focus:outline-none">
            <div className="shrink-0 border-b border-edge px-5 py-4">
              <Dialog.Title className="text-base font-semibold text-fg">{copy.createTitle}</Dialog.Title>
              <Dialog.Description className="mt-1 text-sm leading-6 text-fg-muted">{copy.createDescription}</Dialog.Description>
            </div>
            <form className="flex min-h-0 flex-1 flex-col" onSubmit={(event) => void submitCreate(event)}>
              <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4">
                <div className="grid gap-2 text-sm">
                  <label htmlFor="project-task-objective" className="font-medium text-fg-muted">{copy.objective}</label>
                  <div
                    className={cn(
                      'overflow-hidden rounded-lg border border-edge bg-surface-base transition-colors focus-within:border-accent',
                      attachmentState.isDragging && 'border-accent bg-accent-soft/30',
                    )}
                    onDragOver={(event) => {
                      event.preventDefault();
                      if (!creating) attachmentState.setIsDragging(true);
                    }}
                    onDragLeave={(event) => {
                      if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
                        attachmentState.setIsDragging(false);
                      }
                    }}
                    onDrop={(event) => {
                      event.preventDefault();
                      attachmentState.setIsDragging(false);
                      if (!creating) void attachmentState.processFiles(Array.from(event.dataTransfer.files));
                    }}
                  >
                    <textarea
                      id="project-task-objective"
                      autoFocus
                      className="min-h-28 w-full resize-y bg-transparent px-3 py-3 text-sm leading-6 text-fg outline-none placeholder:text-fg-subtle"
                      value={objective}
                      onChange={(event) => { setObjective(event.target.value); setCreateError(null); }}
                      placeholder={copy.objectivePlaceholder}
                      maxLength={12_000}
                      disabled={creating}
                    />
                    <ComposerAttachmentChips
                      attachments={attachmentState.attachments}
                      topPadded={false}
                      onRemove={(index) => { if (!creating) attachmentState.removeAttachment(index); }}
                    />
                    <div className="flex flex-wrap items-center justify-between gap-2 border-t border-edge-subtle px-2.5 py-2">
                      <Button
                        type="button"
                        variant="ghost"
                        className="h-8 rounded-lg px-2.5 text-xs"
                        disabled={creating}
                        onClick={() => attachmentState.fileInputRef.current?.click()}
                      >
                        <Paperclip className="size-3.5" aria-hidden />
                        {copy.addFiles}
                      </Button>
                      <span className="text-xs text-fg-subtle">{copy.attachmentsDescription}</span>
                      <input
                        ref={attachmentState.fileInputRef}
                        type="file"
                        multiple
                        className="hidden"
                        onChange={(event) => {
                          void attachmentState.processFiles(Array.from(event.target.files ?? []));
                          event.currentTarget.value = '';
                        }}
                      />
                    </div>
                  </div>
                </div>
                <div className="grid gap-4 sm:grid-cols-2">
                  <label className="grid gap-2 text-sm">
                    <span className="font-medium text-fg-muted">{copy.priority}</span>
                    <Select value={priority} onChange={(event) => setPriority(event.target.value as TaskPriority)} disabled={creating}>
                      {(['low', 'normal', 'high', 'critical'] as const).map((value) => (
                        <SelectOption key={value} value={value}>{copy.priorityOptions[value]}</SelectOption>
                      ))}
                    </Select>
                  </label>
                  <label className="grid gap-2 text-sm">
                    <span className="font-medium text-fg-muted">{copy.dueDate} <span className="font-normal text-fg-subtle">{copy.optional}</span></span>
                    <DatePicker
                      className="min-h-10 bg-surface-base"
                      value={dueDate}
                      onChange={setDueDate}
                      disabled={creating}
                      ariaLabel={copy.dueDate}
                    />
                  </label>
                </div>
                {createError ? <p className="text-sm text-red-600 dark:text-red-400">{createError}</p> : null}
              </div>
              <div className="flex shrink-0 items-center justify-between gap-2 border-t border-edge px-5 py-4">
                {projectId ? (
                  <button
                    type="button"
                    disabled={creating}
                    onClick={() => {
                      const handoff = buildDefineTaskAssistantHandoff(
                        {
                          title: '',
                          body: objective.trim(),
                          projectId,
                          priority,
                        },
                        language,
                      );
                      setCreateOpen(false);
                      navigateToAssistantCreation(navigate, handoff);
                    }}
                    className="inline-flex items-center gap-1.5 rounded-lg px-2 py-1.5 text-xs font-medium text-accent-fg transition-colors hover:bg-surface-hover disabled:opacity-50"
                  >
                    <Sparkles className="size-3.5 shrink-0" aria-hidden />
                    <span>{language === 'zh' ? '在对话中完善' : 'Define in chat'}</span>
                  </button>
                ) : <span />}
                <div className="flex items-center gap-2">
                  <Dialog.Close asChild>
                    <Button type="button" variant="ghost" className="rounded-lg" disabled={creating}>{copy.cancel}</Button>
                  </Dialog.Close>
                  <Button type="submit" variant="primary" className="rounded-lg" disabled={creating || !objective.trim()}>
                    {creating ? copy.creating : language === 'zh' ? '保存待执行任务' : 'Save task'}
                  </Button>
                </div>
              </div>
            </form>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </section>
  );
}
