import { CalendarClock, ExternalLink, MessageSquare, Pause, Play, Plus, RotateCw } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import useSWR, { useSWRConfig } from 'swr';
import useSWRSubscription from 'swr/subscription';

import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { automationApi, type Automation } from '@/features/automations/automation-api';
import { automationNextRunLabel, automationTriggerLabel, isCompletedOneTimeTask } from '@/features/automations/automation-display';
import { isSystemManagedAutomation } from '@/features/automations/automation-management';
import { refreshAutomationViews } from '@/features/automations/automation-task-card';
import { subscribeRealtimeTopic } from '@/features/gateway/gateway-realtime';
import { fetchProjects } from '@/features/projects/api';
import { messages } from '@/i18n/messages';
import { cn } from '@/lib/cn';
import { useGatewayStore } from '@/stores/gateway-store';
import { assistantScheduleAdjustPrompt, assistantScheduleCreatePrompt } from './assistant-chat-handoff';
import { formatAssistantScheduleTime } from './assistant-task-time';

const CACHE_KEY_PREFIX = 'automations-assistant-schedules';

function isUserAutomation(item: Automation): boolean {
  return item.action.kind !== 'system' && !isSystemManagedAutomation(item);
}

export function useAssistantSchedules(scope: string, enabled: boolean) {
  const identity = useGatewayStore(state => state.conversationId);
  const key = enabled && scope !== 'new' ? [CACHE_KEY_PREFIX, scope, identity] as const : null;
  const { mutate } = useSWRConfig();
  const schedules = useSWR(key, () => automationApi.list(), { revalidateOnFocus: false, revalidateOnReconnect: false });
  useSWRSubscription(key, () => {
    const refresh = () => { void mutate(key); };
    const stop = subscribeRealtimeTopic('resources:automations', {
      onEvent: event => { if (event.event === 'automation.changed') refresh(); },
      onGap: refresh,
    });
    window.addEventListener('gateway-realtime-connected', refresh);
    return () => {
      stop();
      window.removeEventListener('gateway-realtime-connected', refresh);
    };
  });
  const items = (schedules.data?.automations ?? []).filter(isUserAutomation);
  return { ...schedules, items };
}

export function AssistantSchedules({
  scope,
  visible,
  zh,
  onChatPrompt,
  hideWhenEmpty = false,
}: {
  scope: string;
  visible: boolean;
  zh: boolean;
  onChatPrompt?: (prompt: string) => void;
  hideWhenEmpty?: boolean;
}) {
  const language = zh ? 'zh' : 'en';
  const { automations: labels, cron } = messages(language);
  const { data, items: rawItems, error, mutate } = useAssistantSchedules(scope, visible);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const items = [...rawItems].sort((a, b) =>
    (a.state.nextRunAtMs ?? Infinity) - (b.state.nextRunAtMs ?? Infinity) || b.updatedAtMs - a.updatedAtMs);
  const hasProjectItems = items.some(item => Boolean(item.projectId));
  const { data: projectsData } = useSWR(
    visible && hasProjectItems ? 'assistant-schedule-projects' : null,
    () => fetchProjects({ limit: 100 }),
    { revalidateOnFocus: false, revalidateOnReconnect: false },
  );
  const projectNames = new Map((projectsData?.items ?? []).map(project => [project.id, project.name]));

  if (hideWhenEmpty && data && !error && items.length === 0) return null;

  const runAction = async (itemId: string, operation: () => Promise<unknown>) => {
    setBusyId(itemId);
    setActionError(null);
    try {
      await operation();
      await mutate();
      await refreshAutomationViews();
    } catch (cause) {
      setActionError(cause instanceof Error ? cause.message : labels.feedback.actionFailed);
    } finally {
      setBusyId(null);
    }
  };

  return <section className="space-y-1" aria-label={zh ? '自动化' : 'Automations'}>
    <div className="flex items-center justify-between gap-2 px-2">
      <h3 className="flex items-center gap-2 text-xs font-semibold text-fg-muted">
        {zh ? '自动化' : 'Automations'}
        {!data && !error && visible ? <Skeleton className="h-2.5 w-10" /> : null}
      </h3>
      {onChatPrompt ? (
        <Button
          type="button"
          variant="ghost"
          className="h-7 gap-1 px-2 text-xs text-fg-muted hover:text-fg"
          disabled={scope === 'new'}
          onClick={() => onChatPrompt(assistantScheduleCreatePrompt(zh))}
        >
          <Plus className="size-3.5" aria-hidden />{zh ? '新增定时' : 'New schedule'}
        </Button>
      ) : null}
    </div>
    {error ? <button type="button" onClick={() => void mutate()} className="px-2 py-2 text-sm text-accent-fg underline">
      {zh ? '加载失败，重试' : 'Loading failed. Try again'}
    </button> : null}
    {actionError ? <p role="alert" className="px-2 text-xs text-danger">{actionError}</p> : null}
    {items.length ? <ul className="space-y-0.5">
      {items.map(item => {
        const completedOnce = isCompletedOneTimeTask(item);
        const expanded = expandedId === item.id;
        const busy = busyId === item.id;
        const canToggle = !item.management || item.management.editable.includes('enabled');
        const canRun = !item.management || item.management.runnable;
        const projectName = item.projectId ? projectNames.get(item.projectId) : undefined;
        const detailText = item.action.kind === 'agent' ? item.action.instruction : item.description;
        return <li key={item.id} className={cn('rounded-xl transition-colors', expanded ? 'bg-surface-hover/65' : 'hover:bg-surface-hover')}>
          <div className="flex min-w-0 items-start gap-1 px-2 py-2">
            <button
              type="button"
              aria-expanded={expanded}
              onClick={() => setExpandedId(current => (current === item.id ? null : item.id))}
              className="flex min-w-0 flex-1 items-start gap-2.5 rounded-lg text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
            >
              <span className="mt-0.5 grid size-5 shrink-0 place-items-center text-fg-muted"><CalendarClock className="size-4" strokeWidth={1.7} aria-hidden /></span>
              <span className="min-w-0 flex-1">
                <span className="flex min-w-0 items-center gap-1.5">
                  <span className="min-w-0 truncate text-sm leading-5 font-medium text-fg" title={item.name}>{item.name}</span>
                  {projectName ? (
                    <span className="max-w-24 shrink-0 truncate rounded-full bg-surface-base px-1.5 py-0.5 text-[10px] leading-4 font-medium text-fg-muted" title={projectName}>
                      {projectName}
                    </span>
                  ) : null}
                </span>
                <span className="flex items-center gap-1.5 text-xs leading-5 text-fg-muted">
                  <span className={cn('size-1.5 shrink-0 rounded-full', completedOnce || !item.enabled ? 'bg-fg-subtle' : 'bg-accent')} aria-hidden />
                  <span className="truncate">{item.trigger.kind === 'schedule' && item.trigger.schedule.kind === 'once'
                    ? labels.trigger.once : automationTriggerLabel(item.trigger, labels, cron, language)}</span>
                  <span aria-hidden>·</span>
                  <span className="shrink-0 text-fg-subtle">{completedOnce
                    ? (zh ? '已触发' : 'Triggered')
                    : !item.enabled ? labels.paused
                      : item.state.nextRunAtMs ? formatAssistantScheduleTime(item.state.nextRunAtMs, zh)
                        : automationNextRunLabel(item, labels, language)}</span>
                </span>
              </span>
            </button>
            <div className="flex shrink-0 items-center gap-0.5">
              {!completedOnce && canToggle ? (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void runAction(item.id, () => (item.enabled ? automationApi.pause(item.id) : automationApi.resume(item.id)))}
                  title={item.enabled ? (zh ? '暂停定时' : 'Pause schedule') : (zh ? '恢复定时' : 'Resume schedule')}
                  aria-label={item.enabled ? (zh ? '暂停定时' : 'Pause schedule') : (zh ? '恢复定时' : 'Resume schedule')}
                  className="grid size-7 place-items-center rounded-lg text-fg-muted hover:bg-surface-active hover:text-fg disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                >
                  {item.enabled ? <Pause className="size-3.5" aria-hidden /> : <Play className="size-3.5" aria-hidden />}
                </button>
              ) : null}
              {canRun ? (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void runAction(item.id, () => automationApi.runNow(item.id))}
                  title={zh ? '立即运行' : 'Run now'}
                  aria-label={zh ? '立即运行' : 'Run now'}
                  className="grid size-7 place-items-center rounded-lg text-fg-muted hover:bg-surface-active hover:text-fg disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                >
                  <RotateCw className={cn('size-3.5', busy && 'animate-spin')} aria-hidden />
                </button>
              ) : null}
              {onChatPrompt ? (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => onChatPrompt(assistantScheduleAdjustPrompt(item.name, zh))}
                  title={zh ? '在对话里调整' : 'Adjust in chat'}
                  aria-label={zh ? '在对话里调整' : 'Adjust in chat'}
                  className="grid size-7 place-items-center rounded-lg text-fg-muted hover:bg-surface-active hover:text-fg disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                >
                  <MessageSquare className="size-3.5" aria-hidden />
                </button>
              ) : null}
            </div>
          </div>
          {expanded ? (
            <div className="space-y-2 border-t border-edge-subtle/70 px-3 pb-2.5 pt-2">
              {detailText ? (
                <p className="line-clamp-3 text-xs leading-5 text-fg-muted">{detailText}</p>
              ) : null}
              <div className="flex flex-wrap items-center gap-1.5">
                {onChatPrompt ? (
                  <button
                    type="button"
                    onClick={() => onChatPrompt(assistantScheduleAdjustPrompt(item.name, zh))}
                    className="inline-flex min-h-7 items-center gap-1 rounded-full bg-surface-base px-2.5 text-xs font-medium text-fg transition-colors hover:bg-surface-active focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                  >
                    <MessageSquare className="size-3" aria-hidden />
                    {zh ? '在对话里调整或取消' : 'Adjust or cancel in chat'}
                  </button>
                ) : null}
                <Link
                  to={`/tasks/automations?automation=${encodeURIComponent(item.id)}`}
                  className="inline-flex min-h-7 items-center gap-1 rounded-full bg-surface-base px-2.5 text-xs font-medium text-fg-muted transition-colors hover:bg-surface-active hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                >
                  <ExternalLink className="size-3" aria-hidden />
                  {zh ? '查看详情' : 'View details'}
                </Link>
              </div>
            </div>
          ) : null}
        </li>;
      })}
    </ul> : null}
  </section>;
}
