import { TaskExternalActionsResponseSchema, type TaskExternalAction } from '@xopcai/gateway-contract';
import { useEffect, useRef, useState } from 'react';
import useSWR from 'swr';

import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { Skeleton } from '@/components/ui/skeleton';
import { fetchJson } from '@/lib/fetch';
import { apiUrl } from '@/lib/url';
import { useGatewayStore } from '@/stores/gateway-store';
import { TaskExpandableContent } from './task-expandable-content';

export function TaskExternalActions({ taskId, language }: { taskId: string; language: 'zh' | 'en' }) {
  const zh = language === 'zh';
  const identity = useGatewayStore(state => state.conversationId);
  const path = `/api/tasks/${encodeURIComponent(taskId)}/external-actions`;
  const { data, error, mutate } = useSWR([apiUrl(path), identity] as const, async ([url]) =>
    TaskExternalActionsResponseSchema.parse(await fetchJson<unknown>(url)), { shouldRetryOnError: false });
  const [confirming, setConfirming] = useState<{ item: TaskExternalAction; decision: 'approve' | 'discard' }>();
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
    const { item, decision } = confirming;
    setConfirming(undefined);
    try {
      await fetchJson(apiUrl(`${path}/${encodeURIComponent(item.id)}/decision`), {
        method: 'POST', body: JSON.stringify({ decision }),
      });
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
    ? { pending: '待审批', approved: '已批准', executing: '执行中', executed: '已执行', failed: '执行失败', discarded: '已丢弃' }
    : { pending: 'Pending approval', approved: 'Approved', executing: 'Executing', executed: 'Executed', failed: 'Failed', discarded: 'Discarded' };
  const approve = zh ? '批准并执行' : 'Approve and run';
  const discard = zh ? '丢弃' : 'Discard';

  return <section data-task-section="external-actions" className="space-y-3 rounded-xl border border-edge p-4 sm:p-5">
    <h2 className="text-sm font-semibold text-fg">{zh ? '外部动作审批' : 'External action approvals'}</h2>
    {error ? <p role="alert" className="text-sm text-fg-muted">
      {zh ? '无法读取外部动作。' : 'Could not load external actions.'}{' '}
      <button type="button" className="text-accent-fg underline" onClick={() => void mutate()}>{zh ? '重试' : 'Retry'}</button>
    </p> : null}
    {failure ? <p role="alert" className="text-sm text-danger">{failure}</p> : null}
    <ul className="divide-y divide-edge">
      {data?.items.map(item => <li key={item.id} className="space-y-2 py-3 first:pt-0 last:pb-0">
        <p className="break-words text-sm font-medium text-fg">{item.targetSummary}</p>
        <p className="text-xs text-fg-muted">{statusLabels[item.status]}</p>
        {item.draftPreview ? <TaskExpandableContent content={item.draftPreview} contentKey={item.id} language={language} markdown={false} breaks previewHeight={144} /> : null}
        {item.errorMessage ? <p className="break-words text-xs text-danger">{item.errorMessage}</p> : null}
        {item.status === 'pending' || item.status === 'failed' ? <div className="flex flex-wrap gap-2">
          {item.status === 'pending' ? <Button variant="primary" disabled={busy || Boolean(error)} onClick={() => setConfirming({ item, decision: 'approve' })}>{approve}</Button> : null}
          <Button variant="secondary" disabled={busy || Boolean(error)} onClick={() => setConfirming({ item, decision: 'discard' })}>{discard}</Button>
        </div> : null}
      </li>)}
    </ul>
    {confirming ? <ConfirmDialog open
      title={confirming.decision === 'approve' ? approve : discard}
      description={[confirming.item.targetSummary, confirming.item.draftPreview].filter(Boolean).join('\n\n')}
      confirmLabel={confirming.decision === 'approve' ? approve : discard}
      cancelLabel={zh ? '取消' : 'Cancel'}
      destructive={confirming.decision === 'discard'}
      overlayClassName="z-[130]"
      contentClassName="z-[131]"
      onConfirm={() => void submit()}
      onCancel={() => setConfirming(undefined)}
    /> : null}
  </section>;
}
