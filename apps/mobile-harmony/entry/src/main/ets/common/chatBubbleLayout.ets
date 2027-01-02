import { XopcChatBlock, XopcChatRow, XopcHistoryMedia, XopcProductDelivery } from '../model/chat';
import {
  CHAT_STANDALONE_PHOTO_WIDTH_VP,
  CHAT_USER_MULTI_PHOTO_MIN_WIDTH_VP,
  CHAT_USER_PHOTO_MAX_WIDTH_VP,
  CHAT_USER_SINGLE_PHOTO_MIN_WIDTH_VP,
} from './chatImageViewport';
import { chatAnswerStarted, chatAnswerText, chatDeliveries } from './chatRichContent';
import { isChatPreviewDelivery, isRichUiPresentationKind } from './chatRichUi';
import { filePreviewKind } from './filePreview';

export const CHAT_MESSAGE_MAX_WIDTH = '84%';
export const CHAT_REPLY_USER_BUBBLE_MIN_WIDTH_VP: number = 220;
export const CHAT_USER_BUBBLE_MAX_WIDTH_VP: number = 360;
export const CHAT_BUBBLE_HORIZONTAL_ALLOWANCE_VP: number = 36;

const USER_WIDE_MARKDOWN_PATTERN = /(?:^|\n)\s*(?:#{1,6}\s|[-+*]\s|\d+[.)]\s|>\s|```)|\|.*\||\$\$/;

export function chatHasWideUserMarkdown(text: string): boolean {
  return USER_WIDE_MARKDOWN_PATTERN.test(text);
}

function estimateLineWidthVp(line: string): number {
  let units = 0;
  for (let index = 0; index < line.length; index++) {
    const code = line.charCodeAt(index);
    units += code > 255 ? 1.05 : 0.65;
  }
  return units * 16;
}

export function measureUserBubbleTextWidthVp(
  text: string,
  measureLineVp?: (line: string) => number,
): number {
  if (!text) return 0;
  if (chatHasWideUserMarkdown(text)) return CHAT_USER_BUBBLE_MAX_WIDTH_VP;
  let widestLineVp = 0;
  const lines = text.split(/\r?\n/);
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index];
    if (!line.length) continue;
    if (line.length > 80) return CHAT_USER_BUBBLE_MAX_WIDTH_VP;
    const measuredVp = measureLineVp ? measureLineVp(line) : 0;
    const baseVp = Number.isFinite(measuredVp) && measuredVp > 0 ? measuredVp : estimateLineWidthVp(line);
    const widthVp = line.includes('`') ? baseVp * 1.2 : baseVp;
    if (widthVp > widestLineVp) widestLineVp = widthVp;
    if (Math.ceil(widestLineVp) + CHAT_BUBBLE_HORIZONTAL_ALLOWANCE_VP >= CHAT_USER_BUBBLE_MAX_WIDTH_VP) {
      return CHAT_USER_BUBBLE_MAX_WIDTH_VP;
    }
  }
  if (widestLineVp <= 0) return 0;
  return Math.min(CHAT_USER_BUBBLE_MAX_WIDTH_VP, Math.ceil(widestLineVp) + CHAT_BUBBLE_HORIZONTAL_ALLOWANCE_VP);
}

export function chatUserReplyBubbleWidth(
  text: string,
  payloadCount: number,
  measureLineVp?: (line: string) => number,
): string {
  return chatTextBubbleWidth(text, payloadCount > 1 ? 264 : CHAT_REPLY_USER_BUBBLE_MIN_WIDTH_VP, measureLineVp);
}

export function chatUserPhotoBubbleWidth(
  text: string,
  imageCount: number,
  imageOnly: boolean,
  measureLineVp?: (line: string) => number,
): string {
  if (imageOnly && imageCount <= 1) {
    return CHAT_STANDALONE_PHOTO_WIDTH_VP + 'vp';
  }
  if (imageOnly) {
    return CHAT_USER_PHOTO_MAX_WIDTH_VP + 'vp';
  }
  const minimum = imageCount > 1 ? CHAT_USER_MULTI_PHOTO_MIN_WIDTH_VP : CHAT_USER_SINGLE_PHOTO_MIN_WIDTH_VP;
  const estimated = measureUserBubbleTextWidthVp(text, measureLineVp);
  return Math.max(minimum, Math.min(CHAT_USER_PHOTO_MAX_WIDTH_VP, estimated)) + 'vp';
}

export function chatTextBubbleWidth(
  text: string,
  minimum: number,
  measureLineVp?: (line: string) => number,
): string {
  const estimated = measureUserBubbleTextWidthVp(text, measureLineVp);
  return Math.max(minimum, Math.min(CHAT_USER_BUBBLE_MAX_WIDTH_VP, estimated)) + 'vp';
}

export function chatPlainAssistantBubbleText(row: XopcChatRow): string {
  if (row.voiceCallSummary || row.media?.length || row.refs?.length || row.outcome?.deliverables.length || row.outcome?.status === 'failed'
    || row.a2uiUpdates?.length
    || row.deliveries?.some((delivery: XopcProductDelivery): boolean =>
      isRichUiPresentationKind(delivery.presentation?.kind) && !isChatPreviewDelivery(delivery))
    || (!row.live && chatDeliveries(row).length) || row.blocks?.some((block: XopcChatBlock): boolean => block.kind === 'review')) return '';
  const text = chatAnswerText(row);
  return /[\r\n#`*_~[\]<>|$\\]|^(?:[-+]\s|\d+[.)]\s)/.test(text) ? '' : text;
}

export function chatUserImageCount(row: XopcChatRow): number {
  return (row.media || []).filter((file: XopcHistoryMedia): boolean =>
    filePreviewKind(file.name, file.mimeType) === 'image').length;
}

export function chatUserHasImages(row: XopcChatRow): boolean {
  return chatUserImageCount(row) > 0;
}

export function chatUserImageOnly(row: XopcChatRow): boolean {
  const media = row.media || [];
  const imageCount = chatUserImageCount(row);
  return imageCount > 0 && imageCount === media.length && !row.text && !row.replyTo && !(row.refs?.length || 0);
}

export function chatStandardUserBubbleWidth(
  row: XopcChatRow,
  displayText: string = row.text,
  measureLineVp?: (line: string) => number,
): string {
  const imageCount = chatUserImageCount(row);
  if (imageCount > 0) return chatUserPhotoBubbleWidth(displayText, imageCount, chatUserImageOnly(row), measureLineVp);
  const payloadCount = (row.media?.length || 0) + (row.refs?.length || 0);
  if (row.replyTo) return chatUserReplyBubbleWidth(displayText, payloadCount, measureLineVp);
  if (payloadCount > 1) return chatTextBubbleWidth(displayText, 264, measureLineVp);
  if (payloadCount === 1) return chatTextBubbleWidth(displayText, 220, measureLineVp);
  return chatTextBubbleWidth(displayText, 44, measureLineVp);
}

export function chatHasAssistantCardContent(row: XopcChatRow, showFailure: boolean): boolean {
  return chatAnswerStarted(row)
    || !!row.voiceCallSummary
    || (row.media || []).length > 0
    || (row.refs || []).length > 0
    || (!row.live && (chatDeliveries(row).length > 0 || (row.outcome?.deliverables || []).length > 0))
    || (showFailure && row.outcome?.status === 'failed')
    || (row.blocks || []).some((block: XopcChatBlock): boolean => block.kind === 'review');
}

export function chatAssistantBubbleWidth(
  row: XopcChatRow,
  measurePx: (text: string) => number,
  px2vp: (px: number) => number,
): string {
  const text = chatPlainAssistantBubbleText(row);
  if (!text) return '100%';
  const measured = measurePx(text);
  return Math.max(44, Math.ceil(px2vp(measured)) + CHAT_BUBBLE_HORIZONTAL_ALLOWANCE_VP) + 'vp';
}
