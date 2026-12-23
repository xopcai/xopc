import {
  PROACTIVE_MESSAGE_TYPE,
  TASK_RESULT_DELIVERY_TYPE,
  clarificationChoiceReceiptSchema,
  parseProactiveMessage,
  parseTaskResultDelivery,
  sanitizeAssistantOutput,
  stripUserMessageForDisplay,
  truncateReplyExcerpt,
  truncateReplyPreview,
  type MessageReplyToInput,
  type ResolvedMessageReplyTo,
} from '@xopcai/gateway-contract';

import { AgentCatalogRepository } from '../agent-catalog/repository.js';
import { getAssistantByConversation } from '../assistant/repository.js';
import { isXopcDatabaseOpen } from '../storage/sqlite/connection.js';
import { readCurrentTranscriptId } from '../storage/sqlite/session-instance-repository.js';
import { getSessionMetadata } from '../storage/sqlite/session-repository.js';
import { getSqliteDatabase } from '../storage/sqlite/transaction.js';
import { VOICE_CHAT_MESSAGE_TYPE } from './voice-transcript.js';

type MediaLike = {
  type?: unknown;
  name?: unknown;
  mimeType?: unknown;
};

function flattenContent(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  const parts: string[] = [];
  for (const block of content) {
    if (!block || typeof block !== 'object') continue;
    const rec = block as Record<string, unknown>;
    if (rec.type === 'text' && typeof rec.text === 'string') {
      parts.push(rec.text);
    }
  }
  return parts.join('\n');
}

function summarizeMediaList(media: unknown): string | undefined {
  if (!Array.isArray(media) || media.length === 0) return undefined;
  let images = 0;
  let audios = 0;
  let videos = 0;
  const fileNames: string[] = [];
  for (const item of media) {
    if (!item || typeof item !== 'object') continue;
    const entry = item as MediaLike;
    const type = typeof entry.type === 'string' ? entry.type.toLowerCase() : '';
    const mime = typeof entry.mimeType === 'string' ? entry.mimeType.toLowerCase() : '';
    if (type === 'image' || mime.startsWith('image/')) {
      images += 1;
    } else if (type === 'audio' || type === 'voice' || mime.startsWith('audio/')) {
      audios += 1;
    } else if (type === 'video' || mime.startsWith('video/')) {
      videos += 1;
    } else {
      const name = typeof entry.name === 'string' && entry.name.trim() ? entry.name.trim() : undefined;
      fileNames.push(name ?? 'File');
    }
  }
  const labels: string[] = [];
  if (images > 0) labels.push(images === 1 ? '[Image]' : `[${images} Images]`);
  if (audios > 0) labels.push(audios === 1 ? '[Audio]' : `[${audios} Audio]`);
  if (videos > 0) labels.push(videos === 1 ? '[Video]' : `[${videos} Videos]`);
  if (fileNames.length === 1) labels.push(`[File: ${fileNames[0]}]`);
  else if (fileNames.length > 1) labels.push(`[${fileNames.length} Files]`);
  return labels.length > 0 ? labels.join(' ') : undefined;
}

function resolveAssistantAuthorName(conversationId: string): string | undefined {
  try {
    const personal = getAssistantByConversation(conversationId);
    if (personal?.displayName?.trim()) return personal.displayName.trim();
    const session = getSessionMetadata(conversationId);
    const agentId = session?.agentId?.trim();
    if (!agentId) return undefined;
    const stored = new AgentCatalogRepository().get(agentId);
    return stored?.profile?.name?.trim() || undefined;
  } catch {
    return undefined;
  }
}

function extractEntryReplyData(
  entryId: string,
  rowRole: string | null,
  payload: Record<string, unknown>,
  assistantAuthorName?: string,
): ResolvedMessageReplyTo | null {
  if (rowRole === 'user' || payload.role === 'user') {
    const rawText = stripUserMessageForDisplay(flattenContent(payload.content));
    const mediaSummary = summarizeMediaList(payload.media ?? payload.attachments);
    const previewSource = rawText.trim() || mediaSummary || '';
    return {
      messageId: entryId,
      role: 'user',
      preview: truncateReplyPreview(previewSource),
      ...(rawText.trim() ? { excerpt: truncateReplyExcerpt(rawText) } : {}),
      ...(mediaSummary ? { mediaSummary } : {}),
    };
  }

  if (rowRole === 'assistant' || payload.role === 'assistant') {
    const rawText = sanitizeAssistantOutput(flattenContent(payload.content));
    const contentMedia = Array.isArray(payload.content)
      ? payload.content.filter((b) => b && typeof b === 'object' && ['image', 'audio', 'tts_audio', 'video'].includes(String((b as Record<string, unknown>).type)))
      : [];
    const mediaSummary = summarizeMediaList([
      ...(Array.isArray(payload.media) ? payload.media : []),
      ...contentMedia,
    ]);
    const previewSource = rawText.trim() || mediaSummary || '';
    return {
      messageId: entryId,
      role: 'assistant',
      ...(assistantAuthorName ? { authorName: assistantAuthorName } : {}),
      preview: truncateReplyPreview(previewSource),
      ...(rawText.trim() ? { excerpt: truncateReplyExcerpt(rawText) } : {}),
      ...(mediaSummary ? { mediaSummary } : {}),
    };
  }

  if (rowRole === 'custom' || payload.role === 'custom' || payload.type === 'custom_message') {
    const customType = typeof payload.customType === 'string' ? payload.customType.trim() : '';
    if (customType === PROACTIVE_MESSAGE_TYPE) {
      const msg = parseProactiveMessage(payload.details);
      if (!msg) return null;
      return {
        messageId: entryId,
        role: 'assistant',
        ...(assistantAuthorName ? { authorName: assistantAuthorName } : {}),
        preview: truncateReplyPreview(msg.text),
        ...(msg.text.trim() ? { excerpt: truncateReplyExcerpt(msg.text) } : {}),
      };
    }
    if (customType === TASK_RESULT_DELIVERY_TYPE) {
      const delivery = parseTaskResultDelivery(payload.details);
      if (!delivery) return null;
      const text = typeof payload.content === 'string' && payload.content.trim()
        ? payload.content
        : (delivery.text || delivery.outcome.summary || delivery.taskTitle);
      return {
        messageId: entryId,
        role: 'assistant',
        ...(assistantAuthorName ? { authorName: assistantAuthorName } : {}),
        preview: truncateReplyPreview(text),
        ...(text.trim() ? { excerpt: truncateReplyExcerpt(text) } : {}),
      };
    }
    if (customType === 'voice_omni_transcript' || customType === VOICE_CHAT_MESSAGE_TYPE) {
      const details = payload.details as Record<string, unknown> | undefined;
      if (details?.role !== 'user' && details?.role !== 'assistant') return null;
      const text = typeof payload.content === 'string' ? payload.content : '';
      return {
        messageId: entryId,
        role: details.role,
        ...(details.role === 'assistant' && assistantAuthorName ? { authorName: assistantAuthorName } : {}),
        preview: truncateReplyPreview(text),
        ...(text.trim() ? { excerpt: truncateReplyExcerpt(text) } : {}),
      };
    }
    if (customType === 'clarification_answers') {
      const details = payload.details as { choice?: unknown } | undefined;
      const parsed = clarificationChoiceReceiptSchema.safeParse(details?.choice);
      const label = parsed.success ? parsed.data.choices.find(choice => choice.id === parsed.data.choiceId)?.label : undefined;
      if (!label) return null;
      return {
        messageId: entryId,
        role: 'user',
        preview: truncateReplyPreview(label),
        excerpt: truncateReplyExcerpt(label),
      };
    }
    if (customType === 'task_allocation_status') {
      const text = typeof payload.content === 'string' ? payload.content : '';
      if (!text.trim()) return null;
      return {
        messageId: entryId,
        role: 'assistant',
        ...(assistantAuthorName ? { authorName: assistantAuthorName } : {}),
        preview: truncateReplyPreview(text),
        excerpt: truncateReplyExcerpt(text),
      };
    }
  }

  return null;
}

/**
 * Resolve a client-supplied `replyTo` reference against the active transcript in SQLite.
 * Returns a server-authoritative frozen snapshot, or `null` if the referenced message
 * does not exist in this conversation's transcript.
 */
export function resolveReplyToInTranscript(
  conversationId: string,
  ref: MessageReplyToInput,
  opts?: { expectedTranscriptId?: string },
): ResolvedMessageReplyTo | null {
  if (!isXopcDatabaseOpen()) return null;
  const db = getSqliteDatabase();
  const transcriptId = opts?.expectedTranscriptId ?? readCurrentTranscriptId(db, conversationId);
  if (!transcriptId) return null;

  type Row = { entry_id: string; role: string | null; payload_json: string };
  let row: Row | undefined;

  if (ref.messageId) {
    row = db.prepare(
      `SELECT entry_id, role, payload_json
       FROM transcript_entries
       WHERE transcript_id = ? AND entry_id = ? AND entry_kind = 'message'
       LIMIT 1`,
    ).get(transcriptId, ref.messageId) as Row | undefined;
  }

  if (!row && ref.clientMessageId) {
    row = db.prepare(
      `SELECT entry_id, role, payload_json
       FROM transcript_entries
       WHERE transcript_id = ? AND entry_kind = 'message' AND role = 'user'
         AND json_extract(payload_json, '$.metadata.clientMessageId') = ?
       ORDER BY seq DESC
       LIMIT 1`,
    ).get(transcriptId, ref.clientMessageId) as Row | undefined;
  }

  // Also allow matching messageId as a clientMessageId fallback (e.g. optimistic user message).
  if (!row && ref.messageId) {
    row = db.prepare(
      `SELECT entry_id, role, payload_json
       FROM transcript_entries
       WHERE transcript_id = ? AND entry_kind = 'message' AND role = 'user'
         AND json_extract(payload_json, '$.metadata.clientMessageId') = ?
       ORDER BY seq DESC
       LIMIT 1`,
    ).get(transcriptId, ref.messageId) as Row | undefined;
  }

  if (row) {
    try {
      const payload = JSON.parse(row.payload_json) as Record<string, unknown>;
      const assistantAuthorName = resolveAssistantAuthorName(conversationId);
      return extractEntryReplyData(row.entry_id, row.role, payload, assistantAuthorName);
    } catch {
      return null;
    }
  }

  // Fallback for an in-flight / queued user input that hasn't landed in transcript_entries yet.
  const lookupClientId = ref.clientMessageId ?? ref.messageId;
  if (lookupClientId) {
    const queued = db.prepare(
      `SELECT client_message_id, content, attachments_json
       FROM session_inputs
       WHERE conversation_id = ? AND client_message_id = ? AND kind = 'message'
       LIMIT 1`,
    ).get(conversationId, lookupClientId) as { client_message_id: string; content: string; attachments_json: string | null } | undefined;
    if (queued) {
      const rawText = stripUserMessageForDisplay(queued.content);
      let attachments: unknown;
      try {
        attachments = queued.attachments_json ? JSON.parse(queued.attachments_json) : undefined;
      } catch {
        attachments = undefined;
      }
      const mediaSummary = summarizeMediaList(attachments);
      return {
        messageId: queued.client_message_id,
        role: 'user',
        preview: truncateReplyPreview(rawText.trim() || mediaSummary || ''),
        ...(rawText.trim() ? { excerpt: truncateReplyExcerpt(rawText) } : {}),
        ...(mediaSummary ? { mediaSummary } : {}),
      };
    }
  }

  return null;
}
