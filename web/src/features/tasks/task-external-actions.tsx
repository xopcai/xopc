import { TaskExternalActionsResponseSchema, type TaskExternalAction } from '@xopcai/gateway-contract';
import { Check, Send, Trash2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import useSWR from 'swr';

import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { Skeleton } from '@/components/ui/skeleton';
import { cn } from '@/lib/cn';
import { fetchJson } from '@/lib/fetch';
import { apiUrl } from '@/lib/url';
import { useGatewayStore } from '@/stores/gateway-store';

import { TaskExpandableContent } from './task-expandable-content';

type PendingConfirmation =
  | { kind: 'single'; item: TaskExternalAction; decision: 'approve' | 'discard' }
  | { kind: 'batch'; items: TaskExternalAction[] };

function statusBadgeTone(status: TaskExternalAction['status']): string {
  switch (status) {
    case 'pending': return 'bg-warning-soft text-warning-fg';
    case 'executed': return 'bg-success-soft text-success-fg';
    case 'failed': return 'bg-danger-soft text-danger-fg';
    case 'approved':
    case 'executing': return 'bg-accent-soft text-accent-fg';
    case 'discarded': return 'bg-surface-hover text-fg-muted';
  }
}

export function TaskExternalActions({ taskId, language }: { taskId: string; language: 'zh' | 'en' }) {
  const zh = language === 'zh';
  const identity = useGatewayStore(state => state.conversationId);
  const path = `/api/tasks/${encodeURIComponent(taskId)}/external-actions`;
  const { data, error, mutate } = useSWR([apiUrl(path), identity] as const, async ([url]) =>
    TaskExternalActionsResponseSchema.parse(await fetchJson<unknown>(url)), { shouldRetryOnError: false });
  const [confirming, setConfirming] = useState<PendingConfirmation>();
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState('');
  const submitting = useRef(false);

  useEffect(() => {
    const refresh = (event: Event) => {
      const updatedTask = (event as CustomEvent<{ id?: string; taskId?: string }>).detail;
      const id = updatedTask?.taskId ?? updatedTask?.id;
      if (!id || id === taskId) void mutate();
    };
    const events = ['task-updated', 'task-changed-v2', 'task-external-actions-updated'];
    for (const event of events) window.addEventListener(event, refresh);
    return () => { for (const event of events) window.removeEventListener(event, refresh); };
  }, [mutate, taskId]);

  async function submit() {
    if (!confirming || submitting.current) return;
    submitting.current = true;
    setBusy(true);
    setFailure('');
    const action = confirming;
    setConfirming(undefined);
    try {
      if (action.kind === 'single') {
        await fetchJson(apiUrl(`${path}/${encodeURIComponent(action.item.id)}/decision`), {
          method: 'POST',
          body: JSON.stringify({ decision: action.decision }),
        });
      } else {
        for (const item of action.items) {
          await fetchJson(apiUrl(`${path}/${encodeURIComponent(item.id)}/decision`), {
            method: 'POST',
            body: JSON.stringify({ decision: 'approve' }),
          });
        }
      }
    } catch (err) {
      setFailure(err instanceof Error ? err.message : String(err));
    } finally {
      await Promise.allSettled([mutate()]);
      submitting.current = false;
      setBusy(false);
    }
  }

  if (data?.items.length === 0 && !error && !failure) return null;
  if (!data && !error) return <Skeleton className="h-12 rounded-xl" />;

  const statusLabels = zh
    ? { pending: '待确认', approved: '已确认', executing: '发送中', executed: '已发出', failed: '发送失败', discarded: '已丢弃' }
    : { pending: 'Pending', approved: 'Confirmed', executing: 'Sending', executed: 'Sent', failed: 'Failed', discarded: 'Discarded' };

  const items = data?.items ?? [];
  const pendingItems = items.filter(item => item.status === 'pending');
  const allHandled = items.length > 0 && pendingItems.length === 0 && items.every(item => item.status !== 'failed');
  const approve = zh ? '确认发送' : 'Confirm & send';
  const approveAll = zh ? `全部发送 (${pendingItems.length})` : `Send all (${pendingItems.length})`;
  const discard = zh ? '丢弃' : 'Discard';

  return (
    <section
      data-task-section="external-actions"
      className={cn(
        'space-y-3 rounded-2xl border bg-surface-panel p-4 sm:p-5',
        pendingItems.length > 0 ? 'border-warning-solid/35' : 'border-edge',
      )}
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 items-center gap-2.5">
          <span
            className={cn(
              'flex size-8 shrink-0 items-center justify-center rounded-xl',
              allHandled ? 'bg-success-soft text-success-fg' : 'bg-warning-soft text-warning-fg',
            )}
            aria-hidden
          >
            {allHandled ? <Check className="size-4" /> : <Send className="size-4" />}
          </span>
          <div className="min-w-0">
            <h2 className="text-sm font-semibold text-fg">
              {allHandled
                ? (zh ? '待发草稿已全部处理' : 'All staged drafts handled')
                : (zh ? '待你确认发送' : 'Pending confirmations')}
            </h2>
            <p className="mt-0.5 text-xs text-fg-muted">
              {zh ? '未经你点击确认，不会对外发送任何消息或邮件' : 'Nothing is sent externally until you confirm.'}
            </p>
          </div>
        </div>
        {pendingItems.length >= 2 ? (
          <Button
            type="button"
            variant="primary"
            disabled={busy || Boolean(error)}
            onClick={() => setConfirming({ kind: 'batch', items: pendingItems })}
            className="h-8 rounded-lg px-3 text-xs font-medium"
          >
            {approveAll}
          </Button>
        ) : null}
      </div>

      {error ? (
        <p role="alert" className="text-sm text-fg-muted">
          {zh ? '无法读取待确认内容。' : 'Could not load staged drafts.'}{' '}
          <button type="button" className="text-accent-fg underline" onClick={() => void mutate()}>
            {zh ? '重试' : 'Retry'}
          </button>
        </p>
      ) : null}
      {failure ? <p role="alert" className="text-sm text-danger">{failure}</p> : null}

      <ul className="space-y-2.5">
        {items.map(item => (
          <li key={item.id} className="space-y-2 rounded-xl border border-edge-subtle bg-surface-grouped p-3">
            <div className="flex items-start justify-between gap-2">
              <p className="min-w-0 break-words text-sm font-medium text-fg">{item.targetSummary}</p>
              <span className={cn('shrink-0 rounded-full px-2 py-0.5 text-[11px] font-medium', statusBadgeTone(item.status))}>
                {statusLabels[item.status]}
              </span>
            </div>
            {item.draftPreview ? (
              <TaskExpandableContent content={item.draftPreview} contentKey={item.id} language={language} markdown={false} breaks previewHeight={144} />
            ) : null}
            {item.errorMessage ? <p className="break-words text-xs text-danger">{item.errorMessage}</p> : null}
            {item.status === 'pending' || item.status === 'failed' ? (
              <div className="flex flex-wrap items-center gap-2 pt-0.5">
                {item.status === 'pending' ? (
                  <Button
                    type="button"
                    variant="primary"
                    disabled={busy || Boolean(error)}
                    onClick={() => setConfirming({ kind: 'single', item, decision: 'approve' })}
                    className="h-8 rounded-lg px-3 text-xs font-medium"
                  >
                    {approve}
                  </Button>
                ) : null}
                <Button
                  type="button"
                  variant="secondary"
                  disabled={busy || Boolean(error)}
                  onClick={() => setConfirming({ kind: 'single', item, decision: 'discard' })}
                  className="h-8 gap-1 rounded-lg px-3 text-xs font-medium"
                >
                  <Trash2 className="size-3.5" aria-hidden />
                  {discard}
                </Button>
              </div>
            ) : null}
          </li>
        ))}
      </ul>

      {confirming ? (
        <ConfirmDialog
          open
          title={
            confirming.kind === 'batch'
              ? (zh ? `确认发出全部 ${confirming.items.length} 条内容？` : `Send all ${confirming.items.length} items?`)
              : (confirming.decision === 'approve' ? approve : discard)
          }
          description={
            confirming.kind === 'batch'
              ? confirming.items.map(item => `• ${item.targetSummary}`).join('\n')
              : [confirming.item.targetSummary, confirming.item.draftPreview].filter(Boolean).join('\n\n')
          }
          confirmLabel={
            confirming.kind === 'batch'
              ? approveAll
              : (confirming.decision === 'approve' ? approve : discard)
          }
          cancelLabel={zh ? '取消' : 'Cancel'}
          destructive={confirming.kind === 'single' && confirming.decision === 'discard'}
          overlayClassName="z-[130]"
          contentClassName="z-[131]"
          onConfirm={() => void submit()}
          onCancel={() => setConfirming(undefined)}
        />
      ) : null}
    </section>
  );
}
