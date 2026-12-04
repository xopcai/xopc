import { generateKeyPairSync, randomBytes, randomUUID, sign } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { request, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { REALTIME_PROTOCOL_VERSION } from '@xopcai/realtime-protocol';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import WebSocket from 'ws';

import { ConfigSchema } from '../../config/schema.js';
import { RealtimeRuntime } from '../../realtime/runtime.js';
import { authenticateBrowserSession, createBrowserSession } from '../../storage/sqlite/browser-session-repository.js';
import { closeXopcDatabase, openXopcDatabase } from '../../storage/sqlite/connection.js';
import { createDevice, issueDeviceTokenPair } from '../../storage/sqlite/device-access-repository.js';
import { getOrCreateGatewayIdentity } from '../../storage/sqlite/gateway-identity-repository.js';
import { getTunnelService } from '../../tunnel/tunnel-service.js';
import { saveTunnelState } from '../../tunnel/tunnel-state.js';
import { buckets } from '../rate-limit/index.js';
import { proofDigest, requestProofMessage } from '../security/device-request-proof.js';
import { GatewayServer } from '../server.js';

const { createService } = vi.hoisted(() => ({ createService: vi.fn() }));
vi.mock('../service.js', () => ({ GatewayService: class { constructor() { return createService(); } } }));
vi.mock('../../tunnel/gateway-lifecycle.js', () => ({ configureTunnelFromGatewayConfig: vi.fn() }));

const publicOrigin = 'https://paired.frp.xopc.ai';
const publicHost = new URL(publicOrigin).host;
const ownerToken = 'test-frp-owner-credential';
const authorization = { Authorization: `Bearer ${ownerToken}` };
const clientId = 'frp-test-browser';
const realtimePath = '/api/realtime/v1/ws';

describe('Gateway FRP listener', () => {
  let directory: string;
  let gateway: GatewayServer;
  let local: string;
  let tunnel: string;
  let realtime: RealtimeRuntime;

  beforeEach(async () => {
    directory = mkdtempSync(join(tmpdir(), 'xopc-frp-ingress-'));
    vi.stubEnv('XOPC_STATE_DIR', directory);
    openXopcDatabase({ path: join(directory, 'xopc.db') });
    saveTunnelState({ tunnelId: 'frp-lease', tunnelToken: 'lease-key', subdomain: 'paired', publicUrl: publicOrigin,
      frpcAuthToken: 'frpc-key', registeredAt: new Date().toISOString(), enabled: true });
    const tunnelService = getTunnelService();
    const setPort = vi.spyOn(tunnelService, 'setIngressPort');
    vi.spyOn(tunnelService, 'getStatus').mockReturnValue({ ...tunnelService.getStatus(), state: 'connected' });
    const config = ConfigSchema.parse({ gateway: { auth: { mode: 'token', token: ownerToken } }, tunnel: { enabled: true } });
    realtime = new RealtimeRuntime();
    createService.mockReturnValue({
      currentConfig: config,
      start: async () => {}, stop: async () => realtime.close(),
      markHttpListening() {}, onHttpListening: async () => {}, registerGatewayShutdownForRestart() {},
      getHealth: () => ({ ready: true }), getChannelsStatus: () => [],
      isGatewayReady: () => true, sessions: { listSessions: async () => ({ items: [], total: 0 }) },
      getResolvedAuth: () => ({ mode: 'token', token: ownerToken }), getEffectiveListenPort: () => 18790,
      realtime,
      voiceRealtime: { handleUpgrade: () => false, disconnectPrincipal() {} },
      discussionLiveStreams: { handleUpgrade: () => false, disconnectPrincipal() {} },
    });
    gateway = new GatewayServer({ port: 0, bindHost: '127.0.0.1', bind: 'loopback' });
    await gateway.start();
    const primary = (gateway as unknown as { server: Server }).server;
    if (!primary.listening) await once(primary, 'listening');
    const address = primary.address();
    if (!address || typeof address === 'string') throw new Error('Gateway test listener is unavailable');
    const ingressPort = setPort.mock.lastCall?.[0];
    expect(ingressPort).toBeTypeOf('number');
    expect(ingressPort).not.toBe(address.port);
    local = `http://127.0.0.1:${address.port}`;
    tunnel = `http://127.0.0.1:${ingressPort}`;
  });

  afterEach(async () => {
    await gateway?.stop();
    buckets.resetAllForTests();
    closeXopcDatabase();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    rmSync(directory, { recursive: true, force: true });
  });

  function publicFetch(path: string, init?: RequestInit) {
    return requestWithHost(tunnel + path, init);
  }

  function requestWithHost(url: string, init?: RequestInit): Promise<Response> {
    const headers = Object.fromEntries(new Headers(init?.headers));
    headers.host = publicHost;
    return new Promise((resolve, reject) => {
      const req = request(url, { method: init?.method, headers }, async (res) => {
        try {
          const body: Buffer[] = [];
          for await (const chunk of res) body.push(Buffer.from(chunk));
          const responseHeaders = new Headers();
          for (let i = 0; i < res.rawHeaders.length; i += 2) responseHeaders.append(res.rawHeaders[i], res.rawHeaders[i + 1]);
          resolve(new Response(Buffer.concat(body), { status: res.statusCode, headers: responseHeaders }));
        } catch (error) { reject(error); }
      });
      req.once('error', reject);
      req.end(typeof init?.body === 'string' ? init.body : undefined);
    });
  }

  function exchange(code: string, origin = publicOrigin) {
    return publicFetch('/api/browser-session/tunnel', {
      method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify({ code }),
    });
  }

  function issueTicket(origin: string, headers: Record<string, string>) {
    const send = origin === tunnel ? requestWithHost : fetch;
    return send(`${origin}/api/realtime/tickets`, { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ clientId, clientKind: 'web', protocolVersion: REALTIME_PROTOCOL_VERSION }) });
  }

  async function connect(ticket: string, headers: Record<string, string>) {
    const socket = new WebSocket(`${tunnel.replace('http:', 'ws:')}${realtimePath}`, { headers: { Host: publicHost, ...headers } });
    try {
      await once(socket, 'open');
      const result = Promise.race([
        once(socket, 'message').then(([data]) => JSON.parse(data.toString()) as { kind: string }),
        once(socket, 'close').then(([code]) => ({ code })),
      ]);
      socket.send(JSON.stringify({
        protocolVersion: REALTIME_PROTOCOL_VERSION, messageId: randomUUID(), kind: 'realtime.hello', sentAt: Date.now(),
        payload: { ticket, clientId, clientKind: 'web', subscriptions: [] },
      }));
      return await result;
    } finally { socket.terminate(); }
  }

  it('rejects shared credentials, the old frpc target, and local owner cookies and tickets', async () => {
    const owner = await fetch(`${local}/api/browser-session`, { method: 'POST', headers: { ...authorization, Origin: local } });
    expect(owner.status).toBe(200);
    const cookie = owner.headers.getSetCookie()[0].split(';')[0];
    expect((await fetch(`${local}/api/browser-session`, { headers: { Cookie: cookie } })).status).toBe(200);
    expect((await requestWithHost(`${local}/api/browser-session`, { headers: authorization })).status).toBe(404);
    expect((await publicFetch('/api/browser-session', { headers: { Cookie: cookie } })).status).toBe(401);
    expect((await publicFetch('/api/browser-session', { method: 'POST', headers: { ...authorization, Origin: publicOrigin } })).status).toBe(404);
    expect((await publicFetch('/api/realtime/tickets', { method: 'POST', headers: authorization })).status).toBe(401);
    expect((await publicFetch('/api/config', { headers: authorization })).status).toBe(404);
    expect((await publicFetch('/site/example/index.html')).status).toBe(404);
    expect((await publicFetch('/api/health')).status).toBe(200);
    const issued = await (await issueTicket(local, authorization)).json();
    expect(await connect(issued.payload.ticket, {})).toEqual({ code: 4401 });
  });

  it('admits an origin-bound paired browser once and revokes its authenticated HTTP and WebSocket access', async () => {
    expect(await (await publicFetch('/api/browser-session')).json()).toMatchObject({ code: 'browser_pairing_required' });
    const issued = await fetch(`${local}/api/tunnel/browser-sessions`, { method: 'POST', headers: authorization });
    expect(issued.status).toBe(200);
    const { code } = await issued.json();
    expect((await exchange(code, 'https://other.example')).status).toBe(403);
    const [first, second] = await Promise.all([exchange(code), exchange(code)]);
    expect([first.status, second.status].sort()).toEqual([200, 401]);
    const session = first.ok ? first : second;
    const rawCookie = session.headers.getSetCookie()[0];
    expect(rawCookie).toMatch(/^__Host-xopc-tunnel-session=/);
    expect(rawCookie.split(';').map((part) => part.trim())).toEqual(expect.arrayContaining(['Secure', 'HttpOnly', 'SameSite=Strict']));
    const cookie = rawCookie.split(';')[0];
    expect((await publicFetch('/api/browser-session', { headers: { Cookie: cookie } })).status).toBe(200);
    expect((await publicFetch('/api/sessions', { headers: { Cookie: cookie } })).status).toBe(200);
    expect((await publicFetch('/api/voice/selection', { headers: { Cookie: cookie } })).status).toBe(403);
    expect((await publicFetch('/api/config', { headers: { Cookie: cookie } })).status).toBe(404);
    expect((await fetch(`${local}/api/browser-session`, { headers: { Cookie: cookie } })).status).toBe(401);
    const ticketResponse = await issueTicket(tunnel, { Host: publicHost, Origin: publicOrigin, Cookie: cookie });
    expect(ticketResponse.status).toBe(200);
    const { payload } = await ticketResponse.json();
    expect(await connect(payload.ticket, { Origin: publicOrigin })).toEqual({ code: 4401 });
    expect(await connect(payload.ticket, { Origin: publicOrigin, Cookie: cookie })).toMatchObject({ kind: 'realtime.ready' });
    const pending = await (await issueTicket(tunnel, { Origin: publicOrigin, Cookie: cookie })).json();
    const revoked = await fetch(`${local}/api/tunnel/browser-sessions`, { method: 'DELETE', headers: authorization });
    expect(revoked.status).toBe(200);
    expect((await publicFetch('/api/browser-session', { headers: { Cookie: cookie } })).status).toBe(401);
    expect(await connect(pending.payload.ticket, { Origin: publicOrigin, Cookie: cookie })).toEqual({ code: 4401 });
  });

  it('continues to accept a paired device with a valid request proof', async () => {
    const keys = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    const device = createDevice({ displayName: 'Test phone', platform: 'ios', scopes: ['gateway.status'],
      publicKeyJwk: keys.publicKey.export({ format: 'jwk' }) });
    const credential = issueDeviceTokenPair(device.id).accessToken;
    const target = '/api/browser-session';
    const proof = { timestamp: Date.now(), nonce: randomBytes(24).toString('base64url'), digest: proofDigest('') };
    const message = requestProofMessage({ gatewayId: getOrCreateGatewayIdentity().id, credential, method: 'GET', target, headers: () => undefined, proof });
    const signature = sign('sha256', Buffer.from(message), { key: keys.privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64url');
    const headers = { Authorization: `Bearer ${credential}` };
    expect((await publicFetch(target, { headers })).status).toBe(401);
    expect((await publicFetch(target, { headers: { ...headers, 'X-Xopc-Proof': `${proof.timestamp}.${proof.nonce}.${proof.digest}.${signature}` } })).status).toBe(200);
  });

  it('renews browser sessions during use while enforcing idle and absolute expiry', () => {
    const auth = { mode: 'token', token: ownerToken } as const;
    const day = 24 * 3_600_000;
    const start = Date.now();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(start);
    try {
      const active = createBrowserSession(auth, undefined, publicOrigin);
      const idle = createBrowserSession(auth, undefined, publicOrigin);
      expect(active.expiresAt).toBe(start + 7 * day);
      for (const age of [5, 10, 15, 20, 25, 29]) {
        clock.mockReturnValue(start + age * day);
        expect(authenticateBrowserSession(active.token, auth, publicOrigin)?.expiresAt).toBe(start + Math.min(age + 7, 30) * day);
      }
      expect(authenticateBrowserSession(idle.token, auth, publicOrigin)).toBeNull();
      clock.mockReturnValue(start + 30 * day);
      expect(authenticateBrowserSession(active.token, auth, publicOrigin)).toBeNull();
    } finally { clock.mockRestore(); }
  });
});
