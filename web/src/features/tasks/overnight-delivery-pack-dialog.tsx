import * as Dialog from '@radix-ui/react-dialog';
import type { HomeOvernightDeliverySummary, TaskDeliveryPack } from '@xopcai/gateway-contract';
import { CheckCircle2, CircleAlert, Clock, FileCheck2, Loader2, ShieldAlert, Sparkles, X } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';

import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { formatMediumDateTime } from '@/lib/date-formatters';
import {
  approveOutboxItem,
  discardOutboxItem,
  fetchTaskDeliveryPack,
} from './overnight-api';

function formatTokens(tokens: number): string {
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(1)}M`;
  if (tokens >= 1_000) return `${Math.round(tokens / 1_000)}k`;
  return String(tokens);
}

export function OvernightDeliveriesStrip({
  items,
  language,
  onOpenPack,
}: {
  items: readonly HomeOvernightDeliverySummary[];
  language: 'en' | 'zh';
  onOpenPack: (taskId: string) => void;
}) {
  if (items.length === 0) return null;
  const zh = language === 'zh';
  return (
    <section className="rounded-xl border border-edge bg-surface-panel p-4 sm:p-5">
      <div className="mb-3 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <FileCheck2 className="size-4 text-accent-fg" aria-hidden />
          <h2 className="text-sm font-semibold tracking-tight text-fg">
            {zh ? '今日交付包' : 'Morning delivery packs'}
          </h2>
          <span className="rounded-md bg-surface-inset px-1.5 py-0.5 text-xs font-medium text-fg-muted">
            {items.length}
          </span>
        </div>
        <span className="text-xs text-fg-muted">
          {zh ? '一页结论 · 自检 · 成本 · 待放行' : 'Summary · Checks · Cost · Outbox'}
        </span>
      </div>
      <div className="grid gap-2.5 sm:grid-cols-2">
        {items.map((item) => (
          <button
            key={item.taskId}
            type="button"
            onClick={() => onOpenPack(item.taskId)}
            className="flex min-w-0 flex-col items-start gap-1.5 rounded-lg border border-edge bg-surface-grouped p-3 text-left transition-colors hover:border-edge-strong hover:bg-surface-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
          >
            <div className="flex w-full items-center justify-between gap-2">
              <span className="truncate text-sm font-semibold text-fg">{item.title}</span>
              {item.pendingOutboxCount > 0 ? (
                <span className="shrink-0 rounded-md bg-warning-soft px-1.5 py-0.5 text-xs font-medium text-warning">
                  {zh ? `${item.pendingOutboxCount} 待放行` : `${item.pendingOutboxCount} outbox`}
                </span>
              ) : null}
            </div>
            <p className="line-clamp-2 text-xs leading-5 text-fg-muted">{item.summary}</p>
            <div className="mt-0.5 flex flex-wrap items-center gap-2 text-[11px] text-fg-muted">
              {item.criteriaTotal > 0 ? (
                <span>
                  {zh
                    ? `${item.criteriaPassed}/${item.criteriaTotal} 自检通过`
                    : `${item.criteriaPassed}/${item.criteriaTotal} checks`}
                </span>
              ) : null}
              {item.costUsd ? (
                <span>${item.costUsd}</span>
              ) : item.totalTokens > 0 ? (
                <span>{formatTokens(item.totalTokens)} tok</span>
              ) : null}
              <span>{formatMediumDateTime(item.completedAt, language)}</span>
            </div>
          </button>
        ))}
      </div>
    </section>
  );
}

export function OvernightDeliveryPackDialog({
  taskId,
  language,
  onClose,
  onOpenTask,
  onChanged,
}: {
  taskId: string | null;
  language: 'en' | 'zh';
  onClose: () => void;
  onOpenTask: (taskId: string) => void;
  onChanged?: () => void;
}) {
  const zh = language === 'zh';
  const [pack, setPack] = useState<TaskDeliveryPack | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busyOutbox, setBusyOutbox] = useState<{ id: string; action: 'approve' | 'discard' } | null>(null);
  const requestIdRef = useRef(0);

  const loadPack = useCallback(async (id: string, options?: { preserveError?: boolean }) => {
    const reqId = ++requestIdRef.current;
    setLoading(true);
    if (!options?.preserveError) setError(null);
    try {
      const res = await fetchTaskDeliveryPack(id);
      if (reqId !== requestIdRef.current) return;
      setPack(res.deliveryPack);
    } catch (err) {
      if (reqId !== requestIdRef.current) return;
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      if (reqId === requestIdRef.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    requestIdRef.current += 1;
    setPack(null);
    setError(null);
    setBusyOutbox(null);
    if (!taskId) {
      setLoading(false);
      return;
    }
    void loadPack(taskId);
  }, [loadPack, taskId]);

  const handleOutboxAction = async (outboxId: string, action: 'approve' | 'discard') => {
    if (!taskId || busyOutbox || loading) return;
    const requestId = requestIdRef.current;
    setBusyOutbox({ id: outboxId, action });
    setError(null);
    try {
      const result = action === 'approve'
        ? await approveOutboxItem(outboxId)
        : await discardOutboxItem(outboxId);
      if (requestId !== requestIdRef.current) {
        onChanged?.();
        return;
      }
      const actionError = !result.ok
        ? (result.error ?? result.reason ?? (zh ? '操作失败' : 'Action failed'))
        : null;
      if (actionError) {
        setError(actionError);
      }
      setBusyOutbox(null);
      await loadPack(taskId, { preserveError: Boolean(actionError) });
      onChanged?.();
    } catch (err) {
      if (requestId === requestIdRef.current) setError(err instanceof Error ? err.message : String(err));
    } finally {
      if (requestId === requestIdRef.current) setBusyOutbox(null);
    }
  };

  return (
    <Dialog.Root open={Boolean(taskId)} onOpenChange={(open) => { if (!open) onClose(); }}>
      <Dialog.Portal>
        <Dialog.Overlay className="xopc-dialog-overlay fixed inset-0 z-[80] bg-scrim" />
        <Dialog.Content className="xopc-dialog-content fixed left-1/2 top-1/2 z-[90] flex h-[min(42rem,calc(100dvh-2rem))] w-[min(46rem,calc(100vw-2rem))] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-xl border border-edge bg-surface-overlay shadow-float focus:outline-none">
          <div className="flex shrink-0 items-start justify-between gap-4 border-b border-edge px-5 py-4">
            <div className="min-w-0 flex-1">
              <Dialog.Title className="truncate text-base font-semibold text-fg">
                {pack?.task.title ?? (zh ? '交付包详情' : 'Delivery pack')}
              </Dialog.Title>
              <Dialog.Description className="mt-1 flex flex-wrap items-center gap-2 text-xs text-fg-muted">
                {pack ? (
                  <>
                    <span>
                      {pack.usage.costCompleteness !== 'unknown'
                        ? `$${pack.usage.knownCostUsd}`
                        : (zh ? '费用估算不可用' : 'Cost unknown')}
                    </span>
                    <span>·</span>
                    <span>{formatTokens(pack.usage.totalTokens)} tokens</span>
                    {pack.task.dueAt ? (
                      <>
                        <span>·</span>
                        <span className="inline-flex items-center gap-1">
                          <Clock className="size-3" aria-hidden />
                          {formatMediumDateTime(pack.task.dueAt, language)}
                        </span>
                      </>
                    ) : null}
                  </>
                ) : (
                  <span>{zh ? '加载交付结论、自检与待放行动作' : 'Loading delivery summary, checks, and outbox'}</span>
                )}
              </Dialog.Description>
            </div>
            <Dialog.Close asChild>
              <Button type="button" variant="ghost" className="-mr-2 -mt-1 size-8 shrink-0 rounded-lg p-0" aria-label={zh ? '关闭' : 'Close'}>
                <X className="size-4" aria-hidden />
              </Button>
            </Dialog.Close>
          </div>

          <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4">
            {error ? (
              <div role="alert" className="rounded-lg border border-danger/30 bg-danger-soft px-3 py-2 text-xs text-danger">
                {error}
              </div>
            ) : null}

            {loading && !pack ? (
              <div className="space-y-3" aria-busy>
                <Skeleton className="h-20 w-full rounded-lg" />
                <Skeleton className="h-28 w-full rounded-lg" />
                <Skeleton className="h-24 w-full rounded-lg" />
              </div>
            ) : pack ? (
              <>
                <section className="rounded-lg border border-edge bg-surface-grouped p-3.5">
                  <h3 className="text-xs font-semibold uppercase tracking-wide text-fg-muted">
                    {zh ? '一页结论' : 'Executive summary'}
                  </h3>
                  <p className="mt-1.5 whitespace-pre-wrap text-sm leading-6 text-fg">
                    {pack.latestReceipt?.summary || pack.task.contract?.objective || pack.task.title}
                  </p>
                  {pack.liveBudget ? (
                    <div className="mt-3 rounded-md bg-surface-inset px-3 py-2 text-xs text-fg-muted">
                      {zh
                        ? `预算消耗 ${pack.liveBudget.maxPercent}% · ${pack.liveBudget.toolCalls} 次工具调用`
                        : `Budget used ${pack.liveBudget.maxPercent}% · ${pack.liveBudget.toolCalls} tool calls`}
                      {pack.liveBudget.handoffRequested ? (zh ? '（已触发阶段交稿）' : ' (partial handoff requested)') : ''}
                    </div>
                  ) : null}
                </section>

                <section className="rounded-lg border border-edge bg-surface-grouped p-3.5">
                  <h3 className="text-xs font-semibold uppercase tracking-wide text-fg-muted">
                    {zh ? '逐条验收自检' : 'Acceptance self-checks'}
                  </h3>
                  <ul className="mt-2 space-y-2">
                    {(pack.latestReceipt?.verification.checks.length
                      ? pack.latestReceipt.verification.checks.map((check, idx) => ({
                        key: check.checkId ?? String(idx),
                        text: check.criterion,
                        status: check.status,
                        note: check.note,
                      }))
                      : (pack.task.contract?.acceptanceCriteria ?? []).map((criterion, idx) => ({
                        key: String(idx),
                        text: criterion,
                        status: 'unverified' as const,
                        note: undefined,
                      }))
                    ).map((row) => (
                      <li key={row.key} className="flex items-start gap-2 text-sm text-fg">
                        {row.status === 'passed' ? (
                          <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-success" aria-hidden />
                        ) : row.status === 'failed' ? (
                          <CircleAlert className="mt-0.5 size-4 shrink-0 text-danger" aria-hidden />
                        ) : (
                          <Sparkles className="mt-0.5 size-4 shrink-0 text-fg-muted" aria-hidden />
                        )}
                        <div className="min-w-0 flex-1">
                          <div>{row.text}</div>
                          {row.note ? <p className="mt-0.5 text-xs text-fg-muted">{row.note}</p> : null}
                        </div>
                      </li>
                    ))}
                  </ul>
                </section>

                {pack.outboxItems.length > 0 ? (
                  <section className="rounded-lg border border-edge bg-surface-grouped p-3.5">
                    <div className="flex items-center justify-between gap-2">
                      <h3 className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-fg-muted">
                        <ShieldAlert className="size-3.5 text-warning" aria-hidden />
                        {zh ? '暂存外部动作（Outbox）' : 'Staged external actions (Outbox)'}
                      </h3>
                      <span className="text-xs text-fg-muted">
                        {zh ? `${pack.pendingOutboxCount} 条待放行` : `${pack.pendingOutboxCount} pending`}
                      </span>
                    </div>
                    <div className="mt-2.5 space-y-2">
                      {pack.outboxItems.map((item) => (
                        <div key={item.id} className="rounded-md border border-edge bg-surface-panel p-3">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="text-xs font-semibold text-fg">{item.targetSummary}</span>
                            <span className="rounded bg-surface-inset px-1.5 py-0.5 text-[11px] text-fg-muted">
                              {zh ? ({ pending: '待放行', approved: '已放行', executing: '执行中', executed: '已执行', failed: '执行失败', discarded: '已丢弃' })[item.status] : item.status}
                            </span>
                          </div>
                          {item.status === 'failed' && item.errorMessage && <p className="mt-1 break-words text-xs text-danger">{item.errorMessage}</p>}
                          {item.draftPreview ? (
                            <pre className="mt-1.5 max-h-28 overflow-y-auto whitespace-pre-wrap rounded bg-surface-grouped p-2 text-xs text-fg-muted">
                              {item.draftPreview}
                            </pre>
                          ) : null}
                          {item.status === 'pending' || item.status === 'failed' ? (
                            <div className="mt-2 flex items-center gap-2">
                              <Button
                                type="button"
                                variant="primary"
                                className="h-7 px-2.5 text-xs"
                                disabled={busyOutbox !== null || loading}
                                onClick={() => void handleOutboxAction(item.id, 'approve')}
                              >
                                {busyOutbox?.id === item.id && busyOutbox.action === 'approve'
                                  ? <Loader2 className="mr-1 size-3 animate-spin" aria-hidden />
                                  : null}
                                {item.status === 'failed' ? (zh ? '重试执行' : 'Retry') : (zh ? '放行并执行' : 'Approve & run')}
                              </Button>
                              <Button
                                type="button"
                                variant="ghost"
                                className="h-7 px-2.5 text-xs"
                                disabled={busyOutbox !== null || loading}
                                onClick={() => void handleOutboxAction(item.id, 'discard')}
                              >
                                {busyOutbox?.id === item.id && busyOutbox.action === 'discard'
                                  ? <Loader2 className="mr-1 size-3 animate-spin" aria-hidden />
                                  : null}
                                {zh ? '丢弃' : 'Discard'}
                              </Button>
                            </div>
                          ) : null}
                        </div>
                      ))}
                    </div>
                  </section>
                ) : null}

                {pack.latestReceipt?.remainingWork.length ? (
                  <section className="rounded-lg border border-edge bg-surface-grouped p-3.5">
                    <h3 className="text-xs font-semibold uppercase tracking-wide text-fg-muted">
                      {zh ? '未完成项与缺口' : 'Remaining work & gaps'}
                    </h3>
                    <ul className="mt-1.5 list-disc space-y-1 pl-4 text-xs text-fg-muted">
                      {pack.latestReceipt.remainingWork.map((item, idx) => (
                        <li key={idx}>{item}</li>
                      ))}
                    </ul>
                  </section>
                ) : null}
              </>
            ) : null}
          </div>

          <div className="flex shrink-0 items-center justify-between gap-2 border-t border-edge px-5 py-3">
            <Button
              type="button"
              variant="ghost"
              onClick={() => {
                if (!taskId) return;
                onClose();
                onOpenTask(taskId);
              }}
            >
              {zh ? '打开完整任务与验收' : 'Open full task review'}
            </Button>
            <Dialog.Close asChild>
              <Button type="button" variant="secondary">{zh ? '关闭' : 'Close'}</Button>
            </Dialog.Close>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
