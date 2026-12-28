import { generateKeyPairSync, randomBytes, randomUUID, sign } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import type { Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { REALTIME_PROTOCOL_VERSION } from '@xopcai/realtime-protocol';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import WebSocket from 'ws';

import { seedTestAgentCatalog } from '../../agent-catalog/test-support.js';
import { ConfigSchema } from '../../config/schema.js';
import { EndpointToolRuntime } from '../../endpoint-tools/runtime.js';
import { getP2pLinkService, resetP2pLinkServiceForTests } from '../../p2p-link/index.js';
import { RealtimeRuntime } from '../../realtime/runtime.js';
import { closeXopcDatabase, openXopcDatabase } from '../../storage/sqlite/connection.js';
import { createDevice, issueDeviceTokenPair } from '../../storage/sqlite/device-access-repository.js';
import { getOrCreateGatewayIdentity } from '../../storage/sqlite/gateway-identity-repository.js';
import type { ResolvedGatewayAuth } from '../auth.js';
import { buckets } from '../rate-limit/index.js';
import { proofDigest, requestProofMessage } from '../security/device-request-proof.js';
import { GatewayServer } from '../server.js';

const { createService } = vi.hoisted(() => ({ createService: vi.fn() }));
vi.mock('../service.js', () => ({ GatewayService: class { constructor() { return createService(); } } }));
vi.mock('../../tunnel/gateway-lifecycle.js', () => ({ configureTunnelFromGatewayConfig: vi.fn() }));

const ownerToken = 'test-p2p-owner-credential';
const ownerAuth = { Authorization: `Bearer ${ownerToken}` };
const realtimePath = '/api/realtime/v1/ws';

describe('Gateway P2P remote-ingress listener', () => {
  let directory: string;
  let gateway: GatewayServer;
  let local: string;
  let p2p: string;
  let realtime: RealtimeRuntime;
  let resolvedAuth: ResolvedGatewayAuth;
  let config: ReturnType<typeof ConfigSchema.parse>;

  beforeEach(async () => {
    directory = mkdtempSync(join(tmpdir(), 'xopc-p2p-ingress-'));
    vi.stubEnv('XOPC_STATE_DIR', directory);
    openXopcDatabase({ path: join(directory, 'xopc.db') });
    seedTestAgentCatalog();
    resetP2pLinkServiceForTests();

    const p2pService = getP2pLinkService();
    const setP2pPort = vi.spyOn(p2pService, 'setIngressPort');
    config = ConfigSchema.parse({
      gateway: {
        bind: 'loopback',
        auth: {
          mode: 'token',
          token: ownerToken,
          rateLimit: { enabled: true, maxAttempts: 2, windowMs: 60_000, blockDurationMs: 60_000, burstCoalesceMs: 0, exemptLoopback: true },
        },
      },
    });
    resolvedAuth = { mode: 'token', token: ownerToken };
    const endpointTools = new EndpointToolRuntime();
    realtime = new RealtimeRuntime(endpointTools);
    createService.mockReturnValue({
      currentConfig: config,
      start: async () => {},
      stop: async () => { realtime.close(); endpointTools.close(); },
      markHttpListening() {},
      onHttpListening: async () => {},
      registerGatewayShutdownForRestart() {},
      getHealth: () => ({ status: 'ok', ready: true }),
      getChannelsStatus: () => [],
      isGatewayReady: () => true,
      getExtensionLoader: () => undefined,
      endpointTools,
      emit: vi.fn(),
      getResolvedAuth: () => resolvedAuth,
      getEffectiveListenPort: () => 18790,
      realtime,
      voiceRealtime: { handleUpgrade: () => false, hasConversation: () => false, disconnectPrincipal() {} },
      noteRecordingLiveStreams: { handleUpgrade: () => false, disconnectPrincipal() {} },
    });

    gateway = new GatewayServer({ port: 0, bindHost: '127.0.0.1', bind: 'loopback' });
    await gateway.start();

    const primary = (gateway as unknown as { server: Server }).server;
    if (!primary.listening) await once(primary, 'listening');
    const address = primary.address();
    if (!address || typeof address === 'string') throw new Error('Gateway test listener is unavailable');
    expect(setP2pPort).not.toHaveBeenCalled();
    const p2pPort = await p2pService.ensureIngressPort();
    expect(setP2pPort).toHaveBeenCalledWith(p2pPort);
    expect(p2pPort).toBeTypeOf('number');
    expect(p2pPort).not.toBe(address.port);

    local = `http://127.0.0.1:${address.port}`;
    p2p = `http://127.0.0.1:${p2pPort}`;
  });

  afterEach(async () => {
    await gateway?.stop();
    resetP2pLinkServiceForTests();
    buckets.resetAllForTests();
    closeXopcDatabase();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    rmSync(directory, { recursive: true, force: true });
  });

  function createSignedDeviceClient(scopes: Array<'device.self' | 'gateway.status' | 'sessions.read'>) {
    const keys = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    const device = createDevice({
      displayName: 'Test Mobile',
      platform: 'ios',
      scopes,
      publicKeyJwk: keys.publicKey.export({ format: 'jwk' }),
    });
    const credential = issueDeviceTokenPair(device.id).accessToken;

    const signRequest = (method: string, target: string, body = '', extraHeaders: Record<string, string> = {}) => {
      const proof = {
        timestamp: Date.now(),
        nonce: randomBytes(24).toString('base64url'),
        digest: proofDigest(body),
      };
      const lowerHeaders = new Map(Object.entries(extraHeaders).map(([k, v]) => [k.toLowerCase(), v]));
      const message = requestProofMessage({
        gatewayId: getOrCreateGatewayIdentity().id,
        credential,
        method,
        target,
        headers: (name) => lowerHeaders.get(name.toLowerCase()),
        proof,
      });
      const signature = sign('sha256', Buffer.from(message), {
        key: keys.privateKey,
        dsaEncoding: 'ieee-p1363',
      }).toString('base64url');
      return `${proof.timestamp}.${proof.nonce}.${proof.digest}.${signature}`;
    };

    const signConnect = (ticket: string, path: string) => {
      const proof = {
        timestamp: Date.now(),
        nonce: randomBytes(24).toString('base64url'),
        digest: proofDigest(''),
      };
      const message = requestProofMessage({
        gatewayId: getOrCreateGatewayIdentity().id,
        credential: ticket,
        method: 'CONNECT',
        target: path,
        headers: () => undefined,
        proof,
      });
      const signature = sign('sha256', Buffer.from(message), {
        key: keys.privateKey,
        dsaEncoding: 'ieee-p1363',
      }).toString('base64url');
      return `${proof.timestamp}.${proof.nonce}.${proof.digest}.${signature}`;
    };

    return { device, credential, signRequest, signConnect };
  }

  it('rejects owner token, auth=none, trusted-proxy, owner cookies, and local-only surfaces over P2P ingress', async () => {
    // Health endpoint stays publicly reachable over P2P.
    expect((await fetch(`${p2p}/api/health`)).status).toBe(200);

    // Owner bearer token works on local loopback, rejected on P2P ingress.
    const localSession = await fetch(`${local}/api/browser-session`, {
      method: 'POST',
      headers: { ...ownerAuth, Origin: local },
    });
    expect(localSession.status).toBe(200);
    const cookie = localSession.headers.getSetCookie()[0].split(';')[0];

    expect((await fetch(`${p2p}/api/config`, { headers: ownerAuth })).status).toBe(401);
    buckets.resetAllForTests();
    expect((await fetch(`${p2p}/api/browser-session`, { headers: { Cookie: cookie } })).status).toBe(401);
    buckets.resetAllForTests();
    expect((await fetch(`${p2p}/api/browser-session`, { method: 'POST', headers: ownerAuth })).status).toBe(401);
    buckets.resetAllForTests();
    expect((await fetch(`${p2p}/api/browser-session/tunnel`, { method: 'POST', body: '{"code":"abc"}' })).status).toBe(401);
    buckets.resetAllForTests();
    expect((await fetch(`${p2p}/api/mcp/bridge`, { method: 'POST', headers: ownerAuth })).status).toBe(404);
    expect((await fetch(`${p2p}/mcp`)).status).toBe(404);
    expect((await fetch(`${p2p}/site/demo/index.html`)).status).toBe(404);

    // auth.mode === 'none' MUST NOT bypass authentication over P2P ingress.
    resolvedAuth = { mode: 'none' };
    expect((await fetch(`${local}/api/config`)).status).toBe(200);
    buckets.resetAllForTests();
    expect((await fetch(`${p2p}/api/config`)).status).toBe(401);

    // auth.mode === 'trusted-proxy' MUST NOT accept proxy headers over P2P ingress.
    resolvedAuth = { mode: 'trusted-proxy', trustedProxy: { userHeader: 'x-remote-user', allowLoopback: true } };
    buckets.resetAllForTests();
    expect((await fetch(`${p2p}/api/config`, { headers: { 'x-remote-user': 'admin' } })).status).toBe(401);
  });

  it('enforces auth rate limiting (exemptLoopback=false) and buckets public pairing by verified X-Xopc-Link-Peer-Id', async () => {
    const peerA = 'aa'.repeat(32);
    const peerB = 'bb'.repeat(32);

    // Brute-forcing credentials over P2P gets rate-limited even though TCP peer is 127.0.0.1.
    expect((await fetch(`${p2p}/api/config`, { headers: { Authorization: 'Bearer wrong-1', 'X-Xopc-Link-Peer-Id': peerA } })).status).toBe(401);
    expect((await fetch(`${p2p}/api/config`, { headers: { Authorization: 'Bearer wrong-2', 'X-Xopc-Link-Peer-Id': peerA } })).status).toBe(401);
    expect((await fetch(`${p2p}/api/config`, { headers: { Authorization: 'Bearer wrong-3', 'X-Xopc-Link-Peer-Id': peerA } })).status).toBe(429);

    // Peer B has its own isolated auth-failure bucket.
    expect((await fetch(`${p2p}/api/config`, { headers: { Authorization: 'Bearer wrong-1', 'X-Xopc-Link-Peer-Id': peerB } })).status).toBe(401);

    // Public pairing failure rate-limit is also isolated per peer EndpointId.
    for (let i = 0; i < 30; i += 1) {
      const res = await fetch(`${p2p}/api/device-pairing/requests`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Xopc-Link-Peer-Id': peerA },
        body: '{}',
      });
      expect(res.status).toBe(400);
    }
    const blockedA = await fetch(`${p2p}/api/device-pairing/requests`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Xopc-Link-Peer-Id': peerA },
      body: '{}',
    });
    expect(blockedA.status).toBe(429);

    const allowedB = await fetch(`${p2p}/api/device-pairing/requests`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Xopc-Link-Peer-Id': peerB },
      body: '{}',
    });
    expect(allowedB.status).toBe(400);
  });

  it('admits scoped mobile devices with X-Xopc-Proof over HTTP and realtime WebSocket while rejecting owner tickets', async () => {
    const mobile = createSignedDeviceClient(['device.self', 'gateway.status']);

    // Without proof -> 401; with valid proof -> 200 on device.self routes, 403 on gateway.admin routes.
    expect((await fetch(`${p2p}/api/devices/me`, {
      headers: { Authorization: `Bearer ${mobile.credential}` },
    })).status).toBe(401);

    const meRes = await fetch(`${p2p}/api/devices/me`, {
      headers: {
        Authorization: `Bearer ${mobile.credential}`,
        'X-Xopc-Proof': mobile.signRequest('GET', '/api/devices/me'),
      },
    });
    expect(meRes.status).toBe(200);

    const configRes = await fetch(`${p2p}/api/config`, {
      headers: {
        Authorization: `Bearer ${mobile.credential}`,
        'X-Xopc-Proof': mobile.signRequest('GET', '/api/config'),
      },
    });
    expect(configRes.status).toBe(403);

    // POST /api/p2p-link/peers/register works for mobile device with device.self scope.
    const registerBody = JSON.stringify({ endpointId: 'cc'.repeat(32) });
    const registerRes = await fetch(`${p2p}/api/p2p-link/peers/register`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${mobile.credential}`,
        'Content-Type': 'application/json',
        'X-Xopc-Proof': mobile.signRequest('POST', '/api/p2p-link/peers/register', registerBody, { 'Content-Type': 'application/json' }),
      },
      body: registerBody,
    });
    expect(registerRes.status).toBe(200);

    // Issue mobile realtime ticket over P2P and connect WebSocket over P2P.
    const ticketBody = JSON.stringify({
      clientId: 'ios-client-1',
      protocolVersion: REALTIME_PROTOCOL_VERSION,
    });
    const ticketRes = await fetch(`${p2p}/api/realtime/tickets`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${mobile.credential}`,
        'Content-Type': 'application/json',
        'X-Xopc-Client-Kind': 'ios',
        'X-Xopc-Client-Version': '1.0.0',
        'X-Xopc-Client-Platform': 'ios',
        'X-Xopc-Proof': mobile.signRequest('POST', '/api/realtime/tickets', ticketBody, { 'Content-Type': 'application/json' }),
      },
      body: ticketBody,
    });
    expect(ticketRes.status).toBe(200);
    const { payload: mobileTicket } = await ticketRes.json() as { payload: { ticket: string } };

    const ws = new WebSocket(`${p2p.replace('http:', 'ws:')}${realtimePath}`, {
      headers: { 'X-Xopc-Proof': mobile.signConnect(mobileTicket.ticket, realtimePath) },
    });
    try {
      await once(ws, 'open');
      const replyPromise = Promise.race([
        once(ws, 'message').then(([data]) => JSON.parse(data.toString()) as { kind: string }),
        once(ws, 'close').then(([code]) => ({ code })),
      ]);
      ws.send(JSON.stringify({
        protocolVersion: REALTIME_PROTOCOL_VERSION,
        messageId: randomUUID(),
        kind: 'realtime.hello',
        sentAt: Date.now(),
        payload: { ticket: mobileTicket.ticket, clientId: 'ios-client-1', clientKind: 'ios', subscriptions: [] },
      }));
      expect(await replyPromise).toMatchObject({ kind: 'realtime.ready' });
    } finally {
      ws.terminate();
    }

    // Local owner realtime ticket MUST be rejected over P2P WebSocket ingress.
    const ownerTicketRes = await fetch(`${local}/api/realtime/tickets`, {
      method: 'POST',
      headers: {
        ...ownerAuth,
        'Content-Type': 'application/json',
        'X-Xopc-Client-Kind': 'web',
        'X-Xopc-Client-Version': '1.0.0',
        'X-Xopc-Client-Platform': 'web',
      },
      body: JSON.stringify({ clientId: 'web-owner', protocolVersion: REALTIME_PROTOCOL_VERSION }),
    });
    expect(ownerTicketRes.status).toBe(200);
    const { payload: ownerTicket } = await ownerTicketRes.json() as { payload: { ticket: string } };

    const ownerWs = new WebSocket(`${p2p.replace('http:', 'ws:')}${realtimePath}`);
    try {
      await once(ownerWs, 'open');
      const closePromise = once(ownerWs, 'close').then(([code]) => ({ code }));
      ownerWs.send(JSON.stringify({
        protocolVersion: REALTIME_PROTOCOL_VERSION,
        messageId: randomUUID(),
        kind: 'realtime.hello',
        sentAt: Date.now(),
        payload: { ticket: ownerTicket.ticket, clientId: 'web-owner', clientKind: 'web', subscriptions: [] },
      }));
      expect(await closePromise).toEqual({ code: 4401 });
    } finally {
      ownerWs.terminate();
    }
  });
});
