import { memo, useLayoutEffect, useMemo, useState, type ReactNode, type RefObject } from 'react';

import { ImageLightboxProvider } from '@/components/ui/image-lightbox';
import type { ChatAgentOption } from '@/features/chat/agent-selection/chat-agents-api';
import { ChatWelcomeSpotlight } from '@/features/chat/chat-welcome-spotlight';
import { ConnectedMessageBubble } from '@/features/chat/rendering/connected-message-bubble';
import { AsyncHandleTriggerCard } from '@/features/chat/messages/async-handle-trigger-card';
import { TaskTriggerCard } from '@/features/chat/messages/task-trigger-card';
import { InlinePreviewSchedulerProvider } from '@/features/chat/product-delivery/inline-preview-scheduler';
import type { Message, ProgressState, ReasoningLevel } from '@/features/chat/messages/messages.types';
import { messageRowKey } from '@/features/chat/messages/thinking-blocks';
import {
  formatChatTimeSeparator,
  shouldShowChatTimeSeparator,
} from '@/features/chat/messages/message-time';
import type {
  WelcomeSpotlightModel,
  WelcomeSuggestionSelection,
} from '@/features/chat/welcome/welcome-suggestions';
import { historyFieldLength } from '@/features/chat/session/history-text';
import { messages } from '@/i18n/messages';
import { cn } from '@/lib/cn';
import { useLocaleStore } from '@/stores/locale-store';

import { LONG_HISTORY_CHARS } from './measuring-chat-tail';
import { VirtualMessageRows, type MessageRowDescriptor } from './virtual-message-rows';
import { hasVisibleMessageRow } from './message-row-visibility';
import { AgentRunErrorBanner } from './agent-run-error-banner';
import { ChatActionTooltipProvider } from './chat-action-tooltip';
import { RunFeedbackContext } from './run-feedback-context';
import { RunRecoveryStatus } from './run-recovery-status';
import { userMessageTurnTarget } from './user-round-index';
import { useChatReadAloud } from './chat-read-aloud';

export interface ChatTimelineEntry {
  id: string;
  timestamp: number;
  content: ReactNode;
  /** Index in the current message list, when the entry belongs to a specific reply. */
  afterMessageIndex?: number;
}

const EMPTY_TIMELINE: ChatTimelineEntry[] = [];
const ignoreWelcomePrompt = (_selection: WelcomeSuggestionSelection): void => {};

export const MessageList = memo(function MessageList({
  messages: list,
  timelineEntries = EMPTY_TIMELINE,
  personal = false,
  authToken,
  conversationId,
  externalAgentId,
  workspaceConversationId,
  projectId,
  streaming,
  sending = false,
  progress,
  runError,
  reasoningLevel,
  registerListContentRef,
  onPickWelcomePrompt,
  welcomeAgent,
  welcomeSpotlight,
  welcomeOverlay,
  compactWelcome = false,
  onDeleteRound,
  onRetryUserMessageRound,
  allowCommittedTurnMutation = true,
  deleteRoundDisabled,
  onSaveAssistantAsNote,
  allowSaveToSpace = true,
  onSaveAssistantToSourceNote,
  onExtractAssistantTask,
  onForkAssistantTurn,
  onEditUserMessage,
  onForkEditUserMessage,
  onReplyMessage,
  onJumpToMessage,
  highlightedMessageId = null,
  hasMoreHistory = false,
  readingHistory = false,
  editingUserTurnId = null,
  stoppingForEditTurnId = null,
  editLatestUserOnly = false,
  editRequiresTurnId = false,
  responseFeedbackEnabled,
  showAssistantWorkLog = true,
  hideAssistantActions = false,
  managesReadAloud = true,
  trailingContent,
  replySpaceRef,
  scrollRef,
}: {
  messages: Message[];
  timelineEntries?: ChatTimelineEntry[];
  personal?: boolean;
  authToken?: string;
  conversationId?: string | null;
  externalAgentId?: string;
  /** Persistent session whose workspace backs file links in this message list. */
  workspaceConversationId?: string | null;
  projectId?: string | null;
  streaming: boolean;
  sending?: boolean;
  progress: ProgressState | null;
  runError?: string | null;
  reasoningLevel: ReasoningLevel;
  scrollRef?: RefObject<HTMLDivElement | null>;
  /** Measured transcript root in the shared scroll viewport. */
  registerListContentRef: (el: HTMLDivElement | null) => void;
  onPickWelcomePrompt?: (selection: WelcomeSuggestionSelection) => void;
  welcomeAgent?: ChatAgentOption;
  welcomeSpotlight?: WelcomeSpotlightModel;
  welcomeOverlay?: ReactNode;
  compactWelcome?: boolean;
  onDeleteRound?: (messageIndex: number) => void;
  onRetryUserMessageRound?: (messageIndex: number) => void;
  /** When false (e.g. external runtimes without turn rollback), only failed optimistic messages can be retried or dismissed. */
  allowCommittedTurnMutation?: boolean;
  deleteRoundDisabled?: boolean;
  onSaveAssistantAsNote?: (content: string) => Promise<{ id: string; href: string } | void> | void;
  allowSaveToSpace?: boolean;
  onSaveAssistantToSourceNote?: (content: string) => Promise<void> | void;
  onExtractAssistantTask?: (content: string) => Promise<void> | void;
  onForkAssistantTurn?: (turnId: string) => Promise<void> | void;
  onEditUserMessage?: (message: Message, messageIndex: number) => void;
  onForkEditUserMessage?: (message: Message, previousTurnId: string | null) => Promise<void> | void;
  onReplyMessage?: (message: Message) => void;
  onJumpToMessage?: (messageId: string) => void;
  highlightedMessageId?: string | null;
  hasMoreHistory?: boolean;
  readingHistory?: boolean;
  editingUserTurnId?: string | null;
  stoppingForEditTurnId?: string | null;
  editLatestUserOnly?: boolean;
  editRequiresTurnId?: boolean;
  responseFeedbackEnabled?: boolean;
  /** Whether to show the assistant's reasoning and tool activity disclosure. */
  showAssistantWorkLog?: boolean;
  /** Hide footer controls under assistant messages in focused conversation views. */
  hideAssistantActions?: boolean;
  managesReadAloud?: boolean;
  /** Ephemeral UI rendered after the latest transcript message; never persisted as a message. */
  trailingContent?: ReactNode;
  replySpaceRef?: RefObject<HTMLDivElement | null>;
}) {
  const language = useLocaleStore((s) => s.language);
  const m = messages(language);

  const heavyTranscript = useMemo(() => {
    if (list.length >= 12) return true;
    if (list.length < 6) return false;
    let chars = 0;
    for (const msg of list) {
      for (const block of msg.content) {
        if (block.type !== 'text' && block.type !== 'thinking') continue;
        chars += historyFieldLength(block, 'text') ?? block.text.length;
        if (chars > 8_000) return true;
      }
    }
    return false;
  }, [list]);
  const needsWindow = Boolean(scrollRef && list.length && (hasMoreHistory || heavyTranscript));
  const [windowed, setWindowed] = useState(needsWindow);
  const [transitionHeights, setTransitionHeights] = useState<number[] | undefined>(undefined);
  // Switching scrollers during a live append would pull a reader back to the tail.
  // Keep initial heavy sessions virtualized on first render, and measure live DOM row
  // heights in layout before promoting a short transcript so scrollHeight never collapses.
  const virtualized = Boolean(scrollRef && list.length && windowed);
  const lastCommittedIndex = list.findLastIndex(message => !message.pendingSteer);
  useChatReadAloud(managesReadAloud ? conversationId : null, list, streaming || sending, personal);

  // Keep Virtuoso's data and reveal adapter stable through scroll, progress and composer updates.
  const { rows, entryFor, isStreamingRow, followUpTriggerFor, followUpAsyncHandleTriggerFor } = useMemo(() => {
    const isStreamingRow = (msg: Message, index: number) => Boolean(
      (streaming || sending || msg.pendingResponseStatus) && index === lastCommittedIndex && msg.role === 'assistant',
    );
    const followUpTriggerFor = (msg: Message, index: number) => msg.role === 'assistant'
      && Boolean(msg.turnId) && list[index - 1]?.role === 'task' && list[index - 1]?.turnId === msg.turnId
      ? list[index - 1].taskTrigger : undefined;
    const followUpAsyncHandleTriggerFor = (msg: Message, index: number) => msg.role === 'assistant'
      && Boolean(msg.turnId) && list[index - 1]?.role === 'task' && list[index - 1]?.turnId === msg.turnId
      ? list[index - 1].asyncHandleTrigger : undefined;

    const rows: MessageRowDescriptor[] = [];
    for (const [index, msg] of list.entries()) {
      if (!hasVisibleMessageRow(msg, { personal, isStreaming: isStreamingRow(msg, index), reasoningLevel,
        showAssistantWorkLog, followUpTrigger: followUpTriggerFor(msg, index),
        followUpAsyncHandleTrigger: followUpAsyncHandleTriggerFor(msg, index) })) continue;
      if (msg.role === 'task' && (msg.taskTrigger || msg.asyncHandleTrigger) && msg.turnId
        && list[index + 1]?.role === 'assistant' && list[index + 1]?.turnId === msg.turnId) continue;
      const finalAnswer = index === lastCommittedIndex && msg.role === 'assistant' && !isStreamingRow(msg, index);
      const toolAnswer = finalAnswer && msg.content.some(part => part.type === 'tool_use');
      const longAnswer = finalAnswer && msg.content.some(part => part.type === 'text'
        && ((historyFieldLength(part, 'text') ?? part.text.length) >= LONG_HISTORY_CHARS
          || (part.text.length >= 420 && /^(?:[^\n]*\n){20}/.test(part.text))));
      rows.push({ key: messageRowKey(msg, index), index, longAnswer, toolAnswer, aliases: msg.role === 'assistant'
        && list[index - 1]?.role === 'task' && msg.turnId === list[index - 1]?.turnId ? [index - 1] : [] });
    }
    rows.push(...timelineEntries.map((entry, offset) => ({ key: entry.id, index: list.length + offset, aliases: [] })));
    const entryFor = (index: number) => timelineEntries[index - list.length];
    if (timelineEntries.length) {
      let lastTranscriptTime = 0;
      const transcriptTimes = list.map(message => {
        // Server-confirmed inputs can be newer than a client-created reply shell.
        // Timeline interleaving must preserve the authoritative transcript order.
        lastTranscriptTime = Math.max(message.timestamp ?? lastTranscriptTime, lastTranscriptTime);
        return lastTranscriptTime;
      });
      const position = (index: number) => entryFor(index)?.afterMessageIndex ?? index;
      const time = (index: number) => transcriptTimes[position(index)] ?? entryFor(index)?.timestamp ?? 0;
      rows.sort((a, b) => {
        const order = time(a.index) - time(b.index) || position(a.index) - position(b.index);
        const left = entryFor(a.index);
        const right = entryFor(b.index);
        return order || (left && right ? left.timestamp - right.timestamp : 0) || a.index - b.index;
      });
    }
    let lastMessageIndex: number | undefined;
    for (const [offset, row] of rows.entries()) {
      const previous = rows[offset - 1];
      const anchor = entryFor(row.index)?.afterMessageIndex;
      if (previous && anchor !== undefined) {
        row.compactTop = previous.index === anchor || entryFor(previous.index)?.afterMessageIndex === anchor;
      }
      if (row.index < list.length) {
        row.previousVisibleIndex = previous?.index;
        row.previousMessageIndex = lastMessageIndex;
        lastMessageIndex = row.index;
      }
    }
    return { rows, entryFor, isStreamingRow, followUpTriggerFor, followUpAsyncHandleTriggerFor };
  }, [list, lastCommittedIndex, personal, reasoningLevel, sending, showAssistantWorkLog, streaming, timelineEntries]);

  useLayoutEffect(() => {
    if (!scrollRef || !list.length) {
      if (windowed) setWindowed(false);
      if (transitionHeights) setTransitionHeights(undefined);
      return;
    }
    if (windowed || !needsWindow || readingHistory) return;
    const root = scrollRef.current;
    const measured = root
      ? rows.map((row, offset) => {
          const selector = row.index < list.length
            ? `[data-chat-message-index="${row.index}"]`
            : `[data-chat-timeline-index="${row.index}"]`;
          const el = root.querySelector<HTMLElement>(selector);
          const height = el?.getBoundingClientRect().height ?? 0;
          if (height <= 0) return 0;
          const gap = offset === 0 ? 0 : row.compactTop ? 12 : 32;
          // Only message rows keep their negative top margin (-mt-5) in virtualized mode;
          // compactTop timeline entries swap -mt-5 for VirtualMessageRows' pt-3 wrapper.
          const marginTop = el && row.index < list.length
            ? Number.parseFloat(window.getComputedStyle(el).marginTop) || 0
            : 0;
          return Math.max(32, Math.round(height + gap + marginTop));
        })
      : [];
    const hasMeasured = measured.some((height) => height > 0);
    setTransitionHeights(hasMeasured ? measured.map((height) => (height > 0 ? height : 210)) : undefined);
    setWindowed(true);
  }, [list.length, needsWindow, readingHistory, rows, scrollRef, transitionHeights, windowed]);

  const showWelcome = list.length === 0 && timelineEntries.length === 0 && !streaming && !sending && !runError;
  const lastUserIndex = list.findLastIndex((message) => message.role === 'user' && !message.pendingSteer);
  const currentRound = list.slice(lastUserIndex + 1);
  const currentOutcome = currentRound.findLast(message => message.outcome)?.outcome;
  const running = streaming || sending;
  const isLatestFailedOptimistic = lastUserIndex >= 0
    && list[lastUserIndex].deliveryStatus === 'failed'
    && Boolean(list[lastUserIndex].clientSubmissionId);
  const canRetryLatest = !running && Boolean(onRetryUserMessageRound) && lastUserIndex >= 0
    && !list[lastUserIndex].clarificationChoice
    && Boolean((allowCommittedTurnMutation && userMessageTurnTarget(list[lastUserIndex])) || isLatestFailedOptimistic)
    && !currentRound.some(message => message.content.some(part => part.type === 'tool_use'));
  const retry = useMemo(
    () => (canRetryLatest && onRetryUserMessageRound ? () => onRetryUserMessageRound(lastUserIndex) : undefined),
    [canRetryLatest, lastUserIndex, onRetryUserMessageRound],
  );
  const feedback = useMemo(() => ({
    conversationId: conversationId ?? undefined,
    projectId: projectId ?? undefined,
    turnId: currentOutcome?.turnId,
    running,
    error: runError,
    onRetry: retry,
  }), [conversationId, projectId, currentOutcome?.turnId, running, runError, retry]);

  if (showWelcome) {
    if (welcomeOverlay) {
      return <div className="pb-1.5">{welcomeOverlay}</div>;
    }
    return (
      <div className="pb-1.5">
        <ChatWelcomeSpotlight
          agent={welcomeAgent}
          spotlight={welcomeSpotlight ?? {
            headline: m.chat.welcomeSpotlight.headline,
            contextKind: 'empty',
            contextStatus: 'ready',
          }}
          onPickPrompt={onPickWelcomePrompt ?? ignoreWelcomePrompt}
          compact={compactWelcome}
        />
      </div>
    );
  }

  const now = Date.now();
  const recovering = running && (progress?.stage === 'model_retry' || progress?.stage === 'model_fallback');

  const renderRow = ({ index, compactTop, previousVisibleIndex, previousMessageIndex }: MessageRowDescriptor) => {
    if (index >= list.length) {
      const entry = entryFor(index);
      return <div key={entry.id} className={compactTop && !virtualized ? '-mt-5' : undefined}
        data-chat-timeline-entry={entry.id} data-chat-timeline-index={index}>{entry.content}</div>;
    }
    const msg = list[index];
    const isStreamRow = isStreamingRow(msg, index);
    const isLastUserRow = index === lastUserIndex;
    const turnTarget = msg.role === 'user' ? userMessageTurnTarget(msg) : undefined;
    const canEditInPlace = !msg.pendingSteer && !msg.clarificationChoice && (!editLatestUserOnly || isLastUserRow)
      && (!editRequiresTurnId || Boolean(turnTarget))
      && msg.deliveryStatus !== 'sending';
    // Only offer branch-and-edit for earlier committed turns that have either a
    // completed assistant turn strictly before them (with a distinct turnId, so
    // steered mid-turn messages never fork a turn that already contains them) or
    // truly no preceding conversation turns at all.
    let forkEditEligible = false;
    let forkEditPreviousTurnId: string | null = null;
    if (
      onForkEditUserMessage
      && msg.role === 'user'
      && !isLastUserRow
      && !canEditInPlace
      && !msg.pendingSteer
      && !msg.clarificationChoice
      && !msg.clientMessageId
      && msg.deliveryStatus !== 'sending'
      && msg.deliveryStatus !== 'failed'
    ) {
      const currentTurnId = msg.turnId?.trim();
      let hasEarlierTurnRow = hasMoreHistory;
      for (let prev = index - 1; prev >= 0; prev--) {
        const candidate = list[prev];
        if (!candidate || candidate.pendingSteer) continue;
        if (candidate.role === 'user' || candidate.role === 'assistant') {
          hasEarlierTurnRow = true;
        }
        const candidateTurnId = candidate.turnId?.trim();
        if (candidate.role === 'assistant' && candidateTurnId && candidateTurnId !== currentTurnId) {
          forkEditPreviousTurnId = candidateTurnId;
          forkEditEligible = true;
          break;
        }
      }
      if (!forkEditEligible && !hasEarlierTurnRow) {
        forkEditEligible = true;
        forkEditPreviousTurnId = null;
      }
    }
    const precedingTask = list[index - 1];
    const followUpTrigger = followUpTriggerFor(msg, index);
    const followUpAsyncHandleTrigger = followUpAsyncHandleTriggerFor(msg, index);
    const hasFollowUpTrigger = Boolean(followUpTrigger || followUpAsyncHandleTrigger);
    const previousMessage = previousVisibleIndex === undefined ? undefined : list[previousVisibleIndex];
    const priorMessageIndex = previousMessageIndex;
    const priorMessage = priorMessageIndex === undefined ? undefined : list[priorMessageIndex];
    const previousTimestamp = priorMessage && priorMessageIndex !== undefined
      ? (followUpTriggerFor(priorMessage, priorMessageIndex) || followUpAsyncHandleTriggerFor(priorMessage, priorMessageIndex)
        ? list[priorMessageIndex - 1]?.timestamp ?? priorMessage.timestamp : priorMessage.timestamp)
      : undefined;
    const isFailedOptimistic = msg.role === 'user' && msg.deliveryStatus === 'failed' && Boolean(msg.clientSubmissionId);
    const canMutateRow = allowCommittedTurnMutation || isFailedOptimistic;
    const key = messageRowKey(msg, index);
    const rowTimestamp = hasFollowUpTrigger ? precedingTask?.timestamp ?? msg.timestamp : msg.timestamp;
    const showTimeSeparator = shouldShowChatTimeSeparator(
      rowTimestamp,
      previousTimestamp,
    );
    return (
      <div
        key={key}
        id={`chat-message-${index}`}
        className={cn('scroll-mt-4', previousMessage
          && (previousMessage.role === 'user' || previousMessage.role === 'task')
          && !hasFollowUpTrigger && !showTimeSeparator && '-mt-5')}
        data-chat-message-index={index}
        data-chat-message-row
        data-client-submission-id={msg.clientSubmissionId}
        data-transcript-entry-id={msg.transcriptEntryId}
        data-message-render-key={msg.renderKey}
      >
        {hasFollowUpTrigger ? <span id={`chat-message-${index - 1}`} className="block h-0 scroll-mt-4" aria-hidden /> : null}
        {showTimeSeparator && rowTimestamp ? (
          <div className="mb-8 flex justify-center" data-chat-time-separator>
            <time
              suppressHydrationWarning
              className="rounded-md px-2 py-1 text-xs tabular-nums text-fg-disabled"
              dateTime={new Date(rowTimestamp).toISOString()}
            >
              {formatChatTimeSeparator(rowTimestamp, now, language)}
            </time>
          </div>
        ) : null}
        {msg.role === 'task' && msg.taskTrigger ? <TaskTriggerCard trigger={msg.taskTrigger} />
          : msg.role === 'task' && msg.asyncHandleTrigger ? <AsyncHandleTriggerCard trigger={msg.asyncHandleTrigger} />
          : <ConnectedMessageBubble
          message={msg}
          personal={personal}
          followUpTrigger={followUpTrigger}
          followUpAsyncHandleTrigger={followUpAsyncHandleTrigger}
          authToken={authToken}
          conversationId={conversationId}
          externalAgentId={externalAgentId}
          workspaceConversationId={workspaceConversationId}
          projectId={projectId}
          isStreaming={isStreamRow}
          progress={isStreamRow && !recovering ? progress : null}
          reasoningLevel={reasoningLevel}
          messageIndex={index}
          onDeleteRound={msg.pendingSteer || msg.clarificationChoice || !canMutateRow ? undefined : onDeleteRound}
          onRetryUserMessageRound={canMutateRow ? onRetryUserMessageRound : undefined}
          userMessageCanRetry={Boolean(onRetryUserMessageRound) && canMutateRow && isLastUserRow && !msg.clarificationChoice}
          // Streaming is only relevant to the active user round. Passing this
          // session-wide flag to every historical row defeats MessageBubble's memo.
          deleteRoundDisabled={Boolean(deleteRoundDisabled && isLastUserRow)}
          onSaveAssistantAsNote={onSaveAssistantAsNote}
          allowSaveToSpace={allowSaveToSpace}
          onSaveAssistantToSourceNote={onSaveAssistantToSourceNote}
          onExtractAssistantTask={onExtractAssistantTask}
          onForkAssistantTurn={onForkAssistantTurn}
          // The bubble hides live actions and reserves their eventual height.
          suppressAssistantActions={hideAssistantActions}
          onEditUserMessage={onEditUserMessage}
          userMessageCanEdit={canEditInPlace}
          onForkEditUserMessage={forkEditEligible ? onForkEditUserMessage : undefined}
          forkEditPreviousTurnId={forkEditEligible ? forkEditPreviousTurnId : null}
          isEditing={Boolean(editingUserTurnId && turnTarget && turnTarget === editingUserTurnId)}
          isStoppingForEdit={Boolean(stoppingForEditTurnId && turnTarget && turnTarget === stoppingForEditTurnId)}
          responseFeedbackEnabled={responseFeedbackEnabled}
          showAssistantWorkLog={showAssistantWorkLog}
          onReplyMessage={onReplyMessage}
          onJumpToMessage={onJumpToMessage}
          highlighted={Boolean(
            highlightedMessageId
            && (msg.transcriptEntryId === highlightedMessageId || msg.clientMessageId === highlightedMessageId),
          )}
        />}
      </div>
    );
  };
  const footer = (
    <div className={cn(virtualized ? 'pt-8' : 'contents')}>
      {recovering ? <RunRecoveryStatus progress={progress} /> : null}
      {!running && runError && currentOutcome?.status !== 'failed'
        ? <AgentRunErrorBanner errorText={runError} onRetry={retry} conversationId={conversationId} projectId={projectId} /> : null}
      {trailingContent}
      {/* Reduced-motion duration overrides must not animate the spacer's height. */}
      {replySpaceRef && <div ref={replySpaceRef} className={cn(!virtualized && '-mt-8', 'shrink-0 transition-none')}
        style={{ height: 0 }} aria-hidden data-chat-reply-space />}
    </div>
  );
  return (
    <ImageLightboxProvider interactive closeLabel={m.chat.attachmentPreviewClose}>
    <ChatActionTooltipProvider>
    <RunFeedbackContext value={feedback}>
    <InlinePreviewSchedulerProvider>
      <div ref={registerListContentRef} className={cn('w-full min-w-0 pb-8', !virtualized && 'flex flex-col gap-8')}
        data-chat-virtualized={virtualized || undefined}>
        {virtualized && scrollRef ? <VirtualMessageRows rows={rows} scrollRef={scrollRef}
          initialHeights={transitionHeights}
          renderRow={renderRow} footer={footer} /> : <>{rows.map(renderRow)}{footer}</>}
      </div>
    </InlinePreviewSchedulerProvider>
    </RunFeedbackContext>
    </ChatActionTooltipProvider>
    </ImageLightboxProvider>
  );
});
