import { Archive } from 'lucide-react';
import { Link } from 'react-router-dom';

import { SpaceArtifactLink, SpaceTaskResultLink } from '@/features/space/space-artifact-link';
import { saveReplyToSpace } from '@/features/space/space-api';
import { showComposerNotification } from '@/features/chat/composer/composer-notifications';
import { PersonalProvenanceTail } from './personal-provenance-tail';
import { AutomationRunLinkContext, automationRunBindings } from '../product-delivery/automation-run-link-context';
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import * as Popover from '@radix-ui/react-popover';
import { AlertCircle, Check, ChevronDown, ChevronUp, CircleHelp, Copy, FileCode2, FilePlus2, FileText, GitFork, ListTodo, MoreHorizontal, Pencil, RefreshCw, ThumbsDown, ThumbsUp, Trash2 } from 'lucide-react';
import { useLocation, useNavigate } from 'react-router-dom';
import { renderUserTurnDocument, resultReferenceId, resultReferenceVersion, spaceWorkbookRoute } from '@xopcai/gateway-contract';

import type {
  ImageContent,
  Message,
  MessageAttachment,
  ProgressState,
  ReasoningLevel,
  TextContent,
} from '@/features/chat/messages/messages.types';
import { AttachmentPreviewDialog } from '@/features/chat/attachments/attachment-preview-dialog';
import { AttachmentRenderer } from '@/features/chat/attachments/attachment-renderer';
import { dispatchFillChatComposer } from '@/features/chat/composer/fill-composer-dispatch';
import {
  extractUserMessagePlainText,
  messageAttachmentsToWire,
} from '@/features/chat/messages/user-message-plain-text';
import { imageBlockToMessageAttachment } from '@/features/chat/messages/assistant-message-images';
import {
  getAssistantCopyMarkdown,
  getAssistantCopyPlainText,
} from '@/features/chat/messages/assistant-copy-utils';
import { ChunkedContent } from '@/features/chat/messages/message-content-renderer';
import { AssistantStepsBlock } from '@/features/chat/messages/assistant-steps-block';
import { ChatActionTooltip, ChatActionTooltipProvider } from '@/features/chat/messages/chat-action-tooltip';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { cn } from '@/lib/cn';
import { copyTextToClipboard } from '@/lib/copy-to-clipboard';
import { fetchJson } from '@/lib/fetch';
import { interaction } from '@/lib/interaction';
import { apiUrl } from '@/lib/url';
import { messages } from '@/i18n/messages';
import { useLocaleStore } from '@/stores/locale-store';
import { ReadAloudButton } from '@/features/voice/read-aloud-button';
import { chatReadAloudInput } from './chat-read-aloud';
import { buildAssistantTurnViewModel } from '@/features/chat/messages/assistant-turn-view-model';
import { CloudEndpointTurnCards } from '@/features/chat/messages/cloud-endpoint-turn-cards';
import { useChatSessionStore } from '@/features/chat/session/chat-session-store';
import { AssistantTurnTasks } from '@/features/chat/messages/assistant-turn-tasks';
import { assistantVisibleMessage } from '@/features/chat/messages/assistant-visible-message';
import { shouldShowAssistantWorkLog } from '@/features/chat/messages/message-row-visibility';
import { getActivityTiming } from '@/features/chat/messages/activity-timing';
import { useAssistantProcessDisclosure } from '@/features/chat/messages/assistant-process-disclosure';
import { usesConversationText } from '@/features/chat/messages/personal-text-surface';
import { TaskTriggerCard } from '@/features/chat/messages/task-trigger-card';
import { MessageContextAttachments } from '@/features/chat/messages/message-context-attachments';
import {
  ResponseContextDialog,
  type ResponsePersonalContext,
} from '@/features/chat/messages/response-context-dialog';
import { noteDetailHref } from '@/features/notes/note-detail-route';

const messageActionIconButton = cn(
  'inline-flex size-11 shrink-0 items-center justify-center rounded-lg sm:size-9',
  'text-fg-muted transition-colors transition-transform duration-150 ease-out',
  'hover:bg-surface-hover hover:text-fg active:scale-95',
  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent',
  interaction.disabled,
);
const assistantActionRowHeight = 'mt-1 min-h-11 shrink-0 sm:min-h-9';

const RESPONSE_FEEDBACK_REASONS = [
  'misunderstood_intent',
  'incorrect',
  'did_not_act',
  'tone_mismatch',
  'too_verbose',
  'other',
] as const;

type ResponseFeedbackReason = (typeof RESPONSE_FEEDBACK_REASONS)[number];

const userMessageFooterAction = cn(
  'inline-flex h-8 shrink-0 items-center justify-center gap-1 rounded-md px-2 text-xs text-fg-muted transition-colors',
  'hover:bg-surface-hover hover:text-fg active:scale-[0.98]',
  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent',
  interaction.disabled,
);

const USER_MESSAGE_SENDING_DELAY_MS = 700;
const USER_MESSAGE_SENDING_EXIT_MS = 120;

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
    hideSilentReply: usesConversationText(rawMessage, personal), streaming: isStreaming,
  }), [rawMessage, personal, isStreaming]);
  const language = useLocaleStore((s) => s.language);
  const m = messages(language);
  const navigate = useNavigate();
  const location = useLocation();

  const isUser = message.role === 'user';
  const isAssistant = message.role === 'assistant';
  // Keep the class stable if transport acceptance clears deliveryStatus mid-animation.
  const animateUserEntry = useRef(isUser && message.deliveryStatus === 'sending').current;
  const isUserMessageSending = isUser && message.deliveryStatus === 'sending';
  const isUserMessageFailed = isUser && message.deliveryStatus === 'failed';
  const [sendingIndicatorVisible, setSendingIndicatorVisible] = useState(false);
  const [sendingIndicatorExiting, setSendingIndicatorExiting] = useState(false);
  const [networkOffline, setNetworkOffline] = useState(
    () => typeof navigator !== 'undefined' && navigator.onLine === false,
  );
  const roleLabel = isUser ? m.chat.you : isAssistant ? m.chat.assistant : m.chat.tool;

  useEffect(() => {
    if (!isUserMessageSending || typeof window === 'undefined') return undefined;
    const updateNetworkState = () => setNetworkOffline(window.navigator.onLine === false);
    window.addEventListener('online', updateNetworkState);
    window.addEventListener('offline', updateNetworkState);
    return () => {
      window.removeEventListener('online', updateNetworkState);
      window.removeEventListener('offline', updateNetworkState);
    };
  }, [isUserMessageSending]);

  useEffect(() => {
    if (isUserMessageSending) {
      if (sendingIndicatorVisible) return undefined;
      const timer = window.setTimeout(
        () => setSendingIndicatorVisible(true),
        networkOffline ? 0 : USER_MESSAGE_SENDING_DELAY_MS,
      );
      return () => window.clearTimeout(timer);
    }
    if (!sendingIndicatorVisible) return undefined;

    let exitTimer = 0;
    const frame = window.requestAnimationFrame(() => {
      setSendingIndicatorExiting(true);
      exitTimer = window.setTimeout(() => {
        setSendingIndicatorVisible(false);
        setSendingIndicatorExiting(false);
      }, USER_MESSAGE_SENDING_EXIT_MS);
    });
    return () => {
      window.cancelAnimationFrame(frame);
      window.clearTimeout(exitTimer);
    };
  }, [isUserMessageSending, networkOffline, sendingIndicatorVisible]);

  const showDeliveryStatus = isUserMessageFailed || sendingIndicatorVisible;
  const deliveryStatus = isUserMessageFailed ? 'failed' : 'sending';
  const openReferencedNote = useCallback((sourceId: string) => {
    const returnTo = `${location.pathname}${location.search}`;
    navigate(noteDetailHref(returnTo, sourceId));
  }, [location.pathname, location.search, navigate]);

  const toolLabels = useMemo(
    () => ({ input: m.chat.toolInput, output: m.chat.toolOutput, noOutput: m.chat.noOutput }),
    [m.chat.toolInput, m.chat.toolOutput, m.chat.noOutput],
  );
  const stepLabels = useMemo(
    () => ({
      thoughts: m.chat.thoughts,
      thoughtsStreaming: m.chat.thoughtsStreaming,
      workLogTitle: m.chat.workLogTitle,
      workLogRunning: m.chat.workLogRunning,
      workLogComplete: m.chat.workLogComplete,
      workLogPartial: m.chat.workLogPartial,
      workLogFailed: m.chat.workLogFailed,
      searchedWeb: m.chat.stepSearchedWeb,
      searchedMemory: m.chat.stepSearchedMemory,
      searchedCode: m.chat.stepSearchedCode,
      searched: m.chat.stepSearched,
      readFile: m.chat.stepReadFile,
      stepDetails: m.chat.stepDetails,
      runCommand: m.chat.stepRunCommand,
      listDirectory: m.chat.stepListDirectory,
      writeFile: m.chat.stepWriteFile,
      editFile: m.chat.stepEditFile,
      openUrl: m.chat.stepOpenUrl,
      fetchUrl: m.chat.stepFetchUrl,
      unknownTool: m.chat.stepUnknownTool,
      rawThinking: m.chat.rawThinking,
      toolError: m.chat.toolError,
      toolActivity: m.chat.toolActivity,
      memoryActivity: m.chat.memoryActivity,
    }),
    [
      m.chat.thoughts,
      m.chat.thoughtsStreaming,
      m.chat.workLogTitle,
      m.chat.workLogRunning,
      m.chat.workLogComplete,
      m.chat.workLogPartial,
      m.chat.workLogFailed,
      m.chat.stepSearchedWeb,
      m.chat.stepSearchedMemory,
      m.chat.stepSearchedCode,
      m.chat.stepSearched,
      m.chat.stepReadFile,
      m.chat.stepDetails,
      m.chat.stepRunCommand,
      m.chat.stepListDirectory,
      m.chat.stepWriteFile,
      m.chat.stepEditFile,
      m.chat.stepOpenUrl,
      m.chat.stepFetchUrl,
      m.chat.stepUnknownTool,
      m.chat.rawThinking,
      m.chat.toolError,
      m.chat.toolActivity,
      m.chat.memoryActivity,
    ],
  );

  const clusterLabels = useMemo(
    () => ({
      ing: m.chat.stepsClusterIng,
    }),
    [
      m.chat.stepsClusterIng,
    ],
  );

  const cardLabels = useMemo(() => m.chat.toolCard, [m.chat.toolCard]);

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
    ? message.content.findLast(block => block.type === 'text' && block.segmentId === visibleSegmentId)
    : undefined;
  const nextVisibleSegmentId = currentText?.segmentId ?? (retainedText ? visibleSegmentId : undefined);
  if (nextVisibleSegmentId !== visibleSegmentId) setVisibleSegmentId(nextVisibleSegmentId);

  /** Images use AttachmentRenderer rather than rendering inline in the text column. */
  const displayForFlow = useMemo(
    () => {
      if (!assistantTurnView) return (message.content ?? []).filter(block => block.type !== 'image');
      const answerContent = retainedText ? [retainedText] : assistantTurnView.answerContent;
      if (personal) return answerContent;
      if (!reasoningHidden && showAssistantWorkLog) return (message.content ?? []).filter(block => block.type !== 'image');
      const answer = new Set(answerContent);
      return (message.content ?? []).filter(block => answer.has(block) || (block.type === 'tool_use'
        && (block.status === 'error' || block.activity?.status === 'failed')));
    },
    [assistantTurnView, message.content, personal, reasoningHidden, retainedText, showAssistantWorkLog],
  );

  const attachmentsForBubble = useMemo(() => {
    if (assistantTurnView) return assistantTurnView.attachments;
    return message.attachments;
  }, [assistantTurnView, message.attachments]);
  const processEnabled = isAssistant && !personal && !reasoningHidden && showAssistantWorkLog;
  const processDisclosure = useAssistantProcessDisclosure({ message, isStreaming, enabled: processEnabled,
    items: assistantTurnView?.workLog.items ?? [],
    durationMs: message.completedAt != null ? assistantTurnView?.workLog.durationMs : undefined });
  const processItems = useMemo(() => processEnabled ? new Set(assistantTurnView?.workLog.items) : undefined,
    [processEnabled, assistantTurnView]);
  const detachedContextRefs = useMemo(() => {
    const inlineIds = new Set(message.userTurnDocument?.parts.flatMap(
      part => part.type === 'context_ref' ? [part.refId] : [],
    ) ?? []);
    return message.contextRefs?.filter(ref => !ref.refId || !inlineIds.has(ref.refId));
  }, [message.contextRefs, message.userTurnDocument]);

  const hasAssistantActivity = Boolean(assistantTurnView?.workLog.active || assistantTurnView?.workLog.items.length);
  const assistantAnswerStarted = Boolean(assistantTurnView?.answer.started);
  const progressForMeta =
    reasoningHidden ||
    (isAssistant && (hasAssistantActivity || assistantAnswerStarted))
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
  const spaceDeliverables = (message.taskResultDelivery?.outcome.deliverables ?? message.outcome?.deliverables)
    ?.filter(file => file.availability === 'available' && file.uri?.startsWith('media://outbound/'));
  const reserveAssistantActions = isAssistant && isStreaming && !readonly && !suppressAssistantActions
    && assistantAnswerStarted;
  const copyMarkdown = useMemo(
    () => (assistantActionsVisible ? getAssistantCopyMarkdown(message.content ?? []) : ''),
    [assistantActionsVisible, message],
  );
  const copyPlainText = useMemo(
    () => (assistantActionsVisible && copyMarkdown ? getAssistantCopyPlainText(message.content ?? []) : ''),
    [assistantActionsVisible, copyMarkdown, message],
  );
  const readAloudInput = useMemo(
    () => assistantActionsVisible
      ? chatReadAloudInput(rawMessage, messageIndex ?? 0, conversationId, language, m.chat.messageReadAloudTitle, personal)
      : undefined,
    [assistantActionsVisible, rawMessage, messageIndex, conversationId, language, m.chat.messageReadAloudTitle, personal],
  );
  const userCopyText = useMemo(() => {
    if (!isUser) return '';
    if (message.userTurnDocument) {
      const refs = new Map(message.contextRefs?.flatMap(ref => ref.refId ? [[ref.refId, ref.title] as const] : []) ?? []);
      return renderUserTurnDocument(message.userTurnDocument, refId => refs.get(refId));
    }
    return extractUserMessagePlainText(message.content);
  }, [isUser, message.content, message.contextRefs, message.userTurnDocument]);
  const [copyFeedback, setCopyFeedback] = useState<'plain' | 'markdown' | 'user' | null>(null);
  const [moreActionsOpen, setMoreActionsOpen] = useState(false);
  const [assistantActionFeedback, setAssistantActionFeedback] = useState<'create-note' | 'save-source-note' | 'extract-task' | null>(null);
  const [savedSpaceItem, setSavedSpaceItem] = useState<{ entryId: string; id: string }>();
  const spaceReference = message.transcriptEntryId ? { entryId: message.transcriptEntryId }
    : message.turnId && !message.taskResultDelivery ? { turnId: message.turnId } : null;
  const spaceReferenceKey = spaceReference?.entryId ?? spaceReference?.turnId;
  const spaceId = savedSpaceItem?.entryId === spaceReferenceKey ? savedSpaceItem?.id : undefined;
  const [savingToSpace, setSavingToSpace] = useState(false);
  const saveToSpace = async () => {
    if (!conversationId || !spaceReference || !spaceReferenceKey || savingToSpace) return;
    setSavingToSpace(true);
    try {
      const { id } = await saveReplyToSpace(conversationId, spaceReference);
      setSavedSpaceItem({ entryId: spaceReferenceKey, id });
      showComposerNotification('success', language === 'zh' ? '已保存到资料库' : 'Saved to Space', undefined, { href: `/space?item=${encodeURIComponent(id)}` });
    } catch {
      showComposerNotification('error', language === 'zh' ? '保存失败，请重试' : 'Could not save to Space. Try again.');
    } finally { setSavingToSpace(false); }
  };
  const [assistantActionBusy, setAssistantActionBusy] = useState<'create-note' | 'save-source-note' | 'extract-task' | null>(null);
  const [forkBusy, setForkBusy] = useState(false);
  const [responseFeedback, setResponseFeedback] = useState<'helpful' | 'not_helpful' | null>(null);
  const [responseFeedbackLoaded, setResponseFeedbackLoaded] = useState(false);
  const [responseFeedbackBusy, setResponseFeedbackBusy] = useState(false);
  const [responseFeedbackError, setResponseFeedbackError] = useState(false);
  const [responseFeedbackPromptOpen, setResponseFeedbackPromptOpen] = useState(false);
  const [responseFeedbackReason, setResponseFeedbackReason] = useState<ResponseFeedbackReason | null>(null);
  const [responsePersonalContext, setResponsePersonalContext] = useState<ResponsePersonalContext[]>([]);
  const [responseContextOpen, setResponseContextOpen] = useState(false);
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
  const completeProgressiveRender = useCallback(() => {
    if (!conversationId || !message.renderKey) return;
    useChatSessionStore.getState().completeProgressiveRender(conversationId, message.renderKey);
  }, [message.renderKey, conversationId]);
  const handleCopyPlain = useCallback(() => {
    if (!copyPlainText) return;
    void copyTextToClipboard(copyPlainText).then((ok) => {
      if (!ok) return;
      setCopyFeedback('plain');
      window.setTimeout(() => setCopyFeedback((f) => (f === 'plain' ? null : f)), 2000);
    });
  }, [copyPlainText]);
  const handleCopyMd = useCallback(() => {
    if (!copyMarkdown) return;
    void copyTextToClipboard(copyMarkdown).then((ok) => {
      if (!ok) return;
      setCopyFeedback('markdown');
      window.setTimeout(() => setCopyFeedback((f) => (f === 'markdown' ? null : f)), 2000);
    });
  }, [copyMarkdown]);

  const handleSaveAssistantAsNote = useCallback(() => {
    if (!copyMarkdown || !onSaveAssistantAsNote || assistantActionBusy) return;
    setAssistantActionBusy('create-note');
    void Promise.resolve(onSaveAssistantAsNote(copyMarkdown))
      .then(() => {
        setAssistantActionFeedback('create-note');
        window.setTimeout(
          () => setAssistantActionFeedback((f) => (f === 'create-note' ? null : f)),
          2000,
        );
      })
      .catch(() => undefined)
      .finally(() => setAssistantActionBusy(null));
  }, [assistantActionBusy, copyMarkdown, onSaveAssistantAsNote]);

  const handleSaveAssistantToSourceNote = useCallback(() => {
    if (!copyMarkdown || !onSaveAssistantToSourceNote || assistantActionBusy) return;
    setAssistantActionBusy('save-source-note');
    void Promise.resolve(onSaveAssistantToSourceNote(copyMarkdown))
      .then(() => {
        setAssistantActionFeedback('save-source-note');
        window.setTimeout(
          () => setAssistantActionFeedback((f) => (f === 'save-source-note' ? null : f)),
          2000,
        );
      })
      .catch(() => undefined)
      .finally(() => setAssistantActionBusy(null));
  }, [assistantActionBusy, copyMarkdown, onSaveAssistantToSourceNote]);

  const handleExtractAssistantTask = useCallback(() => {
    if (!copyPlainText && !copyMarkdown) return;
    if (!onExtractAssistantTask || assistantActionBusy) return;
    setAssistantActionBusy('extract-task');
    void Promise.resolve(onExtractAssistantTask(copyPlainText || copyMarkdown))
      .then(() => {
        setAssistantActionFeedback('extract-task');
        window.setTimeout(
          () => setAssistantActionFeedback((f) => (f === 'extract-task' ? null : f)),
          2000,
        );
      })
      .catch(() => undefined)
      .finally(() => setAssistantActionBusy(null));
  }, [assistantActionBusy, copyMarkdown, copyPlainText, onExtractAssistantTask]);

  const handleCopyUserMessage = useCallback(() => {
    if (!userCopyText) return;
    void copyTextToClipboard(userCopyText).then((ok) => {
      if (!ok) return;
      setCopyFeedback('user');
      window.setTimeout(() => setCopyFeedback((f) => (f === 'user' ? null : f)), 2000);
    });
  }, [userCopyText]);

  const handleForkAssistantTurn = useCallback(() => {
    if (!message.turnId || !onForkAssistantTurn || forkBusy) return;
    setForkBusy(true);
    void Promise.resolve(onForkAssistantTurn(message.turnId))
      .catch(() => undefined)
      .finally(() => setForkBusy(false));
  }, [forkBusy, message.turnId, onForkAssistantTurn]);

  const handleResponseFeedback = useCallback((
    rating: 'helpful' | 'not_helpful',
    reason?: ResponseFeedbackReason,
  ) => {
    if (!message.turnId || responseFeedbackBusy) return;
    setResponseFeedbackBusy(true);
    setResponseFeedbackLoaded(true);
    setResponseFeedbackError(false);
    void fetchJson<{ ok: true }>(apiUrl(`/api/turns/${encodeURIComponent(message.turnId)}/execution-context/feedback`), {
      method: 'POST',
      body: JSON.stringify({
        rating: rating === 'helpful' ? 'helpful' : 'irrelevant',
        reason,
      }),
    })
      .then(() => {
        setResponseFeedback(rating);
        setResponseFeedbackReason(reason ?? null);
        setResponseFeedbackPromptOpen(false);
      })
      .catch(() => setResponseFeedbackError(true))
      .finally(() => setResponseFeedbackBusy(false));
  }, [message.turnId, responseFeedbackBusy]);

  const repairResponseFeedback = useCallback(() => {
    if (!responseFeedbackReason) return;
    dispatchFillChatComposer(m.chat.messageFeedbackRepairPrompts[responseFeedbackReason]);
  }, [m.chat.messageFeedbackRepairPrompts, responseFeedbackReason]);

  const loadResponseFeedback = useCallback(() => {
    if (!message.turnId || responseFeedbackLoaded || responseFeedbackBusy) return;
    setResponseFeedbackBusy(true);
    void fetchJson<{ resolvedItems: Array<{ objectType: string; objectId: string; included: boolean; content: string; sourceLabel: string; origin: ResponsePersonalContext['origin'] }> }>(
      apiUrl(`/api/turns/${encodeURIComponent(message.turnId)}/execution-context`),
    )
      .then((result) => {
        setResponsePersonalContext(result.resolvedItems
          .filter((item) => item.included)
          .map((item) => ({ id: `${item.objectType}:${item.objectId}`, statement: item.content, origin: item.origin, sourceName: item.sourceLabel })));
      })
      .catch(() => undefined)
      .finally(() => {
        setResponseFeedbackLoaded(true);
        setResponseFeedbackBusy(false);
      });
  }, [message.turnId, responseFeedbackBusy, responseFeedbackLoaded]);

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
    setUserMessageExpanded(false);
  }, [isUser, userCopyText]);

  const retryDisabled = deleteRoundDisabled || !userMessageCanRetry;
  const assistantStepsBlock = assistantTurnView
    && shouldShowAssistantWorkLog(assistantTurnView, showAssistantWorkLog)
    && (assistantTurnView.workLog.active || assistantTurnView.workLog.items.length > 0)
    ? <AssistantStepsBlock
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
    : null;

  return (
    <AutomationRunLinkContext.Provider value={automationRunBindings(assistantTurnView?.deliveries ?? [])}>
    <article className={cn(
      'group/msg flex w-full min-w-0',
      isUser ? 'justify-end' : 'justify-start',
      isAssistant && '@container/assistant-message',
      message.clarificationChoice && 'flex-col items-end gap-3',
      animateUserEntry && 'xopc-chat-user-message-enter',
    )}>
      {message.clarificationChoice ? <section className="w-full max-w-[var(--max-width-chat-reading)] self-start rounded-xl border border-edge-subtle bg-surface-base p-3 text-sm">
        <p className="mb-2 break-words font-medium text-fg">{message.clarificationChoice.question}</p>
        <ul className="space-y-1.5">
          {message.clarificationChoice.choices.map(choice => {
            const selected = choice.id === message.clarificationChoice?.choiceId;
            return <li key={choice.id} className={cn('flex items-center justify-between gap-2 rounded-lg border px-3 py-2', selected ? 'border-accent bg-accent-soft text-fg' : 'border-edge-subtle text-fg-muted')}>
              <span className="min-w-0 break-words">{choice.label}</span>
              {selected ? <><span className="sr-only">{language === 'zh' ? '已选择' : 'Selected'}</span><Check className="size-4 shrink-0 text-accent-fg" aria-hidden /></> : null}
            </li>;
          })}
        </ul>
      </section> : null}
      <div
        className={cn(
          'min-w-0',
          isUser
            ? 'flex w-full max-w-[min(78%,var(--max-width-chat-user))] flex-col items-end'
            : 'w-full max-w-[var(--max-width-chat-reading)]',
          readonly && 'max-w-full',
          (reserveAssistantActions || copyMarkdown) && 'relative @min-[42rem]/assistant-message:min-h-9 @min-[42rem]/assistant-message:pe-32',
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
            isUser &&
              'w-fit max-w-full rounded-2xl bg-surface-hover/80 px-4 py-3 text-left dark:bg-surface-hover/50',
            isUser && personal && 'relative mt-2 pt-[18px]',
            showPersonalThinkingBubble && 'bg-transparent p-0',
          )}
        >
          {isUser && personal && !isUserMessageFailed && message.agentReaction ? (
            <span role="img" aria-label={`${message.agentReaction.actorName} ${message.agentReaction.emoji}`}
              className="pointer-events-none absolute -left-1 -top-[7px] grid h-[25px] w-[33px] select-none place-items-center rounded-full border border-edge bg-surface-panel text-[15px] leading-none">
              {message.agentReaction.emoji}
            </span>
          ) : null}
          <div className="flex min-w-0 flex-col gap-2">
            {showPersonalThinkingBubble ? (
              <div className="xopc-personal-thinking" role="status" aria-label={m.chat.thinkingLabel}>
                <span className="xopc-personal-thinking-dots" aria-hidden="true"><i /><i /><i /></span>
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
                    renderActivity={!personal && assistantTurnView ? (blocks, isTail) => {
                      const active = isStreaming && (isTail || blocks.some(block => block.type === 'tool_use'
                        && block.status === 'running'));
                      const timing = getActivityTiming(blocks);
                      return <AssistantStepsBlock
                        workLog={{ items: blocks, active, status: active ? 'running'
                          : blocks.some(block => block.type === 'tool_use' && (block.status === 'error'
                            || block.activity?.status === 'failed')) ? 'failed' : 'completed',
                        compact: false, expandedByDefault: reasoningLevel === 'stream' && active,
                        startedAt: timing.startedAt, durationMs: timing.durationMs }}
                        toolLabels={toolLabels} stepLabels={stepLabels} clusterLabels={clusterLabels}
                        cardLabels={cardLabels} conversationId={conversationId} simplified={false} showThinking renderSurfaces={false}
                      />;
                    } : undefined}
                  />
                  {showStreamingCursor ? (
                    <span aria-hidden data-chat-streaming-cursor
                      className="pointer-events-none absolute start-0 top-full mt-1 h-3 w-0.5 bg-accent opacity-60" />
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

            {!personal && assistantTurnView && !assistantTurnView.answer.started && isStreaming
              && !displayForFlow.some(block => block.type === 'thinking' || block.type === 'tool_use') ? (
                <AssistantStepsBlock workLog={{ items: [], active: true, status: 'running', compact: true, expandedByDefault: false }}
                  pendingStatus={message.pendingResponseStatus} toolLabels={toolLabels} stepLabels={stepLabels}
                  clusterLabels={clusterLabels} cardLabels={cardLabels} conversationId={conversationId} />
              ) : null}

            {!isUser && (spaceId || message.taskResultDelivery || spaceDeliverables?.length) ? (
              <div className="flex flex-wrap items-center gap-1">
                {spaceId ? <Link to={`/space?item=${encodeURIComponent(spaceId)}`} className="rounded-lg px-2 py-1 text-xs text-accent-fg hover:bg-surface-hover">
                  {language === 'zh' ? '在资料库中查看回复' : 'View reply in Space'}
                </Link> : null}
                {message.taskResultDelivery && !spaceDeliverables?.length ? (
                  <SpaceTaskResultLink deliveryId={message.taskResultDelivery.deliveryId} title={message.taskResultDelivery.taskTitle} zh={language === 'zh'} />
                ) : null}
                {spaceDeliverables?.slice(0, 8)
                  .map(file => <SpaceArtifactLink key={file.artifactId} file={file} zh={language === 'zh'} readonly={readonly || isStreaming} />)}
              </div>
            ) : null}

            {!personal && !isUser && message.taskResultDelivery && conversationId ? (
              <div className="flex flex-wrap items-center gap-2" data-result-follow-up>
                {message.taskResultDelivery.resultRevision ? (
                  <span className="text-xs text-fg-muted" data-result-revision>
                    {language === 'zh' ? '成果版本' : 'Result version'} {message.taskResultDelivery.resultRevision}
                  </span>
                ) : null}
                {[{ sourceId: 'body', title: message.taskResultDelivery.taskTitle },
                  ...message.taskResultDelivery.outcome.deliverables.filter(item => item.availability === 'available')
                    .map(item => ({ sourceId: item.artifactId, title: item.title }))].map(source => (
                  <button key={source.sourceId} type="button"
                    className="max-w-64 truncate rounded-md border border-edge-subtle px-2 py-1 text-xs text-fg-muted hover:bg-surface-hover hover:text-fg"
                    onClick={() => {
                      const delivery = message.taskResultDelivery!;
                      window.dispatchEvent(new CustomEvent('chat-result-reference', { detail: { conversationId,
                        reference: { kind: 'result', sourceId: resultReferenceId(delivery.deliveryId.replace(/^reply:/, ''), source.sourceId),
                          expectedVersion: resultReferenceVersion(delivery), title: source.title } } }));
                    }}>
                    {language === 'zh' ? '询问：' : 'Ask about: '}{source.title}
                  </button>
                ))}
              </div>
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

            {isUser && message.sourceDevice ? <p className="mt-1 text-xs text-fg-subtle">
              {language === 'zh' ? '来自 ' : 'From '}{message.sourceDevice.name}
            </p> : null}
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
                onOpen={ref => ref.kind === 'workbook'
                  ? navigate(spaceWorkbookRoute(ref.sourceId, ref.version))
                  : ref.kind === 'task'
                    ? navigate(`/tasks/${encodeURIComponent(ref.sourceId)}`)
                    : openReferencedNote(ref.sourceId)}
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

        {showDeliveryStatus ? (
          <div
            data-delivery-status={deliveryStatus}
            role={isUserMessageFailed ? 'alert' : 'status'}
            aria-live="polite"
            aria-hidden={sendingIndicatorExiting && !isUserMessageFailed ? true : undefined}
            className={cn(
              'mt-1 flex min-h-5 items-center justify-end gap-1.5 pe-1 text-xs transition-opacity duration-[120ms] ease-out motion-reduce:transition-none',
              isUserMessageFailed ? 'text-danger' : 'text-fg-subtle',
              sendingIndicatorExiting && !isUserMessageFailed && 'opacity-0',
            )}
          >
            {isUserMessageFailed ? (
              <AlertCircle className="size-3.5" strokeWidth={1.75} aria-hidden />
            ) : null}
            <span>
              {isUserMessageFailed
                ? m.chat.userMessageSendFailed
                : networkOffline && isUserMessageSending
                  ? m.chat.userMessageWaitingForNetwork
                  : m.chat.userMessageSending}
            </span>
            {isUserMessageFailed && onRetryUserMessageRound && messageIndex != null ? (
              <button
                type="button"
                className="rounded-md px-1.5 py-0.5 font-medium text-danger underline-offset-2 hover:bg-danger/10 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-danger/40"
                onClick={() => onRetryUserMessageRound(messageIndex)}
              >
                {m.chat.userMessageRetry}
              </button>
            ) : null}
          </div>
        ) : null}

        {!isUser && message.personalProvenance && !isStreaming && <PersonalProvenanceTail provenance={message.personalProvenance} />}

        {isUser && !isStreaming && !readonly ? (
          <div
            data-user-message-actions
            className={cn(
              'mt-1 flex h-8 w-full min-w-0 shrink-0 items-center justify-end gap-0.5 sm:gap-2',
              'pointer-events-none opacity-0 transition-opacity duration-150 ease-out',
              'group-hover/msg:pointer-events-auto group-hover/msg:opacity-100',
              'group-focus-within/msg:pointer-events-auto group-focus-within/msg:opacity-100',
              '[@media(hover:none)_and_(pointer:coarse)]:pointer-events-auto [@media(hover:none)_and_(pointer:coarse)]:opacity-100',
            )}
          >
            {onRetryUserMessageRound && messageIndex != null && message.deliveryStatus !== 'failed' ? (
              <button
                type="button"
                className={cn(userMessageFooterAction, retryDisabled && 'opacity-40')}
                onClick={() => onRetryUserMessageRound(messageIndex)}
                disabled={retryDisabled}
                title={
                  deleteRoundDisabled
                    ? m.chat.userMessageActionsWait
                    : !userMessageCanRetry
                      ? m.chat.userMessageRetryDisabledHint
                      : m.chat.userMessageRetry
                }
                aria-label={m.chat.userMessageRetry}
              >
                <RefreshCw className="size-3.5 shrink-0" strokeWidth={1.75} aria-hidden />
                <span className="max-w-[4.5rem] truncate sm:max-w-none">{m.chat.userMessageRetry}</span>
              </button>
            ) : null}
            <button
              type="button"
              className={cn(userMessageFooterAction, 'size-8 px-0')}
              onClick={() => {
                if (onEditUserMessage && messageIndex != null) {
                  onEditUserMessage(message, messageIndex);
                  return;
                }
                dispatchFillChatComposer(userCopyText, messageAttachmentsToWire(message.attachments));
              }}
              disabled={(
                !userCopyText && !message.attachments?.length && !message.contextRefs?.length
              ) || !userMessageCanEdit}
              title={userMessageCanEdit ? deleteRoundDisabled ? m.chat.userMessageStopAndEdit : m.chat.userMessageEdit : m.chat.userMessageEditDisabledHint}
              aria-label={m.chat.userMessageEdit}
            >
              <Pencil className="size-3.5" strokeWidth={1.75} aria-hidden />
            </button>
            <button
              type="button"
              className={cn(userMessageFooterAction, 'size-8 px-0')}
              onClick={handleCopyUserMessage}
              disabled={!userCopyText}
              title={copyFeedback === 'user' ? m.chat.messageCopied : m.chat.userMessageCopy}
              aria-label={copyFeedback === 'user' ? m.chat.messageCopied : m.chat.userMessageCopy}
            >
              {copyFeedback === 'user' ? (
                <Check className="size-3.5 text-fg-muted" strokeWidth={1.75} aria-hidden />
              ) : (
                <Copy className="size-3.5" strokeWidth={1.75} aria-hidden />
              )}
            </button>
            {onDeleteRound && messageIndex != null && !deleteRoundDisabled ? (
              <button
                type="button"
                className={cn(userMessageFooterAction, 'size-8 px-0 hover:text-red-500 dark:hover:text-red-400')}
                onClick={openDeleteConfirm}
                title={m.chat.userMessageDelete}
                aria-label={m.chat.userMessageDelete}
              >
                <Trash2 className="size-3.5" strokeWidth={1.75} aria-hidden />
              </button>
            ) : null}
          </div>
        ) : null}

        {reserveAssistantActions ? (
          <div data-assistant-actions-placeholder
            className={cn(assistantActionRowHeight, '@min-[42rem]/assistant-message:hidden')} aria-hidden="true" />
        ) : null}
        {assistantActionsVisible && copyMarkdown ? (
          <ChatActionTooltipProvider>
          <div
            data-assistant-message-actions
            className={cn(
              assistantActionRowHeight,
              'flex items-center justify-end gap-1 overflow-visible transition-opacity duration-150 ease-out motion-reduce:transition-none',
              '@min-[42rem]/assistant-message:absolute @min-[42rem]/assistant-message:end-0 @min-[42rem]/assistant-message:bottom-0 @min-[42rem]/assistant-message:mt-0',
              'pointer-events-none opacity-0 group-hover/msg:pointer-events-auto group-hover/msg:opacity-100',
              'group-focus-within/msg:pointer-events-auto group-focus-within/msg:opacity-100',
              '[@media(hover:none)_and_(pointer:coarse)]:pointer-events-auto [@media(hover:none)_and_(pointer:coarse)]:opacity-100',
              (moreActionsOpen || responseFeedbackPromptOpen || responseFeedbackError) && 'pointer-events-auto opacity-100',
            )}
          >
            <ChatActionTooltip label={copyFeedback === 'plain' ? m.chat.messageCopied : m.chat.messageCopyPlainText}>
            <button
              type="button"
              className={messageActionIconButton}
              onClick={handleCopyPlain}
              disabled={!copyPlainText}
              aria-label={copyFeedback === 'plain' ? m.chat.messageCopied : m.chat.messageCopyPlainText}
            >
              {copyFeedback === 'plain' ? (
                <Check className="size-4 text-fg-muted" strokeWidth={1.75} aria-hidden />
              ) : (
                <Copy className="size-4" strokeWidth={1.75} aria-hidden />
              )}
            </button>
            </ChatActionTooltip>
            {readAloudInput ? <ChatActionTooltip label={m.chat.messageReadAloud}>
            <ReadAloudButton
              input={readAloudInput}
              labels={{
                read: m.chat.messageReadAloud,
                preparing: m.chat.messageReadAloudPreparing,
                pause: m.chat.messageReadAloudPause,
                resume: m.chat.messageReadAloudResume,
                retry: m.chat.messageReadAloudRetry,
              }}
              hideNativeTitle
            />
            </ChatActionTooltip> : null}
            <Popover.Root open={moreActionsOpen} onOpenChange={(open) => {
              setMoreActionsOpen(open);
              if (open) loadResponseFeedback();
            }}>
              <ChatActionTooltip label={m.chat.messageMoreActions}>
              <Popover.Trigger asChild>
                <button
                  type="button"
                  className={messageActionIconButton}
                  aria-label={m.chat.messageMoreActions}
                >
                  <MoreHorizontal className="size-4" strokeWidth={1.75} aria-hidden />
                </button>
              </Popover.Trigger>
              </ChatActionTooltip>
              <Popover.Portal>
                <Popover.Content
                  side="bottom"
                  align="end"
                  sideOffset={6}
                  className="z-[70] w-56 rounded-xl border border-edge bg-surface-overlay p-1.5 shadow-popover outline-none"
                >
                  <Popover.Close asChild>
                    <button
                      type="button"
                      className="flex h-9 w-full items-center gap-2 rounded-lg px-2.5 text-left text-xs text-fg-muted hover:bg-surface-hover hover:text-fg"
                      onClick={handleCopyMd}
                    >
                      {copyFeedback === 'markdown' ? (
                        <Check className="size-4" strokeWidth={1.75} aria-hidden />
                      ) : (
                        <FileCode2 className="size-4" strokeWidth={1.75} aria-hidden />
                      )}
                      {copyFeedback === 'markdown' ? m.chat.messageCopied : m.chat.messageCopyMarkdown}
                    </button>
                  </Popover.Close>
                  {onForkAssistantTurn && message.turnId ? (
                    <Popover.Close asChild>
                      <button type="button" className="flex h-9 w-full items-center gap-2 rounded-lg px-2.5 text-left text-xs text-fg-muted hover:bg-surface-hover hover:text-fg"
                        onClick={handleForkAssistantTurn} disabled={forkBusy}>
                        <GitFork className="size-4" strokeWidth={1.75} aria-hidden />
                        {forkBusy ? m.chat.messageForkCreating : m.chat.messageForkFromHere}
                      </button>
                    </Popover.Close>
                  ) : null}
                  {conversationId && spaceReference && !spaceId ? (
                    <Popover.Close asChild><button type="button" disabled={savingToSpace} onClick={() => void saveToSpace()}
                      className="flex h-9 w-full items-center gap-2 rounded-lg px-2.5 text-left text-xs text-fg-muted hover:bg-surface-hover hover:text-fg">
                      <Archive className="size-4" aria-hidden />{language === 'zh' ? '保存到资料库' : 'Save to Space'}
                    </button></Popover.Close>
                  ) : null}
                  {onSaveAssistantAsNote ? (
                    <Popover.Close asChild>
                      <button type="button" className="flex h-9 w-full items-center gap-2 rounded-lg px-2.5 text-left text-xs text-fg-muted hover:bg-surface-hover hover:text-fg"
                        onClick={handleSaveAssistantAsNote} disabled={assistantActionBusy !== null}>
                        {assistantActionFeedback === 'create-note'
                          ? <Check className="size-4" strokeWidth={1.75} aria-hidden />
                          : <FilePlus2 className="size-4" strokeWidth={1.75} aria-hidden />}
                        {assistantActionFeedback === 'create-note' ? m.chat.messageSavedToNote : m.chat.messageSaveToNote}
                      </button>
                    </Popover.Close>
                  ) : null}
                  {responseFeedbackEnabled && conversationId && message.timestamp ? (
                    <>
                      <div className="my-1 border-t border-edge-subtle" role="separator" />
                      <Popover.Close asChild>
                        <button type="button" className="flex h-9 w-full items-center gap-2 rounded-lg px-2.5 text-left text-xs text-fg-muted hover:bg-surface-hover hover:text-fg"
                          onClick={() => handleResponseFeedback('helpful')} disabled={responseFeedbackBusy}
                          aria-pressed={responseFeedback === 'helpful'}>
                          <ThumbsUp className="size-4" strokeWidth={1.75} aria-hidden />
                          {m.chat.messageHelpful}
                        </button>
                      </Popover.Close>
                      <Popover.Close asChild>
                        <button type="button" className="flex h-9 w-full items-center gap-2 rounded-lg px-2.5 text-left text-xs text-fg-muted hover:bg-surface-hover hover:text-fg"
                          onClick={() => setResponseFeedbackPromptOpen((open) => !open)} disabled={responseFeedbackBusy}
                          aria-pressed={responseFeedback === 'not_helpful'}>
                          <ThumbsDown className="size-4" strokeWidth={1.75} aria-hidden />
                          {m.chat.messageNotHelpful}
                        </button>
                      </Popover.Close>
                    </>
                  ) : null}
                  {responseFeedbackError ? (
                    <p className="px-2.5 py-1 text-xs text-danger" role="status">{m.chat.messageFeedbackUnavailable}</p>
                  ) : null}
                  {responsePersonalContext.length > 0 ? (
                    <Popover.Close asChild>
                      <button
                        type="button"
                        className="flex h-9 w-full items-center gap-2 rounded-lg px-2.5 text-left text-xs text-fg-muted hover:bg-surface-hover hover:text-fg"
                        onClick={() => setResponseContextOpen((open) => !open)}
                      >
                        <CircleHelp className="size-4" strokeWidth={1.75} aria-hidden />
                        {m.chat.messageWhyThisAnswer}
                      </button>
                    </Popover.Close>
                  ) : null}
                  {onSaveAssistantToSourceNote ? (
                    <Popover.Close asChild>
                      <button
                        type="button"
                        className="flex h-9 w-full items-center gap-2 rounded-lg px-2.5 text-left text-xs text-fg-muted hover:bg-surface-hover hover:text-fg disabled:opacity-40"
                        onClick={handleSaveAssistantToSourceNote}
                        disabled={!copyMarkdown || assistantActionBusy !== null}
                      >
                        {assistantActionFeedback === 'save-source-note' ? (
                          <Check className="size-4" strokeWidth={1.75} aria-hidden />
                        ) : (
                          <FileText className="size-4" strokeWidth={1.75} aria-hidden />
                        )}
                        {assistantActionFeedback === 'save-source-note'
                          ? m.chat.messageSavedToSourceNote
                          : m.chat.messageSaveToSourceNote}
                      </button>
                    </Popover.Close>
                  ) : null}
                  {onExtractAssistantTask ? (
                    <Popover.Close asChild>
                      <button
                        type="button"
                        className="flex h-9 w-full items-center gap-2 rounded-lg px-2.5 text-left text-xs text-fg-muted hover:bg-surface-hover hover:text-fg disabled:opacity-40"
                        onClick={handleExtractAssistantTask}
                        disabled={(!copyPlainText && !copyMarkdown) || assistantActionBusy !== null}
                      >
                        {assistantActionFeedback === 'extract-task' ? (
                          <Check className="size-4" strokeWidth={1.75} aria-hidden />
                        ) : (
                          <ListTodo className="size-4" strokeWidth={1.75} aria-hidden />
                        )}
                        {assistantActionFeedback === 'extract-task'
                          ? m.chat.messageTaskExtracted
                          : m.chat.messageExtractTask}
                      </button>
                    </Popover.Close>
                  ) : null}
                </Popover.Content>
              </Popover.Portal>
            </Popover.Root>
          </div>
          </ChatActionTooltipProvider>
        ) : null}

        {assistantActionsVisible && responsePersonalContext.length > 0 ? (
          <ResponseContextDialog
            open={responseContextOpen}
            onOpenChange={setResponseContextOpen}
            items={responsePersonalContext}
            labels={{
              title: m.chat.messageWhyThisAnswer,
              hint: m.chat.messageWhyThisAnswerHint,
              close: m.chat.messageContextClose,
              itemsSummary: m.chat.messageContextItemsSummary,
              expandAll: m.chat.messageContextExpandAll,
              collapseAll: m.chat.messageContextCollapseAll,
              groupSummary: m.chat.messageContextGroupSummary,
              origins: m.chat.messageContextOrigins,
            }}
          />
        ) : null}

        {assistantActionsVisible && responseFeedbackPromptOpen ? (
          <div className="mt-2 w-full max-w-xl rounded-xl border border-edge-subtle bg-surface-panel p-3">
            <p className="text-sm font-medium text-fg">{m.chat.messageFeedbackReasonTitle}</p>
            <p className="mt-0.5 text-xs text-fg-muted">{m.chat.messageFeedbackReasonHint}</p>
            <div className="mt-2 flex flex-wrap gap-2">
              {RESPONSE_FEEDBACK_REASONS.map((reason) => (
                <button
                  key={reason}
                  type="button"
                  className="rounded-lg border border-edge bg-surface-panel px-2.5 py-1.5 text-xs font-medium text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg"
                  disabled={responseFeedbackBusy}
                  onClick={() => handleResponseFeedback('not_helpful', reason)}
                >
                  {m.chat.messageFeedbackReasons[reason]}
                </button>
              ))}
            </div>
          </div>
        ) : null}

        {assistantActionsVisible && responseFeedback === 'not_helpful' && responseFeedbackReason ? (
          <button
            type="button"
            className="mt-2 inline-flex w-fit items-center gap-1.5 rounded-lg bg-accent-soft px-3 py-1.5 text-xs font-medium text-accent-fg hover:bg-accent-soft/80"
            onClick={repairResponseFeedback}
          >
            <RefreshCw className="size-3.5" strokeWidth={1.75} aria-hidden />
            {m.chat.messageFeedbackRepair}
          </button>
        ) : null}

      </div>

      {isUser && onDeleteRound && messageIndex != null && !readonly ? (
        <ConfirmDialog
          open={deleteConfirmOpen}
          title={m.chat.userMessageDeleteConfirmTitle}
          description={m.chat.userMessageDeleteConfirm}
          confirmLabel={m.chat.userMessageDeleteOk}
          cancelLabel={m.chat.userMessageDeleteCancel}
          destructive
          onConfirm={confirmDeleteRound}
          onCancel={cancelDeleteRound}
        />
      ) : null}

      <AttachmentPreviewDialog
        open={inlineImagePreview !== null}
        attachment={inlineImagePreview}
        images={(message.content ?? []).flatMap((block, index) => {
          if (block.type !== 'image') return [];
          const image = imageBlockToMessageAttachment(block, index);
          return image ? [image] : [];
        })}
        onAttachmentChange={setInlineImagePreview}
        authToken={authToken}
        conversationId={conversationId}
        onClose={() => setInlineImagePreview(null)}
      />
    </article>
    </AutomationRunLinkContext.Provider>
  );
});
