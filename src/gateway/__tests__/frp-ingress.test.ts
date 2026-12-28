import { createHash, generateKeyPairSync, randomBytes, randomUUID, sign } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { request, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { endpointHelloSigningPayload, type EndpointHelloPayload } from '@xopcai/endpoint-tools-protocol';
import { ENDPOINT_V3_CAPABILITY, REALTIME_PROTOCOL_VERSION } from '@xopcai/realtime-protocol';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import WebSocket from 'ws';

import { seedTestAgentCatalog } from '../../agent-catalog/test-support.js';
import { ConfigSchema } from '../../config/schema.js';
import { EndpointToolRuntime } from '../../endpoint-tools/runtime.js';
import { RealtimeRuntime } from '../../realtime/runtime.js';
import { authenticateBrowserSession, createBrowserSession } from '../../storage/sqlite/browser-session-repository.js';
import { closeXopcDatabase, openXopcDatabase } from '../../storage/sqlite/connection.js';
import { createConversation } from '../../storage/sqlite/conversation-repository.js';
import { createDevice, issueDeviceTokenPair } from '../../storage/sqlite/device-access-repository.js';
import { getOrCreateGatewayIdentity } from '../../storage/sqlite/gateway-identity-repository.js';
import { getSessionInputState } from '../../storage/sqlite/session-input-repository.js';
import { getSqliteDatabase } from '../../storage/sqlite/transaction.js';
import { getTunnelService } from '../../tunnel/tunnel-service.js';
import { saveTunnelState } from '../../tunnel/tunnel-state.js';
import { buckets } from '../rate-limit/index.js';
import { proofDigest, requestProofMessage } from '../security/device-request-proof.js';
import { GatewayServer } from '../server.js';
import { SessionInputCoordinator } from '../service/session-input-coordinator.js';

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
    seedTestAgentCatalog();
    saveTunnelState({ tunnelId: 'frp-lease', tunnelToken: 'lease-key', subdomain: 'paired', publicUrl: publicOrigin,
      frpcAuthToken: 'frpc-key', registeredAt: new Date().toISOString(), enabled: true });
    const tunnelService = getTunnelService();
    const setPort = vi.spyOn(tunnelService, 'setIngressPort');
    vi.spyOn(tunnelService, 'getStatus').mockReturnValue({ ...tunnelService.getStatus(), state: 'connected' });
    const config = ConfigSchema.parse({ gateway: { auth: { mode: 'token', token: ownerToken } }, tunnel: { enabled: true } });
    const endpointTools = new EndpointToolRuntime();
    realtime = new RealtimeRuntime(endpointTools);
    const coordinator = new SessionInputCoordinator({
      sessionExists: async () => true,
      execute: async () => ({ status: 'success', summary: '' }),
      emit: vi.fn(),
      prepareAttachments: async (_id, attachments) => attachments,
      prepareContexts: async () => [],
    });
    createService.mockReturnValue({
      currentConfig: config,
      start: async () => {}, stop: async () => { realtime.close(); endpointTools.close(); },
      markHttpListening() {}, onHttpListening: async () => {}, registerGatewayShutdownForRestart() {},
      getHealth: () => ({ ready: true }), getChannelsStatus: () => [],
      isGatewayReady: () => true, getExtensionLoader: () => undefined,
      sessions: {
        listSessions: async () => ({ items: [], total: 0 }),
        listActiveRuns: () => [],
        getAgentConfig: async () => ({ thinkingLevel: 'off' }),
      },
      projects: { listWithSidebarSessions: () => ({ items: [], hasMore: false }) },
      marketplace: { getSessionWorkspaceTrustApi: async () => ({ trusted: true }) },
      mcpSetup: { currentForConversation: async () => null },
      workDiscovery: { isEnabled: () => true, getOnboardingState: () => null, getLatestDeepUnderstandingRun: () => null },
      endpointTools,
      emit: vi.fn(),
      getSessionInputState,
      withSessionInputSubmission: coordinator.withSubmission.bind(coordinator),
      prepareSessionCommandInput: coordinator.prepareInput.bind(coordinator),
      dispatchAcceptedSessionInput: coordinator.dispatchAcceptedInput.bind(coordinator),
      drainSessionInputs: coordinator.drain.bind(coordinator),
      getResolvedAuth: () => ({ mode: 'token', token: ownerToken }), getEffectiveListenPort: () => 18790,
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
    expect(setPort).not.toHaveBeenCalled();
    const ingressPort = await tunnelService.ensureIngressPort();
    expect(setPort).toHaveBeenCalledWith(ingressPort);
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
    return send(`${origin}/api/realtime/tickets`, {
      method: 'POST',
      headers: {
        ...headers,
        'Content-Type': 'application/json',
        'X-Xopc-Client-Kind': 'web',
        'X-Xopc-Client-Version': '1.0.0',
        'X-Xopc-Client-Platform': 'web',
      },
      body: JSON.stringify({ clientId, protocolVersion: REALTIME_PROTOCOL_VERSION }),
    });
  }

  async function connect(ticket: string, headers: Record<string, string>, endpoint?: EndpointHelloPayload,
    onReady?: (claim: { endpointId: string; turnToken: string }) => Promise<void>) {
    const socket = new WebSocket(`${tunnel.replace('http:', 'ws:')}${realtimePath}`, { headers: { Host: publicHost, ...headers } });
    try {
      await once(socket, 'open');
      const result = Promise.race([
        once(socket, 'message').then(([data]) => JSON.parse(data.toString()) as {
          kind: string; payload?: { endpoint?: { endpointId: string; turnToken: string } };
        }),
        once(socket, 'close').then(([code]) => ({ code })),
      ]);
      socket.send(JSON.stringify({
        protocolVersion: REALTIME_PROTOCOL_VERSION, messageId: randomUUID(), kind: 'realtime.hello', sentAt: Date.now(),
        payload: {
          ticket, clientId, clientKind: 'web', subscriptions: [],
          ...(endpoint ? { endpoint, capabilities: [ENDPOINT_V3_CAPABILITY] } : {}),
        },
      }));
      const response = await result;
      if (onReady && 'payload' in response && response.payload?.endpoint) await onReady(response.payload.endpoint);
      return response;
    } finally { socket.terminate(); }
  }

  it('rejects shared credentials, the old frpc target, and local owner cookies and tickets', async () => {
    const owner = await fetch(`${local}/api/browser-session`, { method: 'POST', headers: { ...authorization, Origin: local } });
    expect(owner.status).toBe(200);
    const cookie = owner.headers.getSetCookie()[0].split(';')[0];
    expect((await fetch(`${local}/api/browser-session`, { headers: { Cookie: cookie } })).status).toBe(200);
    expect((await requestWithHost(`${local}/api/browser-session`, { headers: authorization })).status).toBe(404);
    expect((await publicFetch('/api/browser-session', { headers: { Cookie: cookie } })).status).toBe(401);
    expect((await publicFetch('/api/browser-session', { method: 'POST', headers: { ...authorization, Origin: publicOrigin } })).status).toBe(401);
    expect((await publicFetch('/api/realtime/tickets', { method: 'POST', headers: authorization })).status).toBe(401);
    expect((await publicFetch('/api/config', { headers: authorization })).status).toBe(401);
    expect((await publicFetch('/api/mcp/bridge', { method: 'POST', headers: authorization })).status).toBe(404);
    expect((await publicFetch('/api/preview/html')).status).toBe(200);
    const extension = await publicFetch('/api/extensions/test/assets/ui/index.html', { headers: { Origin: 'null' } });
    expect(extension.status).toBe(503);
    expect(extension.headers.get('Content-Security-Policy')).toContain('sandbox allow-scripts');
    expect((await publicFetch('/site/example/index.html')).status).toBe(404);
    expect((await publicFetch('/api/health')).status).toBe(200);
    const issued = await (await issueTicket(local, authorization)).json();
    expect(await connect(issued.payload.ticket, {})).toEqual({ code: 4401 });
  });

  it('admits an origin-bound paired browser once and revokes its authenticated HTTP and WebSocket access', async () => {
    expect(await (await publicFetch('/api/browser-session')).json()).toMatchObject({ code: 'browser_pairing_required' });
    const limitedSession = createBrowserSession({ mode: 'token', token: ownerToken }, undefined, publicOrigin);
    const limitedFingerprint = createHash('sha256').update(JSON.stringify(['token', ownerToken, publicOrigin])).digest('hex');
    getSqliteDatabase().prepare('UPDATE browser_sessions SET auth_fingerprint = ? WHERE session_id = ?')
      .run(`tunnel:${limitedFingerprint}`, limitedSession.sessionId);
    const limitedCookie = `__Host-xopc-tunnel-session=${limitedSession.token}`;
    expect((await publicFetch('/api/config', { headers: { Cookie: limitedCookie } })).status).toBe(401);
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
    expect(await (await publicFetch('/api/browser-session', { headers: { Cookie: cookie } })).json()).toMatchObject({ tunnel: true });
    const { key } = createConversation({ agentId: 'main' });
    for (const path of [
      '/api/sessions', '/api/config', '/api/extensions', '/api/sidebar/chat-list', '/api/session-runs',
      '/api/device-pairing/readiness', '/api/update/status', '/api/notifications', '/api/proactivity/following',
      '/api/endpoint-tools/compatibility', `/api/endpoint-tools/interactions/${key}`, `/api/mcp/setup/conversations/${key}`,
      `/api/composer-history?conversationId=${key}`, `/api/chat/workspace-trust?conversationId=${key}`,
    ]) {
      const response = await publicFetch(path, { headers: { Cookie: cookie } });
      expect(response.status, `${path}: ${await response.text()}`).toBe(200);
    }
    expect((await publicFetch('/api/browser-session', {
      method: 'POST', headers: { Cookie: cookie, Origin: publicOrigin },
    })).status).toBe(404);
    expect((await publicFetch('/api/config', {
      method: 'PATCH', headers: { Cookie: cookie, Origin: 'https://other.example' }, body: '{}',
    })).status).toBe(403);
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
    expect((await publicFetch('/api/config', { headers: { Cookie: cookie } })).status).toBe(401);
    expect(await connect(pending.payload.ticket, { Origin: publicOrigin, Cookie: cookie })).toEqual({ code: 4401 });
  });

  it('registers the paired browser endpoint and accepts a chat message with its turn token', async () => {
    const issued = await fetch(`${local}/api/tunnel/browser-sessions`, { method: 'POST', headers: authorization });
    const { code } = await issued.json();
    const session = await exchange(code);
    const Cookie = session.headers.getSetCookie()[0].split(';')[0];
    const headers = { Cookie, Origin: publicOrigin, 'Content-Type': 'application/json' };
    const keys = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    const principal = { principalId: randomUUID(), displayName: 'Web browser', kind: 'web' as const, platform: 'web' };
    const registration = await publicFetch('/api/endpoint-tools/principals', {
      method: 'POST', headers, body: JSON.stringify({
        ...principal, publicKey: keys.publicKey.export({ type: 'spki', format: 'der' }).toString('base64url'),
      }),
    });
    expect(registration.status, await registration.text()).toBe(201);

    const endpoint: EndpointHelloPayload = {
      ...principal, endpointId: `web:${principal.principalId}`, connectionInstanceId: randomUUID(),
      appVersion: '1.0.0', availability: 'foreground', nonce: randomUUID(), signedAt: Date.now(), signature: 'pending', tools: [],
    };
    endpoint.signature = sign('sha256', Buffer.from(endpointHelloSigningPayload(endpoint)), {
      key: keys.privateKey, dsaEncoding: 'ieee-p1363',
    }).toString('base64url');
    const ticketResponse = await issueTicket(tunnel, headers);
    const { payload } = await ticketResponse.json();
    const conversation = createConversation({ agentId: 'main' });
    const clientMessageId = randomUUID();
    const submit = vi.fn(async ({ endpointId, turnToken }: { endpointId: string; turnToken: string }) => {
      const sent = await publicFetch(`/api/sessions/${conversation.key}/inputs?view=compact`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          kind: 'append', clientMessageId, expectedTranscriptId: conversation.transcriptId, configVersion: 0, delivery: 'next',
          input: { content: 'Hello from the paired browser' }, origin: { type: 'endpoint', endpointId, token: turnToken },
        }),
      });
      expect(sent.status, await sent.clone().text()).toBe(202);
      expect(await sent.json()).toMatchObject({ payload: { receipt: { clientMessageId } } });
    });
    expect(await connect(payload.ticket, headers, endpoint, submit)).toMatchObject({
      kind: 'realtime.ready', payload: { endpoint: { endpointId: endpoint.endpointId, turnToken: expect.any(String) } },
    });
    expect(submit).toHaveBeenCalledOnce();
  });

  it('continues to accept a paired device with a valid request proof', async () => {
    const keys = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    const device = createDevice({ displayName: 'Test phone', platform: 'ios', scopes: ['gateway.status'],
      publicKeyJwk: keys.publicKey.export({ format: 'jwk' }) });
    const credential = issueDeviceTokenPair(device.id).accessToken;
    const headers = { Authorization: `Bearer ${credential}` };
    function signedGet(target: string) {
      const proof = { timestamp: Date.now(), nonce: randomBytes(24).toString('base64url'), digest: proofDigest('') };
      const message = requestProofMessage({
        gatewayId: getOrCreateGatewayIdentity().id, credential, method: 'GET', target, headers: () => undefined, proof,
      });
      const signature = sign('sha256', Buffer.from(message), { key: keys.privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64url');
      return publicFetch(target, { headers: { ...headers, 'X-Xopc-Proof': `${proof.timestamp}.${proof.nonce}.${proof.digest}.${signature}` } });
    }
    expect((await publicFetch('/api/browser-session', { headers })).status).toBe(401);
    expect((await signedGet('/api/browser-session')).status).toBe(200);
    expect((await signedGet('/api/config')).status).toBe(403);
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
