import { XopcChatBlock, XopcChatRow, XopcProductDelivery } from '../model/chat';
import {
  CHAT_STANDALONE_PHOTO_WIDTH_VP,
  CHAT_USER_MULTI_PHOTO_MIN_WIDTH_VP,
  CHAT_USER_PHOTO_MAX_WIDTH_VP,
  CHAT_USER_SINGLE_PHOTO_MIN_WIDTH_VP,
} from './chatImageViewport';
import { chatAnswerText, chatDeliveries } from './chatRichContent';
import { isRichUiPresentationKind } from './chatRichUi';

export const CHAT_MESSAGE_MAX_WIDTH = '84%';
export const CHAT_REPLY_USER_BUBBLE_MIN_WIDTH_VP: number = 220;

export function chatUserReplyBubbleWidth(text: string, payloadCount: number): string {
  return chatTextBubbleWidth(text, payloadCount > 1 ? 264 : CHAT_REPLY_USER_BUBBLE_MIN_WIDTH_VP);
}

export function chatUserPhotoBubbleWidth(text: string, imageCount: number, imageOnly: boolean): string {
  if (imageOnly && imageCount <= 1) {
    return CHAT_STANDALONE_PHOTO_WIDTH_VP + 'vp';
  }
  if (imageOnly) {
    return CHAT_USER_PHOTO_MAX_WIDTH_VP + 'vp';
  }
  let lineUnits = 0;
  let widestLineUnits = 0;
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index);
    if (code === 10) {
      widestLineUnits = Math.max(widestLineUnits, lineUnits);
      lineUnits = 0;
    } else if (code !== 13) {
      lineUnits += code > 255 ? 1 : 0.55;
    }
  }
  widestLineUnits = Math.max(widestLineUnits, lineUnits);
  const minimum = imageCount > 1 ? CHAT_USER_MULTI_PHOTO_MIN_WIDTH_VP : CHAT_USER_SINGLE_PHOTO_MIN_WIDTH_VP;
  const estimated = Math.ceil(widestLineUnits * 16) + 30;
  return Math.max(minimum, Math.min(CHAT_USER_PHOTO_MAX_WIDTH_VP, estimated)) + 'vp';
}

export function chatTextBubbleWidth(text: string, minimum: number): string {
  let lineUnits = 0;
  let widestLineUnits = 0;
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index);
    if (code === 10) {
      widestLineUnits = Math.max(widestLineUnits, lineUnits);
      lineUnits = 0;
    } else if (code !== 13) {
      lineUnits += code > 255 ? 1 : 0.55;
    }
  }
  widestLineUnits = Math.max(widestLineUnits, lineUnits);
  return Math.max(minimum, Math.min(360, Math.ceil(widestLineUnits * 16) + 30)) + 'vp';
}

export function chatPlainAssistantBubbleText(row: XopcChatRow): string {
  if (row.media?.length || row.refs?.length || row.outcome?.deliverables.length || row.outcome?.status === 'failed'
    || row.a2uiUpdates?.length
    || row.deliveries?.some((delivery: XopcProductDelivery): boolean => isRichUiPresentationKind(delivery.presentation?.kind))
    || (!row.live && chatDeliveries(row).length) || row.blocks?.some((block: XopcChatBlock): boolean => block.kind === 'review')) return '';
  const text = chatAnswerText(row);
  return /[\r\n#`*_~[\]<>|$\\]|^(?:[-+]\s|\d+[.)]\s)/.test(text) ? '' : text;
}
