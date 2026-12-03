import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Bot } from 'grammy';

import type { Config } from '@xopcai/xopc/config/schema.js';
import type { ChannelOutboundAdapter } from '@xopcai/xopc/channels/plugin-types.js';

import { createTelegramAgentTools } from '../tools/telegram-tools.js';
import { telegramObservedCache } from '../observed-cache.js';

describe('Telegram AgentTools', () => {
  afterEach(() => {
    telegramObservedCache.clear();
  });

  it('executes send, manage, getChat, and readObserved tools', async () => {
    const fakeBot = {
      api: {
        sendPoll: vi.fn(async () => ({ message_id: 77 })),
        editMessageText: vi.fn(async () => true),
        deleteMessage: vi.fn(async () => true),
        setMessageReaction: vi.fn(async () => true),
        pinChatMessage: vi.fn(async () => true),
        unpinChatMessage: vi.fn(async () => true),
        getChat: vi.fn(async () => ({ id: -1001, type: 'supergroup', title: 'Core Team', username: 'coreteam' })),
        getChatMemberCount: vi.fn(async () => 42),
      },
    } as unknown as Bot;

    const fakeOutbound: ChannelOutboundAdapter = {
      deliveryMode: 'direct',
      sendText: vi.fn(async (ctx) => ({
        channel: 'telegram',
        chatId: ctx.to,
        messageId: '88',
        success: true,
      })),
    };

    telegramObservedCache.record({
      accountId: 'default',
      chatId: '-1001',
      messageId: '10',
      senderId: 'u1',
      senderUsername: 'alice',
      isGroup: true,
      text: 'Hello Telegram',
      timestamp: Date.now(),
    });

    const tools = createTelegramAgentTools({
      getConfig: () => ({}) as Config,
      getBot: () => fakeBot,
      getOutbound: () => fakeOutbound,
    });
    const byName = new Map(tools.map((t) => [t.name, t]));
    expect(byName.size).toBe(4);

    const textRes = await byName.get('telegram_send_message')!.execute(
      'c1',
      { chatId: '-1001', text: 'Ship it!' },
      undefined,
      undefined,
    );
    expect((textRes.details as any).messageId).toBe('88');

    const pollRes = await byName.get('telegram_send_message')!.execute(
      'c2',
      { chatId: '-1001', pollQuestion: 'Lunch?', pollOptions: ['Ramen', 'Tacos'] },
      undefined,
      undefined,
    );
    expect((pollRes.details as any).messageId).toBe('77');

    await byName.get('telegram_manage_message')!.execute(
      'c3',
      { action: 'react', chatId: '-1001', messageId: 88, emoji: '🔥' },
      undefined,
      undefined,
    );
    expect(fakeBot.api.setMessageReaction).toHaveBeenCalled();

    await byName.get('telegram_manage_message')!.execute(
      'c4',
      { action: 'pin', chatId: '-1001', messageId: 88 },
      undefined,
      undefined,
    );
    expect(fakeBot.api.pinChatMessage).toHaveBeenCalled();

    const chatRes = await byName.get('telegram_get_chat')!.execute(
      'c5',
      { chatId: '-1001' },
      undefined,
      undefined,
    );
    expect((chatRes.details as any)).toMatchObject({
      ok: true,
      memberCount: 42,
      chat: { title: 'Core Team', username: 'coreteam' },
    });

    const obsRes = await byName.get('telegram_read_observed_messages')!.execute(
      'c6',
      { chatId: '-1001' },
      undefined,
      undefined,
    );
    expect((obsRes.details as any).messages[0].text).toBe('Hello Telegram');
  });
});
