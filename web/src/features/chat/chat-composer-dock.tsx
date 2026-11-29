import type { ComponentProps, RefObject } from 'react';
import { Link } from 'react-router-dom';

import { ChatComposer } from '@/features/chat/composer/chat-composer';
import { ClarifyPrompt } from '@/features/chat/composer/clarify-prompt';
import { ConversationPlanDock } from '@/features/chat/messages/conversation-plan-dock';
import { ScrollToBottomDock } from '@/features/chat/scroll/scroll-to-bottom-button';
import { SecretRequestCard } from '@/features/chat/secrets/secret-request-card';
import type { useChatSession } from '@/features/chat/session/use-chat-session';
import { ChatTimelinePanel } from '@/features/chat/timeline/chat-timeline-panel';
import { DeviceInteractionPanel } from '@/features/endpoint-tools/device-interaction-panel';
import { ReadAloudDock } from '@/features/voice/read-aloud-dock';
import type { MessageBundle } from '@/i18n/messages';
import { cn } from '@/lib/cn';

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
  showSessionLoading,
  showScrollToBottom,
  onScrollToBottom,
  running,
  streaming,
  conversationId,
  timelineItems,
  activeTimelineMessageIndex,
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
  showSessionLoading: boolean;
  showScrollToBottom: boolean;
  onScrollToBottom: () => void;
  running: boolean;
  streaming: boolean;
  conversationId: string | null;
  timelineItems: ComponentProps<typeof ChatTimelinePanel>['items'];
  activeTimelineMessageIndex: number;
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
          />
          <div className="absolute bottom-full right-0 z-20 mb-2 flex items-center rounded-full border border-edge-subtle bg-surface-overlay p-1 shadow-elevated backdrop-blur-sm empty:hidden xl:hidden">
            {!embedded || automationWorkspace ? (
              <ChatTimelinePanel
                items={timelineItems}
                activeMessageIndex={activeTimelineMessageIndex}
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
          <DeviceInteractionPanel conversationId={conversationId} active={running} />
          <div
            className={cn(
              (clarify.clarifyPrompt || (!readOnly && secretRequests.pending.length > 0))
                && 'opacity-55 transition-opacity duration-150 hover:opacity-100 focus-within:opacity-100',
            )}
          >
            <ChatComposer {...composerProps} />
          </div>
        </div>
      </div>
    </div>
  );
}
