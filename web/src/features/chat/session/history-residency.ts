import type { Message } from '../messages/messages.types';
import { historyFieldLength } from './history-text';
import type { ChatSessionSlice } from './chat-session-store';

const mounted = new Map<string, number>();
const lastViewed = new WeakMap<Message[], number>();
const weights = new WeakMap<Message[], number>();
let sequence = 0;

export function pinChatHistory(key: string) {
  mounted.set(key, (mounted.get(key) ?? 0) + 1);
  return () => {
    const remaining = (mounted.get(key) ?? 1) - 1;
    if (remaining) mounted.set(key, remaining);
    else mounted.delete(key);
  };
}

function hasLocalState(message: Message) {
  return message.deliveryStatus
    || message.pendingResponseStatus || message.pendingSteer || message.pendingAppContext;
}

// Estimate nested text (including tool output and data URLs) without allocating a JSON copy.
const CHARACTER_BUDGET = 2_000_000;
const ROW_BUDGET = 400;
const SESSION_BUDGET = 4;
export function estimateTextLength(payload: object, limit: number) {
  let size = 0;
  const seen = new WeakSet<object>();
  function visit(value: unknown, depth: number) {
    if (depth > 64) { size = limit + 1; return; }
    if (typeof value === 'string') size += value.length;
    else if (value && typeof value === 'object' && !seen.has(value)) {
      seen.add(value);
      for (const key in value) {
        if (!Object.hasOwn(value, key)) continue;
        const length = historyFieldLength(value, key);
        if (length !== undefined) size += length;
        else visit((value as Record<string, unknown>)[key], depth + 1);
        if (size > limit) break;
      }
    }
  }
  visit(payload, 0);
  return size;
}

function textWeight(messages: Message[]) {
  const cached = weights.get(messages);
  if (cached !== undefined) return cached;
  const size = estimateTextLength(messages, CHARACTER_BUDGET);
  weights.set(messages, size);
  return size;
}

export function pruneIdleHistory(
  sessions: Record<string, ChatSessionSlice>, previous: string | null, focused: string | null,
  active: (key: string) => boolean,
) {
  if (previous && sessions[previous]) lastViewed.set(sessions[previous].messages, ++sequence);
  let result = sessions;
  let slots = SESSION_BUDGET;
  let rows = ROW_BUDGET;
  let chars = CHARACTER_BUDGET;
  const candidates = Object.entries(sessions).filter(([key, slice]) =>
    key !== focused && !mounted.has(key) && slice.historyStatus === 'ready' && !slice.localDraft
    && !slice.modelConfigSaving && !active(key) && !slice.messages.some(hasLocalState));
  candidates.sort(([, a], [, b]) => (lastViewed.get(b.messages) ?? 0) - (lastViewed.get(a.messages) ?? 0));
  for (const [key, slice] of candidates) {
    let candidate = slice;
    if (slots && (candidate.messages.length > rows || textWeight(candidate.messages) > chars)) {
      const compacted = compactHistory(key, candidate);
      if (compacted !== candidate) candidate = compacted;
    }
    if (slots && candidate.messages.length <= rows && textWeight(candidate.messages) <= chars) {
      slots--;
      rows -= candidate.messages.length;
      chars -= textWeight(candidate.messages);
      if (candidate !== slice) {
        if (result === sessions) result = { ...sessions };
        result[key] = candidate;
      }
    } else {
      if (result === sessions) result = { ...sessions };
      delete result[key];
    }
  }
  return result;
}

export function compactHistory(key: string, current: ChatSessionSlice) {
  const anchor = current.tailPage;
  if (!anchor || current.localDraft || current.historyStatus !== 'ready' || (mounted.get(key) ?? 0) > 1
    || (current.messages.length <= ROW_BUDGET && textWeight(current.messages) <= CHARACTER_BUDGET)) return current;
  const start = current.messages.findIndex(message => message.renderKey === anchor.key);
  if (start <= 0) return current;
  for (let i = 0; i < start; i++) if (hasLocalState(current.messages[i])) return current;
  return { ...current, messages: current.messages.slice(start), hasMore: true, beforeCursor: anchor.cursor };
}
