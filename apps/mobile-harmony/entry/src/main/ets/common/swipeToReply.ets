import {
  XopcChatRow,
  XopcComposerReplyTarget,
  XopcHistoryMedia,
  XopcMessageReplyTo,
  XopcMessageReplyToInput,
} from '../model/chat';

export const SWIPE_REPLY_PAN_TAG: string = 'chat-message-swipe-quote';
export const SWIPE_REPLY_SLOP_VP: number = 10;
export const SWIPE_REPLY_DIRECTION_RATIO: number = 1.25;
export const SWIPE_REPLY_EDGE_EXCLUSION_VP: number = 24;
export const SWIPE_REPLY_THRESHOLD_VP: number = 56;
export const SWIPE_REPLY_REENTER_VP: number = 44;
export const SWIPE_REPLY_MAX_OFFSET_VP: number = 74;
export const SWIPE_REPLY_PRE_DAMPING: number = 0.85;
export const SWIPE_REPLY_POST_DAMPING: number = 0.22;
export const SWIPE_REPLY_REDUCE_MOTION_SCALE: number = 0.35;
export const SWIPE_REPLY_TALL_ROW_VP: number = 120;
export const SWIPE_REPLY_BADGE_EDGE_PADDING_VP: number = 28;
export const SWIPE_REPLY_PREVIEW_MAX_CHARS: number = 140;

export type SwipeReplyArmState = 'idle' | 'armed';

export interface SwipeReplyStepResult {
  state: SwipeReplyArmState;
  offsetX: number;
  progress: number;
  badgeOpacity: number;
  badgeScale: number;
  shouldTriggerHaptic: boolean;
}

function clampUnit(value: number): number {
  return Math.max(0, Math.min(1, value));
}

/**
 * Returns whether a leftward pan gesture may engage swipe-to-quote.
 * Excludes the right system-back edge and requires dominant horizontal leftward motion.
 */
export function canStartSwipeToReplyPan(
  startX: number,
  viewportWidth: number,
  offsetX: number,
  offsetY: number,
): boolean {
  if (offsetX >= 0) return false;
  if (Math.abs(offsetX) <= Math.abs(offsetY) * SWIPE_REPLY_DIRECTION_RATIO) return false;
  if (viewportWidth > 0 && viewportWidth - startX <= SWIPE_REPLY_EDGE_EXCLUSION_VP) return false;
  return true;
}

/**
 * Computes the damped horizontal bubble translation (<= 0) for a raw leftward drag delta.
 * Pre-threshold uses linear 0.85 damping; post-threshold applies rubber-band 0.22 damping up to 74vp.
 */
export function dampedSwipeReplyOffset(rawDx: number, reduceMotion: boolean = false): number {
  const absDx = Math.max(0, -rawDx);
  if (absDx <= 0) return 0;
  let offset: number;
  if (absDx <= SWIPE_REPLY_THRESHOLD_VP) {
    offset = -absDx * SWIPE_REPLY_PRE_DAMPING;
  } else {
    const thresholdVisual = SWIPE_REPLY_THRESHOLD_VP * SWIPE_REPLY_PRE_DAMPING;
    const excess = absDx - SWIPE_REPLY_THRESHOLD_VP;
    offset = -Math.min(SWIPE_REPLY_MAX_OFFSET_VP, thresholdVisual + excess * SWIPE_REPLY_POST_DAMPING);
  }
  return reduceMotion ? offset * SWIPE_REPLY_REDUCE_MOTION_SCALE : offset;
}

/**
 * Advances the swipe-to-quote hysteresis state machine and visual parameters for a drag frame.
 * Transitions idle -> armed at absDx >= 56vp (emitting a haptic) and armed -> idle only below 44vp.
 */
export function stepSwipeToReply(
  currentState: SwipeReplyArmState,
  rawDx: number,
  reduceMotion: boolean = false,
): SwipeReplyStepResult {
  const absDx = Math.max(0, -rawDx);
  let nextState: SwipeReplyArmState = currentState;
  let shouldTriggerHaptic: boolean = false;
  if (currentState === 'idle' && absDx >= SWIPE_REPLY_THRESHOLD_VP) {
    nextState = 'armed';
    shouldTriggerHaptic = true;
  } else if (currentState === 'armed' && absDx < SWIPE_REPLY_REENTER_VP) {
    nextState = 'idle';
  }
  const offsetX = dampedSwipeReplyOffset(rawDx, reduceMotion);
  const unscaledAbs = Math.abs(dampedSwipeReplyOffset(rawDx, false));
  const progress = clampUnit(unscaledAbs / (SWIPE_REPLY_THRESHOLD_VP * SWIPE_REPLY_PRE_DAMPING));
  const badgeOpacity = clampUnit((progress - 0.12) / 0.72);
  const badgeScale = nextState === 'armed' ? 1.18 : 0.55 + progress * 0.45;
  return {
    state: nextState,
    offsetX,
    progress,
    badgeOpacity,
    badgeScale,
    shouldTriggerHaptic,
  };
}

export function truncateReplyPreview(text: string, maxChars: number = SWIPE_REPLY_PREVIEW_MAX_CHARS): string {
  const normalized = text.replace(/\s+/g, ' ').trim();
  if (normalized.length <= maxChars) return normalized;
  return normalized.slice(0, Math.max(1, maxChars - 1)).trimEnd() + '…';
}

export function summarizeReplyMedia(media?: XopcHistoryMedia[]): string | undefined {
  if (!media || !media.length) return undefined;
  let images = 0;
  let audios = 0;
  let videos = 0;
  const files: string[] = [];
  for (let i = 0; i < media.length; i++) {
    const item = media[i];
    const type = (item.type || '').toLowerCase();
    const mime = (item.mimeType || '').toLowerCase();
    if (type === 'image' || mime.startsWith('image/')) images++;
    else if (type === 'audio' || type === 'voice' || mime.startsWith('audio/')) audios++;
    else if (type === 'video' || mime.startsWith('video/')) videos++;
    else files.push(item.name?.trim() || 'File');
  }
  const parts: string[] = [];
  if (images > 0) parts.push(images === 1 ? '[Image]' : '[' + images.toString() + ' Images]');
  if (audios > 0) parts.push(audios === 1 ? '[Audio]' : '[' + audios.toString() + ' Audio]');
  if (videos > 0) parts.push(videos === 1 ? '[Video]' : '[' + videos.toString() + ' Videos]');
  if (files.length === 1) parts.push('[File: ' + files[0] + ']');
  else if (files.length > 1) parts.push('[' + files.length.toString() + ' Files]');
  return parts.length > 0 ? parts.join(' ') : undefined;
}

export function isQuotableChatRow(row: XopcChatRow): boolean {
  if (row.role !== 'user' && row.role !== 'assistant') return false;
  if (row.live === true || row.sendState === 'failed') return false;
  const entryId = row.transcriptEntryId?.trim() || '';
  const rowId = row.id?.trim() || '';
  return Boolean(entryId || rowId);
}

export function normalizeMessageReplyTo(raw?: XopcMessageReplyTo): XopcMessageReplyTo | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const messageId = typeof raw.messageId === 'string' ? raw.messageId.trim() : '';
  if (!messageId) return undefined;
  if (raw.role !== 'user' && raw.role !== 'assistant') return undefined;
  if (typeof raw.preview !== 'string') return undefined;
  const result: XopcMessageReplyTo = {
    messageId,
    role: raw.role,
    preview: raw.preview,
  };
  if (typeof raw.authorName === 'string' && raw.authorName.trim()) {
    result.authorName = raw.authorName.trim();
  }
  if (typeof raw.mediaSummary === 'string' && raw.mediaSummary.trim()) {
    result.mediaSummary = raw.mediaSummary.trim();
  }
  if (raw.unavailable === true) {
    result.unavailable = true;
  }
  return result;
}

export function normalizeComposerReplyTarget(raw?: XopcComposerReplyTarget): XopcComposerReplyTarget | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const messageId = typeof raw.messageId === 'string' ? raw.messageId.trim() : '';
  const clientMessageId = typeof raw.clientMessageId === 'string' ? raw.clientMessageId.trim() : '';
  if (!messageId && !clientMessageId) return undefined;
  if (raw.role !== 'user' && raw.role !== 'assistant') return undefined;
  if (typeof raw.preview !== 'string') return undefined;
  const result: XopcComposerReplyTarget = {
    role: raw.role,
    preview: truncateReplyPreview(raw.preview),
  };
  if (messageId) result.messageId = messageId.slice(0, 128);
  if (clientMessageId) result.clientMessageId = clientMessageId.slice(0, 128);
  if (typeof raw.authorName === 'string' && raw.authorName.trim()) {
    result.authorName = raw.authorName.trim().slice(0, 120);
  }
  if (typeof raw.mediaSummary === 'string' && raw.mediaSummary.trim()) {
    result.mediaSummary = raw.mediaSummary.trim().slice(0, 140);
  }
  return result;
}

export function buildComposerReplyTarget(
  row: XopcChatRow,
  displayText: string,
  assistantName?: string,
): XopcComposerReplyTarget | undefined {
  if (!isQuotableChatRow(row)) return undefined;
  const role: 'user' | 'assistant' = row.role === 'user' ? 'user' : 'assistant';
  const transcriptId = row.transcriptEntryId?.trim() || '';
  const rowId = row.id?.trim() || '';
  const messageId = transcriptId || (role === 'assistant' && rowId && !rowId.startsWith('live:') ? rowId : '');
  const clientMessageId = role === 'user' && rowId ? rowId : '';
  if (!messageId && !clientMessageId) return undefined;
  const mediaSummary = summarizeReplyMedia(row.media);
  const preview = truncateReplyPreview(displayText.trim() || mediaSummary || '');
  if (!preview && !mediaSummary) return undefined;
  const target: XopcComposerReplyTarget = {
    role,
    preview: preview || mediaSummary || '',
  };
  if (messageId) target.messageId = messageId;
  if (clientMessageId) target.clientMessageId = clientMessageId;
  if (role === 'assistant' && assistantName && assistantName.trim()) {
    target.authorName = assistantName.trim();
  }
  if (mediaSummary) target.mediaSummary = mediaSummary;
  return target;
}

export function toWireReplyTo(target?: XopcComposerReplyTarget): XopcMessageReplyToInput | undefined {
  if (!target) return undefined;
  const messageId = target.messageId?.trim() || '';
  const clientMessageId = target.clientMessageId?.trim() || '';
  if (!messageId && !clientMessageId) return undefined;
  const input: XopcMessageReplyToInput = {};
  if (messageId) input.messageId = messageId;
  if (clientMessageId) input.clientMessageId = clientMessageId;
  return input;
}

export function toOptimisticReplyTo(target?: XopcComposerReplyTarget): XopcMessageReplyTo | undefined {
  if (!target) return undefined;
  const id = target.messageId?.trim() || target.clientMessageId?.trim() || '';
  if (!id) return undefined;
  const result: XopcMessageReplyTo = {
    messageId: id,
    role: target.role,
    preview: target.preview,
  };
  if (target.authorName) result.authorName = target.authorName;
  if (target.mediaSummary) result.mediaSummary = target.mediaSummary;
  return result;
}

export function findPresentationRowIndexByReplyId(rows: XopcChatRow[], targetId: string): number {
  const id = targetId.trim();
  if (!id) return -1;
  return rows.findIndex((row: XopcChatRow): boolean =>
    row.transcriptEntryId === id
    || row.id === id
    || (row.sourceIds !== undefined && row.sourceIds.includes(id)));
}

/**
 * Vertically anchors the swipe-to-reply badge near the touch point on tall rows
 * (such as multi-paragraph AI replies) while keeping short rows vertically centered.
 */
export function computeSwipeReplyBadgeOffsetY(
  rowHeightVp: number,
  touchYVp?: number,
  tallRowThresholdVp: number = SWIPE_REPLY_TALL_ROW_VP,
  edgePaddingVp: number = SWIPE_REPLY_BADGE_EDGE_PADDING_VP,
): number {
  if (!Number.isFinite(rowHeightVp) || rowHeightVp <= tallRowThresholdVp
    || touchYVp === undefined || !Number.isFinite(touchYVp)) {
    return 0;
  }
  const maxOffset = Math.max(0, rowHeightVp / 2 - edgePaddingVp);
  const rawOffset = touchYVp - rowHeightVp / 2;
  return Math.max(-maxOffset, Math.min(maxOffset, rawOffset));
}
