import { describe, expect, it } from 'vitest';

import {
  dispatchChannelWebhook,
  listRegisteredChannelWebhooks,
  normalizeChannelWebhookPath,
  registerChannelWebhookRoute,
} from '../channel-webhook-bridge.js';
import { ExtensionApiImpl } from '../../extensions/api.js';
import type { Config } from '../../config/config-surface.js';

describe('channel-webhook-bridge', () => {
  it('dispatches exact and longest-prefix matches and rejects conflicts & traversal', async () => {
    expect(() => normalizeChannelWebhookPath('/')).toThrow();
    expect(() => normalizeChannelWebhookPath('/webhooks/../secret')).toThrow();

    const unregBase = registerChannelWebhookRoute({
      path: '/webhooks/demo/',
      ownerId: 'ext:demo',
      handler: async (req) => ({ status: 200, body: { route: 'base', path: req.path } }),
    });
    const unregSpecific = registerChannelWebhookRoute({
      path: '/webhooks/demo/events',
      ownerId: 'ext:demo',
      handler: async (req) => ({ status: 200, body: { route: 'specific', path: req.path, body: req.rawBody } }),
    });

    try {
      expect(() =>
        registerChannelWebhookRoute({
          path: '/webhooks/demo/events',
          ownerId: 'ext:other',
          handler: async () => ({ status: 200 }),
        }),
      ).toThrow(/conflict/i);

      const exact = await dispatchChannelWebhook({
        method: 'POST',
        path: '/webhooks/demo/events',
        rawBody: '{"ok":true}',
        headers: { 'content-type': 'application/json' },
        query: {},
      });
      expect(exact).toEqual({ status: 200, body: { route: 'specific', path: '/webhooks/demo/events', body: '{"ok":true}' } });

      const prefix = await dispatchChannelWebhook({
        method: 'POST',
        path: '/webhooks/demo/other/sub',
        rawBody: '',
        headers: {},
        query: {},
      });
      expect(prefix).toEqual({ status: 200, body: { route: 'base', path: '/webhooks/demo/other/sub' } });

      const miss = await dispatchChannelWebhook({
        method: 'POST',
        path: '/webhooks/unregistered',
        rawBody: '',
        headers: {},
        query: {},
      });
      expect(miss).toBeNull();
    } finally {
      unregBase();
      unregSpecific();
    }
  });

  it('auto-unregisters routes registered via ExtensionApi.registerWebhookRoute on _cleanup()', async () => {
    const logger = { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} };
    const api = new ExtensionApiImpl(
      'custom-channel',
      'Custom Channel',
      '1.0.0',
      '/tmp/custom',
      {} as Config,
      {},
      logger,
      (p) => p,
      undefined,
      { httpRoutes: ['/webhooks/custom-channel'] },
    );

    expect(() =>
      api.registerWebhookRoute('/webhooks/undeclared', async () => ({ status: 200 })),
    ).toThrow(/contracts\.httpRoutes/);

    api.registerWebhookRoute('/webhooks/custom-channel', async (req) => ({
      status: 202,
      body: { received: req.rawBody },
    }));

    expect(listRegisteredChannelWebhooks().some((w) => w.path === '/webhooks/custom-channel')).toBe(true);
    const res = await dispatchChannelWebhook({
      method: 'POST',
      path: '/webhooks/custom-channel',
      rawBody: 'ping',
      headers: {},
      query: {},
    });
    expect(res).toEqual({ status: 202, body: { received: 'ping' } });

    api._cleanup();
    expect(listRegisteredChannelWebhooks().some((w) => w.path === '/webhooks/custom-channel')).toBe(false);
  });
});
