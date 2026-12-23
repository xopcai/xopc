import { z } from 'zod';

/** Client-supplied reference identifying the message being replied to. */
export const messageReplyToInputSchema = z.strictObject({
  messageId: z.string().trim().min(1).max(128).optional(),
  clientMessageId: z.string().trim().min(1).max(128).optional(),
}).refine(
  (value) => Boolean(value.messageId || value.clientMessageId),
  { message: 'replyTo requires messageId or clientMessageId' },
);
export type MessageReplyToInput = z.infer<typeof messageReplyToInputSchema>;

/** Client-facing frozen snapshot of a quoted message. */
export const messageReplyToSchema = z.object({
  messageId: z.string().min(1),
  role: z.enum(['user', 'assistant']),
  authorName: z.string().optional(),
  preview: z.string(),
  mediaSummary: z.string().optional(),
  unavailable: z.boolean().optional(),
});
export type MessageReplyTo = z.infer<typeof messageReplyToSchema>;

/** Server-persisted snapshot including a bounded excerpt for LLM context replay. */
export const resolvedMessageReplyToSchema = messageReplyToSchema.extend({
  excerpt: z.string().optional(),
});
export type ResolvedMessageReplyTo = z.infer<typeof resolvedMessageReplyToSchema>;

export const MESSAGE_REPLY_PREVIEW_MAX_CHARS = 140;
export const MESSAGE_REPLY_EXCERPT_MAX_CHARS = 1_200;

/** Whitelist and normalize a replyTo snapshot for client display (strips LLM-only excerpt). */
export function toDisplayMessageReplyTo(value: unknown): MessageReplyTo | undefined {
  const parsed = messageReplyToSchema.safeParse(value);
  if (!parsed.success) return undefined;
  const data = parsed.data;
  return {
    messageId: data.messageId,
    role: data.role,
    ...(data.authorName ? { authorName: data.authorName } : {}),
    preview: data.preview,
    ...(data.mediaSummary ? { mediaSummary: data.mediaSummary } : {}),
    ...(data.unavailable ? { unavailable: true } : {}),
  };
}

/** Parse a server-stored replyTo snapshot (preserving optional excerpt). */
export function parseResolvedMessageReplyTo(value: unknown): ResolvedMessageReplyTo | undefined {
  const parsed = resolvedMessageReplyToSchema.safeParse(value);
  return parsed.success ? parsed.data : undefined;
}

/** Build a compact single-line preview suitable for composer reply bars and quote blocks. */
export function truncateReplyPreview(text: string, maxChars = MESSAGE_REPLY_PREVIEW_MAX_CHARS): string {
  const normalized = text.replace(/\s+/g, ' ').trim();
  if (normalized.length <= maxChars) return normalized;
  return `${normalized.slice(0, Math.max(1, maxChars - 1)).trimEnd()}…`;
}

/** Build a bounded excerpt for LLM context injection. */
export function truncateReplyExcerpt(text: string, maxChars = MESSAGE_REPLY_EXCERPT_MAX_CHARS): string {
  const normalized = text.trim();
  if (normalized.length <= maxChars) return normalized;
  return `${normalized.slice(0, maxChars).trimEnd()}\n[quoted message truncated]`;
}

function escapeXmlAttr(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/** Format a resolved quote snapshot as an explicit LLM-facing context block. */
export function formatQuotedMessageForLlm(replyTo: ResolvedMessageReplyTo): string {
  const attrs = [
    `role="${escapeXmlAttr(replyTo.role)}"`,
    `id="${escapeXmlAttr(replyTo.messageId)}"`,
    ...(replyTo.authorName ? [`author="${escapeXmlAttr(replyTo.authorName)}"`] : []),
  ].join(' ');
  const bodyParts: string[] = [];
  const text = (replyTo.excerpt ?? replyTo.preview).trim();
  if (text) bodyParts.push(text);
  if (replyTo.mediaSummary && (!text || !text.includes(replyTo.mediaSummary))) {
    bodyParts.push(replyTo.mediaSummary);
  }
  const body = bodyParts.join('\n') || (replyTo.unavailable ? '[Original message unavailable]' : '[Empty message]');
  return `<quoted_message ${attrs}>\nThe user is directly replying to this earlier message in the conversation:\n${body}\n</quoted_message>`;
}

const QUOTED_MESSAGE_ENVELOPE_RE = /^\s*<quoted_message\b[^>]*>[\s\S]*?<\/quoted_message>\s*/u;

/** Remove a leading `<quoted_message>` block if present in model-facing text. */
export function stripQuotedMessageEnvelope(text: string): string {
  if (!text.includes('<quoted_message')) return text;
  return text.replace(QUOTED_MESSAGE_ENVELOPE_RE, '');
}

/** Prepend `<quoted_message>` to user message content without mutating the input. */
export function prependQuotedMessageToContent<T extends string | unknown[]>(
  content: T,
  replyTo?: ResolvedMessageReplyTo,
): T {
  if (!replyTo) return content;
  const block = formatQuotedMessageForLlm(replyTo);
  if (typeof content === 'string') {
    if (content.trimStart().startsWith('<quoted_message ')) return content;
    return (content ? `${block}\n\n${content}` : block) as T;
  }
  if (!Array.isArray(content)) return content;
  const firstTextIndex = content.findIndex(
    (part) => Boolean(part && typeof part === 'object' && (part as { type?: unknown }).type === 'text' && typeof (part as { text?: unknown }).text === 'string'),
  );
  if (firstTextIndex >= 0) {
    const firstText = (content[firstTextIndex] as { text: string }).text;
    if (firstText.trimStart().startsWith('<quoted_message ')) return content;
    const next = [...content];
    next[firstTextIndex] = {
      ...(content[firstTextIndex] as Record<string, unknown>),
      text: firstText ? `${block}\n\n${firstText}` : block,
    };
    return next as T;
  }
  return [{ type: 'text', text: block }, ...content] as T;
}
