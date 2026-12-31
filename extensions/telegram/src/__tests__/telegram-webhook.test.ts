import { afterEach, describe, expect, it, vi } from 'vitest';
import { MessageBus } from '@xopcai/xopc/infra/bus/index.js';
import type { Config } from '@xopcai/xopc/config/schema.js';
import {
  dispatchChannelWebhook,
  listRegisteredChannelWebhooks,
} from '@xopcai/xopc/channels/channel-webhook-bridge.js';

const { setWebhookMock, deleteWebhookMock, getMeMock, handleUpdateMock } = vi.hoisted(() => ({
  setWebhookMock: vi.fn(async () => true),
  deleteWebhookMock: vi.fn(async () => true),
  getMeMock: vi.fn(async () => ({ id: 999, is_bot: true, first_name: 'TestBot', username: 'xopc_test_bot' })),
  handleUpdateMock: vi.fn(async () => {}),
}));

vi.mock('grammy', async (importOriginal) => {
  const actual = await importOriginal<typeof import('grammy')>();
  class MockBot {
    botInfo: unknown;
    api = {
      getMe: getMeMock,
      setWebhook: setWebhookMock,
      deleteWebhook: deleteWebhookMock,
      getUpdates: vi.fn(async () => []),
    };
    on = vi.fn();
    handleUpdate = handleUpdateMock;
    stop = vi.fn();
  }
  return {
    ...actual,
    Bot: MockBot,
  };
});

import { TelegramChannelPlugin } from '../plugin.js';

describe('TelegramChannelPlugin webhook mode', () => {
  let plugin: TelegramChannelPlugin | undefined;

  afterEach(async () => {
    if (plugin) {
      await plugin.stop();
      plugin = undefined;
    }
    vi.clearAllMocks();
  });

  it('registers channel webhook route, enforces secret token and JSON validation, dispatches updates, and unregisters on stop', async () => {
    const cfg = {
      channels: {
        telegram: {
          enabled: true,
          accounts: {
            default: {
              accountId: 'default',
              enabled: true,
              botToken: '123456:TEST_WEBHOOK_TOKEN',
              webhookUrl: 'https://app.xopc.ai/webhooks/t/whk_test123',
              webhookSecret: 'super-secret-tg',
            },
          },
        },
      },
    } as unknown as Config;

    plugin = new TelegramChannelPlugin();
    await plugin.init({
      bus: new MessageBus(),
      config: cfg,
      channelConfig: cfg.channels?.telegram as Record<string, unknown>,
    });

    await plugin.start();

    expect(setWebhookMock).toHaveBeenCalledWith('https://app.xopc.ai/webhooks/t/whk_test123', {
      secret_token: 'super-secret-tg',
      drop_pending_updates: false,
    });
    expect(listRegisteredChannelWebhooks().some((entry) => entry.path === '/webhooks/telegram')).toBe(true);

    // 1. Reject GET with 405
    const methodRes = await dispatchChannelWebhook({
      method: 'GET',
      path: '/webhooks/telegram',
      rawBody: '',
      headers: {},
      query: {},
    });
    expect(methodRes?.status).toBe(405);

    // 2. Reject invalid secret token with 401
    const badSecretRes = await dispatchChannelWebhook({
      method: 'POST',
      path: '/webhooks/telegram',
      rawBody: JSON.stringify({ update_id: 1 }),
      headers: { 'x-telegram-bot-api-secret-token': 'wrong-secret' },
      query: {},
    });
    expect(badSecretRes?.status).toBe(401);
    expect(handleUpdateMock).not.toHaveBeenCalled();

    // 3. Reject malformed payload with 400
    const badJsonRes = await dispatchChannelWebhook({
      method: 'POST',
      path: '/webhooks/telegram',
      rawBody: '{not-json',
      headers: { 'x-telegram-bot-api-secret-token': 'super-secret-tg' },
      query: {},
    });
    expect(badJsonRes?.status).toBe(400);

    // 4. Accept valid update with valid secret token and dispatch to bot.handleUpdate
    const okRes = await dispatchChannelWebhook({
      method: 'POST',
      path: '/webhooks/telegram',
      rawBody: JSON.stringify({ update_id: 42, message: { message_id: 1, text: 'hello' } }),
      headers: { 'x-telegram-bot-api-secret-token': 'super-secret-tg' },
      query: {},
    });
    expect(okRes?.status).toBe(200);
    expect(okRes?.body).toEqual({ ok: true });
    expect(handleUpdateMock).toHaveBeenCalledTimes(1);
    expect(handleUpdateMock).toHaveBeenCalledWith(expect.objectContaining({ update_id: 42 }));

    // 5. Normal stop (e.g. hibernation) unregisters local route WITHOUT deleting remote webhook
    await plugin.stop();
    expect(deleteWebhookMock).not.toHaveBeenCalled();
    expect(listRegisteredChannelWebhooks().some((entry) => entry.path === '/webhooks/telegram')).toBe(false);

    // 6. Restart in webhook mode then switch to polling via config reload -> clears remote webhook before getUpdates
    await plugin.start();
    expect(listRegisteredChannelWebhooks().some((entry) => entry.path === '/webhooks/telegram')).toBe(true);
    const pollingCfg = {
      channels: {
        telegram: {
          enabled: true,
          accounts: {
            default: {
              accountId: 'default',
              enabled: true,
              botToken: '123456:TEST_WEBHOOK_TOKEN',
              webhookUrl: '',
              webhookSecret: '',
            },
          },
        },
      },
    } as unknown as Config;
    await plugin.onConfigUpdated(pollingCfg);
    expect(deleteWebhookMock).toHaveBeenCalledWith({ drop_pending_updates: false });
    expect(listRegisteredChannelWebhooks().some((entry) => entry.path === '/webhooks/telegram')).toBe(false);
    await plugin.stop();
    plugin = undefined;
  });

  it('fails closed when webhookUrl is configured without webhookSecret', async () => {
    const cfg = {
      channels: {
        telegram: {
          enabled: true,
          accounts: {
            default: {
              accountId: 'default',
              enabled: true,
              botToken: '123456:TEST_WEBHOOK_TOKEN',
              webhookUrl: 'https://app.xopc.ai/webhooks/t/whk_test123',
            },
          },
        },
      },
    } as unknown as Config;

    plugin = new TelegramChannelPlugin();
    await plugin.init({
      bus: new MessageBus(),
      config: cfg,
      channelConfig: cfg.channels?.telegram as Record<string, unknown>,
    });

    await plugin.start();
    expect(setWebhookMock).not.toHaveBeenCalled();
    expect(listRegisteredChannelWebhooks().some((entry) => entry.path === '/webhooks/telegram')).toBe(false);
  });
});
