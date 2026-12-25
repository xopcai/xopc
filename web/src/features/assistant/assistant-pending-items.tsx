import { useEffect, useRef, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { X } from 'lucide-react';
import useSWR from 'swr';

import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { Skeleton } from '@/components/ui/skeleton';
import { dispatchFillChatComposer } from '@/features/chat/composer/fill-composer-dispatch';
import { TaskExpandableContent } from '@/features/tasks/task-expandable-content';
import { fetchJson } from '@/lib/fetch';
import { apiUrl } from '@/lib/url';
import { useGatewayStore } from '@/stores/gateway-store';

type PendingItem = {
  id: string;
  title: string;
  summary: string;
  provenance?: {
    source?: string;
    reason?: string;
  };
  preparedPayload?: {
    preparedDraft?: string;
    verifiedFacts?: string[];
    ctaLabel?: string;
    discussPrompt?: string;
  };
  proposedAction?: { kind: string; label: string };
};

type ResolvePayload =
  | { action: 'approve' | 'move_to_digest' | 'already_done' }
  | { action: 'edit_and_approve'; editedDraft: string }
  | { action: 'snooze'; untilMs: number }
  | { action: 'mute_rule'; mode: 'drop' | 'digest_only'; senderOrSubjectFilter?: string };

const SNOOZE_TWO_HOURS_MS = 2 * 3_600_000;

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
  const [draftText, setDraftText] = useState('');
  const [muting, setMuting] = useState<PendingItem>();
  const [busy, setBusy] = useState<string>();
  const [failure, setFailure] = useState<{ id: string; message: string }>();
  const submitting = useRef(false);

  async function resolve(item: PendingItem, payload: ResolvePayload) {
    if (submitting.current) return;
    submitting.current = true;
    setConfirming(undefined);
    setMuting(undefined);
    setBusy(item.id);
    setFailure(undefined);
    try {
      await fetchJson(apiUrl(`/api/proactive/inbox/${encodeURIComponent(item.id)}/act`), {
        method: 'POST',
        body: JSON.stringify({
          ...payload,
          idempotencyKey: `ada-inbox:${payload.action}:${item.id}:${Date.now()}`,
        }),
      });
    } catch (err) {
      setFailure({ id: item.id, message: err instanceof Error ? err.message : String(err) });
    } finally {
      await Promise.allSettled([mutate(), refreshWork()]);
      submitting.current = false;
      setBusy(undefined);
    }
  }

  function openApproveDialog(item: PendingItem) {
    setDraftText(item.preparedPayload?.preparedDraft ?? '');
    setConfirming(item);
  }

  function discussInChat(item: PendingItem) {
    const prompt = item.preparedPayload?.discussPrompt?.trim()
      || (zh
        ? `关于「${item.title}」：${item.summary}\n请结合已有上下文和我讨论下一步方案（先只读分析，不要直接对外操作）。`
        : `Regarding "${item.title}": ${item.summary}\nLet's review the context and discuss next steps (read-only first, no external mutations).`);
    dispatchFillChatComposer(prompt, undefined, undefined, { replace: true });
  }

  const approve = zh ? '采纳' : 'Approve';
  const hasEditedDraft = Boolean(
    confirming?.preparedPayload?.preparedDraft
    && draftText.trim()
    && draftText.trim() !== confirming.preparedPayload.preparedDraft.trim(),
  );

  return <>
    {error ? <li role="alert" className="px-2 py-2 text-sm text-fg-muted">
      {zh ? '暂时无法读取主动事项。' : 'Could not load proactive items.'}{' '}
      <button type="button" className="text-accent-fg underline" onClick={() => void mutate()}>{zh ? '重试' : 'Retry'}</button>
    </li> : null}
    {!items && pending.isLoading ? <li><Skeleton className="h-14 rounded-xl" /></li> : null}
    {items?.map(item => {
      const requiresApproval = Boolean(item.preparedPayload?.preparedDraft || (item.proposedAction && item.proposedAction.kind !== 'acknowledge'));
      const done = zh ? '标记已处理' : 'Mark handled';
      const verifiedFacts = item.preparedPayload?.verifiedFacts ?? [];
      const hasEvidence = Boolean(item.provenance?.reason || verifiedFacts.length > 0);
      return <li key={item.id} className="space-y-2 rounded-xl px-2 py-3">
        <p className="break-words text-sm font-medium text-fg">{item.title}</p>
        {item.summary ? <TaskExpandableContent content={item.summary} contentKey={`pending:${item.id}`} language={zh ? 'zh' : 'en'} markdown={false} breaks previewHeight={96} /> : null}
        {hasEvidence ? <details className="text-xs text-fg-muted">
          <summary className="cursor-pointer select-none">{zh ? '为什么提醒我' : 'Why this surfaced'}</summary>
          <div className="mt-1 space-y-1 pl-2 border-l border-edge">
            {item.provenance?.reason ? <p>{item.provenance.reason}</p> : null}
            {verifiedFacts.length > 0 ? <ul className="list-disc pl-4 space-y-0.5">
              {verifiedFacts.slice(0, 4).map((fact, idx) => <li key={idx}>{fact}</li>)}
            </ul> : null}
          </div>
        </details> : null}
        {item.preparedPayload?.preparedDraft ? <details className="text-sm text-fg-muted">
          <summary className="cursor-pointer select-none">{zh ? '查看草稿' : 'Review draft'}</summary>
          <TaskExpandableContent content={item.preparedPayload.preparedDraft} contentKey={`draft:${item.id}`} language={zh ? 'zh' : 'en'} markdown={false} breaks previewHeight={180} />
        </details> : null}
        {failure?.id === item.id ? <p role="alert" className="text-xs text-danger">{failure.message}</p> : null}
        <div className="flex flex-wrap gap-1.5" aria-busy={busy === item.id}>
          <Button variant="secondary" disabled={Boolean(busy) || Boolean(error)} onClick={() => requiresApproval ? openApproveDialog(item) : void resolve(item, { action: 'approve' })}>
            {requiresApproval ? (item.preparedPayload?.ctaLabel || approve) : done}
          </Button>
          <Button variant="ghost" disabled={Boolean(busy) || Boolean(error)} onClick={() => discussInChat(item)}>
            {zh ? '去对话讨论' : 'Discuss'}
          </Button>
          <Button variant="ghost" disabled={Boolean(busy) || Boolean(error)} onClick={() => void resolve(item, { action: 'snooze', untilMs: Date.now() + SNOOZE_TWO_HOURS_MS })}>
            {zh ? '稍后提醒' : 'Snooze 2h'}
          </Button>
          <Button variant="ghost" disabled={Boolean(busy) || Boolean(error)} onClick={() => void resolve(item, { action: 'move_to_digest' })}>
            {zh ? '移入简报' : 'Move to digest'}
          </Button>
          <Button variant="ghost" disabled={Boolean(busy) || Boolean(error)} onClick={() => void resolve(item, { action: 'already_done' })}>
            {zh ? '已处理' : 'Already done'}
          </Button>
          <Button variant="ghost" disabled={Boolean(busy) || Boolean(error)} onClick={() => setMuting(item)}>
            {zh ? '不再提醒此类' : 'Mute similar'}
          </Button>
        </div>
      </li>;
    })}
    {failure && !items?.some(item => item.id === failure.id) ? <li role="alert" className="px-2 text-xs text-danger">{failure.message}</li> : null}
    {confirming ? (
      confirming.preparedPayload?.preparedDraft ? (
        <Dialog.Root open onOpenChange={(open: boolean) => { if (!open) setConfirming(undefined); }}>
          <Dialog.Portal>
            <Dialog.Overlay className="fixed inset-0 z-50 bg-black/20" />
            <Dialog.Content className="fixed left-1/2 top-1/2 z-50 flex h-[min(520px,85vh)] w-[min(560px,92vw)] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-xl border border-edge bg-surface-overlay shadow-lg">
              <div className="flex shrink-0 items-center justify-between border-b border-edge px-5 py-4">
                <Dialog.Title className="text-sm font-medium text-fg">{approve}</Dialog.Title>
                <Dialog.Close className="rounded p-1 text-fg-muted hover:text-fg" aria-label={zh ? '关闭' : 'Close'}>
                  <X className="size-4" />
                </Dialog.Close>
              </div>
              <Dialog.Description className="shrink-0 px-5 pt-3 text-xs text-fg-muted">
                {confirming.proposedAction?.label || confirming.title}
              </Dialog.Description>
              <div className="min-h-0 flex-1 overflow-y-auto px-5 py-3">
                <label className="mb-1.5 block text-xs text-fg-muted" htmlFor="proactive-draft-editor">
                  {zh ? '可先修改草稿再采纳执行：' : 'Review or edit draft before approving:'}
                </label>
                <textarea
                  id="proactive-draft-editor"
                  value={draftText}
                  onChange={e => setDraftText(e.target.value)}
                  rows={10}
                  className="w-full rounded-lg border border-edge bg-surface-1 p-2.5 text-sm text-fg focus:border-accent focus:outline-none"
                />
              </div>
              <div className="flex shrink-0 justify-end gap-2 border-t border-edge px-5 py-3">
                <Button variant="ghost" onClick={() => setConfirming(undefined)}>{zh ? '取消' : 'Cancel'}</Button>
                <Button
                  variant="primary"
                  disabled={!draftText.trim() || Boolean(busy)}
                  onClick={() => void resolve(
                    confirming,
                    hasEditedDraft
                      ? { action: 'edit_and_approve', editedDraft: draftText.trim() }
                      : { action: 'approve' },
                  )}
                >
                  {hasEditedDraft ? (zh ? '保存修改并采纳' : 'Save & Approve') : approve}
                </Button>
              </div>
            </Dialog.Content>
          </Dialog.Portal>
        </Dialog.Root>
      ) : (
        <ConfirmDialog
          open
          title={approve}
          description={[confirming.title, confirming.proposedAction?.label].filter(Boolean).join('\n\n')}
          confirmLabel={approve}
          cancelLabel={zh ? '取消' : 'Cancel'}
          onConfirm={() => void resolve(confirming, { action: 'approve' })}
          onCancel={() => setConfirming(undefined)}
        />
      )
    ) : null}
    {muting ? (
      <ConfirmDialog
        open
        title={zh ? '不再提醒此类事项' : 'Mute similar alerts'}
        description={zh
          ? `将隐藏「${muting.title}」，并自动新增一条静默规则以拦截同类提醒。`
          : `Hide "${muting.title}" and create a mute rule to suppress similar future alerts.`}
        confirmLabel={zh ? '确认静默' : 'Mute similar'}
        cancelLabel={zh ? '取消' : 'Cancel'}
        onConfirm={() => void resolve(muting, { action: 'mute_rule', mode: 'drop' })}
        onCancel={() => setMuting(undefined)}
      />
    ) : null}
  </>;
}
