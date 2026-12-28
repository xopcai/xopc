import os from 'node:os';
import { registerDesktopExecutionStopPublicRoutes } from './desktop-execution-stop.js';

import type { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { z } from 'zod';

import {
  browserPairingInvitationPayloadSchema,
  formatBrowserPairingInvitation,
  formatMobilePairingInvitation,
  formatMobilePairingInvitationV5,
  isMobileDevicePlatform,
  MOBILE_PAIRING_INVITATION_V5_VERSION,
  MOBILE_PAIRING_INVITATION_VERSION,
} from '@xopcai/gateway-contract';
import { getP2pLinkService, type P2pLinkStatus } from '../../../p2p-link/index.js';

import {
  DeviceRefreshRateLimitError,
  DeviceRefreshReuseError,
  listDevices,
  revokeDevice,
  rotateDeviceRefreshToken,
} from '../../../storage/sqlite/device-access-repository.js';
import {
  createDevicePairingSetup,
  isDevicePairingSetupActive,
} from '../../../storage/sqlite/device-pairing-repository.js';
import {
  getOrCreateGatewayIdentity,
  getGatewayIdentityPublicKeyRaw,
  signGatewayPayload,
} from '../../../storage/sqlite/gateway-identity-repository.js';
import { resolveSecureDeviceRoutes } from '../../device-routes.js';
import { isCloudCellMode } from '../../security/cloud-edge-assertion.js';
import { cloudCellUnavailableResponse } from '../../security/cloud-cell-guard.js';
import { getGatewayPrincipal } from '../../security/gateway-principal.js';
import { buckets } from '../../rate-limit/index.js';
import { publicDeviceRateLimit } from '../middleware/public-device-rate-limit.js';
import type { AuthenticatedRouteDeps } from './deps.js';
import {
  pairingClientKey,
  registerPairingApprovalAdminRoutes,
  registerPairingApprovalPublicRoutes,
  type PairingPublicRouteOptions,
} from './device-pairing-approval.js';

const refreshRequestSchema = z.strictObject({
  refreshToken: z.string().min(1).max(256),
  timestamp: z.number().int().positive(),
  nonce: z.string().min(16).max(128),
  requestId: z.string().uuid(),
  nextRefreshToken: z.string().min(80).max(256),
  signature: z.string().min(1).max(256),
  requestProofVersion: z.literal(1),
});

const pairingProbeSchema = z.strictObject({
  pairingId: z.string().uuid(),
});

const pairingSetupSchema = z.strictObject({
  targetKind: z.enum(['mobile', 'browser']),
});

function resolveP2pPairingDescriptor(p2pStatus: P2pLinkStatus): {
  endpointId: string;
  relayUrl: string;
  discoveryUrl?: string;
} | undefined {
  if (
    p2pStatus.state !== 'running'
    || !p2pStatus.endpointId
    || p2pStatus.disableRelays
    || !p2pStatus.relayUrls[0]
  ) {
    return undefined;
  }
  return {
    endpointId: p2pStatus.endpointId,
    relayUrl: p2pStatus.relayUrls[0],
    ...(p2pStatus.discoveryUrl ? { discoveryUrl: p2pStatus.discoveryUrl } : {}),
  };
}

export function registerDeviceAuthPublicRoutes(app: Hono, options?: PairingPublicRouteOptions & { onDesktopExecutionStopped?(deviceId: string): void }): void {
  registerDesktopExecutionStopPublicRoutes(app, { ...options, onStopped: options?.onDesktopExecutionStopped });
  app.post('/api/gateway-identity/challenge', publicDeviceRateLimit('challenge', options), bodyLimit({ maxSize: 512 }), async (c) => {
    if (isCloudCellMode()) {
      return cloudCellUnavailableResponse(c, 'Local gateway identity challenge');
    }
    const budget = buckets.identityChallenge().consume('gateway');
    if (!budget.allowed) {
      c.header('Retry-After', String(Math.ceil(budget.retryAfterMs / 1000)));
      return c.json({ error: 'Too many identity challenges' }, 429);
    }
    const parsed = z.strictObject({ nonce: z.string().regex(/^[A-Za-z0-9_-]{32,64}$/) }).safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: 'Invalid identity challenge' }, 400);
    const identity = getOrCreateGatewayIdentity();
    const signedPayload = Buffer.from(JSON.stringify({ purpose: 'gateway-route-v1', gatewayId: identity.id,
      nonce: parsed.data.nonce, serverTime: Date.now(), requestProofVersion: 1, expiresAt: Date.now() + 30_000 })).toString('base64url');
    c.header('Cache-Control', 'no-store');
    return c.json({ signedPayload, signature: signGatewayPayload(signedPayload) });
  });
  registerPairingApprovalPublicRoutes(app, options);
  app.post('/api/device-auth/refresh', publicDeviceRateLimit('refresh', options), bodyLimit({ maxSize: 4096 }), async (c) => {
    if (isCloudCellMode()) {
      return cloudCellUnavailableResponse(c, 'Local device token refresh');
    }
    const parsed = refreshRequestSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return c.json({ ok: false, error: { code: 'BAD_REQUEST', message: 'Invalid refresh request' } }, 400);
    }
    try {
      const tokens = rotateDeviceRefreshToken(parsed.data);
      const signedPayload = Buffer.from(JSON.stringify({ purpose: 'device-refresh-v3',
        gatewayId: getOrCreateGatewayIdentity().id, requestId: parsed.data.requestId, nonce: parsed.data.nonce,
        expiresAt: Date.now() + 30_000, requestProofVersion: parsed.data.requestProofVersion, tokens })).toString('base64url');
      return c.json({ ok: true, signedPayload, signature: signGatewayPayload(signedPayload) });
    } catch (error) {
      if (error instanceof DeviceRefreshReuseError) {
        await getP2pLinkService().revokeDevicePeer(error.deviceId);
        options?.onDesktopExecutionStopped?.(error.deviceId);
      }
      if (error instanceof DeviceRefreshRateLimitError) {
        c.header('Retry-After', String(Math.max(1, Math.ceil(error.retryAfterMs / 1000))));
        return c.json({ ok: false, error: { code: 'RATE_LIMITED', message: 'Too many requests' } }, 429);
      }
      return c.json({
        ok: false,
        error: {
          code: 'REFRESH_DENIED',
          message: 'Refresh denied',
        },
      }, 401);
    }
  });

  app.post('/api/device-pairing/probe', publicDeviceRateLimit('pairing', options), bodyLimit({ maxSize: 512 }), async (c) => {
    if (isCloudCellMode()) {
      return cloudCellUnavailableResponse(c, 'Local device pairing');
    }
    const clientKey = pairingClientKey(c, options);
    const blocked = buckets.pairingExchange().check(clientKey);
    if (blocked.blocked) {
      c.header('Retry-After', String(blocked.retryAfterSec));
      return c.json({ ok: false, error: { code: 'PAIRING_RATE_LIMITED', message: 'Too many failed pairing attempts' } }, 429);
    }
    const parsed = pairingProbeSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success || !isDevicePairingSetupActive(parsed.data.pairingId)) {
      buckets.pairingExchange().fail(clientKey);
      return c.json({ ok: false, error: { code: 'PAIRING_NOT_FOUND', message: 'Pairing setup not found' } }, 404);
    }
    const identity = getOrCreateGatewayIdentity();
    const payload = Buffer.from(JSON.stringify({
      gatewayId: identity.id,
      pairingId: parsed.data.pairingId,
      issuedAt: Date.now(),
    })).toString('base64url');
    buckets.pairingExchange().succeed(clientKey);
    return c.json({ ok: true, signedPayload: payload, signature: signGatewayPayload(payload) });
  });

}

export function registerDeviceRoutes(authenticated: Hono, deps: AuthenticatedRouteDeps): void {
  registerPairingApprovalAdminRoutes(authenticated);
  authenticated.get('/api/device-pairing/readiness', (c) => {
    if (isCloudCellMode()) {
      return cloudCellUnavailableResponse(c, 'Local device pairing');
    }
    c.header('Cache-Control', 'no-store');
    const routes = resolveSecureDeviceRoutes(deps.service.currentConfig);
    const p2pStatus = getP2pLinkService().getStatus();
    const p2pDescriptor = resolveP2pPairingDescriptor(p2pStatus);
    const p2pActive = Boolean(p2pDescriptor);
    const mobileReady = routes.length > 0 || p2pActive;
    const browserReady = routes.length > 0;
    const activeEndpoints = deps.service.endpointTools?.registry.list() ?? [];
    const browserEndpoints = activeEndpoints.filter((item) => item.kind === 'browser');
    const localBrowserConnected = browserEndpoints.some((item) => item.localTransport === true);
    const remoteBrowserConnectedCount = browserEndpoints.filter((item) => !item.localTransport).length;
    const onlineMobilePrincipals = new Set(
      activeEndpoints.filter((item) => item.kind === 'mobile').map((item) => item.principalId),
    );
    const paired = listDevices().filter(device => device.revokedAt === undefined);
    const pairedMobileCount = paired.filter(device => isMobileDevicePlatform(device.platform)).length;
    const pairedBrowserCount = paired.filter(device => device.platform === 'chrome').length;
    return c.json({
      ok: true,
      ready: mobileReady,
      mobileReady,
      browserReady,
      routes,
      p2pLink: {
        active: p2pActive,
        endpointId: p2pDescriptor?.endpointId ?? null,
        relayUrls: p2pStatus.disableRelays ? [] : p2pStatus.relayUrls,
        discoveryUrl: p2pStatus.disableRelays ? null : p2pStatus.discoveryUrl,
      },
      protocolVersion: 3,
      routeState: mobileReady ? 'configured' : 'missing',
      nextAction: mobileReady ? 'scan' : 'configure-route',
      serverTime: Date.now(),
      devices: {
        pairedCount: pairedMobileCount + pairedBrowserCount,
        mobileCount: Math.max(pairedMobileCount, onlineMobilePrincipals.size),
        mobileOnlineCount: onlineMobilePrincipals.size,
        localBrowserConnected,
        browserConnectedCount: browserEndpoints.length,
        remoteBrowserConnectedCount,
      },
    });
  });

  authenticated.post('/api/device-pairing/setups', async (c) => {
    if (isCloudCellMode()) {
      return cloudCellUnavailableResponse(c, 'Local device pairing');
    }
    const parsed = pairingSetupSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return c.json({ ok: false, error: { code: 'BAD_REQUEST', message: 'Choose a device type' } }, 400);
    }
    const routes = resolveSecureDeviceRoutes(deps.service.currentConfig);
    const p2pStatus = getP2pLinkService().getStatus();
    const p2pDescriptor = parsed.data.targetKind === 'mobile'
      ? resolveP2pPairingDescriptor(p2pStatus)
      : undefined;

    if (routes.length === 0 && !p2pDescriptor) {
      return c.json({
        ok: false,
        error: {
          code: 'NO_SECURE_ROUTE',
          message: 'Configure XOPC Link (P2P), XOPC Secure Link, Tailscale Serve, or an HTTPS public URL first',
        },
      }, 409);
    }
    const setup = createDevicePairingSetup(routes, Date.now(), {
      targetKind: parsed.data.targetKind,
      allowEmptyRoutes: Boolean(p2pDescriptor),
    });
    if (p2pDescriptor) {
      await getP2pLinkService().syncPairingWindow();
    }
    const identity = getOrCreateGatewayIdentity();
    const gatewayPublicKey = getGatewayIdentityPublicKeyRaw(identity);
    const universalLinkV5 =
      setup.targetKind === 'mobile' && p2pDescriptor
        ? formatMobilePairingInvitationV5({
            version: MOBILE_PAIRING_INVITATION_V5_VERSION,
            pairingToken: setup.token,
            gatewayId: identity.id,
            gatewayPublicKey,
            origins: routes.map((route) => route.url),
            p2pLink: p2pDescriptor,
            expiresAt: setup.expiresAt,
          })
        : undefined;
    const invitation = setup.targetKind === 'mobile'
      ? {
          universalLink: routes.length > 0
            ? formatMobilePairingInvitation({
                version: MOBILE_PAIRING_INVITATION_VERSION,
                pairingToken: setup.token,
                gatewayId: identity.id,
                gatewayPublicKey,
                origins: routes.map(route => route.url),
                expiresAt: setup.expiresAt,
              })
            : universalLinkV5!,
          ...(universalLinkV5 ? { universalLinkV5 } : {}),
          ...(p2pDescriptor ? { p2pLink: p2pDescriptor } : {}),
        }
      : { browserInvitation: formatBrowserPairingInvitation(Buffer.from(JSON.stringify(
          browserPairingInvitationPayloadSchema.parse({
            version: 3,
            pairingToken: setup.token,
            gatewayId: identity.id,
            gatewayName: os.hostname(),
            gatewayPublicKey,
            routes,
            targetKind: setup.targetKind,
            expiresAt: setup.expiresAt,
          }),
        )).toString('base64url')) };
    return c.json({
      ok: true,
      setup: {
        id: setup.id,
        ...invitation,
        expiresAt: setup.expiresAt,
        routes,
        protocolVersion: 3,
        targetKind: setup.targetKind,
      },
    }, 201);
  });

  authenticated.get('/api/devices/me', (c) => {
    const principal = getGatewayPrincipal(c);
    if (principal.kind !== 'device' || !principal.deviceId) {
      return c.json({ ok: false, error: { code: 'DEVICE_REQUIRED', message: 'Device access required' } }, 403);
    }
    const device = listDevices().find((candidate) => candidate.id === principal.deviceId);
    return device
      ? c.json({ ok: true, device })
      : c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'Device not found' } }, 404);
  });

  authenticated.delete('/api/devices/me', async (c) => {
    const principal = getGatewayPrincipal(c);
    if (principal.kind !== 'device' || !principal.deviceId) {
      return c.json({ ok: false, error: { code: 'DEVICE_REQUIRED', message: 'Device access required' } }, 403);
    }
    const revoked = revokeDevice(principal.deviceId);
    if (revoked) {
      deps.service.endpointTools.registry.revokePrincipal(principal.deviceId);
      deps.service.realtime.disconnectPrincipal(principal.deviceId);
      deps.service.voiceRealtime.disconnectPrincipal(principal.deviceId);
      deps.service.noteRecordingLiveStreams?.disconnectPrincipal(principal.deviceId);
      deps.service.tuiTerminalWs?.disconnectPrincipal(principal.deviceId);
      if (!isCloudCellMode()) {
        await getP2pLinkService().revokeDevicePeer(principal.deviceId);
      }
    }
    return c.json({ ok: true, revoked });
  });
}
