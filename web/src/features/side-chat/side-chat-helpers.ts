import type { ClarificationPresentation } from '@xopcai/gateway-contract';
import { parseUserTurnDocument } from '@xopcai/gateway-contract';

import type { Attachment } from '@/features/chat/attachments/attachment-utils';
import { COMPOSER_INPUT_HISTORY_MAX } from '@/features/chat/composer/composer-input-history';
import type { ComposerContextRef, ComposerSendHandler } from '@/features/chat/composer/composer.types';
import type { Message } from '@/features/chat/messages/messages.types';
import type { AtMentionItemKind } from '@/features/chat/palette/at-mention-api';
import type { SideChatMessages } from '@/i18n/messages';

export type SideChatClarifyPrompt = ClarificationPresentation & {
  requestId: string;
  kind: 'input' | 'approval';
  question: string;
  expiresAt?: number;
};

export type SideChatFailure = {
  status?: number;
  body?: { code?: unknown; reason?: unknown; error?: unknown };
};

const SIDE_CHAT_CLOSE_CONFIRM_DISABLED_KEY = 'xopc:side-chat-close-confirm-disabled:v1';

export const loadNoOlderSideChatMessages = () => {};
export const EMPTY_SIDE_CHAT_ATTACHMENTS: Attachment[] = [];
export const EMPTY_SIDE_CHAT_CONTEXT_REFS: ComposerContextRef[] = [];
export const SIDE_CHAT_AT_MENTION_KINDS: ReadonlySet<AtMentionItemKind> = new Set(['file', 'skill']);
export const ignoreSideChatSend: ComposerSendHandler = () => undefined;
export const ignoreSideChatContextRef = () => null;
export const noop = () => {};

export function isSideChatCloseConfirmDisabled(): boolean {
  try {
    return localStorage.getItem(SIDE_CHAT_CLOSE_CONFIRM_DISABLED_KEY) === 'true';
  } catch {
    return false;
  }
}

export function disableSideChatCloseConfirm(): void {
  try {
    localStorage.setItem(SIDE_CHAT_CLOSE_CONFIRM_DISABLED_KEY, 'true');
  } catch {
    // Closing the side chat should still work when preferences cannot be persisted.
  }
}

export function userMessageText(message: Message): string {
  if (message.role !== 'user') return '';
  return message.content
    .filter((block): block is Extract<Message['content'][number], { type: 'text' }> => block.type === 'text')
    .map((block) => block.text)
    .join('\n')
    .trim();
}

export function buildSideChatInputHistory(messages: readonly Message[]): string[] {
  const history: string[] = [];
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const text = userMessageText(messages[i]);
    if (!text || parseUserTurnDocument(text)) continue;
    if (history[history.length - 1] === text) continue;
    history.push(text);
    if (history.length >= COMPOSER_INPUT_HISTORY_MAX) break;
  }
  return history;
}

export function sameStringList(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((value, index) => value === b[index]);
}

export function attachmentNames(message: Message): string {
  return (message.attachments ?? []).map((attachment) => attachment.name ?? '').filter(Boolean).join('\n');
}

export function isConfirmedSideChatExpired(cause: unknown): boolean {
  const failure = cause as SideChatFailure | null;
  return failure?.body?.code === 'EXPIRED' || failure?.status === 410;
}

export function isConfirmedSideChatNotFound(cause: unknown): boolean {
  const failure = cause as SideChatFailure | null;
  return failure?.body?.code === 'NOT_FOUND';
}

export function isRetryableSideChatFailure(cause: unknown): boolean {
  const failure = cause as SideChatFailure | null;
  const status = failure?.status;
  if (status === undefined || status >= 500 || status === 408 || status === 429) return true;
  // Reverse proxies such as FRP (frps) return HTTP 404 without a Gateway error code
  // while the tunnel is momentarily disconnected or reconnecting.
  return status === 404 && !failure?.body?.code;
}

export function sideChatErrorMessage(cause: unknown, m: SideChatMessages): string {
  const code = (cause as { body?: { code?: unknown } } | null)?.body?.code;
  if (code === 'INVALID_REQUEST') {
    const detail = (cause as { body?: { error?: unknown } })?.body?.error;
    if (detail === 'clientInstanceId is required') return m.errorClientIdentity;
    return typeof detail === 'string' && detail.trim() ? `${m.errorInvalidRequest} ${detail}` : m.errorInvalidRequest;
  }
  if (code === 'NOT_FOUND') return m.errorNotFound;
  if (code === 'CONFLICT') return m.errorConflict;
  if (code === 'LIMIT_REACHED') return m.errorLimitReached;
  if (code === 'CAPACITY_REACHED') return m.errorCapacity;
  if (code === 'PARENT_NOT_FOUND') return m.parentMissing;
  if (code === 'INTERNAL_ERROR') return m.failed;
  return cause instanceof Error ? cause.message : String(cause);
}

export function reconcilePendingUserMessages(
  loaded: Message[],
  pending: Map<string, Message>,
  pendingSteerIds?: Set<string>,
): Message[] {
  const next = [...loaded];
  for (const [id, optimistic] of pending) {
    const text = userMessageText(optimistic);
    const names = attachmentNames(optimistic);
    const timestamp = optimistic.timestamp ?? 0;
    const confirmed = next.some((message) => (
      message.role === 'user'
      && (
        (Boolean(optimistic.clientMessageId) && message.clientMessageId === optimistic.clientMessageId)
        || (
          userMessageText(message) === text
          && attachmentNames(message) === names
          && Math.abs((message.timestamp ?? timestamp) - timestamp) < 60_000
        )
      )
    ));
    if (confirmed) {
      pending.delete(id);
      if (optimistic.clientMessageId) pendingSteerIds?.delete(optimistic.clientMessageId);
      continue;
    }
    const insertAt = next.findIndex((message) => (message.timestamp ?? Number.POSITIVE_INFINITY) > timestamp);
    if (insertAt < 0) next.push(optimistic);
    else next.splice(insertAt, 0, optimistic);
  }
  return next;
}
