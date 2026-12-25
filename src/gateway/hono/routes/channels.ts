import {
  channelActionBodySchema,
  channelPairingApproveBodySchema,
  channelPairingQuerySchema,
  channelPairingSenderBodySchema,
} from '@xopcai/gateway-contract';
import type { Hono } from 'hono';

import {
  approveChannelPairing,
  approveChannelPairingBySender,
  dismissChannelPairingPending,
  listChannelPairingState,
  listChannelPairingSummary,
  revokeChannelPairingPaired,
} from '../../../channels/pairing/pairing-service.js';
import {
  buildChannelCatalogForConfig,
  buildChannelCatalogFromSnapshot,
  getChannelSetupStatus,
} from '../../../channels/catalog/channel-catalog-service.js';
import type { Config } from '../../../config/index.js';
import { redactEnterpriseChannelSecret } from '../../../channels/enterprise/config-surface.js';
import type { ChannelRuntimeActionPayload } from '../../../channels/plugins/types.adapters.js';
import { defineGatewayRoute } from './define-route.js';
import type { AuthenticatedRouteDeps } from './deps.js';

const BUNDLE_ID = 'channels';

function channelIdParam(raw: string | undefined): string {
  return (raw ?? '').trim().toLowerCase();
}

function actionPayloadChangedConfig(payload: ChannelRuntimeActionPayload | undefined): boolean {
  return Boolean(payload && 'configChanged' in payload && payload.configChanged === true);
}

function localeFromRequest(c: { req: { query(name: string): string | undefined; header(name: string): string | undefined } }): string | undefined {
  return c.req.query('locale') ?? c.req.header('X-XOPC-Locale') ?? c.req.header('Accept-Language')?.split(',')[0];
}

export function registerChannelRoutes(authenticated: Hono, deps: AuthenticatedRouteDeps): void {
  const { service, strictRateLimitMiddleware } = deps;
  const channelRateLimitMiddleware = deps.channelRateLimitMiddleware ?? strictRateLimitMiddleware;

  defineGatewayRoute(authenticated, {
    method: 'get',
    path: '/api/channels/catalog',
    bundleId: BUNDLE_ID,
    handler: ({ c }) => {
      const snapshot = service.getExtensionLoader()?.getManifestSnapshot();
      const locale = localeFromRequest(c);
      const catalog = snapshot
        ? buildChannelCatalogFromSnapshot(snapshot, { locale })
        : buildChannelCatalogForConfig(service.currentConfig, { locale });
      const running = new Set(service.getRunningChannelIds());
      return c.json({
        ok: true,
        payload: {
          channels: catalog.entries.map((entry) => {
            const setupStatus = getChannelSetupStatus(service.currentConfig, entry.id, entry);
            return {
              ...entry,
              enabled: setupStatus.enabled,
              configured: setupStatus.ready,
              setupStatus,
              runtime: running.has(entry.id) ? 'loaded' : 'missing',
            };
          }),
        },
      });
    },
  });

  defineGatewayRoute(authenticated, {
    method: 'get',
    path: '/api/channels/status',
    bundleId: BUNDLE_ID,
    handler: ({ c }) => {
      const channels = service.getChannelsStatus();
      return c.json({ ok: true, payload: { channels } });
    },
  });

  defineGatewayRoute(authenticated, {
    method: 'get',
    path: '/api/channels/meta',
    bundleId: BUNDLE_ID,
    handler: ({ c }) => {
      const channels = service.getChannelsHubMeta();
      return c.json({ ok: true, payload: { channels } });
    },
  });

  defineGatewayRoute(authenticated, {
    method: 'get',
    path: '/api/channels/:channelId/config',
    bundleId: BUNDLE_ID,
    handler: ({ c }) => {
      const channel = channelIdParam(c.req.param('channelId'));
      if (!channel) {
        return c.json({ ok: false, error: { code: 'BAD_REQUEST', message: 'Missing channel id' } }, 400);
      }
      const plugin = service.getChannelRuntimePlugin(channel);
      const value =
        plugin?.configSurface?.buildConfigSurface(service.currentConfig) ??
        redactEnterpriseChannelSecret(channel, service.currentConfig.channels?.[channel]) ??
        {};
      return c.json({ ok: true, payload: { config: value } });
    },
  });

  defineGatewayRoute(authenticated, {
    method: 'post',
    path: '/api/channels/:channelId/actions/:actionId',
    bundleId: BUNDLE_ID,
    middleware: channelRateLimitMiddleware,
    bodySchema: channelActionBodySchema,
    bodyParseMode: 'lenient-json',
    handler: async ({ c, body }) => {
      const channel = channelIdParam(c.req.param('channelId'));
      const action = c.req.param('actionId')?.trim() ?? '';
      if (!channel || !action) {
        return c.json({ ok: false, error: { code: 'BAD_REQUEST', message: 'Missing channel/action id' } }, 400);
      }
      const plugin = await service.ensureChannelRuntimePlugin(channel);
      if (!plugin) {
        return c.json({ ok: false, error: { code: 'CHANNEL_RUNTIME_MISSING', message: 'Channel runtime is not loaded' } }, 404);
      }

      if (action === 'doctor.run' && plugin.doctor) {
        const checks = await plugin.doctor.check({ cfg: service.currentConfig, locale: localeFromRequest(c) });
        return c.json({ ok: true, payload: { type: 'diagnostics', checks } });
      }

      if (plugin.runtimeActions) {
        const currentConfig = service.currentConfig;
        const result = await plugin.runtimeActions.runAction({
          cfg: currentConfig,
          locale: localeFromRequest(c),
          actionId: action,
          accountId: body.accountId,
          input: body.input,
        });
        if (!result.ok) {
          return c.json({ ok: false, error: { code: 'CHANNEL_ACTION_FAILED', message: result.message ?? 'Channel action failed' } }, 400);
        }
        let payload = result.payload;
        if (result.nextConfig) {
          const saved = await service.saveConfig(result.nextConfig, currentConfig, result.beforeConfigSaved);
          if (!saved.saved) {
            if (saved.conflict) {
              return c.json({ ok: false, error: { code: 'CHANNEL_CONFIG_CHANGED', message: 'Channel settings changed. Reload and retry.' } }, 409);
            }
            return c.json({ ok: false, error: { code: 'CHANNEL_ACTION_FAILED', message: saved.error ?? 'Failed to save channel config' } }, 500);
          }
          const afterSave = await result.onConfigSaved?.();
          if (afterSave) payload = afterSave;
        } else if (actionPayloadChangedConfig(result.payload)) {
          await service.reloadConfig();
        }
        return c.json({ ok: true, payload: payload ?? {} });
      }

      return c.json(
        {
          ok: false,
          error: {
            code: 'ACTION_NOT_IMPLEMENTED',
            message: `Channel action "${channel}.${action}" is not implemented by the runtime adapter.`,
          },
        },
        501,
      );
    },
  });

  defineGatewayRoute(authenticated, {
    method: 'get',
    path: '/api/channels/:channelId/pairing',
    bundleId: BUNDLE_ID,
    querySchema: channelPairingQuerySchema,
    handler: ({ c, query }) => {
      const channel = channelIdParam(c.req.param('channelId'));
      if (!channel) {
        return c.json({ ok: false, error: { code: 'BAD_REQUEST', message: 'Missing channel id' } }, 400);
      }
      const config = service.currentConfig as Config | undefined;
      const state = listChannelPairingState({ channel, accountId: query.account, config });
      return c.json({ ok: true, payload: state });
    },
  });

  defineGatewayRoute(authenticated, {
    method: 'get',
    path: '/api/channels/pairing/summary',
    bundleId: BUNDLE_ID,
    handler: ({ c }) => {
      const config = service.currentConfig as Config | undefined;
      const summary = listChannelPairingSummary(config);
      return c.json({ ok: true, payload: { summary } });
    },
  });

  defineGatewayRoute(authenticated, {
    method: 'post',
    path: '/api/channels/:channelId/pairing/approve',
    bundleId: BUNDLE_ID,
    middleware: channelRateLimitMiddleware,
    bodySchema: channelPairingApproveBodySchema,
    bodyParseMode: 'lenient-json',
    handler: ({ c, body }) => {
      const channel = channelIdParam(c.req.param('channelId'));
      const result = approveChannelPairing({ channel, accountId: body.accountId, code: body.code });
      if (result.ok === false) {
        return c.json({ ok: false, error: { code: 'PAIRING_INVALID', message: result.error } }, 400);
      }
      return c.json({ ok: true, payload: { senderId: result.senderId, alreadyPaired: result.alreadyPaired } });
    },
  });

  defineGatewayRoute(authenticated, {
    method: 'post',
    path: '/api/channels/:channelId/pairing/approve-sender',
    bundleId: BUNDLE_ID,
    middleware: channelRateLimitMiddleware,
    bodySchema: channelPairingSenderBodySchema,
    bodyParseMode: 'lenient-json',
    handler: ({ c, body }) => {
      const channel = channelIdParam(c.req.param('channelId'));
      const result = approveChannelPairingBySender({
        channel,
        accountId: body.accountId,
        senderId: body.senderId,
      });
      if (result.ok === false) {
        return c.json({ ok: false, error: { code: 'PAIRING_INVALID', message: result.error } }, 400);
      }
      return c.json({ ok: true, payload: { senderId: result.senderId, alreadyPaired: result.alreadyPaired } });
    },
  });

  defineGatewayRoute(authenticated, {
    method: 'delete',
    path: '/api/channels/:channelId/pairing/paired',
    bundleId: BUNDLE_ID,
    middleware: channelRateLimitMiddleware,
    bodySchema: channelPairingSenderBodySchema,
    bodyParseMode: 'lenient-json',
    handler: ({ c, body }) => {
      const channel = channelIdParam(c.req.param('channelId'));
      const result = revokeChannelPairingPaired({
        channel,
        accountId: body.accountId,
        senderId: body.senderId,
      });
      if (result.ok === false) {
        return c.json({ ok: false, error: { code: 'BAD_REQUEST', message: result.error } }, 400);
      }
      return c.json({ ok: true, payload: { changed: result.changed } });
    },
  });

  defineGatewayRoute(authenticated, {
    method: 'delete',
    path: '/api/channels/:channelId/pairing/pending',
    bundleId: BUNDLE_ID,
    middleware: channelRateLimitMiddleware,
    bodySchema: channelPairingSenderBodySchema,
    bodyParseMode: 'lenient-json',
    handler: ({ c, body }) => {
      const channel = channelIdParam(c.req.param('channelId'));
      const result = dismissChannelPairingPending({
        channel,
        accountId: body.accountId,
        senderId: body.senderId,
      });
      if (result.ok === false) {
        return c.json({ ok: false, error: { code: 'PAIRING_INVALID', message: result.error } }, 400);
      }
      return c.json({ ok: true, payload: { senderId: result.senderId } });
    },
  });

  defineGatewayRoute(authenticated, {
    method: 'get',
    path: '/api/channels/:channelId/doctor',
    bundleId: BUNDLE_ID,
    handler: async ({ c }) => {
      const channel = channelIdParam(c.req.param('channelId'));
      const plugin = service.getChannelRuntimePlugin(channel);
      if (!plugin?.doctor) {
        return c.json({ ok: true, payload: { checks: [] } });
      }
      const checks = await plugin.doctor.check({ cfg: service.currentConfig });
      return c.json({ ok: true, payload: { checks } });
    },
  });

  defineGatewayRoute(authenticated, {
    method: 'post',
    path: '/api/channels/:channelId/restart',
    bundleId: BUNDLE_ID,
    middleware: channelRateLimitMiddleware,
    handler: async ({ c }) => {
      const channel = channelIdParam(c.req.param('channelId'));
      await service.restartChannel(channel);
      return c.json({ ok: true, payload: { restarted: true } });
    },
  });
}
