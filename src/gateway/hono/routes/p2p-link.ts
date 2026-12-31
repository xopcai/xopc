import { isMobileDevicePlatform } from '@xopcai/gateway-contract';
import type { Context, Hono, MiddlewareHandler } from 'hono';
import { z } from 'zod';

import { P2pLinkConfigSchema, type Config } from '../../../config/schema.js';
import {
  configureP2pLinkFromGatewayConfig,
  getP2pLinkService,
  isValidP2pEndpointId,
} from '../../../p2p-link/index.js';
import { getDevice } from '../../../storage/sqlite/device-access-repository.js';
import {
  getOrCreateGatewayIdentity,
  signGatewayPayload,
} from '../../../storage/sqlite/gateway-identity-repository.js';
import { createLogger } from '../../../utils/logger.js';
import { resolveGatewayServiceListenPort } from '../../host.js';
import { buckets } from '../../rate-limit/index.js';
import { getGatewayPrincipal } from '../../security/gateway-principal.js';
import type { AuthenticatedRouteDeps } from './deps.js';

const log = createLogger('Gateway:P2pLink');

const startP2pLinkBodySchema = z
  .strictObject({
    autoStart: z.boolean().optional(),
    relayUrls: z.array(z.string().url()).max(8).optional(),
    discoveryUrl: z.string().url().optional(),
    disableRelays: z.boolean().optional(),
  })
  .optional();

const registerPeerBodySchema = z.strictObject({
  endpointId: z.string().refine(isValidP2pEndpointId, 'Expected 64-character hex Iroh EndpointId'),
});

function isAdminPrincipal(c: Context): boolean {
  const kind = getGatewayPrincipal(c).kind;
  return kind === 'owner' || kind === 'trusted-proxy';
}

function createP2pMutationLimitMiddleware(): MiddlewareHandler {
  return async (c, next) => {
    const principalId = getGatewayPrincipal(c).principalId;
    const result = buckets.p2pMutate().consume(principalId);
    if (!result.allowed) {
      c.header('Retry-After', String(Math.ceil(result.retryAfterMs / 1000)));
      return c.json(
        { error: 'Too many P2P link operations. Try again later.', retryAfterMs: result.retryAfterMs },
        429,
      );
    }
    return next();
  };
}

export function registerP2pLinkRoutes(authenticated: Hono, deps: AuthenticatedRouteDeps): void {
  const p2pLink = getP2pLinkService();
  const mutationLimit = createP2pMutationLimitMiddleware();

  authenticated.get('/api/p2p-link/status', async (c) => {
    c.header('Cache-Control', 'no-store');
    configureP2pLinkFromGatewayConfig(deps.service.currentConfig);
    const status = await p2pLink.refreshStatus();
    return c.json(status);
  });

  authenticated.get('/api/p2p-link/peers', async (c) => {
    if (!isAdminPrincipal(c)) {
      return c.json({ ok: false, error: 'Owner access is required' }, 403);
    }
    c.header('Cache-Control', 'no-store');
    const status = await p2pLink.refreshStatus();
    return c.json({
      ok: true,
      endpointId: status.endpointId,
      allowedPeerCount: status.allowedPeerCount,
      activePeers: status.activePeers,
      pairedPeers: status.pairedPeers,
    });
  });

  authenticated.post('/api/p2p-link/peers/:deviceId/revoke', mutationLimit, async (c) => {
    if (!isAdminPrincipal(c)) {
      return c.json({ ok: false, error: 'Owner access is required' }, 403);
    }
    const deviceId = c.req.param('deviceId')?.trim();
    if (!deviceId) {
      return c.json({ ok: false, error: 'Invalid deviceId' }, 400);
    }
    const revoked = await p2pLink.revokeDevicePeer(deviceId);
    const status = await p2pLink.refreshStatus();
    c.header('Cache-Control', 'no-store');
    return c.json({ ok: true, deviceId, revoked, status });
  });

  authenticated.post('/api/p2p-link/start', mutationLimit, async (c) => {
    if (!isAdminPrincipal(c)) {
      return c.json({ ok: false, error: 'Owner access is required' }, 403);
    }
    const rawBody = await c.req.json().catch(() => undefined);
    const parsed = startP2pLinkBodySchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json({ ok: false, error: parsed.error.issues.map((i) => i.message).join('; ') }, 400);
    }

    const config = deps.service.currentConfig as Config;
    const merged = P2pLinkConfigSchema.safeParse({
      ...(config.p2pLink ?? {}),
      ...(parsed.data ?? {}),
      enabled: true,
    });
    if (!merged.success) {
      return c.json({ ok: false, error: merged.error.issues.map((i) => i.message).join('; ') }, 400);
    }

    const prevStatus = p2pLink.getStatus();
    const transportChanged =
      prevStatus.state === 'running' && (
        prevStatus.disableRelays !== merged.data.disableRelays
        || prevStatus.config.discoveryUrl !== merged.data.discoveryUrl
        || prevStatus.config.relayUrls.length !== merged.data.relayUrls.length
        || prevStatus.config.relayUrls.some((url, idx) => url !== merged.data.relayUrls[idx])
      );

    p2pLink.configure({
      enabled: merged.data.enabled,
      autoStart: merged.data.autoStart,
      relayUrls: merged.data.relayUrls,
      discoveryUrl: merged.data.discoveryUrl,
      disableRelays: merged.data.disableRelays,
      gatewayHost: '127.0.0.1',
    });

    const port = p2pLink.getIngressPort() ?? deps.gatewayListener?.port ?? resolveGatewayServiceListenPort(deps.service);
    try {
      const status = transportChanged
        ? await p2pLink.restart(port)
        : await p2pLink.start(port);
      config.p2pLink = merged.data;
      const saved = await deps.service.saveConfig(config);
      if (!saved.saved) {
        log.warn({ error: saved.error }, 'Failed to persist p2pLink config after start');
      }
      return c.json({ ok: true, status });
    } catch (err) {
      configureP2pLinkFromGatewayConfig(config);
      const em = err instanceof Error ? err.message : String(err);
      return c.json({ ok: false, error: em, status: p2pLink.getStatus() }, 500);
    }
  });

  authenticated.post('/api/p2p-link/stop', mutationLimit, async (c) => {
    if (!isAdminPrincipal(c)) {
      return c.json({ ok: false, error: 'Owner access is required' }, 403);
    }
    await p2pLink.stop();
    const config = deps.service.currentConfig as Config;
    if (config.p2pLink) {
      config.p2pLink = P2pLinkConfigSchema.parse({ ...config.p2pLink, enabled: false });
      configureP2pLinkFromGatewayConfig(config);
      await deps.service.saveConfig(config).catch((err) => {
        log.warn({ err }, 'Failed to persist p2pLink stop state');
      });
    }
    return c.json({ ok: true, status: p2pLink.getStatus() });
  });

  authenticated.post('/api/p2p-link/network-changed', async (c) => {
    if (!isAdminPrincipal(c)) {
      return c.json({ ok: false, error: 'Owner access is required' }, 403);
    }
    const body = (await c.req.json().catch(() => ({}))) as { reason?: unknown };
    const reason = typeof body.reason === 'string' && body.reason.trim() ? body.reason.trim() : 'electron';
    const notified = await p2pLink.notifyNetworkChanged(reason);
    return c.json({ ok: true, notified, state: p2pLink.getStatus().state });
  });

  /**
   * Silent upgrade path for already-paired devices (e.g. phones paired via FRP):
   * an authenticated paired mobile device registers its Iroh `endpointId` and receives
   * a gateway-signed bootstrap descriptor to connect directly over `xopc-link`.
   */
  authenticated.post('/api/p2p-link/peers/register', mutationLimit, async (c) => {
    const principal = getGatewayPrincipal(c);
    if (principal.kind !== 'device' || !principal.deviceId) {
      return c.json({ ok: false, error: { code: 'DEVICE_REQUIRED', message: 'Device access required' } }, 403);
    }
    const device = getDevice(principal.deviceId);
    if (!device || device.revokedAt !== undefined || !isMobileDevicePlatform(device.platform)) {
      return c.json({ ok: false, error: { code: 'MOBILE_DEVICE_REQUIRED', message: 'Active mobile device required' } }, 403);
    }
    const parsed = registerPeerBodySchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return c.json({ ok: false, error: { code: 'BAD_REQUEST', message: 'Invalid P2P endpointId' } }, 400);
    }

    await p2pLink.allowDevicePeer(principal.deviceId, parsed.data.endpointId);
    const status = await p2pLink.refreshStatus();
    if (status.state !== 'running' || !status.endpointId) {
      return c.json({
        ok: true,
        bound: true,
        available: false,
        state: status.state,
      });
    }

    const identity = getOrCreateGatewayIdentity();
    const signedPayload = Buffer.from(
      JSON.stringify({
        purpose: 'p2p-link-bootstrap-v1',
        gatewayId: identity.id,
        deviceId: principal.deviceId,
        gatewayEndpointId: status.endpointId,
        relayUrls: status.disableRelays ? [] : status.relayUrls,
        discoveryUrl: status.disableRelays ? null : status.discoveryUrl,
        directAddrs: status.directAddrs,
        issuedAt: Date.now(),
      }),
    ).toString('base64url');

    c.header('Cache-Control', 'no-store');
    return c.json({
      ok: true,
      bound: true,
      available: true,
      signedPayload,
      signature: signGatewayPayload(signedPayload),
    });
  });
}
