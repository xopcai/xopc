import { taskDescriptionForDisplay, type TaskRunStatus } from '@xopcai/gateway-contract';
import { Bell, MessageCircle } from 'lucide-react';
import { useState, type Ref } from 'react';
import { Link, useNavigate } from 'react-router-dom';

import { Button } from '@/components/ui/button';
import { ChatMarkdownRenderer } from '@/features/chat/rendering/markdown/chat-markdown-renderer';
import {
  formatOneShotFollowUpStatus,
  OneShotFollowUpDialog,
  stopOneShotFollowUpApi,
} from '@/features/proactive/one-shot-follow-up';

import { fetchTask, type TaskDetail } from './home-api';
import { currentTaskReceipt } from './task-detail-summary';
import { TaskExpandableContent } from './task-expandable-content';
import { TaskInputCard } from './task-input-card';
import { taskChatHref } from './task-detail-route';
import { taskTextForDisplay } from './task-result-presentation';

/** Keep actionable waits ahead of supporting status and historical results. */
export function TaskCurrentAction({ detail, executorName, language, onUpdated, ref, showDiscussAction = true }: {
  detail: TaskDetail;
  executorName?: string;
  language: 'zh' | 'en';
  onUpdated: (detail: TaskDetail) => void;
  ref?: Ref<HTMLElement>;
  showDiscussAction?: boolean;
}) {
  const zh = language === 'zh';
  const navigate = useNavigate();
  const [followUpDialogId, setFollowUpDialogId] = useState<string | null>(null);
  const [followUpBusy, setFollowUpBusy] = useState(false);
  const [followUpNotice, setFollowUpNotice] = useState<string | null>(null);

  const pausedWait = detail.waits.find((wait) => wait.kind === 'paused');
  const actionableWaits = detail.allowedCommands.includes('resolve_wait') && !pausedWait
    ? detail.waits.filter((wait) => (wait.kind === 'user_input'
      || (wait.kind === 'approval' && typeof wait.condition.capability === 'string'))
      && wait.condition.type !== 'connection')
    : [];
  const needsAttention = detail.presentation.status === 'waiting_user';
  const receipt = currentTaskReceipt(detail);
  const activeRun = detail.runs.find((run) => !run.parentRunId && ['queued', 'running', 'waiting', 'verifying'].includes(run.status));
  const activeProgress: Partial<Record<TaskRunStatus, string>> = {
    queued: zh ? '等待开始执行。' : 'Waiting to start.',
    running: executorName
      ? (zh ? `${executorName} 正在处理任务。` : `${executorName} is working on the task.`)
      : (zh ? '任务处理中。' : 'The task is in progress.'),
    waiting: zh ? '任务正在等待继续。' : 'The task is waiting to resume.',
    verifying: zh ? '正在检查执行结果。' : 'Checking the result.',
  };
  const isTerminal = detail.status === 'completed' || detail.status === 'cancelled';
  const summary = taskTextForDisplay(detail.presentation.reason ?? pausedWait?.reason ?? detail.waits[0]?.reason
    ?? (detail.status === 'cancelled'
      ? receipt?.summary ?? (zh ? '任务已取消。' : 'The task was cancelled.')
      : isTerminal
        ? receipt?.summary ?? (zh ? '任务已完成，可查看交付物与执行结果。' : 'The task has completed. Review its deliverables and results.')
        : (activeRun && activeProgress[activeRun.status]) ?? receipt?.summary
          ?? (zh ? '任务已排队，可立即开始执行或设置执行时间。' : 'The task is queued. Start it now or set an execution time.')), language);

  const primaryFollowUp = detail.oneShotFollowUps?.[0];

  async function refreshTaskDetail() {
    try {
      const latest = await fetchTask(detail.task.id);
      onUpdated(latest);
    } catch {
      // Realtime or SWR revalidation will recover on transient fetch error.
    }
  }

  async function handleStopFollowUp() {
    if (!primaryFollowUp || followUpBusy) return;
    setFollowUpBusy(true);
    setFollowUpNotice(null);
    try {
      const result = await stopOneShotFollowUpApi(primaryFollowUp.followUpId, primaryFollowUp.revision);
      if (result.outcome === 'already_delivered') {
        setFollowUpNotice(zh ? '已提醒，跟进已结束。' : 'Already reminded; follow-up has ended.');
      } else if (result.outcome === 'stopped') {
        setFollowUpNotice(zh ? '已停止这次跟进。' : 'Follow-up stopped.');
      }
      await refreshTaskDetail();
    } catch {
      await refreshTaskDetail();
    } finally {
      setFollowUpBusy(false);
    }
  }

  function discussWithPersonal() {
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
  }

  const inlineWaitTexts = new Set(
    actionableWaits.flatMap((wait) => [
      wait.reason.trim(),
      typeof wait.condition.question === 'string' ? wait.condition.question.trim() : '',
    ]).filter(Boolean),
  );
  const extraAttention = actionableWaits.length > 0
    ? detail.attention.filter((item) => {
        const text = taskTextForDisplay(item.summary, language).trim();
        return Boolean(text) && !inlineWaitTexts.has(text) && !inlineWaitTexts.has(item.summary.trim());
      })
    : detail.attention;

  const attentionContent = extraAttention.length > 0 ? <ul className="mt-3 space-y-3">
    {extraAttention.map((item, index) => {
      const hasInlineControl = actionableWaits.some((wait) => (item.kind === 'input_required' && wait.kind === 'user_input')
        || (item.kind === 'approval_required' && wait.kind === 'approval'));
      const text = taskTextForDisplay(item.summary, language);
      return <li key={`${item.kind}-${index}`} className="text-sm leading-6 text-fg-muted">
        <TaskExpandableContent content={text} contentKey={`${detail.task.id}:attention:${item.kind}:${index}`} language={language} previewHeight={72}>
          <ChatMarkdownRenderer content={taskDescriptionForDisplay(text)} compact breaks />
        </TaskExpandableContent>
        {!hasInlineControl && (item.kind === 'input_required' || item.kind === 'approval_required') ? <Link className="mt-2 inline-flex min-h-11 items-center rounded-lg bg-accent-soft px-3 font-medium text-accent-fg" to={taskChatHref(detail.task.id)}>{zh ? (item.kind === 'approval_required' ? '查看并决定' : '补充信息') : (item.kind === 'approval_required' ? 'Review decision' : 'Provide information')}</Link> : null}
      </li>;
    })}
  </ul> : null;

  return <section ref={ref} tabIndex={-1} aria-label={zh ? '当前需要处理' : 'Current action'} className="rounded-xl bg-surface-panel p-4">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 className="text-sm font-semibold text-fg">{needsAttention
        ? (zh ? '需要你处理' : 'Your action needed')
        : (zh ? '当前进展' : 'Current progress')}{actionableWaits.length > 1 ? ` · ${actionableWaits.length}` : ''}</h2>
      {showDiscussAction && !isTerminal && (
        <Button
          type="button"
          variant="ghost"
          className="min-h-8 gap-1.5 px-2.5 text-xs text-fg-muted hover:text-fg"
          onClick={discussWithPersonal}
        >
          <MessageCircle className="size-3.5" aria-hidden />
          {zh ? '和智能体讨论' : 'Discuss with agent'}
        </Button>
      )}
    </div>

    {primaryFollowUp && (
      <div
        data-task-one-shot-followup={primaryFollowUp.followUpId}
        className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-edge bg-surface-inset/60 px-3 py-2 text-xs"
      >
        <div className="flex min-w-0 items-center gap-2">
          <Bell className="size-3.5 shrink-0 text-fg-muted" aria-hidden />
          <span className="truncate text-fg">
            {zh ? '条件跟进：' : 'Follow-up: '}
            <span className="font-medium">{formatOneShotFollowUpStatus(primaryFollowUp, zh)}</span>
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <button
            type="button"
            onClick={() => setFollowUpDialogId(primaryFollowUp.followUpId)}
            className="rounded px-2 py-1 font-medium text-accent hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
          >
            {zh ? '查看跟进' : 'View follow-up'}
          </button>
          {primaryFollowUp.status === 'active' && (
            <button
              type="button"
              disabled={followUpBusy}
              onClick={() => void handleStopFollowUp()}
              className="rounded border border-edge px-2 py-1 text-fg-muted hover:bg-surface-hover hover:text-fg disabled:opacity-50"
            >
              {followUpBusy ? (zh ? '正在停止' : 'Stopping') : (zh ? '停止跟进' : 'Stop follow-up')}
            </button>
          )}
        </div>
      </div>
    )}
    {followUpNotice && (
      <p role="status" className="mt-2 text-xs text-fg-muted">{followUpNotice}</p>
    )}

    {actionableWaits.map((wait) => <TaskInputCard key={wait.id} wait={wait} detail={detail} zh={zh} onUpdated={onUpdated} />)}
    {actionableWaits.length > 0 ? attentionContent ? <details className="mt-3"><summary className="cursor-pointer text-xs text-fg-muted">{zh ? '等待详情' : 'Waiting details'}</summary>{attentionContent}</details> : null
      : attentionContent ?? <TaskExpandableContent content={summary} contentKey={`${detail.task.id}:current-progress`} language={language} previewHeight={72} className="mt-2 text-sm leading-6 text-fg-muted">
        <ChatMarkdownRenderer content={taskDescriptionForDisplay(summary)} compact />
      </TaskExpandableContent>}

    {followUpDialogId && (
      <OneShotFollowUpDialog
        followUpId={followUpDialogId}
        open={Boolean(followUpDialogId)}
        onOpenChange={open => { if (!open) setFollowUpDialogId(null); }}
        onChanged={() => void refreshTaskDetail()}
      />
    )}
  </section>;
}
