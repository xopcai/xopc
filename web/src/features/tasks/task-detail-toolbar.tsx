import type { TaskCommand } from '@xopcai/gateway-contract';
import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import { CalendarClock, Check, Eye, MessageSquare, MoreHorizontal, Pause, Play, RefreshCw, RotateCcw, SlidersHorizontal, Trash2, XCircle } from 'lucide-react';

import { Button } from '@/components/ui/button';
import type { Automation } from '@/features/automations/automation-api';
import type { TaskDetail } from '@/features/tasks/home-api';
import type { taskCopy } from '@/features/tasks/task-copy';
import { taskChatHref } from '@/features/tasks/task-detail-route';
import { cn } from '@/lib/cn';

type TaskCopyBundle = ReturnType<typeof taskCopy>;

export interface TaskDetailToolbarProps {
  taskId: string;
  detail: TaskDetail;
  statusKey: string;
  language: 'en' | 'zh';
  copy: TaskCopyBundle;
  conversationAgentId?: string;
  activeRun: TaskDetail['runs'][number] | undefined;
  activeWait: TaskDetail['waits'][number] | undefined;
  pausedWait: TaskDetail['waits'][number] | undefined;
  canStart: boolean;
  canPause: boolean;
  canReopen: boolean;
  hasDeliveryContent: boolean;
  automationListLoaded: boolean;
  taskSchedules: Automation[];
  infoOpen: boolean;
  commandPending: boolean;
  deletePending: boolean;
  deleteBlocked: boolean;
  error: string | null;
  onExecute: (command: TaskCommand) => void;
  onResume: () => void;
  onCancelTask: () => void;
  onRetry: (runId: string) => void;
  onShowResults: () => void;
  onInspectPendingIssue: () => void;
  onNavigateToChat: (href: string) => void;
  onDiscussWithPersonal: () => void;
  onOpenSchedule: () => void;
  onToggleInfo: () => void;
  onRequestDelete: () => void;
}

export function TaskDetailToolbar({
  taskId,
  detail,
  statusKey,
  language,
  copy,
  conversationAgentId,
  activeRun,
  activeWait,
  pausedWait,
  canPause,
  canReopen,
  hasDeliveryContent,
  automationListLoaded,
  taskSchedules,
  infoOpen,
  commandPending,
  deletePending,
  deleteBlocked,
  error,
  onExecute,
  onResume,
  onCancelTask,
  onRetry,
  onShowResults,
  onInspectPendingIssue,
  onNavigateToChat,
  onDiscussWithPersonal,
  onOpenSchedule,
  onToggleInfo,
  onRequestDelete,
}: TaskDetailToolbarProps) {
  const zh = language === 'zh';
  const primaryAction = detail.presentation.primaryAction;
  const isTerminal = detail.status === 'completed' || detail.status === 'cancelled';

  const runTask = () => {
    if (conversationAgentId) onExecute({ type: 'start', executor: { kind: 'agent', agentId: conversationAgentId } });
  };

  const actionButton = (() => {
    switch (primaryAction?.type) {
      case 'resume':
        if (primaryAction.waitId) {
          return {
            label: copy.resumeTask,
            icon: Play,
            activate: () => onExecute({ type: 'resolve_wait', waitId: primaryAction.waitId! }),
          };
        }
        return {
          label: zh ? '从断点继续' : 'Resume from checkpoint',
          icon: RotateCcw,
          activate: onResume,
        };
      case 'resolve_wait': {
        const wait = detail.waits.find(item => item.id === primaryAction.waitId);
        if (wait?.condition.type === 'connection' && wait.taskRunId) {
          return {
            label: zh ? '检查连接并继续' : 'Check connection and resume',
            icon: RefreshCw,
            activate: () => onRetry(wait.taskRunId!),
          };
        }
        const inline = wait && wait.condition.type !== 'connection'
          && (wait.kind === 'user_input' || (wait.kind === 'approval' && typeof wait.condition.capability === 'string'));
        if (inline) return undefined;
        return {
          label: zh ? '处理待办' : 'Resolve pending item',
          icon: MessageSquare,
          activate: () => onNavigateToChat(taskChatHref(taskId)),
        };
      }
      case 'inspect_run':
        return {
          label: zh ? '查看待处理事项' : 'View pending issue',
          icon: Eye,
          activate: onInspectPendingIssue,
        };
      case 'view_results':
        return hasDeliveryContent
          ? { label: zh ? '查看结果' : 'View results', icon: Eye, activate: onShowResults }
          : undefined;
      case 'retry_run':
        return {
          label: zh ? '重试任务' : 'Retry task',
          icon: RotateCcw,
          activate: () => onRetry(primaryAction.runId),
        };
      case 'start':
        return { label: copy.runTask, icon: Play, activate: runTask, disabled: !conversationAgentId };
      default:
        return undefined;
    }
  })();

  const isActivelyProgressing = Boolean(activeRun) || ['running', 'queued'].includes(statusKey);
  const isFailure = statusKey === 'failed';
  const showToolbarPause = canPause && !pausedWait && isActivelyProgressing && !isFailure;
  const canOpenSchedule = !activeWait && !activeRun && !isTerminal;
  const showToolbarSchedule = canOpenSchedule && (taskSchedules.length > 0 || !isFailure);
  const scheduleActionLabel = taskSchedules.length > 0
    ? (zh ? '管理执行时间' : 'Manage schedule')
    : (zh ? '设置执行时间' : 'Set execution time');
  const ActionIcon = actionButton?.icon;

  const hasSecondaryOverflowItems = Boolean(
    !isTerminal || (canPause && !pausedWait && !showToolbarPause),
  );

  return (
    <div className="sticky top-0 z-10 flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-edge-subtle/70 bg-surface-base/90 px-4 py-2.5 backdrop-blur-sm sm:px-6" aria-label={zh ? '任务操作' : 'Task actions'}>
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
        {detail.status === 'queued' && !activeRun && !activeWait && detail.allowedCommands.includes('complete') ? (
          <Button
            variant="secondary"
            className="min-h-8 rounded-lg px-3.5 py-1.5 text-xs font-medium"
            disabled={commandPending}
            onClick={() => onExecute({ type: 'complete' })}
          >
            <Check className="size-3.5 shrink-0" aria-hidden />
            {zh ? '标记完成' : 'Mark complete'}
          </Button>
        ) : null}
        {canReopen ? (
          <Button
            className="min-h-8 rounded-lg px-3.5 py-1.5 text-xs font-medium"
            variant={actionButton ? 'secondary' : 'primary'}
            disabled={commandPending}
            onClick={() => onExecute({ type: 'reopen' })}
          >
            <RotateCcw className="size-3.5 shrink-0" aria-hidden />
            {copy.reopenTask}
          </Button>
        ) : null}
        {showToolbarPause ? (
          <Button
            variant="secondary"
            className="min-h-8 rounded-lg px-3.5 py-1.5 text-xs font-medium"
            disabled={commandPending}
            onClick={() => onExecute({ type: 'add_wait', wait: { kind: 'paused', reason: 'Paused by user', condition: {} } })}
          >
            <Pause className="size-3.5 shrink-0" aria-hidden />
            {copy.pauseTask}
          </Button>
        ) : null}
        {showToolbarSchedule ? (
          <Button
            variant="secondary"
            className="min-h-8 rounded-lg px-3.5 py-1.5 text-xs font-medium"
            disabled={!automationListLoaded}
            onClick={onOpenSchedule}
          >
            <CalendarClock className="size-3.5 shrink-0" aria-hidden />
            {scheduleActionLabel}
          </Button>
        ) : null}
      </div>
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
          onClick={onToggleInfo}
        >
          <SlidersHorizontal className="size-3.5 shrink-0" aria-hidden />
          {zh ? '任务信息' : 'Task info'}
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
              {!isTerminal ? (
                <DropdownMenu.Item className="flex cursor-pointer items-center gap-2 rounded-lg px-2.5 py-2 text-xs font-medium text-fg outline-none focus:bg-surface-hover" onSelect={onDiscussWithPersonal}>
                  <MessageSquare className="size-3.5 shrink-0 text-fg-muted" aria-hidden />
                  {zh ? '和主助理讨论' : 'Discuss with assistant'}
                </DropdownMenu.Item>
              ) : null}
              {canPause && !pausedWait && !showToolbarPause ? (
                <DropdownMenu.Item className="flex cursor-pointer items-center gap-2 rounded-lg px-2.5 py-2 text-xs font-medium text-fg outline-none focus:bg-surface-hover" onSelect={() => onExecute({ type: 'add_wait', wait: { kind: 'paused', reason: 'Paused by user', condition: {} } })}>
                  <Pause className="size-3.5 shrink-0 text-fg-muted" aria-hidden />
                  {copy.pauseTask}
                </DropdownMenu.Item>
              ) : null}
              {canOpenSchedule && !showToolbarSchedule ? (
                <DropdownMenu.Item disabled={!automationListLoaded} className="flex cursor-pointer items-center gap-2 rounded-lg px-2.5 py-2 text-xs font-medium text-fg outline-none focus:bg-surface-hover data-[disabled]:opacity-50" onSelect={onOpenSchedule}>
                  <CalendarClock className="size-3.5 shrink-0 text-fg-muted" aria-hidden />
                  {scheduleActionLabel}
                </DropdownMenu.Item>
              ) : null}
              {hasSecondaryOverflowItems ? <DropdownMenu.Separator className="my-1 h-px bg-edge-subtle" /> : null}
              {!isTerminal ? (
                <DropdownMenu.Item className="flex cursor-pointer items-center gap-2 rounded-lg px-2.5 py-2 text-xs font-medium text-danger outline-none hover:bg-surface-hover focus:bg-surface-hover" onSelect={onCancelTask}>
                  <XCircle className="size-3.5 shrink-0" aria-hidden />
                  {activeRun ? (zh ? '停止任务' : 'Stop task') : copy.cancelTask}
                </DropdownMenu.Item>
              ) : null}
              <DropdownMenu.Item className="flex cursor-pointer items-center gap-2 rounded-lg px-2.5 py-2 text-xs font-medium text-danger outline-none hover:bg-surface-hover focus:bg-surface-hover" onSelect={onRequestDelete} data-blocked={deleteBlocked || undefined}>
                <Trash2 className="size-3.5 shrink-0" aria-hidden />
                {copy.deleteTask}
              </DropdownMenu.Item>
            </DropdownMenu.Content>
          </DropdownMenu.Portal>
        </DropdownMenu.Root>
      </div>
      {error ? <p role="alert" className="basis-full text-sm text-danger">{error}</p> : null}
    </div>
  );
}
