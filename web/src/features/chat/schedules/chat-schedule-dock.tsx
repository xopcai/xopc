import type { ChatSchedule, ChatScheduleRun } from '@xopcai/gateway-contract';
import {
  AlertCircle,
  Check,
  CheckCircle2,
  ChevronDown,
  Clock,
  Eye,
  Pause,
  Pencil,
  Play,
  Plus,
  RotateCcw,
  Settings2,
  X,
  Zap,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';

import { Button } from '@/components/ui/button';
import { showComposerNotification } from '@/features/chat/composer/composer-notifications';
import { cn } from '@/lib/cn';
import {
  activateChatScheduleDraft,
  cancelChatScheduleDraft,
  dispatchOpenChatScheduleDialog,
  formatScheduleCadence,
  formatScheduleTimeShort,
  formatSkipReason,
  triggerChatScheduleNow,
  updateChatSchedule,
} from './chat-schedule-api';
import {
  dismissTerminalSchedules,
  isTerminalScheduleDismissed,
  readDismissedTerminalSchedules,
  subscribeDismissedTerminalSchedules,
  type DismissedTerminalScheduleMap,
} from './chat-schedule-dock-dismissals';
import { SchedulePromptText } from './schedule-skill-prompt-input';

function isTerminalStatus(status: ChatSchedule['status']): boolean {
  return status === 'completed' || status === 'expired' || status === 'failed';
}

function summarizeScheduleText(item: ChatSchedule): string {
  const raw = (item.watchPrompt || item.prompt).replace(/\s+/g, ' ').trim();
  return raw.length > 48 ? `${raw.slice(0, 48)}…` : raw;
}

export function ChatScheduleDock({
  conversationId,
  currentAgentId,
  schedules,
  drafts,
  runs,
  language,
  onStateMutated,
}: {
  conversationId: string;
  currentAgentId?: string;
  schedules: ChatSchedule[];
  drafts: ChatSchedule[];
  runs: ChatScheduleRun[];
  language: 'en' | 'zh';
  onStateMutated?: () => void;
}) {
  const zh = language === 'zh';
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [dismissedById, setDismissedById] = useState<DismissedTerminalScheduleMap>(
    () => readDismissedTerminalSchedules(),
  );
  const [expanded, setExpanded] = useState(false);

  useEffect(() => subscribeDismissedTerminalSchedules(setDismissedById), []);

  const visibleDrafts = useMemo(
    () => drafts.filter((item) => item.status === 'draft'),
    [drafts],
  );
  const visibleSchedules = useMemo(
    () => schedules.filter((item) => (
      item.status !== 'draft'
      && item.status !== 'cancelled'
      && !(isTerminalStatus(item.status) && isTerminalScheduleDismissed(item, dismissedById))
    )),
    [dismissedById, schedules],
  );

  const totalVisible = visibleDrafts.length + visibleSchedules.length;

  useEffect(() => {
    if (totalVisible <= 1) setExpanded(false);
  }, [totalVisible]);

  const latestRunByScheduleId = useMemo(() => {
    const map = new Map<string, ChatScheduleRun>();
    for (const run of runs) {
      if (!map.has(run.scheduleId)) map.set(run.scheduleId, run);
    }
    return map;
  }, [runs]);

  if (totalVisible === 0) return null;

  const handleActivateDraft = async (draft: ChatSchedule) => {
    if (busyKey) return;
    setBusyKey(`activate:${draft.id}`);
    try {
      await activateChatScheduleDraft(conversationId, draft.id);
      onStateMutated?.();
      showComposerNotification('info', zh ? '定时跟进已开启' : 'Scheduled watch enabled');
    } catch (err) {
      showComposerNotification(
        'warning',
        err instanceof Error ? err.message : (zh ? '开启失败' : 'Failed to enable'),
      );
    } finally {
      setBusyKey(null);
    }
  };

  const handleCancelDraft = async (draft: ChatSchedule) => {
    if (busyKey) return;
    setBusyKey(`cancel:${draft.id}`);
    try {
      await cancelChatScheduleDraft(conversationId, draft.id);
      onStateMutated?.();
    } catch (err) {
      showComposerNotification(
        'warning',
        err instanceof Error ? err.message : (zh ? '取消失败' : 'Failed to cancel'),
      );
    } finally {
      setBusyKey(null);
    }
  };

  const handleTogglePause = async (schedule: ChatSchedule) => {
    if (busyKey) return;
    setBusyKey(`toggle:${schedule.id}`);
    try {
      await updateChatSchedule(conversationId, schedule.id, {
        status: schedule.status === 'active' ? 'paused' : 'active',
      });
      onStateMutated?.();
    } catch (err) {
      showComposerNotification(
        'warning',
        err instanceof Error ? err.message : (zh ? '更新定时跟进失败' : 'Failed to update schedule'),
      );
    } finally {
      setBusyKey(null);
    }
  };

  const handleTriggerNow = async (schedule: ChatSchedule) => {
    if (busyKey) return;
    setBusyKey(`trigger:${schedule.id}`);
    try {
      const res = await triggerChatScheduleNow(conversationId, schedule.id);
      if (!res.triggered) {
        showComposerNotification(
          'warning',
          zh
            ? `已跳过本次执行：${formatSkipReason(res.skipReason, 'zh')}`
            : `Skipped: ${formatSkipReason(res.skipReason, 'en')}`,
        );
      } else if (res.run.decision === 'noop') {
        showComposerNotification(
          'info',
          zh
            ? `检查完成，暂无新变化${res.run.watcherSummary ? `：${res.run.watcherSummary}` : ''}`
            : `Check complete, no new changes${res.run.watcherSummary ? `: ${res.run.watcherSummary}` : ''}`,
        );
      }
      onStateMutated?.();
    } catch (err) {
      showComposerNotification(
        'warning',
        err instanceof Error ? err.message : (zh ? '立即检查失败' : 'Failed to trigger schedule'),
      );
    } finally {
      setBusyKey(null);
    }
  };

  const openDraftSettings = (draft: ChatSchedule) => {
    dispatchOpenChatScheduleDialog({
      conversationId,
      initialTab: 'config',
      scheduleId: draft.id,
      prefill: {
        scheduleId: draft.id,
        mode: draft.mode,
        prompt: draft.prompt,
        watchPrompt: draft.watchPrompt,
        watcherAgentId: draft.watcherAgentId,
        watcherModel: draft.watcherModel,
        schedule: draft.schedule,
        stopCondition: draft.stopCondition,
        busyPolicy: draft.busyPolicy,
        maxRuns: draft.maxRuns,
      },
    });
  };

  const openScheduleSettings = (schedule?: ChatSchedule) => {
    const isTerm = Boolean(schedule && isTerminalStatus(schedule.status));
    dispatchOpenChatScheduleDialog({
      conversationId,
      initialTab: isTerm ? 'runs' : 'config',
      ...(schedule ? { scheduleId: schedule.id } : {}),
    });
  };

  const openNewSchedule = () => {
    dispatchOpenChatScheduleDialog({
      conversationId,
      initialTab: 'config',
      scheduleId: 'new',
    });
  };

  const dismissTerminal = (schedule: ChatSchedule) => {
    setDismissedById(dismissTerminalSchedules([schedule], dismissedById));
  };

  const dismissAllTerminal = (items: ChatSchedule[]) => {
    const terminals = items.filter((item) => isTerminalStatus(item.status));
    if (terminals.length === 0) return;
    setDismissedById(dismissTerminalSchedules(terminals, dismissedById));
  };

  // Single-item rendering preserves the direct one-line experience with zero extra chrome.
  if (totalVisible === 1) {
    if (visibleDrafts.length === 1) {
      const draft = visibleDrafts[0];
      return (
        <div className="mb-2" data-chat-schedule-dock>
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-accent/40 bg-accent-soft px-3 py-2 text-xs text-fg shadow-surface transition-colors hover:border-accent/60">
            <button
              type="button"
              onClick={() => openDraftSettings(draft)}
              title={zh ? '点击查看或修改配置' : 'Click to review or edit setup'}
              className="-my-2 -ml-3 flex min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-l-xl py-2 pl-3 pr-2 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
            >
              {draft.mode === 'watch'
                ? <Eye className="size-3.5 shrink-0 text-accent-fg" aria-hidden />
                : <Clock className="size-3.5 shrink-0 text-accent-fg" aria-hidden />}
              <span className="min-w-0 flex-1 truncate">
                <span className="font-medium text-fg">
                  {draft.mode === 'watch'
                    ? (zh ? '待开启跟进' : 'Pending sidecar watch')
                    : (zh ? '待开启定时发送' : 'Pending schedule')}
                </span>
                <span className="mx-1.5 text-fg-subtle">·</span>
                <span className="text-fg-muted">{formatScheduleCadence(draft.schedule, language)}</span>
                <span className="mx-1.5 hidden text-fg-subtle sm:inline">·</span>
                <span className="hidden text-fg-muted sm:inline">
                  <SchedulePromptText
                    text={draft.watchPrompt || draft.prompt}
                    conversationId={conversationId}
                    agentId={draft.watcherAgentId || currentAgentId}
                  />
                </span>
              </span>
            </button>
            <div className="flex shrink-0 items-center gap-1">
              <Button
                variant="ghost"
                className="h-6 px-2 text-[11px] text-fg-muted"
                disabled={busyKey !== null}
                onClick={() => void handleCancelDraft(draft)}
              >
                {zh ? '取消' : 'Cancel'}
              </Button>
              <Button
                variant="ghost"
                className="h-6 gap-1 px-2 text-[11px]"
                disabled={busyKey !== null}
                onClick={() => openDraftSettings(draft)}
              >
                <Pencil className="size-3" aria-hidden />
                {zh ? '修改' : 'Edit'}
              </Button>
              <Button
                variant="primary"
                className="h-6 gap-1 px-2.5 text-[11px]"
                disabled={busyKey !== null}
                onClick={() => void handleActivateDraft(draft)}
              >
                <Check className="size-3" aria-hidden />
                {busyKey === `activate:${draft.id}` ? (zh ? '开启中…' : 'Enabling…') : (zh ? '开启' : 'Enable')}
              </Button>
            </div>
          </div>
        </div>
      );
    }

    const schedule = visibleSchedules[0];
    const latestRun = latestRunByScheduleId.get(schedule.id) ?? null;
    const isActive = schedule.status === 'active';
    const isPaused = schedule.status === 'paused';
    const isTerminal = isTerminalStatus(schedule.status);
    const isWatch = schedule.mode === 'watch';
    const cadence = formatScheduleCadence(schedule.schedule, language);

    const skippedNotice =
      latestRun && latestRun.status === 'skipped'
        ? (zh
          ? `上次 ${formatScheduleTimeShort(latestRun.triggeredAtMs, 'zh')} 已跳过（${formatSkipReason(latestRun.skipReason, 'zh')}）`
          : `Skipped ${formatScheduleTimeShort(latestRun.triggeredAtMs, 'en')} (${formatSkipReason(latestRun.skipReason, 'en')})`)
        : null;

    const noopNotice =
      latestRun && latestRun.status === 'noop'
        ? (zh
          ? `上次 ${formatScheduleTimeShort(latestRun.triggeredAtMs, 'zh')} 无变化`
          : `No changes at ${formatScheduleTimeShort(latestRun.triggeredAtMs, 'en')}`)
        : null;

    return (
      <div className="mb-2" data-chat-schedule-dock>
        <div
          className={cn(
            'flex items-center gap-2 rounded-xl border px-3 py-1.5 text-xs shadow-surface transition-colors',
            isActive && 'border-edge bg-surface-overlay text-fg hover:bg-surface-hover',
            isPaused && 'border-edge bg-surface-grouped text-fg-muted hover:bg-surface-hover',
            isTerminal && 'border-edge bg-surface-overlay text-fg hover:bg-surface-hover',
          )}
        >
          <button
            type="button"
            onClick={() => openScheduleSettings(schedule)}
            title={zh ? '点击打开定时设置与检查记录' : 'Click to open schedule settings & history'}
            className="-my-1.5 -ml-3 flex min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-l-xl py-1.5 pl-3 pr-2 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
          >
            {isActive ? (
              <span className="inline-flex size-2 shrink-0 rounded-full bg-emerald-500" aria-hidden />
            ) : isTerminal ? (
              schedule.status === 'failed'
                ? <AlertCircle className="size-3.5 shrink-0 text-danger" aria-hidden />
                : <CheckCircle2 className="size-3.5 shrink-0 text-emerald-500" aria-hidden />
            ) : isWatch ? (
              <Eye className="size-3.5 shrink-0 text-fg-muted" aria-hidden />
            ) : (
              <Clock className="size-3.5 shrink-0 text-fg-muted" aria-hidden />
            )}

            <span className="min-w-0 flex-1 truncate">
              {isActive ? (
                <>
                  <span className="font-medium text-fg">
                    {isWatch
                      ? (zh ? '跟进中' : 'Watching')
                      : (zh ? '定时发送中' : 'Scheduled')}
                  </span>
                  <span className="mx-1.5 text-fg-subtle">·</span>
                  <span className="text-fg-muted">{cadence}</span>
                  {schedule.nextRunAtMs ? (
                    <>
                      <span className="mx-1.5 text-fg-subtle">·</span>
                      <span className="text-fg-muted">
                        {zh
                          ? `下次 ${formatScheduleTimeShort(schedule.nextRunAtMs, 'zh')}`
                          : `Next ${formatScheduleTimeShort(schedule.nextRunAtMs, 'en')}`}
                      </span>
                    </>
                  ) : null}
                  {skippedNotice ? (
                    <>
                      <span className="mx-1.5 text-fg-subtle">·</span>
                      <span className="text-amber-600 dark:text-amber-400">{skippedNotice}</span>
                    </>
                  ) : noopNotice ? (
                    <>
                      <span className="mx-1.5 hidden text-fg-subtle sm:inline">·</span>
                      <span className="hidden text-fg-subtle sm:inline">{noopNotice}</span>
                    </>
                  ) : schedule.stopCondition ? (
                    <>
                      <span className="mx-1.5 hidden text-fg-subtle sm:inline">·</span>
                      <span className="hidden text-fg-subtle sm:inline" title={schedule.stopCondition}>
                        {zh ? `停止：${schedule.stopCondition}` : `Stop: ${schedule.stopCondition}`}
                      </span>
                    </>
                  ) : null}
                </>
              ) : isPaused ? (
                <>
                  <span className="font-medium text-fg">
                    {isWatch ? (zh ? '跟进已暂停' : 'Watch paused') : (zh ? '定时发送已暂停' : 'Schedule paused')}
                  </span>
                  <span className="mx-1.5 text-fg-subtle">·</span>
                  <span className="text-fg-muted">{cadence}</span>
                  {schedule.stoppedReason ? (
                    <>
                      <span className="mx-1.5 text-fg-subtle">·</span>
                      <span className="text-fg-subtle">{schedule.stoppedReason}</span>
                    </>
                  ) : null}
                </>
              ) : (
                <>
                  <span className="font-medium text-fg">
                    {schedule.status === 'expired'
                      ? (zh ? '定时跟进已过期' : 'Watch expired')
                      : schedule.status === 'failed'
                        ? (zh ? '定时跟进已失败' : 'Watch failed')
                        : (zh ? '定时跟进已自动停止' : 'Watch stopped')}
                  </span>
                  {schedule.stoppedReason ? (
                    <>
                      <span className="mx-1.5 text-fg-subtle">·</span>
                      <span className="text-fg-muted" title={schedule.stoppedEvidence || schedule.stoppedReason}>
                        {schedule.stoppedReason}
                      </span>
                    </>
                  ) : null}
                </>
              )}
            </span>
          </button>

          <div className="flex shrink-0 items-center gap-1">
            {isActive ? (
              <>
                <button
                  type="button"
                  disabled={busyKey !== null}
                  onClick={() => void handleTriggerNow(schedule)}
                  title={isWatch
                    ? (zh ? '立即检查一次（有变化才派发，忙碌时跳过）' : 'Check now (dispatches only on changes)')
                    : (zh ? '立即执行一轮（对话忙碌时跳过）' : 'Run one round now (skips if busy)')}
                  className="inline-flex h-6 items-center gap-1 rounded-md px-2 text-[11px] text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg disabled:opacity-50"
                >
                  <Zap className="size-3" aria-hidden />
                  <span className="hidden sm:inline">{isWatch ? (zh ? '立即检查' : 'Check now') : (zh ? '立即执行' : 'Run now')}</span>
                </button>
                <button
                  type="button"
                  disabled={busyKey !== null}
                  onClick={() => void handleTogglePause(schedule)}
                  title={zh ? '暂停' : 'Pause'}
                  className="inline-flex h-6 items-center gap-1 rounded-md px-2 text-[11px] text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg disabled:opacity-50"
                >
                  <Pause className="size-3" aria-hidden />
                  <span className="hidden sm:inline">{zh ? '暂停' : 'Pause'}</span>
                </button>
              </>
            ) : (
              <button
                type="button"
                disabled={busyKey !== null}
                onClick={() => void handleTogglePause(schedule)}
                title={isTerminal ? (zh ? '重新开启' : 'Re-enable') : (zh ? '继续' : 'Resume')}
                className="inline-flex h-6 items-center gap-1 rounded-md px-2 text-[11px] font-medium text-accent-fg transition-colors hover:bg-accent-soft disabled:opacity-50"
              >
                {isTerminal ? <RotateCcw className="size-3" aria-hidden /> : <Play className="size-3" aria-hidden />}
                <span>{isTerminal ? (zh ? '重新开启' : 'Re-enable') : (zh ? '继续' : 'Resume')}</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => openScheduleSettings(schedule)}
              title={zh ? '设置与检查记录' : 'Settings & history'}
              aria-label={zh ? '设置与检查记录' : 'Settings & history'}
              className="inline-flex size-6 items-center justify-center rounded-md text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg"
            >
              <Settings2 className="size-3.5" aria-hidden />
            </button>
            {isTerminal ? (
              <button
                type="button"
                onClick={() => dismissTerminal(schedule)}
                title={zh ? '收起提示' : 'Dismiss'}
                aria-label={zh ? '收起提示' : 'Dismiss'}
                className="inline-flex size-6 items-center justify-center rounded-md text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg"
              >
                <X className="size-3.5" aria-hidden />
              </button>
            ) : null}
          </div>
        </div>
      </div>
    );
  }

  // Multi-item view: collapsed into a single compact bar, expandable inline on click.
  const activeSchedules = visibleSchedules.filter((item) => item.status === 'active');
  const pausedSchedules = visibleSchedules.filter((item) => item.status === 'paused');
  const soonestNextRunMs = activeSchedules.reduce<number | null>((best, item) => {
    if (!item.nextRunAtMs) return best;
    return best === null || item.nextRunAtMs < best ? item.nextRunAtMs : best;
  }, null);
  const onlyDrafts = activeSchedules.length === 0 && visibleSchedules.length === 0;
  const allTerminal =
    activeSchedules.length === 0
    && visibleDrafts.length === 0
    && pausedSchedules.length === 0
    && visibleSchedules.length > 0;
  const allFailed = allTerminal && visibleSchedules.every((item) => item.status === 'failed');
  const allActiveDirect = activeSchedules.length > 0 && activeSchedules.every((item) => item.mode === 'direct');

  const summaryHeading = activeSchedules.length > 0
    ? (allActiveDirect ? (zh ? '定时发送中' : 'Scheduled') : (zh ? '跟进中' : 'Watching'))
    : visibleDrafts.length > 0
      ? (zh ? '待开启跟进' : 'Pending watches')
      : pausedSchedules.length > 0
        ? (zh ? '跟进已暂停' : 'Watches paused')
        : allFailed
          ? (zh ? '定时跟进已失败' : 'Watches failed')
          : (zh ? '定时跟进已结束' : 'Watches ended');

  const summaryParts: string[] = [];
  if (activeSchedules.length > 0) {
    summaryParts.push(zh ? `${activeSchedules.length} 项` : `${activeSchedules.length} active`);
    if (soonestNextRunMs) {
      summaryParts.push(
        zh
          ? `下次 ${formatScheduleTimeShort(soonestNextRunMs, 'zh')}`
          : `Next ${formatScheduleTimeShort(soonestNextRunMs, 'en')}`,
      );
    }
    if (visibleDrafts.length > 0) {
      summaryParts.push(zh ? `${visibleDrafts.length} 项待开启` : `${visibleDrafts.length} pending`);
    }
    if (pausedSchedules.length > 0) {
      summaryParts.push(zh ? `${pausedSchedules.length} 项已暂停` : `${pausedSchedules.length} paused`);
    }
  } else if (visibleDrafts.length > 0) {
    summaryParts.push(zh ? `${visibleDrafts.length} 项` : `${visibleDrafts.length} pending`);
    if (pausedSchedules.length > 0) {
      summaryParts.push(zh ? `${pausedSchedules.length} 项已暂停` : `${pausedSchedules.length} paused`);
    }
  } else if (pausedSchedules.length > 0) {
    summaryParts.push(zh ? `${pausedSchedules.length} 项` : `${pausedSchedules.length} paused`);
  } else {
    summaryParts.push(zh ? `${visibleSchedules.length} 项` : `${visibleSchedules.length} ended`);
  }

  return (
    <div className="mb-2" data-chat-schedule-dock data-chat-schedule-multi="true">
      <div
        className={cn(
          'overflow-hidden rounded-xl border text-xs shadow-surface transition-colors',
          onlyDrafts
            ? 'border-accent/40 bg-accent-soft text-fg'
            : activeSchedules.length > 0
              ? 'border-edge bg-surface-overlay text-fg'
              : 'border-edge bg-surface-grouped text-fg-muted',
        )}
      >
        {/* Collapsed single summary row */}
        <div className="flex items-center gap-2 px-3 py-1.5">
          <button
            type="button"
            onClick={() => setExpanded((prev) => !prev)}
            aria-expanded={expanded}
            title={expanded ? (zh ? '收起跟进列表' : 'Collapse follow-ups') : (zh ? '展开查看全部跟进事项' : 'Expand all follow-ups')}
            className="-my-1.5 -ml-3 flex min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-l-xl py-1.5 pl-3 pr-2 text-left transition-colors hover:bg-surface-hover/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
          >
            {activeSchedules.length > 0 ? (
              <span className="inline-flex size-2 shrink-0 rounded-full bg-emerald-500" aria-hidden />
            ) : visibleDrafts.length > 0 ? (
              <Eye className="size-3.5 shrink-0 text-accent-fg" aria-hidden />
            ) : pausedSchedules.length > 0 ? (
              <Eye className="size-3.5 shrink-0 text-fg-muted" aria-hidden />
            ) : allFailed ? (
              <AlertCircle className="size-3.5 shrink-0 text-danger" aria-hidden />
            ) : (
              <CheckCircle2 className="size-3.5 shrink-0 text-emerald-500" aria-hidden />
            )}

            <span className="min-w-0 flex-1 truncate">
              <span className="font-medium text-fg">{summaryHeading}</span>
              {summaryParts.map((part) => (
                <span key={part}>
                  <span className="mx-1.5 text-fg-subtle">·</span>
                  <span className="text-fg-muted">{part}</span>
                </span>
              ))}
            </span>
          </button>

          <div className="flex shrink-0 items-center gap-1">
            <button
              type="button"
              onClick={() => setExpanded((prev) => !prev)}
              aria-expanded={expanded}
              aria-label={expanded ? (zh ? '收起跟进列表' : 'Collapse follow-ups') : (zh ? '展开跟进列表' : 'Expand follow-ups')}
              title={expanded ? (zh ? '收起' : 'Collapse') : (zh ? '展开' : 'Expand')}
              className="inline-flex size-6 items-center justify-center rounded-md text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg"
            >
              <ChevronDown
                className={cn('size-3.5 transition-transform duration-150', expanded && 'rotate-180')}
                aria-hidden
              />
            </button>
            <button
              type="button"
              onClick={openNewSchedule}
              title={zh ? '新增跟进事项' : 'Add follow-up'}
              aria-label={zh ? '新增跟进事项' : 'Add follow-up'}
              className="inline-flex size-6 items-center justify-center rounded-md text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg"
            >
              <Plus className="size-3.5" aria-hidden />
            </button>
            <button
              type="button"
              onClick={() => openScheduleSettings(visibleSchedules[0] ?? visibleDrafts[0])}
              title={zh ? '管理跟进与记录' : 'Manage schedules & history'}
              aria-label={zh ? '管理跟进与记录' : 'Manage schedules & history'}
              className="inline-flex size-6 items-center justify-center rounded-md text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg"
            >
              <Settings2 className="size-3.5" aria-hidden />
            </button>
            {allTerminal ? (
              <button
                type="button"
                onClick={() => dismissAllTerminal(visibleSchedules)}
                title={zh ? '收起全部已结束提示' : 'Dismiss all ended'}
                aria-label={zh ? '收起全部已结束提示' : 'Dismiss all ended'}
                className="inline-flex size-6 items-center justify-center rounded-md text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg"
              >
                <X className="size-3.5" aria-hidden />
              </button>
            ) : null}
          </div>
        </div>

        {/* Expanded inline list */}
        {expanded ? (
          <div className="max-h-56 divide-y divide-edge-subtle overflow-y-auto border-t border-edge-subtle bg-surface-panel/70">
            {visibleDrafts.map((draft) => (
              <div
                key={draft.id}
                className="flex items-center gap-2 px-3 py-1.5 transition-colors hover:bg-surface-hover/60"
              >
                <button
                  type="button"
                  onClick={() => openDraftSettings(draft)}
                  className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-left"
                >
                  {draft.mode === 'watch'
                    ? <Eye className="size-3 shrink-0 text-accent-fg" aria-hidden />
                    : <Clock className="size-3 shrink-0 text-accent-fg" aria-hidden />}
                  <span className="min-w-0 flex-1 truncate">
                    <span className="font-medium text-accent-fg">{zh ? '待开启' : 'Pending'}</span>
                    <span className="mx-1.5 text-fg-subtle">·</span>
                    <span className="text-fg">{summarizeScheduleText(draft)}</span>
                    <span className="mx-1.5 text-fg-subtle">·</span>
                    <span className="text-fg-muted">{formatScheduleCadence(draft.schedule, language)}</span>
                  </span>
                </button>
                <div className="flex shrink-0 items-center gap-1">
                  <button
                    type="button"
                    disabled={busyKey !== null}
                    onClick={() => void handleCancelDraft(draft)}
                    className="inline-flex h-6 items-center rounded-md px-1.5 text-[11px] text-fg-muted hover:bg-surface-hover hover:text-fg disabled:opacity-50"
                  >
                    {zh ? '取消' : 'Cancel'}
                  </button>
                  <button
                    type="button"
                    disabled={busyKey !== null}
                    onClick={() => void handleActivateDraft(draft)}
                    className="inline-flex h-6 items-center gap-1 rounded-md bg-accent px-2 text-[11px] font-medium text-accent-on hover:opacity-90 disabled:opacity-50"
                  >
                    <Check className="size-3" aria-hidden />
                    {zh ? '开启' : 'Enable'}
                  </button>
                </div>
              </div>
            ))}

            {visibleSchedules.map((schedule) => {
              const isActive = schedule.status === 'active';
              const isPaused = schedule.status === 'paused';
              const isTerminal = isTerminalStatus(schedule.status);
              const isWatch = schedule.mode === 'watch';
              const cadence = formatScheduleCadence(schedule.schedule, language);
              return (
                <div
                  key={schedule.id}
                  className="flex items-center gap-2 px-3 py-1.5 transition-colors hover:bg-surface-hover/60"
                >
                  <button
                    type="button"
                    onClick={() => openScheduleSettings(schedule)}
                    className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-left"
                  >
                    {isActive ? (
                      <span className="inline-flex size-1.5 shrink-0 rounded-full bg-emerald-500" aria-hidden />
                    ) : isTerminal ? (
                      schedule.status === 'failed'
                        ? <AlertCircle className="size-3 shrink-0 text-danger" aria-hidden />
                        : <CheckCircle2 className="size-3 shrink-0 text-emerald-500" aria-hidden />
                    ) : isWatch ? (
                      <Eye className="size-3 shrink-0 text-fg-muted" aria-hidden />
                    ) : (
                      <Clock className="size-3 shrink-0 text-fg-muted" aria-hidden />
                    )}
                    <span className="min-w-0 flex-1 truncate">
                      <span className={cn('font-medium', isActive ? 'text-fg' : 'text-fg-muted')}>
                        {summarizeScheduleText(schedule)}
                      </span>
                      <span className="mx-1.5 text-fg-subtle">·</span>
                      <span className="text-fg-muted">{cadence}</span>
                      {isActive && schedule.nextRunAtMs ? (
                        <>
                          <span className="mx-1.5 text-fg-subtle">·</span>
                          <span className="text-fg-subtle">
                            {zh
                              ? `下次 ${formatScheduleTimeShort(schedule.nextRunAtMs, 'zh')}`
                              : `Next ${formatScheduleTimeShort(schedule.nextRunAtMs, 'en')}`}
                          </span>
                        </>
                      ) : isPaused ? (
                        <>
                          <span className="mx-1.5 text-fg-subtle">·</span>
                          <span className="text-fg-subtle">{zh ? '已暂停' : 'Paused'}</span>
                        </>
                      ) : isTerminal ? (
                        <>
                          <span className="mx-1.5 text-fg-subtle">·</span>
                          <span className="text-fg-subtle">
                            {schedule.status === 'expired'
                              ? (zh ? '已过期' : 'Expired')
                              : schedule.status === 'failed'
                                ? (zh ? '已失败' : 'Failed')
                                : (zh ? '已停止' : 'Stopped')}
                          </span>
                        </>
                      ) : null}
                    </span>
                  </button>
                  <div className="flex shrink-0 items-center gap-0.5">
                    {isActive ? (
                      <>
                        <button
                          type="button"
                          disabled={busyKey !== null}
                          onClick={() => void handleTriggerNow(schedule)}
                          title={isWatch ? (zh ? '立即检查' : 'Check now') : (zh ? '立即执行' : 'Run now')}
                          aria-label={isWatch ? (zh ? '立即检查' : 'Check now') : (zh ? '立即执行' : 'Run now')}
                          className="inline-flex size-6 items-center justify-center rounded-md text-fg-muted hover:bg-surface-hover hover:text-fg disabled:opacity-50"
                        >
                          <Zap className="size-3" aria-hidden />
                        </button>
                        <button
                          type="button"
                          disabled={busyKey !== null}
                          onClick={() => void handleTogglePause(schedule)}
                          title={zh ? '暂停' : 'Pause'}
                          aria-label={zh ? '暂停' : 'Pause'}
                          className="inline-flex size-6 items-center justify-center rounded-md text-fg-muted hover:bg-surface-hover hover:text-fg disabled:opacity-50"
                        >
                          <Pause className="size-3" aria-hidden />
                        </button>
                      </>
                    ) : (
                      <button
                        type="button"
                        disabled={busyKey !== null}
                        onClick={() => void handleTogglePause(schedule)}
                        title={isTerminal ? (zh ? '重新开启' : 'Re-enable') : (zh ? '继续' : 'Resume')}
                        aria-label={isTerminal ? (zh ? '重新开启' : 'Re-enable') : (zh ? '继续' : 'Resume')}
                        className="inline-flex size-6 items-center justify-center rounded-md text-accent-fg hover:bg-accent-soft disabled:opacity-50"
                      >
                        {isTerminal ? <RotateCcw className="size-3" aria-hidden /> : <Play className="size-3" aria-hidden />}
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => openScheduleSettings(schedule)}
                      title={zh ? '设置与记录' : 'Settings & history'}
                      aria-label={zh ? '设置与记录' : 'Settings & history'}
                      className="inline-flex size-6 items-center justify-center rounded-md text-fg-muted hover:bg-surface-hover hover:text-fg"
                    >
                      <Settings2 className="size-3" aria-hidden />
                    </button>
                    {isTerminal ? (
                      <button
                        type="button"
                        onClick={() => dismissTerminal(schedule)}
                        title={zh ? '收起提示' : 'Dismiss'}
                        aria-label={zh ? '收起提示' : 'Dismiss'}
                        className="inline-flex size-6 items-center justify-center rounded-md text-fg-muted hover:bg-surface-hover hover:text-fg"
                      >
                        <X className="size-3" aria-hidden />
                      </button>
                    ) : null}
                  </div>
                </div>
              );
            })}
          </div>
        ) : null}
      </div>
    </div>
  );
}
