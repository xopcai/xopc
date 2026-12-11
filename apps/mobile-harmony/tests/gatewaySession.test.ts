import crypto from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { registerDeviceAuthPublicRoutes, registerDeviceRoutes } from '../../../src/gateway/hono/routes/devices';
import { openXopcDatabase, closeXopcDatabase, resetXopcDatabaseSingletonForTest, getDevice } from '../../../src/storage/sqlite';
import { buckets } from '../../../src/gateway/rate-limit';
import type { AuthenticatedRouteDeps } from '../../../src/gateway/hono/routes/deps';

const mocks = vi.hoisted(() => ({
  records: new Map<string, string>(),
  keys: new Map<string, unknown>(),
  request: vi.fn(),
  p2pAvailable: false,
  p2pHasActiveRuntime: false,
  p2pStart: vi.fn(),
  p2pEnsureProxy: vi.fn(),
  p2pPeerProxy: vi.fn(),
  p2pInvalidatePeerProxy: vi.fn(),
  p2pPeerPath: vi.fn(),
  p2pNotifyNetworkChanged: vi.fn(),
  p2pScheduleNetworkChanged: vi.fn(),
  p2pGenerateKey: vi.fn(),
  p2pClose: vi.fn(),
}));

vi.mock('../entry/src/main/ets/service/secureStore.ets', () => ({
  utf8: (text: string) => new TextEncoder().encode(text),
  fromUtf8: (bytes: Uint8Array) => new TextDecoder('utf-8', { fatal: true }).decode(bytes),
  XopcSecureStore: class {
    async read(key: string) { return mocks.records.get(key); }
    async write(key: string, value: string) { mocks.records.set(key, value); }
    async remove(key: string) { mocks.records.delete(key); }
  },
}));

vi.mock('../entry/src/main/ets/service/deviceCrypto.ets', () => ({
  XopcDeviceCrypto: class {
    keys: ReturnType<typeof crypto.generateKeyPairSync>;
    constructor() {
      this.keys = (mocks.keys.get('device') ?? crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' })) as ReturnType<typeof crypto.generateKeyPairSync>;
      mocks.keys.set('device', this.keys);
    }
    async publicKey() { return this.keys.publicKey.export({ format: 'jwk' }); }
    async clearKey() { mocks.keys.delete('device'); }
    async sign(message: string) { return crypto.sign('sha256', Buffer.from(message), { key: this.keys.privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64url'); }
    async verify(key: string, envelope: { signedPayload: string; signature: string }) {
      const valid = crypto.verify(null, Buffer.from(envelope.signedPayload), crypto.createPublicKey({ format: 'jwk', key: { kty: 'OKP', crv: 'Ed25519', x: key } }), Buffer.from(envelope.signature, 'base64url'));
      if (!valid) throw new Error('GATEWAY_IDENTITY_MISMATCH');
      return Buffer.from(envelope.signedPayload, 'base64url').toString();
    }
    async nonce(length = 24) { return crypto.randomBytes(length).toString('base64url'); }
    uuid() { return crypto.randomUUID(); }
    async refreshToken() { return `xopc_rt_${crypto.randomUUID()}_${crypto.randomBytes(32).toString('base64url')}`; }
  },
}));

vi.mock('../entry/src/main/ets/service/transport.ets', () => ({
  XopcHttpError: class extends Error { constructor(public status: number) { super(`HTTP_${status}`); } },
  XopcTransport: class { request(...args: unknown[]) { return mocks.request(...args); } },
}));

vi.mock('../entry/src/main/ets/service/xopcLinkNative.ets', () => ({
  xopcLinkTransport: {
    isNativeAvailable: () => mocks.p2pAvailable,
    hasActiveRuntime: () => mocks.p2pHasActiveRuntime,
    start: (...args: unknown[]) => mocks.p2pStart(...args),
    ensurePeerProxy: (...args: unknown[]) => mocks.p2pEnsureProxy(...args),
    peerProxy: (...args: unknown[]) => mocks.p2pPeerProxy(...args),
    invalidatePeerProxy: (...args: unknown[]) => mocks.p2pInvalidatePeerProxy(...args),
    peerPath: (...args: unknown[]) => mocks.p2pPeerPath(...args),
    notifyNetworkChanged: (...args: unknown[]) => mocks.p2pNotifyNetworkChanged(...args),
    scheduleNetworkChanged: (...args: unknown[]) => mocks.p2pScheduleNetworkChanged(...args),
    generateSecretKeyHex: () => mocks.p2pGenerateKey(),
    close: () => mocks.p2pClose(),
    ownsProxyOrigin: () => false,
    applyLocalGuardHeaders: (_url: string, headers: Record<string, string>) => ({ ...headers }),
    setOnOriginsClosed: () => {},
  },
}));

import { XopcGatewaySession } from '../entry/src/main/ets/service/gatewaySession.ets';
import { XopcHttpError } from '../entry/src/main/ets/service/transport.ets';
import { gatewayCredentialKey } from '../entry/src/main/ets/service/gatewayProfiles.ets';
import { formatMobilePairingInvitationV5, readMobilePairingInvitation } from '../entry/src/main/ets/common/protocol.ets';

describe('native session against real Gateway pairing/auth routes', () => {
  let app: Hono;
  let stateDir: string;
  let approve: boolean;
  let loseRefreshResponse: boolean;
  let loseCompleteResponse: boolean;
  let session: XopcGatewaySession;

  beforeEach(() => {
    process.env.XOPC_LOG_LEVEL = 'fatal';
    mocks.records.clear(); mocks.keys.clear(); mocks.request.mockReset(); buckets.resetAllForTests();
    mocks.p2pAvailable = false;
    mocks.p2pHasActiveRuntime = false;
    mocks.p2pStart.mockReset();
    mocks.p2pEnsureProxy.mockReset();
    mocks.p2pPeerProxy.mockReset();
    mocks.p2pInvalidatePeerProxy.mockReset();
    mocks.p2pPeerPath.mockReset();
    mocks.p2pNotifyNetworkChanged.mockReset();
    mocks.p2pScheduleNetworkChanged.mockReset();
    mocks.p2pGenerateKey.mockReset();
    mocks.p2pClose.mockReset();
    mocks.p2pClose.mockResolvedValue(undefined);
    mocks.p2pInvalidatePeerProxy.mockReturnValue(false);
    mocks.p2pPeerPath.mockResolvedValue(null);
    mocks.p2pNotifyNetworkChanged.mockResolvedValue(undefined);
    mocks.p2pGenerateKey.mockReturnValue('22'.repeat(32));
    mocks.p2pStart.mockResolvedValue({ clientEndpointId: '11'.repeat(32), localGuardToken: 'guard-tok', runtimeKey: 'rt-1' });
    mocks.p2pEnsureProxy.mockResolvedValue({ localBaseUrl: 'http://127.0.0.1:45678', localWsUrl: 'ws://127.0.0.1:45678', localGuardToken: 'guard-tok' });
    stateDir = mkdtempSync(join(tmpdir(), 'xopc-harmony-auth-'));
    resetXopcDatabaseSingletonForTest(); openXopcDatabase({ path: join(stateDir, 'xopc.db') });
    app = new Hono(); approve = true; loseRefreshResponse = false; loseCompleteResponse = false;
    registerDeviceAuthPublicRoutes(app);
    registerDeviceRoutes(app, {
      service: { currentConfig: { gateway: { publicUrl: 'https://gateway.example.com' } }, realtime: { disconnectPrincipal() {} } },
    } as unknown as AuthenticatedRouteDeps);
    mocks.request.mockImplementation(async (_origin, path, method = 'GET', body = '') => {
      const response = await app.request(path, { method, headers: { 'Content-Type': 'application/json' }, ...(body ? { body } : {}) });
      const text = await response.text();
      if (!response.ok) throw new XopcHttpError(response.status);
      if (path === '/api/device-pairing/requests' && approve) {
        const pending = JSON.parse(Buffer.from(JSON.parse(text).signedPayload, 'base64url').toString()).request;
        if (pending.status === 'pending') {
          const decision = await app.request(`/api/device-pairing/requests/${pending.requestId}/decision`, {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ decision: 'approve', expectedRevision: pending.revision }),
        });
          expect(decision.status).toBe(200);
        }
      }
      if (path === '/api/device-auth/refresh' && loseRefreshResponse) { loseRefreshResponse = false; throw new Error('CONNECTION_LOST'); }
      if (path.endsWith('/complete') && loseCompleteResponse) { loseCompleteResponse = false; throw new Error('CONNECTION_LOST'); }
      return text;
    });
    session = new XopcGatewaySession();
  });

  afterEach(() => {
    closeXopcDatabase(); resetXopcDatabaseSingletonForTest(); buckets.resetAllForTests();
    rmSync(stateDir, { recursive: true, force: true });
  });

  async function invitation(): Promise<string> {
    const response = await app.request('/api/device-pairing/setups', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ targetKind: 'mobile' }),
    });
    return (await response.json()).setup.universalLink;
  }

  it('pairs, verifies signatures, rotates credentials, and coalesces concurrent refresh', async () => {
    const codes: string[] = [];
    const profile = await session.pair(await invitation(), (code: string) => codes.push(code));
    expect(codes).toHaveLength(1);
    expect(getDevice(profile.deviceId)?.platform).toBe('harmonyos');
    expect(mocks.records.has('pairing')).toBe(false);
    expect(mocks.records.has('refresh-attempt')).toBe(false);
    const tokens = await Promise.all([session.accessToken(), session.accessToken(), session.accessToken()]);
    expect(new Set(tokens).size).toBe(1);
    expect(mocks.request.mock.calls.filter((call) => call[1] === '/api/device-auth/refresh')).toHaveLength(1);
    await session.disconnect();
    expect(mocks.records.has('profile')).toBe(false);
    expect(mocks.keys.has('device')).toBe(false);
    await expect(session.accessToken()).rejects.toThrow('NOT_PAIRED');
  });

  it('recovers a refresh whose server response was lost without rotating twice', async () => {
    loseRefreshResponse = true;
    await expect(session.pair(await invitation(), () => {})).rejects.toThrow('NO_VERIFIED_ROUTE');
    const id = session.currentProfile()!.gatewayId;
    const attempt = JSON.parse(mocks.records.get(gatewayCredentialKey(id, 'refresh-attempt'))!);
    const token = await session.accessToken();
    expect(token).toMatch(/^xopc_at_/);
    expect(mocks.records.get(gatewayCredentialKey(id, 'refresh'))).toBe(attempt.nextRefreshToken);
    expect(mocks.records.has(gatewayCredentialKey(id, 'refresh-attempt'))).toBe(false);
  });

  it('verifies and persists a selected route without switching when that route is unavailable', async () => {
    app.get('/api/status', (c) => c.json({ status: 'ok' }));
    const paired = await session.pair(await invitation(), () => {});
    const original = paired.routes[0];
    const alternate = { id: 'tailnet', kind: 'tailscale', url: 'https://xopc.example.ts.net' };
    const catalog = JSON.parse(mocks.records.get('gateway-catalog')!);
    catalog.profiles[0].routes.push(alternate);
    mocks.records.set('gateway-catalog', JSON.stringify(catalog));
    const transport = mocks.request.getMockImplementation()!;
    let alternateAvailable = false;
    mocks.request.mockImplementation((...args: unknown[]) => {
      if (args[0] === alternate.url && args[1] === '/api/status' && !alternateAvailable) {
        throw new Error('ROUTE_OFFLINE');
      }
      return transport(...args);
    });

    session = new XopcGatewaySession();
    await session.restore();
    await expect(session.selectRoute(paired.gatewayId, alternate.id)).rejects.toThrow('ROUTE_OFFLINE');
    expect(session.activeOrigin()).toBe(original.url);
    expect(session.savedProfiles()[0].activeRouteId).toBe(original.id);

    alternateAvailable = true;
    await expect(session.selectRoute(paired.gatewayId, alternate.id)).resolves.toMatchObject({ routeUrl: alternate.url });
    session = new XopcGatewaySession();
    await session.restore();
    expect(session.activeOrigin()).toBe(alternate.url);
    await session.accessToken();
    expect(mocks.request.mock.calls.filter((call) => call[1] === '/api/device-auth/refresh').at(-1)?.[0]).toBe(alternate.url);
    expect(session.savedProfiles()[0].routes).toEqual([original, alternate]);
  });

  it('resumes a completed pairing after process restart using the original completion identity', async () => {
    loseCompleteResponse = true;
    await expect(session.pair(await invitation(), () => {})).rejects.toThrow('CONNECTION_LOST');
    const before = JSON.parse(mocks.records.get('pairing')!);
    session = new XopcGatewaySession();
    const profile = await session.restore();
    expect(profile?.deviceId).toBeTruthy(); expect(mocks.records.has('pairing')).toBe(false);
    const completions = mocks.request.mock.calls.filter((call) => call[1].endsWith('/complete')).map((call) => JSON.parse(call[3]));
    expect(completions).toHaveLength(2);
    expect(completions.every((call) => call.idempotencyKey === before.idempotencyKey && call.initialRefreshToken === before.initialRefreshToken)).toBe(true);
  });

  it('persists dual P2P + HTTPS routes even when v5 probe falls back to HTTPS, passes relayUrl, falls back on pre-send POST/transferAuth, returns canonical probe routeUrl, and cleans up on disconnect', async () => {
    app.get('/api/status', (c) => c.json({ status: 'ok', version: '2.0.0' }));
    app.post('/api/test-mutation', (c) => c.json({ ok: true }));
    mocks.p2pAvailable = true;
    // Simulate corrupt stored P2P key to verify validation & regeneration.
    mocks.records.set('xopc-link-key', 'corrupt-short-key');

    const v4 = readMobilePairingInvitation(await invitation(), Date.now());
    const p2pLink = { endpointId: 'ab'.repeat(32), relayUrl: 'https://relay.xopc.ai/', discoveryUrl: 'https://discovery.xopc.ai/pkarr' };
    const v5Link = formatMobilePairingInvitationV5({
      version: 5,
      pairingToken: v4.pairingToken,
      gatewayId: v4.gatewayId,
      gatewayPublicKey: v4.gatewayPublicKey,
      origins: v4.origins,
      p2pLink,
      expiresAt: v4.expiresAt,
    });

    // Fail P2P proxy during initial pairing probe so probe falls back to HTTPS.
    mocks.p2pEnsureProxy.mockRejectedValueOnce(new Error('P2P_TEMP_UNREACHABLE'));
    const profile = await session.pair(v5Link, () => {});
    expect(mocks.p2pEnsureProxy).toHaveBeenCalledWith(p2pLink, 'rt-1');
    expect(mocks.records.get('xopc-link-key')).toBe('22'.repeat(32));
    expect(profile.routes.map((r) => r.kind)).toContain('p2p');
    expect(profile.routes.length).toBeGreaterThanOrEqual(2);
    const pairReqCall = mocks.request.mock.calls.find((call) => call[1] === '/api/device-pairing/requests');
    expect(pairReqCall).toBeTruthy();
    expect(JSON.parse(pairReqCall![3]).device.p2pEndpointId).toBe('11'.repeat(32));

    // Switch activeRouteId to P2P and verify pre-send resolveRoute failure falls back on POST and transferAuth.
    profile.activeRouteId = 'xopc-link';
    mocks.p2pEnsureProxy.mockRejectedValueOnce(new Error('P2P_DIAL_FAILED'));
    await expect(session.request('/api/test-mutation', 'POST', '{}')).resolves.toBe('{"ok":true}');

    profile.activeRouteId = 'xopc-link';
    mocks.p2pEnsureProxy.mockRejectedValueOnce(new Error('P2P_DIAL_FAILED'));
    const auth = await session.transferAuth();
    expect(auth.origin).toBe('https://gateway.example.com');

    // When P2P succeeds, probeProfile returns canonical xopc-p2p://<endpointId> (never http://127.0.0.1:<port>).
    profile.activeRouteId = 'xopc-link';
    mocks.p2pEnsureProxy.mockResolvedValueOnce({ localBaseUrl: 'http://127.0.0.1:45678', localWsUrl: 'ws://127.0.0.1:45678', localGuardToken: 'guard-tok' });
    const probed = await session.probeProfile(profile.gatewayId);
    expect(probed.routeUrl).toBe('xopc-p2p://' + 'ab'.repeat(32));

    // disconnect() closes P2P transport and removes xopc-link-key.
    await session.disconnect();
    expect(mocks.p2pClose).toHaveBeenCalledOnce();
    expect(mocks.records.has('xopc-link-key')).toBe(false);
  });

  it('uses the Wi-Fi and cellular Happy Eyeballs delays while keeping healthy P2P first', async () => {
    app.get('/api/status', (c) => c.json({ status: 'ok', version: '2.1.0' }));
    mocks.p2pAvailable = true;
    mocks.p2pHasActiveRuntime = true;

    const v4 = readMobilePairingInvitation(await invitation(), Date.now());
    const p2pLink = { endpointId: 'ab'.repeat(32), relayUrl: 'https://relay.xopc.ai/', discoveryUrl: 'https://discovery.xopc.ai/pkarr' };
    const v5Link = formatMobilePairingInvitationV5({
      version: 5,
      pairingToken: v4.pairingToken,
      gatewayId: v4.gatewayId,
      gatewayPublicKey: v4.gatewayPublicKey,
      origins: v4.origins,
      p2pLink,
      expiresAt: v4.expiresAt,
    });
    const profile = await session.pair(v5Link, () => {});
    expect(profile.activeRouteId).toBe('xopc-link');

    const baseTransport = mocks.request.getMockImplementation()!;
    const p2pOrigin = 'http://127.0.0.1:45678';
    const httpsOrigin = 'https://gateway.example.com';

    // 1) Healthy P2P wins probeProfile without touching HTTPS fallback
    mocks.request.mockClear();
    const fastProbe = await session.probeProfile(profile.gatewayId);
    expect(fastProbe.routeUrl).toBe('xopc-p2p://' + p2pLink.endpointId);
    expect(mocks.request.mock.calls.some((call) => call[0] === httpsOrigin)).toBe(false);

    // 2) Stalled P2P during refresh on Wi-Fi falls back to HTTPS after 1500ms.
    vi.useFakeTimers();
    try {
      const freshSession = new XopcGatewaySession();
      await freshSession.restore();
      freshSession.updateNetworkEnvironment('wifi');
      const restored = freshSession.currentProfile()!;
      restored.activeRouteId = 'xopc-link';

      let releaseStalledP2p!: () => void;
      mocks.request.mockImplementation((...args: unknown[]) => {
        if (args[0] === p2pOrigin) {
          return new Promise<string>((resolve) => {
            releaseStalledP2p = () => { void baseTransport(...args).then(resolve); };
          });
        }
        return baseTransport(...args);
      });

      const refreshPromise = freshSession.accessToken();
      await vi.advanceTimersByTimeAsync(1400);
      expect(mocks.request.mock.calls.some((call) => call[0] === httpsOrigin)).toBe(false);

      await vi.advanceTimersByTimeAsync(150);
      const token = await refreshPromise;
      expect(token).toMatch(/^xopc_at_/);
      expect(freshSession.currentProfile()?.activeRouteId).not.toBe('xopc-link');
      expect(freshSession.activeOrigin()).toBe(httpsOrigin);

      // Releasing the late P2P call must not overwrite the winning route
      releaseStalledP2p();
      await vi.advanceTimersByTimeAsync(0);
      expect(freshSession.activeOrigin()).toBe(httpsOrigin);

      // 3) Stalled P2P during a probe on cellular falls back to HTTPS after 700ms.
      restored.activeRouteId = 'xopc-link';
      freshSession.updateNetworkEnvironment('cellular');
      mocks.request.mockClear();
      const probePromise = freshSession.probeProfile(restored.gatewayId);
      await vi.advanceTimersByTimeAsync(600);
      expect(mocks.request.mock.calls.some((call) => call[0] === httpsOrigin)).toBe(false);
      await vi.advanceTimersByTimeAsync(150);
      const probed = await probePromise;
      expect(probed.routeUrl).toBe(httpsOrigin);
      expect(restored.activeRouteId).not.toBe('xopc-link');
    } finally {
      vi.useRealTimers();
    }
  });

  it('self-heals dead loopback proxy via invalidatePeerProxy on NETWORK_UNREACHABLE and exposes live P2P path snapshot & reprobe', async () => {
    app.get('/api/status', (c) => c.json({ status: 'ok', version: '2.2.0' }));
    mocks.p2pAvailable = true;
    mocks.p2pHasActiveRuntime = true;

    const v4 = readMobilePairingInvitation(await invitation(), Date.now());
    const p2pLink = { endpointId: 'ab'.repeat(32), relayUrl: 'https://relay.xopc.ai/', discoveryUrl: 'https://discovery.xopc.ai/pkarr' };
    const v5Link = formatMobilePairingInvitationV5({
      version: 5,
      pairingToken: v4.pairingToken,
      gatewayId: v4.gatewayId,
      gatewayPublicKey: v4.gatewayPublicKey,
      origins: v4.origins,
      p2pLink,
      expiresAt: v4.expiresAt,
    });
    const profile = await session.pair(v5Link, () => {});
    profile.activeRouteId = 'xopc-link';

    // Simulate cached dead loopback proxy on port 45678 that self-heals to port 49999
    let cachedProxy: { localBaseUrl: string; localWsUrl: string; localGuardToken: string } | undefined = {
      localBaseUrl: 'http://127.0.0.1:45678',
      localWsUrl: 'ws://127.0.0.1:45678',
      localGuardToken: 'guard-tok',
    };
    mocks.p2pPeerProxy.mockImplementation(() => cachedProxy);
    mocks.p2pInvalidatePeerProxy.mockImplementation((endpointId: string) => {
      if (endpointId === p2pLink.endpointId && cachedProxy) {
        cachedProxy = undefined;
        return true;
      }
      return false;
    });
    mocks.p2pEnsureProxy.mockImplementation(async () => {
      cachedProxy = {
        localBaseUrl: 'http://127.0.0.1:49999',
        localWsUrl: 'ws://127.0.0.1:49999',
        localGuardToken: 'guard-tok',
      };
      return cachedProxy;
    });

    const baseTransport = mocks.request.getMockImplementation()!;
    mocks.request.mockImplementation((...args: unknown[]) => {
      if (args[0] === 'http://127.0.0.1:45678') {
        throw new Error('NETWORK_UNREACHABLE');
      }
      return baseTransport(...args);
    });

    const status = await session.request('/api/status');
    expect(JSON.parse(status)).toMatchObject({ status: 'ok', version: '2.2.0' });
    expect(mocks.p2pInvalidatePeerProxy).toHaveBeenCalledWith(p2pLink.endpointId);
    expect(session.activeOrigin()).toBe('http://127.0.0.1:49999');
    expect(profile.activeRouteId).toBe('xopc-link');

    // activeP2pPathSnapshot() and reprobeP2pNetwork()
    mocks.p2pPeerPath
      .mockResolvedValueOnce({ remoteEndpointId: p2pLink.endpointId, selectedKind: 'relay', rttMs: 68 })
      .mockResolvedValueOnce({ remoteEndpointId: p2pLink.endpointId, selectedKind: 'direct_lan', rttMs: 4 });

    const initialPath = await session.activeP2pPathSnapshot();
    expect(initialPath).toEqual({ remoteEndpointId: p2pLink.endpointId, selectedKind: 'relay', rttMs: 68 });

    const upgradedPath = await session.reprobeP2pNetwork();
    expect(mocks.p2pNotifyNetworkChanged).toHaveBeenCalledTimes(1);
    expect(upgradedPath).toEqual({ remoteEndpointId: p2pLink.endpointId, selectedKind: 'direct_lan', rttMs: 4 });
  });
});
