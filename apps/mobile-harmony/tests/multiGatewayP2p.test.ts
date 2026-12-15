import { beforeEach, describe, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ records: new Map<string, string>(), request: vi.fn(), proxies: new Map<string, any>(), starts: [] as unknown[][] }));
vi.mock('../entry/src/main/ets/service/secureStore.ets', () => ({
  utf8: (t: string) => new TextEncoder().encode(t), fromUtf8: (b: Uint8Array) => new TextDecoder().decode(b),
  XopcSecureStore: class {
    async read(k: string) { return mocks.records.get(k); }
    async write(k: string, v: string) { mocks.records.set(k, v); }
    async remove(k: string) { mocks.records.delete(k); }
  },
}));
vi.mock('../entry/src/main/ets/service/deviceCrypto.ets', () => ({ XopcDeviceCrypto: class {
  async verify(_k: string, e: { signedPayload: string }) { return e.signedPayload; }
  async sign() { return 'sig'; } async nonce() { return 'nonce'; } async digest() { return 'd'; } encodeText(t: string) { return new TextEncoder().encode(t); }
  uuid() { return 'req-' + Math.random(); } async refreshToken() { return 'next-' + Math.random(); } clearKey = vi.fn();
} }));
vi.mock('../entry/src/main/ets/service/transport.ets', () => ({
  XopcHttpError: class extends Error { constructor(public status: number) { super(`HTTP_${status}`); } },
  XopcTransport: class { request(...a: unknown[]) { return mocks.request(...a); } },
}));
vi.mock('../entry/src/main/ets/service/xopcLinkNative.ets', () => ({ xopcLinkTransport: {
  isNativeAvailable: () => true, hasActiveRuntime: () => true,
  start: async (...a: unknown[]) => { mocks.starts.push(a); return { clientEndpointId: 'cc'.repeat(32), localGuardToken: 'g', runtimeKey: 'rt' }; },
  ensurePeerProxy: async (link: { endpointId: string }) => {
    await new Promise(r => setTimeout(r, 20));
    const port = link.endpointId.startsWith('aa') ? 40001 : 40002;
    const p = { localBaseUrl: `http://127.0.0.1:${port}`, localWsUrl: `ws://127.0.0.1:${port}`, localGuardToken: 'g' };
    mocks.proxies.set(link.endpointId, p); return p;
  },
  peerProxy: (id: string) => mocks.proxies.get(id),
  invalidatePeerProxy: () => false, peerPath: async () => null, notifyNetworkChanged: async () => {}, scheduleNetworkChanged: () => {},
  generateSecretKeyHex: () => '22'.repeat(32), close: async () => {}, ownsProxyOrigin: () => false,
  applyLocalGuardHeaders: (_u: string, h: Record<string, string>) => ({ ...h }), setOnOriginsClosed: () => {},
} }));
import { XopcGatewaySession } from '../entry/src/main/ets/service/gatewaySession.ets';
import { gatewayCredentialKey } from '../entry/src/main/ets/service/gatewayProfiles.ets';

const p2p = (ep: string) => ({ id: 'xopc-link', kind: 'p2p', url: 'xopc-p2p://' + ep,
  p2pLink: { endpointId: ep, relayUrl: 'https://relay.xopc.ai/', discoveryUrl: 'https://discovery.xopc.ai/pkarr' } });
const profile = (id: string, ep: string) => ({ gatewayId: id, name: id, gatewayPublicKey: 'pin-' + id, deviceId: 'dev-' + id,
  routes: [p2p(ep)], activeRouteId: 'xopc-link' });

function respond(origin: string, path: string, _m: string, raw: string) {
  const id = origin.endsWith('40001') ? 'a' : 'b';
  const body = raw ? JSON.parse(raw) : {};
  if (path === '/api/gateway-identity/challenge') return JSON.stringify({ signedPayload: JSON.stringify({ purpose: 'gateway-route-v1', gatewayId: id, nonce: body.nonce, expiresAt: Date.now() + 30000 }) });
  if (path === '/api/device-auth/refresh') return JSON.stringify({ signedPayload: JSON.stringify({ purpose: 'device-refresh-v3', requestProofVersion: 1, gatewayId: id, nonce: body.nonce, requestId: body.requestId, expiresAt: Date.now() + 30000,
    tokens: { accessToken: 'xopc_at_' + id, accessTokenExpiresAt: Date.now() + 120000, refreshToken: body.nextRefreshToken, refreshTokenExpiresAt: Date.now() + 3600000 } }) });
  return JSON.stringify({ status: 'ok', version: id });
}

describe('two xopc-link gateways', () => {
  beforeEach(() => {
    mocks.records.clear(); mocks.proxies.clear(); mocks.starts.length = 0; mocks.request.mockReset(); mocks.request.mockImplementation(respond);
    mocks.records.set('gateway-catalog', JSON.stringify({ profiles: [profile('a', 'aa'.repeat(32)), profile('b', 'bb'.repeat(32))], activeGatewayId: 'a' }));
    for (const id of ['a', 'b']) mocks.records.set(gatewayCredentialKey(id, 'refresh'), `xopc_rt_${id}_secret`);
    mocks.records.set('xopc-link-key', '22'.repeat(32));
  });
  it('uses one recovery race and starts HTTPS after 350ms of P2P silence', async () => {
    const gateway = profile('a', 'aa'.repeat(32));
    const https = { id: 'https', kind: 'custom-https', url: 'https://fallback.example' };
    mocks.records.set('gateway-catalog', JSON.stringify({
      profiles: [{ ...gateway, routes: [...gateway.routes, https] }], activeGatewayId: 'a',
    }));
    const session = new XopcGatewaySession();
    await session.restore();
    await session.accessToken();
    mocks.request.mockClear();
    mocks.request.mockImplementation((origin: string, path: string, method: string, body: string) => {
      if (path === '/api/health' && origin !== https.url) return new Promise(() => {});
      return respond('http://127.0.0.1:40001', path, method, body);
    });
    vi.useFakeTimers();
    try {
      const recovery = session.recoverRoute('wifi');
      await vi.advanceTimersByTimeAsync(349);
      expect(mocks.request.mock.calls.some(call => call[0] === https.url)).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(JSON.parse(await recovery).status).toBe('ok');
      expect(session.currentProfile()?.activeRouteId).toBe('https');
      expect(mocks.request.mock.calls.filter(call => call[1] === '/api/health')).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });
  it('moves an interrupted upload chunk to HTTPS but never replays an ordinary write', async () => {
    const gateway = profile('a', 'aa'.repeat(32));
    const https = { id: 'https', kind: 'custom-https', url: 'https://fallback.example' };
    mocks.records.set('gateway-catalog', JSON.stringify({
      profiles: [{ ...gateway, routes: [...gateway.routes, https] }], activeGatewayId: 'a',
    }));
    const session = new XopcGatewaySession();
    await session.restore();
    await session.accessToken();
    const upload = '/api/files/spaces/work/upload';
    const input = '/api/sessions/selected/inputs';
    mocks.request.mockImplementation(async (origin: string, path: string, method: string, body: string) => {
      if (path === upload || path === input) {
        if (origin !== https.url) throw new Error('NETWORK_TIMEOUT');
        return '{"offset":262144}';
      }
      return respond('http://127.0.0.1:40001', path, method, body);
    });
    await expect(session.request(input, 'POST', '{}')).rejects.toThrow('NETWORK_TIMEOUT');
    await expect(session.request(upload, 'POST', '{"offset":0}')).resolves.toBe('{"offset":262144}');
    expect(mocks.request.mock.calls.filter(call => call[1] === input)).toHaveLength(1);
    expect(mocks.request.mock.calls.filter(call => call[1] === upload).map(call => call[3]))
      .toEqual(['{"offset":0}', '{"offset":0}']);
  });
  it('probes both XOPC Link gateways concurrently', async () => {
    const s = new XopcGatewaySession(); await s.restore();
    const r = await Promise.allSettled([s.probeProfile('a'), s.probeProfile('b')]);
    expect(r.map(x => x.status)).toEqual(['fulfilled', 'fulfilled']);
    expect(mocks.starts.length).toBeGreaterThan(0);
  });
  it('never reuses a rotating refresh token across concurrent probes of the same Gateway', async () => {
    const s = new XopcGatewaySession(); await s.restore();
    const r = await Promise.all([s.probeProfile('b'), s.probeProfile('b'), s.probeProfile('a'), s.probeProfile('a')]);
    expect(r.map(x => x.status)).toEqual(['ok', 'ok', 'ok', 'ok']);
    const refreshes = mocks.request.mock.calls.filter(c => c[1] === '/api/device-auth/refresh').map(c => JSON.parse(c[3]).refreshToken as string);
    expect(new Set(refreshes).size).toBe(refreshes.length);
  });
  it('serializes refresh between an isolated probe and a concurrent activation of the same Gateway', async () => {
    const s = new XopcGatewaySession(); await s.restore();
    const [probe] = await Promise.all([s.probeProfile('b').catch((e: Error) => e), s.activate('b')]);
    expect(probe).not.toBeInstanceOf(Error);
    const refreshes = mocks.request.mock.calls.filter(c => c[1] === '/api/device-auth/refresh' && c[0].endsWith('40002'))
      .map(c => JSON.parse(c[3]).refreshToken as string);
    expect(new Set(refreshes).size).toBe(refreshes.length);
    expect(s.currentProfile()?.gatewayId).toBe('b');
  });
  it('allows the active session and a probe of the other Gateway to refresh independently', async () => {
    const s = new XopcGatewaySession(); await s.restore();
    const [token, probe] = await Promise.all([s.accessToken(), s.probeProfile('b')]);
    expect(token).toBe('xopc_at_a'); expect(probe.status).toBe('ok');
  });
});
