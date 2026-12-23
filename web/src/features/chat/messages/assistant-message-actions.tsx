import * as Popover from '@radix-ui/react-popover';
import {
  Archive,
  ArrowUpRight,
  BookOpen,
  Check,
  Copy,
  CornerUpLeft,
  FileCode2,
  FilePlus2,
  FileText,
  GitFork,
  ListTodo,
  MoreHorizontal,
  RefreshCw,
  ThumbsDown,
  ThumbsUp,
} from 'lucide-react';
import { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';

import { showComposerNotification } from '@/features/chat/composer/composer-notifications';
import { dispatchFillChatComposer } from '@/features/chat/composer/fill-composer-dispatch';
import { getAssistantCopyPlainText } from '@/features/chat/messages/assistant-copy-utils';
import { ChatActionTooltip, ChatActionTooltipProvider } from '@/features/chat/messages/chat-action-tooltip';
import { chatReadAloudInput, chatReadAloudSourceKey } from '@/features/chat/messages/chat-read-aloud';
import { MeasuringChatTail } from '@/features/chat/messages/measuring-chat-tail';
import type { Message } from '@/features/chat/messages/messages.types';
import {
  ResponseContextDialog,
  type ResponseUserContext,
} from '@/features/chat/messages/response-context-dialog';
import { saveReplyToSpace } from '@/features/space/space-api';
import { ReadAloudButton } from '@/features/voice/read-aloud-button';
import type { ChatMessages } from '@/i18n/messages';
import { cn } from '@/lib/cn';
import { copyTextToClipboard } from '@/lib/copy-to-clipboard';
import { fetchJson } from '@/lib/fetch';
import { interaction } from '@/lib/interaction';
import type { StoredLanguage } from '@/lib/storage';
import { apiUrl } from '@/lib/url';

export const assistantActionRowHeight = 'mt-1 min-h-11 shrink-0 sm:min-h-9';

const messageActionIconButton = cn(
  'inline-flex size-11 shrink-0 items-center justify-center rounded-lg sm:size-9',
  'text-fg-muted transition-colors transition-transform duration-150 ease-out',
  'hover:bg-surface-hover hover:text-fg active:scale-95',
  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent',
  interaction.disabled,
);

const RESPONSE_FEEDBACK_REASONS = [
  'misunderstood_intent',
  'incorrect',
  'did_not_act',
  'tone_mismatch',
  'too_verbose',
  'other',
] as const;

type ResponseFeedbackReason = (typeof RESPONSE_FEEDBACK_REASONS)[number];

export function AssistantMessageActions(props: Parameters<typeof AssistantActionControls>[0]) {
  // Hidden desktop menus and tooltips can mount with the second overscan pass.
  // Keep the same space on narrow panes and show touch actions immediately.
  const measuring = useContext(MeasuringChatTail);
  if (measuring && window.matchMedia?.('(hover: hover) and (pointer: fine)').matches) {
    return <div className={cn(assistantActionRowHeight, '@min-[42rem]/assistant-message:hidden')} aria-hidden />;
  }
  return <AssistantActionControls {...props} />;
}

function AssistantActionControls({
  rawMessage,
  message,
  copyMarkdown,
  messageIndex,
  conversationId,
  language,
  personal,
  spaceReference,
  spaceReferenceKey,
  spaceId,
  savedNoteHref,
  onSavedToSpace,
  onSaveAssistantAsNote,
  onSaveAssistantToSourceNote,
  onExtractAssistantTask,
  onForkAssistantTurn,
  onReplyMessage,
  responseFeedbackEnabled,
  chatLabels,
}: {
  rawMessage: Message;
  message: Message;
  copyMarkdown: string;
  messageIndex?: number;
  conversationId?: string | null;
  language: StoredLanguage;
  personal: boolean;
  spaceReference: { entryId?: string; turnId?: string } | null;
  spaceReferenceKey?: string;
  spaceId?: string;
  savedNoteHref?: string;
  onSavedToSpace: (entryKey: string, id: string) => void;
  onSaveAssistantAsNote?: (content: string) => Promise<{ id: string; href: string } | void> | void;
  onSaveAssistantToSourceNote?: (content: string) => Promise<void> | void;
  onExtractAssistantTask?: (content: string) => Promise<void> | void;
  onForkAssistantTurn?: (turnId: string) => Promise<void> | void;
  onReplyMessage?: (message: Message) => void;
  responseFeedbackEnabled: boolean;
  chatLabels: ChatMessages;
}) {
  const hasCopyableContent = Boolean(copyMarkdown);
  const readAloudSourceKey = useMemo(
    () => chatReadAloudSourceKey(rawMessage, messageIndex ?? 0, conversationId, personal),
    [rawMessage, messageIndex, conversationId, personal],
  );
  const resolveReadAloudInput = useCallback(
    () =>
      chatReadAloudInput(
        rawMessage,
        messageIndex ?? 0,
        conversationId,
        language,
        chatLabels.messageReadAloudTitle,
        personal,
      ),
    [rawMessage, messageIndex, conversationId, language, chatLabels.messageReadAloudTitle, personal],
  );

  const [copyFeedback, setCopyFeedback] = useState<'plain' | 'markdown' | null>(null);
  const [moreActionsOpen, setMoreActionsOpen] = useState(false);
  const [assistantActionFeedback, setAssistantActionFeedback] = useState<
    'create-note' | 'save-source-note' | 'extract-task' | null
  >(null);
  const [assistantActionBusy, setAssistantActionBusy] = useState<
    'create-note' | 'save-source-note' | 'extract-task' | null
  >(null);
  const [savingToSpace, setSavingToSpace] = useState(false);
  const [forkBusy, setForkBusy] = useState(false);
  const [responseFeedback, setResponseFeedback] = useState<'helpful' | 'not_helpful' | null>(null);
  const [responseFeedbackBusy, setResponseFeedbackBusy] = useState(false);
  const [responseFeedbackError, setResponseFeedbackError] = useState(false);
  const [responseFeedbackPromptOpen, setResponseFeedbackPromptOpen] = useState(false);
  const [responseFeedbackReason, setResponseFeedbackReason] = useState<ResponseFeedbackReason | null>(null);
  const [responsePersonalContext, setResponseUserContext] = useState<ResponseUserContext[]>([]);
  const [responseContextOpen, setResponseContextOpen] = useState(false);

  const saveToSpace = async () => {
    if (!conversationId || !spaceReference || !spaceReferenceKey || savingToSpace) return;
    setSavingToSpace(true);
    try {
      const target = spaceReference.entryId
        ? { entryId: spaceReference.entryId }
        : { turnId: spaceReference.turnId! };
      const { id } = await saveReplyToSpace(conversationId, target);
      onSavedToSpace(spaceReferenceKey, id);
      showComposerNotification(
        'success',
        language === 'zh' ? '已保存到资料库' : 'Saved to Space',
        undefined,
        {
          href: `/space?item=${encodeURIComponent(id)}`,
          actionLabel: language === 'zh' ? '去查看' : 'View',
        },
      );
    } catch (err) {
      showComposerNotification(
        'error',
        err instanceof Error && err.message.trim()
          ? (language === 'zh' ? `保存到资料库失败：${err.message}` : `Could not save to Space: ${err.message}`)
          : (language === 'zh' ? '保存到资料库失败，请重试' : 'Could not save to Space. Try again.'),
      );
    } finally {
      setSavingToSpace(false);
    }
  };

  const handleCopyPlain = useCallback(() => {
    if (!hasCopyableContent) return;
    const plainText = getAssistantCopyPlainText(message.content ?? []);
    if (!plainText) return;
    void copyTextToClipboard(plainText).then((ok) => {
      if (!ok) return;
      setCopyFeedback('plain');
      window.setTimeout(() => setCopyFeedback((f) => (f === 'plain' ? null : f)), 2000);
    });
  }, [hasCopyableContent, message.content]);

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
    if (!hasCopyableContent) return;
    if (!onExtractAssistantTask || assistantActionBusy) return;
    const plainText = getAssistantCopyPlainText(message.content ?? []);
    setAssistantActionBusy('extract-task');
    void Promise.resolve(onExtractAssistantTask(plainText || copyMarkdown))
      .then(() => {
        setAssistantActionFeedback('extract-task');
        window.setTimeout(
          () => setAssistantActionFeedback((f) => (f === 'extract-task' ? null : f)),
          2000,
        );
      })
      .catch(() => undefined)
      .finally(() => setAssistantActionBusy(null));
  }, [assistantActionBusy, copyMarkdown, hasCopyableContent, message.content, onExtractAssistantTask]);

  const handleForkAssistantTurn = useCallback(() => {
    if (!message.turnId || !onForkAssistantTurn || forkBusy) return;
    setForkBusy(true);
    void Promise.resolve(onForkAssistantTurn(message.turnId))
      .catch(() => undefined)
      .finally(() => setForkBusy(false));
  }, [forkBusy, message.turnId, onForkAssistantTurn]);

  const handleResponseFeedback = useCallback(
    (rating: 'helpful' | 'not_helpful', reason?: ResponseFeedbackReason) => {
      if (!message.turnId || responseFeedbackBusy) return;
      setResponseFeedbackBusy(true);
      setResponseFeedbackError(false);
      void fetchJson<{ ok: true }>(
        apiUrl(`/api/turns/${encodeURIComponent(message.turnId)}/execution-context/feedback`),
        {
          method: 'POST',
          body: JSON.stringify({
            rating: rating === 'helpful' ? 'helpful' : 'irrelevant',
            reason,
          }),
        },
      )
        .then(() => {
          setResponseFeedback(rating);
          setResponseFeedbackReason(reason ?? null);
          setResponseFeedbackPromptOpen(false);
        })
        .catch(() => setResponseFeedbackError(true))
        .finally(() => setResponseFeedbackBusy(false));
    },
    [message.turnId, responseFeedbackBusy],
  );

  const repairResponseFeedback = useCallback(() => {
    if (!responseFeedbackReason) return;
    dispatchFillChatComposer(chatLabels.messageFeedbackRepairPrompts[responseFeedbackReason]);
  }, [chatLabels.messageFeedbackRepairPrompts, responseFeedbackReason]);

  const feedbackAbortRef = useRef<AbortController | null>(null);
  const loadedTurnIdRef = useRef<string | null>(null);

  useEffect(() => {
    if (loadedTurnIdRef.current !== (message.turnId ?? null)) {
      feedbackAbortRef.current?.abort();
      feedbackAbortRef.current = null;
      loadedTurnIdRef.current = null;
      setResponseUserContext([]);
    }
  }, [message.turnId]);

  useEffect(() => {
    return () => {
      feedbackAbortRef.current?.abort();
      feedbackAbortRef.current = null;
    };
  }, []);

  const loadResponseFeedback = useCallback(() => {
    const turnId = message.turnId;
    if (!turnId || loadedTurnIdRef.current === turnId || responseFeedbackBusy) return;
    loadedTurnIdRef.current = turnId;
    feedbackAbortRef.current?.abort();
    const controller = new AbortController();
    feedbackAbortRef.current = controller;
    setResponseFeedbackBusy(true);
    void fetchJson<{
      resolvedItems: Array<{
        objectType: string;
        objectId: string;
        included: boolean;
        content: string;
        sourceLabel: string;
        origin: ResponseUserContext['origin'];
        docId?: string;
        docTitle?: string;
        sectionTitle?: string;
        entryKey?: string;
        entryDate?: string;
        sourceRef?: string;
      }>;
    }>(apiUrl(`/api/turns/${encodeURIComponent(turnId)}/execution-context`), { signal: controller.signal })
      .then((result) => {
        if (controller.signal.aborted) return;
        setResponseUserContext(
          result.resolvedItems
            .filter((item) => item.included)
            .map((item) => ({
              id: `${item.objectType}:${item.objectId}`,
              statement: item.content,
              origin: item.origin,
              sourceName: item.sourceLabel,
              docId: item.docId,
              docTitle: item.docTitle,
              sectionTitle: item.sectionTitle,
              entryKey: item.entryKey,
              entryDate: item.entryDate,
              sourceRef: item.sourceRef,
            })),
        );
      })
      .catch(() => undefined)
      .finally(() => {
        if (!controller.signal.aborted) {
          setResponseFeedbackBusy(false);
        }
      });
  }, [message.turnId, responseFeedbackBusy]);

  return (
    <>
      <ChatActionTooltipProvider>
        <div
          onMouseEnter={loadResponseFeedback}
          data-assistant-message-actions
          className={cn(
            assistantActionRowHeight,
            'flex items-center justify-end gap-1 overflow-visible transition-opacity duration-150 ease-out motion-reduce:transition-none',
            '@min-[42rem]/assistant-message:absolute @min-[42rem]/assistant-message:end-0 @min-[42rem]/assistant-message:bottom-0 @min-[42rem]/assistant-message:mt-0',
            'pointer-events-none opacity-0 group-hover/msg:pointer-events-auto group-hover/msg:opacity-100',
            'group-focus-within/msg:pointer-events-auto group-focus-within/msg:opacity-100',
            '[@media(hover:none)_and_(pointer:coarse)]:pointer-events-auto [@media(hover:none)_and_(pointer:coarse)]:opacity-100',
            (moreActionsOpen || responseFeedbackPromptOpen || responseFeedbackError)
              && 'pointer-events-auto opacity-100',
          )}
        >
          {onReplyMessage ? (
            <ChatActionTooltip label={chatLabels.messageReply}>
              <button
                type="button"
                className={messageActionIconButton}
                onClick={() => onReplyMessage(rawMessage)}
                aria-label={chatLabels.messageReply}
              >
                <CornerUpLeft className="size-4" strokeWidth={1.75} aria-hidden />
              </button>
            </ChatActionTooltip>
          ) : null}
          <ChatActionTooltip
            label={copyFeedback === 'plain' ? chatLabels.messageCopied : chatLabels.messageCopyPlainText}
          >
            <button
              type="button"
              className={messageActionIconButton}
              onClick={handleCopyPlain}
              disabled={!hasCopyableContent}
              aria-label={
                copyFeedback === 'plain' ? chatLabels.messageCopied : chatLabels.messageCopyPlainText
              }
            >
              {copyFeedback === 'plain' ? (
                <Check className="size-4 text-fg-muted" strokeWidth={1.75} aria-hidden />
              ) : (
                <Copy className="size-4" strokeWidth={1.75} aria-hidden />
              )}
            </button>
          </ChatActionTooltip>
          {readAloudSourceKey ? (
            <ChatActionTooltip label={chatLabels.messageReadAloud}>
              <ReadAloudButton
                input={resolveReadAloudInput}
                sourceKey={readAloudSourceKey}
                labels={{
                  read: chatLabels.messageReadAloud,
                  preparing: chatLabels.messageReadAloudPreparing,
                  pause: chatLabels.messageReadAloudPause,
                  resume: chatLabels.messageReadAloudResume,
                  retry: chatLabels.messageReadAloudRetry,
                }}
                hideNativeTitle
              />
            </ChatActionTooltip>
          ) : null}
          <Popover.Root
            open={moreActionsOpen}
            onOpenChange={(open) => {
              setMoreActionsOpen(open);
              if (open) loadResponseFeedback();
            }}
          >
            <ChatActionTooltip label={chatLabels.messageMoreActions}>
              <Popover.Trigger asChild>
                <button
                  type="button"
                  className={messageActionIconButton}
                  aria-label={chatLabels.messageMoreActions}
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
                    {copyFeedback === 'markdown'
                      ? chatLabels.messageCopied
                      : chatLabels.messageCopyMarkdown}
                  </button>
                </Popover.Close>
                {onForkAssistantTurn && message.turnId ? (
                  <Popover.Close asChild>
                    <button
                      type="button"
                      className="flex h-9 w-full items-center gap-2 rounded-lg px-2.5 text-left text-xs text-fg-muted hover:bg-surface-hover hover:text-fg"
                      onClick={handleForkAssistantTurn}
                      disabled={forkBusy}
                    >
                      <GitFork className="size-4" strokeWidth={1.75} aria-hidden />
                      {forkBusy ? chatLabels.messageForkCreating : chatLabels.messageForkFromHere}
                    </button>
                  </Popover.Close>
                ) : null}
                {spaceId ? (
                  <Popover.Close asChild>
                    <Link
                      to={`/space?item=${encodeURIComponent(spaceId)}`}
                      className="flex h-9 w-full items-center justify-between gap-2 rounded-lg px-2.5 text-left text-xs font-medium text-accent-fg hover:bg-surface-hover"
                    >
                      <span className="inline-flex min-w-0 items-center gap-2">
                        <Archive className="size-4 shrink-0" aria-hidden />
                        <span className="truncate">
                          {language === 'zh' ? '在资料库中查看' : 'View in Space'}
                        </span>
                      </span>
                      <ArrowUpRight className="size-3.5 shrink-0" strokeWidth={1.9} aria-hidden />
                    </Link>
                  </Popover.Close>
                ) : conversationId && spaceReference ? (
                  <Popover.Close asChild>
                    <button
                      type="button"
                      disabled={savingToSpace}
                      onClick={() => void saveToSpace()}
                      className="flex h-9 w-full items-center gap-2 rounded-lg px-2.5 text-left text-xs text-fg-muted hover:bg-surface-hover hover:text-fg"
                    >
                      <Archive className="size-4" aria-hidden />
                      {language === 'zh' ? '保存到资料库' : 'Save to Space'}
                    </button>
                  </Popover.Close>
                ) : null}
                {savedNoteHref ? (
                  <Popover.Close asChild>
                    <Link
                      to={savedNoteHref}
                      className="flex h-9 w-full items-center justify-between gap-2 rounded-lg px-2.5 text-left text-xs font-medium text-accent-fg hover:bg-surface-hover"
                    >
                      <span className="inline-flex min-w-0 items-center gap-2">
                        <FileText className="size-4 shrink-0" strokeWidth={1.75} aria-hidden />
                        <span className="truncate">
                          {language === 'zh' ? '查看已保存笔记' : 'Open saved note'}
                        </span>
                      </span>
                      <ArrowUpRight className="size-3.5 shrink-0" strokeWidth={1.9} aria-hidden />
                    </Link>
                  </Popover.Close>
                ) : onSaveAssistantAsNote ? (
                  <Popover.Close asChild>
                    <button
                      type="button"
                      className="flex h-9 w-full items-center gap-2 rounded-lg px-2.5 text-left text-xs text-fg-muted hover:bg-surface-hover hover:text-fg"
                      onClick={handleSaveAssistantAsNote}
                      disabled={assistantActionBusy !== null}
                    >
                      {assistantActionFeedback === 'create-note' ? (
                        <Check className="size-4" strokeWidth={1.75} aria-hidden />
                      ) : (
                        <FilePlus2 className="size-4" strokeWidth={1.75} aria-hidden />
                      )}
                      {assistantActionFeedback === 'create-note'
                        ? chatLabels.messageSavedToNote
                        : chatLabels.messageSaveToNote}
                    </button>
                  </Popover.Close>
                ) : null}
                {responseFeedbackEnabled && conversationId && message.timestamp ? (
                  <>
                    <div className="my-1 border-t border-edge-subtle" role="separator" />
                    <Popover.Close asChild>
                      <button
                        type="button"
                        className="flex h-9 w-full items-center gap-2 rounded-lg px-2.5 text-left text-xs text-fg-muted hover:bg-surface-hover hover:text-fg"
                        onClick={() => handleResponseFeedback('helpful')}
                        disabled={responseFeedbackBusy}
                        aria-pressed={responseFeedback === 'helpful'}
                      >
                        <ThumbsUp className="size-4" strokeWidth={1.75} aria-hidden />
                        {chatLabels.messageHelpful}
                      </button>
                    </Popover.Close>
                    <Popover.Close asChild>
                      <button
                        type="button"
                        className="flex h-9 w-full items-center gap-2 rounded-lg px-2.5 text-left text-xs text-fg-muted hover:bg-surface-hover hover:text-fg"
                        onClick={() => setResponseFeedbackPromptOpen((open) => !open)}
                        disabled={responseFeedbackBusy}
                        aria-pressed={responseFeedback === 'not_helpful'}
                      >
                        <ThumbsDown className="size-4" strokeWidth={1.75} aria-hidden />
                        {chatLabels.messageNotHelpful}
                      </button>
                    </Popover.Close>
                  </>
                ) : null}
                {responseFeedbackError ? (
                  <p className="px-2.5 py-1 text-xs text-danger" role="status">
                    {chatLabels.messageFeedbackUnavailable}
                  </p>
                ) : null}
                {responsePersonalContext.length > 0 ? (
                  <Popover.Close asChild>
                    <button
                      type="button"
                      className="flex h-9 w-full items-center gap-2 rounded-lg px-2.5 text-left text-xs text-fg-muted hover:bg-surface-hover hover:text-fg"
                      onClick={() => setResponseContextOpen(true)}
                      title={chatLabels.messageWhyThisAnswer}
                    >
                      <BookOpen className="size-4 shrink-0" strokeWidth={1.75} aria-hidden />
                      <span className="truncate">
                        {language === 'zh'
                          ? `参考了 ${responsePersonalContext.length} 条记忆`
                          : `Referenced ${responsePersonalContext.length} ${responsePersonalContext.length === 1 ? 'memory' : 'memories'}`}
                      </span>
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
                        ? chatLabels.messageSavedToSourceNote
                        : chatLabels.messageSaveToSourceNote}
                    </button>
                  </Popover.Close>
                ) : null}
                {onExtractAssistantTask ? (
                  <Popover.Close asChild>
                    <button
                      type="button"
                      className="flex h-9 w-full items-center gap-2 rounded-lg px-2.5 text-left text-xs text-fg-muted hover:bg-surface-hover hover:text-fg disabled:opacity-40"
                      onClick={handleExtractAssistantTask}
                      disabled={!hasCopyableContent || assistantActionBusy !== null}
                    >
                      {assistantActionFeedback === 'extract-task' ? (
                        <Check className="size-4" strokeWidth={1.75} aria-hidden />
                      ) : (
                        <ListTodo className="size-4" strokeWidth={1.75} aria-hidden />
                      )}
                      {assistantActionFeedback === 'extract-task'
                        ? chatLabels.messageTaskExtracted
                        : chatLabels.messageExtractTask}
                    </button>
                  </Popover.Close>
                ) : null}
              </Popover.Content>
            </Popover.Portal>
          </Popover.Root>
        </div>
      </ChatActionTooltipProvider>

      {responsePersonalContext.length > 0 ? (
        <ResponseContextDialog
          open={responseContextOpen}
          onOpenChange={setResponseContextOpen}
          items={responsePersonalContext}
          labels={{
            title: chatLabels.messageWhyThisAnswer,
            hint: chatLabels.messageWhyThisAnswerHint,
            close: chatLabels.messageContextClose,
            itemsSummary: chatLabels.messageContextItemsSummary,
            expandAll: chatLabels.messageContextExpandAll,
            collapseAll: chatLabels.messageContextCollapseAll,
            groupSummary: chatLabels.messageContextGroupSummary,
            origins: chatLabels.messageContextOrigins,
          }}
        />
      ) : null}

      {responseFeedbackPromptOpen ? (
        <div className="mt-2 w-full max-w-xl rounded-xl border border-edge-subtle bg-surface-panel p-3">
          <p className="text-sm font-medium text-fg">{chatLabels.messageFeedbackReasonTitle}</p>
          <p className="mt-0.5 text-xs text-fg-muted">{chatLabels.messageFeedbackReasonHint}</p>
          <div className="mt-2 flex flex-wrap gap-2">
            {RESPONSE_FEEDBACK_REASONS.map((reason) => (
              <button
                key={reason}
                type="button"
                className="rounded-lg border border-edge bg-surface-panel px-2.5 py-1.5 text-xs font-medium text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg"
                disabled={responseFeedbackBusy}
                onClick={() => handleResponseFeedback('not_helpful', reason)}
              >
                {chatLabels.messageFeedbackReasons[reason]}
              </button>
            ))}
          </div>
        </div>
      ) : null}

      {responseFeedback === 'not_helpful' && responseFeedbackReason ? (
        <button
          type="button"
          className="mt-2 inline-flex w-fit items-center gap-1.5 rounded-lg bg-accent-soft px-3 py-1.5 text-xs font-medium text-accent-fg hover:bg-accent-soft/80"
          onClick={repairResponseFeedback}
        >
          <RefreshCw className="size-3.5" strokeWidth={1.75} aria-hidden />
          {chatLabels.messageFeedbackRepair}
        </button>
      ) : null}
    </>
  );
}
