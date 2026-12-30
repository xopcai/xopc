import { renderUserTurnDocument } from '@xopcai/gateway-contract';
import { ChevronDown, ChevronUp, Clock, CornerUpLeft } from 'lucide-react';
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';

import { AttachmentPreviewDialog } from '@/features/chat/attachments/attachment-preview-dialog';
import { AttachmentRenderer } from '@/features/chat/attachments/attachment-renderer';
import { getActivityTiming } from '@/features/chat/messages/activity-timing';
import { getAssistantCopyMarkdown } from '@/features/chat/messages/assistant-copy-utils';
import {
  AssistantMessageActions,
  assistantActionRowHeight,
} from '@/features/chat/messages/assistant-message-actions';
import { summarizeToolActivity } from '@/features/chat/messages/assistant-activity-groups';
import { imageBlockToMessageAttachment } from '@/features/chat/messages/assistant-message-images';
import { useAssistantProcessDisclosure } from '@/features/chat/messages/assistant-process-disclosure';
import { getPublicToolExecutionTitle } from '@/features/chat/messages/tool-friendly-title';
import {
  AssistantSpaceDeliverables,
  ClarificationChoiceSummary,
} from '@/features/chat/messages/assistant-space-deliverables';
import { AssistantStepsBlock } from '@/features/chat/messages/assistant-steps-block';
import { AssistantTurnTasks } from '@/features/chat/messages/assistant-turn-tasks';
import { buildAssistantTurnViewModel } from '@/features/chat/messages/assistant-turn-view-model';
import { assistantVisibleMessage } from '@/features/chat/messages/assistant-visible-message';
import { BrowserActivityCard } from '@/features/chat/messages/browser-activity-card';
import { CloudEndpointTurnCards } from '@/features/chat/messages/cloud-endpoint-turn-cards';
import { ChunkedContent } from '@/features/chat/messages/message-content-renderer';
import {
  extractMemoryReceiptsFromBlocks,
  MemoryReceiptPills,
} from '@/features/memory-v2/memory-receipt-pills';
import { MessageContextAttachments } from '@/features/chat/messages/message-context-attachments';
import { shouldShowAssistantWorkLog } from '@/features/chat/messages/message-row-visibility';
import type {
  ImageContent,
  Message,
  MessageAttachment,
  ProgressState,
  ReasoningLevel,
  TextContent,
} from '@/features/chat/messages/messages.types';
import { ProactiveProvenanceTail } from '@/features/chat/messages/proactive-provenance-tail';
import { usesConversationText } from '@/features/chat/messages/assistant-text-surface';
import { MessageReplyQuote } from '@/features/chat/reply/message-reply-quote';
import { VoiceCallSummaryCard } from '@/features/voice/realtime/voice-call-summary-card';
import { buildReplyTargetFromMessage } from '@/features/chat/reply/message-reply-utils';
import { useSwipeToReply } from '@/features/chat/reply/use-swipe-to-reply';
import { AsyncHandleTriggerCard } from '@/features/chat/messages/async-handle-trigger-card';
import { TaskTriggerCard } from '@/features/chat/messages/task-trigger-card';
import { useMessageStepLabels } from '@/features/chat/messages/use-message-step-labels';
import {
  UserMessageDeleteDialog,
  UserMessageDeliveryAndActions,
} from '@/features/chat/messages/user-message-footer';
import { extractUserMessagePlainText } from '@/features/chat/messages/user-message-plain-text';
import {
  AutomationRunLinkContext,
  automationRunBindings,
} from '@/features/chat/product-delivery/automation-run-link-context';
import { useChatSessionStore } from '@/features/chat/session/chat-session-store';
import { noteDetailHref } from '@/features/notes/note-detail-route';
import { messages } from '@/i18n/messages';
import { cn } from '@/lib/cn';
import { useAmbientAnimationActive } from '@/lib/use-ambient-animation-active';
import { useLocaleStore } from '@/stores/locale-store';

/** Isolated so ordinary message bubbles do not subscribe to React Router location updates. */
function MessageBubbleContextAttachments({
  refs,
  language,
  chatLabels,
}: {
  refs: NonNullable<Message['contextRefs']>;
  language: string;
  chatLabels: ReturnType<typeof messages>['chat'];
}) {
  const navigate = useNavigate();
  const location = useLocation();
  const returnTo = `${location.pathname}${location.search}`;
  return (
    <MessageContextAttachments
      refs={refs}
      groupLabel={chatLabels.commandPalette.contextLabel}
      noteLabel={chatLabels.commandPalette.notesSection}
      fileLabel={chatLabels.atMention.files}
      folderLabel={chatLabels.atMention.folders}
      sessionLabel={chatLabels.atMention.chats}
      browserTabLabel={chatLabels.atMention.browserTabs}
      mcpResourceLabel={chatLabels.atMention.mcpResources}
      taskLabel={language === 'zh' ? '任务' : 'Task'}
      truncatedLabel={chatLabels.commandPalette.contextTruncated}
      showMoreLabel={chatLabels.contextReferencesMore}
      showLessLabel={chatLabels.contextReferencesLess}
      onOpen={(ref) =>
        ref.kind === 'task'
          ? navigate(`/tasks/${encodeURIComponent(ref.sourceId)}`)
          : navigate(noteDetailHref(returnTo, ref.sourceId))
      }
    />
  );
}

export const MessageBubble = memo(function MessageBubble({
  message: rawMessage,
  personal = false,
  followUpTrigger,
  followUpAsyncHandleTrigger,
  authToken,
  conversationId,
  externalAgentId,
  workspaceConversationId,
  projectId,
  isStreaming,
  progress,
  reasoningLevel = 'on',
  messageIndex,
  onDeleteRound,
  onRetryUserMessageRound,
  userMessageCanRetry = false,
  deleteRoundDisabled = false,
  onSaveAssistantAsNote,
  allowSaveToSpace = true,
  onSaveAssistantToSourceNote,
  onExtractAssistantTask,
  onForkAssistantTurn,
  readonly = false,
  density = 'normal',
  suppressAssistantActions = false,
  onEditUserMessage,
  userMessageCanEdit = true,
  onForkEditUserMessage,
  forkEditPreviousTurnId = null,
  isEditing = false,
  isStoppingForEdit = false,
  responseFeedbackEnabled = true,
  showAssistantWorkLog = true,
  onReplyMessage,
  onJumpToMessage,
  highlighted = false,
}: {
  message: Message;
  personal?: boolean;
  followUpTrigger?: NonNullable<Message['taskTrigger']>;
  followUpAsyncHandleTrigger?: NonNullable<Message['asyncHandleTrigger']>;
  authToken?: string;
  conversationId?: string | null;
  externalAgentId?: string;
  workspaceConversationId?: string | null;
  projectId?: string | null;
  isStreaming: boolean;
  progress: ProgressState | null;
  reasoningLevel?: ReasoningLevel;
  /** Index of this message in the messages array (needed for delete). */
  messageIndex?: number;
  /** Delete this user message and the following assistant response. */
  onDeleteRound?: (messageIndex: number) => void;
  /** Remove this user turn and send the same text again (only for the latest user message). */
  onRetryUserMessageRound?: (messageIndex: number) => void;
  /** True when this row is the most recent user message in the thread (retry allowed). */
  userMessageCanRetry?: boolean;
  /** When true, omit delete control (e.g. while sending or streaming). */
  deleteRoundDisabled?: boolean;
  /** Create a new Note from this assistant reply. */
  onSaveAssistantAsNote?: (content: string) => Promise<{ id: string; href: string } | void> | void;
  /** Whether this message list supports saving assistant replies to Space. */
  allowSaveToSpace?: boolean;
  /** Append this assistant reply back to the source Note for note-bound chat threads. */
  onSaveAssistantToSourceNote?: (content: string) => Promise<void> | void;
  /** Create a task Note from this assistant reply for note-bound chat threads. */
  onExtractAssistantTask?: (content: string) => Promise<void> | void;
  /** Create a new conversation containing history through this assistant turn. */
  onForkAssistantTurn?: (turnId: string) => Promise<void> | void;
  readonly?: boolean;
  density?: 'normal' | 'compact';
  /** Hide assistant footer actions while the session is receiving live run updates. */
  suppressAssistantActions?: boolean;
  onEditUserMessage?: (message: Message, messageIndex: number) => void;
  userMessageCanEdit?: boolean;
  onForkEditUserMessage?: (message: Message, previousTurnId: string | null) => Promise<void> | void;
  forkEditPreviousTurnId?: string | null;
  isEditing?: boolean;
  isStoppingForEdit?: boolean;
  responseFeedbackEnabled?: boolean;
  showAssistantWorkLog?: boolean;
  onReplyMessage?: (message: Message) => void;
  onJumpToMessage?: (messageId: string) => void;
  highlighted?: boolean;
}) {
  const message = useMemo(() => assistantVisibleMessage(rawMessage, {
    hideSilentReply: usesConversationText(rawMessage, personal),
    streaming: isStreaming,
  }), [rawMessage, personal, isStreaming]);
  const language = useLocaleStore((s) => s.language);
  const m = messages(language);
  const isUser = message.role === 'user';
  const isAssistant = message.role === 'assistant';
  // Keep the class stable if transport acceptance clears deliveryStatus mid-animation.
  const animateUserEntry = useRef(isUser && message.deliveryStatus === 'sending').current;
  const isUserMessageFailed = isUser && message.deliveryStatus === 'failed';
  const roleLabel = isUser ? m.chat.you : isAssistant ? m.chat.assistant : m.chat.tool;

  const { toolLabels, stepLabels, clusterLabels, cardLabels } = useMessageStepLabels(m.chat, isAssistant);

  const reasoningHidden = reasoningLevel === 'off';
  const assistantTurnView = useMemo(
    () =>
      isAssistant
        ? buildAssistantTurnViewModel({ message, isStreaming, reasoningLevel, personal })
        : null,
    [isAssistant, isStreaming, message, reasoningLevel, personal],
  );
  const [visibleSegmentId, setVisibleSegmentId] = useState<string>();
  const isConversationStreaming = isStreaming && isAssistant && usesConversationText(message, personal);
  const currentText = isConversationStreaming
    ? assistantTurnView?.answerContent.findLast((block): block is TextContent =>
      block.type === 'text' && Boolean(block.segmentId && !block.hydrated && block.text.trim()))
    : undefined;
  // Keep previously displayed text in place while a tool runs and the next reply starts.
  const retainedText = isConversationStreaming && !assistantTurnView?.answer.started && visibleSegmentId
    ? message.content.findLast((block) => block.type === 'text' && block.segmentId === visibleSegmentId)
    : undefined;
  const nextVisibleSegmentId = currentText?.segmentId ?? (retainedText ? visibleSegmentId : undefined);
  if (nextVisibleSegmentId !== visibleSegmentId) setVisibleSegmentId(nextVisibleSegmentId);

  /** Images use AttachmentRenderer rather than rendering inline in the text column. */
  const displayForFlow = useMemo(() => {
    if (!assistantTurnView) return (message.content ?? []).filter((block) => block.type !== 'image');
    const answerContent = retainedText ? [retainedText] : assistantTurnView.answerContent;
    if (personal) return answerContent;
    if (!reasoningHidden && showAssistantWorkLog) return (message.content ?? []).filter((block) => block.type !== 'image');
    const answer = new Set(answerContent);
    return (message.content ?? []).filter((block) => answer.has(block) || (block.type === 'tool_use'
      && (block.status === 'error' || block.activity?.status === 'failed')));
  }, [assistantTurnView, message.content, personal, reasoningHidden, retainedText, showAssistantWorkLog]);

  const attachmentsForBubble = useMemo(() => {
    if (assistantTurnView) return assistantTurnView.attachments;
    return message.attachments;
  }, [assistantTurnView, message.attachments]);

  const processEnabled = isAssistant && !personal && !reasoningHidden && showAssistantWorkLog;
  const processSummaryText = useMemo(() => {
    if (!processEnabled || !assistantTurnView || !stepLabels || !clusterLabels) return null;
    const tools = assistantTurnView.workLog.items.filter(
      (item): item is Extract<typeof item, { type: 'tool_use' }> => item.type === 'tool_use',
    );
    if (tools.length === 0) {
      return assistantTurnView.workLog.items.some((item) => item.type === 'thinking')
        ? stepLabels.thoughts
        : null;
    }
    const friendly = {
      searchedWeb: stepLabels.searchedWeb,
      searchedMemory: stepLabels.searchedMemory,
      searchedCode: stepLabels.searchedCode,
      searched: stepLabels.searched,
      readFile: stepLabels.readFile,
      runCommand: stepLabels.runCommand,
      listDirectory: stepLabels.listDirectory,
      writeFile: stepLabels.writeFile,
      editFile: stepLabels.editFile,
      openUrl: stepLabels.openUrl,
      fetchUrl: stepLabels.fetchUrl,
      unknownTool: stepLabels.unknownTool,
    };
    return summarizeToolActivity(
      tools,
      (tool) => getPublicToolExecutionTitle(tool, 'completed', stepLabels.toolActivity, friendly, clusterLabels.ing),
      {
        repeated: m.chat.activityRepeated,
        more: m.chat.activityMore,
        failed: m.chat.activityFailed,
        separator: language === 'zh' ? '、' : ', ',
      },
    ) || null;
  }, [processEnabled, assistantTurnView, stepLabels, clusterLabels, m.chat.activityRepeated, m.chat.activityMore, m.chat.activityFailed, language]);
  const processDisclosure = useAssistantProcessDisclosure({
    message,
    isStreaming,
    enabled: processEnabled,
    items: assistantTurnView?.workLog.items ?? [],
    durationMs: message.completedAt != null ? assistantTurnView?.workLog.durationMs : undefined,
    summaryText: processSummaryText,
  });
  const processItems = useMemo(
    () => (processEnabled ? new Set(assistantTurnView?.workLog.items) : undefined),
    [processEnabled, assistantTurnView],
  );
  const detachedContextRefs = useMemo(() => {
    if (!isUser || !message.contextRefs?.length) return undefined;
    const inlineIds = new Set(message.userTurnDocument?.parts.flatMap(
      (part) => (part.type === 'context_ref' ? [part.refId] : []),
    ) ?? []);
    return message.contextRefs.filter((ref) => !ref.refId || !inlineIds.has(ref.refId));
  }, [isUser, message.contextRefs, message.userTurnDocument]);

  const hasAssistantActivity = Boolean(assistantTurnView?.workLog.active || assistantTurnView?.workLog.items.length);
  const assistantAnswerStarted = Boolean(assistantTurnView?.answer.started);
  const progressForMeta =
    reasoningHidden || (isAssistant && (hasAssistantActivity || assistantAnswerStarted))
      ? null
      : progress;

  const streamingThinking = reasoningHidden
    ? false
    : Boolean(message.content?.some((b) => b.type === 'thinking' && b.streaming));
  const showStreamingCursor = isAssistant
    ? Boolean(assistantTurnView?.answer.showStreamingCursor)
    : isStreaming;
  const showPersonalThinkingBubble = personal && isAssistant && isStreaming
    && !assistantTurnView?.answer.started && !retainedText && !attachmentsForBubble?.length;

  const showPendingThinking = isStreaming && !streamingThinking
    && (!isAssistant || (!hasAssistantActivity && !assistantAnswerStarted));
  const showMeta = Boolean(progressForMeta?.message) || showPendingThinking;

  const assistantActionsVisible = isAssistant && !readonly && !isStreaming && !suppressAssistantActions;
  const reserveAssistantActions = isAssistant && isStreaming && !readonly && !suppressAssistantActions
    && assistantAnswerStarted;
  const copyMarkdown = useMemo(
    () => (assistantActionsVisible ? getAssistantCopyMarkdown(message.content ?? []) : ''),
    [assistantActionsVisible, message.content],
  );
  const userCopyText = useMemo(() => {
    if (!isUser) return '';
    if (message.userTurnDocument) {
      const refs = new Map(message.contextRefs?.flatMap((ref) => (ref.refId ? [[ref.refId, ref.title] as const] : [])) ?? []);
      return renderUserTurnDocument(message.userTurnDocument, (refId) => refs.get(refId));
    }
    return extractUserMessagePlainText(message.content);
  }, [isUser, message.content, message.contextRefs, message.userTurnDocument]);

  const [savedSpaceItem, setSavedSpaceItem] = useState<{ keys: Set<string>; id: string }>();
  const [savedNoteLink, setSavedNoteLink] = useState<{ keys: Set<string>; id: string; href: string }>();
  const spaceReference = isAssistant && allowSaveToSpace
    ? (message.transcriptEntryId
      ? { entryId: message.transcriptEntryId }
      : message.turnId && !message.taskResultDelivery
        ? { turnId: message.turnId }
        : null)
    : null;
  const spaceReferenceKey = spaceReference?.entryId ?? spaceReference?.turnId;
  const messageIdentityKeys = useMemo(() => {
    const keys: string[] = [];
    if (message.transcriptEntryId) keys.push(`entry:${message.transcriptEntryId}`);
    if (message.turnId) keys.push(`turn:${message.turnId}`);
    if (message.renderKey) keys.push(`render:${message.renderKey}`);
    if (keys.length === 0) keys.push(`slot:${messageIndex ?? 0}:${message.timestamp ?? 0}`);
    return keys;
  }, [message.renderKey, message.timestamp, message.transcriptEntryId, message.turnId, messageIndex]);
  const spaceId = (
    savedSpaceItem && messageIdentityKeys.some((key) => savedSpaceItem.keys.has(key))
      ? savedSpaceItem.id
      : undefined
  ) ?? message.savedSpaceItemId;
  const savedNoteHref = savedNoteLink && messageIdentityKeys.some((key) => savedNoteLink.keys.has(key))
    ? savedNoteLink.href
    : undefined;
  const handleSavedToSpace = useCallback((_entryKey: string, id: string) => {
    setSavedSpaceItem({ keys: new Set(messageIdentityKeys), id });
  }, [messageIdentityKeys]);
  const handleSaveAssistantAsNoteWithReceipt = useMemo(() => {
    if (!onSaveAssistantAsNote) return undefined;
    return async (content: string) => {
      const result = await onSaveAssistantAsNote(content);
      if (result && typeof result === 'object' && typeof result.href === 'string' && result.href) {
        setSavedNoteLink({ keys: new Set(messageIdentityKeys), id: result.id, href: result.href });
      }
      return result;
    };
  }, [messageIdentityKeys, onSaveAssistantAsNote]);

  const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false);
  const [inlineImagePreview, setInlineImagePreview] = useState<MessageAttachment | null>(null);
  const [userMessageExpanded, setUserMessageExpanded] = useState(false);
  const [userMessageCanExpand, setUserMessageCanExpand] = useState(false);
  const userMessageContentRef = useRef<HTMLDivElement | null>(null);

  const openInlineImagePreview = useCallback((block: ImageContent, index: number) => {
    const att = imageBlockToMessageAttachment(block, index);
    if (att) {
      setInlineImagePreview(att);
    }
  }, []);

  const inlinePreviewImages = useMemo(() => {
    if (inlineImagePreview === null) return [];
    return (message.content ?? []).flatMap((block, index) => {
      if (block.type !== 'image') return [];
      const image = imageBlockToMessageAttachment(block, index);
      return image ? [image] : [];
    });
  }, [inlineImagePreview, message.content]);

  const completeProgressiveRender = useCallback(() => {
    if (!conversationId || !message.renderKey) return;
    useChatSessionStore.getState().completeProgressiveRender(conversationId, message.renderKey);
  }, [message.renderKey, conversationId]);

  const openDeleteConfirm = useCallback(() => {
    if (messageIndex == null || !onDeleteRound) return;
    setDeleteConfirmOpen(true);
  }, [messageIndex, onDeleteRound]);

  const confirmDeleteRound = useCallback(() => {
    if (messageIndex == null || !onDeleteRound) return;
    onDeleteRound(messageIndex);
    setDeleteConfirmOpen(false);
  }, [messageIndex, onDeleteRound]);

  const cancelDeleteRound = useCallback(() => {
    setDeleteConfirmOpen(false);
  }, []);

  const userMaxCollapsedLines = message.scheduledFollowUp ? 3 : 10;

  useLayoutEffect(() => {
    if (!isUser) return;
    const el = userMessageContentRef.current;
    if (!el) return;

    const lineBreaks = userCopyText.includes('\n') ? userCopyText.split('\n').length - 1 : 0;
    const alwaysMeasure = userMaxCollapsedLines <= 3;
    const mightOverflow = alwaysMeasure || userCopyText.length >= 120 || lineBreaks >= 6;
    if (!mightOverflow) {
      setUserMessageCanExpand(false);
      return;
    }

    const measure = () => {
      const style = window.getComputedStyle(el);
      const lineHeightRaw = Number.parseFloat(style.lineHeight);
      const fontSize = Number.parseFloat(style.fontSize) || 14;
      const lineHeight = Number.isFinite(lineHeightRaw) ? lineHeightRaw : fontSize * 1.625;
      setUserMessageCanExpand(el.scrollHeight > lineHeight * userMaxCollapsedLines + 1);
    };

    // Reserve the disclosure before the first paint for long submissions.
    // Observe medium-length text too, since it can wrap past the limit in a narrow pane.
    if (
      alwaysMeasure
      || userCopyText.length >= 240
      || lineBreaks >= userMaxCollapsedLines
      || typeof ResizeObserver === 'undefined'
    ) {
      measure();
    }
    if (typeof ResizeObserver === 'undefined') return;
    const resizeObserver = new ResizeObserver(measure);
    resizeObserver.observe(el);
    return () => resizeObserver.disconnect();
  }, [isUser, displayForFlow, userCopyText, userMaxCollapsedLines]);

  useLayoutEffect(() => {
    if (isUser) setUserMessageExpanded(false);
  }, [isUser, userCopyText]);

  const assistantStepsBlock = assistantTurnView
    && toolLabels && stepLabels && clusterLabels && cardLabels
    && shouldShowAssistantWorkLog(assistantTurnView, showAssistantWorkLog)
    && (assistantTurnView.workLog.active || assistantTurnView.workLog.items.length > 0)
    ? (
        <AssistantStepsBlock
          workLog={assistantTurnView.workLog}
          pendingStatus={message.pendingResponseStatus}
          toolLabels={toolLabels}
          stepLabels={stepLabels}
          clusterLabels={clusterLabels}
          cardLabels={cardLabels}
          conversationId={conversationId}
          simplified={!personal}
          personal={personal}
          surfacesOnly={!personal}
          answerStarted={assistantTurnView.answer.started}
        />
      )
    : null;

  const runBindings = useMemo(
    () => automationRunBindings(assistantTurnView?.deliveries ?? []),
    [assistantTurnView?.deliveries],
  );
  const browserActivityCard = assistantTurnView && (assistantTurnView.browserActivity || (isStreaming && message.turnId)) ? (
    <BrowserActivityCard activity={assistantTurnView.browserActivity} authToken={authToken} conversationId={conversationId}
      streaming={isStreaming} readonly={readonly} runId={message.turnId} />
  ) : null;

  const swipeContainerRef = useRef<HTMLElement | null>(null);
  const swipeContentRef = useRef<HTMLDivElement | null>(null);
  const swipeBadgeRef = useRef<HTMLDivElement | null>(null);
  const thinkingBubbleRef = useRef<HTMLDivElement | null>(null);
  const thinkingAmbientActive = useAmbientAnimationActive(thinkingBubbleRef, {
    enabled: showPersonalThinkingBubble,
  });
  const wasPersonalThinkingRef = useRef(false);
  const [unfurlFromThinking, setUnfurlFromThinking] = useState(false);

  useEffect(() => {
    if (showPersonalThinkingBubble) {
      wasPersonalThinkingRef.current = true;
      setUnfurlFromThinking(false);
      return;
    }
    if (wasPersonalThinkingRef.current && (displayForFlow?.length ?? 0) > 0) {
      wasPersonalThinkingRef.current = false;
      setUnfurlFromThinking(true);
    }
  }, [displayForFlow?.length, showPersonalThinkingBubble]);

  useEffect(() => {
    if (!unfurlFromThinking) return;
    const timer = window.setTimeout(() => setUnfurlFromThinking(false), 320);
    return () => window.clearTimeout(timer);
  }, [unfurlFromThinking]);
  const canReplyToThisMessage = Boolean(
    onReplyMessage
    && !readonly
    && !isStreaming
    && (isUser || isAssistant)
    && buildReplyTargetFromMessage(rawMessage) !== null,
  );
  const handleReplyTrigger = useCallback(() => {
    if (!canReplyToThisMessage) return;
    onReplyMessage?.(rawMessage);
  }, [canReplyToThisMessage, onReplyMessage, rawMessage]);
  useSwipeToReply({
    enabled: canReplyToThisMessage,
    onReply: handleReplyTrigger,
    containerRef: swipeContainerRef,
    contentRef: swipeContentRef,
    badgeRef: swipeBadgeRef,
  });

  return (
    <AutomationRunLinkContext.Provider value={runBindings}>
      <article
        ref={swipeContainerRef}
        className={cn(
          'group/msg relative flex w-full min-w-0 touch-pan-y',
          isUser ? 'justify-end' : 'justify-start',
          isAssistant && '@container/assistant-message',
          message.clarificationChoice && 'flex-col items-end gap-3',
          animateUserEntry && 'xopc-chat-user-message-enter',
          highlighted && 'xopc-chat-message-jump-highlight',
        )}
      >
        {canReplyToThisMessage ? (
          <div ref={swipeBadgeRef} className="xopc-swipe-reply-badge" aria-hidden="true">
            <CornerUpLeft className="size-4" strokeWidth={2} />
          </div>
        ) : null}

        {message.clarificationChoice ? (
          <ClarificationChoiceSummary
            choiceData={message.clarificationChoice}
            language={language}
          />
        ) : null}

        <div
          ref={swipeContentRef}
          className={cn(
            'min-w-0',
            isUser
              ? 'flex w-full max-w-[min(78%,var(--max-width-chat-user))] flex-col items-end'
              : 'w-full max-w-[var(--max-width-chat-reading)]',
            readonly && 'max-w-full',
            (reserveAssistantActions || copyMarkdown || canReplyToThisMessage)
              && 'relative @min-[42rem]/assistant-message:min-h-9 @min-[42rem]/assistant-message:pe-40',
          )}
        >
          <span className="sr-only">{roleLabel}</span>

          {followUpTrigger ? <TaskTriggerCard trigger={followUpTrigger} /> : null}
          {followUpAsyncHandleTrigger ? <AsyncHandleTriggerCard trigger={followUpAsyncHandleTrigger} /> : null}

          {isUser && showMeta ? (
            <div className="mb-2 flex w-full min-w-0 flex-wrap items-center justify-end gap-x-2 gap-y-0.5 text-xs">
              {progressForMeta?.message && !hasAssistantActivity ? (
                <span className="text-fg-subtle" title={progressForMeta.detail ?? ''}>
                  {progressForMeta.message}
                </span>
              ) : null}
              {showPendingThinking && !progressForMeta?.message ? (
                <span className="text-fg-subtle">{m.chat.thinkingLabel}</span>
              ) : null}
            </div>
          ) : null}

          {!isUser && showMeta && !showPersonalThinkingBubble ? (
            <div className="mb-2 flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-xs text-fg-disabled">
              {progressForMeta?.message && !hasAssistantActivity ? (
                <span className="text-fg-subtle" title={progressForMeta.detail ?? ''}>
                  {progressForMeta.message}
                </span>
              ) : null}
              {showPendingThinking && !progressForMeta?.message ? (
                <span className="text-fg-subtle">{m.chat.thinkingLabel}</span>
              ) : null}
            </div>
          ) : null}

          {isUser && message.scheduledFollowUp ? (
            <div
              data-scheduled-task-header
              className="mb-1 flex max-w-full items-center justify-end gap-1.5 text-xs text-fg-subtle"
            >
              <Clock className="size-3 shrink-0" aria-hidden />
              <span className="truncate">
                {message.scheduledFollowUp.mode === 'watch'
                  ? (language === 'zh' ? '由定时跟进派发' : 'Sent by scheduled watch')
                  : (language === 'zh' ? '由定时任务发送' : 'Sent by scheduled task')}
                {message.scheduledFollowUp.label ? ` · ${message.scheduledFollowUp.label}` : ''}
                {message.scheduledFollowUp.roundNumber
                  ? (language === 'zh'
                    ? ` · 第 ${message.scheduledFollowUp.roundNumber} 轮`
                    : ` · #${message.scheduledFollowUp.roundNumber}`)
                  : ''}
              </span>
            </div>
          ) : null}

          <div
            dir={isUser ? 'auto' : undefined}
            className={cn(
              'min-w-0 text-fg',
              isUser && 'chat-user-message',
              density === 'compact'
                ? 'text-sm leading-relaxed'
                : isUser
                  ? 'text-[0.9375rem] leading-[1.6667]'
                  : 'text-base leading-[1.6875]',
              isUser
                && 'w-fit max-w-full rounded-2xl bg-surface-hover/80 px-4 py-3 text-left dark:bg-surface-hover/50',
              isUser && message.pendingSteer && 'border border-dashed border-accent/45 bg-accent-soft/25 dark:bg-accent-soft/20',
              isUser && isEditing && 'ring-1.5 ring-accent/55 bg-accent-soft/30 dark:bg-accent-soft/25',
              isUser && personal && 'relative mt-2 pt-[18px]',
              showPersonalThinkingBubble && 'bg-transparent p-0',
            )}
          >
            {isUser && personal && !isUserMessageFailed && message.agentReaction ? (
              <span
                role="img"
                aria-label={`${message.agentReaction.actorName} ${message.agentReaction.emoji}`}
                className="pointer-events-none absolute -left-1 -top-[7px] grid h-[25px] w-[33px] select-none place-items-center rounded-full border border-edge bg-surface-panel text-[15px] leading-none"
              >
                {message.agentReaction.emoji}
              </span>
            ) : null}

            <div data-user-bubble-content={isUser ? '' : undefined} className="flex min-w-0 flex-col gap-2">
              {isUser && message.replyTo ? (
                <MessageReplyQuote
                  replyTo={message.replyTo}
                  chatLabels={m.chat}
                  onJump={onJumpToMessage}
                />
              ) : null}

              {showPersonalThinkingBubble ? (
                <div
                  ref={thinkingBubbleRef}
                  data-ambient-paused={!thinkingAmbientActive ? 'true' : undefined}
                  className="xopc-personal-thinking"
                  role="status"
                  aria-label={m.chat.thinkingLabel}
                >
                  <span className="xopc-personal-thinking-dots" aria-hidden="true"><i /><i /><i /></span>
                </div>
              ) : null}

              {personal ? assistantStepsBlock : null}

              {isAssistant ? (
                <MemoryReceiptPills
                  receipts={extractMemoryReceiptsFromBlocks(message.content)}
                  zh={language === 'zh'}
                />
              ) : null}

              {isAssistant && message.voiceCallSummary ? (
                <VoiceCallSummaryCard
                  summary={message.voiceCallSummary}
                  language={language === 'zh' ? 'zh' : 'en'}
                />
              ) : (displayForFlow?.length ?? 0) > 0 ? (
                <>
                  <div
                    ref={isUser ? userMessageContentRef : processDisclosure.contentRef}
                    data-chat-find-text
                    className={cn(
                      'relative min-w-0',
                      'flex flex-col gap-3',
                      isUser && !userMessageExpanded && 'overflow-hidden',
                      unfurlFromThinking && 'xopc-reply-unfurl',
                    )}
                    style={isUser && !userMessageExpanded ? { maxHeight: `calc(${userMaxCollapsedLines}lh)` } : undefined}
                  >
                    {processDisclosure.summary}
                    <ChunkedContent
                      taskRunId={message.taskResultDelivery?.taskRunId}
                      content={displayForFlow}
                      isUser={isUser}
                      isAssistantMessageStreaming={isAssistant && isStreaming}
                      imagePreviewLabel={m.chat.attachmentPreviewImage}
                      onImagePreview={openInlineImagePreview}
                      conversationId={conversationId}
                      externalAgentId={externalAgentId}
                      workspaceConversationId={workspaceConversationId}
                      projectId={projectId}
                      progressiveRender={Boolean(message.progressiveRender)}
                      onProgressiveRenderComplete={completeProgressiveRender}
                      userTurnDocument={message.userTurnDocument}
                      contextRefs={message.contextRefs}
                      responseRunId={isAssistant ? message.turnId : undefined}
                      immediateFirstCommit
                      processItems={processItems}
                      processCollapsed={processDisclosure.collapsed}
                      renderActivity={!personal && assistantTurnView && toolLabels && stepLabels && clusterLabels && cardLabels ? (blocks, isTail) => {
                        const active = isStreaming && (isTail || blocks.some((block) => block.type === 'tool_use'
                          && block.status === 'running'));
                        const timing = getActivityTiming(blocks);
                        return (
                          <AssistantStepsBlock
                            workLog={{
                              items: blocks,
                              active,
                              status: active
                                ? 'running'
                                : blocks.some((block) => block.type === 'tool_use' && (block.status === 'error'
                                  || block.activity?.status === 'failed'))
                                  ? 'failed'
                                  : 'completed',
                              compact: false,
                              expandedByDefault: reasoningLevel === 'stream' && active,
                              startedAt: timing.startedAt,
                              durationMs: timing.durationMs,
                            }}
                            toolLabels={toolLabels}
                            stepLabels={stepLabels}
                            clusterLabels={clusterLabels}
                            cardLabels={cardLabels}
                            conversationId={conversationId}
                            simplified={false}
                            showThinking
                            renderSurfaces={false}
                            flatInsideProcess={processDisclosure.visible}
                          />
                        );
                      } : undefined}
                    />
                    {showStreamingCursor ? (
                      <span
                        aria-hidden
                        data-chat-streaming-cursor
                        className="pointer-events-none absolute start-0 top-full mt-1 h-3 w-0.5 bg-accent opacity-60"
                      />
                    ) : null}
                  </div>
                  {isUser && userMessageCanExpand ? (
                    <button
                      type="button"
                      className="inline-flex w-fit items-center gap-1 rounded-md px-1.5 py-1 text-xs font-medium text-accent transition-colors hover:bg-accent/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent"
                      onClick={() => setUserMessageExpanded((expanded) => !expanded)}
                      aria-expanded={userMessageExpanded}
                    >
                      {userMessageExpanded ? (
                        <ChevronUp className="size-3.5" strokeWidth={1.75} aria-hidden />
                      ) : (
                        <ChevronDown className="size-3.5" strokeWidth={1.75} aria-hidden />
                      )}
                      <span>{userMessageExpanded ? m.chat.userMessageCollapse : m.chat.userMessageExpand}</span>
                    </button>
                  ) : null}
                </>
              ) : null}

              {!personal ? assistantStepsBlock : null}

              {!personal
              && assistantTurnView
              && toolLabels && stepLabels && clusterLabels && cardLabels
              && !assistantTurnView.answer.started
              && isStreaming
              && !displayForFlow.some((block) => block.type === 'thinking' || block.type === 'tool_use') ? (
                <AssistantStepsBlock
                  workLog={{ items: [], active: true, status: 'running', compact: true, expandedByDefault: false }}
                  pendingStatus={message.pendingResponseStatus}
                  toolLabels={toolLabels}
                  stepLabels={stepLabels}
                  clusterLabels={clusterLabels}
                  cardLabels={cardLabels}
                  conversationId={conversationId}
                />
              ) : null}

              {browserActivityCard}

              {!isUser ? (
                <AssistantSpaceDeliverables
                  message={message}
                  excludeArtifactIds={assistantTurnView?.browserActivity?.files.map(file => file.artifactId)}
                  personal={personal}
                  spaceId={spaceId}
                  savedNoteHref={savedNoteHref}
                  conversationId={conversationId}
                  language={language}
                  readonly={readonly}
                  isStreaming={isStreaming}
                />
              ) : null}

              {assistantTurnView?.cloudEndpointState ? (
                <CloudEndpointTurnCards
                  state={assistantTurnView.cloudEndpointState}
                  conversationId={conversationId}
                  readonly={readonly}
                />
              ) : null}

              {assistantTurnView ? (
                <AssistantTurnTasks
                  view={assistantTurnView}
                  authToken={authToken}
                  conversationId={workspaceConversationId ?? conversationId}
                  projectId={projectId}
                  sourcesLabel={m.chat.searchSourcesHeading.replace(
                    '{{count}}',
                    String(assistantTurnView.sources.length),
                  )}
                />
              ) : null}

              {isUser && message.sourceDevice ? (
                <p className="mt-1 text-xs text-fg-subtle">
                  {language === 'zh' ? '来自 ' : 'From '}
                  {message.sourceDevice.name}
                </p>
              ) : null}

              {isUser && detachedContextRefs?.length ? (
                <MessageBubbleContextAttachments
                  refs={detachedContextRefs}
                  language={language}
                  chatLabels={m.chat}
                />
              ) : null}

              {isUser && attachmentsForBubble?.length ? (
                <AttachmentRenderer
                  attachments={attachmentsForBubble}
                  authToken={authToken}
                  conversationId={conversationId}
                  workspaceConversationId={workspaceConversationId}
                  layout="user"
                  centerUserVoiceRow={userCopyText.length === 0}
                />
              ) : null}
            </div>
          </div>

          {!isUser && message.personalProvenance && !isStreaming ? (
            <ProactiveProvenanceTail
              provenance={message.personalProvenance}
              quickActions={message.quickActions}
            />
          ) : null}

          {isUser ? (
            <UserMessageDeliveryAndActions
              message={message}
              userCopyText={userCopyText}
              isStreaming={isStreaming}
              readonly={readonly}
              messageIndex={messageIndex}
              onDeleteRound={onDeleteRound}
              onRetryUserMessageRound={onRetryUserMessageRound}
              userMessageCanRetry={userMessageCanRetry}
              deleteRoundDisabled={deleteRoundDisabled}
              onEditUserMessage={onEditUserMessage}
              userMessageCanEdit={userMessageCanEdit}
              onReplyMessage={canReplyToThisMessage ? onReplyMessage : undefined}
              onForkEditUserMessage={onForkEditUserMessage}
              forkEditPreviousTurnId={forkEditPreviousTurnId}
              isEditing={isEditing}
              isStoppingForEdit={isStoppingForEdit}
              chatLabels={m.chat}
              onOpenDeleteConfirm={openDeleteConfirm}
            />
          ) : null}

          {reserveAssistantActions ? (
            <div
              data-assistant-actions-placeholder
              className={cn(assistantActionRowHeight, '@min-[42rem]/assistant-message:hidden')}
              aria-hidden="true"
            />
          ) : null}

          {assistantActionsVisible && (copyMarkdown || canReplyToThisMessage) ? (
            <AssistantMessageActions
              rawMessage={rawMessage}
              message={message}
              copyMarkdown={copyMarkdown}
              messageIndex={messageIndex}
              conversationId={conversationId}
              language={language}
              personal={personal}
              spaceReference={spaceReference}
              spaceReferenceKey={spaceReferenceKey}
              spaceId={spaceId}
              savedNoteHref={savedNoteHref}
              onSavedToSpace={handleSavedToSpace}
              onSaveAssistantAsNote={handleSaveAssistantAsNoteWithReceipt}
              onSaveAssistantToSourceNote={onSaveAssistantToSourceNote}
              onExtractAssistantTask={onExtractAssistantTask}
              onForkAssistantTurn={onForkAssistantTurn}
              onReplyMessage={canReplyToThisMessage ? onReplyMessage : undefined}
              responseFeedbackEnabled={responseFeedbackEnabled}
              chatLabels={m.chat}
            />
          ) : null}
        </div>

        {isUser && onDeleteRound && messageIndex != null && !readonly ? (
          <UserMessageDeleteDialog
            open={deleteConfirmOpen}
            chatLabels={m.chat}
            onConfirm={confirmDeleteRound}
            onCancel={cancelDeleteRound}
          />
        ) : null}

        {inlineImagePreview !== null ? (
          <AttachmentPreviewDialog
            open
            attachment={inlineImagePreview}
            images={inlinePreviewImages}
            onAttachmentChange={setInlineImagePreview}
            authToken={authToken}
            conversationId={conversationId}
            onClose={() => setInlineImagePreview(null)}
          />
        ) : null}
      </article>
    </AutomationRunLinkContext.Provider>
  );
});
