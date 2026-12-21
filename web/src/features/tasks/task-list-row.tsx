import type { TaskPresentation, TaskPriority } from '@xopcai/gateway-contract';
import {
  AlertCircle,
  Ban,
  CheckCircle2,
  ChevronRight,
  Circle,
  CircleDot,
  CircleMinus,
  CirclePause,
  CircleSlash,
  Clock,
  Eye,
  FolderKanban,
  Loader2,
} from 'lucide-react';
import { Link } from 'react-router-dom';

import type { TaskListItem } from '@/features/tasks/home-api';
import { taskCopy } from '@/features/tasks/task-copy';
import { taskDetailModalHref } from '@/features/tasks/task-detail-route';
import {
  formatTaskPresentationStatus,
  taskStatusBadgeTone,
} from '@/features/tasks/task-status';
import { cn } from '@/lib/cn';
import { formatMediumDateTime, formatRelativeTaskTime } from '@/lib/date-formatters';
import { preloadTaskDetailPage } from '@/lib/route-preload';

const PRIORITY_BADGE_TONES: Record<Exclude<TaskPriority, 'normal'>, string> = {
  low: 'bg-surface-inset text-fg-subtle',
  high: 'bg-warning-soft text-warning-fg',
  critical: 'bg-danger-soft text-danger-fg',
};

function TaskStatusGlyph({ status }: { status: TaskPresentation['status'] }) {
  switch (status) {
    case 'failed':
      return <AlertCircle className="size-4 text-danger-fg" strokeWidth={1.85} aria-hidden />;
    case 'needsUser':
      return <AlertCircle className="size-4 text-warning-fg" strokeWidth={1.85} aria-hidden />;
    case 'blocked':
      return <Ban className="size-4 text-warning-fg" strokeWidth={1.85} aria-hidden />;
    case 'paused':
      return <CirclePause className="size-4 text-warning-fg" strokeWidth={1.85} aria-hidden />;
    case 'cancelled':
      return <CircleSlash className="size-4 text-fg-subtle" strokeWidth={1.85} aria-hidden />;
    case 'running':
    case 'verifying':
    case 'allocating':
      return <Loader2 className="size-4 animate-spin text-accent-fg motion-reduce:animate-none" strokeWidth={1.85} aria-hidden />;
    case 'active':
    case 'queued':
    case 'waiting':
      return <CircleDot className="size-4 text-accent-fg" strokeWidth={1.85} aria-hidden />;
    case 'review':
      return <Eye className="size-4 text-accent-fg" strokeWidth={1.85} aria-hidden />;
    case 'completed':
      return <CheckCircle2 className="size-4 text-success-fg" strokeWidth={1.85} aria-hidden />;
    case 'ended':
      return <CircleMinus className="size-4 text-fg-subtle" strokeWidth={1.85} aria-hidden />;
    case 'ready':
    case 'captured':
    default:
      return <Circle className="size-4 text-fg-subtle" strokeWidth={1.75} aria-hidden />;
  }
}

export function TaskListRow({
  item,
  projectName,
  language,
  returnTo,
  now,
}: {
  item: TaskListItem;
  projectName?: string;
  language: 'zh' | 'en';
  returnTo: string;
  now: Date;
}) {
  const zh = language === 'zh';
  const copy = taskCopy(language);
  const status = item.presentation.status;
  const statusLabel = formatTaskPresentationStatus(status, language);
  const subtitle = item.presentation.reason ?? item.attention[0]?.summary;
  const isCompleted = status === 'completed';
  const isEnded = status === 'ended';
  const isClosed = isCompleted || isEnded;
  const isOverdue = Boolean(item.task.dueAt && item.task.dueAt < now.getTime() && !isClosed);
  const fullUpdatedAt = formatMediumDateTime(item.task.updatedAt, language);
  const shortUpdatedAt = formatRelativeTaskTime(item.task.updatedAt, zh, false, now);
  const shortDueAt = item.task.dueAt
    ? new Intl.DateTimeFormat(zh ? 'zh-CN' : 'en-US', { month: 'short', day: 'numeric' }).format(item.task.dueAt)
    : undefined;

  return (
    <li>
      <Link
        to={taskDetailModalHref(returnTo, item.task.id)}
        state={{ taskPreview: { id: item.task.id, title: item.task.title } }}
        onPointerEnter={preloadTaskDetailPage}
        onFocus={preloadTaskDetailPage}
        className="group flex items-start gap-3 px-4 py-3 transition-colors duration-150 ease-out hover:bg-surface-panel-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent sm:items-center sm:gap-3.5"
      >
        <span className="mt-0.5 flex size-5 shrink-0 items-center justify-center sm:mt-0">
          <TaskStatusGlyph status={status} />
        </span>

        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <span
              className={cn(
                'truncate text-sm font-medium leading-5 text-fg',
                isCompleted && 'text-fg-muted line-through',
                isEnded && 'text-fg-muted',
              )}
              title={item.task.title}
            >
              {item.task.title}
            </span>
          </div>

          {subtitle ? (
            <p className="mt-0.5 truncate text-xs leading-5 text-fg-subtle" title={subtitle}>
              {subtitle}
            </p>
          ) : null}

          <div className="mt-1.5 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-fg-subtle sm:hidden">
            {item.task.priority !== 'normal' ? (
              <span
                className={cn(
                  'inline-flex items-center rounded-md px-1.5 py-0.5 text-[11px] font-medium leading-4',
                  PRIORITY_BADGE_TONES[item.task.priority],
                )}
              >
                {copy.priorityLabels[item.task.priority]}
              </span>
            ) : null}
            {projectName ? (
              <span className="inline-flex max-w-[11rem] items-center gap-1 truncate">
                <FolderKanban className="size-3 shrink-0" aria-hidden />
                <span className="truncate">{projectName}</span>
              </span>
            ) : null}
            {shortDueAt ? (
              <span className={cn('inline-flex items-center gap-1 tabular-nums', isOverdue && 'font-medium text-danger-fg')}>
                <Clock className="size-3 shrink-0" aria-hidden />
                {shortDueAt}
              </span>
            ) : null}
            <time dateTime={new Date(item.task.updatedAt).toISOString()} title={fullUpdatedAt} className="tabular-nums">
              {shortUpdatedAt}
            </time>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-2 sm:gap-2.5">
          {item.task.priority !== 'normal' ? (
            <span
              className={cn(
                'hidden items-center rounded-md px-1.5 py-0.5 text-[11px] font-medium leading-4 md:inline-flex',
                PRIORITY_BADGE_TONES[item.task.priority],
              )}
            >
              {copy.priorityLabels[item.task.priority]}
            </span>
          ) : null}

          {projectName ? (
            <span
              className="hidden max-w-[10rem] items-center gap-1 rounded-md bg-surface-inset/75 px-2 py-0.5 text-xs text-fg-muted lg:inline-flex"
              title={projectName}
            >
              <FolderKanban className="size-3 shrink-0 text-fg-subtle" aria-hidden />
              <span className="truncate">{projectName}</span>
            </span>
          ) : null}

          {shortDueAt ? (
            <span
              className={cn(
                'hidden items-center gap-1 text-xs tabular-nums sm:inline-flex',
                isOverdue ? 'font-medium text-danger-fg' : 'text-fg-subtle',
              )}
              title={formatMediumDateTime(item.task.dueAt!, language)}
            >
              <Clock className="size-3 shrink-0" aria-hidden />
              {shortDueAt}
            </span>
          ) : null}

          <span
            className={cn(
              'inline-flex shrink-0 items-center rounded-md px-2 py-0.5 text-[11px] font-medium leading-4',
              taskStatusBadgeTone(status),
            )}
          >
            {statusLabel}
          </span>

          <time
            dateTime={new Date(item.task.updatedAt).toISOString()}
            title={fullUpdatedAt}
            className="hidden min-w-[3.75rem] text-right text-xs tabular-nums text-fg-subtle sm:inline-block"
          >
            {shortUpdatedAt}
          </time>

          <ChevronRight
            className="hidden size-4 shrink-0 text-fg-disabled opacity-0 transition-[transform,opacity,color] duration-150 ease-out group-hover:translate-x-0.5 group-hover:text-fg-muted group-hover:opacity-100 group-focus-visible:opacity-100 motion-reduce:transition-none sm:block"
            aria-hidden
          />
        </div>
      </Link>
    </li>
  );
}
