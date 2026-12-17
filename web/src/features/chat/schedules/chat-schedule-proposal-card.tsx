import type { ProductDeliveryEnvelope } from '@xopcai/gateway-contract';
import { AlertCircle, Check, Clock, Pencil, X } from 'lucide-react';
import { useState } from 'react';

import { Button } from '@/components/ui/button';
import {
  activateChatScheduleDraft,
  cancelChatScheduleDraft,
  dispatchOpenChatScheduleDialog,
  formatScheduleCadence,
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
  const [submitting, setSubmitting] = useState<'activate' | 'cancel' | null>(null);
  const [localResolved, setLocalResolved] = useState<'activated' | 'cancelled' | null>(null);
  const [error, setError] = useState<string | null>(null);

  const allSchedules = state?.schedules ?? (state?.schedule ? [state.schedule] : []);
  const allDrafts = state?.drafts ?? (state?.draft ? [state.draft] : []);
  const matchedSchedule = allSchedules.find((item) => item.id === presentation.scheduleId);
  const matchedDraft = allDrafts.find((item) => item.id === presentation.scheduleId);
  const isCurrentActive = matchedSchedule?.status === 'active';
  const isCurrentStopped = Boolean(matchedSchedule && matchedSchedule.status !== 'active' && matchedSchedule.status !== 'draft');
  const isCurrentDraft = matchedDraft?.status === 'draft';
  const isSuperseded = Boolean(state) && !isCurrentDraft && !isCurrentActive && !isCurrentStopped;

  const effectiveState: 'pending' | 'activated' | 'stopped' | 'cancelled' =
    localResolved === 'activated' || isCurrentActive
      ? 'activated'
      : isCurrentStopped
        ? 'stopped'
        : localResolved === 'cancelled' || isSuperseded
          ? 'cancelled'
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

  const handleEdit = () => {
    dispatchOpenChatScheduleDialog({
      conversationId: presentation.conversationId,
      initialTab: 'config',
      prefill: {
        scheduleId: presentation.scheduleId,
        mode: presentation.mode,
        prompt: presentation.prompt,
        watchPrompt: presentation.watchPrompt,
        watcherAgentId: presentation.watcherAgentId,
        watcherModel: presentation.watcherModel,
        schedule: presentation.schedule,
        stopCondition: presentation.stopCondition,
        maxRuns: presentation.maxRuns,
        expiresInHours: presentation.expiresInHours,
      },
    });
  };

  const cadence = formatScheduleCadence(presentation.schedule, language);
  const missingDetails = presentation.missingDetails ?? [];
  const needsReview = missingDetails.length > 0;

  return (
    <li className="min-w-0 max-w-full rounded-2xl border border-edge bg-surface-panel px-4 py-3 text-xs shadow-surface dark:shadow-none">
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <Clock className="size-3.5 shrink-0 text-accent-fg" aria-hidden />
          <span className="truncate font-medium text-fg">
            {presentation.mode === 'watch'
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
        {presentation.mode === 'watch' && presentation.watchPrompt ? (
          <div>
            <span className="font-medium text-fg">{zh ? '后台检查：' : 'Background check: '}</span>
            <SchedulePromptText
              text={presentation.watchPrompt}
              conversationId={presentation.conversationId}
              agentId={presentation.watcherAgentId}
              className="text-fg-muted"
            />
          </div>
        ) : null}
        <div>
          <span className="font-medium text-fg">
            {presentation.mode === 'watch'
              ? (zh ? '有变化时发送：' : 'When changed: ')
              : (zh ? '发送消息：' : 'Message: ')}
          </span>
          <SchedulePromptText
            text={presentation.prompt}
            conversationId={presentation.conversationId}
            className="text-fg-muted"
          />
        </div>
        {presentation.stopCondition ? (
          <div>
            <span className="font-medium text-fg">{zh ? '自动停止：' : 'Auto-stop: '}</span>
            <span>{presentation.stopCondition}</span>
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
            ? `对话忙碌时自动跳过本轮${presentation.maxRuns ? ` · 最多 ${presentation.maxRuns} 轮` : ''}${presentation.expiresInHours ? ` · ${presentation.expiresInHours} 小时后过期` : ''}`
            : `Skips if chat is busy${presentation.maxRuns ? ` · max ${presentation.maxRuns} runs` : ''}${presentation.expiresInHours ? ` · expires in ${presentation.expiresInHours}h` : ''}`}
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
    </li>
  );
}
