import { buildDevicePairingProof, buildRefreshProofMessage, readMobilePairingInvitation } from '@xopcai/gateway-contract';
import crypto from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  closeXopcDatabase,
  createDevice,
  getDevice,
  openXopcDatabase,
  resetXopcDatabaseSingletonForTest,
  revokeDevice,
} from '../../../../storage/sqlite/index.js';
import { registerDeviceAuthPublicRoutes, registerDeviceRoutes } from '../devices.js';
import type { AuthenticatedRouteDeps } from '../deps.js';
import { buckets } from '../../../rate-limit/index.js';
import { getP2pLinkService } from '../../../../p2p-link/index.js';

describe('device pairing routes', () => {
  let stateDir: string;
  let app: Hono;

  beforeEach(() => {
    buckets.resetAllForTests();
    stateDir = mkdtempSync(join(tmpdir(), 'xopc-device-pairing-routes-'));
    resetXopcDatabaseSingletonForTest();
    openXopcDatabase({ path: join(stateDir, 'xopc.db') });
    app = new Hono();
    registerDeviceAuthPublicRoutes(app);
    registerDeviceRoutes(app, {
      service: {
        currentConfig: { gateway: { publicUrl: 'https://gateway.example.com' } },
        realtime: { disconnectPrincipal() {} },
      },
    } as unknown as AuthenticatedRouteDeps);
  });

  afterEach(() => {
    buckets.resetAllForTests();
    vi.restoreAllMocks();
    closeXopcDatabase();
    resetXopcDatabaseSingletonForTest();
    rmSync(stateDir, { recursive: true, force: true });
  });

  it('rate limits repeated invalid public pairing requests', async () => {
    for (let attempt = 0; attempt < 30; attempt += 1) {
      const response = await app.request('/api/device-pairing/requests', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
      });
      expect(response.status).toBe(400);
    }
    const blocked = await app.request('/api/device-pairing/requests', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
    });
    expect(blocked.status).toBe(429);
    expect(blocked.headers.get('Retry-After')).toBeTruthy();
  });

  it('creates a compact mobile Universal Link', async () => {
    const readinessResponse = await app.request('/api/device-pairing/readiness');
    expect(await readinessResponse.json()).toMatchObject({
      ok: true,
      ready: true,
      protocolVersion: 3,
      routes: [expect.objectContaining({ url: 'https://gateway.example.com' })],
    });

    const setupResponse = await app.request('/api/device-pairing/setups', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ targetKind: 'mobile' }),
    });
    expect(setupResponse.status).toBe(201);
    const setupBody = await setupResponse.json() as {
      setup: { universalLink: string; routes: Array<{ url: string }> };
    };
    const pairing = readMobilePairingInvitation(setupBody.setup.universalLink);
    expect(pairing).toMatchObject({ version: 4, origins: ['https://gateway.example.com'] });
    expect(setupBody.setup.universalLink.length).toBeLessThan(300);
    expect(setupBody.setup.routes).toContainEqual(expect.objectContaining({ url: 'https://gateway.example.com' }));

    const probeResponse = await app.request('/api/device-pairing/probe', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pairingId: pairing.pairingToken.slice('xopc_pair_'.length).split('_', 1)[0] }),
    });
    const probe = await probeResponse.json() as { signedPayload: string; signature: string };
    expect(crypto.verify(
      null,
      Buffer.from(probe.signedPayload),
      crypto.createPublicKey({
        format: 'jwk',
        key: { kty: 'OKP', crv: 'Ed25519', x: pairing.gatewayPublicKey },
      }),
      Buffer.from(probe.signature, 'base64url'),
    )).toBe(true);

    const missingTarget = await app.request('/api/device-pairing/setups', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
    });
    expect(missingTarget.status).toBe(400);
  });

  it('does not expose the removed device management routes', async () => {
    expect((await app.request('/api/devices')).status).toBe(404);
    expect((await app.request('/api/devices/legacy-device', { method: 'DELETE' })).status).toBe(404);
  });

  it('creates a non-navigable browser invitation', async () => {
    const response = await app.request('/api/device-pairing/setups', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ targetKind: 'browser' }),
    });
    expect(response.status).toBe(201);
    const body = await response.json() as { setup: { browserInvitation: string; universalLink?: string } };
    expect(body.setup.browserInvitation).toMatch(/^XOPC-BROWSER-INVITE-V1:[A-Za-z0-9_-]+$/);
    expect(body.setup.universalLink).toBeUndefined();
    const pairing = JSON.parse(Buffer.from(body.setup.browserInvitation.slice('XOPC-BROWSER-INVITE-V1:'.length), 'base64url').toString());
    expect(pairing).toMatchObject({ version: 3, targetKind: 'browser' });
  });
  it.each(['ios', 'android', 'harmonyos'])('requires a desktop decision before issuing a v3 %s device and signs its status', async (platform) => {
    const allowPeer = vi.spyOn(getP2pLinkService(), 'allowDevicePeer').mockResolvedValue(undefined);
    const endpointId = platform === 'harmonyos' ? '12'.repeat(32) : undefined;
    const setup = await (await app.request('/api/device-pairing/setups', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ targetKind: 'mobile' }) })).json();
    const pairing = readMobilePairingInvitation(setup.setup.universalLink);
    expect(pairing.version).toBe(4);
    const keys = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
    const requestId = crypto.randomUUID();
    async function send(action: 'request' | 'status' | 'complete', extra: Record<string, unknown> = {}) {
      const body = { gatewayId: pairing.gatewayId, pairingToken: pairing.pairingToken, requestId,
        timestamp: Date.now(), nonce: crypto.randomBytes(24).toString('base64url'), ...extra };
      const signature = crypto.sign('sha256', Buffer.from(buildDevicePairingProof(action, body)), { key: keys.privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64url');
      return app.request(action === 'request' ? '/api/device-pairing/requests' : `/api/device-pairing/requests/${requestId}/${action}`,
        { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...body, signature }) });
    }
    const submitted = await (await send('request', { device: {
      displayName: 'Phone', platform, publicKeyJwk: keys.publicKey.export({ format: 'jwk' }),
      ...(endpointId ? { p2pEndpointId: endpointId } : {}),
    } })).json();
    expect(crypto.verify(null, Buffer.from(submitted.signedPayload), crypto.createPublicKey({ format: 'jwk', key: { kty: 'OKP', crv: 'Ed25519', x: pairing.gatewayPublicKey } }), Buffer.from(submitted.signature, 'base64url'))).toBe(true);
    const pending = JSON.parse(Buffer.from(submitted.signedPayload, 'base64url').toString()).request;
    const completion = { idempotencyKey: crypto.randomUUID(), initialRefreshToken: `xopc_rt_${crypto.randomUUID()}_${crypto.randomBytes(32).toString('base64url')}` };
    expect((await send('complete', completion)).status).toBe(409);
    const decision = await app.request(`/api/device-pairing/requests/${requestId}/decision`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ decision: 'approve', expectedRevision: pending.revision }) });
    expect(decision.status).toBe(200);
    expect(allowPeer).not.toHaveBeenCalled();
    const completed = await (await send('complete', completion)).json();
    const result = JSON.parse(Buffer.from(completed.signedPayload, 'base64url').toString());
    expect(result.request.status).toBe('completed');
    expect(getDevice(result.request.deviceId)?.scopes).not.toContain('gateway.admin');
    expect(result.tokens).toBeUndefined();
    expect(result.p2pEndpointId).toBeUndefined();
    if (endpointId) expect(allowPeer).toHaveBeenCalledExactlyOnceWith(result.request.deviceId, endpointId);
    else expect(allowPeer).not.toHaveBeenCalled();
  });

  it('reports local vs remote Chrome and active mobile counts in pairing readiness', async () => {
    const mobileKeys = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
    const mobileActive = createDevice({
      displayName: 'Pixel',
      platform: 'android',
      publicKeyJwk: mobileKeys.publicKey.export({ format: 'jwk' }),
      scopes: ['sessions.read'],
    });
    const mobileRevoked = createDevice({
      displayName: 'Old Phone',
      platform: 'ios',
      publicKeyJwk: mobileKeys.publicKey.export({ format: 'jwk' }),
      scopes: ['sessions.read'],
    });
    revokeDevice(mobileRevoked.id);
    createDevice({
      displayName: 'Offline Chrome',
      platform: 'chrome',
      extensionId: 'a'.repeat(32),
      publicKeyJwk: mobileKeys.publicKey.export({ format: 'jwk' }),
      scopes: ['sessions.read'],
    });

    let endpoints: Array<{ kind: string; principalId: string; localTransport?: true }> = [
      { kind: 'browser', principalId: 'remote-chrome-1' },
      { kind: 'mobile', principalId: mobileActive.id },
    ];
    const readinessApp = new Hono();
    registerDeviceRoutes(readinessApp, {
      service: {
        currentConfig: { gateway: { publicUrl: 'https://gateway.example.com' } },
        realtime: { disconnectPrincipal() {} },
        endpointTools: { registry: { list: () => endpoints } },
      },
    } as unknown as AuthenticatedRouteDeps);

    const remoteOnly = await (await readinessApp.request('/api/device-pairing/readiness')).json() as {
      devices: {
        mobileCount: number;
        mobileOnlineCount: number;
        localBrowserConnected: boolean;
        browserConnectedCount: number;
        remoteBrowserConnectedCount: number;
      };
    };
    expect(remoteOnly.devices).toEqual({
      pairedCount: 2,
      mobileCount: 1,
      mobileOnlineCount: 1,
      localBrowserConnected: false,
      browserConnectedCount: 1,
      remoteBrowserConnectedCount: 1,
    });

    endpoints = [
      { kind: 'browser', principalId: 'remote-chrome-1' },
      { kind: 'browser', principalId: 'local-chrome-1', localTransport: true },
    ];
    const withLocal = await (await readinessApp.request('/api/device-pairing/readiness')).json() as {
      devices: {
        mobileCount: number;
        mobileOnlineCount: number;
        localBrowserConnected: boolean;
        browserConnectedCount: number;
        remoteBrowserConnectedCount: number;
      };
    };
    expect(withLocal.devices).toEqual({
      pairedCount: 2,
      mobileCount: 1,
      mobileOnlineCount: 0,
      localBrowserConnected: true,
      browserConnectedCount: 2,
      remoteBrowserConnectedCount: 1,
    });
  });

  it('keeps readiness and setups consistent for P2P-only and disableRelays modes', async () => {
    const p2pLink = getP2pLinkService();
    const baseStatus = p2pLink.getStatus();
    const p2pOnlyApp = new Hono();
    registerDeviceRoutes(p2pOnlyApp, {
      service: {
        currentConfig: { gateway: {} },
        realtime: { disconnectPrincipal() {} },
      },
    } as unknown as AuthenticatedRouteDeps);

    vi.spyOn(p2pLink, 'getStatus').mockReturnValue({
      ...baseStatus,
      enabled: true,
      state: 'running',
      endpointId: 'aa'.repeat(32),
      relayUrls: ['https://relay.xopc.ai/'],
      discoveryUrl: 'https://discovery.xopc.ai/pkarr',
      disableRelays: false,
    });
    const syncWindowSpy = vi.spyOn(p2pLink, 'syncPairingWindow').mockResolvedValue(true);

    const readiness = await (await p2pOnlyApp.request('/api/device-pairing/readiness')).json() as {
      ready: boolean;
      mobileReady: boolean;
      browserReady: boolean;
      p2pLink: { active: boolean; relayUrls: string[] };
    };
    expect(readiness).toMatchObject({
      ready: true,
      mobileReady: true,
      browserReady: false,
      p2pLink: { active: true, relayUrls: ['https://relay.xopc.ai/'] },
    });

    const browserRes = await p2pOnlyApp.request('/api/device-pairing/setups', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ targetKind: 'browser' }),
    });
    expect(browserRes.status).toBe(409);

    const mobileRes = await p2pOnlyApp.request('/api/device-pairing/setups', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ targetKind: 'mobile' }),
    });
    expect(mobileRes.status).toBe(201);
    expect(syncWindowSpy).toHaveBeenCalledTimes(1);

    vi.spyOn(p2pLink, 'getStatus').mockReturnValue({
      ...baseStatus,
      enabled: true,
      state: 'running',
      endpointId: 'aa'.repeat(32),
      relayUrls: ['https://relay.xopc.ai/'],
      discoveryUrl: null,
      disableRelays: true,
    });
    const disabledReadiness = await (await p2pOnlyApp.request('/api/device-pairing/readiness')).json() as {
      ready: boolean;
      mobileReady: boolean;
      p2pLink: { active: boolean; relayUrls: string[] };
    };
    expect(disabledReadiness).toMatchObject({
      ready: false,
      mobileReady: false,
      p2pLink: { active: false, relayUrls: [] },
    });
    const disabledSetup = await p2pOnlyApp.request('/api/device-pairing/setups', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ targetKind: 'mobile' }),
    });
    expect(disabledSetup.status).toBe(409);
  });

  it('reconciles pairing window on delete/reject/cancel and revokes P2P peer on cancel & refresh reuse', async () => {
    const p2pLink = getP2pLinkService();
    const syncWindow = vi.spyOn(p2pLink, 'syncPairingWindow').mockResolvedValue(false);
    const revokePeer = vi.spyOn(p2pLink, 'revokeDevicePeer').mockResolvedValue(true);

    const created1 = await (await app.request('/api/device-pairing/setups', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ targetKind: 'mobile' }),
    })).json() as { setup: { id: string; universalLink: string } };
    expect((await app.request(`/api/device-pairing/setups/${created1.setup.id}`, { method: 'DELETE' })).status).toBe(200);
    expect(syncWindow).toHaveBeenCalledTimes(1);

    const created2 = await (await app.request('/api/device-pairing/setups', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ targetKind: 'mobile' }),
    })).json() as { setup: { id: string; universalLink: string } };
    const pairing2 = readMobilePairingInvitation(created2.setup.universalLink);
    const keys2 = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
    const reqId2 = crypto.randomUUID();
    const reqBody2 = {
      gatewayId: pairing2.gatewayId, pairingToken: pairing2.pairingToken, requestId: reqId2,
      timestamp: Date.now(), nonce: crypto.randomBytes(24).toString('base64url'),
      device: { displayName: 'Phone 2', platform: 'ios', publicKeyJwk: keys2.publicKey.export({ format: 'jwk' }) },
    };
    const reqSig2 = crypto.sign('sha256', Buffer.from(buildDevicePairingProof('request', reqBody2)), { key: keys2.privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64url');
    const submitted2 = await (await app.request('/api/device-pairing/requests', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...reqBody2, signature: reqSig2 }),
    })).json() as { signedPayload: string };
    const pending2 = JSON.parse(Buffer.from(submitted2.signedPayload, 'base64url').toString()).request;
    expect((await app.request(`/api/device-pairing/requests/${reqId2}/decision`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ decision: 'reject', expectedRevision: pending2.revision }),
    })).status).toBe(200);
    expect(syncWindow).toHaveBeenCalledTimes(2);

    const created3 = await (await app.request('/api/device-pairing/setups', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ targetKind: 'mobile' }),
    })).json() as { setup: { id: string; universalLink: string } };
    const pairing3 = readMobilePairingInvitation(created3.setup.universalLink);
    const keys3 = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
    const reqId3 = crypto.randomUUID();
    const send3 = async (action: 'request' | 'complete' | 'cancel', extra: Record<string, unknown> = {}) => {
      const body = {
        gatewayId: pairing3.gatewayId, pairingToken: pairing3.pairingToken, requestId: reqId3,
        timestamp: Date.now(), nonce: crypto.randomBytes(24).toString('base64url'), ...extra,
      };
      const signature = crypto.sign('sha256', Buffer.from(buildDevicePairingProof(action, body)), { key: keys3.privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64url');
      return app.request(action === 'request' ? '/api/device-pairing/requests' : `/api/device-pairing/requests/${reqId3}/${action}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...body, signature }),
      });
    };
    const sub3 = await (await send3('request', {
      device: { displayName: 'Phone 3', platform: 'android', publicKeyJwk: keys3.publicKey.export({ format: 'jwk' }) },
    })).json() as { signedPayload: string };
    const pending3 = JSON.parse(Buffer.from(sub3.signedPayload, 'base64url').toString()).request;
    await app.request(`/api/device-pairing/requests/${reqId3}/decision`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ decision: 'approve', expectedRevision: pending3.revision }),
    });
    const rt1 = `xopc_rt_${crypto.randomUUID()}_${crypto.randomBytes(32).toString('base64url')}`;
    const comp3 = await (await send3('complete', { idempotencyKey: crypto.randomUUID(), initialRefreshToken: rt1 })).json() as { signedPayload: string };
    const deviceId3 = JSON.parse(Buffer.from(comp3.signedPayload, 'base64url').toString()).request.deviceId as string;

    const cancelRes = await send3('cancel');
    expect(cancelRes.status).toBe(200);
    expect(revokePeer).toHaveBeenCalledWith(deviceId3);
    expect(syncWindow).toHaveBeenCalledTimes(4);

    // Refresh-token reuse revokes both SQLite device and P2P peer binding.
    revokePeer.mockClear();
    const created4 = await (await app.request('/api/device-pairing/setups', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ targetKind: 'mobile' }),
    })).json() as { setup: { id: string; universalLink: string } };
    const pairing4 = readMobilePairingInvitation(created4.setup.universalLink);
    const keys4 = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
    const reqId4 = crypto.randomUUID();
    const send4 = async (action: 'request' | 'complete', extra: Record<string, unknown> = {}) => {
      const body = {
        gatewayId: pairing4.gatewayId, pairingToken: pairing4.pairingToken, requestId: reqId4,
        timestamp: Date.now(), nonce: crypto.randomBytes(24).toString('base64url'), ...extra,
      };
      const signature = crypto.sign('sha256', Buffer.from(buildDevicePairingProof(action, body)), { key: keys4.privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64url');
      return app.request(action === 'request' ? '/api/device-pairing/requests' : `/api/device-pairing/requests/${reqId4}/${action}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...body, signature }),
      });
    };
    const sub4 = await (await send4('request', {
      device: { displayName: 'Phone 4', platform: 'ios', publicKeyJwk: keys4.publicKey.export({ format: 'jwk' }) },
    })).json() as { signedPayload: string };
    const pending4 = JSON.parse(Buffer.from(sub4.signedPayload, 'base64url').toString()).request;
    await app.request(`/api/device-pairing/requests/${reqId4}/decision`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ decision: 'approve', expectedRevision: pending4.revision }),
    });
    const rt4Id = crypto.randomUUID();
    const rt4a = `xopc_rt_${rt4Id}_${crypto.randomBytes(32).toString('base64url')}`;
    const comp4 = await (await send4('complete', { idempotencyKey: crypto.randomUUID(), initialRefreshToken: rt4a })).json() as { signedPayload: string };
    const deviceId4 = JSON.parse(Buffer.from(comp4.signedPayload, 'base64url').toString()).request.deviceId as string;

    const doRefresh = (refreshToken: string, credId: string, nextRefreshToken: string) => {
      const timestamp = Date.now();
      const nonce = crypto.randomBytes(24).toString('base64url');
      const refreshReqId = crypto.randomUUID();
      const message = buildRefreshProofMessage({
        credentialId: credId, timestamp, nonce, requestId: refreshReqId, nextRefreshToken, requestProofVersion: 1,
      });
      const signature = crypto.sign('sha256', Buffer.from(message), { key: keys4.privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64url');
      return app.request('/api/device-auth/refresh', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ refreshToken, timestamp, nonce, requestId: refreshReqId, nextRefreshToken, signature, requestProofVersion: 1 }),
      });
    };

    const rt4b = `xopc_rt_${crypto.randomUUID()}_${crypto.randomBytes(32).toString('base64url')}`;
    expect((await doRefresh(rt4a, rt4Id, rt4b)).status).toBe(200);
    const rt4c = `xopc_rt_${crypto.randomUUID()}_${crypto.randomBytes(32).toString('base64url')}`;
    expect((await doRefresh(rt4a, rt4Id, rt4c)).status).toBe(401);
    expect(getDevice(deviceId4)?.revokedAt).toBeTypeOf('number');
    expect(revokePeer).toHaveBeenCalledWith(deviceId4);
  });

});
