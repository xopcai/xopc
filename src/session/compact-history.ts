import { parseProductDeliveryEnvelope, parseProductDeliveryText, sanitizeAssistantOutput, type ProductDeliveryEnvelope } from '@xopcai/gateway-contract';
import { stripLeadingAssistantReasoning } from './assistant-reasoning-text.js';
import { extractGeneratedMediaId, projectToolWaitDetails, type ClientHistoryMessage } from './client-history.js';

export function conciseProgress(text: string): string {
  const plain = text.replace(/\s+/g, ' ').trim();
  return plain.length > 160 ? plain.slice(0, 159) + '…' : plain;
}

function parseProductDeliveryJson(text: string): ProductDeliveryEnvelope | null {
  const trimmed = text.trim();
  if (!trimmed.startsWith('{') || !trimmed.includes('"delivery"')) return null;
  try {
    const parsed = JSON.parse(trimmed) as { delivery?: unknown };
    return parseProductDeliveryEnvelope(parsed?.delivery);
  } catch {
    return null;
  }
}

export function productDeliveries(result: unknown): ProductDeliveryEnvelope[] {
  if (!result || typeof result !== 'object') return [];
  const value = result as Record<string, unknown>;
  const details = value.details as Record<string, unknown> | undefined;
  const text = typeof value.text === 'string' ? value.text : typeof value.result === 'string' ? value.result
    : Array.isArray(value.content) ? value.content.filter(b => b?.type === 'text').map(b => b.text).join('\n') : '';
  const delivery = parseProductDeliveryEnvelope(details?.delivery) ?? parseProductDeliveryEnvelope(details)
    ?? parseProductDeliveryText(text)
    ?? parseProductDeliveryJson(text);
  if (!delivery || (delivery.operation === 'opened' && delivery.presentation?.kind === 'table')) {
    return [];
  }
  return [delivery];
}

function personalReplyText(message: ClientHistoryMessage): string {
  const hasTools = !!message.toolCalls?.length;
  const blocks = Array.isArray(message.rawContent) ? message.rawContent.flatMap(block => {
    if (!block || typeof block !== 'object') return [];
    const value = block as { type?: string; text?: string; presentation?: string };
    return value.type === 'text' && typeof value.text === 'string' ? [value] : [];
  }) : [];
  const text = blocks.length
    ? blocks.filter(block => block.presentation === 'answer' || (!hasTools && block.presentation === undefined))
      .map(block => block.text).join('')
    : hasTools ? '' : message.content;
  return sanitizeAssistantOutput(stripLeadingAssistantReasoning(text));
}

/** Transport-only projection: stored transcripts and default clients remain unchanged. */
export function compactHistory(messages: ClientHistoryMessage[], personal = false): ClientHistoryMessage[] {
  const contents = messages.map(message => {
    if (message.role === 'assistant' && personal) return personalReplyText(message);
    if (message.role === 'assistant') {
      const cleaned = sanitizeAssistantOutput(message.content);
      return message.toolCalls?.length ? conciseProgress(cleaned) : cleaned;
    }
    return message.toolCalls?.length ? conciseProgress(message.content) : message.content;
  });
  const replyIndex = new Map<string, number>();
  const mediaByReply = new Map<number, Set<string>>();
  const seenMedia = new Set<string>();
  messages.forEach((message, index) => {
    if (message.role === 'assistant' && message.turnId && contents[index].trim() && (personal || !message.toolCalls?.length)) {
      replyIndex.set(message.turnId, index);
    }
  });
  messages.forEach((message, index) => {
    for (const call of message.toolCalls ?? []) {
      const id = extractGeneratedMediaId(call);
      if (!id || seenMedia.has(id)) continue;
      seenMedia.add(id);
      const target = (message.turnId ? replyIndex.get(message.turnId) : undefined) ?? index;
      const ids = mediaByReply.get(target) ?? new Set<string>();
      ids.add(id);
      mediaByReply.set(target, ids);
    }
  });
  return messages.flatMap((message, index) => {
    if (message.role === 'system') return [];
    if (message.role === 'user') return [message];
    const narration = !(personal && message.role === 'assistant') && !!message.toolCalls?.length;
    const content = contents[index];
    const raw = Array.isArray(message.rawContent) ? message.rawContent : [];
    const mediaAndReview = raw.filter(block => block && typeof block === 'object'
      && ['image', 'audio', 'tts_audio', 'review'].includes(String((block as Record<string, unknown>).type)));
    const deliveries = (message.toolCalls ?? []).filter(call => !call.isError).flatMap(productDeliveries);
    const activities = (message.toolCalls ?? []).map((call, index) => {
      const waiting = projectToolWaitDetails(call.details);
      return { type: 'tool_use',
        id: call.id ?? `${message.id ?? message.turnId ?? message.timestamp ?? 'activity'}:tool:${index}`,
        name: call.name, status: call.isError ? 'error' : 'done',
        ...(waiting ? { details: waiting } : {}) };
    });
    const outcome = message.metadata?.turnOutcome;
    if (!content && !mediaAndReview.length && !message.media?.length && !outcome && !deliveries.length && !activities.length) return [];
    return [{ id: message.id, ...(!narration && message.transcriptEntryId ? { transcriptEntryId: message.transcriptEntryId } : {}), turnId: message.turnId, startsNewBubble: message.startsNewBubble,
      ...(message.stopReason ? { stopReason: message.stopReason } : {}),
      role: message.role, content, timestamp: message.timestamp,
      media: message.media, deliveries,
      ...(mediaByReply.has(index) ? { generatedMediaIds: [...(mediaByReply.get(index) ?? [])] } : {}),
      rawContent: [...(content ? [{ type: 'text', text: content, presentation: narration ? 'narration' : 'answer' }] : []), ...activities, ...mediaAndReview],
      ...(outcome ? { metadata: { turnOutcome: { ...outcome, evidence: [], changeSet: undefined },
        ...(message.metadata?.taskResultDelivery ? { taskResultDelivery: message.metadata.taskResultDelivery } : {}) } } : {}),
    }];
  });
}
