import type { ExecutionJob, ExecutionJobStatus } from '@xopcai/endpoint-tools-protocol';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  CircleDot,
  GitBranch,
  GitMerge,
  Laptop,
  Loader2,
  RefreshCw,
  ShieldAlert,
  Square,
  Trash2,
  XCircle,
} from 'lucide-react';
import { memo, useEffect, useState } from 'react';

import {
  cancelExecutionJob,
  decideExecutionApproval,
  finalizeExecutionJob,
  reconcileExecutionJob,
  useExecutionJob,
} from '@/features/endpoint-tools/execution-plane-api';
import { cn } from '@/lib/cn';
import { useLocaleStore } from '@/stores/locale-store';

function formatElapsed(startedAt: number | undefined, finishedAt: number | undefined, nowMs: number, zh: boolean): string {
  if (!startedAt) return '';
  const totalSec = Math.max(0, Math.floor(((finishedAt ?? nowMs) - startedAt) / 1000));
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  if (min === 0) return zh ? `${sec}秒` : `${sec}s`;
  return zh ? `${min}分${sec}秒` : `${min}m ${sec}s`;
}

function formatStatusLabel(status: ExecutionJobStatus, zh: boolean): string {
  switch (status) {
    case 'created':
      return zh ? '等待设备' : 'Waiting for device';
    case 'awaiting_approval':
      return zh ? '等待审批' : 'Needs approval';
    case 'running':
      return zh ? '执行中' : 'Running';
    case 'cancelling':
      return zh ? '停止中…' : 'Stopping…';
    case 'succeeded':
      return zh ? '已完成' : 'Completed';
    case 'failed':
      return zh ? '执行失败' : 'Failed';
    case 'cancelled':
      return zh ? '已停止' : 'Stopped';
    case 'unknown':
      return zh ? '状态待确认' : 'Status unknown';
  }
}

function isJobActive(status: ExecutionJobStatus): boolean {
  return status === 'created'
    || status === 'awaiting_approval'
    || status === 'running'
    || status === 'cancelling';
}

/**
 * Single live-updating Execution Job Card (ADR 0005).
 * Replaces repetitive progress messages with one structured card that updates in place via realtime events.
 */
export const ExecutionJobCard = memo(function ExecutionJobCard({
  jobId,
  initialJob,
  readonly = false,
}: {
  jobId: string;
  initialJob?: ExecutionJob;
  readonly?: boolean;
}) {
  const zh = useLocaleStore((s) => s.language) === 'zh';
  const swr = useExecutionJob(initialJob ? null : jobId);
  const job = initialJob ?? swr.data;
  const [expanded, setExpanded] = useState(false);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const active = job ? isJobActive(job.status) : false;
  useEffect(() => {
    if (!active) return;
    const timer = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [active]);

  if (!job) {
    if (!swr.error) return null;
    return <button type="button" onClick={() => void swr.mutate()} className="text-xs text-danger">
      {zh ? '任务暂不可用，点击重试' : 'Job unavailable. Retry'}
    </button>;
  }
  const expired = !job.pendingApproval?.expiresAt || job.pendingApproval.expiresAt <= nowMs;

  const elapsed = formatElapsed(job.startedAt ?? job.createdAt, job.finishedAt, nowMs, zh);
  const recentSteps = job.events.slice(-4);
  const driverLabel = job.driver === 'claude' ? 'Claude Code' : job.driver === 'codex' ? 'Codex' : job.kind;
  const canCancel = job.kind === 'coding_agent' && !readonly && !job.cancelPending && (active || job.status === 'unknown') && job.status !== 'cancelling';
  const showDeliveryActions = !readonly
    && ['succeeded', 'failed', 'cancelled'].includes(job.status)
    && ['none', 'ready_for_review'].includes(job.delivery.state)
    && Boolean(job.delivery.worktreeBranch);

  const handleStop = async () => {
    if (busyAction) return;
    setBusyAction('cancel');
    setActionError(null);
    try {
      const updated = await cancelExecutionJob(job.jobId, 'Stopped by user');
      if (!initialJob) await swr.mutate(updated, { revalidate: false });
    } catch (err) {
      setActionError(err instanceof Error ? err.message : (zh ? '停止请求失败' : 'Failed to stop job'));
    } finally {
      setBusyAction(null);
    }
  };

  const handleApproval = async (decision: 'approve' | 'deny') => {
    if (!job.pendingApproval || busyAction || expired) return;
    setBusyAction(`approval:${decision}`);
    setActionError(null);
    try {
      const updated = await decideExecutionApproval(job.jobId, job.pendingApproval.approvalId, decision);
      if (!initialJob) await swr.mutate(updated, { revalidate: false });
    } catch (err) {
      setActionError(err instanceof Error ? err.message : (zh ? '审批提交失败' : 'Approval failed'));
    } finally {
      setBusyAction(null);
    }
  };

  const handleFinalize = async (action: 'merge_to_current' | 'keep_branch' | 'discard') => {
    if (busyAction) return;
    if (action === 'discard' && !window.confirm(zh ? '丢弃独立工作区中的所有更改？' : 'Discard all worktree changes?')) return;
    setBusyAction(`finalize:${action}`);
    setActionError(null);
    try {
      const updated = await finalizeExecutionJob(job.jobId, action);
      if (!initialJob) await swr.mutate(updated, { revalidate: false });
    } catch (err) {
      setActionError(err instanceof Error ? err.message : (zh ? '交付操作失败' : 'Finalize action failed'));
    } finally {
      setBusyAction(null);
    }
  };

  const handleReconcile = async () => {
    if (busyAction) return;
    setBusyAction('reconcile');
    setActionError(null);
    try {
      const updated = await reconcileExecutionJob(job.jobId);
      if (updated && !initialJob) await swr.mutate(updated, { revalidate: false });
    } catch (err) {
      setActionError(err instanceof Error ? err.message : (zh ? '状态对账失败' : 'Failed to reconcile status'));
    } finally {
      setBusyAction(null);
    }
  };

  return (
    <div
      data-execution-job-card={job.jobId}
      data-execution-job-status={job.status}
      className="rounded-xl border border-edge bg-surface-panel p-3.5 text-xs"
    >
      {/* Header */}
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0 space-y-0.5">
          <div className="flex flex-wrap items-center gap-1.5 font-medium text-fg">
            <Laptop className="size-3.5 shrink-0 text-accent-fg" aria-hidden />
            <span className="truncate">{job.deviceName}</span>
            {job.workspaceLabel ? (
              <span className="truncate text-fg-muted">· {job.workspaceLabel}</span>
            ) : null}
          </div>
          <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-fg-muted">
            <span className="rounded bg-surface-inset px-1.5 py-0.5 font-mono text-fg">
              {driverLabel}
            </span>
            {job.delivery.worktreeBranch ? (
              <span className="inline-flex items-center gap-1 font-mono text-fg-subtle">
                <GitBranch className="size-3 shrink-0" aria-hidden />
                {job.delivery.worktreeBranch}
              </span>
            ) : null}
          </div>
        </div>

        <span
          className={cn(
            'inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium',
            job.status === 'succeeded' && 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400',
            (job.status === 'running' || job.status === 'created') && 'bg-accent-soft text-accent-fg',
            (job.status === 'awaiting_approval' || job.status === 'cancelling' || job.status === 'unknown')
              && 'bg-amber-500/10 text-amber-600 dark:text-amber-400',
            (job.status === 'failed' || job.status === 'cancelled') && 'bg-danger-soft text-danger',
          )}
        >
          {active ? (
            <Loader2 className="size-3 animate-spin" aria-hidden />
          ) : job.status === 'succeeded' ? (
            <CheckCircle2 className="size-3" aria-hidden />
          ) : job.status === 'unknown' ? (
            <AlertTriangle className="size-3" aria-hidden />
          ) : (
            <XCircle className="size-3" aria-hidden />
          )}
          <span>{formatStatusLabel(job.status, zh)}</span>
        </span>
      </div>

      {/* Step Checklist */}
      {recentSteps.length > 0 ? (
        <ul className="mt-2.5 space-y-1 border-t border-edge-subtle pt-2.5">
          {recentSteps.map((evt, index) => {
            const isLastRunning = active && index === recentSteps.length - 1;
            return (
              <li key={evt.seq} className="flex items-start gap-1.5 text-fg-muted">
                {evt.kind === 'error' ? (
                  <XCircle className="mt-0.5 size-3.5 shrink-0 text-danger" aria-hidden />
                ) : isLastRunning ? (
                  <CircleDot className="mt-0.5 size-3.5 shrink-0 text-accent-fg" aria-hidden />
                ) : (
                  <Check className="mt-0.5 size-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" aria-hidden />
                )}
                <span className="min-w-0 flex-1 break-words leading-snug text-fg">
                  {evt.text}
                </span>
              </li>
            );
          })}
        </ul>
      ) : null}

      {/* Inline Approval Prompt */}
      {job.status === 'unknown' && job.cancelPending ? (
        <p role="status">{zh ? '尚未确认停止，等待电脑重新连接或核实进程。' : 'Stop unconfirmed. Waiting for the desktop to verify the process.'}</p>
      ) : null}
      {job.status === 'awaiting_approval' && job.kind === 'coding_agent' && job.pendingApproval && !readonly ? (
        <div
          data-execution-job-approval={job.pendingApproval.approvalId}
          className="mt-2.5 rounded-lg border border-amber-500/30 bg-amber-500/5 p-2.5"
        >
          <div className="flex items-start gap-2">
            <ShieldAlert className="mt-0.5 size-4 shrink-0 text-amber-600 dark:text-amber-400" aria-hidden />
            <div className="min-w-0 flex-1 space-y-1.5">
              <p className="font-medium text-fg">
                {zh ? '需要你的批准才能继续执行' : 'Approval required to continue'}
              </p>
              <p className="break-words font-mono text-[11px] text-fg-muted">
                {job.pendingApproval.summary}
              </p>
              {expired ? <p>{zh ? '审批已过期，请停止任务后重新发起。' : 'Approval expired. Stop and restart the job.'}</p> : null}
              <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                <button
                  type="button"
                  disabled={busyAction !== null || expired}
                  onClick={() => void handleApproval('approve')}
                  className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-lg bg-accent px-2.5 text-xs font-medium text-white hover:opacity-95 disabled:opacity-50"
                >
                  {busyAction === 'approval:approve' ? <Loader2 className="size-3 animate-spin" aria-hidden /> : null}
                  <span>{zh ? '允许执行' : 'Approve'}</span>
                </button>
                <button
                  type="button"
                  disabled={busyAction !== null || expired}
                  onClick={() => void handleApproval('deny')}
                  className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-lg border border-edge bg-surface-panel px-2.5 text-xs font-medium text-fg hover:bg-surface-hover disabled:opacity-50"
                >
                  <span>{zh ? '拒绝' : 'Deny'}</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      ) : null}

      {/* Worktree Delivery Actions */}
      {showDeliveryActions ? (
        <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-edge-subtle bg-surface-inset px-2.5 py-2">
          <span className="text-fg-muted">
            {job.delivery.changedFiles?.length
              ? (zh ? `已变更 ${job.delivery.changedFiles.length} 个文件（独立分支）` : `${job.delivery.changedFiles.length} files changed in worktree`)
              : (zh ? '独立分支已完成，待处理' : 'Worktree ready for review')}
          </span>
          <div className="flex flex-wrap items-center gap-1.5">
            {job.status === 'succeeded' ? <button
              type="button"
              disabled={busyAction !== null}
              onClick={() => void handleFinalize('merge_to_current')}
              className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-lg bg-accent px-2.5 text-xs font-medium text-white hover:opacity-95 disabled:opacity-50"
            >
              <GitMerge className="size-3.5" aria-hidden />
              <span>{zh ? '合并到当前分支' : 'Merge into current branch'}</span>
            </button> : null}
            <button
              type="button"
              disabled={busyAction !== null}
              onClick={() => void handleFinalize('keep_branch')}
              className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-lg border border-edge bg-surface-panel px-2 text-xs font-medium text-fg hover:bg-surface-hover disabled:opacity-50"
            >
              <span>{zh ? '保留分支' : 'Keep branch'}</span>
            </button>
            <button
              type="button"
              disabled={busyAction !== null}
              onClick={() => void handleFinalize('discard')}
              className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-lg border border-edge bg-surface-panel px-2 text-xs font-medium text-fg-muted hover:bg-surface-hover hover:text-danger disabled:opacity-50"
            >
              <Trash2 className="size-3" aria-hidden />
              <span>{zh ? '丢弃' : 'Discard'}</span>
            </button>
          </div>
        </div>
      ) : null}

      {/* Error / Finalized Delivery Banner */}
      {job.summary && job.finishedAt ? (
        <p className="mt-2 max-h-48 overflow-auto whitespace-pre-wrap break-words">{job.summary}</p>
      ) : null}
      {job.error ? (
        <p className="mt-2 rounded-lg bg-danger-soft/50 px-2.5 py-1.5 text-danger">{job.error}</p>
      ) : null}
      {job.delivery.state !== 'none' && job.delivery.state !== 'ready_for_review' && job.delivery.message ? (
        <p className="mt-2 text-fg-muted">{job.delivery.message}</p>
      ) : null}
      {actionError ? (
        <p role="alert" className="mt-2 text-danger">{actionError}</p>
      ) : null}

      {/* Expandable Full Event Details */}
      {expanded && job.events.length > 0 ? (
        <div className="mt-2.5 max-h-48 overflow-y-auto rounded-lg border border-edge-subtle bg-surface-inset p-2 font-mono text-[11px] text-fg-muted">
          {job.events.map((evt) => (
            <div key={evt.seq} className="truncate py-0.5">
              <span className="text-fg-subtle">#{evt.seq}</span> [{evt.kind}] {evt.text}
            </div>
          ))}
        </div>
      ) : null}

      {/* Footer */}
      <div className="mt-2.5 flex items-center justify-between gap-2 border-t border-edge-subtle pt-2 text-fg-muted">
        <span>{elapsed}</span>
        <div className="flex items-center gap-1.5">
          {job.events.length > 0 ? (
            <button
              type="button"
              onClick={() => setExpanded((v) => !v)}
              className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-lg border border-edge bg-surface-inset px-2 text-xs font-medium text-fg hover:bg-surface-hover"
            >
              {expanded ? <ChevronUp className="size-3.5" aria-hidden /> : <ChevronDown className="size-3.5" aria-hidden />}
              <span>{expanded ? (zh ? '收起详情' : 'Hide details') : (zh ? '查看详情' : 'Details')}</span>
            </button>
          ) : null}
          {!readonly && (job.status === 'unknown' || job.status === 'cancelling') ? (
            <button
              type="button"
              disabled={busyAction !== null}
              onClick={() => void handleReconcile()}
              className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-lg border border-edge bg-surface-inset px-2 text-xs font-medium text-fg hover:bg-surface-hover disabled:opacity-50"
            >
              <RefreshCw className={cn('size-3.5', busyAction === 'reconcile' && 'animate-spin')} aria-hidden />
              <span>{zh ? '刷新状态' : 'Reconcile'}</span>
            </button>
          ) : null}
          {canCancel || job.status === 'cancelling' ? (
            <button
              type="button"
              disabled={!canCancel || busyAction === 'cancel'}
              onClick={() => void handleStop()}
              className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-lg border border-danger/30 bg-danger-soft/40 px-2.5 text-xs font-medium text-danger hover:bg-danger-soft disabled:cursor-wait disabled:opacity-60"
            >
              {busyAction === 'cancel' || job.status === 'cancelling' ? (
                <Loader2 className="size-3 animate-spin" aria-hidden />
              ) : (
                <Square className="size-3" aria-hidden />
              )}
              <span>
                {job.status === 'cancelling' || busyAction === 'cancel'
                  ? (zh ? '等待停止回执…' : 'Stopping…')
                  : (zh ? '停止' : 'Stop')}
              </span>
            </button>
          ) : null}
        </div>
      </div>
    </div>
  );
});
