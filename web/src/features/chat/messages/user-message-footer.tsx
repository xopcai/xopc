import { AlertCircle, Check, Copy, CornerDownRight, CornerUpLeft, GitBranch, Loader2, Pencil, RefreshCw, Trash2 } from 'lucide-react';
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
  onReplyMessage,
  onForkEditUserMessage,
  forkEditPreviousTurnId = null,
  isEditing = false,
  isStoppingForEdit = false,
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
  onReplyMessage?: (message: Message) => void;
  onForkEditUserMessage?: (message: Message, previousTurnId: string | null) => Promise<void> | void;
  forkEditPreviousTurnId?: string | null;
  isEditing?: boolean;
  isStoppingForEdit?: boolean;
  chatLabels: ChatMessages;
  onOpenDeleteConfirm: () => void;
}) {
  const isUserMessageSending = message.deliveryStatus === 'sending';
  const isUserMessageFailed = message.deliveryStatus === 'failed';
  const isPendingSteer = Boolean(message.pendingSteer);
  const [sendingIndicatorVisible, setSendingIndicatorVisible] = useState(false);
  const [sendingIndicatorExiting, setSendingIndicatorExiting] = useState(false);
  const [forkEditBusy, setForkEditBusy] = useState(false);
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

  const handleForkEdit = useCallback(() => {
    if (!onForkEditUserMessage || forkEditBusy) return;
    setForkEditBusy(true);
    void Promise.resolve(onForkEditUserMessage(message, forkEditPreviousTurnId))
      .catch(() => {})
      .finally(() => setForkEditBusy(false));
  }, [forkEditBusy, forkEditPreviousTurnId, message, onForkEditUserMessage]);

  const showDeliveryStatus = isUserMessageFailed || sendingIndicatorVisible;
  const deliveryStatus = isUserMessageFailed ? 'failed' : 'sending';
  const retryDisabled = deleteRoundDisabled || !userMessageCanRetry;
  const hasMessagePayload = Boolean(
    userCopyText || message.attachments?.length || message.contextRefs?.length,
  );
  const canForkEdit = !userMessageCanEdit && Boolean(onForkEditUserMessage) && hasMessagePayload && !deleteRoundDisabled;
  const keepActionsVisible = isEditing || isStoppingForEdit || forkEditBusy;

  return (
    <>
      {isPendingSteer ? (
        <div
          data-delivery-status="steering"
          role="status"
          aria-live="polite"
          className="mt-1 flex min-h-5 items-center justify-end gap-1 pe-1 text-xs text-accent-fg"
        >
          <CornerDownRight className="size-3 shrink-0" strokeWidth={1.75} aria-hidden />
          <span>{chatLabels.userMessageSteeringStatus}</span>
        </div>
      ) : null}

      {isEditing && !isPendingSteer ? (
        <div
          data-user-message-editing-badge
          role="status"
          aria-live="polite"
          className="mt-1 flex min-h-5 items-center justify-end gap-1 pe-1 text-xs font-medium text-accent-fg"
        >
          <Pencil className="size-3 shrink-0" strokeWidth={1.75} aria-hidden />
          <span>{chatLabels.userMessageEditingBadge}</span>
        </div>
      ) : null}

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
            keepActionsVisible
              ? 'pointer-events-auto opacity-100'
              : 'pointer-events-none opacity-0 transition-opacity duration-150 ease-out group-hover/msg:pointer-events-auto group-hover/msg:opacity-100 group-focus-within/msg:pointer-events-auto group-focus-within/msg:opacity-100 [@media(hover:none)_and_(pointer:coarse)]:pointer-events-auto [@media(hover:none)_and_(pointer:coarse)]:opacity-100',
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
          {canForkEdit ? (
            <button
              type="button"
              className={cn(userMessageFooterAction, 'size-8 px-0')}
              onClick={handleForkEdit}
              disabled={forkEditBusy}
              aria-busy={forkEditBusy || undefined}
              title={chatLabels.userMessageForkAndEdit}
              aria-label={chatLabels.userMessageForkAndEdit}
            >
              {forkEditBusy ? (
                <Loader2 className="size-3.5 animate-spin" strokeWidth={1.75} aria-hidden />
              ) : (
                <GitBranch className="size-3.5" strokeWidth={1.75} aria-hidden />
              )}
            </button>
          ) : (
            <button
              type="button"
              className={cn(userMessageFooterAction, 'size-8 px-0')}
              onClick={() => {
                if (isStoppingForEdit) return;
                if (onEditUserMessage && messageIndex != null) {
                  onEditUserMessage(message, messageIndex);
                  return;
                }
                dispatchFillChatComposer(userCopyText, messageAttachmentsToWire(message.attachments));
              }}
              disabled={!hasMessagePayload || !userMessageCanEdit || isStoppingForEdit}
              aria-busy={isStoppingForEdit || undefined}
              title={
                isStoppingForEdit
                  ? chatLabels.inputStoppingForEdit
                  : userMessageCanEdit
                    ? deleteRoundDisabled
                      ? chatLabels.userMessageStopAndEdit
                      : chatLabels.userMessageEdit
                    : chatLabels.userMessageEditDisabledHint
              }
              aria-label={isStoppingForEdit ? chatLabels.inputStoppingForEdit : chatLabels.userMessageEdit}
            >
              {isStoppingForEdit ? (
                <Loader2 className="size-3.5 animate-spin" strokeWidth={1.75} aria-hidden />
              ) : (
                <Pencil className="size-3.5" strokeWidth={1.75} aria-hidden />
              )}
            </button>
          )}
          {onReplyMessage ? (
            <button
              type="button"
              className={cn(userMessageFooterAction, 'size-8 px-0')}
              onClick={() => onReplyMessage(message)}
              title={chatLabels.messageReply}
              aria-label={chatLabels.messageReply}
            >
              <CornerUpLeft className="size-3.5" strokeWidth={1.75} aria-hidden />
            </button>
          ) : null}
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
              className={cn(userMessageFooterAction, 'size-8 px-0 hover:text-danger-fg')}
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
