import { generateKeyPairSync } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ConfigSchema, P2pLinkConfigSchema } from '../../../../config/schema.js';
import { getP2pLinkService, resetP2pLinkServiceForTests } from '../../../../p2p-link/index.js';
import {
  closeXopcDatabase,
  createDevice,
  openXopcDatabase,
  resetXopcDatabaseSingletonForTest,
  revokeDevice,
} from '../../../../storage/sqlite/index.js';
import { buckets } from '../../../rate-limit/index.js';
import { setGatewayPrincipal, type GatewayPrincipal } from '../../../security/gateway-principal.js';
import { requiredGatewayScope } from '../../../security/gateway-scopes.js';
import type { AuthenticatedRouteDeps } from '../deps.js';
import { findAuthenticatedLazyRouteBundle } from '../lazy-bundles.js';
import { registerP2pLinkRoutes } from '../p2p-link.js';

describe('p2p-link routes & schema', () => {
  let stateDir: string;
  let principal: GatewayPrincipal;
  let app: Hono;
  let saveConfig: ReturnType<typeof vi.fn>;
  let currentConfig: ReturnType<typeof ConfigSchema.parse>;

  beforeEach(() => {
    buckets.resetAllForTests();
    resetP2pLinkServiceForTests();
    stateDir = mkdtempSync(join(tmpdir(), 'xopc-p2p-routes-'));
    vi.stubEnv('XOPC_STATE_DIR', stateDir);
    resetXopcDatabaseSingletonForTest();
    openXopcDatabase({ path: join(stateDir, 'xopc.db') });

    currentConfig = ConfigSchema.parse({});
    saveConfig = vi.fn().mockResolvedValue({ saved: true });
    principal = { kind: 'owner', principalId: 'gateway-owner', scopes: ['gateway.admin'] };

    app = new Hono();
    app.use('*', async (c, next) => {
      setGatewayPrincipal(c, principal);
      await next();
    });
    registerP2pLinkRoutes(app, {
      service: {
        currentConfig,
        saveConfig,
        getEffectiveListenPort: () => 18790,
      },
      gatewayListener: { host: '127.0.0.1', port: 18790 },
    } as unknown as AuthenticatedRouteDeps);
  });

  afterEach(() => {
    buckets.resetAllForTests();
    resetP2pLinkServiceForTests();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    closeXopcDatabase();
    resetXopcDatabaseSingletonForTest();
    rmSync(stateDir, { recursive: true, force: true });
  });

  it('requires at least one HTTPS relay URL unless disableRelays is true', () => {
    expect(P2pLinkConfigSchema.safeParse({ relayUrls: [], disableRelays: false }).success).toBe(false);
    expect(P2pLinkConfigSchema.safeParse({ relayUrls: [], disableRelays: true }).success).toBe(true);
  });

  it('assigns device.self scope to POST /api/p2p-link/peers/register and validates active mobile devices', async () => {
    expect(requiredGatewayScope('POST', '/api/p2p-link/peers/register')).toBe('device.self');

    const keys = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    const mobile = createDevice({
      displayName: 'iPhone',
      platform: 'ios',
      publicKeyJwk: keys.publicKey.export({ format: 'jwk' }),
      scopes: ['device.self'],
    });
    const chrome = createDevice({
      displayName: 'Chrome',
      platform: 'chrome',
      extensionId: 'a'.repeat(32),
      publicKeyJwk: keys.publicKey.export({ format: 'jwk' }),
      scopes: ['device.self'],
    });

    const body = JSON.stringify({ endpointId: 'aa'.repeat(32) });

    // Owner cannot call /peers/register.
    principal = { kind: 'owner', principalId: 'gateway-owner', scopes: ['gateway.admin'] };
    expect((await app.request('/api/p2p-link/peers/register', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body })).status).toBe(403);

    // Non-mobile device (Chrome) is rejected.
    principal = { kind: 'device', principalId: chrome.id, deviceId: chrome.id, scopes: ['device.self'] };
    expect((await app.request('/api/p2p-link/peers/register', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body })).status).toBe(403);

    // Active mobile device succeeds.
    principal = { kind: 'device', principalId: mobile.id, deviceId: mobile.id, scopes: ['device.self'] };
    const p2pLink = getP2pLinkService();
    vi.spyOn(p2pLink, 'refreshStatus').mockResolvedValueOnce({
      ...p2pLink.getStatus(),
      enabled: true,
      state: 'running',
      endpointId: '22'.repeat(32),
      directAddrs: ['192.168.1.46:50411'],
    });
    const okRes = await app.request('/api/p2p-link/peers/register', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body });
    expect(okRes.status).toBe(200);
    const okJson = (await okRes.json()) as { ok: boolean; available: boolean; signedPayload: string; signature: string };
    expect(okJson.available).toBe(true);
    const decoded = JSON.parse(Buffer.from(okJson.signedPayload, 'base64url').toString('utf8')) as {
      purpose: string;
      deviceId: string;
      gatewayEndpointId: string;
      directAddrs: string[];
    };
    expect(decoded.purpose).toBe('p2p-link-bootstrap-v1');
    expect(decoded.deviceId).toBe(mobile.id);
    expect(decoded.gatewayEndpointId).toBe('22'.repeat(32));
    expect(decoded.directAddrs).toEqual(['192.168.1.46:50411']);

    // Revoked mobile device is rejected.
    revokeDevice(mobile.id);
    const revokedRes = await app.request('/api/p2p-link/peers/register', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body });
    expect(revokedRes.status).toBe(403);
  });

  it('allows trusted-proxy admins, persists enabled only after start succeeds, and restarts on transport changes', async () => {
    const p2pLink = getP2pLinkService();
    principal = { kind: 'trusted-proxy', principalId: 'proxy-admin', scopes: ['gateway.admin'] };

    // When start() fails, config MUST NOT be saved with enabled: true.
    const startSpy = vi.spyOn(p2pLink, 'start').mockRejectedValueOnce(new Error('spawn failed'));
    const failRes = await app.request('/api/p2p-link/start', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ autoStart: true }),
    });
    expect(failRes.status).toBe(500);
    expect(saveConfig).not.toHaveBeenCalled();
    expect(currentConfig.p2pLink?.enabled).toBe(false);

    // When start() succeeds, config IS persisted with enabled: true.
    const runningStatus = {
      ...p2pLink.getStatus(),
      enabled: true,
      state: 'running' as const,
      endpointId: '11'.repeat(32),
    };
    startSpy.mockResolvedValueOnce(runningStatus);
    const okRes = await app.request('/api/p2p-link/start', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ autoStart: true }),
    });
    expect(okRes.status).toBe(200);
    expect(saveConfig).toHaveBeenCalledTimes(1);
    expect(currentConfig.p2pLink?.enabled).toBe(true);

    // Changing transport settings while running triggers restart().
    vi.spyOn(p2pLink, 'getStatus').mockReturnValue({
      ...runningStatus,
      config: {
        autoStart: true,
        relayUrls: ['https://relay.xopc.ai/'],
        discoveryUrl: 'https://discovery.xopc.ai/pkarr',
        disableRelays: false,
      },
    });
    const restartSpy = vi.spyOn(p2pLink, 'restart').mockResolvedValueOnce({
      ...runningStatus,
      relayUrls: ['https://relay-eu.xopc.ai/'],
    });
    const changedRes = await app.request('/api/p2p-link/start', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ relayUrls: ['https://relay-eu.xopc.ai/'] }),
    });
    expect(changedRes.status).toBe(200);
    expect(restartSpy).toHaveBeenCalledTimes(1);
  });

  it('uses an isolated p2pMutate rate-limit bucket instead of FRP tunnelMutate', async () => {
    const p2pLink = getP2pLinkService();
    vi.spyOn(p2pLink, 'stop').mockResolvedValue(undefined);
    for (let i = 0; i < 12; i += 1) {
      expect((await app.request('/api/p2p-link/stop', { method: 'POST' })).status).toBe(200);
    }
    expect((await app.request('/api/p2p-link/stop', { method: 'POST' })).status).toBe(429);
    // FRP tunnelMutate bucket must remain untouched.
    expect(buckets.tunnelMutate().consume('gateway-owner').allowed).toBe(true);
  });

  it('revokes a bound peer via POST /api/p2p-link/peers/:deviceId/revoke and enriches status with device metadata', async () => {
    expect(requiredGatewayScope('POST', '/api/p2p-link/peers/dev-1/revoke')).toBe('gateway.admin');
    expect(findAuthenticatedLazyRouteBundle('/api/p2p-link/peers/dev-1/revoke')?.id).toBe('p2p-link');

    const keys = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    const mobile = createDevice({
      displayName: 'Bob Pixel',
      platform: 'android',
      publicKeyJwk: keys.publicKey.export({ format: 'jwk' }),
      scopes: ['device.self'],
    });

    const p2pLink = getP2pLinkService();
    const peerEp = '44'.repeat(32);
    await p2pLink.allowDevicePeer(mobile.id, peerEp);

    // Status exposes pairedPeers enriched with displayName & platform from SQLite.
    const statusRes = await app.request('/api/p2p-link/status');
    expect(statusRes.status).toBe(200);
    const statusJson = (await statusRes.json()) as {
      allowedPeerCount: number;
      pairedPeers: Array<{ deviceId: string; displayName: string | null; platform: string | null }>;
    };
    expect(statusJson.allowedPeerCount).toBe(1);
    expect(statusJson.pairedPeers).toEqual([
      expect.objectContaining({
        deviceId: mobile.id,
        displayName: 'Bob Pixel',
        platform: 'android',
      }),
    ]);

    // Non-admin device principal is forbidden from revoking peers.
    principal = { kind: 'device', principalId: mobile.id, deviceId: mobile.id, scopes: ['device.self'] };
    const forbiddenRes = await app.request(`/api/p2p-link/peers/${mobile.id}/revoke`, { method: 'POST' });
    expect(forbiddenRes.status).toBe(403);

    // Owner revokes the peer cleanly.
    principal = { kind: 'owner', principalId: 'gateway-owner', scopes: ['gateway.admin'] };
    const revokeRes = await app.request(`/api/p2p-link/peers/${mobile.id}/revoke`, { method: 'POST' });
    expect(revokeRes.status).toBe(200);
    const revokeJson = (await revokeRes.json()) as {
      ok: boolean;
      deviceId: string;
      revoked: boolean;
      status: { allowedPeerCount: number; pairedPeers: unknown[] };
    };
    expect(revokeJson.ok).toBe(true);
    expect(revokeJson.deviceId).toBe(mobile.id);
    expect(revokeJson.revoked).toBe(true);
    expect(revokeJson.status.allowedPeerCount).toBe(0);
    expect(revokeJson.status.pairedPeers).toEqual([]);

    // Re-revoking an already-unbound device returns revoked: false.
    const secondRes = await app.request(`/api/p2p-link/peers/${mobile.id}/revoke`, { method: 'POST' });
    expect(secondRes.status).toBe(200);
    expect(((await secondRes.json()) as { revoked: boolean }).revoked).toBe(false);
  });
});
