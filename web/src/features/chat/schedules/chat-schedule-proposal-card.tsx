import type { ProductDeliveryEnvelope } from '@xopcai/gateway-contract';
import { AlertCircle, Check, Clock, Pause, Pencil, Play, X } from 'lucide-react';
import { useState } from 'react';

import { Button } from '@/components/ui/button';
import {
  activateChatScheduleDraft,
  cancelChatScheduleDraft,
  dispatchOpenChatScheduleDialog,
  formatScheduleCadence,
  formatScheduleTimeShort,
  updateChatSchedule,
} from './chat-schedule-api';
import { SchedulePromptText } from './schedule-skill-prompt-input';
import { useChatSchedule } from './use-chat-schedule';

type ChatScheduleProposalPresentation = Extract<
  NonNullable<ProductDeliveryEnvelope['presentation']>,
  { kind: 'chat_schedule_proposal' }
>;

export function ChatScheduleProposalCard({
  presentation,
  language,
}: {
  presentation: ChatScheduleProposalPresentation;
  language: 'en' | 'zh';
}) {
  const zh = language === 'zh';
  const { data: state, mutate } = useChatSchedule(presentation.conversationId);
  const [submitting, setSubmitting] = useState<'activate' | 'cancel' | 'pause' | 'resume' | null>(null);
  const [localResolved, setLocalResolved] = useState<'activated' | 'paused' | 'cancelled' | null>(null);
  const [error, setError] = useState<string | null>(null);

  const allSchedules = state?.schedules ?? (state?.schedule ? [state.schedule] : []);
  const allDrafts = state?.drafts ?? (state?.draft ? [state.draft] : []);
  const matchedSchedule = allSchedules.find((item) => item.id === presentation.scheduleId);
  const matchedDraft = allDrafts.find((item) => item.id === presentation.scheduleId);
  const isCurrentActive = matchedSchedule?.status === 'active';
  const isCurrentPaused = matchedSchedule?.status === 'paused';
  const isCurrentStopped = Boolean(
    matchedSchedule
    && matchedSchedule.status !== 'active'
    && matchedSchedule.status !== 'paused'
    && matchedSchedule.status !== 'draft',
  );
  const isCurrentDraft = matchedDraft?.status === 'draft';
  const isSuperseded = Boolean(state) && !isCurrentDraft && !isCurrentActive && !isCurrentPaused && !isCurrentStopped;
  const initiallyActive = presentation.status === 'active';

  const effectiveState: 'pending' | 'activated' | 'paused' | 'stopped' | 'cancelled' =
    isCurrentActive
      ? 'activated'
      : isCurrentPaused
        ? 'paused'
        : isCurrentStopped
          ? 'stopped'
          : localResolved === 'activated'
            ? 'activated'
            : localResolved === 'paused'
              ? 'paused'
              : localResolved === 'cancelled' || isSuperseded
                ? 'cancelled'
                : initiallyActive && !state
                  ? 'activated'
                  : 'pending';

  const handleActivate = async () => {
    if (submitting || effectiveState !== 'pending') return;
    setSubmitting('activate');
    setError(null);
    try {
      const res = await activateChatScheduleDraft(presentation.conversationId, presentation.scheduleId);
      setLocalResolved('activated');
      void mutate(res.state, { revalidate: false });
    } catch (err) {
      setError(err instanceof Error ? err.message : (zh ? '开启失败' : 'Failed to enable'));
    } finally {
      setSubmitting(null);
    }
  };

  const handleCancel = async () => {
    if (submitting || effectiveState !== 'pending') return;
    setSubmitting('cancel');
    setError(null);
    try {
      const res = await cancelChatScheduleDraft(presentation.conversationId, presentation.scheduleId);
      setLocalResolved('cancelled');
      void mutate(res.state, { revalidate: false });
    } catch (err) {
      setError(err instanceof Error ? err.message : (zh ? '取消失败' : 'Failed to cancel'));
    } finally {
      setSubmitting(null);
    }
  };

  const handleTogglePause = async (nextStatus: 'paused' | 'active') => {
    if (submitting) return;
    setSubmitting(nextStatus === 'paused' ? 'pause' : 'resume');
    setError(null);
    try {
      const res = await updateChatSchedule(presentation.conversationId, presentation.scheduleId, { status: nextStatus });
      setLocalResolved(nextStatus === 'paused' ? 'paused' : 'activated');
      void mutate(res.state, { revalidate: false });
    } catch (err) {
      setError(err instanceof Error ? err.message : (zh ? '更新失败' : 'Failed to update'));
    } finally {
      setSubmitting(null);
    }
  };

  const handleEdit = () => {
    const live = matchedSchedule ?? matchedDraft;
    dispatchOpenChatScheduleDialog({
      conversationId: presentation.conversationId,
      initialTab: 'config',
      scheduleId: presentation.scheduleId,
      // When the live schedule/draft is already loaded, let the dialog hydrate directly from server state
      // instead of overwriting recent edits with this card's frozen creation snapshot.
      ...(live
        ? {}
        : {
            prefill: {
              scheduleId: presentation.scheduleId,
              mode: presentation.mode,
              prompt: presentation.prompt,
              watchPrompt: presentation.watchPrompt,
              watcherAgentId: presentation.watcherAgentId,
              watcherModel: presentation.watcherModel,
              schedule: presentation.schedule,
              stopCondition: presentation.stopCondition,
              busyPolicy: presentation.busyPolicy,
              maxRuns: presentation.maxRuns,
              expiresInHours: presentation.expiresInHours,
            },
          }),
    });
  };

  const liveSchedule = matchedSchedule ?? matchedDraft;
  const displayMode = liveSchedule?.mode ?? presentation.mode;
  const displayWatchPrompt = liveSchedule ? liveSchedule.watchPrompt : presentation.watchPrompt;
  const displayWatcherAgentId = liveSchedule ? liveSchedule.watcherAgentId : presentation.watcherAgentId;
  const displayPrompt = liveSchedule?.prompt ?? presentation.prompt;
  const displayStopCondition = liveSchedule ? liveSchedule.stopCondition : presentation.stopCondition;
  const displayBusyPolicy = liveSchedule?.busyPolicy ?? presentation.busyPolicy ?? 'skip';
  const displayMaxRuns = liveSchedule ? liveSchedule.maxRuns : presentation.maxRuns;
  const displayExpiresAtMs = liveSchedule ? liveSchedule.expiresAtMs : presentation.expiresAtMs;
  const cadence = formatScheduleCadence(liveSchedule?.schedule ?? presentation.schedule, language);
  const missingDetails = presentation.missingDetails ?? [];
  const needsReview = missingDetails.length > 0;

  return (
    <li className="min-w-0 max-w-full rounded-2xl border border-edge bg-surface-panel px-4 py-3 text-xs shadow-surface dark:shadow-none">
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <Clock className="size-3.5 shrink-0 text-accent-fg" aria-hidden />
          <span className="truncate font-medium text-fg">
            {initiallyActive
              ? (displayMode === 'watch'
                ? (zh ? '定时跟进' : 'Scheduled watch')
                : (zh ? '对话定时任务' : 'Scheduled task'))
              : displayMode === 'watch'
                ? (zh ? '确认定时跟进' : 'Sidecar watch proposal')
                : (zh ? '对话定时发送确认' : 'Scheduled follow-up proposal')}
          </span>
          <span className="shrink-0 rounded-full border border-edge-subtle bg-surface-grouped px-2 py-0.5 text-[10px] font-medium text-fg-muted">
            {cadence}
          </span>
          {presentation.hasBaseline ? (
            <span className="hidden shrink-0 rounded-full bg-success-soft px-2 py-0.5 text-[10px] font-medium text-success-fg sm:inline">
              {zh ? '已同步基线' : 'Baseline synced'}
            </span>
          ) : null}
        </div>
        {effectiveState === 'activated' ? (
          <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-success-soft px-2 py-0.5 text-[11px] font-medium text-success-fg">
            <Check className="size-3" aria-hidden />
            {zh ? '已开启' : 'Enabled'}
          </span>
        ) : effectiveState === 'paused' ? (
          <span className="shrink-0 rounded-full bg-surface-grouped px-2 py-0.5 text-[11px] font-medium text-fg-muted">
            {zh ? '已暂停' : 'Paused'}
          </span>
        ) : effectiveState === 'stopped' ? (
          <span className="shrink-0 rounded-full bg-surface-grouped px-2 py-0.5 text-[11px] text-fg-muted">
            {zh ? '已结束' : 'Ended'}
          </span>
        ) : effectiveState === 'cancelled' ? (
          <span className="shrink-0 rounded-full bg-surface-grouped px-2 py-0.5 text-[11px] text-fg-subtle">
            {zh ? '已取消' : 'Cancelled'}
          </span>
        ) : (
          <span className="shrink-0 rounded-full bg-accent-soft px-2 py-0.5 text-[11px] font-medium text-accent-fg">
            {zh ? '待开启' : 'Pending'}
          </span>
        )}
      </div>

      <div className="mt-2.5 space-y-1.5 border-t border-edge-subtle pt-2.5 text-[11px] text-fg-muted">
        {displayMode === 'watch' && displayWatchPrompt ? (
          <div>
            <span className="font-medium text-fg">{zh ? '后台检查：' : 'Background check: '}</span>
            <SchedulePromptText
              text={displayWatchPrompt}
              conversationId={presentation.conversationId}
              agentId={displayWatcherAgentId}
              className="text-fg-muted"
            />
          </div>
        ) : null}
        <div>
          <span className="font-medium text-fg">
            {displayMode === 'watch'
              ? (zh ? '有变化时发送：' : 'When changed: ')
              : (zh ? '发送消息：' : 'Message: ')}
          </span>
          <SchedulePromptText
            text={displayPrompt}
            conversationId={presentation.conversationId}
            className="text-fg-muted"
          />
        </div>
        {displayStopCondition ? (
          <div>
            <span className="font-medium text-fg">{zh ? '自动停止：' : 'Auto-stop: '}</span>
            <span>{displayStopCondition}</span>
          </div>
        ) : null}
        {needsReview && effectiveState === 'pending' ? (
          <div className="mt-2 rounded-xl border border-warning/25 bg-warning-soft px-3 py-2 text-[11px] text-warning-fg">
            <div className="flex items-center gap-1.5 font-medium">
              <AlertCircle className="size-3.5 shrink-0" aria-hidden />
              <span>{zh ? '建议先补充或确认以下配置：' : 'Review these details before enabling:'}</span>
            </div>
            <ul className="mt-1 list-disc space-y-0.5 pl-4">
              {missingDetails.map((item) => (
                <li key={item}>{item}</li>
              ))}
            </ul>
          </div>
        ) : null}
        <div className="text-fg-subtle">
          {zh
            ? `${displayBusyPolicy === 'queue' ? '对话忙碌时自动排队等待' : '对话忙碌时自动跳过本轮'}${displayMaxRuns ? ` · 最多 ${displayMaxRuns} 轮` : ''}${displayExpiresAtMs ? ` · 截止 ${formatScheduleTimeShort(displayExpiresAtMs, 'zh')}` : !liveSchedule && presentation.expiresInHours ? ` · ${presentation.expiresInHours} 小时后过期` : ''}`
            : `${displayBusyPolicy === 'queue' ? 'Queues if chat is busy' : 'Skips if chat is busy'}${displayMaxRuns ? ` · max ${displayMaxRuns} runs` : ''}${displayExpiresAtMs ? ` · ends ${formatScheduleTimeShort(displayExpiresAtMs, 'en')}` : !liveSchedule && presentation.expiresInHours ? ` · expires in ${presentation.expiresInHours}h` : ''}`}
        </div>
      </div>

      {error ? (
        <p role="alert" className="mt-2 text-[11px] text-danger-fg">
          {error}
        </p>
      ) : null}

      {effectiveState === 'pending' ? (
        <div className="mt-3 flex items-center justify-end gap-1.5 border-t border-edge-subtle pt-2.5">
          <Button
            variant="ghost"
            className="h-7 gap-1 px-2 text-[11px] text-fg-muted"
            disabled={submitting !== null}
            onClick={() => void handleCancel()}
          >
            <X className="size-3" aria-hidden />
            {submitting === 'cancel' ? (zh ? '取消中…' : 'Cancelling…') : (zh ? '取消' : 'Cancel')}
          </Button>
          <Button
            variant={needsReview ? 'primary' : 'ghost'}
            className="h-7 gap-1 px-2.5 text-[11px]"
            disabled={submitting !== null}
            onClick={handleEdit}
          >
            <Pencil className="size-3" aria-hidden />
            {needsReview
              ? (zh ? '完善配置' : 'Complete setup')
              : (zh ? '修改配置' : 'Edit')}
          </Button>
          <Button
            variant={needsReview ? 'ghost' : 'primary'}
            className="h-7 gap-1 px-2.5 text-[11px]"
            disabled={submitting !== null}
            onClick={() => void handleActivate()}
          >
            <Check className="size-3" aria-hidden />
            {submitting === 'activate' ? (zh ? '开启中…' : 'Enabling…') : (zh ? '开启定时' : 'Enable')}
          </Button>
        </div>
      ) : null}
      {effectiveState === 'activated' || effectiveState === 'paused' ? (
        <div className="mt-3 flex items-center justify-end gap-1.5 border-t border-edge-subtle pt-2.5">
          <Button
            variant="ghost"
            className="h-7 gap-1 px-2.5 text-[11px] text-fg-muted"
            disabled={submitting !== null}
            onClick={handleEdit}
          >
            <Pencil className="size-3" aria-hidden />
            {zh ? '修改' : 'Edit'}
          </Button>
          {effectiveState === 'activated' ? (
            <Button
              variant="ghost"
              className="h-7 gap-1 px-2.5 text-[11px] text-fg-muted"
              disabled={submitting !== null}
              onClick={() => void handleTogglePause('paused')}
            >
              <Pause className="size-3" aria-hidden />
              {submitting === 'pause' ? (zh ? '暂停中…' : 'Pausing…') : (zh ? '暂停' : 'Pause')}
            </Button>
          ) : (
            <Button
              variant="primary"
              className="h-7 gap-1 px-2.5 text-[11px]"
              disabled={submitting !== null}
              onClick={() => void handleTogglePause('active')}
            >
              <Play className="size-3" aria-hidden />
              {submitting === 'resume' ? (zh ? '恢复中…' : 'Resuming…') : (zh ? '继续' : 'Resume')}
            </Button>
          )}
        </div>
      ) : null}
    </li>
  );
}
