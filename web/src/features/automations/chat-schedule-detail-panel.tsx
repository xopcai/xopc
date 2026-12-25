import type { ChatScheduleRun, ChatScheduleStatus } from '@xopcai/gateway-contract';
import {
  AlertCircle,
  CalendarClock,
  CheckCircle2,
  Clock,
  ExternalLink,
  MessageSquare,
  MinusCircle,
  Pause,
  Pencil,
  Play,
  SkipForward,
  Trash2,
  XCircle,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import useSWR from 'swr';

import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import {
  activateChatScheduleDraft,
  cancelChatScheduleDraft,
  deleteChatSchedule,
  fetchChatScheduleState,
  formatScheduleCadence,
  formatScheduleTimeShort,
  formatSkipReason,
  triggerChatScheduleNow,
  updateChatSchedule,
  type ChatScheduleOverviewItem,
} from '@/features/chat/schedules/chat-schedule-api';
import { ChatScheduleDialog } from '@/features/chat/schedules/chat-schedule-dialog';
import type { Project } from '@/features/projects/api';
import { cn } from '@/lib/cn';
import type { StoredLanguage } from '@/lib/storage';

export function chatScheduleTitle(item: ChatScheduleOverviewItem): string {
  const raw = (item.watchPrompt || item.prompt).replace(/\s+/g, ' ').trim();
  return raw || item.conversationName || item.conversationId;
}

export function chatScheduleStatusMeta(
  status: ChatScheduleStatus,
  language: StoredLanguage,
): { label: string; dotClass: string; badgeClass: string } {
  const zh = language === 'zh';
  switch (status) {
    case 'active':
      return {
        label: zh ? '运行中' : 'Active',
        dotClass: 'bg-emerald-500',
        badgeClass: 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300',
      };
    case 'draft':
      return {
        label: zh ? '待确认' : 'Draft',
        dotClass: 'bg-amber-500',
        badgeClass: 'border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300',
      };
    case 'paused':
      return {
        label: zh ? '已暂停' : 'Paused',
        dotClass: 'bg-fg-subtle',
        badgeClass: 'border-edge bg-surface-subtle text-fg-muted',
      };
    case 'completed':
      return {
        label: zh ? '已完成' : 'Completed',
        dotClass: 'bg-sky-500',
        badgeClass: 'border-sky-500/30 bg-sky-500/10 text-sky-700 dark:text-sky-300',
      };
    case 'expired':
      return {
        label: zh ? '已到期' : 'Expired',
        dotClass: 'bg-fg-subtle',
        badgeClass: 'border-edge bg-surface-subtle text-fg-muted',
      };
    case 'failed':
      return {
        label: zh ? '已失败' : 'Failed',
        dotClass: 'bg-red-500',
        badgeClass: 'border-red-500/30 bg-red-500/10 text-red-700 dark:text-red-300',
      };
    default:
      return {
        label: zh ? '已取消' : 'Cancelled',
        dotClass: 'bg-fg-subtle',
        badgeClass: 'border-edge bg-surface-subtle text-fg-muted',
      };
  }
}

function RunStatusBadge({ run, language }: { run: ChatScheduleRun; language: StoredLanguage }) {
  const zh = language === 'zh';
  switch (run.status) {
    case 'succeeded':
      return (
        <span className="inline-flex items-center gap-1 text-xs font-medium text-emerald-700 dark:text-emerald-300">
          <CheckCircle2 className="size-3.5" aria-hidden />
          {run.decision === 'stop'
            ? (zh ? '满足条件停止' : 'Stopped')
            : (zh ? '已派发' : 'Dispatched')}
        </span>
      );
    case 'noop':
      return (
        <span className="inline-flex items-center gap-1 text-xs text-fg-muted">
          <MinusCircle className="size-3.5" aria-hidden />
          {zh ? '无变化' : 'No change'}
        </span>
      );
    case 'skipped':
      return (
        <span className="inline-flex items-center gap-1 text-xs text-amber-700 dark:text-amber-300">
          <SkipForward className="size-3.5" aria-hidden />
          {zh ? '已跳过' : 'Skipped'}
        </span>
      );
    case 'failed':
      return (
        <span className="inline-flex items-center gap-1 text-xs font-medium text-red-700 dark:text-red-300">
          <AlertCircle className="size-3.5" aria-hidden />
          {zh ? '失败' : 'Failed'}
        </span>
      );
    case 'running':
      return (
        <span className="inline-flex items-center gap-1 text-xs font-medium text-accent-fg">
          <Clock className="size-3.5" aria-hidden />
          {zh ? '执行中' : 'Running'}
        </span>
      );
    default:
      return <span className="text-xs text-fg-muted">{run.status}</span>;
  }
}

export function ChatScheduleDetailPanel({
  schedule,
  projects,
  language,
  onMutated,
  onDeleted,
}: {
  schedule: ChatScheduleOverviewItem;
  projects: Project[];
  language: StoredLanguage;
  onMutated: () => Promise<void> | void;
  onDeleted?: () => void;
}) {
  const zh = language === 'zh';
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [editOpen, setEditOpen] = useState(false);

  const stateSwr = useSWR(
    ['chat-schedule-state', schedule.conversationId],
    () => fetchChatScheduleState(schedule.conversationId, 30),
    { refreshInterval: 10_000 },
  );

  useEffect(() => {
    const onScheduleUpdated = (event: Event) => {
      const detail = (event as CustomEvent<{ conversationId?: string }>).detail;
      if (detail?.conversationId && detail.conversationId !== schedule.conversationId) return;
      void stateSwr.mutate();
    };
    window.addEventListener('session-schedule-updated', onScheduleUpdated);
    return () => window.removeEventListener('session-schedule-updated', onScheduleUpdated);
  }, [schedule.conversationId, stateSwr.mutate]);

  const statusMeta = chatScheduleStatusMeta(schedule.status, language);
  const projectName = useMemo(
    () => (schedule.projectId ? projects.find((item) => item.id === schedule.projectId)?.name : undefined),
    [projects, schedule.projectId],
  );
  const runs = useMemo(
    () => (stateSwr.data?.runs ?? []).filter((run) => run.scheduleId === schedule.id),
    [schedule.id, stateSwr.data?.runs],
  );

  async function runAction(key: string, fn: () => Promise<unknown>, afterDelete = false) {
    setBusyKey(key);
    setActionError(null);
    try {
      await fn();
      await Promise.all([stateSwr.mutate(), Promise.resolve(onMutated())]);
      if (afterDelete) onDeleted?.();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyKey(null);
    }
  }

  const isDraft = schedule.status === 'draft';
  const isActive = schedule.status === 'active';
  const isPaused = schedule.status === 'paused';
  const isTerminal = !isDraft && !isActive && !isPaused;

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl bg-surface-panel">
      <div className="shrink-0 border-b border-edge px-5 py-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className={cn('inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-xs font-medium', statusMeta.badgeClass)}>
                <span className={cn('size-1.5 rounded-full', statusMeta.dotClass)} aria-hidden />
                {statusMeta.label}
              </span>
              <span className="rounded-full border border-edge bg-surface-base px-2 py-0.5 text-xs text-fg-muted">
                {schedule.mode === 'watch'
                  ? (zh ? '定时跟进（Watcher）' : 'Watch mode')
                  : (zh ? '定时直发' : 'Direct message')}
              </span>
              {projectName ? (
                <span className="rounded-full border border-edge bg-surface-base px-2 py-0.5 text-xs text-fg-muted">
                  {projectName}
                </span>
              ) : null}
            </div>
            <h2 className="mt-2 break-words text-base font-semibold leading-6 text-fg">
              {chatScheduleTitle(schedule)}
            </h2>
            <div className="mt-1.5 flex flex-wrap items-center gap-3 text-xs text-fg-muted">
              <Link
                to={`/chat/${encodeURIComponent(schedule.conversationId)}`}
                className="inline-flex items-center gap-1.5 text-accent-fg hover:underline"
              >
                <MessageSquare className="size-3.5 shrink-0" aria-hidden />
                <span className="max-w-[20rem] truncate">
                  {schedule.conversationName || schedule.conversationId}
                </span>
                <ExternalLink className="size-3 shrink-0" aria-hidden />
              </Link>
              <span className="inline-flex items-center gap-1">
                <CalendarClock className="size-3.5" aria-hidden />
                {formatScheduleCadence(schedule.schedule, language)}
              </span>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {isDraft ? (
              <>
                <Button
                  variant="primary"
                  className="h-8 px-2.5 text-xs"
                  disabled={busyKey !== null}
                  onClick={() => void runAction('activate', () => activateChatScheduleDraft(schedule.conversationId, schedule.id))}
                >
                  <Play className="size-3.5" aria-hidden />
                  {zh ? '激活' : 'Activate'}
                </Button>
                <Button
                  variant="ghost"
                  className="h-8 px-2.5 text-xs"
                  disabled={busyKey !== null}
                  onClick={() => void runAction('cancel-draft', () => cancelChatScheduleDraft(schedule.conversationId, schedule.id), true)}
                >
                  <XCircle className="size-3.5" aria-hidden />
                  {zh ? '取消草稿' : 'Discard draft'}
                </Button>
              </>
            ) : (
              <>
                {!isTerminal ? (
                  <Button
                    variant="secondary"
                    className="h-8 px-2.5 text-xs"
                    disabled={busyKey !== null}
                    onClick={() => void runAction('trigger', () => triggerChatScheduleNow(schedule.conversationId, schedule.id))}
                  >
                    <Play className="size-3.5" aria-hidden />
                    {schedule.mode === 'watch'
                      ? (zh ? '立即检查' : 'Check now')
                      : (zh ? '立即触发' : 'Run now')}
                  </Button>
                ) : null}
                {isActive ? (
                  <Button
                    variant="ghost"
                    className="h-8 px-2.5 text-xs"
                    disabled={busyKey !== null}
                    onClick={() => void runAction('pause', () => updateChatSchedule(schedule.conversationId, schedule.id, { status: 'paused' }))}
                  >
                    <Pause className="size-3.5" aria-hidden />
                    {zh ? '暂停' : 'Pause'}
                  </Button>
                ) : isPaused ? (
                  <Button
                    variant="primary"
                    className="h-8 px-2.5 text-xs"
                    disabled={busyKey !== null}
                    onClick={() => void runAction('resume', () => updateChatSchedule(schedule.conversationId, schedule.id, { status: 'active' }))}
                  >
                    <Play className="size-3.5" aria-hidden />
                    {zh ? '恢复' : 'Resume'}
                  </Button>
                ) : null}
                <Button
                  variant="ghost"
                  className="h-8 px-2.5 text-xs"
                  disabled={busyKey !== null}
                  onClick={() => setEditOpen(true)}
                >
                  <Pencil className="size-3.5" aria-hidden />
                  {isTerminal
                    ? (zh ? '编辑并重新启用' : 'Edit & re-enable')
                    : (zh ? '编辑' : 'Edit')}
                </Button>
                <Button
                  variant="ghost"
                  disabled={busyKey !== null}
                  className="h-8 px-2.5 text-xs text-red-700 hover:bg-red-500/10 hover:text-red-700 dark:text-red-300 dark:hover:text-red-200"
                  onClick={() => void runAction('delete', () => deleteChatSchedule(schedule.conversationId, schedule.id), true)}
                >
                  <Trash2 className="size-3.5" aria-hidden />
                  {zh ? '删除' : 'Delete'}
                </Button>
              </>
            )}
          </div>
        </div>

        {actionError ? (
          <div role="alert" className="mt-3 rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-700 dark:text-red-300">
            {actionError}
          </div>
        ) : null}
      </div>

      <div className="@container/watch-detail min-h-0 flex-1 space-y-5 overflow-y-auto px-5 py-4">
        <div className="grid grid-cols-2 gap-3 rounded-xl border border-edge bg-surface-base p-4 @[34rem]/watch-detail:grid-cols-4">
          <div>
            <div className="text-xs text-fg-muted">{zh ? '下次执行' : 'Next run'}</div>
            <div className="mt-1 text-sm font-medium text-fg">
              {isActive ? formatScheduleTimeShort(schedule.nextRunAtMs, language) : '—'}
            </div>
          </div>
          <div>
            <div className="text-xs text-fg-muted">{zh ? '最近执行' : 'Last run'}</div>
            <div className="mt-1 text-sm font-medium text-fg">
              {formatScheduleTimeShort(schedule.lastRunAtMs, language)}
            </div>
          </div>
          <div>
            <div className="text-xs text-fg-muted">{zh ? '执行次数' : 'Runs'}</div>
            <div className="mt-1 text-sm font-medium text-fg">
              {schedule.maxRuns != null ? `${schedule.runCount} / ${schedule.maxRuns}` : schedule.runCount}
            </div>
          </div>
          <div>
            <div className="text-xs text-fg-muted">{zh ? '跳过 / 连续失败' : 'Skipped / Failures'}</div>
            <div className="mt-1 text-sm font-medium text-fg">
              {schedule.skipCount} / {schedule.consecutiveFailures}
            </div>
          </div>
        </div>

        {schedule.stoppedReason ? (
          <div className="rounded-xl border border-edge bg-surface-base p-4">
            <div className="text-xs font-medium text-fg-muted">{zh ? '停止原因' : 'Stopped reason'}</div>
            <p className="mt-1 whitespace-pre-wrap text-sm text-fg">{schedule.stoppedReason}</p>
            {schedule.stoppedEvidence ? (
              <p className="mt-1.5 whitespace-pre-wrap text-xs text-fg-muted">{schedule.stoppedEvidence}</p>
            ) : null}
          </div>
        ) : null}

        <div className="space-y-3 rounded-xl border border-edge bg-surface-base p-4">
          {schedule.watchPrompt ? (
            <div>
              <div className="text-xs font-medium text-fg-muted">
                {zh ? '检查指令（Watcher）' : 'Watch prompt'}
              </div>
              <p className="mt-1 whitespace-pre-wrap text-sm leading-6 text-fg">{schedule.watchPrompt}</p>
            </div>
          ) : null}
          <div>
            <div className="text-xs font-medium text-fg-muted">
              {schedule.mode === 'watch'
                ? (zh ? '派发给主对话的指令' : 'Dispatch prompt')
                : (zh ? '定时发送的指令' : 'Prompt')}
            </div>
            <p className="mt-1 whitespace-pre-wrap text-sm leading-6 text-fg">{schedule.prompt}</p>
          </div>
          {schedule.stopCondition ? (
            <div>
              <div className="text-xs font-medium text-fg-muted">{zh ? '自动停止条件' : 'Stop condition'}</div>
              <p className="mt-1 whitespace-pre-wrap text-sm text-fg-muted">{schedule.stopCondition}</p>
            </div>
          ) : null}
        </div>

        <section aria-label={zh ? '执行记录' : 'Recent runs'} className="space-y-2.5">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-fg-muted">
            {zh ? `最近记录 (${runs.length})` : `Recent runs (${runs.length})`}
          </h3>
          {stateSwr.isLoading && !stateSwr.data ? (
            <div className="space-y-2">
              <Skeleton className="h-14 w-full rounded-xl" />
              <Skeleton className="h-14 w-full rounded-xl" />
            </div>
          ) : runs.length === 0 ? (
            <div className="rounded-xl border border-dashed border-edge px-4 py-6 text-center text-xs text-fg-muted">
              {zh ? '暂无执行记录' : 'No runs recorded yet'}
            </div>
          ) : (
            <ul className="space-y-2">
              {runs.map((run) => (
                <li key={run.id} className="rounded-xl border border-edge bg-surface-base px-3.5 py-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span className="text-xs font-medium text-fg-muted">#{run.roundNumber}</span>
                      <RunStatusBadge run={run} language={language} />
                    </div>
                    <span className="text-xs text-fg-subtle">
                      {formatScheduleTimeShort(run.triggeredAtMs, language)}
                    </span>
                  </div>
                  {run.skipReason ? (
                    <p className="mt-1 text-xs text-amber-700 dark:text-amber-300">
                      {formatSkipReason(run.skipReason, language)}
                    </p>
                  ) : null}
                  {run.watcherSummary || run.summary ? (
                    <p className="mt-1 whitespace-pre-wrap text-xs leading-5 text-fg-muted">
                      {run.watcherSummary || run.summary}
                    </p>
                  ) : null}
                  {run.error ? (
                    <p className="mt-1 whitespace-pre-wrap text-xs text-red-700 dark:text-red-300">
                      {run.error}
                    </p>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>

      {editOpen ? (
        <ChatScheduleDialog
          open={editOpen}
          onOpenChange={setEditOpen}
          conversationId={schedule.conversationId}
          currentAgentId={schedule.agentId}
          schedules={stateSwr.data?.schedules ?? [schedule]}
          drafts={stateSwr.data?.drafts ?? []}
          runs={stateSwr.data?.runs ?? []}
          initialTab="config"
          initialScheduleId={schedule.id}
          language={language}
          onStateMutated={() => {
            void Promise.all([stateSwr.mutate(), Promise.resolve(onMutated())]).then(([nextState]) => {
              if (!nextState) return;
              const stillExists =
                (nextState.schedules ?? []).some((item) => item.id === schedule.id) ||
                (nextState.drafts ?? []).some((item) => item.id === schedule.id);
              if (!stillExists) {
                setEditOpen(false);
                onDeleted?.();
              }
            });
          }}
        />
      ) : null}
    </div>
  );
}
