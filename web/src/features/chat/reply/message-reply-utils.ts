import {
  truncateReplyPreview,
  type MessageReplyTo,
  type MessageReplyToInput,
} from '@xopcai/gateway-contract';

import type { Message, MessageAttachment } from '@/features/chat/messages/messages.types';

export interface ComposerReplyTarget {
  messageId?: string;
  clientMessageId?: string;
  role: 'user' | 'assistant';
  authorName?: string;
  preview: string;
  mediaSummary?: string;
}

function summarizeAttachments(attachments?: readonly MessageAttachment[]): string | undefined {
  if (!attachments?.length) return undefined;
  let images = 0;
  let audios = 0;
  let videos = 0;
  const files: string[] = [];
  for (const att of attachments) {
    const type = (att.type || '').toLowerCase();
    const mime = (att.mimeType || '').toLowerCase();
    if (type === 'image' || mime.startsWith('image/')) images += 1;
    else if (type === 'audio' || type === 'voice' || mime.startsWith('audio/')) audios += 1;
    else if (type === 'video' || mime.startsWith('video/')) videos += 1;
    else files.push(att.name?.trim() || 'File');
  }
  const parts: string[] = [];
  if (images > 0) parts.push(images === 1 ? '[Image]' : `[${images} Images]`);
  if (audios > 0) parts.push(audios === 1 ? '[Audio]' : `[${audios} Audio]`);
  if (videos > 0) parts.push(videos === 1 ? '[Video]' : `[${videos} Videos]`);
  if (files.length === 1) parts.push(`[File: ${files[0]}]`);
  else if (files.length > 1) parts.push(`[${files.length} Files]`);
  return parts.length > 0 ? parts.join(' ') : undefined;
}

function extractMessageText(message: Message): string {
  const parts: string[] = [];
  for (const block of message.content) {
    if (block.type === 'text' && typeof block.text === 'string' && block.text.trim()) {
      parts.push(block.text.trim());
    }
  }
  return parts.join(' ');
}

/** Build a quotable reply target from a chat message, or null when the message cannot be quoted yet. */
export function buildReplyTargetFromMessage(
  message: Message,
  options?: { assistantName?: string },
): ComposerReplyTarget | null {
  if (message.role !== 'user' && message.role !== 'assistant') return null;
  if (message.deliveryStatus === 'failed') return null;

  const messageId = message.transcriptEntryId?.trim() || undefined;
  const clientMessageId = message.role === 'user'
    ? (message.clientMessageId?.trim() || undefined)
    : undefined;
  if (!messageId && !clientMessageId) return null;

  const text = extractMessageText(message);
  const mediaSummary = summarizeAttachments(message.attachments);
  const preview = truncateReplyPreview(text || mediaSummary || '');
  if (!preview && !mediaSummary) return null;

  return {
    ...(messageId ? { messageId } : {}),
    ...(clientMessageId ? { clientMessageId } : {}),
    role: message.role,
    ...(message.role === 'assistant' && options?.assistantName?.trim()
      ? { authorName: options.assistantName.trim() }
      : {}),
    preview: preview || mediaSummary || '',
    ...(mediaSummary ? { mediaSummary } : {}),
  };
}

export function toWireReplyTo(target: ComposerReplyTarget | null | undefined): MessageReplyToInput | undefined {
  if (!target) return undefined;
  const messageId = target.messageId?.trim() || undefined;
  const clientMessageId = target.clientMessageId?.trim() || undefined;
  if (!messageId && !clientMessageId) return undefined;
  return {
    ...(messageId ? { messageId } : {}),
    ...(clientMessageId ? { clientMessageId } : {}),
  };
}

export function toOptimisticReplyTo(target: ComposerReplyTarget | null | undefined): MessageReplyTo | undefined {
  if (!target) return undefined;
  const id = target.messageId?.trim() || target.clientMessageId?.trim();
  if (!id) return undefined;
  return {
    messageId: id,
    role: target.role,
    ...(target.authorName ? { authorName: target.authorName } : {}),
    preview: target.preview,
    ...(target.mediaSummary ? { mediaSummary: target.mediaSummary } : {}),
  };
}

export function findMessageIndexByReplyId(messages: readonly Message[], targetMessageId: string): number {
  const id = targetMessageId.trim();
  if (!id) return -1;
  return messages.findIndex(
    (msg) => msg.transcriptEntryId === id || msg.clientMessageId === id,
  );
}
