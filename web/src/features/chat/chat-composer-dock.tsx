import { useEffect, useRef, useState, type ComponentProps, type RefObject } from 'react';
import { Link } from 'react-router-dom';

import { ChatComplianceNotice } from '@/features/compliance/aigc-disclosure';
import { ChatComposer } from '@/features/chat/composer/chat-composer';
import { ClarifyPrompt } from '@/features/chat/composer/clarify-prompt';
import { ConversationPlanDock } from '@/features/chat/messages/conversation-plan-dock';
import {
  OPEN_CHAT_SCHEDULE_DIALOG_EVENT,
  type OpenChatScheduleDialogDetail,
} from '@/features/chat/schedules/chat-schedule-api';
import { ChatScheduleDialog } from '@/features/chat/schedules/chat-schedule-dialog';
import { ChatScheduleDock } from '@/features/chat/schedules/chat-schedule-dock';
import { useChatSchedule } from '@/features/chat/schedules/use-chat-schedule';
import { ScrollToBottomDock } from '@/features/chat/scroll/scroll-to-bottom-button';
import { SecretRequestCard } from '@/features/chat/secrets/secret-request-card';
import type { useChatSession } from '@/features/chat/session/use-chat-session';
import { ChatTimelinePanel } from '@/features/chat/timeline/chat-timeline-panel';
import { DeviceInteractionPanel } from '@/features/endpoint-tools/device-interaction-panel';
import { ReadAloudDock } from '@/features/voice/read-aloud-dock';
import type { MessageBundle } from '@/i18n/messages';
import { cn } from '@/lib/cn';
import { useLocaleStore } from '@/stores/locale-store';

type ChatSessionSlices = ReturnType<typeof useChatSession>;

export function ChatComposerDock({
  composerDockRef,
  embedded,
  personal,
  automationWorkspace,
  compactWelcomeLayout,
  readOnly,
  skillDiscovery,
  hasMessages,
  messageCount = 0,
  latestMessageKey = null,
  showSessionLoading,
  showScrollToBottom,
  onScrollToBottom,
  running,
  streaming,
  conversationId,
  timelineItems,
  activeTimelineMessageIndex,
  activeTimelineMessageIndexOffset = 0,
  timelineLabels,
  onSelectTimelineMessage,
  clarify,
  focusClarificationKey,
  secretRequests,
  latestConversationPlan,
  m,
  composerProps,
}: {
  composerDockRef: RefObject<HTMLDivElement | null>;
  embedded: boolean;
  personal: boolean;
  automationWorkspace: boolean;
  compactWelcomeLayout: boolean;
  readOnly: boolean;
  skillDiscovery: boolean;
  hasMessages: boolean;
  messageCount?: number;
  latestMessageKey?: string | null;
  showSessionLoading: boolean;
  showScrollToBottom: boolean;
  onScrollToBottom: () => void;
  running: boolean;
  streaming: boolean;
  conversationId: string | null;
  timelineItems: ComponentProps<typeof ChatTimelinePanel>['items'];
  activeTimelineMessageIndex: ComponentProps<typeof ChatTimelinePanel>['activeMessageIndex'];
  activeTimelineMessageIndexOffset?: number;
  timelineLabels: ComponentProps<typeof ChatTimelinePanel>['labels'];
  onSelectTimelineMessage: (index: number) => void;
  clarify: ChatSessionSlices['clarify'];
  focusClarificationKey?: string;
  secretRequests: ChatSessionSlices['secretRequests'];
  latestConversationPlan: {
    plan: ComponentProps<typeof ConversationPlanDock>['plan'];
    changeSummary: ComponentProps<typeof ConversationPlanDock>['changeSummary'];
  } | null;
  m: MessageBundle;
  composerProps: ComponentProps<typeof ChatComposer>;
}) {
  const language = useLocaleStore((s) => s.language);
  const scheduleEnabled = Boolean(!readOnly && !automationWorkspace && conversationId);
  const { data: scheduleState, mutate: mutateSchedule } = useChatSchedule(conversationId, scheduleEnabled);
  const [scheduleDialogOpen, setScheduleDialogOpen] = useState<boolean | null>(null);
  const [scheduleDialogTab, setScheduleDialogTab] = useState<'config' | 'runs'>('config');
  const [scheduleDialogTargetId, setScheduleDialogTargetId] = useState<string | 'new' | undefined>(undefined);
  const [scheduleDialogPrefill, setScheduleDialogPrefill] = useState<OpenChatScheduleDialogDetail['prefill']>(undefined);

  useEffect(() => {
    if (!scheduleEnabled || !conversationId || typeof window === 'undefined') return;
    const onOpen = (event: Event) => {
      const detail = (event as CustomEvent<OpenChatScheduleDialogDetail>).detail;
      if (!detail || detail.conversationId !== conversationId) return;
      setScheduleDialogTab(detail.initialTab ?? 'config');
      setScheduleDialogTargetId(detail.scheduleId);
      setScheduleDialogPrefill(detail.prefill);
      setScheduleDialogOpen(true);
    };
    window.addEventListener(OPEN_CHAT_SCHEDULE_DIALOG_EVENT, onOpen);
    return () => window.removeEventListener(OPEN_CHAT_SCHEDULE_DIALOG_EVENT, onOpen);
  }, [conversationId, scheduleEnabled]);

  const activeSchedulesList = scheduleState?.schedules ?? (scheduleState?.schedule ? [scheduleState.schedule] : []);
  const activeDraftsList = scheduleState?.drafts ?? (scheduleState?.draft ? [scheduleState.draft] : []);

  const seenCountRef = useRef(messageCount);
  const seenLatestKeyRef = useRef(latestMessageKey);
  const prevConversationIdRef = useRef(conversationId);
  const [hasUnreadWhileDetached, setHasUnreadWhileDetached] = useState(false);

  useEffect(() => {
    if (prevConversationIdRef.current !== conversationId || showSessionLoading) {
      prevConversationIdRef.current = conversationId;
      seenCountRef.current = messageCount;
      seenLatestKeyRef.current = latestMessageKey;
      setHasUnreadWhileDetached(false);
      return;
    }
    if (!showScrollToBottom) {
      seenCountRef.current = messageCount;
      seenLatestKeyRef.current = latestMessageKey;
      setHasUnreadWhileDetached(false);
      return;
    }
    const tailChanged = latestMessageKey !== null
      ? latestMessageKey !== seenLatestKeyRef.current && messageCount >= seenCountRef.current
      : messageCount > seenCountRef.current;
    if (tailChanged) {
      seenCountRef.current = messageCount;
      seenLatestKeyRef.current = latestMessageKey;
      setHasUnreadWhileDetached(true);
    } else if (messageCount > seenCountRef.current) {
      // Older history messages were prepended while scrolled up; sync count without flagging unread.
      seenCountRef.current = messageCount;
    }
  }, [conversationId, latestMessageKey, messageCount, showScrollToBottom, showSessionLoading]);

  const hasNewMessages = showScrollToBottom && (hasUnreadWhileDetached || streaming);

  return (
    <div
      ref={composerDockRef}
      className="pointer-events-none absolute inset-x-0 bottom-0 z-10"
    >
      <div className={embedded && !personal ? 'px-3' : 'px-3 sm:px-5 xl:px-6'}>
        <div
          data-chat-composer-frame
          data-primary-chat-composer={!embedded || undefined}
          className={cn(
            'pointer-events-auto relative mx-auto w-full min-w-0 pb-[var(--chat-composer-bottom-space)]',
            (!embedded || personal || automationWorkspace) && 'max-w-[calc(var(--max-width-chat-frame)+14px)]',
            compactWelcomeLayout ? 'pt-2.5' : 'pt-2 sm:pt-4',
          )}
        >
          <ScrollToBottomDock
            visible={!showSessionLoading && showScrollToBottom}
            onClick={onScrollToBottom}
            running={running}
            hasNewMessages={hasNewMessages}
          />
          <div className="absolute bottom-full right-0 z-20 mb-2 flex items-center rounded-full border border-edge-subtle bg-surface-overlay p-1 shadow-elevated backdrop-blur-sm empty:hidden xl:@min-[59rem]/chat-viewport:hidden">
            {!embedded || automationWorkspace ? (
              <ChatTimelinePanel
                items={timelineItems}
                activeMessageIndex={activeTimelineMessageIndex}
                activeMessageIndexOffset={activeTimelineMessageIndexOffset}
                labels={timelineLabels}
                openLabel={m.chat.timelineOpen}
                closeLabel={m.chat.timelineClose}
                currentLabel={m.chat.timelineCurrent}
                onSelectMessage={onSelectTimelineMessage}
              />
            ) : null}
          </div>
          <ClarifyPrompt
            prompt={clarify.clarifyPrompt}
            focusRequestKey={focusClarificationKey}
            submitting={clarify.clarifySubmitting}
            submitError={clarify.clarifySubmitError}
            labels={m.chat}
            onSubmit={clarify.submitClarifyAnswer}
            onAgentDecide={clarify.letAgentDecideClarification}
            onCancel={clarify.cancelClarification}
          />
          {!readOnly ? secretRequests.pending.map((request) => (
            <SecretRequestCard
              key={request.requestId}
              request={request}
              submitting={Boolean(secretRequests.submittingById[request.requestId])}
              submitError={secretRequests.errorsById[request.requestId] ?? null}
              labels={m.chat.secretRequest}
              onSubmit={(payload) => secretRequests.respond(request.requestId, payload)}
              onClearError={secretRequests.clearError}
            />
          )) : null}
          {latestConversationPlan ? (
            <ConversationPlanDock
              plan={latestConversationPlan.plan}
              changeSummary={latestConversationPlan.changeSummary}
              isStreaming={streaming}
              labels={{
                heading: m.chat.planHeading,
                stepProgress: m.chat.planStepProgress,
                completedProgress: m.chat.planCompletedProgress,
                finished: m.chat.planFinished,
                ended: m.chat.planEnded,
                planned: m.chat.planPlanned,
                filesChangedOne: m.chat.planFilesChanged_one,
                filesChangedOther: m.chat.planFilesChanged_other,
              }}
            />
          ) : null}
          {skillDiscovery && hasMessages ? (
            <div className="mb-2 text-right">
              <Link to="/capabilities/skills" className="text-xs text-accent-fg hover:underline">
                {m.skills.findBack}
              </Link>
            </div>
          ) : null}
          <ReadAloudDock />
          <DeviceInteractionPanel conversationId={conversationId} />
          {scheduleEnabled && conversationId && (activeSchedulesList.length > 0 || activeDraftsList.length > 0) ? (
            <ChatScheduleDock
              conversationId={conversationId}
              currentAgentId={composerProps.currentAgentId}
              schedules={activeSchedulesList}
              drafts={activeDraftsList}
              runs={scheduleState?.runs ?? []}
              language={language}
              onStateMutated={() => void mutateSchedule()}
            />
          ) : null}
          <div
            className={cn(
              (clarify.clarifyPrompt || (!readOnly && secretRequests.pending.length > 0))
                && 'opacity-55 transition-opacity duration-150 hover:opacity-100 focus-within:opacity-100',
            )}
          >
            <ChatComposer
              {...composerProps}
              scheduleAvailable={scheduleEnabled}
              schedule={activeSchedulesList[0] ?? activeDraftsList[0] ?? undefined}
            />
          </div>
          {!readOnly ? <ChatComplianceNotice compact={embedded && !personal} /> : null}
          {scheduleEnabled && conversationId && scheduleDialogOpen !== null ? (
            <ChatScheduleDialog
              open={scheduleDialogOpen}
              onOpenChange={(nextOpen) => {
                setScheduleDialogOpen(nextOpen);
                if (!nextOpen) {
                  setScheduleDialogPrefill(undefined);
                  setScheduleDialogTargetId(undefined);
                }
              }}
              conversationId={conversationId}
              currentAgentId={composerProps.currentAgentId}
              schedules={activeSchedulesList}
              drafts={activeDraftsList}
              runs={scheduleState?.runs ?? []}
              initialTab={scheduleDialogTab}
              initialScheduleId={scheduleDialogTargetId}
              prefill={scheduleDialogPrefill}
              language={language}
              onStateMutated={() => void mutateSchedule()}
            />
          ) : null}
        </div>
      </div>
    </div>
  );
}
