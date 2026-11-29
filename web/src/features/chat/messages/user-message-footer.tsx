import { AlertCircle, Check, Copy, Pencil, RefreshCw, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';

import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { dispatchFillChatComposer } from '@/features/chat/composer/fill-composer-dispatch';
import type { Message } from '@/features/chat/messages/messages.types';
import { messageAttachmentsToWire } from '@/features/chat/messages/user-message-plain-text';
import type { ChatMessages } from '@/i18n/messages';
import { cn } from '@/lib/cn';
import { copyTextToClipboard } from '@/lib/copy-to-clipboard';
import { interaction } from '@/lib/interaction';

const userMessageFooterAction = cn(
  'inline-flex h-8 shrink-0 items-center justify-center gap-1 rounded-md px-2 text-xs text-fg-muted transition-colors',
  'hover:bg-surface-hover hover:text-fg active:scale-[0.98]',
  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent',
  interaction.disabled,
);

const USER_MESSAGE_SENDING_DELAY_MS = 700;
const USER_MESSAGE_SENDING_EXIT_MS = 120;

export function UserMessageDeliveryAndActions({
  message,
  userCopyText,
  isStreaming,
  readonly,
  messageIndex,
  onDeleteRound,
  onRetryUserMessageRound,
  userMessageCanRetry,
  deleteRoundDisabled,
  onEditUserMessage,
  userMessageCanEdit,
  chatLabels,
  onOpenDeleteConfirm,
}: {
  message: Message;
  userCopyText: string;
  isStreaming: boolean;
  readonly: boolean;
  messageIndex?: number;
  onDeleteRound?: (messageIndex: number) => void;
  onRetryUserMessageRound?: (messageIndex: number) => void;
  userMessageCanRetry: boolean;
  deleteRoundDisabled: boolean;
  onEditUserMessage?: (message: Message, messageIndex: number) => void;
  userMessageCanEdit: boolean;
  chatLabels: ChatMessages;
  onOpenDeleteConfirm: () => void;
}) {
  const isUserMessageSending = message.deliveryStatus === 'sending';
  const isUserMessageFailed = message.deliveryStatus === 'failed';
  const [sendingIndicatorVisible, setSendingIndicatorVisible] = useState(false);
  const [sendingIndicatorExiting, setSendingIndicatorExiting] = useState(false);
  const [networkOffline, setNetworkOffline] = useState(
    () => typeof navigator !== 'undefined' && navigator.onLine === false,
  );
  const [copied, setCopied] = useState(false);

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

  const handleCopyUserMessage = useCallback(() => {
    if (!userCopyText) return;
    void copyTextToClipboard(userCopyText).then((ok) => {
      if (!ok) return;
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    });
  }, [userCopyText]);

  const showDeliveryStatus = isUserMessageFailed || sendingIndicatorVisible;
  const deliveryStatus = isUserMessageFailed ? 'failed' : 'sending';
  const retryDisabled = deleteRoundDisabled || !userMessageCanRetry;

  return (
    <>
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
              ? chatLabels.userMessageSendFailed
              : networkOffline && isUserMessageSending
                ? chatLabels.userMessageWaitingForNetwork
                : chatLabels.userMessageSending}
          </span>
          {isUserMessageFailed && onRetryUserMessageRound && messageIndex != null ? (
            <button
              type="button"
              className="rounded-md px-1.5 py-0.5 font-medium text-danger underline-offset-2 hover:bg-danger/10 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-danger/40"
              onClick={() => onRetryUserMessageRound(messageIndex)}
            >
              {chatLabels.userMessageRetry}
            </button>
          ) : null}
        </div>
      ) : null}

      {!isStreaming && !readonly ? (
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
                  ? chatLabels.userMessageActionsWait
                  : !userMessageCanRetry
                    ? chatLabels.userMessageRetryDisabledHint
                    : chatLabels.userMessageRetry
              }
              aria-label={chatLabels.userMessageRetry}
            >
              <RefreshCw className="size-3.5 shrink-0" strokeWidth={1.75} aria-hidden />
              <span className="max-w-[4.5rem] truncate sm:max-w-none">{chatLabels.userMessageRetry}</span>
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
            title={
              userMessageCanEdit
                ? deleteRoundDisabled
                  ? chatLabels.userMessageStopAndEdit
                  : chatLabels.userMessageEdit
                : chatLabels.userMessageEditDisabledHint
            }
            aria-label={chatLabels.userMessageEdit}
          >
            <Pencil className="size-3.5" strokeWidth={1.75} aria-hidden />
          </button>
          <button
            type="button"
            className={cn(userMessageFooterAction, 'size-8 px-0')}
            onClick={handleCopyUserMessage}
            disabled={!userCopyText}
            title={copied ? chatLabels.messageCopied : chatLabels.userMessageCopy}
            aria-label={copied ? chatLabels.messageCopied : chatLabels.userMessageCopy}
          >
            {copied ? (
              <Check className="size-3.5 text-fg-muted" strokeWidth={1.75} aria-hidden />
            ) : (
              <Copy className="size-3.5" strokeWidth={1.75} aria-hidden />
            )}
          </button>
          {onDeleteRound && messageIndex != null && !deleteRoundDisabled ? (
            <button
              type="button"
              className={cn(userMessageFooterAction, 'size-8 px-0 hover:text-red-500 dark:hover:text-red-400')}
              onClick={onOpenDeleteConfirm}
              title={chatLabels.userMessageDelete}
              aria-label={chatLabels.userMessageDelete}
            >
              <Trash2 className="size-3.5" strokeWidth={1.75} aria-hidden />
            </button>
          ) : null}
        </div>
      ) : null}
    </>
  );
}

export function UserMessageDeleteDialog({
  open,
  chatLabels,
  onConfirm,
  onCancel,
}: {
  open: boolean;
  chatLabels: ChatMessages;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  if (!open) return null;
  return (
    <ConfirmDialog
      open={open}
      title={chatLabels.userMessageDeleteConfirmTitle}
      description={chatLabels.userMessageDeleteConfirm}
      confirmLabel={chatLabels.userMessageDeleteOk}
      cancelLabel={chatLabels.userMessageDeleteCancel}
      destructive
      onConfirm={onConfirm}
      onCancel={onCancel}
    />
  );
}
