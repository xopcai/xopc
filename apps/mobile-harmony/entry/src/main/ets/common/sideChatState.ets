import { XopcChatBlock, XopcChatRow } from '../model/chat';
import { XopcClarification } from '../model/clarification';
import { chatAnswerText, mergeAssistantRows } from './chatRichContent';
import {
  XopcSideChatClarification,
  XopcSideChatDraft,
  XopcSideChatErrorInfo,
  XopcSideChatReadingSnapshot,
  XopcSideChatSelection,
  XopcSideChatView,
} from '../model/sideChat';

export const SIDE_CHAT_WARNING_WINDOW_MS: number = 5 * 60 * 1000;
export const SIDE_CHAT_DRAFT_MAX_BYTES: number = 256 * 1024;
export const SIDE_CHAT_READING_MAX_ITEMS: number = 5;
export const SIDE_CHAT_READING_MAX_MESSAGES: number = 20;
export const SIDE_CHAT_READING_MAX_BYTES: number = 2 * 1024 * 1024;
export const SIDE_CHAT_READING_PER_ITEM_BYTES: number = 512 * 1024;

export function sideChatNeedsAttention(item: XopcSideChatView): boolean {
  return item.status === 'waiting-input' || item.status === 'waiting-approval' || !!item.clarification;
}

export function sideChatIsRunning(item: XopcSideChatView): boolean {
  return item.status === 'running' || !!item.runId;
}

export function sideChatSelectionSummary(selection?: XopcSideChatSelection): string {
  if (!selection) return '';
  const raw = selection.text || selection.content || selection.label || selection.path || selection.diff || '';
  return raw.replace(/\s+/g, ' ').trim();
}

export function sideChatPillTitle(
  item: XopcSideChatView,
  isZh: boolean,
  emptyOrdinal: number = 1,
  maxChars: number = 12,
): string {
  const raw = (item.preview || '').replace(/\s+/g, ' ').trim()
    || sideChatSelectionSummary(item.context?.selections?.[0]);
  if (raw) {
    if (raw.length <= maxChars) return raw;
    return raw.slice(0, Math.max(4, maxChars - 1)).trimEnd() + '…';
  }
  const base = isZh ? '侧边对话' : 'Side chat';
  return emptyOrdinal > 1 ? base + ' ' + emptyOrdinal.toString() : base;
}

export function sortSideChatsForCollar(
  items: XopcSideChatView[],
  unreadIds: Set<string>,
): XopcSideChatView[] {
  return items.slice().sort((a: XopcSideChatView, b: XopcSideChatView): number => {
    const score = (entry: XopcSideChatView): number => {
      if (sideChatNeedsAttention(entry)) return 4;
      if (sideChatIsRunning(entry)) return 3;
      if (unreadIds.has(entry.id)) return 2;
      return 1;
    };
    const diff = score(b) - score(a);
    if (diff !== 0) return diff;
    const ta = Date.parse(a.lastActiveAt || a.createdAt || '') || 0;
    const tb = Date.parse(b.lastActiveAt || b.createdAt || '') || 0;
    return tb - ta;
  });
}

export function sideChatRemainingMs(item: XopcSideChatView, nowMs: number, clockOffsetMs: number): number {
  if (!item.expiresAt || item.status === 'running') return Number.POSITIVE_INFINITY;
  const expiresMs = Date.parse(item.expiresAt);
  if (!Number.isFinite(expiresMs)) return Number.POSITIVE_INFINITY;
  return expiresMs - (nowMs + clockOffsetMs);
}

export function isSideChatExpiringSoon(item: XopcSideChatView, nowMs: number, clockOffsetMs: number): boolean {
  const remaining = sideChatRemainingMs(item, nowMs, clockOffsetMs);
  return Number.isFinite(remaining) && remaining <= SIDE_CHAT_WARNING_WINDOW_MS;
}

export function formatSideChatRemaining(remainingMs: number, isZh: boolean): string {
  if (!Number.isFinite(remainingMs)) {
    return isZh ? '运行中（暂停空闲计时）' : 'Active (idle timer paused)';
  }
  if (remainingMs <= 0) {
    return isZh ? '即将结束' : 'Ending soon';
  }
  const totalMinutes = Math.max(1, Math.ceil(remainingMs / 60000));
  if (totalMinutes < 60) {
    return isZh ? `约 ${totalMinutes} 分钟后结束` : `Ends in ~${totalMinutes}m`;
  }
  const hours = Math.floor(totalMinutes / 60);
  const mins = totalMinutes % 60;
  if (mins === 0) {
    return isZh ? `约 ${hours} 小时后结束` : `Ends in ~${hours}h`;
  }
  return isZh ? `约 ${hours} 小时 ${mins} 分钟后结束` : `Ends in ~${hours}h ${mins}m`;
}

export function isSideChatEmpty(
  item: XopcSideChatView | undefined,
  rows: XopcChatRow[],
  draft?: XopcSideChatDraft,
): boolean {
  if (rows.length > 0) return false;
  if (item && (item.messageCount > 0 || sideChatIsRunning(item))) return false;
  if (draft && (draft.text.trim().length > 0 || draft.attachments.length > 0)) return false;
  return true;
}

export function hasSideChatMessages(
  item: XopcSideChatView | undefined,
  rows: XopcChatRow[],
): boolean {
  return rows.length > 0 || (item !== undefined && item.messageCount > 0);
}

export function hasSideChatDraft(draft?: XopcSideChatDraft): boolean {
  if (!draft) return false;
  return draft.text.trim().length > 0 || draft.attachments.length > 0;
}

export function sideChatIsBusyForPromote(
  item: XopcSideChatView | undefined,
  sending: boolean = false,
): boolean {
  if (!item) return false;
  return sideChatIsRunning(item) || sideChatNeedsAttention(item) || item.status !== 'idle' || sending;
}

export function canPromoteSideChat(
  item: XopcSideChatView | undefined,
  rows: XopcChatRow[],
  ended: boolean,
  promoting: boolean,
  sending: boolean = false,
): boolean {
  if (!item || ended || promoting) return false;
  if (sideChatIsBusyForPromote(item, sending)) return false;
  return hasSideChatMessages(item, rows);
}

export function estimateTextBytes(text: string): number {
  let bytes = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code < 0x80) bytes += 1;
    else if (code < 0x800) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff) { bytes += 4; i++; }
    else bytes += 3;
  }
  return bytes;
}

export function isSideChatDisplayableRow(row: XopcChatRow): boolean {
  if (row.role === 'user') {
    return !!row.text.trim() || (row.media || []).length > 0 || (row.refs || []).length > 0;
  }
  if (row.role !== 'assistant') return false;
  if (row.live) return true;
  return !!chatAnswerText(row)
    || (row.media || []).length > 0
    || (row.deliveries || []).length > 0
    || (row.a2uiUpdates || []).length > 0
    || (row.generatedMediaIds || []).length > 0
    || (row.outcome?.deliverables || []).length > 0
    || row.outcome?.status === 'failed'
    || (row.refs || []).length > 0
    || (row.blocks || []).some((block: XopcChatBlock): boolean => block.kind === 'review');
}

export function projectSideChatRows(rows: XopcChatRow[]): XopcChatRow[] {
  return mergeAssistantRows(rows).filter((row: XopcChatRow): boolean => isSideChatDisplayableRow(row));
}

export function buildSideChatReadingSnapshot(sideChatId: string, rows: XopcChatRow[], nowMs: number): XopcSideChatReadingSnapshot {
  let truncated = false;
  let kept = rows;
  if (kept.length > SIDE_CHAT_READING_MAX_MESSAGES) {
    kept = kept.slice(kept.length - SIDE_CHAT_READING_MAX_MESSAGES);
    truncated = true;
  }
  const compact: XopcChatRow[] = [];
  let bytes = 0;
  for (let i = kept.length - 1; i >= 0; i--) {
    const row = kept[i];
    const cleanText = (row.role === 'assistant' ? chatAnswerText(row) : (row.text || '')).trim();
    const rowBytes = estimateTextBytes(cleanText);
    if (bytes + rowBytes > SIDE_CHAT_READING_PER_ITEM_BYTES && compact.length > 0) {
      truncated = true;
      break;
    }
    compact.unshift({
      id: row.id,
      role: row.role,
      text: cleanText,
      timestampMs: row.timestampMs,
      turnId: row.turnId,
    });
    bytes += rowBytes;
  }
  return { sideChatId, rows: compact, truncated, bytes, updatedAtMs: nowMs };
}

export function pruneSideChatReadings(
  readings: Map<string, XopcSideChatReadingSnapshot>,
  protectedId?: string,
): void {
  const ordered = Array.from(readings.values())
    .sort((a: XopcSideChatReadingSnapshot, b: XopcSideChatReadingSnapshot): number => a.updatedAtMs - b.updatedAtMs);
  let totalBytes = ordered.reduce((sum: number, item: XopcSideChatReadingSnapshot): number => sum + item.bytes, 0);
  for (let i = 0; i < ordered.length; i++) {
    if (readings.size <= SIDE_CHAT_READING_MAX_ITEMS && totalBytes <= SIDE_CHAT_READING_MAX_BYTES) break;
    const candidate = ordered[i];
    if (candidate.sideChatId === protectedId && readings.size <= SIDE_CHAT_READING_MAX_ITEMS) continue;
    readings.delete(candidate.sideChatId);
    totalBytes -= candidate.bytes;
  }
}

export function parseSideChatHttpError(status: number, body: string, fallbackMessage: string): XopcSideChatErrorInfo {
  let code = '';
  let reason: string | undefined = undefined;
  let message = fallbackMessage;
  if (body) {
    try {
      const parsed = JSON.parse(body) as Record<string, Object>;
      if (typeof parsed['code'] === 'string') code = parsed['code'] as string;
      if (typeof parsed['reason'] === 'string') reason = parsed['reason'] as string;
      if (typeof parsed['error'] === 'string' && (parsed['error'] as string).trim()) {
        message = parsed['error'] as string;
      }
    } catch (_) {}
  }
  if (!code) {
    if (status === 410) code = 'EXPIRED';
    else if (status === 429) code = 'LIMIT_REACHED';
    else if (status === 503) code = 'CAPACITY_REACHED';
    else if (status === 404) code = 'NOT_FOUND';
    else if (status === 409) code = 'CONFLICT';
    else code = 'UNKNOWN';
  }
  return { status, code, reason, message };
}

export function toClarificationModel(sideChatId: string, clarify: XopcSideChatClarification): XopcClarification {
  return {
    id: clarify.requestId,
    conversationId: sideChatId,
    kind: clarify.kind,
    status: 'pending',
    question: clarify.question,
    version: 1,
    interactionMode: clarify.interactionMode,
    choiceDetails: clarify.choiceDetails,
    recommendedChoiceId: clarify.recommendedChoiceId,
    approval: clarify.approval,
    expiresAt: clarify.expiresAt,
    schemaVersion: clarify.schemaVersion,
    questions: clarify.questions,
  };
}

export function formatQuoteForMainChat(rawText: string, existingDraft: string): string {
  const cleaned = rawText.trim();
  if (!cleaned) return existingDraft;
  const quoted = cleaned.split('\n').map((line: string): string => '> ' + line).join('\n');
  const current = existingDraft.trim();
  if (!current) return quoted + '\n\n';
  return current + '\n\n' + quoted + '\n\n';
}
