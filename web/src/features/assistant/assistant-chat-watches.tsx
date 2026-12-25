import { Check, Clock, Pause, Pencil, Play, RefreshCw, Trash2, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { ChatSchedule } from '@xopcai/gateway-contract';

import { Skeleton } from '@/components/ui/skeleton';
import { chatScheduleStatusMeta, chatScheduleTitle } from '@/features/automations/chat-schedule-detail-panel';
import {
  activateChatScheduleDraft,
  cancelChatScheduleDraft,
  deleteChatSchedule,
  dispatchOpenChatScheduleDialog,
  formatScheduleCadence,
  formatScheduleTimeShort,
  triggerChatScheduleNow,
  updateChatSchedule,
} from '@/features/chat/schedules/chat-schedule-api';
import { useChatSchedule } from '@/features/chat/schedules/use-chat-schedule';
import { cn } from '@/lib/cn';

export function useAssistantChatWatches(conversationId: string | undefined, enabled: boolean) {
  const validId = conversationId && conversationId !== 'new' ? conversationId : undefined;
  const swr = useChatSchedule(validId, enabled && Boolean(validId));
  const { mutate } = swr;

  useEffect(() => {
    if (!enabled || !validId || typeof window === 'undefined') return;
    const onReconnected = () => { void mutate(); };
    window.addEventListener('gateway-realtime-connected', onReconnected);
    return () => window.removeEventListener('gateway-realtime-connected', onReconnected);
  }, [enabled, validId, mutate]);

  const activeList: ChatSchedule[] = swr.data?.schedules ?? (swr.data?.schedule ? [swr.data.schedule] : []);
  const draftList: ChatSchedule[] = swr.data?.drafts ?? (swr.data?.draft ? [swr.data.draft] : []);
  const seen = new Set<string>();
  const visibleSchedules: ChatSchedule[] = [];
  for (const item of [...draftList, ...activeList]) {
    if (seen.has(item.id)) continue;
    if (item.status === 'active' || item.status === 'paused' || item.status === 'draft') {
      seen.add(item.id);
      visibleSchedules.push(item);
    }
  }
  const activeCount = visibleSchedules.filter(item => item.status === 'active').length;

  return {
    ...swr,
    schedules: visibleSchedules,
    activeCount,
  };
}

export function AssistantChatWatchesSection({
  scope,
  visible,
  zh,
  hideWhenEmpty = false,
}: {
  scope: string;
  visible: boolean;
  zh: boolean;
  hideWhenEmpty?: boolean;
}) {
  const language = zh ? 'zh' : 'en';
  const enabled = visible && scope !== 'new';
  const { schedules, isLoading, error, mutate } = useAssistantChatWatches(scope, enabled);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  if (!enabled) return null;
  if (hideWhenEmpty && !isLoading && !error && schedules.length === 0) return null;

  const runAction = async (scheduleId: string, operation: () => Promise<unknown>) => {
    setBusyId(scheduleId);
    setActionError(null);
    try {
      await operation();
      await mutate();
    } catch (cause) {
      setActionError(cause instanceof Error ? cause.message : (zh ? '操作失败，请重试。' : 'Action failed.'));
    } finally {
      setBusyId(null);
    }
  };

  return (
    <section className="space-y-1" aria-label={zh ? '持续跟进' : 'Watches'}>
      <div className="flex items-center justify-between gap-2 px-2">
        <h3 className="flex items-center gap-2 text-xs font-semibold text-fg-muted">
          {zh ? '持续跟进' : 'Watches'}
          {isLoading && schedules.length === 0 ? <Skeleton className="h-2.5 w-10" /> : null}
        </h3>
      </div>
      {error ? (
        <button type="button" onClick={() => void mutate()} className="px-2 py-2 text-sm text-accent-fg underline">
          {zh ? '加载失败，重试' : 'Loading failed. Try again'}
        </button>
      ) : null}
      {actionError ? <p role="alert" className="px-2 text-xs text-danger">{actionError}</p> : null}
      {schedules.length > 0 ? (
        <ul className="space-y-0.5">
          {schedules.map((item) => {
            const busy = busyId === item.id;
            const statusMeta = chatScheduleStatusMeta(item.status, language);
            const isPaused = item.status === 'paused';
            const isDraft = item.status === 'draft';
            const title = chatScheduleTitle(item);
            return (
              <li key={item.id} className="rounded-xl transition-colors hover:bg-surface-hover">
                <div className="flex min-w-0 items-start gap-1 px-2 py-2">
                  <button
                    type="button"
                    onClick={() => dispatchOpenChatScheduleDialog({ conversationId: scope, scheduleId: item.id })}
                    className="flex min-w-0 flex-1 items-start gap-2.5 rounded-lg text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                  >
                    <span className="mt-0.5 grid size-5 shrink-0 place-items-center text-fg-muted">
                      <Clock className="size-4" strokeWidth={1.7} aria-hidden />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm leading-5 font-medium text-fg" title={title}>
                        {title}
                      </span>
                      <span className="flex items-center gap-1.5 text-xs leading-5 text-fg-muted">
                        <span className={cn('size-1.5 shrink-0 rounded-full', statusMeta.dotClass)} aria-hidden />
                        <span className="truncate">{formatScheduleCadence(item.schedule, language)}</span>
                        <span aria-hidden>·</span>
                        <span className="shrink-0 text-fg-subtle">
                          {item.status === 'active'
                            ? formatScheduleTimeShort(item.nextRunAtMs, language)
                            : statusMeta.label}
                        </span>
                      </span>
                    </span>
                  </button>
                  <div className="flex shrink-0 items-center gap-0.5">
                    {isDraft ? (
                      <>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void runAction(item.id, () => activateChatScheduleDraft(scope, item.id))}
                          title={zh ? '开启跟进' : 'Enable watch'}
                          aria-label={zh ? '开启跟进' : 'Enable watch'}
                          className="grid size-7 place-items-center rounded-lg text-accent-fg hover:bg-surface-active disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                        >
                          <Check className="size-3.5" aria-hidden />
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => dispatchOpenChatScheduleDialog({ conversationId: scope, scheduleId: item.id })}
                          title={zh ? '编辑跟进' : 'Edit watch'}
                          aria-label={zh ? '编辑跟进' : 'Edit watch'}
                          className="grid size-7 place-items-center rounded-lg text-fg-muted hover:bg-surface-active hover:text-fg disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                        >
                          <Pencil className="size-3.5" aria-hidden />
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void runAction(item.id, () => cancelChatScheduleDraft(scope, item.id))}
                          title={zh ? '放弃草稿' : 'Dismiss draft'}
                          aria-label={zh ? '放弃草稿' : 'Dismiss draft'}
                          className="grid size-7 place-items-center rounded-lg text-fg-muted hover:bg-surface-active hover:text-danger disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                        >
                          <X className="size-3.5" aria-hidden />
                        </button>
                      </>
                    ) : (
                      <>
                        {item.status === 'active' ? (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void runAction(item.id, () => triggerChatScheduleNow(scope, item.id))}
                            title={zh ? '立即检查' : 'Check now'}
                            aria-label={zh ? '立即检查' : 'Check now'}
                            className="grid size-7 place-items-center rounded-lg text-fg-muted hover:bg-surface-active hover:text-fg disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                          >
                            <RefreshCw className={cn('size-3.5', busy && 'animate-spin')} aria-hidden />
                          </button>
                        ) : null}
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void runAction(item.id, () => updateChatSchedule(scope, item.id, {
                            status: isPaused ? 'active' : 'paused',
                          }))}
                          title={isPaused ? (zh ? '恢复跟进' : 'Resume watch') : (zh ? '暂停跟进' : 'Pause watch')}
                          aria-label={isPaused ? (zh ? '恢复跟进' : 'Resume watch') : (zh ? '暂停跟进' : 'Pause watch')}
                          className="grid size-7 place-items-center rounded-lg text-fg-muted hover:bg-surface-active hover:text-fg disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                        >
                          {isPaused ? <Play className="size-3.5" aria-hidden /> : <Pause className="size-3.5" aria-hidden />}
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => dispatchOpenChatScheduleDialog({ conversationId: scope, scheduleId: item.id })}
                          title={zh ? '编辑跟进' : 'Edit watch'}
                          aria-label={zh ? '编辑跟进' : 'Edit watch'}
                          className="grid size-7 place-items-center rounded-lg text-fg-muted hover:bg-surface-active hover:text-fg disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                        >
                          <Pencil className="size-3.5" aria-hidden />
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void runAction(item.id, () => deleteChatSchedule(scope, item.id))}
                          title={zh ? '删除跟进' : 'Delete watch'}
                          aria-label={zh ? '删除跟进' : 'Delete watch'}
                          className="grid size-7 place-items-center rounded-lg text-fg-muted hover:bg-surface-active hover:text-danger disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                        >
                          <Trash2 className="size-3.5" aria-hidden />
                        </button>
                      </>
                    )}
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
      ) : null}
    </section>
  );
}
