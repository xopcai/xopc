import type { ChatSchedule, ChatScheduleStatus } from '@xopcai/gateway-contract';
import { AudioLines, CircleAlert, CircleCheck, CirclePause, CircleStop, Eye, Plus, Send, Square, TimerOff, type LucideIcon } from 'lucide-react';
import { memo, type HTMLAttributes, type ReactNode } from 'react';

import { ComposerAddMenu, type ComposerAddActions } from './composer-add-menu';
import { ComposerModelConfigControl } from '@/features/chat/model/composer-model-config-control';
import { ComposerVoiceInputButton } from '@/features/chat/composer/composer-voice-input-button';
import { interpolate } from '@/features/chat/composer/composer.types';
import { cn } from '@/lib/cn';
import { interaction } from '@/lib/interaction';
import type { MessageBundle } from '@/i18n/messages';

export interface ComposerToolbarProps {
  disabled: boolean;
  sendDisabled?: boolean;
  sending: boolean;
  streaming: boolean;
  runBusy: boolean;
  /** Chat message bundle (toolbar labels). */
  chat: MessageBundle['chat'];
  /** Non-empty text or at least one attachment. */
  hasDraft: boolean;
  /** Show “send now” during streaming (requires follow-up / interrupt affordance). */
  showSteeringInterrupt: boolean;

  attachmentCount: number;
  maxAttachments: number;
  onPickFiles: () => void;
  addActions?: ComposerAddActions;

  thinkingLevel: string;
  onThinkingChange: (level: string) => void | Promise<void>;

  voiceActive: boolean;
  onStartVoiceInput: () => void;
  voiceConversationEnabled: boolean;
  onStartVoiceConversation: () => void;

  onSend: () => void;
  onAbort: () => void;
  onInterrupt?: () => void;

  sessionModel: string;
  showModelSelector: boolean;
  onModelChange: (modelId: string, thinkingLevel?: string) => void | Promise<void>;
  modelDisabled: boolean;
  agentSelector?: ReactNode;
  externalAgentId?: string;
  serviceTier?: string;
  onServiceTierChange?: (tier: string) => void | Promise<void>;
  scheduleAvailable?: boolean;
  schedule?: Pick<ChatSchedule, 'mode' | 'status'>;
  onOpenSchedule?: () => void;
}

const scheduleButtonAppearance: Record<ChatScheduleStatus | 'idle', { icon: LucideIcon; tone?: string }> = {
  idle: { icon: Eye },
  draft: { icon: Eye },
  active: { icon: Eye, tone: 'bg-accent-soft text-accent-fg' },
  paused: { icon: CirclePause },
  completed: { icon: CircleCheck, tone: 'bg-success-soft text-success' },
  expired: { icon: TimerOff },
  failed: { icon: CircleAlert, tone: 'text-danger' },
  cancelled: { icon: CircleStop },
};

export function ComposerAttachButton({
  disabled,
  runBusy,
  attachmentCount,
  maxAttachments,
  chat: m,
  onPickFiles,
  addActions,
}: Pick<ComposerToolbarProps, 'disabled' | 'runBusy' | 'attachmentCount' | 'maxAttachments' | 'chat' | 'onPickFiles' | 'addActions'>) {
  const attachmentsFull = attachmentCount >= maxAttachments;
  const title = attachmentsFull
    ? interpolate(m.maxAttachmentsReached, { max: maxAttachments })
    : `${m.attachFile} (${attachmentCount}/${maxAttachments})`;

  const trigger = (
    <button
      type="button"
      className={cn(
        'inline-flex size-8 shrink-0 items-center justify-center rounded-lg text-fg-muted hover:bg-surface-hover hover:text-fg',
        interaction.transition,
        interaction.press,
        interaction.focusRingPanel,
        'disabled:cursor-not-allowed disabled:opacity-50',
      )}
      disabled={(!addActions && attachmentsFull) || disabled || runBusy}
      title={addActions?.label ?? title}
      aria-label={addActions?.label ?? title}
      onClick={addActions ? undefined : onPickFiles}
    >
      <Plus className="size-4" />
    </button>
  );
  return addActions ? <ComposerAddMenu trigger={trigger} fileLabel={m.attachFile} filesDisabled={attachmentsFull}
    onPickFiles={onPickFiles} actions={addActions} /> : trigger;
}

export function ComposerRunControl({
  disabled,
  voiceActive,
  runBusy,
  hasDraft,
  showSteeringInterrupt,
  chat: m,
  onSend,
  onAbort,
  onInterrupt,
}: Pick<ComposerToolbarProps, 'disabled' | 'voiceActive' | 'runBusy' | 'hasDraft' | 'showSteeringInterrupt' | 'chat' | 'onSend' | 'onAbort' | 'onInterrupt'>) {
  return (
    <div className="flex shrink-0 items-center gap-1">
      {runBusy ? (
        <>
          {showSteeringInterrupt && onInterrupt ? (
            <button
              type="button"
              className={cn(
                'inline-flex size-8 shrink-0 items-center justify-center rounded-lg border border-transparent text-accent-fg hover:bg-accent-soft dark:hover:bg-accent-soft',
                interaction.transition,
                interaction.press,
                interaction.focusRingPanel,
              )}
              title={m.steeringInterruptSend}
              aria-label={m.steeringInterruptSend}
              onClick={() => void onInterrupt()}
            >
              <Send className="size-4 stroke-[1.75]" />
            </button>
          ) : null}
          <button
            type="button"
            className={cn(
              'inline-flex size-8 shrink-0 items-center justify-center rounded-lg bg-surface-hover/70 text-fg-muted hover:bg-surface-hover hover:text-fg dark:bg-surface-hover/50',
              interaction.transition,
              interaction.press,
              interaction.focusRingPanel,
            )}
            title={m.abort}
            aria-label={m.abort}
            onClick={onAbort}
          >
            <Square className="size-4 stroke-[1.75]" />
          </button>
        </>
      ) : (
        <button
          type="button"
          className={cn(
            'inline-flex size-8 shrink-0 items-center justify-center rounded-lg border transition-colors duration-150 ease-out',
            interaction.press,
            interaction.focusRingPanel,
            hasDraft
              ? 'border-transparent text-accent-fg hover:bg-accent-soft dark:text-accent-fg dark:hover:bg-accent-soft'
              : 'border-transparent text-fg-disabled',
          )}
          disabled={disabled || voiceActive || !hasDraft}
          title={m.sendMessage}
          aria-label={m.sendMessage}
          onClick={onSend}
        >
          <Send className="size-4 stroke-[1.75]" />
        </button>
      )}
    </div>
  );
}

export function ComposerToolbarRow({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={cn('flex flex-wrap items-center gap-2 px-3 py-1.5 sm:px-4 sm:py-2.5', className)}
      {...props}
    />
  );
}

export const ComposerToolbar = memo(function ComposerToolbar({
  disabled,
  sendDisabled = false,
  runBusy,
  chat: m,
  hasDraft,
  showSteeringInterrupt,
  attachmentCount,
  maxAttachments,
  onPickFiles,
  addActions,
  thinkingLevel,
  onThinkingChange,
  voiceActive,
  onStartVoiceInput,
  voiceConversationEnabled,
  onStartVoiceConversation,
  onSend,
  onAbort,
  onInterrupt,
  sessionModel,
  showModelSelector,
  onModelChange,
  modelDisabled,
  agentSelector,
  externalAgentId,
  serviceTier,
  onServiceTierChange,
  scheduleAvailable = false,
  schedule,
  onOpenSchedule,
}: ComposerToolbarProps) {
  if (voiceActive) return null;
  const scheduleStatus = schedule?.status ?? 'idle';
  const { icon: ScheduleIcon, tone: scheduleTone } = scheduleButtonAppearance[scheduleStatus];
  const scheduleLabel = m.scheduleButton[
    scheduleStatus === 'active' && schedule?.mode === 'direct' ? 'directActive' : scheduleStatus
  ];
  return (
    <ComposerToolbarRow>
      <div className="flex shrink-0 items-center gap-1">
        <ComposerAttachButton
          disabled={disabled}
          runBusy={runBusy}
          attachmentCount={attachmentCount}
          maxAttachments={maxAttachments}
          chat={m}
          onPickFiles={onPickFiles}
          addActions={addActions}
        />
        {scheduleAvailable && onOpenSchedule ? (
          <button
            type="button"
            disabled={disabled}
            onClick={onOpenSchedule}
            title={scheduleLabel}
            aria-label={scheduleLabel}
            className={cn(
              'inline-flex size-8 shrink-0 items-center justify-center rounded-lg hover:bg-surface-hover',
              scheduleTone ?? 'text-fg-muted hover:text-fg',
              interaction.transition,
              interaction.press,
              interaction.focusRingPanel,
              'disabled:cursor-not-allowed disabled:opacity-50',
            )}
          >
            <ScheduleIcon className="size-4" aria-hidden />
          </button>
        ) : null}
      </div>

      <div className="ml-auto flex min-w-0 items-center gap-1.5">
        {agentSelector}
        {showModelSelector ? (
          <ComposerModelConfigControl
            chat={m}
            sessionModel={sessionModel}
            modelDisabled={modelDisabled}
            onModelChange={onModelChange}
            thinkingLevel={thinkingLevel}
            thinkingDisabled={disabled || modelDisabled}
            onThinkingChange={onThinkingChange}
            externalAgentId={externalAgentId}
            serviceTier={serviceTier}
            onServiceTierChange={onServiceTierChange}
          />
        ) : null}
        <div className="ml-0.5 flex shrink-0 items-center gap-1">
          {!voiceActive ? (
            <>
              <ComposerVoiceInputButton
                disabled={disabled}
                chat={m}
                onStart={onStartVoiceInput}
              />
              <button
                type="button"
                className={cn(
                  'inline-flex size-8 shrink-0 items-center justify-center rounded-lg border border-transparent text-fg-subtle hover:bg-surface-hover hover:text-fg',
                  interaction.transition,
                  interaction.press,
                  interaction.focusRingPanel,
                  'disabled:cursor-not-allowed disabled:opacity-50',
                )}
                disabled={disabled || !voiceConversationEnabled}
                title={m.voiceConversation}
                aria-label={m.voiceConversation}
                onClick={() => void onStartVoiceConversation()}
              >
                <AudioLines className="size-4 stroke-[1.75]" />
              </button>

            </>
          ) : null}
          <ComposerRunControl
            disabled={disabled || sendDisabled}
            voiceActive={voiceActive}
            runBusy={runBusy}
            hasDraft={hasDraft}
            showSteeringInterrupt={showSteeringInterrupt}
            chat={m}
            onSend={onSend}
            onAbort={onAbort}
            onInterrupt={onInterrupt}
          />
        </div>
      </div>
    </ComposerToolbarRow>
  );
});
