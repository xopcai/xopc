/**
 * Telegram outbound adapter: text chunker + sendText / sendMedia / sendPayload.
 */

import type {
  ChannelOutboundContext,
  ChannelOutboundPayloadContext,
  OutboundDeliveryResult,
} from '@xopcai/xopc/channels/plugin-types.js';
import type { ChannelSendOptions, ChannelSendResult } from '@xopcai/xopc/channels/channel-domain.js';
import type { OutboundMessage } from '@xopcai/xopc/channels/transport-types.js';
import type { TelegramAccountManager } from '../account-manager.js';
import { telegramReplyTracker } from '../reply-params.js';
import { TELEGRAM_CHANNEL_DEFAULTS } from '../plugin-defaults.js';

export function telegramTextChunker(text: string, limit: number): string[] {
  const chunks: string[] = [];
  const lines = text.split('\n');
  let current = '';
  for (const line of lines) {
    if ((current + '\n' + line).length > limit) {
      if (current) chunks.push(current);
      current = line;
    } else {
      current = current ? current + '\n' + line : line;
    }
  }
  if (current) chunks.push(current);
  return chunks;
}

function toDelivery(r: ChannelSendResult): OutboundDeliveryResult {
  return {
    messageId: r.messageId,
    chatId: r.chatId,
    success: r.success,
    error: r.error,
  };
}

export function createTelegramOutboundSendMethods(
  send: (options: ChannelSendOptions) => Promise<ChannelSendResult>,
  accountManager?: TelegramAccountManager,
): {
  sendText: (ctx: ChannelOutboundContext) => Promise<OutboundDeliveryResult>;
  sendMedia: (ctx: ChannelOutboundContext) => Promise<OutboundDeliveryResult>;
  sendPayload: (ctx: ChannelOutboundPayloadContext) => Promise<OutboundDeliveryResult>;
} {
  const resolveReply = (ctx: ChannelOutboundContext): string | undefined => {
    if (ctx.replyToId != null && String(ctx.replyToId).trim()) {
      return String(ctx.replyToId);
    }
    const accountId = ctx.accountId ?? 'default';
    const account = accountManager?.getAccount(accountId);
    const meta = ctx.outboundMetadata;
    const inboundMessageId =
      meta && typeof meta.inboundMessageId === 'string' ? meta.inboundMessageId : undefined;
    return telegramReplyTracker.resolveReplyToMessageId({
      mode: account?.replyToMode,
      inboundMessageId,
      accountId,
      chatId: ctx.to,
    });
  };

  return {
    sendText: async (ctx: ChannelOutboundContext) => {
      const result = await send({
        chatId: ctx.to,
        content: ctx.text,
        accountId: ctx.accountId ?? undefined,
        threadId: ctx.threadId?.toString(),
        replyToMessageId: resolveReply(ctx),
        silent: ctx.silent,
      });
      return toDelivery(result);
    },

    sendPayload: async (ctx: ChannelOutboundContext & { payload: unknown }) => {
      const payload = ctx.payload as OutboundMessage;
      const mediaFileName = typeof ctx.outboundMetadata?.mediaFileName === 'string'
        ? ctx.outboundMetadata.mediaFileName
        : undefined;
      const result = await send({
        chatId: ctx.to,
        content: ctx.text,
        type: payload.type,
        accountId: ctx.accountId ?? undefined,
        threadId: ctx.threadId?.toString(),
        replyToMessageId: resolveReply(ctx),
        silent: ctx.silent,
        mediaUrl: ctx.mediaUrl,
        mediaType: ctx.mediaType,
        mediaFileName,
        audioAsVoice: ctx.audioAsVoice,
      });
      return toDelivery(result);
    },

    sendMedia: async (ctx: ChannelOutboundContext) => {
      const mediaUrl = ctx.mediaUrl?.trim();
      if (!mediaUrl) {
        return { messageId: '', chatId: ctx.to, success: false, error: 'No media URL' };
      }
      const mediaFileName = typeof ctx.outboundMetadata?.mediaFileName === 'string'
        ? ctx.outboundMetadata.mediaFileName
        : undefined;
      const result = await send({
        chatId: ctx.to,
        content: ctx.text ?? '',
        accountId: ctx.accountId ?? undefined,
        threadId: ctx.threadId?.toString(),
        replyToMessageId: resolveReply(ctx),
        silent: ctx.silent,
        mediaUrl,
        mediaType: ctx.mediaType,
        mediaFileName,
        audioAsVoice: ctx.audioAsVoice,
      });
      return toDelivery(result);
    },
  };
}

export const TELEGRAM_OUTBOUND_DEFAULTS = {
  textChunkLimit: TELEGRAM_CHANNEL_DEFAULTS.outbound.textChunkLimit,
} as const;
