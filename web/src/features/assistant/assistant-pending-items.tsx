import { useEffect, useRef, useState } from 'react';
import useSWR from 'swr';

import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { Skeleton } from '@/components/ui/skeleton';
import { TaskExpandableContent } from '@/features/tasks/task-expandable-content';
import { fetchJson } from '@/lib/fetch';
import { apiUrl } from '@/lib/url';
import { useGatewayStore } from '@/stores/gateway-store';

type PendingItem = {
  id: string;
  title: string;
  summary: string;
  preparedPayload?: { preparedDraft?: string };
  proposedAction?: { kind: string; label: string };
};

export function useAssistantPendingItems(enabled: boolean) {
  const identity = useGatewayStore(state => state.conversationId);
  const swr = useSWR(enabled ? [apiUrl('/api/proactive/inbox?limit=100'), identity] as const : null,
    async ([url]) => (await fetchJson<{ payload: { items: PendingItem[] } }>(url)).payload.items,
    { shouldRetryOnError: false });
  const { mutate } = swr;
  useEffect(() => {
    if (!enabled) return;
    const events = ['proactive-inbox-updated', 'proactive-item-resolved', 'proactive-attention-synced', 'gateway-realtime-connected'];
    const refresh = () => { void mutate(); };
    for (const event of events) window.addEventListener(event, refresh);
    return () => { for (const event of events) window.removeEventListener(event, refresh); };
  }, [enabled, mutate]);
  return swr;
}

export function AssistantPendingItems({ pending, zh, refreshWork }: {
  pending: ReturnType<typeof useAssistantPendingItems>; zh: boolean; refreshWork: () => Promise<unknown>;
}) {
  const { data: items, error, mutate } = pending;
  const [confirming, setConfirming] = useState<PendingItem>();
  const [busy, setBusy] = useState<string>();
  const [failure, setFailure] = useState<{ id: string; message: string }>();
  const submitting = useRef(false);

  async function resolve(item: PendingItem, action: 'approve' | 'move_to_digest') {
    if (submitting.current) return;
    submitting.current = true;
    setConfirming(undefined);
    setBusy(item.id);
    setFailure(undefined);
    try {
      await fetchJson(apiUrl(`/api/proactive/inbox/${encodeURIComponent(item.id)}/act`), {
        method: 'POST', body: JSON.stringify({ action, idempotencyKey: `ada-inbox:${action}:${item.id}` }),
      });
    } catch (err) {
      setFailure({ id: item.id, message: err instanceof Error ? err.message : String(err) });
    } finally {
      await Promise.allSettled([mutate(), refreshWork()]);
      submitting.current = false;
      setBusy(undefined);
    }
  }

  const approve = zh ? '采纳' : 'Approve';
  return <>
    {error ? <li role="alert" className="px-2 py-2 text-sm text-fg-muted">
      {zh ? '暂时无法读取主动事项。' : 'Could not load proactive items.'}{' '}
      <button type="button" className="text-accent-fg underline" onClick={() => void mutate()}>{zh ? '重试' : 'Retry'}</button>
    </li> : null}
    {!items && pending.isLoading ? <li><Skeleton className="h-14 rounded-xl" /></li> : null}
    {items?.map(item => {
      const requiresApproval = Boolean(item.preparedPayload?.preparedDraft || (item.proposedAction && item.proposedAction.kind !== 'acknowledge'));
      const done = zh ? '标记已处理' : 'Mark handled';
      return <li key={item.id} className="space-y-2 rounded-xl px-2 py-3">
        <p className="break-words text-sm font-medium text-fg">{item.title}</p>
        {item.summary ? <TaskExpandableContent content={item.summary} contentKey={`pending:${item.id}`} language={zh ? 'zh' : 'en'} markdown={false} breaks previewHeight={96} /> : null}
        {item.preparedPayload?.preparedDraft ? <details className="text-sm text-fg-muted">
          <summary className="cursor-pointer">{zh ? '查看草稿' : 'Review draft'}</summary>
          <TaskExpandableContent content={item.preparedPayload.preparedDraft} contentKey={`draft:${item.id}`} language={zh ? 'zh' : 'en'} markdown={false} breaks previewHeight={180} />
        </details> : null}
        {failure?.id === item.id ? <p role="alert" className="text-xs text-danger">{failure.message}</p> : null}
        <div className="flex flex-wrap gap-1.5" aria-busy={busy === item.id}>
          <Button variant="secondary" disabled={Boolean(busy) || Boolean(error)} onClick={() => requiresApproval ? setConfirming(item) : void resolve(item, 'approve')}>
            {requiresApproval ? approve : done}
          </Button>
          <Button variant="ghost" disabled={Boolean(busy) || Boolean(error)} onClick={() => void resolve(item, 'move_to_digest')}>
            {zh ? '移入简报' : 'Move to digest'}
          </Button>
        </div>
      </li>;
    })}
    {failure && !items?.some(item => item.id === failure.id) ? <li role="alert" className="px-2 text-xs text-danger">{failure.message}</li> : null}
    {confirming ? <ConfirmDialog open title={approve}
      description={[confirming.title, confirming.proposedAction?.label, confirming.preparedPayload?.preparedDraft].filter(Boolean).join('\n\n')}
      confirmLabel={approve} cancelLabel={zh ? '取消' : 'Cancel'}
      onConfirm={() => void resolve(confirming, 'approve')} onCancel={() => setConfirming(undefined)} /> : null}
  </>;
}
