import type { ChatSchedule } from '@xopcai/gateway-contract';
import { AudioLines, Loader2, Plus, Send, Square } from 'lucide-react';
import { memo, useMemo, type HTMLAttributes, type ReactNode } from 'react';

import { ComposerAddMenu, type ComposerAddActions } from './composer-add-menu';
import { ComposerApprovalTierControl, type PreparedApprovalPolicy } from './composer-approval-tier-control';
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
  stopping?: boolean;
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
  conversationId?: string;
  preparedApprovalPolicy?: PreparedApprovalPolicy;
  onApprovePlan?: () => void | Promise<void>;
}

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
        'inline-flex size-8 shrink-0 items-center justify-center rounded-lg text-fg-muted hover:bg-surface-hover hover:text-fg @max-[22rem]/composer:size-7',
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
  stopping = false,
  hasDraft,
  showSteeringInterrupt,
  chat: m,
  onSend,
  onAbort,
  onInterrupt,
}: Pick<ComposerToolbarProps, 'disabled' | 'voiceActive' | 'runBusy' | 'stopping' | 'hasDraft' | 'showSteeringInterrupt' | 'chat' | 'onSend' | 'onAbort' | 'onInterrupt'>) {
  return (
    <div className="flex shrink-0 items-center gap-1 @max-[30rem]/composer:gap-0.5">
      {runBusy ? (
        <>
          {showSteeringInterrupt && onInterrupt && !stopping ? (
            <button
              type="button"
              className={cn(
                'inline-flex size-8 shrink-0 items-center justify-center rounded-lg border border-transparent text-accent-fg hover:bg-accent-soft dark:hover:bg-accent-soft @max-[22rem]/composer:size-7',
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
            disabled={stopping}
            aria-busy={stopping || undefined}
            className={cn(
              'inline-flex size-8 shrink-0 items-center justify-center rounded-lg bg-surface-hover/70 text-fg-muted hover:bg-surface-hover hover:text-fg dark:bg-surface-hover/50 @max-[22rem]/composer:size-7',
              interaction.transition,
              interaction.press,
              interaction.focusRingPanel,
              'disabled:cursor-wait disabled:opacity-60',
            )}
            title={stopping ? m.inputStopping : m.abort}
            aria-label={stopping ? m.inputStopping : m.abort}
            onClick={onAbort}
          >
            {stopping ? (
              <Loader2 className="size-4 animate-spin stroke-[1.75]" />
            ) : (
              <Square className="size-4 stroke-[1.75]" />
            )}
          </button>
        </>
      ) : (
        <button
          type="button"
          className={cn(
            'inline-flex size-8 shrink-0 items-center justify-center rounded-lg border transition-colors duration-150 ease-out @max-[22rem]/composer:size-7',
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
      className={cn(
        'flex flex-wrap items-center justify-between gap-x-2 gap-y-1.5 px-4 py-2.5 @max-[30rem]/composer:gap-x-1 @max-[30rem]/composer:px-2 @max-[30rem]/composer:py-1.5',
        className,
      )}
      {...props}
    />
  );
}

export const ComposerToolbar = memo(function ComposerToolbar({
  disabled,
  sendDisabled = false,
  runBusy,
  stopping = false,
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
  conversationId,
  preparedApprovalPolicy,
  onApprovePlan,
}: ComposerToolbarProps) {
  const scheduleStatus = schedule?.status ?? 'idle';
  const scheduleLabel = m.scheduleButton[
    scheduleStatus === 'active' && schedule?.mode === 'direct' ? 'directActive' : scheduleStatus
  ];
  const mergedAddActions = useMemo<ComposerAddActions | undefined>(() => {
    if (!scheduleAvailable || !onOpenSchedule) return addActions;
    const scheduleItem = { kind: 'schedule' as const, label: scheduleLabel, onSelect: onOpenSchedule };
    if (!addActions) {
      return { label: m.attachFile, items: [scheduleItem] };
    }
    return { ...addActions, items: [...addActions.items, scheduleItem] };
  }, [addActions, m.attachFile, onOpenSchedule, scheduleAvailable, scheduleLabel]);

  if (voiceActive) return null;
  return (
    <ComposerToolbarRow>
      <div className="flex shrink-0 items-center gap-1 @max-[30rem]/composer:gap-0.5">
        <ComposerAttachButton
          disabled={disabled}
          runBusy={runBusy}
          attachmentCount={attachmentCount}
          maxAttachments={maxAttachments}
          chat={m}
          onPickFiles={onPickFiles}
          addActions={mergedAddActions}
        />
        {conversationId || preparedApprovalPolicy ? (
          <ComposerApprovalTierControl
            conversationId={conversationId}
            preparedPolicy={conversationId ? undefined : preparedApprovalPolicy}
            disabled={disabled}
            runBusy={runBusy}
            onApprovePlan={onApprovePlan}
          />
        ) : null}
      </div>

      <div className="flex min-w-[min(100%,10.5rem)] flex-1 items-center justify-end gap-1.5 @max-[30rem]/composer:gap-1 @max-[26rem]/composer:[&:has([data-chat-agent-selector-trigger])_[data-composer-effort]]:hidden">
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
        <div className="ml-0.5 flex shrink-0 items-center gap-1 @max-[30rem]/composer:ml-0 @max-[30rem]/composer:gap-0.5">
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
                  'inline-flex size-8 shrink-0 items-center justify-center rounded-lg border border-transparent text-fg-subtle hover:bg-surface-hover hover:text-fg @max-[22rem]/composer:size-7',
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
            stopping={stopping}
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
