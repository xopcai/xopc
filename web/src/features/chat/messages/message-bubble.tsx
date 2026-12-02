import { renderUserTurnDocument, spaceWorkbookRoute } from '@xopcai/gateway-contract';
import { ChevronDown, ChevronUp } from 'lucide-react';
import { memo, useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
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
import { getPersonalAmbientActivityStatus } from '@/features/chat/messages/tool-public-target';
import {
  AssistantSpaceDeliverables,
  ClarificationChoiceSummary,
} from '@/features/chat/messages/assistant-space-deliverables';
import { AssistantStepsBlock } from '@/features/chat/messages/assistant-steps-block';
import { AssistantTurnTasks } from '@/features/chat/messages/assistant-turn-tasks';
import { buildAssistantTurnViewModel } from '@/features/chat/messages/assistant-turn-view-model';
import { assistantVisibleMessage } from '@/features/chat/messages/assistant-visible-message';
import { CloudEndpointTurnCards } from '@/features/chat/messages/cloud-endpoint-turn-cards';
import { ChunkedContent } from '@/features/chat/messages/message-content-renderer';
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
import { PersonalProvenanceTail } from '@/features/chat/messages/personal-provenance-tail';
import { usesConversationText } from '@/features/chat/messages/personal-text-surface';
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
import { useLocaleStore } from '@/stores/locale-store';

export const MessageBubble = memo(function MessageBubble({
  message: rawMessage,
  personal = false,
  followUpTrigger,
  authToken,
  conversationId,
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
  onSaveAssistantToSourceNote,
  onExtractAssistantTask,
  onForkAssistantTurn,
  readonly = false,
  density = 'normal',
  suppressAssistantActions = false,
  onEditUserMessage,
  userMessageCanEdit = true,
  responseFeedbackEnabled = true,
  showAssistantWorkLog = true,
}: {
  message: Message;
  personal?: boolean;
  followUpTrigger?: NonNullable<Message['taskTrigger']>;
  authToken?: string;
  conversationId?: string | null;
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
  onSaveAssistantAsNote?: (content: string) => Promise<void> | void;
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
  responseFeedbackEnabled?: boolean;
  showAssistantWorkLog?: boolean;
}) {
  const message = useMemo(() => assistantVisibleMessage(rawMessage, {
    hideSilentReply: usesConversationText(rawMessage, personal),
    streaming: isStreaming,
  }), [rawMessage, personal, isStreaming]);
  const language = useLocaleStore((s) => s.language);
  const m = messages(language);
  const navigate = useNavigate();
  const location = useLocation();

  const isUser = message.role === 'user';
  const isAssistant = message.role === 'assistant';
  // Keep the class stable if transport acceptance clears deliveryStatus mid-animation.
  const animateUserEntry = useRef(isUser && message.deliveryStatus === 'sending').current;
  const isUserMessageFailed = isUser && message.deliveryStatus === 'failed';
  const roleLabel = isUser ? m.chat.you : isAssistant ? m.chat.assistant : m.chat.tool;

  const openReferencedNote = useCallback((sourceId: string) => {
    const returnTo = `${location.pathname}${location.search}`;
    navigate(noteDetailHref(returnTo, sourceId));
  }, [location.pathname, location.search, navigate]);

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
  const personalAmbientStatus = useMemo(
    () => (showPersonalThinkingBubble
      ? getPersonalAmbientActivityStatus(assistantTurnView?.workLog.items ?? [], language === 'zh' ? 'zh' : 'en')
      : null),
    [showPersonalThinkingBubble, assistantTurnView?.workLog.items, language],
  );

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

  const [savedSpaceItem, setSavedSpaceItem] = useState<{ entryId: string; id: string }>();
  const spaceReference = isAssistant
    ? (message.transcriptEntryId
      ? { entryId: message.transcriptEntryId }
      : message.turnId && !message.taskResultDelivery
        ? { turnId: message.turnId }
        : null)
    : null;
  const spaceReferenceKey = spaceReference?.entryId ?? spaceReference?.turnId;
  const spaceId = savedSpaceItem?.entryId === spaceReferenceKey ? savedSpaceItem?.id : undefined;
  const handleSavedToSpace = useCallback((entryId: string, id: string) => {
    setSavedSpaceItem({ entryId, id });
  }, []);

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

  useLayoutEffect(() => {
    if (!isUser) return;
    const el = userMessageContentRef.current;
    if (!el) return;

    const measure = () => {
      const style = window.getComputedStyle(el);
      const lineHeightRaw = Number.parseFloat(style.lineHeight);
      const fontSize = Number.parseFloat(style.fontSize) || 14;
      const lineHeight = Number.isFinite(lineHeightRaw) ? lineHeightRaw : fontSize * 1.625;
      setUserMessageCanExpand(el.scrollHeight > lineHeight * 10 + 1);
    };

    measure();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const resizeObserver = new ResizeObserver(measure);
    resizeObserver.observe(el);
    return () => resizeObserver.disconnect();
  }, [isUser, displayForFlow, userCopyText]);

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

  return (
    <AutomationRunLinkContext.Provider value={runBindings}>
      <article className={cn(
        'group/msg flex w-full min-w-0',
        isUser ? 'justify-end' : 'justify-start',
        isAssistant && '@container/assistant-message',
        message.clarificationChoice && 'flex-col items-end gap-3',
        animateUserEntry && 'xopc-chat-user-message-enter',
      )}>
        {message.clarificationChoice ? (
          <ClarificationChoiceSummary
            choiceData={message.clarificationChoice}
            language={language}
          />
        ) : null}

        <div
          className={cn(
            'min-w-0',
            isUser
              ? 'flex w-full max-w-[min(78%,var(--max-width-chat-user))] flex-col items-end'
              : 'w-full max-w-[var(--max-width-chat-reading)]',
            readonly && 'max-w-full',
            (reserveAssistantActions || copyMarkdown)
              && 'relative @min-[42rem]/assistant-message:min-h-9 @min-[42rem]/assistant-message:pe-32',
          )}
        >
          <span className="sr-only">{roleLabel}</span>

          {followUpTrigger ? <TaskTriggerCard trigger={followUpTrigger} /> : null}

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

            <div className="flex min-w-0 flex-col gap-2">
              {showPersonalThinkingBubble ? (
                <div
                  className={cn('xopc-personal-thinking', personalAmbientStatus && 'xopc-personal-thinking-with-label')}
                  role="status"
                  aria-label={personalAmbientStatus?.label ?? m.chat.thinkingLabel}
                >
                  <span className="xopc-personal-thinking-dots" aria-hidden="true"><i /><i /><i /></span>
                  {personalAmbientStatus ? (
                    <span data-personal-ambient-status className="inline-flex min-w-0 items-center gap-1.5 truncate text-xs text-fg-muted">
                      <span aria-hidden="true">{personalAmbientStatus.emoji}</span>
                      <span className="truncate">{personalAmbientStatus.label}</span>
                    </span>
                  ) : null}
                </div>
              ) : null}

              {personal ? assistantStepsBlock : null}

              {(displayForFlow?.length ?? 0) > 0 ? (
                <>
                  <div
                    ref={isUser ? userMessageContentRef : processDisclosure.contentRef}
                    data-chat-find-text
                    className={cn(
                      'relative min-w-0',
                      'flex flex-col gap-3',
                      isUser && !userMessageExpanded && 'overflow-hidden',
                    )}
                    style={isUser && !userMessageExpanded ? { maxHeight: 'calc(10lh)' } : undefined}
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

              {!isUser ? (
                <AssistantSpaceDeliverables
                  message={message}
                  personal={personal}
                  spaceId={spaceId}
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

              {isUser && message.scheduledFollowUp ? (
                <p className="mt-1 text-xs text-fg-subtle">
                  {language === 'zh'
                    ? `⏱ 定时跟进${message.scheduledFollowUp.roundNumber ? ` · 第 ${message.scheduledFollowUp.roundNumber} 轮` : ''}`
                    : `⏱ Scheduled follow-up${message.scheduledFollowUp.roundNumber ? ` · Round #${message.scheduledFollowUp.roundNumber}` : ''}`}
                </p>
              ) : null}

              {isUser && message.sourceDevice ? (
                <p className="mt-1 text-xs text-fg-subtle">
                  {language === 'zh' ? '来自 ' : 'From '}
                  {message.sourceDevice.name}
                </p>
              ) : null}

              {isUser && detachedContextRefs?.length ? (
                <MessageContextAttachments
                  refs={detachedContextRefs}
                  groupLabel={m.chat.commandPalette.contextLabel}
                  noteLabel={m.chat.commandPalette.notesSection}
                  fileLabel={m.chat.atMention.files}
                  folderLabel={m.chat.atMention.folders}
                  sessionLabel={m.chat.atMention.chats}
                  browserTabLabel={m.chat.atMention.browserTabs}
                  mcpResourceLabel={m.chat.atMention.mcpResources}
                  workbookLabel={language === 'zh' ? '工作簿' : 'Workbook'}
                  taskLabel={language === 'zh' ? '任务' : 'Task'}
                  truncatedLabel={m.chat.commandPalette.contextTruncated}
                  showMoreLabel={m.chat.contextReferencesMore}
                  showLessLabel={m.chat.contextReferencesLess}
                  onOpen={(ref) =>
                    ref.kind === 'workbook'
                      ? navigate(spaceWorkbookRoute(ref.sourceId, ref.version))
                      : ref.kind === 'task'
                        ? navigate(`/tasks/${encodeURIComponent(ref.sourceId)}`)
                        : openReferencedNote(ref.sourceId)
                  }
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
            <PersonalProvenanceTail provenance={message.personalProvenance} />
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

          {assistantActionsVisible && copyMarkdown ? (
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
              onSavedToSpace={handleSavedToSpace}
              onSaveAssistantAsNote={onSaveAssistantAsNote}
              onSaveAssistantToSourceNote={onSaveAssistantToSourceNote}
              onExtractAssistantTask={onExtractAssistantTask}
              onForkAssistantTurn={onForkAssistantTurn}
              responseFeedbackEnabled={responseFeedbackEnabled}
              chatLabels={m.chat}
              processItems={personal ? assistantTurnView?.workLog.items : undefined}
              processDurationMs={personal && message.completedAt != null ? assistantTurnView?.workLog.durationMs : undefined}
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
