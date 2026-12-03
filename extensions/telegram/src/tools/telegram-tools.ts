import { Type, type Static } from '@sinclair/typebox';
import type { AgentTool } from '@earendil-works/pi-agent-core';
import type { Bot } from 'grammy';

import type { Config } from '@xopcai/xopc/config/schema.js';
import type { ChannelOutboundAdapter } from '@xopcai/xopc/channels/plugin-types.js';

import { telegramObservedCache } from '../observed-cache.js';
import {
  telegramDeleteMessage,
  telegramEditMessage,
  telegramSendPoll,
  telegramSetReaction,
} from '../telegram-actions.js';

export interface TelegramToolDeps {
  getConfig: () => Config | undefined;
  getBot: (accountId: string) => Bot | undefined;
  getOutbound: () => ChannelOutboundAdapter | undefined;
}

function jsonText(value: unknown): string {
  return JSON.stringify(value, null, 2);
}

function requireBot(deps: TelegramToolDeps, accountId: string): Bot {
  const bot = deps.getBot(accountId);
  if (!bot) {
    throw new Error(`Telegram account "${accountId}" is not running or not configured.`);
  }
  return bot;
}

const SendMessageSchema = Type.Object({
  chatId: Type.String({ description: 'Target Telegram chat ID (numeric user/group ID or @channelusername).' }),
  text: Type.Optional(Type.String({ description: 'Message text or media caption.' })),
  mediaUrl: Type.Optional(Type.String({ description: 'Optional local file path, data URL, or HTTPS media URL.' })),
  mediaType: Type.Optional(Type.Union([Type.Literal('photo'), Type.Literal('document'), Type.Literal('audio'), Type.Literal('video')])),
  replyToMessageId: Type.Optional(Type.String({ description: 'Optional Telegram message ID to reply to.' })),
  threadId: Type.Optional(Type.Integer({ description: 'Optional forum topic message_thread_id.' })),
  pollQuestion: Type.Optional(Type.String({ description: 'Optional poll question (creates a Telegram poll when paired with pollOptions).' })),
  pollOptions: Type.Optional(Type.Array(Type.String(), { minItems: 2, maxItems: 10 })),
  accountId: Type.Optional(Type.String()),
});

const ManageMessageSchema = Type.Object({
  action: Type.Union([
    Type.Literal('edit'),
    Type.Literal('delete'),
    Type.Literal('react'),
    Type.Literal('pin'),
    Type.Literal('unpin'),
  ]),
  chatId: Type.String({ description: 'Target Telegram chat ID.' }),
  messageId: Type.Integer({ description: 'Numeric Telegram message ID.' }),
  text: Type.Optional(Type.String({ description: 'New message text (for action="edit").' })),
  emoji: Type.Optional(Type.String({ description: 'Reaction emoji (for action="react", e.g. "👍").' })),
  disableNotification: Type.Optional(Type.Boolean({ description: 'Silent pin (for action="pin").' })),
  accountId: Type.Optional(Type.String()),
});

const GetChatSchema = Type.Object({
  chatId: Type.String({ description: 'Target Telegram chat ID or @username.' }),
  accountId: Type.Optional(Type.String()),
});

const ReadObservedSchema = Type.Object({
  chatId: Type.String({ description: 'Observed Telegram chat ID.' }),
  limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 50 })),
  accountId: Type.Optional(Type.String()),
});

export function createTelegramAgentTools(deps: TelegramToolDeps): AgentTool<any, any>[] {
  const sendMessageTool: AgentTool<typeof SendMessageSchema, Record<string, unknown>> = {
    name: 'telegram_send_message',
    label: 'Telegram Send Message',
    description:
      'Send a Telegram text message, media attachment, or poll to a chat or forum topic.',
    parameters: SendMessageSchema,
    async execute(_id, rawParams) {
      const p = rawParams as Static<typeof SendMessageSchema>;
      const accountId = p.accountId?.trim() || 'default';
      const bot = requireBot(deps, accountId);

      if (p.pollQuestion && p.pollOptions && p.pollOptions.length >= 2) {
        const messageId = await telegramSendPoll({
          bot,
          chatId: p.chatId,
          question: p.pollQuestion,
          options: p.pollOptions,
          threadId: p.threadId,
        });
        if (!messageId) throw new Error('Telegram sendPoll failed');
        const details = { ok: true, chatId: p.chatId, messageId: String(messageId), kind: 'poll' };
        return { content: [{ type: 'text', text: jsonText(details) }], details };
      }

      const outbound = deps.getOutbound();
      const cfg = deps.getConfig();
      if (p.mediaUrl) {
        if (!outbound?.sendMedia || !cfg) {
          throw new Error('Telegram outbound media sender is unavailable.');
        }
        const res = await outbound.sendMedia({
          cfg,
          to: p.chatId,
          text: p.text ?? '',
          mediaUrl: p.mediaUrl,
          mediaType: p.mediaType,
          accountId,
          replyToId: p.replyToMessageId,
          threadId: p.threadId !== undefined ? String(p.threadId) : undefined,
        });
        if (!res.success) throw new Error(res.error || 'Telegram media delivery failed');
        const details = { ok: true, chatId: p.chatId, messageId: res.messageId, kind: 'media' };
        return { content: [{ type: 'text', text: jsonText(details) }], details };
      }

      if (!p.text) {
        throw new Error('Provide text, mediaUrl, or pollQuestion + pollOptions.');
      }

      if (outbound?.sendText && cfg) {
        const res = await outbound.sendText({
          cfg,
          to: p.chatId,
          text: p.text,
          accountId,
          replyToId: p.replyToMessageId,
          threadId: p.threadId !== undefined ? String(p.threadId) : undefined,
        });
        if (!res.success) throw new Error(res.error || 'Telegram text delivery failed');
        const details = { ok: true, chatId: p.chatId, messageId: res.messageId, kind: 'text' };
        return { content: [{ type: 'text', text: jsonText(details) }], details };
      }

      const sent = await bot.api.sendMessage(p.chatId, p.text, {
        ...(p.threadId ? { message_thread_id: p.threadId } : {}),
        ...(p.replyToMessageId ? { reply_parameters: { message_id: Number(p.replyToMessageId) } } : {}),
      });
      const details = { ok: true, chatId: p.chatId, messageId: String(sent.message_id), kind: 'text' };
      return { content: [{ type: 'text', text: jsonText(details) }], details };
    },
  };

  const manageMessageTool: AgentTool<typeof ManageMessageSchema, Record<string, unknown>> = {
    name: 'telegram_manage_message',
    label: 'Telegram Manage Message',
    description: 'Edit, delete, react to, pin, or unpin a Telegram message.',
    parameters: ManageMessageSchema,
    async execute(_id, rawParams) {
      const p = rawParams as Static<typeof ManageMessageSchema>;
      const accountId = p.accountId?.trim() || 'default';
      const bot = requireBot(deps, accountId);

      if (p.action === 'edit') {
        if (!p.text) throw new Error('telegram_manage_message edit requires text');
        const ok = await telegramEditMessage({ bot, chatId: p.chatId, messageId: p.messageId, text: p.text });
        if (!ok) throw new Error('Telegram editMessageText failed');
      } else if (p.action === 'delete') {
        const ok = await telegramDeleteMessage({ bot, chatId: p.chatId, messageId: p.messageId });
        if (!ok) throw new Error('Telegram deleteMessage failed');
      } else if (p.action === 'react') {
        if (!p.emoji) throw new Error('telegram_manage_message react requires emoji');
        const ok = await telegramSetReaction({ bot, chatId: p.chatId, messageId: p.messageId, emoji: p.emoji });
        if (!ok) throw new Error('Telegram setMessageReaction failed');
      } else if (p.action === 'pin') {
        await bot.api.pinChatMessage(p.chatId, p.messageId, {
          disable_notification: p.disableNotification ?? true,
        });
      } else if (p.action === 'unpin') {
        await bot.api.unpinChatMessage(p.chatId, p.messageId);
      }

      const details = { ok: true, action: p.action, chatId: p.chatId, messageId: p.messageId };
      return { content: [{ type: 'text', text: jsonText(details) }], details };
    },
  };

  const getChatTool: AgentTool<typeof GetChatSchema, Record<string, unknown>> = {
    name: 'telegram_get_chat',
    label: 'Telegram Get Chat',
    description: 'Inspect a Telegram chat (title, type, username, description, and member count).',
    parameters: GetChatSchema,
    async execute(_id, rawParams) {
      const p = rawParams as Static<typeof GetChatSchema>;
      const accountId = p.accountId?.trim() || 'default';
      const bot = requireBot(deps, accountId);
      const chat = await bot.api.getChat(p.chatId);
      let memberCount: number | undefined;
      try {
        memberCount = await bot.api.getChatMemberCount(p.chatId);
      } catch {
        // Optional for some private chats
      }
      const details = {
        ok: true,
        chat: {
          id: chat.id,
          type: chat.type,
          ...('title' in chat && chat.title ? { title: chat.title } : {}),
          ...('username' in chat && chat.username ? { username: chat.username } : {}),
          ...('description' in chat && chat.description ? { description: chat.description } : {}),
        },
        ...(memberCount !== undefined ? { memberCount } : {}),
      };
      return { content: [{ type: 'text', text: jsonText(details) }], details };
    },
  };

  const readObservedTool: AgentTool<typeof ReadObservedSchema, Record<string, unknown>> = {
    name: 'telegram_read_observed_messages',
    label: 'Telegram Read Observed Messages',
    description: 'Read recent messages observed by the Telegram bot in a chat.',
    parameters: ReadObservedSchema,
    async execute(_id, rawParams) {
      const p = rawParams as Static<typeof ReadObservedSchema>;
      const accountId = p.accountId?.trim() || 'default';
      const messages = telegramObservedCache.read(accountId, p.chatId, p.limit ?? 20);
      const details = { accountId, chatId: p.chatId, count: messages.length, messages };
      return { content: [{ type: 'text', text: jsonText(details) }], details };
    },
  };

  return [sendMessageTool, manageMessageTool, getChatTool, readObservedTool];
}
