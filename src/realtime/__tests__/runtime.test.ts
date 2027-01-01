import { createServer, type Server } from 'node:http';
import { createRequire } from 'node:module';

import { afterEach, describe, expect, it, vi } from 'vitest';
import type { WebSocket as WebSocketType } from 'ws';

import { BACKGROUND_KEEPALIVE_CAPABILITY, BROWSER_PREVIEW_CAPABILITY, MOBILE_MCP_SETUP_CARD_CAPABILITY, REALTIME_BACKGROUND_HEARTBEAT_TIMEOUT_MS, REALTIME_CAPABILITIES, REALTIME_HEARTBEAT_TIMEOUT_MS, REALTIME_HELLO_TIMEOUT_MS, REALTIME_MAX_CLIENT_FRAME_BYTES, REALTIME_PROTOCOL_VERSION, parseServerRealtimeMessage } from '@xopcai/realtime-protocol';
import { EMBEDDED_BROWSER_DESCRIPTOR } from '@xopcai/browser-control-contract/embedded';
import { BrowserPreviewRuntime } from '../browser-preview.js';
import { RealtimeRuntime } from '../runtime.js';
import { endpointHelloSigningPayload, type EndpointHelloPayload } from '@xopcai/endpoint-tools-protocol';
import { generateKeyPairSync, sign } from 'node:crypto';
import { EndpointToolRuntime } from '../../endpoint-tools/runtime.js';

const { WebSocket } = createRequire(import.meta.url)('ws') as typeof import('ws');

function waitForOpen(socket: WebSocketType): Promise<void> {
  return new Promise((resolve, reject) => {
    socket.once('open', resolve);
    socket.once('error', reject);
  });
}

function collectMessages(socket: WebSocketType) {
  const queued: ReturnType<typeof parseServerRealtimeMessage>[] = [];
  const waiters: Array<(message: ReturnType<typeof parseServerRealtimeMessage>) => void> = [];
  socket.on('message', (data) => {
    const message = parseServerRealtimeMessage(JSON.parse(data.toString()));
    const waiter = waiters.shift();
    if (waiter) waiter(message);
    else queued.push(message);
  });
  return {
    next: () => {
      const message = queued.shift();
      return message
        ? Promise.resolve(message)
        : new Promise<ReturnType<typeof parseServerRealtimeMessage>>((resolve) => waiters.push(resolve));
    },
  };
}

describe('RealtimeRuntime', () => {
  let server: Server | undefined;
  let runtime: RealtimeRuntime | undefined;
  let socket: WebSocketType | undefined;

  afterEach(async () => {
    socket?.close();
    runtime?.close();
    if (server) await new Promise<void>((resolve) => server!.close(() => resolve()));
  });

  it.each(['sender', 'other-principal', 'read-only'])('filters private approval events on replay and live delivery for %s', async variant => {
    runtime = new RealtimeRuntime();
    server = createServer();
    server.on('upgrade', (request, connection, head) => { runtime!.handleUpgrade(request, connection, head); });
    await new Promise<void>(resolve => server!.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Missing test address');

    const topic = 'run:external-approval';
    const audience = { principalId: 'sender', scope: 'workspace.write' as const };
    const issued = runtime.tickets.issue('review-client', 'web', {
      principalId: 'browser-session',
      executionPrincipalId: variant === 'other-principal' ? 'other' : 'sender',
      scopes: variant === 'read-only' ? ['agents.run'] : ['agents.run', 'workspace.write'],
    });
    runtime.broker.publish(topic, 'clarify_request', { phase: 'replay' }, undefined, audience);
    runtime.broker.publish(topic, 'run.started', { phase: 'replay' });

    socket = new WebSocket(`ws://127.0.0.1:${address.port}/api/realtime/v1/ws`);
    await waitForOpen(socket);
    const messages = collectMessages(socket);
    socket.send(JSON.stringify({
      protocolVersion: REALTIME_PROTOCOL_VERSION, messageId: crypto.randomUUID(), kind: 'realtime.hello', sentAt: Date.now(),
      payload: { ticket: issued.ticket, clientId: 'review-client', clientKind: 'web', subscriptions: [{ topic, afterSeq: 0 }] },
    }));

    await expect(messages.next()).resolves.toMatchObject({ kind: 'realtime.ready' });
    await expect(messages.next()).resolves.toMatchObject({ kind: 'realtime.subscribed' });
    if (variant === 'sender') await expect(messages.next()).resolves.toMatchObject({ payload: { event: 'clarify_request', data: { phase: 'replay' } } });
    await expect(messages.next()).resolves.toMatchObject({ payload: { event: 'run.started' } });

    runtime.broker.publish(topic, 'clarify_request', { phase: 'live' }, undefined, audience);
    runtime.broker.publish(topic, 'run.completed', { phase: 'live' });
    if (variant === 'sender') await expect(messages.next()).resolves.toMatchObject({ payload: { event: 'clarify_request', data: { phase: 'live' } } });
    await expect(messages.next()).resolves.toMatchObject({ payload: { event: 'run.completed' } });
  });

  it.each(['web', 'compatible', 'non-admin', 'old-contract', 'bad-signature', 'old-endpoint-version'])('handles desktop-compatible endpoint %s without confusing protocol and auth failures', async (variant) => {
    const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const kind = variant === 'web' ? 'web' : 'electron';
    const endpointKind = variant === 'web' ? 'web' : 'desktop';
    const principal = { id: 'desktop-test', kind: endpointKind, displayName: 'Desktop', platform: 'darwin',
      publicKey: publicKey.export({ format: 'der', type: 'spki' }).toString('base64url'), createdAt: Date.now() };
    const endpoints = new EndpointToolRuntime({ auth: {
      getPrincipal: () => principal, bindEndpoint: () => true, touchPrincipal: () => {},
    } });
    const conversationId = crypto.randomUUID();
    const previews = new BrowserPreviewRuntime(() => 'active-run');
    const sendToChrome = vi.fn();
    previews.register({ source: { endpointId: 'chrome-preview-source', isCurrent: () => true }, isActive: () => true, send: sendToChrome });
    previews.setTarget({ conversationId, runId: 'active-run', endpointId: 'chrome-preview-source',
      browserSessionId: 'chrome-session', tabId: 1, origin: 'https://example.org' });
    runtime = new RealtimeRuntime(endpoints, undefined, previews);
    server = createServer();
    server.on('upgrade', (request, connection, head) => {
      if (!runtime!.handleUpgrade(request, connection, head)) connection.destroy();
    });
    await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Missing test address');
    const hello: EndpointHelloPayload = {
      principalId: principal.id, endpointId: 'desktop-instance', connectionInstanceId: crypto.randomUUID(),
      displayName: principal.displayName, kind: principal.kind, platform: principal.platform, appVersion: '1.0.0',
      availability: 'foreground', nonce: crypto.randomUUID(), signedAt: Date.now(), signature: 'pending-signature',
      tools: kind === 'web' ? [] : [JSON.parse(JSON.stringify(EMBEDDED_BROWSER_DESCRIPTOR))],
    };
    if (variant === 'old-contract') hello.tools[0]!.inputSchema = {};
    hello.signature = sign('sha256', Buffer.from(endpointHelloSigningPayload(hello)),
      { key: privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64url');
    if (variant === 'bad-signature') hello.signature = 'x'.repeat(86);
    const issued = runtime.tickets.issue('desktop-client', kind, { principalId: 'owner', principalKind: 'owner', scopes: variant === 'non-admin' ? ['agents.run'] : ['gateway.admin'] });
    socket = new WebSocket(`ws://127.0.0.1:${address.port}/api/realtime/v1/ws`);
    await waitForOpen(socket);
    const messages = collectMessages(socket);
    const closed = new Promise<{ code: number; reason: string }>((resolve) => socket!.once('close', (code, reason) => resolve({ code, reason: reason.toString() })));
    try {
      socket.send(JSON.stringify({ protocolVersion: REALTIME_PROTOCOL_VERSION, messageId: crypto.randomUUID(),
        kind: 'realtime.hello', sentAt: Date.now(), payload: {
          ticket: issued.ticket, clientId: 'desktop-client', clientKind: kind, subscriptions: [], endpoint: hello, capabilities: variant === 'old-endpoint-version' ? [] : ['endpoint.tools.v3', BROWSER_PREVIEW_CAPABILITY],
        } }));
      if (variant === 'web' || variant === 'compatible' || variant === 'non-admin') {
        await expect(messages.next()).resolves.toMatchObject({ kind: 'realtime.ready', payload: { endpoint: { endpointId: hello.endpointId } } });
        expect(runtime.canConfigureEndpoint(hello.endpointId)).toBe(variant !== 'non-admin');
        socket.send(JSON.stringify({ protocolVersion: REALTIME_PROTOCOL_VERSION, messageId: crypto.randomUUID(),
          kind: 'realtime.ping', sentAt: Date.now(), payload: { availability: 'foreground', contextAvailability: 'foreground',
            environment: { sequence: 1, timezone: 'UTC', locale: 'en' } } }));
        const pong = await messages.next();
        expect(pong).toMatchObject({ kind: 'realtime.pong' });
        if (variant === 'non-admin') expect(pong).not.toHaveProperty('payload.environmentSequence');
        else expect(pong).toHaveProperty('payload.environmentSequence', 1);
        expect(endpoints.contexts.view(hello.endpointId)?.revision).toBe(variant === 'non-admin' ? 0 : 1);
        const requestId = crypto.randomUUID();
        socket.send(JSON.stringify({ protocolVersion: REALTIME_PROTOCOL_VERSION, messageId: crypto.randomUUID(),
          kind: 'browser.preview', sentAt: Date.now(), payload: { type: 'view', requestId, conversationId } }));
        await expect(messages.next()).resolves.toMatchObject({ kind: 'browser.preview',
          payload: variant === 'non-admin' ? { type: 'closed', requestId, reason: 'unavailable' } : { type: 'waiting', requestId } });
        if (variant === 'non-admin') expect(sendToChrome).not.toHaveBeenCalled();
        else expect(sendToChrome).toHaveBeenCalledWith(expect.objectContaining({ type: 'requested', requestId, tabId: 1 }));
        socket.close(); await closed;
        expect(runtime.canConfigureEndpoint(hello.endpointId)).toBe(false);
      } else if (variant === 'old-endpoint-version') {
        await expect(closed).resolves.toEqual({ code: 4400, reason: 'CLIENT_UPDATE_REQUIRED' });
        expect(endpoints.registry.get(hello.endpointId)).toBeUndefined();
      } else {
        await expect(closed).resolves.toEqual(variant === 'old-contract'
          ? { code: 4409, reason: 'GATEWAY_PROTOCOL_INCOMPATIBLE' }
          : { code: 4401, reason: 'Realtime endpoint authentication failed' });
      }
    } finally { endpoints.close(); }
  });

  it.each(['valid', 'missing', 'wrong-ticket'])('checks browser hello device proof: %s', async variant => {
    const { mkdtempSync, rmSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const db = await import('../../storage/sqlite/connection.js');
    const { createDevice } = await import('../../storage/sqlite/device-access-repository.js');
    const { getOrCreateGatewayIdentity } = await import('../../storage/sqlite/gateway-identity-repository.js');
    const { proofDigest, requestProofMessage } = await import('../../gateway/security/device-request-proof.js');
    const dir = mkdtempSync(join(tmpdir(), 'xopc-browser-realtime-proof-'));
    db.openXopcDatabase({ path: join(dir, 'test.db') });
    try {
      const keys = generateKeyPairSync('ec', { namedCurve: 'P-256' });
      const device = createDevice({ displayName: 'Chrome', platform: 'chrome', extensionId: 'gopbfhaojnnhiheiikblejnpgmfmkmgd',
        publicKeyJwk: keys.publicKey.export({ format: 'jwk' }), scopes: ['sessions.write'] });
      runtime = new RealtimeRuntime();
      server = createServer();
      server.on('upgrade', (request, connection, head) => { runtime!.handleUpgrade(request, connection, head); });
      await new Promise<void>(resolve => server!.listen(0, '127.0.0.1', resolve));
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('Missing address');
      const issued = runtime.tickets.issue('browser-client', 'browser_extension', {
        principalId: device.id, deviceId: device.id, scopes: ['sessions.write'],
      });
      const proof = { timestamp: Date.now(), nonce: crypto.randomUUID(), digest: proofDigest('') };
      const message = requestProofMessage({ gatewayId: getOrCreateGatewayIdentity().id,
        credential: variant === 'wrong-ticket' ? 'different-ticket' : issued.ticket,
        method: 'CONNECT', target: '/api/realtime/v1/ws', headers: () => undefined, proof });
      const signature = sign('sha256', Buffer.from(message), { key: keys.privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64url');
      const connectionProof = `${proof.timestamp}.${proof.nonce}.${proof.digest}.${signature}`;
      socket = new WebSocket(`ws://127.0.0.1:${address.port}/api/realtime/v1/ws`);
      await waitForOpen(socket);
      const messages = collectMessages(socket);
      const closed = new Promise<number>(resolve => socket!.once('close', resolve));
      socket.send(JSON.stringify({ protocolVersion: REALTIME_PROTOCOL_VERSION, messageId: crypto.randomUUID(),
        kind: 'realtime.hello', sentAt: Date.now(), payload: { ticket: issued.ticket, clientId: 'browser-client',
          clientKind: 'browser_extension', subscriptions: [], ...(variant === 'missing' ? {} : { connectionProof }) } }));
      if (variant === 'valid') expect(await messages.next()).toMatchObject({ kind: 'realtime.ready' });
      else expect(await closed).toBe(4401);
    } finally {
      socket?.terminate(); runtime?.close();
      db.closeXopcDatabase(); db.resetXopcDatabaseSingletonForTest(); rmSync(dir, { recursive: true, force: true });
    }
  });

  it('negotiates the MCP card and browser preview with a paired Android endpoint without administrator authority', async () => {
    const { mkdtempSync, rmSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const db = await import('../../storage/sqlite/connection.js');
    const { createDevice } = await import('../../storage/sqlite/device-access-repository.js');
    const { getOrCreateGatewayIdentity } = await import('../../storage/sqlite/gateway-identity-repository.js');
    const { proofDigest, requestProofMessage } = await import('../../gateway/security/device-request-proof.js');
    const dir = mkdtempSync(join(tmpdir(), 'xopc-mobile-mcp-card-'));
    db.openXopcDatabase({ path: join(dir, 'test.db') });
    const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const scopes = ['sessions.write', 'sessions.read', 'agents.run'] as const;
    const device = createDevice({ displayName: 'Phone', platform: 'android', publicKeyJwk: publicKey.export({ format: 'jwk' }),
      scopes: [...scopes] });
    const principal = { id: device.id, kind: 'mobile' as const, displayName: 'Phone', platform: 'android',
      publicKey: publicKey.export({ format: 'der', type: 'spki' }).toString('base64url'), createdAt: Date.now() };
    const endpoints = new EndpointToolRuntime({ auth: { getPrincipal: () => principal, bindEndpoint: () => true, touchPrincipal: () => {} } });
    try {
      runtime = new RealtimeRuntime(endpoints, undefined, new BrowserPreviewRuntime(() => undefined));
      server = createServer();
      server.on('upgrade', (request, connection, head) => { runtime!.handleUpgrade(request, connection, head); });
      await new Promise<void>(resolve => server!.listen(0, '127.0.0.1', resolve));
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('Missing test address');
      const endpoint: EndpointHelloPayload = { principalId: device.id, endpointId: 'mobile-instance', connectionInstanceId: crypto.randomUUID(),
        displayName: 'Phone', kind: 'mobile', platform: 'android', appVersion: '1.0.0', availability: 'foreground', tools: [],
        nonce: crypto.randomUUID(), signedAt: Date.now(), signature: 'pending-signature' };
      const signValue = (value: string) => sign('sha256', Buffer.from(value), { key: privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64url');
      endpoint.signature = signValue(endpointHelloSigningPayload(endpoint));
      const { ticket } = runtime.tickets.issue(endpoint.endpointId, 'android', { principalId: device.id, deviceId: device.id, scopes: [...scopes] });
      const target = '/api/realtime/v1/ws';
      const proof = { timestamp: Date.now(), nonce: crypto.randomUUID(), digest: proofDigest('') };
      const signature = signValue(requestProofMessage({ gatewayId: getOrCreateGatewayIdentity().id,
        credential: ticket, method: 'CONNECT', target, headers: () => undefined, proof }));
      socket = new WebSocket(`ws://127.0.0.1:${address.port}${target}`);
      await waitForOpen(socket);
      const messages = collectMessages(socket);
      socket.send(JSON.stringify({ protocolVersion: REALTIME_PROTOCOL_VERSION, messageId: crypto.randomUUID(), kind: 'realtime.hello',
        sentAt: Date.now(), payload: { ticket, clientId: endpoint.endpointId, clientKind: 'android', subscriptions: [], endpoint,
          connectionProof: `${proof.timestamp}.${proof.nonce}.${proof.digest}.${signature}`,
          capabilities: ['endpoint.tools.v3', MOBILE_MCP_SETUP_CARD_CAPABILITY, BROWSER_PREVIEW_CAPABILITY] } }));
      await expect(messages.next()).resolves.toMatchObject({ kind: 'realtime.ready', payload: { endpoint: { endpointId: endpoint.endpointId } } });
      expect(endpoints.registry.get(endpoint.endpointId)?.mobileMcpSetupCard).toBe(true);
      expect(runtime.canConfigureEndpoint(endpoint.endpointId)).toBe(false);
      const requestId = crypto.randomUUID();
      socket.send(JSON.stringify({ protocolVersion: REALTIME_PROTOCOL_VERSION, messageId: crypto.randomUUID(),
        kind: 'browser.preview', sentAt: Date.now(), payload: { type: 'view', requestId, conversationId: crypto.randomUUID() } }));
      await expect(messages.next()).resolves.toMatchObject({ kind: 'browser.preview',
        payload: { type: 'closed', requestId, reason: 'unavailable' } });
    } finally {
      socket?.terminate(); runtime?.close(); endpoints.close();
      db.closeXopcDatabase(); db.resetXopcDatabaseSingletonForTest(); rmSync(dir, { recursive: true, force: true });
    }
  });

  it('authenticates with a one-time ticket and resumes a topic from a cursor', async () => {
    runtime = new RealtimeRuntime();
    server = createServer();
    server.on('upgrade', (request, connection, head) => {
      if (!runtime!.handleUpgrade(request, connection, head)) connection.destroy();
    });
    await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Missing test server address');

    runtime.broker.publish('run:r1', 'run.start', {});
    const issued = runtime.tickets.issue('client-1', 'web', {
      principalId: 'owner',
      scopes: ['gateway.admin'],
    });
    socket = new WebSocket(`ws://127.0.0.1:${address.port}/api/realtime/v1/ws`);
    await waitForOpen(socket);
    const messages = collectMessages(socket);
    socket.send(JSON.stringify({
      protocolVersion: REALTIME_PROTOCOL_VERSION,
      messageId: crypto.randomUUID(),
      kind: 'realtime.hello',
      sentAt: Date.now(),
      payload: {
        ticket: issued.ticket,
        clientId: 'client-1',
        clientKind: 'web',
        subscriptions: [{ topic: 'run:r1', afterSeq: 0 }],
      },
    }));

    const ready = await messages.next();
    expect(ready).toMatchObject({ kind: 'realtime.ready' });
    expect(ready.payload).not.toHaveProperty('negotiatedCapabilities');
    await expect(messages.next()).resolves.toMatchObject({
      kind: 'realtime.subscribed',
      payload: { topic: 'run:r1', cursor: 0 },
    });
    await expect(messages.next()).resolves.toMatchObject({
      kind: 'realtime.event',
      payload: { topic: 'run:r1', seq: 1, event: 'run.start' },
    });

    const live = messages.next();
    runtime.broker.publish('run:r1', 'assistant.delta', { delta: 'hello' });
    await expect(live).resolves.toMatchObject({
      kind: 'realtime.event',
      payload: { seq: 2, event: 'assistant.delta', data: { delta: 'hello' } },
    });
  });

  it.each([true, false])('delivers live reactions only to sessions readers (%s) and recovers old reactions through history', async canRead => {
    runtime = new RealtimeRuntime();
    server = createServer();
    server.on('upgrade', (request, connection, head) => runtime!.handleUpgrade(request, connection, head));
    await new Promise<void>(resolve => server!.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Missing test address');
    runtime.broker.publish('sessions', 'session.agent-reaction', { emoji: '👋' });
    runtime.broker.publish('sessions', 'run.started', {});
    const issued = runtime.tickets.issue('reaction-reader', 'web', { principalId: 'reader', scopes: canRead ? ['sessions.read'] : ['workspace.read'] });
    socket = new WebSocket(`ws://127.0.0.1:${address.port}/api/realtime/v1/ws`);
    await waitForOpen(socket);
    const messages = collectMessages(socket);
    socket.send(JSON.stringify({ protocolVersion: REALTIME_PROTOCOL_VERSION, messageId: crypto.randomUUID(),
      kind: 'realtime.hello', sentAt: Date.now(), payload: { ticket: issued.ticket, clientId: 'reaction-reader', clientKind: 'web',
        subscriptions: [{ topic: 'sessions', afterSeq: 0 }] } }));
    await expect(messages.next()).resolves.toMatchObject({ kind: 'realtime.ready' });
    if (!canRead) {
      await expect(messages.next()).resolves.toMatchObject({ kind: 'realtime.error', payload: { code: 'FORBIDDEN_TOPIC' } });
      return;
    }
    await expect(messages.next()).resolves.toMatchObject({ kind: 'realtime.subscribed' });
    await expect(messages.next()).resolves.toMatchObject({ kind: 'realtime.event', payload: { event: 'run.started' } });
    runtime.broker.publish('sessions', 'session.agent-reaction', { emoji: '🎉' });
    await expect(messages.next()).resolves.toMatchObject({ kind: 'realtime.event', payload: { event: 'session.agent-reaction', data: { emoji: '🎉' } } });
  });

  it('delivers a large desktop replay and concurrent live event over loopback without disconnecting', async () => {
    runtime = new RealtimeRuntime();
    server = createServer();
    server.on('upgrade', (request, connection, head) => runtime!.handleUpgrade(request, connection, head));
    await new Promise<void>(resolve => server!.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Missing address');
    for (let i = 0; i < 100; i++) {
      runtime.broker.publish('run:burst', 'assistant_delta', { delta: 'x'.repeat(64 * 1024) });
    }
    const issued = runtime.tickets.issue('desktop-burst', 'electron', { principalId: 'owner', scopes: ['gateway.admin'] });
    socket = new WebSocket(`ws://127.0.0.1:${address.port}/api/realtime/v1/ws`);
    await waitForOpen(socket);
    const messages = collectMessages(socket);
    const onClose = vi.fn();
    socket.on('close', onClose);
    socket.send(JSON.stringify({
      protocolVersion: REALTIME_PROTOCOL_VERSION, messageId: crypto.randomUUID(), kind: 'realtime.hello', sentAt: Date.now(),
      payload: { ticket: issued.ticket, clientId: 'desktop-burst', clientKind: 'electron',
        subscriptions: [{ topic: 'run:burst', afterSeq: 0 }] },
    }));
    expect(await messages.next()).toMatchObject({ kind: 'realtime.ready' });
    expect(await messages.next()).toMatchObject({ kind: 'realtime.subscribed' });
    runtime.broker.publish('run:burst', 'run_end', { status: 'completed' });
    for (let seq = 1; seq <= 101; seq++) {
      expect(await messages.next()).toMatchObject({ kind: 'realtime.event', payload: { topic: 'run:burst', seq } });
    }
    expect(onClose).not.toHaveBeenCalled();
  });

  it('applies compact filtering to replay and live events on the existing socket topic', async () => {
    runtime = new RealtimeRuntime();
    server = createServer();
    server.on('upgrade', (request, connection, head) => runtime!.handleUpgrade(request, connection, head));
    await new Promise<void>(resolve => server!.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Missing address');
    runtime.broker.publish('run:compact', 'thinking_delta', { type: 'thinking_delta', payload: { delta: 'private' } });
    runtime.broker.publish('run:compact', 'assistant_delta', { type: 'assistant_delta', payload: { delta: 'answer', offset: 0 } });
    const issued = runtime.tickets.issue('compact-client', 'ios', { principalId: 'owner', scopes: ['gateway.admin'] });
    socket = new WebSocket(`ws://127.0.0.1:${address.port}/api/realtime/v1/ws`);
    await waitForOpen(socket);
    const messages = collectMessages(socket);
    socket.send(JSON.stringify({
      protocolVersion: REALTIME_PROTOCOL_VERSION, messageId: crypto.randomUUID(), kind: 'realtime.hello', sentAt: Date.now(),
      payload: { ticket: issued.ticket, clientId: 'compact-client', clientKind: 'ios',
        subscriptions: [{ topic: 'run:compact', afterSeq: 0, view: 'compact' }] },
    }));
    await expect(messages.next()).resolves.toMatchObject({ kind: 'realtime.ready' });
    await expect(messages.next()).resolves.toMatchObject({ kind: 'realtime.subscribed' });
    await expect(messages.next()).resolves.toMatchObject({ kind: 'realtime.event', payload: { seq: 2, event: 'assistant_delta' } });
    runtime.broker.publish('run:compact', 'tool_update', { type: 'tool_update', payload: { textDelta: 'private' } });
    runtime.broker.publish('run:compact', 'run_end', { type: 'run_end', payload: { status: 'success' } });
    await expect(messages.next()).resolves.toMatchObject({ kind: 'realtime.event', payload: { seq: 4, event: 'run_end' } });
  });

  it('restricts resource topics to their domain scopes', async () => {
    runtime = new RealtimeRuntime();
    server = createServer();
    server.on('upgrade', (request, connection, head) => runtime!.handleUpgrade(request, connection, head));
    await new Promise<void>(resolve => server!.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Missing test address');
    const issued = runtime.tickets.issue('notes-client', 'web', { principalId: 'reader', scopes: ['workspace.read'] });
    socket = new WebSocket(`ws://127.0.0.1:${address.port}/api/realtime/v1/ws`);
    await waitForOpen(socket);
    const messages = collectMessages(socket);
    socket.send(JSON.stringify({
      protocolVersion: REALTIME_PROTOCOL_VERSION, messageId: crypto.randomUUID(), kind: 'realtime.hello', sentAt: Date.now(),
      payload: { ticket: issued.ticket, clientId: 'notes-client', clientKind: 'web',
        subscriptions: [{ topic: 'resources:notes' }, { topic: 'resources:projects' }, { topic: 'resources:tasks' }] },
    }));
    await expect(messages.next()).resolves.toMatchObject({ kind: 'realtime.ready' });
    await expect(messages.next()).resolves.toMatchObject({ kind: 'realtime.error', payload: { code: 'FORBIDDEN_TOPIC' } });
    await expect(messages.next()).resolves.toMatchObject({ kind: 'realtime.subscribed', payload: { topic: 'resources:notes' } });
    await expect(messages.next()).resolves.toMatchObject({ kind: 'realtime.subscribed', payload: { topic: 'resources:projects' } });
    runtime.broker.publish('resources:projects', 'resource.changed', { id: 'visible-project' });
    await expect(messages.next()).resolves.toMatchObject({ kind: 'realtime.event', payload: { topic: 'resources:projects', data: { id: 'visible-project' } } });
    runtime.broker.publish('resources:tasks', 'resource.changed', { id: 'secret' });
    runtime.broker.publish('resources:notes', 'resource.changed', { id: 'visible' });
    await expect(messages.next()).resolves.toMatchObject({ kind: 'realtime.event', payload: { topic: 'resources:notes', data: { id: 'visible' } } });
  });

  it('negotiates only server-supported capabilities when the client opts in', async () => {
    runtime = new RealtimeRuntime();
    server = createServer();
    server.on('upgrade', (request, connection, head) => runtime!.handleUpgrade(request, connection, head));
    await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Missing test server address');
    const issued = runtime.tickets.issue('capable-client', 'web', { principalId: 'owner', scopes: ['gateway.admin'] });
    socket = new WebSocket(`ws://127.0.0.1:${address.port}/api/realtime/v1/ws`);
    await waitForOpen(socket);
    const messages = collectMessages(socket);
    socket.send(JSON.stringify({
      protocolVersion: REALTIME_PROTOCOL_VERSION,
      messageId: crypto.randomUUID(),
      kind: 'realtime.hello',
      sentAt: Date.now(),
      payload: {
        ticket: issued.ticket,
        clientId: 'capable-client',
        clientKind: 'web',
        subscriptions: [],
        capabilities: [...REALTIME_CAPABILITIES, 'future.capability'],
      },
    }));

    await expect(messages.next()).resolves.toMatchObject({
      kind: 'realtime.ready',
      payload: { negotiatedCapabilities: REALTIME_CAPABILITIES },
    });
  });

  it.each(['socket error', 'authentication exception', 'heartbeat exception'])(
    'isolates %s to its connection and accepts a new connection', async (failure) => {
      let failAuth = failure === 'authentication exception';
      const checks = vi.fn(() => {
        if (failAuth) throw new Error('database is locked');
        return true;
      });
      const intervals: Array<() => void> = [];
      const originalInterval = globalThis.setInterval;
      const intervalSpy = vi.spyOn(globalThis, 'setInterval').mockImplementation(((fn: () => void, ms: number) => {
        intervals.push(fn);
        return originalInterval(fn, ms);
      }) as typeof setInterval);
      try {
        runtime = new RealtimeRuntime(undefined, checks);
        server = createServer();
        server.on('upgrade', (request, connection, head) => runtime!.handleUpgrade(request, connection, head));
        await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
        const address = server.address();
        if (!address || typeof address === 'string') throw new Error('Missing address');
        const url = `ws://127.0.0.1:${address.port}/api/realtime/v1/ws`;
        const hello = () => ({
          protocolVersion: REALTIME_PROTOCOL_VERSION, messageId: crypto.randomUUID(),
          kind: 'realtime.hello', sentAt: Date.now(), payload: {
            ticket: runtime!.tickets.issue('client', 'web', { principalId: 'owner', scopes: ['gateway.admin'] }).ticket,
            clientId: 'client', clientKind: 'web', subscriptions: [],
          },
        });
        socket = new WebSocket(url);
        await waitForOpen(socket);
        const closed = new Promise<void>((resolve) => socket!.once('close', () => resolve()));
        if (failure === 'socket error') {
          socket.send('x'.repeat(REALTIME_MAX_CLIENT_FRAME_BYTES + 1));
        } else {
          const messages = collectMessages(socket);
          socket.send(JSON.stringify(hello()));
          if (failure === 'heartbeat exception') {
            await expect(messages.next()).resolves.toMatchObject({ kind: 'realtime.ready' });
            failAuth = true;
            expect(() => intervals[0]!()).not.toThrow();
          }
        }
        await closed;
        failAuth = false;
        socket = new WebSocket(url);
        await waitForOpen(socket);
        const messages = collectMessages(socket);
        socket.send(JSON.stringify(hello()));
        await expect(messages.next()).resolves.toMatchObject({ kind: 'realtime.ready' });
      } finally {
        intervalSpy.mockRestore();
      }
    },
  );

  it('closes a stalled hello with a retryable timeout instead of an authentication failure', async () => {
    runtime = new RealtimeRuntime();
    server = createServer();
    server.on('upgrade', (request, connection, head) => runtime!.handleUpgrade(request, connection, head));
    await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Missing address');
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      socket = new WebSocket(`ws://127.0.0.1:${address.port}/api/realtime/v1/ws`);
      await waitForOpen(socket);
      const closed = new Promise<number>((resolve) => socket!.once('close', resolve));
      vi.advanceTimersByTime(REALTIME_HELLO_TIMEOUT_MS);
      await expect(closed).resolves.toBe(4408);
    } finally {
      vi.useRealTimers();
    }
  });

  it('extends heartbeat timeout when background keepalive capability is negotiated and client is backgrounded', async () => {
    const intervals: Array<() => void> = [];
    const originalInterval = globalThis.setInterval;
    const intervalSpy = vi.spyOn(globalThis, 'setInterval').mockImplementation(((fn: () => void, ms: number) => {
      intervals.push(fn);
      return originalInterval(fn, ms);
    }) as typeof setInterval);
    let now = Date.now();
    const nowSpy = vi.spyOn(Date, 'now').mockImplementation(() => now);
    try {
      runtime = new RealtimeRuntime();
      server = createServer();
      server.on('upgrade', (request, connection, head) => runtime!.handleUpgrade(request, connection, head));
      await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('Missing address');
      const ticket = runtime.tickets.issue('mobile-client', 'ios', { principalId: 'owner', scopes: ['sessions.read'] }).ticket;
      socket = new WebSocket(`ws://127.0.0.1:${address.port}/api/realtime/v1/ws`);
      await waitForOpen(socket);
      const messages = collectMessages(socket);
      const closed = new Promise<{ code: number; reason: string }>((resolve) =>
        socket!.once('close', (code, reason) => resolve({ code, reason: reason.toString() })));
      socket.send(JSON.stringify({
        protocolVersion: REALTIME_PROTOCOL_VERSION,
        messageId: crypto.randomUUID(),
        kind: 'realtime.hello',
        sentAt: now,
        payload: {
          ticket,
          clientId: 'mobile-client',
          clientKind: 'ios',
          subscriptions: [],
          capabilities: [BACKGROUND_KEEPALIVE_CAPABILITY],
        },
      }));
      await expect(messages.next()).resolves.toMatchObject({
        kind: 'realtime.ready',
        payload: {
          heartbeatTimeoutMs: REALTIME_HEARTBEAT_TIMEOUT_MS,
          backgroundHeartbeatTimeoutMs: REALTIME_BACKGROUND_HEARTBEAT_TIMEOUT_MS,
          negotiatedCapabilities: [BACKGROUND_KEEPALIVE_CAPABILITY],
        },
      });
      socket.send(JSON.stringify({
        protocolVersion: REALTIME_PROTOCOL_VERSION,
        messageId: crypto.randomUUID(),
        kind: 'realtime.ping',
        sentAt: now,
        payload: { availability: 'background' },
      }));
      await expect(messages.next()).resolves.toMatchObject({ kind: 'realtime.pong' });
      now += REALTIME_HEARTBEAT_TIMEOUT_MS + 15_000;
      intervals[0]!();
      expect(socket.readyState).toBe(WebSocket.OPEN);
      now += REALTIME_BACKGROUND_HEARTBEAT_TIMEOUT_MS;
      intervals[0]!();
      await expect(closed).resolves.toEqual({ code: 4408, reason: 'Realtime heartbeat timeout' });
    } finally {
      nowSpy.mockRestore();
      intervalSpy.mockRestore();
    }
  });

  it('bypasses tool_update/command_output_delta to ToolOutputHub, enforces scope, negotiates perMessageDeflate, and preserves monotonic seq on re-subscribe', async () => {
    runtime = new RealtimeRuntime();
    server = createServer();
    server.on('upgrade', (request, connection, head) => runtime!.handleUpgrade(request, connection, head));
    await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Missing address');

    const deniedTicket = runtime.tickets.issue('no-scope', 'web', {
      principalId: 'guest',
      scopes: ['gateway.status'],
    }).ticket;
    const deniedSocket = new WebSocket(`ws://127.0.0.1:${address.port}/api/realtime/v1/ws`);
    await waitForOpen(deniedSocket);
    const deniedMessages = collectMessages(deniedSocket);
    deniedSocket.send(JSON.stringify({
      protocolVersion: REALTIME_PROTOCOL_VERSION,
      messageId: crypto.randomUUID(),
      kind: 'realtime.hello',
      sentAt: Date.now(),
      payload: {
        ticket: deniedTicket,
        clientId: 'no-scope',
        clientKind: 'web',
        subscriptions: [{ topic: 'tool-output:run-bypass:tc-1' }],
      },
    }));
    await expect(deniedMessages.next()).resolves.toMatchObject({ kind: 'realtime.ready' });
    await expect(deniedMessages.next()).resolves.toMatchObject({
      kind: 'realtime.error',
      payload: { code: 'FORBIDDEN_TOPIC' },
    });
    deniedSocket.close();

    const issued = runtime.tickets.issue('web-client', 'web', {
      principalId: 'owner',
      scopes: ['agents.run', 'sessions.read'],
    });
    socket = new WebSocket(`ws://127.0.0.1:${address.port}/api/realtime/v1/ws`, { perMessageDeflate: true });
    await waitForOpen(socket);
    expect(socket.extensions).toContain('permessage-deflate');
    const messages = collectMessages(socket);

    const runFrames: Array<{ event: string; seq: number }> = [];
    runtime.broker.subscribe('run:run-bypass', 0, (ev) => {
      runFrames.push({ event: ev.payload.event, seq: ev.payload.seq });
    });

    socket.send(JSON.stringify({
      protocolVersion: REALTIME_PROTOCOL_VERSION,
      messageId: crypto.randomUUID(),
      kind: 'realtime.hello',
      sentAt: Date.now(),
      payload: {
        ticket: issued.ticket,
        clientId: 'web-client',
        clientKind: 'web',
        subscriptions: [{ topic: 'run:run-bypass', afterSeq: 0 }],
      },
    }));
    await expect(messages.next()).resolves.toMatchObject({ kind: 'realtime.ready' });
    await expect(messages.next()).resolves.toMatchObject({ kind: 'realtime.subscribed', payload: { topic: 'run:run-bypass' } });

    // Publish exec_command tool_update + command_output_delta: both bypass run:run-bypass and deduplicate.
    runtime.broker.publish('run:run-bypass', 'tool_start', {
      type: 'tool_start',
      runId: 'run-bypass',
      payload: { toolCallId: 'tc-1', toolName: 'exec_command' },
    });
    runtime.broker.publish('run:run-bypass', 'tool_update', {
      type: 'tool_update',
      runId: 'run-bypass',
      payload: {
        toolCallId: 'tc-1',
        toolName: 'exec_command',
        textDelta: 'line-1\n',
        details: { kind: 'command_output_delta', stream: 'stdout', delta: 'line-1\n' },
      },
    });
    runtime.broker.publish('run:run-bypass', 'command_output_delta', {
      type: 'command_output_delta',
      runId: 'run-bypass',
      payload: { toolCallId: 'tc-1', stream: 'stdout', delta: 'line-1\n' },
    });
    runtime.broker.publish('run:run-bypass', 'tool_end', {
      type: 'tool_end',
      runId: 'run-bypass',
      payload: {
        toolCallId: 'tc-1',
        toolName: 'exec_command',
        status: 'success',
        result: { text: 'line-1\nline-2\n' },
      },
    });

    // Only tool_start (seq 1) and tool_end (seq 2) crossed run:run-bypass!
    await expect(messages.next()).resolves.toMatchObject({
      kind: 'realtime.event',
      payload: { topic: 'run:run-bypass', seq: 1, event: 'tool_start' },
    });
    await expect(messages.next()).resolves.toMatchObject({
      kind: 'realtime.event',
      payload: { topic: 'run:run-bypass', seq: 2, event: 'tool_end' },
    });
    expect(runFrames).toEqual([
      { event: 'tool_start', seq: 1 },
      { event: 'tool_end', seq: 2 },
    ]);

    // Subscribe -> unsubscribe -> re-subscribe to a live tool-output topic and verify monotonic seq.
    runtime.broker.publish('run:run-bypass', 'tool_update', {
      type: 'tool_update',
      runId: 'run-bypass',
      payload: { toolCallId: 'tc-live', toolName: 'mcp_tool', textDelta: 'chunk-A\n' },
    });

    socket.send(JSON.stringify({
      protocolVersion: REALTIME_PROTOCOL_VERSION,
      messageId: crypto.randomUUID(),
      kind: 'realtime.subscribe',
      sentAt: Date.now(),
      payload: { subscriptions: [{ topic: 'tool-output:run-bypass:tc-live' }] },
    }));
    await expect(messages.next()).resolves.toMatchObject({
      kind: 'realtime.subscribed',
      payload: { topic: 'tool-output:run-bypass:tc-live', cursor: 0 },
    });
    await expect(messages.next()).resolves.toMatchObject({
      kind: 'realtime.event',
      payload: {
        topic: 'tool-output:run-bypass:tc-live',
        seq: 1,
        event: 'tool_output_frame',
        data: { kind: 'replace', text: 'chunk-A\n', running: true },
      },
    });

    socket.send(JSON.stringify({
      protocolVersion: REALTIME_PROTOCOL_VERSION,
      messageId: crypto.randomUUID(),
      kind: 'realtime.unsubscribe',
      sentAt: Date.now(),
      payload: { topics: ['tool-output:run-bypass:tc-live'] },
    }));

    runtime.broker.publish('run:run-bypass', 'tool_update', {
      type: 'tool_update',
      runId: 'run-bypass',
      payload: { toolCallId: 'tc-live', toolName: 'mcp_tool', textDelta: 'chunk-B\n' },
    });

    socket.send(JSON.stringify({
      protocolVersion: REALTIME_PROTOCOL_VERSION,
      messageId: crypto.randomUUID(),
      kind: 'realtime.subscribe',
      sentAt: Date.now(),
      payload: { subscriptions: [{ topic: 'tool-output:run-bypass:tc-live' }] },
    }));
    await expect(messages.next()).resolves.toMatchObject({
      kind: 'realtime.subscribed',
      payload: { topic: 'tool-output:run-bypass:tc-live', cursor: 0 },
    });
    await expect(messages.next()).resolves.toMatchObject({
      kind: 'realtime.event',
      payload: {
        topic: 'tool-output:run-bypass:tc-live',
        seq: 1,
        event: 'tool_output_frame',
        data: { kind: 'replace', text: 'chunk-A\nchunk-B\n', running: true },
      },
    });
  });

  it('scopes toolOutputSequences per connection without cross-client interleaving', async () => {
    runtime = new RealtimeRuntime();
    server = createServer();
    server.on('upgrade', (request, connection, head) => {
      if (!runtime!.handleUpgrade(request, connection, head)) connection.destroy();
    });
    await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Missing test address');

    const topic = 'tool-output:run-isolated:tc-1';
    const ticketA = runtime.tickets.issue('client-a', 'web', { principalId: 'owner', scopes: ['sessions.read'] });
    const ticketB = runtime.tickets.issue('client-b', 'web', { principalId: 'owner', scopes: ['sessions.read'] });

    const wsA = new WebSocket(`ws://127.0.0.1:${address.port}/api/realtime/v1/ws`);
    const wsB = new WebSocket(`ws://127.0.0.1:${address.port}/api/realtime/v1/ws`);
    await Promise.all([waitForOpen(wsA), waitForOpen(wsB)]);
    const msgA = collectMessages(wsA);
    const msgB = collectMessages(wsB);

    wsA.send(JSON.stringify({
      protocolVersion: REALTIME_PROTOCOL_VERSION,
      messageId: crypto.randomUUID(),
      kind: 'realtime.hello',
      sentAt: Date.now(),
      payload: { ticket: ticketA.ticket, clientId: 'client-a', clientKind: 'web', subscriptions: [{ topic }] },
    }));
    wsB.send(JSON.stringify({
      protocolVersion: REALTIME_PROTOCOL_VERSION,
      messageId: crypto.randomUUID(),
      kind: 'realtime.hello',
      sentAt: Date.now(),
      payload: { ticket: ticketB.ticket, clientId: 'client-b', clientKind: 'web', subscriptions: [{ topic }] },
    }));

    await expect(msgA.next()).resolves.toMatchObject({ kind: 'realtime.ready' });
    await expect(msgA.next()).resolves.toMatchObject({ kind: 'realtime.subscribed', payload: { topic, cursor: 0 } });
    await expect(msgA.next()).resolves.toMatchObject({ kind: 'realtime.event', payload: { topic, seq: 1 } });

    await expect(msgB.next()).resolves.toMatchObject({ kind: 'realtime.ready' });
    await expect(msgB.next()).resolves.toMatchObject({ kind: 'realtime.subscribed', payload: { topic, cursor: 0 } });
    await expect(msgB.next()).resolves.toMatchObject({ kind: 'realtime.event', payload: { topic, seq: 1 } });

    runtime.toolOutputHub.finish({ runId: 'run-isolated', toolCallId: 'tc-1', finalOutput: 'done' });
    await expect(msgA.next()).resolves.toMatchObject({ kind: 'realtime.event', payload: { topic, seq: 2 } });
    await expect(msgB.next()).resolves.toMatchObject({ kind: 'realtime.event', payload: { topic, seq: 2 } });

    wsA.close();
    wsB.close();
  });

  it('enqueues realtime.gap on critical priority for both missing topics and leading broker replay gaps while keeping replay events cancellable', async () => {
    runtime = new RealtimeRuntime();
    server = createServer();
    server.on('upgrade', (request, connection, head) => {
      if (!runtime!.handleUpgrade(request, connection, head)) connection.destroy();
    });
    await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Missing test address');

    // Heavy replay backlog in writer.normal (> 512 KiB soft buffer so critical frames overtake normal replay).
    for (let i = 0; i < 60; i++) {
      runtime.broker.publish('run:heavy-backlog', 'assistant_delta', { delta: 'x'.repeat(32 * 1024) });
    }
    // Topic with evicted early events (replayCapacity = 200 for session:*) -> leading realtime.gap + replay events.
    for (let i = 0; i < 205; i++) {
      runtime.broker.publish('session:gap-leading', 'session.updated', { i });
    }
    // Topic with currentSeq = 5 for afterSeq > currentSeq leading realtime.gap test.
    for (let i = 0; i < 5; i++) {
      runtime.broker.publish('run:ahead-gap', 'run.delta', { i });
    }

    const issued = runtime.tickets.issue('critical-gap-client', 'web', {
      principalId: 'owner',
      scopes: ['gateway.admin'],
    });
    socket = new WebSocket(`ws://127.0.0.1:${address.port}/api/realtime/v1/ws`);
    await waitForOpen(socket);

    const observed: Array<ReturnType<typeof parseServerRealtimeMessage>> = [];
    let resolveDone!: () => void;
    const done = new Promise<void>((resolve) => { resolveDone = resolve; });
    socket.on('message', (data) => {
      const msg = parseServerRealtimeMessage(JSON.parse(data.toString()));
      observed.push(msg);
      if (msg.kind === 'realtime.event' && msg.payload.topic === 'run:heavy-backlog' && msg.payload.seq === 60) {
        resolveDone();
      }
    });

    // 1. Start heavy backlog on writer.normal alongside !hasTopic run:missing-critical,
    //    plus immediate subscribe+unsubscribe for session:gap-leading and run:ahead-gap.
    socket.send(JSON.stringify({
      protocolVersion: REALTIME_PROTOCOL_VERSION,
      messageId: crypto.randomUUID(),
      kind: 'realtime.hello',
      sentAt: Date.now(),
      payload: {
        ticket: issued.ticket,
        clientId: 'critical-gap-client',
        clientKind: 'web',
        subscriptions: [
          { topic: 'run:heavy-backlog', afterSeq: 0 },
          { topic: 'run:missing-critical', afterSeq: 0 },
        ],
      },
    }));

    // 2. hasTopic with leading gap + immediate unsubscribe: subscribed + leading realtime.gap arrive on critical,
    //    while normal replay events are queued behind heavy-backlog and cancelled by unsubscribe.
    socket.send(JSON.stringify({
      protocolVersion: REALTIME_PROTOCOL_VERSION,
      messageId: crypto.randomUUID(),
      kind: 'realtime.subscribe',
      sentAt: Date.now(),
      payload: { subscriptions: [{ topic: 'session:gap-leading', afterSeq: 0 }] },
    }));
    socket.send(JSON.stringify({
      protocolVersion: REALTIME_PROTOCOL_VERSION,
      messageId: crypto.randomUUID(),
      kind: 'realtime.unsubscribe',
      sentAt: Date.now(),
      payload: { topics: ['session:gap-leading'] },
    }));

    // 3. hasTopic with afterSeq > currentSeq + immediate unsubscribe: both subscribed(0) and gap(100, 1) arrive.
    socket.send(JSON.stringify({
      protocolVersion: REALTIME_PROTOCOL_VERSION,
      messageId: crypto.randomUUID(),
      kind: 'realtime.subscribe',
      sentAt: Date.now(),
      payload: { subscriptions: [{ topic: 'run:ahead-gap', afterSeq: 100 }] },
    }));
    socket.send(JSON.stringify({
      protocolVersion: REALTIME_PROTOCOL_VERSION,
      messageId: crypto.randomUUID(),
      kind: 'realtime.unsubscribe',
      sentAt: Date.now(),
      payload: { topics: ['run:ahead-gap'] },
    }));

    await vi.waitFor(() =>
      expect(observed.some((m) => m.kind === 'realtime.gap' && m.payload.topic === 'run:missing-critical')).toBe(true),
    );
    socket.send(JSON.stringify({
      protocolVersion: REALTIME_PROTOCOL_VERSION,
      messageId: crypto.randomUUID(),
      kind: 'realtime.unsubscribe',
      sentAt: Date.now(),
      payload: { topics: ['run:missing-critical'] },
    }));
    runtime.broker.publish('run:missing-critical', 'run.delta', { i: 1 });
    socket.send(JSON.stringify({
      protocolVersion: REALTIME_PROTOCOL_VERSION,
      messageId: crypto.randomUUID(),
      kind: 'realtime.subscribe',
      sentAt: Date.now(),
      payload: { subscriptions: [{ topic: 'run:missing-critical', afterSeq: 0 }] },
    }));

    await done;
    await vi.waitFor(() => {
      expect(observed.some((m) => m.kind === 'realtime.subscribed' && m.payload.topic === 'run:missing-critical')).toBe(true);
      expect(observed.some((m) => m.kind === 'realtime.gap' && m.payload.topic === 'run:ahead-gap')).toBe(true);
    });

    const missingGapIdx = observed.findIndex(
      (m) => m.kind === 'realtime.gap' && m.payload.topic === 'run:missing-critical',
    );
    const missingSubIdx = observed.findIndex(
      (m) => m.kind === 'realtime.subscribed' && m.payload.topic === 'run:missing-critical',
    );
    const heavyLastIdx = observed.findIndex(
      (m) => m.kind === 'realtime.event' && m.payload.topic === 'run:heavy-backlog' && m.payload.seq === 60,
    );
    expect(missingGapIdx).toBeGreaterThan(-1);
    expect(missingSubIdx).toBeGreaterThan(missingGapIdx);
    expect(missingGapIdx).toBeLessThan(heavyLastIdx);

    const sessionSubIdx = observed.findIndex(
      (m) => m.kind === 'realtime.subscribed' && m.payload.topic === 'session:gap-leading',
    );
    const sessionGapIdx = observed.findIndex(
      (m) => m.kind === 'realtime.gap' && m.payload.topic === 'session:gap-leading',
    );
    const sessionEvents = observed.filter(
      (m) => m.kind === 'realtime.event' && m.payload.topic === 'session:gap-leading',
    );
    expect(sessionSubIdx).toBeGreaterThan(-1);
    expect(sessionGapIdx).toBeGreaterThan(sessionSubIdx);
    expect(sessionGapIdx).toBeLessThan(heavyLastIdx);
    expect(sessionEvents.length).toBeLessThan(200);

    const aheadSubIdx = observed.findIndex(
      (m) => m.kind === 'realtime.subscribed' && m.payload.topic === 'run:ahead-gap',
    );
    const aheadGapIdx = observed.findIndex(
      (m) => m.kind === 'realtime.gap' && m.payload.topic === 'run:ahead-gap',
    );
    expect(aheadSubIdx).toBeGreaterThan(-1);
    expect(aheadGapIdx).toBeGreaterThan(aheadSubIdx);
    expect(observed[aheadGapIdx]).toMatchObject({
      kind: 'realtime.gap',
      payload: { topic: 'run:ahead-gap', requestedSeq: 100, earliestSeq: 1, recoverable: false },
    });
  });

  it('authenticates direct ticketless upgrades, reports serverTime, and dispatches realtime commands with scope checks', async () => {
    const commandCalls: Array<{ commandId: string; command: string; payload: Record<string, unknown> }> = [];
    runtime = new RealtimeRuntime(undefined, () => true, undefined, undefined, {
      directAuth: ({ token, clientId, clientKind }) => {
        if (token !== 'direct-owner-secret') return undefined;
        return {
          clientId,
          clientKind,
          principalId: 'owner',
          principalKind: 'owner',
          executionPrincipalId: 'owner',
          scopes: ['sessions.read', 'agents.run'],
          expiresAt: Date.now() + 60_000,
        };
      },
      commandHandler: async (_ctx, input) => {
        commandCalls.push(input);
        return { ok: true, result: { handled: input.command } };
      },
    });
    server = createServer();
    server.on('upgrade', (request, connection, head) => { runtime!.handleUpgrade(request, connection, head); });
    await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Missing test address');

    socket = new WebSocket(`ws://127.0.0.1:${address.port}/api/realtime/v1/ws`, {
      headers: { Authorization: 'Bearer direct-owner-secret' },
    });
    await waitForOpen(socket);
    const messages = collectMessages(socket);
    socket.send(JSON.stringify({
      protocolVersion: REALTIME_PROTOCOL_VERSION,
      messageId: crypto.randomUUID(),
      kind: 'realtime.hello',
      sentAt: Date.now(),
      payload: {
        clientId: 'ios:direct-1',
        clientKind: 'ios',
        subscriptions: [{ topic: 'sessions', afterSeq: 0, view: 'compact' }],
        capabilities: ['realtime.direct-auth.v1', 'realtime.chat-commands.v1'],
      },
    }));

    const ready = await messages.next();
    expect(ready).toMatchObject({
      kind: 'realtime.ready',
      payload: { authMode: 'direct', negotiatedCapabilities: ['realtime.direct-auth.v1', 'realtime.chat-commands.v1'] },
    });
    if (ready.kind === 'realtime.ready') {
      expect(typeof ready.payload.serverTime).toBe('number');
    }
    await expect(messages.next()).resolves.toMatchObject({ kind: 'realtime.subscribed', payload: { topic: 'sessions' } });

    // Authorized command succeeds
    socket.send(JSON.stringify({
      protocolVersion: REALTIME_PROTOCOL_VERSION,
      messageId: crypto.randomUUID(),
      kind: 'realtime.command',
      sentAt: Date.now(),
      payload: { commandId: 'abort-1', command: 'chat.abort', payload: { runId: 'run-42' } },
    }));
    await expect(messages.next()).resolves.toMatchObject({
      kind: 'realtime.command.ack',
      payload: { commandId: 'abort-1', ok: true, result: { handled: 'chat.abort' } },
    });
    expect(commandCalls).toHaveLength(1);

    // Command missing sessions.write scope is rejected with FORBIDDEN
    socket.send(JSON.stringify({
      protocolVersion: REALTIME_PROTOCOL_VERSION,
      messageId: crypto.randomUUID(),
      kind: 'realtime.command',
      sentAt: Date.now(),
      payload: { commandId: 'send-1', command: 'chat.send', payload: { conversationId: 'c1', content: 'hi' } },
    }));
    await expect(messages.next()).resolves.toMatchObject({
      kind: 'realtime.command.ack',
      payload: { commandId: 'send-1', ok: false, code: 'FORBIDDEN' },
    });
    expect(commandCalls).toHaveLength(1);
  });

  it('hands off a mobile endpoint seamlessly (make-before-break) with catalog cache hit, afterSeq replay, and safe 4001 close of superseded socket', async () => {
    const { mkdtempSync, rmSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const db = await import('../../storage/sqlite/connection.js');
    const { createDevice } = await import('../../storage/sqlite/device-access-repository.js');
    const { getOrCreateGatewayIdentity } = await import('../../storage/sqlite/gateway-identity-repository.js');
    const { proofDigest, requestProofMessage } = await import('../../gateway/security/device-request-proof.js');
    const dir = mkdtempSync(join(tmpdir(), 'xopc-mobile-handoff-'));
    db.openXopcDatabase({ path: join(dir, 'test.db') });
    const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const scopes = ['sessions.read', 'sessions.write', 'agents.run'] as const;
    const device = createDevice({
      displayName: 'xopc iOS',
      platform: 'ios',
      publicKeyJwk: publicKey.export({ format: 'jwk' }),
      scopes: [...scopes],
    });
    const principal = {
      id: device.id,
      kind: 'mobile' as const,
      displayName: 'xopc iOS',
      platform: 'ios',
      publicKey: publicKey.export({ format: 'der', type: 'spki' }).toString('base64url'),
      createdAt: Date.now(),
    };
    const endpoints = new EndpointToolRuntime({
      auth: {
        getPrincipal: () => principal,
        bindEndpoint: () => true,
        touchPrincipal: () => {},
      },
    });
    const signValue = (value: string) =>
      sign('sha256', Buffer.from(value), { key: privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64url');
    const target = '/api/realtime/v1/ws';
    const makeConnectionProof = (ticket: string): string => {
      const proof = { timestamp: Date.now(), nonce: crypto.randomUUID(), digest: proofDigest('') };
      const signature = signValue(requestProofMessage({
        gatewayId: getOrCreateGatewayIdentity().id,
        credential: ticket,
        method: 'CONNECT',
        target,
        headers: () => undefined,
        proof,
      }));
      return `${proof.timestamp}.${proof.nonce}.${proof.digest}.${signature}`;
    };

    let socketB: WebSocketType | undefined;
    try {
      runtime = new RealtimeRuntime(endpoints);
      server = createServer();
      server.on('upgrade', (request, connection, head) => {
        if (!runtime!.handleUpgrade(request, connection, head)) connection.destroy();
      });
      await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('Missing test address');

      const endpointId = `ios:${device.id}:handoff-test`;
      const catalogHash = 'a'.repeat(64);
      const makeSignedHello = (): EndpointHelloPayload => {
        const hello: EndpointHelloPayload = {
          principalId: principal.id,
          endpointId,
          connectionInstanceId: crypto.randomUUID(),
          displayName: 'xopc iOS',
          kind: 'mobile',
          platform: 'ios',
          appVersion: '1.0.0',
          availability: 'foreground',
          nonce: crypto.randomUUID(),
          signedAt: Date.now(),
          signature: 'pending-signature',
          tools: [],
        };
        hello.signature = signValue(endpointHelloSigningPayload(hello));
        return hello;
      };

      const ticketA = runtime.tickets.issue(endpointId, 'ios', {
        principalId: device.id,
        principalKind: 'device',
        executionPrincipalId: device.id,
        deviceId: device.id,
        scopes: [...scopes],
      });
      const socketA = new WebSocket(`ws://127.0.0.1:${address.port}${target}`);
      socket = socketA;
      await waitForOpen(socketA);
      const messagesA = collectMessages(socketA);
      const closedA = new Promise<{ code: number; reason: string }>((resolve) =>
        socketA.once('close', (code, reason) => resolve({ code, reason: reason.toString() })),
      );

      socketA.send(JSON.stringify({
        protocolVersion: REALTIME_PROTOCOL_VERSION,
        messageId: crypto.randomUUID(),
        kind: 'realtime.hello',
        sentAt: Date.now(),
        payload: {
          ticket: ticketA.ticket,
          clientId: endpointId,
          clientKind: 'ios',
          connectionProof: makeConnectionProof(ticketA.ticket),
          subscriptions: [{ topic: 'sessions', afterSeq: 0 }],
          endpoint: makeSignedHello(),
          providerCatalogHash: catalogHash,
          capabilities: ['endpoint.tools.v3', 'realtime.catalog-hash.v1'],
        },
      }));

      const readyA = await messagesA.next();
      expect(readyA).toMatchObject({
        kind: 'realtime.ready',
        payload: { catalogRequired: true, endpoint: { endpointId } },
      });
      await expect(messagesA.next()).resolves.toMatchObject({ kind: 'realtime.subscribed', payload: { topic: 'sessions' } });
      const connectionIdA = readyA.kind === 'realtime.ready' ? readyA.payload.connectionId : '';

      // Register provider catalog once on socketA so Gateway caches it by providerCatalogHash.
      socketA.send(JSON.stringify({
        protocolVersion: REALTIME_PROTOCOL_VERSION,
        messageId: crypto.randomUUID(),
        kind: 'endpoint.message',
        sentAt: Date.now(),
        payload: {
          protocolVersion: 3,
          messageId: crypto.randomUUID(),
          type: 'provider.catalog.replace',
          sentAt: Date.now(),
          payload: {
            revision: 1,
            providers: [],
          },
        },
      }));
      await expect(messagesA.next()).resolves.toMatchObject({
        kind: 'endpoint.message',
        payload: { type: 'provider.catalog.ack', payload: { revision: 1, accepted: true } },
      });

      // Deliver events 1..2 on socketA, then publish event 3 right before make-before-break handoff.
      runtime.broker.publish('sessions', 'session.updated', { step: 1 });
      runtime.broker.publish('sessions', 'session.updated', { step: 2 });
      const ev1 = await messagesA.next();
      const ev2 = await messagesA.next();
      expect(ev1).toMatchObject({ kind: 'realtime.event', payload: { topic: 'sessions', seq: 1 } });
      expect(ev2).toMatchObject({ kind: 'realtime.event', payload: { topic: 'sessions', seq: 2 } });

      runtime.broker.publish('sessions', 'session.updated', { step: 3 });

      // Open standby socketB (simulating newly stabilized P2P) while socketA is still open.
      const ticketB = runtime.tickets.issue(endpointId, 'ios', {
        principalId: device.id,
        principalKind: 'device',
        executionPrincipalId: device.id,
        deviceId: device.id,
        scopes: [...scopes],
      });
      socketB = new WebSocket(`ws://127.0.0.1:${address.port}${target}`);
      await waitForOpen(socketB);
      const messagesB = collectMessages(socketB);
      socketB.send(JSON.stringify({
        protocolVersion: REALTIME_PROTOCOL_VERSION,
        messageId: crypto.randomUUID(),
        kind: 'realtime.hello',
        sentAt: Date.now(),
        payload: {
          ticket: ticketB.ticket,
          clientId: endpointId,
          clientKind: 'ios',
          connectionProof: makeConnectionProof(ticketB.ticket),
          subscriptions: [{ topic: 'sessions', afterSeq: 2 }],
          endpoint: makeSignedHello(),
          providerCatalogHash: catalogHash,
          capabilities: ['endpoint.tools.v3', 'realtime.catalog-hash.v1'],
        },
      }));

      // Socket B gets realtime.ready with catalogRequired: false (zero re-upload)
      const readyB = await messagesB.next();
      expect(readyB).toMatchObject({
        kind: 'realtime.ready',
        payload: { catalogRequired: false, endpoint: { endpointId } },
      });
      const connectionIdB = readyB.kind === 'realtime.ready' ? readyB.payload.connectionId : '';
      expect(connectionIdB).not.toBe(connectionIdA);

      // Socket A is closed with 4001 ("Endpoint connected elsewhere")
      await expect(closedA).resolves.toEqual({ code: 4001, reason: 'Endpoint connected elsewhere' });

      // Wait briefly so socketA's server-side close listener has definitely finished running.
      await new Promise((resolve) => setTimeout(resolve, 30));
      expect(endpoints.registry.get(endpointId)?.connectionId).toBe(connectionIdB);
      expect(endpoints.registry.isCurrentConnection(endpointId, connectionIdB)).toBe(true);

      // Collect messages on socketB: cached catalog ack + subscribed + replayed event 3 + live event 4
      runtime.broker.publish('sessions', 'session.updated', { step: 4 });
      const seenB: Array<ReturnType<typeof parseServerRealtimeMessage>> = [];
      for (let i = 0; i < 4; i++) {
        seenB.push(await messagesB.next());
      }
      expect(seenB.some((m) => m.kind === 'endpoint.message' && m.payload.type === 'provider.catalog.ack')).toBe(true);
      expect(seenB.some((m) => m.kind === 'realtime.subscribed' && m.payload.topic === 'sessions')).toBe(true);
      expect(seenB.some((m) => m.kind === 'realtime.event' && m.payload.seq === 3)).toBe(true);
      expect(seenB.some((m) => m.kind === 'realtime.event' && m.payload.seq === 4)).toBe(true);
    } finally {
      if (socketB && socketB.readyState !== socketB.CLOSED) {
        await new Promise<void>((resolve) => {
          socketB!.once('close', () => resolve());
          socketB!.close();
        });
      }
      runtime?.close();
      runtime = undefined;
      if (server) {
        await new Promise<void>((resolve) => server!.close(() => resolve()));
        server = undefined;
      }
      db.closeXopcDatabase();
      rmSync(dir, { recursive: true, force: true });
    }
  });

});
