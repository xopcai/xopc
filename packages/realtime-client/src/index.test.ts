import { afterEach, describe, expect, it, vi } from 'vitest';

import { REALTIME_CAPABILITIES, REALTIME_MAX_CLIENT_FRAME_BYTES, REALTIME_PROTOCOL_VERSION } from '@xopcai/realtime-protocol';
import { ENDPOINT_PROTOCOL_VERSION } from '@xopcai/endpoint-tools-protocol';
import {
  BACKOFF_RESET_AFTER_MS,
  RealtimeClient,
  RealtimeConnectionError,
  RealtimeFrameTooLargeError,
  computeRetryDelayMs,
  type RealtimeTicket,
  type RealtimeWebSocket,
  type SubscriptionState,
  type TransportState,
} from './index.js';

class FakeSocket implements RealtimeWebSocket {
  readyState = 0;
  onopen: ((event: unknown) => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  onclose: ((event: { code?: number; reason?: string }) => void) | null = null;
  sent: string[] = [];
  closeCode?: number;
  closeReason?: string;
  send(data: string): void { this.sent.push(data); }
  close(code?: number, reason?: string): void {
    this.readyState = 3;
    this.closeCode = code;
    this.closeReason = reason;
  }
  open(): void { this.readyState = 1; this.onopen?.({}); }
}

function serverMessage(kind: string, payload: object): string {
  return JSON.stringify({
    protocolVersion: REALTIME_PROTOCOL_VERSION,
    messageId: crypto.randomUUID(),
    kind,
    sentAt: Date.now(),
    payload,
  });
}

function readyPayload() {
  return {
    connectionId: crypto.randomUUID(),
    heartbeatIntervalMs: 15_000,
    heartbeatTimeoutMs: 45_000,
  };
}

function issuedTicket(overrides: Partial<RealtimeTicket['realtime']> = {}): RealtimeTicket {
  return {
    ticket: 'x'.repeat(32),
    realtime: {
      minVersion: REALTIME_PROTOCOL_VERSION,
      maxVersion: REALTIME_PROTOCOL_VERSION,
      capabilities: REALTIME_CAPABILITIES,
      ...overrides,
    },
  };
}

describe('RealtimeClient', () => {
  it('keeps a healthy socket on resume and leaves a terminal error stopped', async () => {
    const socket = new FakeSocket();
    const issueTicket = vi.fn(async () => issuedTicket());
    const onStateChange = vi.fn();
    const client = new RealtimeClient({ clientId: 'c1', clientKind: 'web',
      getWebSocketUrl: () => 'ws://gateway/realtime', issueTicket, onStateChange,
      createWebSocket: () => socket,
    });
    client.connect();
    await vi.waitFor(() => expect(socket.onopen).not.toBeNull());
    socket.open();
    socket.onmessage?.({ data: serverMessage('realtime.ready', readyPayload()) });
    client.resume();
    expect(socket.readyState).toBe(1);
    expect(issueTicket).toHaveBeenCalledOnce();
    socket.onclose?.({ code: 4401 });
    client.resume();
    expect(onStateChange).toHaveBeenLastCalledWith('error', 'WebSocket closed (4401)');
    expect(issueTicket).toHaveBeenCalledOnce();
    client.disconnect();
  });

  it('forwards a device connection proof in browser hello without putting it in the URL', async () => {
    const socket = new FakeSocket();
    const client = new RealtimeClient({ clientId: 'browser', clientKind: 'browser_extension',
      getWebSocketUrl: () => 'ws://gateway/api/realtime/v1/ws',
      issueTicket: async () => ({ ...issuedTicket(), connectionProof: 'device-proof' }),
      createWebSocket: url => { expect(url).toBe('ws://gateway/api/realtime/v1/ws'); return socket; },
    });
    client.connect();
    await vi.waitFor(() => expect(socket.onopen).not.toBeNull());
    socket.open();
    expect(JSON.parse(socket.sent[0]!)).toMatchObject({ kind: 'realtime.hello', payload: { connectionProof: 'device-proof' } });
    client.disconnect();
  });

  it('opens only one connection when connect is called repeatedly', async () => {
    let resolveTicket: ((ticket: RealtimeTicket) => void) | undefined;
    const issueTicket = vi.fn(() => new Promise<RealtimeTicket>((resolve) => {
      resolveTicket = resolve;
    }));
    const createWebSocket = vi.fn(() => new FakeSocket());
    const client = new RealtimeClient({
      clientId: 'c1',
      clientKind: 'web',
      getWebSocketUrl: () => 'ws://gateway/realtime',
      issueTicket,
      createWebSocket,
    });

    client.connect();
    client.connect();
    resolveTicket?.(issuedTicket());

    await vi.waitFor(() => expect(createWebSocket).toHaveBeenCalledOnce());
    expect(issueTicket).toHaveBeenCalledOnce();
    client.disconnect();
  });

  it('acknowledges a quiet subscription without requiring a new run event', async () => {
    const socket = new FakeSocket();
    const onSubscribed = vi.fn();
    const client = new RealtimeClient({
      clientId: 'mobile', clientKind: 'ios',
      getWebSocketUrl: () => 'ws://gateway/realtime',
      issueTicket: async () => issuedTicket(), createWebSocket: () => socket, onSubscribed,
    });
    client.subscribe('run:quiet', 12);
    client.connect();
    await vi.waitFor(() => expect(socket.onopen).not.toBeNull());
    socket.open();
    socket.onmessage?.({ data: serverMessage('realtime.ready', readyPayload()) });
    socket.onmessage?.({ data: serverMessage('realtime.subscribed', { topic: 'run:quiet', cursor: 12 }) });
    await vi.waitFor(() => expect(onSubscribed).toHaveBeenCalledWith({ topic: 'run:quiet', cursor: 12 }));
    client.disconnect();
  });

  it('authenticates, subscribes once, and advances cursors', async () => {
    const socket = new FakeSocket();
    const onEvent = vi.fn();
    const client = new RealtimeClient({
      clientId: 'c1',
      clientKind: 'web',
      createMessageId: () => '00000000-0000-4000-8000-000000000001',
      getWebSocketUrl: () => 'ws://gateway/realtime',
      issueTicket: async () => issuedTicket(),
      createWebSocket: () => socket,
      onEvent,
    });
    client.subscribe('run:r1', 0);
    client.connect();
    await vi.waitFor(() => expect(socket.onopen).not.toBeNull());
    socket.open();
    expect(JSON.parse(socket.sent[0]!)).toMatchObject({
      messageId: '00000000-0000-4000-8000-000000000001',
      kind: 'realtime.hello',
      payload: { subscriptions: [{ topic: 'run:r1', afterSeq: 0 }] },
    });
    socket.onmessage?.({ data: JSON.stringify({
      protocolVersion: REALTIME_PROTOCOL_VERSION,
      messageId: crypto.randomUUID(),
      kind: 'realtime.event',
      sentAt: Date.now(),
      payload: { topic: 'run:r1', seq: 1, event: 'run.start', data: {} },
    }) });
    expect(onEvent).toHaveBeenCalledWith(expect.objectContaining({ seq: 1 }));
    client.disconnect();
  });

  it('rejects an older Gateway before opening a device Endpoint socket', async () => {
    const createWebSocket = vi.fn(() => new FakeSocket()), onStateChange = vi.fn();
    const client = new RealtimeClient({ clientId: 'device', clientKind: 'web', getWebSocketUrl: () => 'ws://gateway/realtime',
      issueTicket: async () => issuedTicket({ capabilities: [] }), createWebSocket, onStateChange });
    client.setEndpoint({ createHello: async () => ({ principalId: 'p', endpointId: 'e', connectionInstanceId: crypto.randomUUID(),
      displayName: 'Device', kind: 'web', platform: 'web', appVersion: '1.0.0', availability: 'foreground', nonce: 'fixture-nonce',
      signedAt: Date.now(), signature: 'fixture-signature', tools: [] }), onReady: vi.fn(), onMessage: vi.fn() });
    client.connect();
    await vi.waitFor(() => expect(onStateChange).toHaveBeenCalledWith('error', 'GATEWAY_UPDATE_REQUIRED'));
    expect(createWebSocket).not.toHaveBeenCalled();
    client.disconnect();
  });

  it('only sends capabilities advertised by the ticket issuer', async () => {
    const oldSocket = new FakeSocket();
    const oldClient = new RealtimeClient({
      clientId: 'old-compatible', clientKind: 'web', getWebSocketUrl: () => 'ws://gateway/realtime',
      issueTicket: async () => issuedTicket({ capabilities: [] }), createWebSocket: () => oldSocket,
    });
    oldClient.connect();
    await vi.waitFor(() => expect(oldSocket.onopen).not.toBeNull());
    oldSocket.open();
    expect(JSON.parse(oldSocket.sent[0]!).payload).not.toHaveProperty('capabilities');
    oldClient.disconnect();

    const socket = new FakeSocket();
    const onCapabilities = vi.fn();
    const client = new RealtimeClient({
      clientId: 'new', clientKind: 'web', getWebSocketUrl: () => 'ws://gateway/realtime',
      issueTicket: async () => ({
        ticket: 'x'.repeat(32),
        realtime: { minVersion: 2, maxVersion: 2, capabilities: [...REALTIME_CAPABILITIES, 'server.unknown'] },
      }),
      createWebSocket: () => socket,
      onCapabilities,
    });
    client.connect();
    await vi.waitFor(() => expect(socket.onopen).not.toBeNull());
    socket.open();
    expect(JSON.parse(socket.sent[0]!).payload.capabilities).toEqual(REALTIME_CAPABILITIES);
    socket.onmessage?.({ data: serverMessage('realtime.ready', {
      ...readyPayload(), negotiatedCapabilities: [...REALTIME_CAPABILITIES],
    }) });
    expect(onCapabilities).toHaveBeenCalledWith(REALTIME_CAPABILITIES);
    client.disconnect();
  });

  it('attaches endpoint identity and routes endpoint messages on the same socket', async () => {
    let socket = new FakeSocket();
    const onReady = vi.fn();
    const onMessage = vi.fn();
    const client = new RealtimeClient({
      clientId: 'c1',
      clientKind: 'web',
      getWebSocketUrl: () => 'ws://gateway/realtime',
      issueTicket: async () => issuedTicket(),
      createWebSocket: () => socket,
    });
    vi.useFakeTimers();
    let availability: 'foreground' | 'background' = 'foreground';
    let locale = 'en-US';
    client.setEndpoint({
      getHeartbeat: () => ({ availability }),
      getEnvironment: () => ({ timezone: 'Asia/Shanghai', locale }),
      createHello: async () => ({
        principalId: 'p1', endpointId: 'e1', connectionInstanceId: crypto.randomUUID(),
        displayName: 'Web', kind: 'web', platform: 'web', appVersion: '1.0.0',
        availability: 'foreground', nonce: 'n1', signedAt: Date.now(),
        signature: 'signed-endpoint-payload', tools: [],
      }),
      onReady,
      onMessage,
    });
    client.connect();
    await vi.waitFor(() => expect(socket.onopen).not.toBeNull());
    socket.open();
    expect(JSON.parse(socket.sent[0]!)).toMatchObject({
      kind: 'realtime.hello',
      payload: { endpoint: { endpointId: 'e1', kind: 'web' } },
    });
    socket.onmessage?.({ data: JSON.stringify({
      protocolVersion: REALTIME_PROTOCOL_VERSION,
      messageId: crypto.randomUUID(),
      kind: 'realtime.ready',
      sentAt: Date.now(),
      payload: {
        connectionId: crypto.randomUUID(),
        heartbeatIntervalMs: 15_000,
        heartbeatTimeoutMs: 45_000,
        endpoint: { endpointId: 'e1', turnToken: 't'.repeat(32) },
      },
    }) });
    expect(onReady).toHaveBeenCalledWith({ endpointId: 'e1', turnToken: 't'.repeat(32) });
    const last = () => JSON.parse(socket.sent.at(-1)!).payload;
    const acknowledge = (environmentSequence: number) =>
      socket.onmessage?.({ data: serverMessage('realtime.pong', { environmentSequence }) });
    expect(last().environment).toEqual({ sequence: 1, timezone: 'Asia/Shanghai', locale });
    await vi.advanceTimersByTimeAsync(15_000);
    expect(last().environment.sequence).toBe(1);
    acknowledge(1);
    client.sendPing();
    expect(last()).toEqual({ availability: 'foreground' });
    availability = 'background';
    locale = 'zh-CN';
    client.sendPing();
    expect(last()).toEqual({ availability: 'background' });
    availability = 'foreground';
    client.sendPing();
    expect(last().environment).toEqual({ sequence: 2, timezone: 'Asia/Shanghai', locale });
    acknowledge(1);
    client.sendPing();
    expect(last().environment.sequence).toBe(2);
    acknowledge(2);
    await vi.advanceTimersByTimeAsync(15_000);
    expect(last()).toEqual({ availability: 'foreground' });

    const cancel = {
      protocolVersion: ENDPOINT_PROTOCOL_VERSION,
      messageId: crypto.randomUUID(),
      type: 'tool.cancel' as const,
      sentAt: Date.now(),
      payload: { invocationId: crypto.randomUUID(), reason: 'cancelled' },
    };
    socket.onmessage?.({ data: JSON.stringify({
      protocolVersion: REALTIME_PROTOCOL_VERSION,
      messageId: crypto.randomUUID(),
      kind: 'endpoint.message',
      sentAt: Date.now(),
      payload: cancel,
    }) });
    expect(onMessage).toHaveBeenCalledWith(cancel);
    client.disconnect();
    socket = new FakeSocket();
    client.connect();
    await vi.waitFor(() => expect(socket.onopen).not.toBeNull());
    socket.open();
    socket.onmessage?.({ data: serverMessage('realtime.ready', {
      ...readyPayload(), endpoint: { endpointId: 'e1', turnToken: 'u'.repeat(32) },
    }) });
    expect(last().environment).toEqual({ sequence: 1, timezone: 'Asia/Shanghai', locale });
    client.disconnect();
    vi.useRealTimers();
  });

  it('rejects oversized client frames locally without closing the socket', async () => {
    const socket = new FakeSocket();
    const client = new RealtimeClient({
      clientId: 'c1',
      clientKind: 'browser_extension',
      getWebSocketUrl: () => 'ws://gateway/realtime',
      issueTicket: async () => issuedTicket(),
      createWebSocket: () => socket,
    });
    client.connect();
    await vi.waitFor(() => expect(socket.onopen).not.toBeNull());
    socket.open();
    socket.onmessage?.({ data: serverMessage('realtime.ready', readyPayload()) });

    expect(() => client.sendEndpointMessage({
      protocolVersion: ENDPOINT_PROTOCOL_VERSION,
      messageId: crypto.randomUUID(),
      type: 'tool.result',
      sentAt: Date.now(),
      payload: {
        invocationId: crypto.randomUUID(),
        content: [{ type: 'json', value: 'x'.repeat(REALTIME_MAX_CLIENT_FRAME_BYTES) }],
      },
    })).toThrow(RealtimeFrameTooLargeError);
    expect(socket.readyState).toBe(1);
    expect(socket.sent).toHaveLength(1);
    client.disconnect();
  });

  it('waits for a connecting socket to open before reconnecting with a new endpoint', async () => {
    const sockets: FakeSocket[] = [];
    const client = new RealtimeClient({
      clientId: 'c1',
      clientKind: 'web',
      getWebSocketUrl: () => 'ws://gateway/realtime',
      issueTicket: async () => issuedTicket(),
      createWebSocket: () => {
        const socket = new FakeSocket();
        sockets.push(socket);
        return socket;
      },
    });
    client.connect();
    await vi.waitFor(() => expect(sockets).toHaveLength(1));

    client.setEndpoint({
      createHello: async () => ({
        principalId: 'p1', endpointId: 'e1', connectionInstanceId: crypto.randomUUID(),
        displayName: 'Web', kind: 'web', platform: 'web', appVersion: '1.0.0',
        availability: 'foreground', nonce: 'n1', signedAt: Date.now(),
        signature: 'signed-endpoint-payload', tools: [],
      }),
      onReady: vi.fn(),
      onMessage: vi.fn(),
    });

    expect(sockets[0]!.closeCode).toBeUndefined();
    sockets[0]!.open();
    expect(sockets[0]!.closeReason).toBe('Client reconnecting');
    await vi.waitFor(() => expect(sockets).toHaveLength(2));

    client.disconnect();
  });

  it('reconnects from the last acknowledged topic cursor', async () => {
    vi.useFakeTimers();
    vi.spyOn(Math, 'random').mockReturnValue(0);
    const sockets: FakeSocket[] = [];
    const client = new RealtimeClient({
      clientId: 'c1',
      clientKind: 'web',
      createMessageId: () => crypto.randomUUID(),
      getWebSocketUrl: () => 'ws://gateway/realtime',
      issueTicket: async () => issuedTicket(),
      createWebSocket: () => {
        const socket = new FakeSocket();
        sockets.push(socket);
        return socket;
      },
    });
    client.subscribe('run:r1', 0);
    client.connect();
    await vi.waitFor(() => expect(sockets).toHaveLength(1));
    sockets[0]!.open();
    sockets[0]!.onmessage?.({ data: serverMessage('realtime.ready', readyPayload()) });
    sockets[0]!.onmessage?.({ data: serverMessage('realtime.subscribed', { topic: 'run:r1', cursor: 0 }) });
    sockets[0]!.onmessage?.({
      data: serverMessage('realtime.event', { topic: 'run:r1', seq: 1, event: 'run.start', data: {} }),
    });
    sockets[0]!.onclose?.({ code: 1006, reason: 'network changed' });

    await vi.advanceTimersByTimeAsync(500);
    expect(sockets).toHaveLength(2);
    sockets[1]!.open();
    expect(JSON.parse(sockets[1]!.sent[0]!)).toMatchObject({
      kind: 'realtime.hello',
      payload: { subscriptions: [{ topic: 'run:r1', afterSeq: 1 }] },
    });
    client.disconnect();
    vi.useRealTimers();
  });

  it.each([1009, 4409])('does not retry terminal close code %s', async (code) => {
    vi.useFakeTimers();
    const sockets: FakeSocket[] = [];
    const onStateChange = vi.fn();
    const client = new RealtimeClient({
      clientId: 'c1',
      clientKind: 'web',
      getWebSocketUrl: () => 'ws://gateway/realtime',
      issueTicket: async () => issuedTicket(),
      createWebSocket: () => {
        const socket = new FakeSocket();
        sockets.push(socket);
        return socket;
      },
      onStateChange,
    });
    client.connect();
    await vi.waitFor(() => expect(sockets).toHaveLength(1));
    sockets[0]!.open();
    sockets[0]!.onmessage?.({ data: serverMessage('realtime.ready', readyPayload()) });

    sockets[0]!.onerror?.({});
    sockets[0]!.onclose?.({ code, reason: 'Terminal connection error' });
    await vi.advanceTimersByTimeAsync(60_000);

    expect(sockets).toHaveLength(1);
    expect(onStateChange).toHaveBeenLastCalledWith('error', 'Terminal connection error');
    client.disconnect();
    vi.useRealTimers();
  });

  it('stops retrying an incompatible preflight before creating a socket', async () => {
    vi.useFakeTimers();
    const issueTicket = vi.fn(async () => { throw new RealtimeConnectionError('GATEWAY_PROTOCOL_INCOMPATIBLE', false); });
    const createWebSocket = vi.fn(() => new FakeSocket());
    const onStateChange = vi.fn();
    const client = new RealtimeClient({ clientId: 'test', clientKind: 'electron',
      getWebSocketUrl: () => 'ws://gateway/realtime', issueTicket, createWebSocket, onStateChange });
    try {
      client.connect();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(issueTicket).toHaveBeenCalledTimes(1);
      expect(createWebSocket).not.toHaveBeenCalled();
      expect(onStateChange).toHaveBeenLastCalledWith('error', 'GATEWAY_PROTOCOL_INCOMPATIBLE');
    } finally { client.disconnect(); vi.useRealTimers(); }
  });

  it('rejects directional ticket ranges before creating a socket', async () => {
    vi.useFakeTimers();
    try {
      for (const scenario of [
        { range: { minVersion: REALTIME_PROTOCOL_VERSION + 1 }, error: 'CLIENT_UPDATE_REQUIRED' },
        { range: { maxVersion: REALTIME_PROTOCOL_VERSION - 1 }, error: 'GATEWAY_UPDATE_REQUIRED' },
      ]) {
        const createWebSocket = vi.fn(() => new FakeSocket());
        const onStateChange = vi.fn();
        const client = new RealtimeClient({
          clientId: scenario.error,
          clientKind: 'ios',
          getWebSocketUrl: () => 'ws://gateway/realtime',
          issueTicket: async () => issuedTicket(scenario.range),
          createWebSocket,
          onStateChange,
        });
        client.connect();
        await vi.advanceTimersByTimeAsync(60_000);
        expect(createWebSocket).not.toHaveBeenCalled();
        expect(onStateChange).toHaveBeenLastCalledWith('error', scenario.error);
        client.disconnect();
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it('closes a half-open socket when server heartbeats stop', async () => {
    vi.useFakeTimers();
    const socket = new FakeSocket();
    const client = new RealtimeClient({
      clientId: 'c1',
      clientKind: 'ios',
      createMessageId: () => crypto.randomUUID(),
      getWebSocketUrl: () => 'ws://gateway/realtime',
      issueTicket: async () => issuedTicket(),
      createWebSocket: () => socket,
    });
    client.connect();
    await vi.waitFor(() => expect(socket.onopen).not.toBeNull());
    socket.open();
    socket.onmessage?.({ data: serverMessage('realtime.ready', readyPayload()) });

    await vi.advanceTimersByTimeAsync(45_000);

    expect(socket.closeCode).toBe(1000);
    expect(socket.closeReason).toBe('Client reconnecting');
    client.disconnect();
    vi.useRealTimers();
  });

  it('aborts a connection attempt that never receives a ticket', async () => {
    vi.useFakeTimers();
    let ticketSignal: AbortSignal | undefined;
    const client = new RealtimeClient({
      clientId: 'c1',
      clientKind: 'web',
      getWebSocketUrl: () => 'ws://gateway/realtime',
      issueTicket: async (signal) => {
        ticketSignal = signal;
        return new Promise<RealtimeTicket>(() => {});
      },
      createWebSocket: () => new FakeSocket(),
      connectionTimeoutMs: 2_000,
    });
    client.connect();

    await vi.advanceTimersByTimeAsync(2_000);

    expect(ticketSignal?.aborted).toBe(true);
    client.disconnect();
    vi.useRealTimers();
  });

  it('ignores a ticket that resolves after the connection deadline', async () => {
    vi.useFakeTimers();
    let resolveTicket: ((ticket: RealtimeTicket) => void) | undefined;
    const createWebSocket = vi.fn(() => new FakeSocket());
    const client = new RealtimeClient({
      clientId: 'c1',
      clientKind: 'web',
      getWebSocketUrl: () => 'ws://gateway/realtime',
      issueTicket: () => new Promise<RealtimeTicket>((resolve) => {
        resolveTicket = resolve;
      }),
      createWebSocket,
      connectionTimeoutMs: 2_000,
      maxReconnectAttempts: 0,
    });
    client.connect();

    await vi.advanceTimersByTimeAsync(2_000);
    resolveTicket?.(issuedTicket());
    await Promise.resolve();

    expect(createWebSocket).not.toHaveBeenCalled();
    client.disconnect();
    vi.useRealTimers();
  });

  it('waits for gap reconciliation before delivering retained events', async () => {
    const socket = new FakeSocket();
    const onEvent = vi.fn();
    let finishReconciliation: (() => void) | undefined;
    const client = new RealtimeClient({
      clientId: 'c1',
      clientKind: 'web',
      createMessageId: () => crypto.randomUUID(),
      getWebSocketUrl: () => 'ws://gateway/realtime',
      issueTicket: async () => issuedTicket(),
      createWebSocket: () => socket,
      onGap: () => new Promise<void>((resolve) => {
        finishReconciliation = resolve;
      }),
      onEvent,
    });
    client.subscribe('run:r1', 0);
    client.connect();
    await vi.waitFor(() => expect(socket.onopen).not.toBeNull());
    socket.open();
    socket.onmessage?.({ data: serverMessage('realtime.ready', readyPayload()) });
    socket.onmessage?.({
      data: serverMessage('realtime.gap', {
        topic: 'run:r1', requestedSeq: 0, earliestSeq: 4, recoverable: true,
      }),
    });
    socket.onmessage?.({
      data: serverMessage('realtime.event', {
        topic: 'run:r1', seq: 4, event: 'assistant.delta', data: { delta: 'after gap' },
      }),
    });

    expect(onEvent).not.toHaveBeenCalled();
    finishReconciliation?.();
    await vi.waitFor(() => expect(onEvent).toHaveBeenCalledOnce());
    client.disconnect();
  });

  it('does not deliver a replayed event twice', async () => {
    const socket = new FakeSocket();
    const onEvent = vi.fn();
    const client = new RealtimeClient({
      clientId: 'c1',
      clientKind: 'web',
      createMessageId: () => crypto.randomUUID(),
      getWebSocketUrl: () => 'ws://gateway/realtime',
      issueTicket: async () => issuedTicket(),
      createWebSocket: () => socket,
      onEvent,
    });
    client.subscribe('run:r1', 0);
    client.connect();
    await vi.waitFor(() => expect(socket.onopen).not.toBeNull());
    socket.open();
    socket.onmessage?.({ data: serverMessage('realtime.ready', readyPayload()) });
    const event = serverMessage('realtime.event', {
      topic: 'run:r1', seq: 1, event: 'assistant.delta', data: { delta: 'hello' },
    });
    socket.onmessage?.({ data: event });
    socket.onmessage?.({ data: event });

    expect(onEvent).toHaveBeenCalledOnce();
    client.disconnect();
  });
});

describe('RealtimeClient M3 unified state machine', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('computes 125..250ms first established loss and 1s..300s jittered backoff', () => {
    expect(computeRetryDelayMs({ failureCount: 0, established: true, random: 0 })).toBe(125);
    expect(computeRetryDelayMs({ failureCount: 0, established: true, random: 1 })).toBe(250);
    expect(computeRetryDelayMs({ failureCount: 0, established: false, random: 0 })).toBe(1_000);
    expect(computeRetryDelayMs({ failureCount: 0, established: false, random: 1 })).toBe(2_000);
    expect(computeRetryDelayMs({ failureCount: 1, established: false, random: 0 })).toBe(2_000);
    expect(computeRetryDelayMs({ failureCount: 1, established: false, random: 1 })).toBe(4_000);
    expect(computeRetryDelayMs({ failureCount: 20, established: false, random: 0 })).toBe(150_000);
    expect(computeRetryDelayMs({ failureCount: 20, established: false, random: 1 })).toBe(300_000);
  });

  it('resets backoff only after 30s continuous connected uptime and climbs on short drops', async () => {
    vi.useFakeTimers();
    vi.spyOn(Math, 'random').mockReturnValue(0);
    const sockets: FakeSocket[] = [];
    const transportStates: TransportState[] = [];
    const client = new RealtimeClient({
      clientId: 'c1',
      clientKind: 'web',
      getWebSocketUrl: () => 'ws://gateway/realtime',
      issueTicket: async () => issuedTicket(),
      createWebSocket: () => {
        const socket = new FakeSocket();
        sockets.push(socket);
        return socket;
      },
      onTransportStateChange: (state) => transportStates.push(state),
    });

    client.connect();
    await vi.waitFor(() => expect(sockets).toHaveLength(1));
    sockets[0]!.open();
    sockets[0]!.onmessage?.({ data: serverMessage('realtime.ready', readyPayload()) });

    // First loss of an established live session retries in 125..250ms (125ms with random=0).
    await vi.advanceTimersByTimeAsync(10_000);
    sockets[0]!.onclose?.({ code: 1006, reason: 'drop 1' });
    expect(sockets).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(124);
    expect(sockets).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(sockets).toHaveLength(2);

    // Quick drop after only 10s (< 30s stability) keeps climbing the backoff ladder (2_000ms).
    sockets[1]!.open();
    sockets[1]!.onmessage?.({ data: serverMessage('realtime.ready', readyPayload()) });
    await vi.advanceTimersByTimeAsync(10_000);
    sockets[1]!.onclose?.({ code: 1006, reason: 'drop 2' });
    await vi.advanceTimersByTimeAsync(1_999);
    expect(sockets).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(sockets).toHaveLength(3);

    // Staying connected >= 30s resets backoff so next loss is 125ms again.
    sockets[2]!.open();
    sockets[2]!.onmessage?.({ data: serverMessage('realtime.ready', readyPayload()) });
    await vi.advanceTimersByTimeAsync(BACKOFF_RESET_AFTER_MS);
    sockets[2]!.onclose?.({ code: 1006, reason: 'drop 3' });
    await vi.advanceTimersByTimeAsync(125);
    expect(sockets).toHaveLength(4);
    expect(transportStates.some((s) => s.phase === 'backoff' && s.generation > 0)).toBe(true);

    client.disconnect();
  });

  it('ignores redundant setEndpoint bindings without churning a healthy socket', async () => {
    vi.useFakeTimers();
    const sockets: FakeSocket[] = [];
    const client = new RealtimeClient({
      clientId: 'c1',
      clientKind: 'web',
      getWebSocketUrl: () => 'ws://gateway/realtime',
      issueTicket: async () => issuedTicket(),
      createWebSocket: () => {
        const socket = new FakeSocket();
        sockets.push(socket);
        return socket;
      },
    });
    const binding = {
      createHello: async () => ({
        principalId: 'p1',
        endpointId: 'e1',
        connectionInstanceId: crypto.randomUUID(),
        displayName: 'Web',
        kind: 'web' as const,
        platform: 'web',
        appVersion: '1.0.0',
        availability: 'foreground' as const,
        nonce: 'n1',
        signedAt: Date.now(),
        signature: 'sig',
        tools: [],
      }),
      onReady: vi.fn(),
      onMessage: vi.fn(),
    };
    client.setEndpoint(binding);
    client.connect();
    await vi.waitFor(() => expect(sockets).toHaveLength(1));
    sockets[0]!.open();
    sockets[0]!.onmessage?.({ data: serverMessage('realtime.ready', readyPayload()) });

    client.setEndpoint(binding);
    await Promise.resolve();
    expect(sockets).toHaveLength(1);
    expect(sockets[0]!.closeCode).toBeUndefined();
    client.disconnect();
  });

  it('notifies endpointBinding.onAuthenticationFailed on 4401 endpoint auth close', async () => {
    const sockets: FakeSocket[] = [];
    const onAuthenticationFailed = vi.fn();
    const client = new RealtimeClient({
      clientId: 'c1',
      clientKind: 'web',
      getWebSocketUrl: () => 'ws://gateway/realtime',
      issueTicket: async () => issuedTicket(),
      createWebSocket: () => {
        const socket = new FakeSocket();
        sockets.push(socket);
        return socket;
      },
    });
    client.setEndpoint({
      createHello: async () => ({
        principalId: 'p1',
        endpointId: 'e1',
        connectionInstanceId: crypto.randomUUID(),
        displayName: 'Web',
        kind: 'web',
        platform: 'web',
        appVersion: '1.0.0',
        availability: 'foreground',
        nonce: 'n1',
        signedAt: Date.now(),
        signature: 'sig',
        tools: [],
      }),
      onReady: vi.fn(),
      onMessage: vi.fn(),
      onAuthenticationFailed,
    });
    client.connect();
    await vi.waitFor(() => expect(sockets).toHaveLength(1));
    sockets[0]!.open();
    sockets[0]!.onclose?.({ code: 4401, reason: 'Realtime endpoint authentication failed' });

    expect(onAuthenticationFailed).toHaveBeenCalledWith('Realtime endpoint authentication failed');
    expect(client.getTransportState().phase).toBe('blocked');
    client.disconnect();
  });

  it('parks non-loopback offline targets without issuing tickets, while probing loopback', async () => {
    vi.useFakeTimers();
    const issueRemoteTicket = vi.fn(async () => issuedTicket());
    const remoteStates: TransportState[] = [];
    const remote = new RealtimeClient({
      clientId: 'remote',
      clientKind: 'web',
      initialNetworkStatus: 'offline',
      getWebSocketUrl: () => 'wss://gateway.example.com/api/realtime/v1/ws',
      issueTicket: issueRemoteTicket,
      createWebSocket: () => new FakeSocket(),
      onTransportStateChange: (state) => remoteStates.push(state),
    });
    remote.connect();
    expect(remote.getTransportState().phase).toBe('offline');
    expect(issueRemoteTicket).not.toHaveBeenCalled();

    remote.setNetworkStatus('online');
    await vi.waitFor(() => expect(issueRemoteTicket).toHaveBeenCalledOnce());
    remote.disconnect();

    const loopbackSockets: FakeSocket[] = [];
    const loopback = new RealtimeClient({
      clientId: 'local',
      clientKind: 'web',
      initialNetworkStatus: 'offline',
      getWebSocketUrl: () => 'ws://127.0.0.1:4100/api/realtime/v1/ws',
      issueTicket: async () => issuedTicket(),
      createWebSocket: () => {
        const socket = new FakeSocket();
        loopbackSockets.push(socket);
        return socket;
      },
    });
    expect(loopback.getTransportState().network).toBe('unknown');
    loopback.connect();
    await vi.waitFor(() => expect(loopbackSockets).toHaveLength(1));
    loopbackSockets[0]!.open();
    loopbackSockets[0]!.onmessage?.({ data: serverMessage('realtime.ready', readyPayload()) });

    // OS offline report on a connected loopback socket probes instead of tearing down.
    loopback.setNetworkStatus('offline');
    expect(loopback.getTransportState().network).toBe('unknown');
    expect(loopbackSockets[0]!.sent.map((raw) => JSON.parse(raw).kind)).toContain('realtime.ping');
    expect(loopbackSockets[0]!.closeCode).toBeUndefined();
    loopback.disconnect();
  });

  it('keeps blocked auth parked on passive wakeups and resumes on credentials-changed or retryNow', async () => {
    const sockets: FakeSocket[] = [];
    const issueTicket = vi.fn(async () => issuedTicket());
    const client = new RealtimeClient({
      clientId: 'c1',
      clientKind: 'web',
      getWebSocketUrl: () => 'ws://gateway/realtime',
      issueTicket,
      createWebSocket: () => {
        const socket = new FakeSocket();
        sockets.push(socket);
        return socket;
      },
    });
    client.connect();
    await vi.waitFor(() => expect(sockets).toHaveLength(1));
    sockets[0]!.open();
    sockets[0]!.onclose?.({ code: 4401, reason: 'Unauthorized' });

    expect(client.getTransportState()).toMatchObject({
      phase: 'blocked',
      blockedReason: 'authentication',
    });

    client.resume();
    client.wakeup('application-active');
    client.wakeup('application-active-long');
    expect(issueTicket).toHaveBeenCalledTimes(1);

    client.wakeup('credentials-changed');
    await vi.waitFor(() => expect(sockets).toHaveLength(2));
    sockets[1]!.open();
    sockets[1]!.onclose?.({ code: 4409, reason: 'GATEWAY_UPDATE_REQUIRED' });
    expect(client.getTransportState()).toMatchObject({
      phase: 'blocked',
      blockedReason: 'unsupported',
    });

    client.wakeup('credentials-changed');
    expect(sockets).toHaveLength(2);

    client.retryNow();
    await vi.waitFor(() => expect(sockets).toHaveLength(3));
    client.disconnect();
  });

  it('probes on application-active with 1-miss tolerance and replaces only after second 15s miss', async () => {
    vi.useFakeTimers();
    const sockets: FakeSocket[] = [];
    const client = new RealtimeClient({
      clientId: 'c1',
      clientKind: 'web',
      getWebSocketUrl: () => 'ws://gateway/realtime',
      issueTicket: async () => issuedTicket(),
      createWebSocket: () => {
        const socket = new FakeSocket();
        sockets.push(socket);
        return socket;
      },
    });
    client.connect();
    await vi.waitFor(() => expect(sockets).toHaveLength(1));
    sockets[0]!.open();
    sockets[0]!.onmessage?.({ data: serverMessage('realtime.ready', readyPayload()) });

    // Ignore application-focused completely.
    client.wakeup('application-focused');
    expect(sockets[0]!.sent).toHaveLength(1);

    // First foreground probe sends ping and keeps socket open on pong.
    client.wakeup('application-active');
    expect(JSON.parse(sockets[0]!.sent.at(-1)!)).toMatchObject({ kind: 'realtime.ping' });
    sockets[0]!.onmessage?.({ data: serverMessage('realtime.pong', {}) });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(sockets).toHaveLength(1);
    expect(sockets[0]!.closeCode).toBeUndefined();

    // Unanswered foreground probe tolerates 1st 15s miss (re-pings), replaces on 2nd 15s miss.
    client.wakeup('application-active');
    const pingsBeforeMiss = sockets[0]!.sent.filter((raw) => JSON.parse(raw).kind === 'realtime.ping').length;
    await vi.advanceTimersByTimeAsync(15_000);
    expect(sockets).toHaveLength(1);
    const pingsAfterFirstMiss = sockets[0]!.sent.filter((raw) => JSON.parse(raw).kind === 'realtime.ping').length;
    expect(pingsAfterFirstMiss).toBeGreaterThanOrEqual(pingsBeforeMiss + 1);

    await vi.advanceTimersByTimeAsync(15_000);
    await vi.waitFor(() => expect(sockets).toHaveLength(2));
    client.disconnect();
  });

  it('uses 1.5s long-resume probe and 3s retryNow/LAN probe with silent-socket /api/health race', async () => {
    vi.useFakeTimers();
    const sockets: FakeSocket[] = [];
    let hostHealthy = false;
    const checkHost = vi.fn(async () => hostHealthy);
    const client = new RealtimeClient({
      clientId: 'c1',
      clientKind: 'web',
      getWebSocketUrl: () => 'ws://192.168.1.50:4100/api/realtime/v1/ws',
      issueTicket: async () => issuedTicket(),
      createWebSocket: () => {
        const socket = new FakeSocket();
        sockets.push(socket);
        return socket;
      },
      checkHost,
    });

    client.connect();
    await vi.waitFor(() => expect(sockets).toHaveLength(1));
    sockets[0]!.open();
    sockets[0]!.onmessage?.({ data: serverMessage('realtime.ready', readyPayload()) });

    // If checkHost fails/throws, a healthy socket answering pong is never closed.
    client.retryNow();
    await vi.advanceTimersByTimeAsync(600);
    expect(checkHost).toHaveBeenCalled();
    expect(sockets).toHaveLength(1);
    sockets[0]!.onmessage?.({ data: serverMessage('realtime.pong', {}) });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(sockets).toHaveLength(1);

    // Silent socket while host answers /api/health triggers immediate replacement after 500ms on LAN.
    hostHealthy = true;
    client.wakeup('application-active-probe');
    await vi.advanceTimersByTimeAsync(500);
    await vi.waitFor(() => expect(sockets).toHaveLength(2));

    // Long resume replaces silent socket at 1.5s even when checkHost is unreachable.
    hostHealthy = false;
    sockets[1]!.open();
    sockets[1]!.onmessage?.({ data: serverMessage('realtime.ready', readyPayload()) });
    client.wakeup('application-active-long');
    await vi.advanceTimersByTimeAsync(1_499);
    expect(sockets).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1);
    await vi.waitFor(() => expect(sockets).toHaveLength(3));

    client.disconnect();
  });

  it('enforces 2.5s silence floor for remote silent-socket detection and keeps alive when frame arrives', async () => {
    vi.useFakeTimers();
    const sockets: FakeSocket[] = [];
    const checkHost = vi.fn(async () => true);
    const client = new RealtimeClient({
      clientId: 'remote',
      clientKind: 'web',
      getWebSocketUrl: () => 'wss://gateway.example.com/api/realtime/v1/ws',
      issueTicket: async () => issuedTicket(),
      createWebSocket: () => {
        const socket = new FakeSocket();
        sockets.push(socket);
        return socket;
      },
      checkHost,
    });

    client.connect();
    await vi.waitFor(() => expect(sockets).toHaveLength(1));
    sockets[0]!.open();
    sockets[0]!.onmessage?.({ data: serverMessage('realtime.ready', readyPayload()) });

    // Inbound frame arriving before 2.5s remote floor cancels silent replacement.
    client.retryNow();
    await vi.advanceTimersByTimeAsync(600);
    expect(sockets).toHaveLength(1);
    sockets[0]!.onmessage?.({ data: serverMessage('realtime.pong', {}) });
    await vi.advanceTimersByTimeAsync(3_000);
    expect(sockets).toHaveLength(1);

    // Without inbound frames, remote silent socket replaces after 2.5s total silence floor.
    client.retryNow();
    await vi.advanceTimersByTimeAsync(2_400);
    expect(sockets).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(150);
    await vi.waitFor(() => expect(sockets).toHaveLength(2));

    client.disconnect();
  });

  it('separates transport health from subscription sync state on realtime.error and gap failures', async () => {
    const socket = new FakeSocket();
    const states: string[] = [];
    const subStates: Array<{ topic: string; state: SubscriptionState }> = [];
    const protocolErrors: Array<{ code: string; message: string; topic?: string }> = [];
    let rejectGap = true;

    const client = new RealtimeClient({
      clientId: 'c1',
      clientKind: 'web',
      getWebSocketUrl: () => 'ws://gateway/realtime',
      issueTicket: async () => issuedTicket(),
      createWebSocket: () => socket,
      onStateChange: (state) => states.push(state),
      onSubscriptionStateChange: (topic, state) => subStates.push({ topic, state }),
      onProtocolError: (err) => protocolErrors.push(err),
      onGap: async () => {
        if (rejectGap) throw new Error('History fetch failed');
      },
    });

    client.subscribe('run:ok', 0);
    client.subscribe('run:forbidden', 0);
    client.connect();
    await vi.waitFor(() => expect(socket.onopen).not.toBeNull());
    socket.open();
    socket.onmessage?.({ data: serverMessage('realtime.ready', readyPayload()) });
    socket.onmessage?.({ data: serverMessage('realtime.subscribed', { topic: 'run:ok', cursor: 5 }) });
    expect(client.getSubscriptionState('run:ok')?.status).toBe('live');

    socket.onmessage?.({
      data: serverMessage('realtime.error', {
        code: 'FORBIDDEN_TOPIC',
        message: 'Topic is not available: run:forbidden',
      }),
    });
    expect(client.getTransportState().phase).toBe('connected');
    expect(states.at(-1)).toBe('connected');
    expect(states).not.toContain('error');
    expect(protocolErrors).toEqual([
      { code: 'FORBIDDEN_TOPIC', message: 'Topic is not available: run:forbidden', topic: 'run:forbidden' },
    ]);
    expect(client.getSubscriptionState('run:forbidden')).toMatchObject({
      status: 'empty',
      error: 'Topic is not available: run:forbidden',
    });
    expect(client.getSubscriptionState('run:ok')?.status).toBe('live');

    // Gap rejection falls back to cached/empty without marking transport error.
    socket.onmessage?.({
      data: serverMessage('realtime.event', { topic: 'run:ok', seq: 6, event: 'run.delta', data: {} }),
    });
    socket.onmessage?.({
      data: serverMessage('realtime.gap', {
        topic: 'run:ok',
        requestedSeq: 6,
        earliestSeq: 10,
        recoverable: false,
      }),
    });
    await vi.waitFor(() => expect(client.getSubscriptionState('run:ok')?.status).toBe('cached'));
    expect(client.getSubscriptionState('run:ok')?.error).toBe('History fetch failed');
    expect(client.getCursor('run:ok')).toBe(6);
    expect(client.getTransportState().phase).toBe('connected');
    expect(subStates.length).toBeGreaterThan(0);

    // Retryable gap success commits cursor and transitions back to live.
    rejectGap = false;
    socket.onmessage?.({
      data: serverMessage('realtime.gap', {
        topic: 'run:ok',
        requestedSeq: 6,
        earliestSeq: 10,
        recoverable: false,
      }),
    });
    await vi.waitFor(() => expect(client.getSubscriptionState('run:ok')?.status).toBe('live'));
    expect(client.getCursor('run:ok')).toBe(9);
    client.disconnect();
  });

  it('commits cursors atomically only after onEvent/onGap succeeds and owner matches', async () => {
    const sockets: FakeSocket[] = [];
    let shouldThrow = true;
    let resolveGap: (() => void) | undefined;

    const client = new RealtimeClient({
      clientId: 'c1',
      clientKind: 'web',
      getWebSocketUrl: () => 'ws://gateway/realtime',
      issueTicket: async () => issuedTicket(),
      createWebSocket: () => {
        const socket = new FakeSocket();
        sockets.push(socket);
        return socket;
      },
      onEvent: (event) => {
        if (shouldThrow && event.seq === 2) throw new Error('apply failed');
        if (event.seq === 3) return false;
        return true;
      },
      onGap: () => new Promise<void>((resolve) => {
        resolveGap = resolve;
      }),
    });

    client.subscribe('run:r1', 0);
    client.connect();
    await vi.waitFor(() => expect(sockets).toHaveLength(1));
    sockets[0]!.open();
    sockets[0]!.onmessage?.({ data: serverMessage('realtime.ready', readyPayload()) });

    sockets[0]!.onmessage?.({ data: serverMessage('realtime.event', { topic: 'run:r1', seq: 1, event: 'a', data: {} }) });
    expect(client.getCursor('run:r1')).toBe(1);

    // Throwing or returning false leaves cursor at 1 and keeps socket alive.
    sockets[0]!.onmessage?.({ data: serverMessage('realtime.event', { topic: 'run:r1', seq: 2, event: 'a', data: {} }) });
    sockets[0]!.onmessage?.({ data: serverMessage('realtime.event', { topic: 'run:r1', seq: 3, event: 'a', data: {} }) });
    expect(client.getCursor('run:r1')).toBe(1);
    expect(sockets[0]!.closeCode).toBeUndefined();

    // Unsubscribe while async onGap is in flight prevents stale cursor commit.
    sockets[0]!.onmessage?.({
      data: serverMessage('realtime.gap', { topic: 'run:r1', requestedSeq: 1, earliestSeq: 8, recoverable: false }),
    });
    expect(client.getCursor('run:r1')).toBe(1);
    client.unsubscribe('run:r1');
    resolveGap?.();
    await Promise.resolve();
    await Promise.resolve();
    expect(client.getCursor('run:r1')).toBeUndefined();

    client.disconnect();
  });

  it('cancels application-active probe on non-pong realtime.event without replacing socket', async () => {
    vi.useFakeTimers();
    const sockets: FakeSocket[] = [];
    const client = new RealtimeClient({
      clientId: 'c1',
      clientKind: 'web',
      getWebSocketUrl: () => 'ws://gateway/realtime',
      issueTicket: async () => issuedTicket(),
      createWebSocket: () => {
        const socket = new FakeSocket();
        sockets.push(socket);
        return socket;
      },
    });
    client.subscribe('run:r1', 0);
    client.connect();
    await vi.waitFor(() => expect(sockets).toHaveLength(1));
    sockets[0]!.open();
    sockets[0]!.onmessage?.({ data: serverMessage('realtime.ready', readyPayload()) });

    client.wakeup('application-active');
    await vi.advanceTimersByTimeAsync(5_000);
    sockets[0]!.onmessage?.({
      data: serverMessage('realtime.event', { topic: 'run:r1', seq: 1, event: 'run.delta', data: {} }),
    });

    await vi.advanceTimersByTimeAsync(30_000);
    expect(sockets).toHaveLength(1);
    expect(sockets[0]!.closeCode).toBeUndefined();
    client.disconnect();
  });

  it('cancels application-active-long probe on non-pong realtime.event after 600ms', async () => {
    vi.useFakeTimers();
    const sockets: FakeSocket[] = [];
    const checkHost = vi.fn(
      (signal: AbortSignal) =>
        new Promise<boolean>((resolve) => {
          const timer = setTimeout(() => resolve(true), 200);
          signal.addEventListener('abort', () => {
            clearTimeout(timer);
            resolve(false);
          }, { once: true });
        }),
    );
    const client = new RealtimeClient({
      clientId: 'c1',
      clientKind: 'web',
      getWebSocketUrl: () => 'ws://192.168.1.50:4100/api/realtime/v1/ws',
      issueTicket: async () => issuedTicket(),
      createWebSocket: () => {
        const socket = new FakeSocket();
        sockets.push(socket);
        return socket;
      },
      checkHost,
    });
    client.subscribe('run:r1', 0);
    client.connect();
    await vi.waitFor(() => expect(sockets).toHaveLength(1));
    sockets[0]!.open();
    sockets[0]!.onmessage?.({ data: serverMessage('realtime.ready', readyPayload()) });

    client.wakeup('application-active-long');
    await vi.advanceTimersByTimeAsync(600);
    expect(checkHost).toHaveBeenCalledTimes(1);
    sockets[0]!.onmessage?.({
      data: serverMessage('realtime.event', { topic: 'run:r1', seq: 1, event: 'run.delta', data: {} }),
    });

    await vi.advanceTimersByTimeAsync(3_000);
    expect(sockets).toHaveLength(1);
    expect(sockets[0]!.closeCode).toBeUndefined();
    client.disconnect();
  });

  it('aborts checkHost signal and never spawns concurrent checkHost loops on overlapping wakeups and realtime.event', async () => {
    vi.useFakeTimers();
    const sockets: FakeSocket[] = [];
    const checkHostSignals: AbortSignal[] = [];
    const checkHost = vi.fn((signal: AbortSignal) => {
      checkHostSignals.push(signal);
      return new Promise<boolean>(() => {});
    });
    const client = new RealtimeClient({
      clientId: 'c1',
      clientKind: 'web',
      getWebSocketUrl: () => 'ws://192.168.1.50:4100/api/realtime/v1/ws',
      issueTicket: async () => issuedTicket(),
      createWebSocket: () => {
        const socket = new FakeSocket();
        sockets.push(socket);
        return socket;
      },
      checkHost,
    });
    client.subscribe('run:r1', 0);
    client.connect();
    await vi.waitFor(() => expect(sockets).toHaveLength(1));
    sockets[0]!.open();
    sockets[0]!.onmessage?.({ data: serverMessage('realtime.ready', readyPayload()) });

    client.retryNow();
    await vi.advanceTimersByTimeAsync(550);
    expect(checkHost).toHaveBeenCalledTimes(1);

    client.wakeup('network-changed');
    sockets[0]!.onmessage?.({
      data: serverMessage('realtime.event', { topic: 'run:r1', seq: 1, event: 'run.delta', data: {} }),
    });

    await vi.advanceTimersByTimeAsync(1_500);
    expect(checkHost).toHaveBeenCalledTimes(1);
    expect(checkHostSignals[0]?.aborted).toBe(true);
    expect(sockets).toHaveLength(1);
    expect(sockets[0]!.closeCode).toBeUndefined();
    client.disconnect();
  });

  it('ignores stale realtime.subscribed after rewinding subscribe cursor while ready or mid-handshake', async () => {
    const sockets: FakeSocket[] = [];
    const onSubscribed = vi.fn();
    const client = new RealtimeClient({
      clientId: 'c1',
      clientKind: 'web',
      getWebSocketUrl: () => 'ws://gateway/realtime',
      issueTicket: async () => issuedTicket(),
      createWebSocket: () => {
        const socket = new FakeSocket();
        sockets.push(socket);
        return socket;
      },
      onSubscribed,
    });

    client.connect();
    await vi.waitFor(() => expect(sockets).toHaveLength(1));
    sockets[0]!.open();
    sockets[0]!.onmessage?.({ data: serverMessage('realtime.ready', readyPayload()) });

    // Ready-state rewind: subscribe(50) followed by subscribe(0).
    client.subscribe('run:r1', 50);
    client.subscribe('run:r1', 0);
    sockets[0]!.onmessage?.({ data: serverMessage('realtime.subscribed', { topic: 'run:r1', cursor: 50 }) });
    expect(client.getCursor('run:r1')).toBe(0);
    expect(client.getSubscriptionState('run:r1')?.status).toBe('synchronizing');
    expect(onSubscribed).not.toHaveBeenCalled();

    sockets[0]!.onmessage?.({ data: serverMessage('realtime.subscribed', { topic: 'run:r1', cursor: 0 }) });
    expect(client.getCursor('run:r1')).toBe(0);
    expect(client.getSubscriptionState('run:r1')?.status).toBe('live');
    expect(onSubscribed).toHaveBeenCalledTimes(1);
    expect(onSubscribed).toHaveBeenLastCalledWith({ topic: 'run:r1', cursor: 0 });
    client.disconnect();

    // Mid-handshake rewind: subscribe(50) in hello, then subscribe(0) while synchronizing before realtime.ready.
    onSubscribed.mockClear();
    const client2 = new RealtimeClient({
      clientId: 'c2',
      clientKind: 'web',
      getWebSocketUrl: () => 'ws://gateway/realtime',
      issueTicket: async () => issuedTicket(),
      createWebSocket: () => {
        const socket = new FakeSocket();
        sockets.push(socket);
        return socket;
      },
      onSubscribed,
    });
    client2.subscribe('run:r1', 50);
    client2.connect();
    await vi.waitFor(() => expect(sockets).toHaveLength(2));
    sockets[1]!.open();
    expect(JSON.parse(sockets[1]!.sent[0]!)).toMatchObject({
      kind: 'realtime.hello',
      payload: { subscriptions: [{ topic: 'run:r1', afterSeq: 50 }] },
    });

    client2.subscribe('run:r1', 0);
    sockets[1]!.onmessage?.({ data: serverMessage('realtime.ready', readyPayload()) });
    expect(JSON.parse(sockets[1]!.sent.at(-1)!)).toMatchObject({
      kind: 'realtime.subscribe',
      payload: { subscriptions: [{ topic: 'run:r1', afterSeq: 0 }] },
    });

    sockets[1]!.onmessage?.({ data: serverMessage('realtime.subscribed', { topic: 'run:r1', cursor: 50 }) });
    expect(client2.getCursor('run:r1')).toBe(0);
    expect(client2.getSubscriptionState('run:r1')?.status).toBe('synchronizing');
    expect(onSubscribed).not.toHaveBeenCalled();

    sockets[1]!.onmessage?.({ data: serverMessage('realtime.subscribed', { topic: 'run:r1', cursor: 0 }) });
    expect(client2.getCursor('run:r1')).toBe(0);
    expect(client2.getSubscriptionState('run:r1')?.status).toBe('live');
    expect(onSubscribed).toHaveBeenCalledTimes(1);
    client2.disconnect();
  });

  it('parks terminal realtime.error codes in blocked and only unblocks authentication on credentials-changed', async () => {
    vi.useFakeTimers();
    const sockets: FakeSocket[] = [];
    const protocolErrors: Array<{ code: string; message: string; topic?: string }> = [];
    const client = new RealtimeClient({
      clientId: 'c1',
      clientKind: 'web',
      getWebSocketUrl: () => 'ws://gateway/realtime',
      issueTicket: async () => issuedTicket(),
      createWebSocket: () => {
        const socket = new FakeSocket();
        sockets.push(socket);
        return socket;
      },
      onProtocolError: (err) => protocolErrors.push(err),
    });

    client.connect();
    await vi.waitFor(() => expect(sockets).toHaveLength(1));
    sockets[0]!.open();
    sockets[0]!.onmessage?.({ data: serverMessage('realtime.ready', readyPayload()) });

    sockets[0]!.onmessage?.({
      data: serverMessage('realtime.error', {
        code: 'CLIENT_UPDATE_REQUIRED',
        message: 'Update client',
      }),
    });
    expect(client.getTransportState()).toMatchObject({
      phase: 'blocked',
      blockedReason: 'unsupported',
    });
    expect(protocolErrors).toContainEqual({ code: 'CLIENT_UPDATE_REQUIRED', message: 'Update client' });
    expect(sockets[0]!.readyState).toBe(3);

    // credentials-changed leaves 'unsupported' parked.
    client.wakeup('credentials-changed');
    await vi.advanceTimersByTimeAsync(60_000);
    expect(sockets).toHaveLength(1);

    // retryNow clears 'unsupported' and reconnects.
    client.retryNow();
    await vi.waitFor(() => expect(sockets).toHaveLength(2));
    sockets[1]!.open();
    sockets[1]!.onmessage?.({ data: serverMessage('realtime.ready', readyPayload()) });

    sockets[1]!.onmessage?.({
      data: serverMessage('realtime.error', {
        code: 'DEVICE_AUTH_DENIED',
        message: 'Device auth denied',
      }),
    });
    expect(client.getTransportState()).toMatchObject({
      phase: 'blocked',
      blockedReason: 'authentication',
    });
    expect(protocolErrors).toContainEqual({ code: 'DEVICE_AUTH_DENIED', message: 'Device auth denied' });
    expect(sockets[1]!.readyState).toBe(3);

    // credentials-changed unblocks 'authentication'.
    client.wakeup('credentials-changed');
    await vi.waitFor(() => expect(sockets).toHaveLength(3));
    client.disconnect();
  });

  it('ignores stale recoverable realtime.gap after rapid subscribe supersede without rolling back cursor', async () => {
    const sockets: FakeSocket[] = [];
    const onGap = vi.fn();
    const client = new RealtimeClient({
      clientId: 'c1',
      clientKind: 'web',
      getWebSocketUrl: () => 'ws://gateway/realtime',
      issueTicket: async () => issuedTicket(),
      createWebSocket: () => {
        const socket = new FakeSocket();
        sockets.push(socket);
        return socket;
      },
      onGap,
    });

    client.connect();
    await vi.waitFor(() => expect(sockets).toHaveLength(1));
    sockets[0]!.open();
    sockets[0]!.onmessage?.({ data: serverMessage('realtime.ready', readyPayload()) });

    client.subscribe('run:supersede-gap', 0);
    client.subscribe('run:supersede-gap', 120);
    expect(client.getCursor('run:supersede-gap')).toBe(120);

    // Stale ack + recoverable gap from subGen=1 must be ignored.
    sockets[0]!.onmessage?.({
      data: serverMessage('realtime.subscribed', { topic: 'run:supersede-gap', cursor: 100 }),
    });
    sockets[0]!.onmessage?.({
      data: serverMessage('realtime.gap', {
        topic: 'run:supersede-gap',
        requestedSeq: 0,
        earliestSeq: 101,
        recoverable: true,
      }),
    });

    expect(onGap).not.toHaveBeenCalled();
    expect(client.getCursor('run:supersede-gap')).toBe(120);
    expect(client.getSubscriptionState('run:supersede-gap')?.status).toBe('synchronizing');

    // Current subGen=2 subscribed ack promotes to live.
    sockets[0]!.onmessage?.({
      data: serverMessage('realtime.subscribed', { topic: 'run:supersede-gap', cursor: 120 }),
    });
    expect(client.getCursor('run:supersede-gap')).toBe(120);
    expect(client.getSubscriptionState('run:supersede-gap')?.status).toBe('live');
    client.disconnect();
  });

  it('clears cursor and pendingSubscribeAcks on unsubscribe so fresh re-subscribe omits stale afterSeq', async () => {
    const sockets: FakeSocket[] = [];
    const client = new RealtimeClient({
      clientId: 'c1',
      clientKind: 'web',
      getWebSocketUrl: () => 'ws://gateway/realtime',
      issueTicket: async () => issuedTicket(),
      createWebSocket: () => {
        const socket = new FakeSocket();
        sockets.push(socket);
        return socket;
      },
    });

    client.connect();
    await vi.waitFor(() => expect(sockets).toHaveLength(1));
    sockets[0]!.open();
    sockets[0]!.onmessage?.({ data: serverMessage('realtime.ready', readyPayload()) });

    client.subscribe('session:re-sub-test');
    sockets[0]!.onmessage?.({
      data: serverMessage('realtime.subscribed', { topic: 'session:re-sub-test', cursor: 42 }),
    });
    expect(client.getCursor('session:re-sub-test')).toBe(42);

    client.unsubscribe('session:re-sub-test');
    expect(client.getCursor('session:re-sub-test')).toBeUndefined();

    client.subscribe('session:re-sub-test');
    const lastSent = JSON.parse(sockets[0]!.sent.at(-1)!);
    expect(lastSent).toMatchObject({
      kind: 'realtime.subscribe',
      payload: { subscriptions: [{ topic: 'session:re-sub-test' }] },
    });
    expect(lastSent.payload.subscriptions[0].afterSeq).toBeUndefined();
    client.disconnect();
  });

  it('invokes onGap for genuine recoverable realtime.gap even when realtime.subscribed already set cursor to earliestSeq - 1', async () => {
    const sockets: FakeSocket[] = [];
    const gaps: Array<{ topic: string; requestedSeq: number; earliestSeq: number; recoverable: boolean }> = [];
    const events: number[] = [];
    const client = new RealtimeClient({
      clientId: 'c-gap-1',
      clientKind: 'web',
      getWebSocketUrl: () => 'ws://gateway/realtime',
      issueTicket: async () => issuedTicket(),
      createWebSocket: () => {
        const socket = new FakeSocket();
        sockets.push(socket);
        return socket;
      },
      onGap: (gap) => {
        gaps.push(gap);
      },
      onEvent: (ev) => {
        events.push(ev.seq);
      },
    });

    client.connect();
    await vi.waitFor(() => expect(sockets).toHaveLength(1));
    sockets[0]!.open();
    sockets[0]!.onmessage?.({ data: serverMessage('realtime.ready', readyPayload()) });

    const topic = 'run:recoverable-gap';
    client.subscribe(topic, 0);
    // Server emits subscribed(cursor = earliestSeq - 1 = 5) before replaying gap(requestedSeq: 0, earliestSeq: 6).
    sockets[0]!.onmessage?.({
      data: serverMessage('realtime.subscribed', { topic, cursor: 5 }),
    });
    sockets[0]!.onmessage?.({
      data: serverMessage('realtime.gap', {
        topic,
        requestedSeq: 0,
        earliestSeq: 6,
        recoverable: true,
      }),
    });
    sockets[0]!.onmessage?.({
      data: serverMessage('realtime.event', { topic, seq: 6, event: 'run.delta', data: {} }),
    });

    expect(gaps).toEqual([{ topic, requestedSeq: 0, earliestSeq: 6, recoverable: true }]);
    expect(events).toEqual([6]);
    expect(client.getCursor(topic)).toBe(6);
    expect(client.getSubscriptionState(topic)?.status).toBe('live');
    client.disconnect();
  });

  it('ignores all stale gaps across rapid decreasing-afterSeq supersedes and handles shared-afterSeq supersedes cleanly', async () => {
    const sockets: FakeSocket[] = [];
    const onGap = vi.fn();
    const client = new RealtimeClient({
      clientId: 'c-gap-2',
      clientKind: 'web',
      getWebSocketUrl: () => 'ws://gateway/realtime',
      issueTicket: async () => issuedTicket(),
      createWebSocket: () => {
        const socket = new FakeSocket();
        sockets.push(socket);
        return socket;
      },
      onGap,
    });

    client.connect();
    await vi.waitFor(() => expect(sockets).toHaveLength(1));
    sockets[0]!.open();
    sockets[0]!.onmessage?.({ data: serverMessage('realtime.ready', readyPayload()) });

    const topic = 'run:decreasing-supersede';
    client.subscribe(topic, 120);
    client.subscribe(topic, 50);
    client.subscribe(topic, 10);
    expect(client.getCursor(topic)).toBe(10);

    // Server acks subGen=1 (120) and subGen=2 (50) before delivering their stale gaps.
    sockets[0]!.onmessage?.({ data: serverMessage('realtime.subscribed', { topic, cursor: 150 }) });
    sockets[0]!.onmessage?.({ data: serverMessage('realtime.subscribed', { topic, cursor: 60 }) });
    sockets[0]!.onmessage?.({
      data: serverMessage('realtime.gap', { topic, requestedSeq: 120, earliestSeq: 151, recoverable: true }),
    });
    sockets[0]!.onmessage?.({
      data: serverMessage('realtime.gap', { topic, requestedSeq: 50, earliestSeq: 61, recoverable: true }),
    });

    expect(onGap).not.toHaveBeenCalled();
    expect(client.getCursor(topic)).toBe(10);
    expect(client.getSubscriptionState(topic)?.status).toBe('synchronizing');

    // Current subGen=3 subscribed ack promotes to live and accepts its own genuine gap.
    sockets[0]!.onmessage?.({ data: serverMessage('realtime.subscribed', { topic, cursor: 15 }) });
    expect(client.getCursor(topic)).toBe(15);
    expect(client.getSubscriptionState(topic)?.status).toBe('live');

    // Also verify shared afterSeq=0 supersede: subGen=1 subscribed+gap ignored while subGen=2 pending,
    // and subGen=2 subscribed+gap still invokes onGap.
    onGap.mockClear();
    const sharedTopic = 'run:shared-afterseq';
    client.subscribe(sharedTopic, 0);
    client.subscribe(sharedTopic, 0);
    sockets[0]!.onmessage?.({ data: serverMessage('realtime.subscribed', { topic: sharedTopic, cursor: 5 }) });
    sockets[0]!.onmessage?.({
      data: serverMessage('realtime.gap', { topic: sharedTopic, requestedSeq: 0, earliestSeq: 6, recoverable: true }),
    });
    expect(onGap).not.toHaveBeenCalled();

    sockets[0]!.onmessage?.({ data: serverMessage('realtime.subscribed', { topic: sharedTopic, cursor: 5 }) });
    sockets[0]!.onmessage?.({
      data: serverMessage('realtime.gap', { topic: sharedTopic, requestedSeq: 0, earliestSeq: 6, recoverable: true }),
    });
    expect(onGap).toHaveBeenCalledTimes(1);
    client.disconnect();
  });

  it('fences stale acks and gaps across subscribe(0) -> unsubscribe -> subscribe(100) while connected and mid-handshake', async () => {
    const sockets: FakeSocket[] = [];
    const onGap = vi.fn();
    const onSubscribed = vi.fn();
    const client = new RealtimeClient({
      clientId: 'c-r3-1',
      clientKind: 'web',
      getWebSocketUrl: () => 'ws://gateway/realtime',
      issueTicket: async () => issuedTicket(),
      createWebSocket: () => {
        const socket = new FakeSocket();
        sockets.push(socket);
        return socket;
      },
      onGap,
      onSubscribed,
    });

    client.connect();
    await vi.waitFor(() => expect(sockets).toHaveLength(1));
    sockets[0]!.open();
    sockets[0]!.onmessage?.({ data: serverMessage('realtime.ready', readyPayload()) });

    const topic = 'run:unsub-resub-connected';
    client.subscribe(topic, 0);
    client.unsubscribe(topic);
    client.subscribe(topic, 100);
    expect(client.getCursor(topic)).toBe(100);

    // Stale subGen=1 subscribed(5) + gap(0 -> 6) arrive after re-subscribe.
    sockets[0]!.onmessage?.({ data: serverMessage('realtime.subscribed', { topic, cursor: 5 }) });
    sockets[0]!.onmessage?.({
      data: serverMessage('realtime.gap', { topic, requestedSeq: 0, earliestSeq: 6, recoverable: true }),
    });
    expect(onGap).not.toHaveBeenCalled();
    expect(onSubscribed).not.toHaveBeenCalled();
    expect(client.getCursor(topic)).toBe(100);
    expect(client.getSubscriptionState(topic)?.status).toBe('synchronizing');

    // Current subGen=3 ack promotes cleanly to live.
    sockets[0]!.onmessage?.({ data: serverMessage('realtime.subscribed', { topic, cursor: 100 }) });
    expect(client.getCursor(topic)).toBe(100);
    expect(client.getSubscriptionState(topic)?.status).toBe('live');
    expect(onSubscribed).toHaveBeenCalledTimes(1);
    expect(onSubscribed).toHaveBeenLastCalledWith({ topic, cursor: 100 });
    client.disconnect();

    // Mid-handshake: subscribe(0) in realtime.hello -> unsubscribe -> subscribe(100) -> realtime.ready.
    onGap.mockClear();
    onSubscribed.mockClear();
    const client2 = new RealtimeClient({
      clientId: 'c-r3-2',
      clientKind: 'web',
      getWebSocketUrl: () => 'ws://gateway/realtime',
      issueTicket: async () => issuedTicket(),
      createWebSocket: () => {
        const socket = new FakeSocket();
        sockets.push(socket);
        return socket;
      },
      onGap,
      onSubscribed,
    });
    const midTopic = 'run:unsub-resub-midhandshake';
    client2.subscribe(midTopic, 0);
    client2.connect();
    await vi.waitFor(() => expect(sockets).toHaveLength(2));
    sockets[1]!.open();
    expect(JSON.parse(sockets[1]!.sent[0]!)).toMatchObject({
      kind: 'realtime.hello',
      payload: { subscriptions: [{ topic: midTopic, afterSeq: 0 }] },
    });

    client2.unsubscribe(midTopic);
    client2.subscribe(midTopic, 100);
    sockets[1]!.onmessage?.({ data: serverMessage('realtime.ready', readyPayload()) });
    expect(JSON.parse(sockets[1]!.sent.at(-1)!)).toMatchObject({
      kind: 'realtime.subscribe',
      payload: { subscriptions: [{ topic: midTopic, afterSeq: 100 }] },
    });

    // Stale subGen=1 subscribed(5) + gap(0 -> 6) from hello must be fenced.
    sockets[1]!.onmessage?.({ data: serverMessage('realtime.subscribed', { topic: midTopic, cursor: 5 }) });
    sockets[1]!.onmessage?.({
      data: serverMessage('realtime.gap', { topic: midTopic, requestedSeq: 0, earliestSeq: 6, recoverable: true }),
    });
    expect(onGap).not.toHaveBeenCalled();
    expect(onSubscribed).not.toHaveBeenCalled();
    expect(client2.getCursor(midTopic)).toBe(100);
    expect(client2.getSubscriptionState(midTopic)?.status).toBe('synchronizing');

    // Current subGen=3 ack promotes cleanly to live.
    sockets[1]!.onmessage?.({ data: serverMessage('realtime.subscribed', { topic: midTopic, cursor: 100 }) });
    expect(client2.getCursor(midTopic)).toBe(100);
    expect(client2.getSubscriptionState(midTopic)?.status).toBe('live');
    expect(onSubscribed).toHaveBeenCalledTimes(1);
    client2.disconnect();
  });

  it('fences trailing gap when stale ack arrives while unsubscribed and avoids leftover suppression on later subscribe', async () => {
    const sockets: FakeSocket[] = [];
    const onGap = vi.fn();
    const client = new RealtimeClient({
      clientId: 'c-r3-unsub-ack',
      clientKind: 'web',
      getWebSocketUrl: () => 'ws://gateway/realtime',
      issueTicket: async () => issuedTicket(),
      createWebSocket: () => {
        const socket = new FakeSocket();
        sockets.push(socket);
        return socket;
      },
      onGap,
    });

    client.connect();
    await vi.waitFor(() => expect(sockets).toHaveLength(1));
    sockets[0]!.open();
    sockets[0]!.onmessage?.({ data: serverMessage('realtime.ready', readyPayload()) });

    // Ack arrives while unsubscribed, then caller immediately re-subscribes before trailing gap arrives.
    const topic1 = 'run:ack-while-unsubscribed';
    client.subscribe(topic1, 0);
    client.unsubscribe(topic1);
    sockets[0]!.onmessage?.({ data: serverMessage('realtime.subscribed', { topic: topic1, cursor: 5 }) });
    client.subscribe(topic1, 100);
    sockets[0]!.onmessage?.({
      data: serverMessage('realtime.gap', { topic: topic1, requestedSeq: 0, earliestSeq: 6, recoverable: true }),
    });
    expect(onGap).not.toHaveBeenCalled();
    expect(client.getCursor(topic1)).toBe(100);
    expect(client.getSubscriptionState(topic1)?.status).toBe('synchronizing');

    sockets[0]!.onmessage?.({ data: serverMessage('realtime.subscribed', { topic: topic1, cursor: 100 }) });
    expect(client.getSubscriptionState(topic1)?.status).toBe('live');

    // Stale ack + gap both arrive while unsubscribed -> later subscribe(0) still receives its own genuine gap.
    const topic2 = 'run:ack-and-gap-while-unsubscribed';
    client.subscribe(topic2, 0);
    client.unsubscribe(topic2);
    sockets[0]!.onmessage?.({ data: serverMessage('realtime.subscribed', { topic: topic2, cursor: 5 }) });
    sockets[0]!.onmessage?.({
      data: serverMessage('realtime.gap', { topic: topic2, requestedSeq: 0, earliestSeq: 6, recoverable: true }),
    });
    expect(onGap).not.toHaveBeenCalled();

    client.subscribe(topic2, 0);
    sockets[0]!.onmessage?.({
      data: serverMessage('realtime.gap', { topic: topic2, requestedSeq: 0, earliestSeq: 6, recoverable: true }),
    });
    expect(onGap).toHaveBeenCalledTimes(1);
    client.disconnect();
  });

  it('fences post-subscribed trailing gaps when onSubscribed triggers unsubscribe+subscribe or direct subscribe (R4-Gap-1)', async () => {
    const sockets: FakeSocket[] = [];
    const onGap = vi.fn();
    const receivedSeqs: Record<string, number[]> = {};
    let mode: 'unsub-resub' | 'direct' | 'after-gt-cursor' | 'none' = 'none';

    const client = new RealtimeClient({
      clientId: 'c-r4-gap1',
      clientKind: 'web',
      getWebSocketUrl: () => 'ws://gateway/realtime',
      issueTicket: async () => issuedTicket(),
      createWebSocket: () => {
        const socket = new FakeSocket();
        sockets.push(socket);
        return socket;
      },
      onGap,
      onEvent: (ev) => {
        (receivedSeqs[ev.topic] ??= []).push(ev.seq);
      },
      onSubscribed: ({ topic }) => {
        if (mode === 'unsub-resub') {
          mode = 'none';
          client.unsubscribe(topic);
          client.subscribe(topic, 100);
        } else if (mode === 'direct') {
          mode = 'none';
          client.subscribe(topic, 100);
        } else if (mode === 'after-gt-cursor') {
          mode = 'none';
          client.subscribe(topic, 50);
        }
      },
    });

    client.connect();
    await vi.waitFor(() => expect(sockets).toHaveLength(1));
    sockets[0]!.open();
    sockets[0]!.onmessage?.({ data: serverMessage('realtime.ready', readyPayload()) });

    // Case 1: onSubscribed triggers unsubscribe -> subscribe(100) before trailing gap(0 -> 6) arrives.
    const topic1 = 'run:r4-post-ack-unsub-resub';
    mode = 'unsub-resub';
    client.subscribe(topic1, 0);
    sockets[0]!.onmessage?.({ data: serverMessage('realtime.subscribed', { topic: topic1, cursor: 5 }) });
    expect(client.getCursor(topic1)).toBe(100);
    expect(client.getSubscriptionState(topic1)?.status).toBe('synchronizing');

    sockets[0]!.onmessage?.({
      data: serverMessage('realtime.gap', { topic: topic1, requestedSeq: 0, earliestSeq: 6, recoverable: true }),
    });
    for (const seq of [6, 50, 100, 101]) {
      sockets[0]!.onmessage?.({
        data: serverMessage('realtime.event', { topic: topic1, seq, event: 'run.delta', data: {} }),
      });
    }
    expect(onGap).not.toHaveBeenCalled();
    expect(client.getCursor(topic1)).toBe(101);
    expect(client.getSubscriptionState(topic1)?.status).toBe('synchronizing');
    expect(receivedSeqs[topic1]).toEqual([101]);

    sockets[0]!.onmessage?.({ data: serverMessage('realtime.subscribed', { topic: topic1, cursor: 100 }) });
    expect(client.getSubscriptionState(topic1)?.status).toBe('live');

    // Case 2: onSubscribed triggers direct subscribe(100) before trailing gap(0 -> 6) arrives.
    const topic2 = 'run:r4-post-ack-direct';
    mode = 'direct';
    client.subscribe(topic2, 0);
    sockets[0]!.onmessage?.({ data: serverMessage('realtime.subscribed', { topic: topic2, cursor: 5 }) });
    expect(client.getCursor(topic2)).toBe(100);
    expect(client.getSubscriptionState(topic2)?.status).toBe('synchronizing');

    sockets[0]!.onmessage?.({
      data: serverMessage('realtime.gap', { topic: topic2, requestedSeq: 0, earliestSeq: 6, recoverable: true }),
    });
    sockets[0]!.onmessage?.({
      data: serverMessage('realtime.event', { topic: topic2, seq: 6, event: 'run.delta', data: {} }),
    });
    sockets[0]!.onmessage?.({
      data: serverMessage('realtime.event', { topic: topic2, seq: 101, event: 'run.delta', data: {} }),
    });
    expect(onGap).not.toHaveBeenCalled();
    expect(client.getCursor(topic2)).toBe(101);
    expect(client.getSubscriptionState(topic2)?.status).toBe('synchronizing');
    expect(receivedSeqs[topic2]).toEqual([101]);

    sockets[0]!.onmessage?.({ data: serverMessage('realtime.subscribed', { topic: topic2, cursor: 100 }) });
    expect(client.getSubscriptionState(topic2)?.status).toBe('live');

    // Case 3: afterSeq > cursor (100 > 0) also tracks trailing gap(100 -> 1) when onSubscribed supersedes.
    const topic3 = 'run:r4-post-ack-after-gt-cursor';
    mode = 'after-gt-cursor';
    client.subscribe(topic3, 100);
    sockets[0]!.onmessage?.({ data: serverMessage('realtime.subscribed', { topic: topic3, cursor: 0 }) });
    sockets[0]!.onmessage?.({
      data: serverMessage('realtime.gap', { topic: topic3, requestedSeq: 100, earliestSeq: 1, recoverable: false }),
    });
    expect(onGap).not.toHaveBeenCalled();
    expect(client.getCursor(topic3)).toBe(50);
    expect(client.getSubscriptionState(topic3)?.status).toBe('synchronizing');

    // Case 4: in-flight events 101..105 arriving before subGen=3's realtime.subscribed(100) do not roll back cursor.
    const topic4 = 'run:r4-post-ack-cursor-monotonicity';
    mode = 'unsub-resub';
    client.subscribe(topic4, 0);
    sockets[0]!.onmessage?.({ data: serverMessage('realtime.subscribed', { topic: topic4, cursor: 5 }) });
    sockets[0]!.onmessage?.({
      data: serverMessage('realtime.gap', { topic: topic4, requestedSeq: 0, earliestSeq: 6, recoverable: true }),
    });
    for (const seq of [100, 101, 105]) {
      sockets[0]!.onmessage?.({
        data: serverMessage('realtime.event', { topic: topic4, seq, event: 'run.delta', data: {} }),
      });
    }
    sockets[0]!.onmessage?.({ data: serverMessage('realtime.subscribed', { topic: topic4, cursor: 100 }) });
    expect(client.getCursor(topic4)).toBe(105);
    expect(client.getSubscriptionState(topic4)).toMatchObject({ status: 'live', cursor: 105 });
    // Replayed 101..105 from new subscription are deduplicated; 106 is delivered.
    for (const seq of [101, 105, 106]) {
      sockets[0]!.onmessage?.({
        data: serverMessage('realtime.event', { topic: topic4, seq, event: 'run.delta', data: {} }),
      });
    }
    expect(receivedSeqs[topic4]).toEqual([101, 105, 106]);

    client.disconnect();
  });

  it('does not leak supersededSubscribeAcks on gapless unsubscribed acks or mismatched earliestSeq (R4-Gap-2)', async () => {
    const sockets: FakeSocket[] = [];
    const onGap = vi.fn();
    const client = new RealtimeClient({
      clientId: 'c-r4-gap2',
      clientKind: 'web',
      getWebSocketUrl: () => 'ws://gateway/realtime',
      issueTicket: async () => issuedTicket(),
      createWebSocket: () => {
        const socket = new FakeSocket();
        sockets.push(socket);
        return socket;
      },
      onGap,
    });

    client.connect();
    await vi.waitFor(() => expect(sockets).toHaveLength(1));
    sockets[0]!.open();
    sockets[0]!.onmessage?.({ data: serverMessage('realtime.ready', readyPayload()) });

    // Gapless subscribe(0) -> unsubscribe -> realtime.subscribed(0) while unsubscribed,
    // followed by subscribe(0) receiving !hasTopic realtime.gap(0, 1, false).
    const topic1 = 'run:r4-gapless-unsub';
    client.subscribe(topic1, 0);
    client.unsubscribe(topic1);
    sockets[0]!.onmessage?.({ data: serverMessage('realtime.subscribed', { topic: topic1, cursor: 0 }) });

    client.subscribe(topic1, 0);
    sockets[0]!.onmessage?.({
      data: serverMessage('realtime.gap', { topic: topic1, requestedSeq: 0, earliestSeq: 1, recoverable: false }),
    });
    expect(onGap).toHaveBeenCalledTimes(1);
    expect(onGap).toHaveBeenLastCalledWith({
      topic: topic1,
      requestedSeq: 0,
      earliestSeq: 1,
      recoverable: false,
    });
    expect(client.getCursor(topic1)).toBe(0);
    expect(client.getSubscriptionState(topic1)?.status).toBe('live');

    // Cancelled-replay unsubscribed ack with expectedEarliestSeq=6 does not swallow later !hasTopic gap(0, 1, false).
    onGap.mockClear();
    const topic2 = 'run:r4-cancelled-replay-earliest-mismatch';
    client.subscribe(topic2, 0);
    client.unsubscribe(topic2);
    sockets[0]!.onmessage?.({ data: serverMessage('realtime.subscribed', { topic: topic2, cursor: 5 }) });

    client.subscribe(topic2, 0);
    sockets[0]!.onmessage?.({
      data: serverMessage('realtime.gap', { topic: topic2, requestedSeq: 0, earliestSeq: 1, recoverable: false }),
    });
    expect(onGap).toHaveBeenCalledTimes(1);
    expect(client.getCursor(topic2)).toBe(0);
    expect(client.getSubscriptionState(topic2)?.status).toBe('live');

    client.disconnect();
  });

  it('keeps pendingPostAckGaps intact across buffered realtime.event so re-subscribing inside onEvent fences the trailing gap (Reviewer R4)', async () => {
    const sockets: FakeSocket[] = [];
    const onGap = vi.fn();
    const receivedSeqs: number[] = [];
    let client!: RealtimeClient;
    let triggered = false;

    client = new RealtimeClient({
      clientId: 'c-r4-event-before-gap',
      clientKind: 'web',
      getWebSocketUrl: () => 'ws://gateway/realtime',
      issueTicket: async () => issuedTicket(),
      createWebSocket: () => {
        const socket = new FakeSocket();
        sockets.push(socket);
        return socket;
      },
      onGap,
      onEvent: (ev) => {
        receivedSeqs.push(ev.seq);
        if (!triggered && ev.seq === 8006) {
          triggered = true;
          client.unsubscribe(ev.topic);
          client.subscribe(ev.topic, 100);
        }
      },
    });

    client.connect();
    await vi.waitFor(() => expect(sockets).toHaveLength(1));
    sockets[0]!.open();
    sockets[0]!.onmessage?.({ data: serverMessage('realtime.ready', readyPayload()) });

    const topic = 'run:r4-event-before-gap';
    client.subscribe(topic, 8005);
    sockets[0]!.onmessage?.({ data: serverMessage('realtime.subscribed', { topic, cursor: 8005 }) });

    // Re-subscribe from 0 -> server sends critical realtime.subscribed(5) ahead of a buffered
    // normal realtime.event(8006) from the prior subscription, followed by subGen=2's ReplayItem gap(0, 6).
    client.subscribe(topic, 0);
    sockets[0]!.onmessage?.({ data: serverMessage('realtime.subscribed', { topic, cursor: 5 }) });
    sockets[0]!.onmessage?.({
      data: serverMessage('realtime.event', { topic, seq: 8006, event: 'run.delta', data: {} }),
    });
    expect(client.getCursor(topic)).toBe(100);
    expect(client.getSubscriptionState(topic)?.status).toBe('synchronizing');

    sockets[0]!.onmessage?.({
      data: serverMessage('realtime.gap', { topic, requestedSeq: 0, earliestSeq: 6, recoverable: true }),
    });
    expect(onGap).not.toHaveBeenCalled();
    expect(client.getCursor(topic)).toBe(100);
    expect(client.getSubscriptionState(topic)?.status).toBe('synchronizing');
    expect(receivedSeqs).toEqual([8006]);

    sockets[0]!.onmessage?.({ data: serverMessage('realtime.subscribed', { topic, cursor: 100 }) });
    expect(client.getCursor(topic)).toBe(100);
    expect(client.getSubscriptionState(topic)?.status).toBe('live');
    client.disconnect();
  });

  it('preserves non-matching supersededSubscribeAcks across newer realtime.subscribed while allowing matching genuine gaps (PROBE-R5-4A)', async () => {
    const sockets: FakeSocket[] = [];
    const onGap = vi.fn();
    const onSubscribed = vi.fn();
    const client = new RealtimeClient({
      clientId: 'c-r5-probe-4a',
      clientKind: 'web',
      getWebSocketUrl: () => 'ws://gateway/realtime',
      issueTicket: async () => issuedTicket(),
      createWebSocket: () => {
        const socket = new FakeSocket();
        sockets.push(socket);
        return socket;
      },
      onGap,
      onSubscribed,
    });

    client.connect();
    await vi.waitFor(() => expect(sockets).toHaveLength(1));
    sockets[0]!.open();
    sockets[0]!.onmessage?.({ data: serverMessage('realtime.ready', readyPayload()) });

    // subGen=1 ack arrives while unsubscribed -> subGen=3 ack arrives BEFORE subGen=1 gap (FakeSocket overtaking).
    const topic1 = 'run:r5-overtake-fake';
    client.subscribe(topic1, 0);
    client.unsubscribe(topic1);
    sockets[0]!.onmessage?.({ data: serverMessage('realtime.subscribed', { topic: topic1, cursor: 5 }) });

    client.subscribe(topic1, 100);
    sockets[0]!.onmessage?.({ data: serverMessage('realtime.subscribed', { topic: topic1, cursor: 100 }) });
    expect(onSubscribed).toHaveBeenCalledTimes(1);
    expect(onSubscribed).toHaveBeenLastCalledWith({ topic: topic1, cursor: 100 });

    // Delayed subGen=1 gap(0, 6) must still be fenced and must NOT roll cursor back to 5.
    sockets[0]!.onmessage?.({
      data: serverMessage('realtime.gap', { topic: topic1, requestedSeq: 0, earliestSeq: 6, recoverable: true }),
    });
    expect(onGap).not.toHaveBeenCalled();
    expect(client.getCursor(topic1)).toBe(100);
    expect(client.getSubscriptionState(topic1)?.status).toBe('live');

    // Converse: if FakeSocket never sent subGen=1's gap(0, 6) and a later subGen=3 subscribes with matching (0, 6),
    // subGen=3's realtime.subscribed(5) clears the matching stale (0, 6) entry so subGen=3's genuine gap is delivered.
    const topic2 = 'run:r5-matching-genuine-gap';
    client.subscribe(topic2, 0);
    client.unsubscribe(topic2);
    sockets[0]!.onmessage?.({ data: serverMessage('realtime.subscribed', { topic: topic2, cursor: 5 }) });

    client.subscribe(topic2, 0);
    sockets[0]!.onmessage?.({ data: serverMessage('realtime.subscribed', { topic: topic2, cursor: 5 }) });
    sockets[0]!.onmessage?.({
      data: serverMessage('realtime.gap', { topic: topic2, requestedSeq: 0, earliestSeq: 6, recoverable: true }),
    });
    expect(onGap).toHaveBeenCalledTimes(1);
    expect(onGap).toHaveBeenLastCalledWith({
      topic: topic2,
      requestedSeq: 0,
      earliestSeq: 6,
      recoverable: true,
    });
    expect(client.getCursor(topic2)).toBe(5);
    expect(client.getSubscriptionState(topic2)?.status).toBe('live');

    client.disconnect();
  });

  it('fences stale in-flight live events during a rewind subscribe so replayed events are not dropped', async () => {
    const sockets: FakeSocket[] = [];
    const receivedSeqs: number[] = [];
    const client = new RealtimeClient({
      clientId: 'c-rewind-race',
      clientKind: 'web',
      getWebSocketUrl: () => 'ws://gateway/realtime',
      issueTicket: async () => issuedTicket(),
      createWebSocket: () => {
        const socket = new FakeSocket();
        sockets.push(socket);
        return socket;
      },
      onEvent: (ev) => {
        receivedSeqs.push(ev.seq);
      },
    });

    client.connect();
    await vi.waitFor(() => expect(sockets).toHaveLength(1));
    sockets[0]!.open();
    sockets[0]!.onmessage?.({ data: serverMessage('realtime.ready', readyPayload()) });

    const topic = 'run:rewind-race';
    client.subscribe(topic, 0);
    sockets[0]!.onmessage?.({ data: serverMessage('realtime.subscribed', { topic, cursor: 0 }) });
    sockets[0]!.onmessage?.({ data: serverMessage('realtime.event', { topic, seq: 1, event: 'run_start', data: {} }) });
    sockets[0]!.onmessage?.({ data: serverMessage('realtime.event', { topic, seq: 2, event: 'assistant_delta', data: {} }) });
    expect(receivedSeqs).toEqual([1, 2]);
    expect(client.getCursor(topic)).toBe(2);

    // Late consumer joins and rewinds topic back to 0 while seq 3 (run_end) is already in flight.
    // A second overlapping rewind to 0 before the first ack must keep fencing stale live frames.
    receivedSeqs.length = 0;
    client.subscribe(topic, 0);
    client.subscribe(topic, 0);
    sockets[0]!.onmessage?.({ data: serverMessage('realtime.event', { topic, seq: 3, event: 'run_end', data: {} }) });
    expect(receivedSeqs).toEqual([]);
    expect(client.getCursor(topic)).toBe(0);

    // Stale ack for first rewind is ignored; current rewind ack releases the fence and replays 1..3.
    sockets[0]!.onmessage?.({ data: serverMessage('realtime.subscribed', { topic, cursor: 0 }) });
    sockets[0]!.onmessage?.({ data: serverMessage('realtime.event', { topic, seq: 3, event: 'run_end', data: {} }) });
    expect(receivedSeqs).toEqual([]);
    sockets[0]!.onmessage?.({ data: serverMessage('realtime.subscribed', { topic, cursor: 0 }) });
    sockets[0]!.onmessage?.({ data: serverMessage('realtime.event', { topic, seq: 1, event: 'run_start', data: {} }) });
    sockets[0]!.onmessage?.({ data: serverMessage('realtime.event', { topic, seq: 2, event: 'assistant_delta', data: {} }) });
    sockets[0]!.onmessage?.({ data: serverMessage('realtime.event', { topic, seq: 3, event: 'run_end', data: {} }) });

    expect(receivedSeqs).toEqual([1, 2, 3]);
    expect(client.getCursor(topic)).toBe(3);
    expect(client.getSubscriptionState(topic)?.status).toBe('live');

    client.disconnect();
  });
});
