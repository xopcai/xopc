import { useEffect, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { Bell, CalendarClock, ExternalLink, MessageSquare, RotateCcw, Square, X } from 'lucide-react';

import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { Skeleton } from '@/components/ui/skeleton';
import { dispatchFillChatComposer } from '@/features/chat/composer/fill-composer-dispatch';
import { formatScheduleDateTime } from '@/lib/date-formatters';
import { fetchJson } from '@/lib/fetch';
import { apiUrl } from '@/lib/url';

export interface ProactiveTrackedMatterItem {
  id: string;
  title: string;
  objective?: string;
  summary: string;
  lifecycleStatus: 'active' | 'ended';
  attentionStatus: 'none' | 'needs_user';
  endedReason?: 'goal_achieved' | 'user_stopped' | 'agreed_expiry' | null;
  nextTriggerAtMs: number | null;
  expiresAt: number | null;
  resumeAfter?: number | null;
  version: number;
  createdAt?: number;
  updatedAt: number;
}

interface TrackedTriggerDto {
  triggerId: string;
  kind: 'schedule' | 'event';
  enabled: boolean;
  repeat: boolean;
  consumed: boolean;
  nextRunAtMs?: number;
  conditionText?: string;
  sources: string[];
}

interface MatterDetailResponse {
  ok: boolean;
  payload?: {
    matter: ProactiveTrackedMatterItem;
    triggers: TrackedTriggerDto[];
  };
  error?: string;
}

export function TrackedMatterDialog({
  taskId,
  open,
  zh,
  onOpenChange,
  onChanged,
}: {
  taskId: string;
  open: boolean;
  zh: boolean;
  onOpenChange: (open: boolean) => void;
  onChanged: () => void;
}) {
  const [matter, setMatter] = useState<ProactiveTrackedMatterItem | null>(null);
  const [triggers, setTriggers] = useState<TrackedTriggerDto[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirmEnd, setConfirmEnd] = useState(false);

  useEffect(() => {
    if (!open || !taskId) return;
    let active = true;
    setMatter(null);
    setTriggers([]);
    setLoading(true);
    setError('');
    void fetchJson<MatterDetailResponse>(apiUrl(`/api/proactivity/matters/${encodeURIComponent(taskId)}`))
      .then((res) => {
        if (!active) return;
        if (!res.ok || !res.payload) throw new Error(res.error ?? (zh ? '无法加载跟进事项详情' : 'Could not load matter details'));
        setMatter(res.payload.matter);
        setTriggers(res.payload.triggers);
      })
      .catch((err) => {
        if (active) setError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => { active = false; };
  }, [open, taskId, zh]);

  async function mutateLifecycle(action: 'end' | 'reopen') {
    if (!matter || busy) return;
    setBusy(true);
    setError('');
    setConfirmEnd(false);
    try {
      const res = await fetchJson<{ ok: boolean; error?: string }>(
        apiUrl(`/api/proactivity/matters/${encodeURIComponent(matter.id)}/lifecycle`),
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(
            action === 'end'
              ? { action: 'end', reason: 'user_stopped', expectedVersion: matter.version }
              : { action: 'reopen', expectedVersion: matter.version },
          ),
        },
      );
      if (!res.ok) throw new Error(res.error ?? (zh ? '操作失败，请刷新重试' : 'Action failed. Please retry.'));
      onChanged();
      onOpenChange(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  function discussInChat() {
    if (!matter) return;
    const text = zh
      ? `关于跟进事项「${matter.title}」（ID: ${matter.id}）：请结合当前进展和我讨论下一步安排（先只读核对，不直接对外操作）。`
      : `Regarding tracked matter "${matter.title}" (ID: ${matter.id}): please review its latest status and discuss next steps with me (read-only first).`;
    dispatchFillChatComposer(text, undefined, undefined, { replace: true });
    onOpenChange(false);
  }

  const isEnded = matter?.lifecycleStatus === 'ended';

  return (
    <>
      <Dialog.Root open={open} onOpenChange={onOpenChange}>
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-50 bg-black/20" />
          <Dialog.Content className="fixed left-1/2 top-1/2 z-50 flex h-[min(540px,85vh)] w-[min(560px,92vw)] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-xl border border-edge bg-surface-overlay shadow-lg">
            <div className="flex shrink-0 items-center justify-between gap-3 border-b border-edge px-5 py-4">
              <div className="min-w-0 flex-1">
                <Dialog.Title className="truncate text-sm font-semibold text-fg">
                  {matter?.title ?? (zh ? '跟进事项详情' : 'Tracked Matter')}
                </Dialog.Title>
                {matter ? (
                  <div className="mt-1 flex flex-wrap items-center gap-1.5 text-xs">
                    <span className="rounded-full border border-edge bg-surface-1 px-2 py-0.5 text-fg-muted">
                      {isEnded ? (zh ? '已结束' : 'Ended') : (zh ? '跟进中' : 'Active')}
                    </span>
                    {!isEnded && matter.attentionStatus === 'needs_user' ? (
                      <span className="rounded-full bg-accent/15 px-2 py-0.5 font-medium text-accent-fg">
                        {zh ? '需要你处理' : 'Needs your decision'}
                      </span>
                    ) : null}
                  </div>
                ) : null}
              </div>
              <Dialog.Close className="rounded p-1 text-fg-muted hover:text-fg" aria-label={zh ? '关闭' : 'Close'}>
                <X className="size-4" />
              </Dialog.Close>
            </div>
            <Dialog.Description className="sr-only">
              {zh ? '查看持续跟进事项的目标、最新进展和触发安排' : 'Inspect tracked matter goal, latest progress, and triggers'}
            </Dialog.Description>

            <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4 text-sm">
              {loading && !matter ? (
                <div className="space-y-3">
                  <Skeleton className="h-5 w-2/3" />
                  <Skeleton className="h-16 w-full" />
                  <Skeleton className="h-16 w-full" />
                </div>
              ) : null}

              {matter ? (
                <>
                  <section className="space-y-1">
                    <h4 className="text-xs font-semibold text-fg-muted">{zh ? '目标' : 'Goal'}</h4>
                    <p className="whitespace-pre-wrap text-sm leading-relaxed text-fg">
                      {matter.objective || matter.title}
                    </p>
                  </section>

                  <section className="space-y-1">
                    <h4 className="text-xs font-semibold text-fg-muted">{zh ? '最新进展' : 'Latest progress'}</h4>
                    <p className="whitespace-pre-wrap text-sm leading-relaxed text-fg-muted">
                      {matter.summary}
                    </p>
                    <p className="text-xs text-fg-subtle">
                      {zh ? '更新于 ' : 'Updated '}
                      {formatScheduleDateTime(matter.updatedAt, zh)}
                    </p>
                  </section>

                  <section className="space-y-1.5">
                    <h4 className="text-xs font-semibold text-fg-muted">{zh ? '后续安排与触发条件' : 'Arrangements & triggers'}</h4>
                    {triggers.length === 0 ? (
                      <p className="text-xs text-fg-subtle">
                        {zh ? '暂无挂载定时或事件触发器。' : 'No schedule or event triggers attached.'}
                      </p>
                    ) : (
                      <ul className="space-y-1.5">
                        {triggers.map(tr => (
                          <li key={tr.triggerId} className="flex items-start gap-2 rounded-lg border border-edge bg-surface-1 px-3 py-2 text-xs">
                            <span className="mt-0.5 shrink-0 text-fg-muted" aria-hidden>
                              {tr.kind === 'schedule' ? <CalendarClock className="size-3.5" /> : <Bell className="size-3.5" />}
                            </span>
                            <div className="min-w-0 flex-1 space-y-0.5">
                              <p className="font-medium text-fg">
                                {tr.kind === 'event'
                                  ? (tr.conditionText || (zh ? '事件条件触发' : 'Event trigger'))
                                  : (tr.nextRunAtMs
                                    ? (zh ? `下次检查：${formatScheduleDateTime(tr.nextRunAtMs, zh)}` : `Next check: ${formatScheduleDateTime(tr.nextRunAtMs, zh)}`)
                                    : (zh ? '定时检查（已停止）' : 'Schedule check (inactive)'))}
                              </p>
                              <p className="text-fg-subtle">
                                {tr.enabled ? (zh ? '运行中' : 'Active') : tr.consumed ? (zh ? '已触发完结' : 'Consumed') : (zh ? '已停用' : 'Stopped')}
                                {tr.kind === 'event' ? ` · ${tr.sources.join(', ')}` : ''}
                              </p>
                            </div>
                          </li>
                        ))}
                      </ul>
                    )}
                  </section>

                  <a
                    href={`#/tasks/${encodeURIComponent(matter.id)}`}
                    onClick={() => onOpenChange(false)}
                    className="inline-flex items-center gap-1 text-xs text-accent-fg hover:underline"
                  >
                    {zh ? '在任务工作区中打开完整记录' : 'Open full workspace in Tasks'}
                    <ExternalLink className="size-3" aria-hidden />
                  </a>
                </>
              ) : null}

              {error ? <p role="alert" className="text-xs text-danger">{error}</p> : null}
            </div>

            <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-edge px-5 py-3">
              <Button variant="secondary" disabled={!matter || busy} onClick={discussInChat}>
                <MessageSquare className="mr-1.5 size-3.5" aria-hidden />
                {zh ? '在对话里聊这件事' : 'Discuss in chat'}
              </Button>
              {matter ? (
                isEnded ? (
                  <Button variant="ghost" disabled={busy} onClick={() => void mutateLifecycle('reopen')}>
                    <RotateCcw className="mr-1.5 size-3.5" aria-hidden />
                    {zh ? '重新开启跟进' : 'Reopen'}
                  </Button>
                ) : (
                  <Button variant="ghost" disabled={busy} onClick={() => setConfirmEnd(true)}>
                    <Square className="mr-1.5 size-3" aria-hidden />
                    {zh ? '结束跟进' : 'End follow-up'}
                  </Button>
                )
              ) : null}
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>

      {confirmEnd && matter ? (
        <ConfirmDialog
          open
          title={zh ? '结束这项跟进' : 'End tracked follow-up'}
          description={zh
            ? `将结束「${matter.title}」，并自动停止其挂载的所有定时和事件触发器。历史记录会保留在「已结束」中，随时可重新开启。`
            : `End "${matter.title}" and automatically stop all attached schedule/event triggers. History remains available under Ended and can be reopened anytime.`}
          confirmLabel={zh ? '确认结束' : 'End follow-up'}
          cancelLabel={zh ? '取消' : 'Cancel'}
          onConfirm={() => void mutateLifecycle('end')}
          onCancel={() => setConfirmEnd(false)}
        />
      ) : null}
    </>
  );
}
