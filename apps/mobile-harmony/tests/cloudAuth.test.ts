import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  Object.assign(globalThis, {
    ObservedV2: (value: unknown) => value,
    Trace: () => undefined,
  });
});

vi.mock('@kit.NetworkKit', () => ({
  http: {
    RequestMethod: { GET: 'GET', POST: 'POST' },
    HttpDataType: { STRING: 0 },
    createHttp: () => ({ request: vi.fn(), destroy: vi.fn() }),
  },
}));

vi.mock('../entry/src/main/ets/service/deviceCrypto.ets', () => ({
  XopcDeviceCrypto: class {},
}));
vi.mock('../entry/src/main/ets/service/secureStore.ets', () => ({
  XopcSecureStore: class {},
}));
vi.mock('../entry/src/main/ets/service/chatHistoryCache', () => ({ chatHistoryCache: { remove: vi.fn().mockResolvedValue(undefined) } }));
vi.mock('../entry/src/main/ets/service/chatModelCache', () => ({ chatModelCache: { remove: vi.fn().mockResolvedValue(undefined) } }));
vi.mock('../entry/src/main/ets/service/chatSessionCache', () => ({ chatSessionCache: { remove: vi.fn().mockResolvedValue(undefined) } }));
vi.mock('../entry/src/main/ets/service/newSessionPreferences', () => ({ newSessionPreferences: { remove: vi.fn().mockResolvedValue(undefined) } }));
vi.mock('../entry/src/main/ets/service/xopcLinkNative', () => ({
  xopcLinkTransport: {
    ownsProxyOrigin: () => false,
    applyLocalGuardHeaders: (_url: string, headers: Record<string, string>) => headers,
    setOnOriginsClosed: () => undefined,
    close: vi.fn().mockResolvedValue(undefined),
    isNativeAvailable: () => false,
    hasActiveRuntime: () => false,
  },
}));

import {
  cloudRuntimeStatus,
  DEFAULT_CLOUD_ORIGIN,
  pkceChallengeS256,
  XopcCloudAuthClient,
  type XopcCloudHttpResponse,
} from '../entry/src/main/ets/service/cloudAuth.ets';
import { internalMessageLink } from '../entry/src/main/ets/common/messageLink.ets';
import { isCloudDownloadUrl, isMobilePairingLink, readMobilePairingInvitation } from '../entry/src/main/ets/common/protocol.ets';
import { XopcGatewaySession } from '../entry/src/main/ets/service/gatewaySession.ets';
import { connectionProof } from '../entry/src/main/ets/service/requestProof.ets';
import { XopcHttpError, type XopcTransport } from '../entry/src/main/ets/service/transport.ets';
import type { XopcSecureStore } from '../entry/src/main/ets/service/secureStore.ets';
import type { XopcDeviceCrypto } from '../entry/src/main/ets/service/deviceCrypto.ets';

function createMemoryStore(): XopcSecureStore {
  const data = new Map<string, string>();
  return {
    read: async (key: string) => data.get(key),
    write: async (key: string, value: string) => { data.set(key, value); },
    remove: async (key: string) => { data.delete(key); },
  } as unknown as XopcSecureStore;
}

describe('HarmonyOS Cloud Dual-Mode Auth & GatewaySession', () => {
  beforeEach(() => {
    cloudRuntimeStatus.reset();
  });

  it('sends OTP, signs in with clientKind=harmony, refreshes, bootstraps, and deletes account', async () => {
    const seenPaths: string[] = [];
    const client = new XopcCloudAuthClient(
      async (_origin, path, _method, body, headers): Promise<XopcCloudHttpResponse> => {
        seenPaths.push(path);
        expect(headers['X-Xopc-Client-Kind']).toBe('harmony');
        expect(headers['X-Xopc-Client-Version']).toBe('0.1.0-test');
        expect(headers['X-Xopc-Client-Platform']).toBe('harmonyos');
        if (path === '/api/auth/email-otp/send-verification-otp') {
          return { status: 200, body: '{"ok":true}' };
        }
        if (path === '/api/cloud/mobile/auth/email-otp') {
          const parsed = JSON.parse(body ?? '{}') as { clientKind?: string };
          expect(parsed.clientKind).toBe('harmony');
          return {
            status: 200,
            body: JSON.stringify({
              accessToken: 'acc-1',
              refreshToken: 'ref-1',
              expiresIn: 3600,
              user: { id: 'u1', email: 'ada@example.com', name: 'Ada' },
            }),
          };
        }
        if (path === '/api/cloud/mobile/auth/refresh') {
          return { status: 200, body: JSON.stringify({ accessToken: 'acc-2', refreshToken: 'ref-2', expiresIn: 3600 }) };
        }
        if (path === '/api/cloud/bootstrap') {
          expect(headers['Authorization']).toBe('Bearer acc-2');
          return {
            status: 200,
            body: JSON.stringify({
              user: { id: 'u1', email: 'ada@example.com', name: 'Ada' },
              credits: { balance: 3500 },
              cell: { state: 'running', ready: true },
            }),
          };
        }
        if (path === '/api/cloud/account/delete') {
          expect(JSON.parse(body ?? '{}')).toEqual({ confirm: 'DELETE' });
          return { status: 200, body: '{"deleted":true}' };
        }
        return { status: 404, body: '{}' };
      },
      () => 1_700_000_000_000,
    );

    await client.sendEmailOtp('Ada@Example.com');
    const tokens = await client.signInWithEmailOtp('ada@example.com', '123456', 'Mate 70');
    expect(tokens.accessToken).toBe('acc-1');
    expect(tokens.refreshToken).toBe('ref-1');
    expect(tokens.displayName).toBe('Ada');

    const refreshed = await client.refresh('ref-1');
    expect(refreshed.accessToken).toBe('acc-2');
    expect(refreshed.refreshToken).toBe('ref-2');

    const boot = await client.bootstrap(refreshed.accessToken);
    expect(boot.creditsBalance).toBe(3500);
    expect(boot.cellReady).toBe(true);

    await client.deleteAccount(refreshed.accessToken);
    expect(seenPaths).toHaveLength(5);
  });

  it('activates cloud profile, restores, probes via zero-cell bootstrap, retries 503 waking, flags 402 credits, refreshes on 401, and supplies Bearer WS headers', async () => {
    const store = createMemoryStore();
    const cloudCalls: string[] = [];
    const cloudAuth = new XopcCloudAuthClient(async (_origin, path): Promise<XopcCloudHttpResponse> => {
      cloudCalls.push(path);
      if (path === '/api/cloud/prewarm?wait=false') return { status: 200, body: '{"ok":true}' };
      if (path === '/api/cloud/bootstrap') {
        return {
          status: 200,
          body: JSON.stringify({
            user: { id: 'u1', email: 'ada@example.com' },
            credits: { balance: 1200 },
            cell: { state: 'sleeping', ready: false },
          }),
        };
      }
      if (path === '/api/cloud/mobile/auth/refresh') {
        return {
          status: 200,
          body: JSON.stringify({ accessToken: 'acc-refreshed', refreshToken: 'ref-rotated', expiresIn: 3600 }),
        };
      }
      if (path === '/api/cloud/account/delete') return { status: 200, body: '{"deleted":true}' };
      return { status: 200, body: '{}' };
    });

    let wakeAttempts = 0;
    let authAttempts = 0;
    const fakeTransport = {
      request: async (_origin: string, path: string, _method: string, _body: string, token: string, _idem: string, extraHeaders?: Record<string, string>) => {
        expect(extraHeaders?.['X-Xopc-Client-Kind']).toBe('harmony');
        expect(extraHeaders?.['X-Xopc-Client-Version']).toBe('0.1.0-test');
        expect(extraHeaders?.['X-Xopc-Client-Platform']).toBe('harmonyos');
        if (path === '/api/wake-test') {
          wakeAttempts += 1;
          if (wakeAttempts < 3) {
            throw new XopcHttpError(503, JSON.stringify({ code: 'instance_waking' }));
          }
          return '{"ok":true,"woke":true}';
        }
        if (path === '/api/credits-test') {
          throw new XopcHttpError(402, JSON.stringify({ code: 'insufficient_credits' }));
        }
        if (path === '/api/refresh-test') {
          authAttempts += 1;
          if (authAttempts === 1) {
            expect(token).toBe('acc-initial');
            throw new XopcHttpError(401, '{"error":"unauthorized"}');
          }
          expect(token).toBe('acc-refreshed');
          return '{"ok":true,"refreshed":true}';
        }
        return '{"ok":true}';
      },
    } as unknown as XopcTransport;
    const dummyCrypto = {} as XopcDeviceCrypto;

    const session = new XopcGatewaySession(store, dummyCrypto, fakeTransport, cloudAuth, [0, 0, 0]);
    const exp = Date.now() + 3_600_000;
    const profile = await session.activateCloudSession(
      { accessToken: 'acc-initial', refreshToken: 'ref-initial', accessTokenExpiresAt: exp, refreshTokenExpiresAt: exp + 86_400_000 },
      'ada@example.com',
    );
    expect(profile.kind).toBe('cloud');
    expect(profile.cloudEmail).toBe('ada@example.com');
    expect(cloudCalls).toContain('/api/cloud/prewarm?wait=false');

    // Restore on fresh session instance
    const restoredSession = new XopcGatewaySession(store, dummyCrypto, fakeTransport, cloudAuth, [0, 0, 0]);
    const restored = await restoredSession.restore();
    expect(restored?.gatewayId).toBe(profile.gatewayId);
    expect(restored?.kind).toBe('cloud');

    // Zero-Cell probe via /api/cloud/bootstrap
    const probe = await restoredSession.probeProfile(profile.gatewayId);
    expect(probe.status).toBe('ok');
    expect(probe.version).toBe('cloud');
    expect(cloudRuntimeStatus.creditsBalance).toBe(1200);

    // 503 instance_waking retries and clears waking flag
    const woke = await restoredSession.request('/api/wake-test');
    expect(woke).toContain('woke');
    expect(wakeAttempts).toBe(3);
    expect(cloudRuntimeStatus.isWaking).toBe(false);

    // 402 insufficient_credits surfaces immediately
    await expect(restoredSession.request('/api/credits-test')).rejects.toMatchObject({ status: 402 });
    expect(cloudRuntimeStatus.insufficientCredits).toBe(true);

    // 401 refreshes token via /api/cloud/mobile/auth/refresh and retries once
    const refreshedRes = await restoredSession.request('/api/refresh-test');
    expect(refreshedRes).toContain('refreshed');

    // Cloud WebSocket connectionProof supplies Bearer + x-xopc-client-kind
    const wsHeaders = await connectionProof(DEFAULT_CLOUD_ORIGIN.replace('https:', 'wss:') + '/api/realtime/v1/ws', 'ticket-1');
    expect(wsHeaders['Authorization']).toBe('Bearer acc-refreshed');
    expect(wsHeaders['X-Xopc-Client-Kind']).toBe('harmony');
    expect(wsHeaders['X-Xopc-Client-Version']).toBe('0.1.0-test');
    expect(wsHeaders['X-Xopc-Client-Platform']).toBe('harmonyos');
    expect(wsHeaders['X-Xopc-Proof']).toBeUndefined();

    // Delete account calls /api/cloud/account/delete and clears profile
    await restoredSession.deleteCloudAccount(profile.gatewayId);
    expect(cloudCalls).toContain('/api/cloud/account/delete');
    expect(restoredSession.currentProfile()).toBeUndefined();
  });

  it('parses availableCreditMicro from /api/cloud/bootstrap using 10,000 micro-credits per credit', async () => {
    cloudRuntimeStatus.reset();
    cloudRuntimeStatus.markInsufficientCredits();
    const payloads = [
      {
        user: { id: 'u1', email: 'ada@example.com' },
        credits: { availableCreditMicro: '20000', minWakeCreditMicro: '30000' },
        cell: { lifecycle: 'wakeable' },
      },
      {
        user: { id: 'u1', email: 'ada@example.com' },
        credits: { availableCreditMicro: '7010000', minWakeCreditMicro: '30000' },
        cell: { lifecycle: 'online' },
      },
      {
        user: { id: 'u1', email: 'ada@example.com' },
        credits: { availableCreditMicro: '84320', minWakeCreditMicro: '30000' },
        cell: { lifecycle: 'online' },
      },
      {
        user: { id: 'u1', email: 'ada@example.com' },
        credits: { availableCreditMicro: '5000', minWakeCreditMicro: '0' },
        cell: { lifecycle: 'online' },
      },
    ];
    const client = new XopcCloudAuthClient(async () => ({
      status: 200,
      body: JSON.stringify(payloads.shift()),
    }));

    const low = await client.bootstrap('acc-1');
    expect(low.creditsBalance).toBe(2);
    expect(low.availableCreditMicro).toBe(20000);
    cloudRuntimeStatus.updateBootstrap(low);
    expect(cloudRuntimeStatus.insufficientCredits).toBe(true);

    const toppedUp = await client.bootstrap('acc-1');
    expect(toppedUp.creditsBalance).toBe(701);
    cloudRuntimeStatus.updateBootstrap(toppedUp);
    expect(cloudRuntimeStatus.insufficientCredits).toBe(false);

    const fractional = await client.bootstrap('acc-1');
    expect(fractional.creditsBalance).toBe(8.43);

    const subOne = await client.bootstrap('acc-1');
    expect(subOne.creditsBalance).toBe(0.5);
  });

  it('discovers social OAuth providers, builds browser-initiated PKCE start URL, and exchanges code', async () => {
    let seenExchangeBody: Record<string, unknown> | undefined;
    const client = new XopcCloudAuthClient(
      async (_origin, path, _method, body): Promise<XopcCloudHttpResponse> => {
        if (path === '/api/cloud/auth/providers') {
          return {
            status: 200,
            body: JSON.stringify({ ok: true, emailOtp: true, passkey: false, providers: ['google', 'github'], accessMode: 'invite_only' }),
          };
        }
        if (path === '/api/cloud/mobile/auth/oauth-exchange') {
          seenExchangeBody = JSON.parse(body ?? '{}') as Record<string, unknown>;
          return {
            status: 200,
            body: JSON.stringify({
              accessToken: 'acc-social',
              refreshToken: 'ref-social',
              expiresIn: 3600,
              refreshExpiresAt: 1702592000000,
              user: { id: 'u9', email: 'dev@github.com', name: 'Dev' },
            }),
          };
        }
        return { status: 404, body: '{}' };
      },
      () => 1_700_000_000_000,
    );

    const discovered = await client.fetchAuthProviders();
    expect(discovered?.providers).toEqual(['google', 'github']);
    expect(discovered?.accessMode).toBe('invite_only');

    const req = client.createSocialSignInRequest('github', 'st_harmony', 'ver_harmony_123');
    expect(req.authorizeUrl.startsWith(`${DEFAULT_CLOUD_ORIGIN}/api/cloud/mobile/auth/social/start?`)).toBe(true);
    expect(req.authorizeUrl).toContain('provider=github');
    expect(req.authorizeUrl).toContain('clientKind=harmony');
    expect(req.authorizeUrl).toContain('state=st_harmony');
    expect(req.authorizeUrl).toContain('codeChallengeMethod=S256');
    expect(req.codeChallenge).toBe(pkceChallengeS256('ver_harmony_123'));

    const exchanged = await client.completeSocialSignIn(
      'github',
      'xopc://auth/callback?code=code_99&state=st_harmony',
      'Mate 70',
      DEFAULT_CLOUD_ORIGIN,
      req.state,
      req.codeVerifier,
      req.redirectUri,
    );
    expect(exchanged.accessToken).toBe('acc-social');
    expect(exchanged.refreshToken).toBe('ref-social');
    expect(exchanged.refreshTokenExpiresAt).toBe(1702592000000);
    expect(exchanged.email).toBe('dev@github.com');
    expect(seenExchangeBody?.['codeVerifier']).toBe('ver_harmony_123');
    expect(seenExchangeBody?.['redirectUri']).toBe('xopc://auth/callback');

    await expect(
      client.completeSocialSignIn(
        'github',
        'xopc://auth/callback?code=code_99&state=bad_state',
        'Mate 70',
        DEFAULT_CLOUD_ORIGIN,
        req.state,
        req.codeVerifier,
        req.redirectUri,
      ),
    ).rejects.toMatchObject({ code: 'STATE_MISMATCH' });

    expect(internalMessageLink('xopc://open?kind=settings&id=capabilities/connectors:composio-gmail')).toEqual({
      kind: 'route',
      page: 'capabilities',
      itemId: 'connections',
      path: '',
    });
  });

  it('detects cloud download QR URLs separately from pairing links', () => {
    expect(isMobilePairingLink('https://link.xopc.ai/c#abc')).toBe(true);
    expect(isMobilePairingLink('https://xopc.ai/zh#download')).toBe(false);
    expect(isCloudDownloadUrl('https://xopc.ai/zh#download')).toBe(true);
    expect(isCloudDownloadUrl('https://xopc.ai/en#download')).toBe(true);
    expect(isCloudDownloadUrl('https://www.xopc.ai/zh#download')).toBe(true);
    expect(isCloudDownloadUrl('https://link.xopc.ai/c#abc')).toBe(false);
    expect(isCloudDownloadUrl('https://example.com')).toBe(false);
    expect(() => readMobilePairingInvitation('https://xopc.ai/zh#download', Date.now())).toThrow('CLOUD_DOWNLOAD_QR');
  });

  it('supports Cloud account operations while a local computer is active and isolates Cloud runtime flags', async () => {
    const store = createMemoryStore();
    let bootstrapCalls = 0;
    let companionCalls = 0;
    let pausedToggled = false;
    const cloudAuth = new XopcCloudAuthClient(async (_origin, path, _method, _body, headers): Promise<XopcCloudHttpResponse> => {
      if (path === '/api/cloud/bootstrap' && headers['Authorization'] === 'Bearer acc-cloud-expired') {
        return { status: 401, body: JSON.stringify({ error: { code: 'unauthorized' } }) };
      }
      if (path === '/api/cloud/mobile/auth/refresh') {
        return {
          status: 200,
          body: JSON.stringify({ accessToken: 'acc-cloud-fresh', refreshToken: 'ref-cloud-2', expiresIn: 3600 }),
        };
      }
      if (path === '/api/cloud/bootstrap') {
        bootstrapCalls++;
        return {
          status: 200,
          body: JSON.stringify({
            user: { id: 'u1', email: 'ada@example.com' },
            credits: { availableCreditMicro: '5000000', minWakeCreditMicro: '10000' },
            cell: { lifecycle: 'online' },
            access: { allowed: false, status: 'waitlist' },
          }),
        };
      }
      if (path === '/api/cloud/companion/devices') {
        companionCalls++;
        return {
          status: 200,
          body: JSON.stringify({
            ok: true,
            online: [{ deviceId: 'mac-1', kind: 'desktop', displayName: 'MacBook', platform: 'darwin', paused: false, projects: [], codingAgents: [] }],
          }),
        };
      }
      if (path === '/api/cloud/companion/devices/mac-1/pause') {
        pausedToggled = true;
        return { status: 200, body: JSON.stringify({ ok: true }) };
      }
      return { status: 200, body: JSON.stringify({ ok: true }) };
    });

    const fakeTransport: XopcTransport = {
      request: async () => JSON.stringify({ status: 'ok', version: '1.0.0' }),
    };
    const dummyCrypto = {
      publicKey: async () => ({ kty: 'OKP', crv: 'Ed25519', x: 'abc' }),
      sign: async () => 'sig',
      verify: async () => true,
      uuid: () => 'uuid-1',
      refreshToken: async () => 'rt-1',
    } as unknown as XopcDeviceCrypto;

    const session = new XopcGatewaySession(store, dummyCrypto, fakeTransport, cloudAuth, [0]);
    const futureExp = Date.now() + 3_600_000;
    const cloudProfile = await session.activateCloudSession(
      {
        accessToken: 'acc-cloud-expired',
        refreshToken: 'ref-cloud-1',
        accessTokenExpiresAt: futureExp,
        refreshTokenExpiresAt: futureExp + 86_400_000,
        email: 'ada@example.com',
      },
      'ada@example.com',
    );
    cloudRuntimeStatus.markWaking();
    cloudRuntimeStatus.markInsufficientCredits();
    cloudRuntimeStatus.markInviteRequired(false, 'beta');
    expect(session.isCloudInviteRequired()).toBe(true);

    // Save a local profile as active in secure storage and restore so active workspace is Local.
    const localId = '11111111-1111-4111-8111-111111111111';
    const localPubKey = 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
    const existingCatalog = JSON.parse((await store.read('gateway-catalog')) ?? '{}') as {
      activeGatewayId: string;
      profiles: Array<Record<string, unknown>>;
    };
    existingCatalog.profiles.push({
      gatewayId: localId,
      name: 'Office Mac',
      gatewayPublicKey: localPubKey,
      deviceId: '22222222-2222-4222-8222-222222222222',
      routes: [{ id: 'r1', kind: 'custom-https', url: 'https://local.example.invalid' }],
      activeRouteId: 'r1',
    });
    existingCatalog.activeGatewayId = localId;
    await store.write('gateway-catalog', JSON.stringify(existingCatalog));

    const restored = await session.restore();
    expect(restored?.gatewayId).toBe(localId);
    expect(restored?.kind).not.toBe('cloud');
    // Local workspace must NOT report cloud invite gate as blocking
    expect(session.isCloudInviteRequired()).toBe(false);

    cloudRuntimeStatus.clearTransientSessionState();
    expect(cloudRuntimeStatus.isWaking).toBe(false);
    expect(cloudRuntimeStatus.insufficientCredits).toBe(false);

    // Cloud Account screen operations must work while Local is active (including 401 refresh)
    const boot = await session.refreshCloudBootstrap();
    expect(boot).not.toBeNull();
    expect(bootstrapCalls).toBe(1);
    expect(await store.read(`gateway:${encodeURIComponent(cloudProfile.gatewayId)}:access`)).toBe('acc-cloud-fresh');

    const companions = await session.fetchCloudCompanionDevices();
    expect(companionCalls).toBe(1);
    expect(companions).toHaveLength(1);
    expect(companions[0].displayName).toBe('MacBook');

    await session.setCloudCompanionPaused('mac-1', true);
    expect(pausedToggled).toBe(true);

    // Removing the inactive Cloud profile must still reset cloudRuntimeStatus while keeping Local active
    await session.removeProfile(cloudProfile.gatewayId, true);
    expect(session.currentProfile()?.gatewayId).toBe(localId);
    expect(cloudRuntimeStatus.inviteRequired).toBe(false);
    expect(cloudRuntimeStatus.email).toBe('');
  });

  it('serializes concurrent refresh requests for an inactive Cloud profile so one-shot refresh tokens are never replayed', async () => {
    const store = createMemoryStore();
    let refreshCalls = 0;
    const cloudAuth = new XopcCloudAuthClient(async (_origin, path, _method, body, headers): Promise<XopcCloudHttpResponse> => {
      if (path === '/api/cloud/mobile/auth/refresh') {
        refreshCalls++;
        await new Promise((resolve) => setTimeout(resolve, 30));
        const sent = JSON.parse(body ?? '{}') as { refreshToken?: string };
        if (refreshCalls === 1 && sent.refreshToken === 'ref-oneshot-1') {
          return {
            status: 200,
            body: JSON.stringify({ accessToken: 'acc-fresh-1', refreshToken: 'ref-oneshot-2', expiresIn: 3600 }),
          };
        }
        return {
          status: 401,
          body: JSON.stringify({ error: { code: 'invalid_refresh_token', message: 'Replayed' } }),
        };
      }
      if (path === '/api/cloud/bootstrap' && headers['Authorization'] === 'Bearer acc-fresh-1') {
        return {
          status: 200,
          body: JSON.stringify({ user: { id: 'u1', email: 'ada@example.com' }, cell: { lifecycle: 'online' } }),
        };
      }
      if (path === '/api/cloud/companion/devices' && headers['Authorization'] === 'Bearer acc-fresh-1') {
        return { status: 200, body: JSON.stringify({ ok: true, online: [] }) };
      }
      return { status: 401, body: JSON.stringify({ error: { code: 'unauthorized' } }) };
    });

    const fakeTransport: XopcTransport = {
      request: async () => JSON.stringify({ status: 'ok', version: '1.0.0' }),
    };
    const dummyCrypto = {
      publicKey: async () => ({ kty: 'OKP', crv: 'Ed25519', x: 'abc' }),
      sign: async () => 'sig',
      verify: async () => true,
      uuid: () => 'uuid-1',
      refreshToken: async () => 'rt-1',
    } as unknown as XopcDeviceCrypto;

    const session = new XopcGatewaySession(store, dummyCrypto, fakeTransport, cloudAuth, [0]);
    const expiredExp = Date.now() - 60_000;
    const cloudProfile = await session.activateCloudSession(
      {
        accessToken: 'acc-stale',
        refreshToken: 'ref-oneshot-1',
        accessTokenExpiresAt: expiredExp,
        refreshTokenExpiresAt: expiredExp + 86_400_000,
        email: 'ada@example.com',
      },
      'ada@example.com',
    );

    const localId = '11111111-1111-4111-8111-111111111111';
    const existingCatalog = JSON.parse((await store.read('gateway-catalog')) ?? '{}') as {
      activeGatewayId: string;
      profiles: Array<Record<string, unknown>>;
    };
    existingCatalog.profiles.push({
      gatewayId: localId,
      name: 'Office Mac',
      gatewayPublicKey: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
      deviceId: '22222222-2222-4222-8222-222222222222',
      routes: [{ id: 'r1', kind: 'custom-https', url: 'https://local.example.invalid' }],
      activeRouteId: 'r1',
    });
    existingCatalog.activeGatewayId = localId;
    await store.write('gateway-catalog', JSON.stringify(existingCatalog));
    expect((await session.restore())?.gatewayId).toBe(localId);

    // Force stale token state and reset counter after activateCloudSession's initial bootstrap
    refreshCalls = 0;
    await store.write(`gateway:${encodeURIComponent(cloudProfile.gatewayId)}:access`, 'acc-stale');
    await store.write(`gateway:${encodeURIComponent(cloudProfile.gatewayId)}:access-exp`, String(expiredExp));
    await store.write(`gateway:${encodeURIComponent(cloudProfile.gatewayId)}:refresh`, 'ref-oneshot-1');

    const [boot, companions, probe] = await Promise.all([
      session.refreshCloudBootstrap(),
      session.fetchCloudCompanionDevices(),
      session.probeProfile(cloudProfile.gatewayId),
    ]);
    expect(boot?.email).toBe('ada@example.com');
    expect(companions).toEqual([]);
    expect(probe.status).toBe('ok');
    expect(refreshCalls).toBe(1);
    expect(await store.read(`gateway:${encodeURIComponent(cloudProfile.gatewayId)}:refresh`)).toBe('ref-oneshot-2');
  });
});
