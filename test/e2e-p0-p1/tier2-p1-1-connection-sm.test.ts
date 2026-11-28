import crypto from 'node:crypto';
import {
  REALTIME_HEARTBEAT_INTERVAL_MS,
  REALTIME_HEARTBEAT_TIMEOUT_MS,
  REALTIME_PROTOCOL_VERSION,
} from '@xopcai/realtime-protocol';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  BACKOFF_RESET_AFTER_MS,
  CONNECTION_PROBE_TIMEOUT_MS,
  RETRY_MAX_DELAY_MS,
  RealtimeClient,
  type RealtimeProtocolError,
  type RealtimeTicket,
  type RealtimeWebSocket,
  type SubscriptionState,
  type TransportState,
} from '../../packages/realtime-client/src/index.ts';
import { computeExpectedBackoffBounds } from './helpers/client-parity.ts';
import { createFaultWsProxy, type FaultWsProxy } from './helpers/fault-ws-proxy.ts';
import { createGatewayHarness, type GatewayHarness } from './helpers/gateway-harness.ts';
import { createRealtimeClientAdapter } from './helpers/ws-client.ts';

async function waitUntil(
  predicate: () => boolean,
  timeoutMs = 10_000,
  label = 'condition',
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise<void>((resolveWait) => setTimeout(resolveWait, 20));
  }
  throw new Error(`Timed out after ${timeoutMs}ms waiting for ${label}`);
}

interface MockSocketRecord {
  readonly socket: RealtimeWebSocket;
  readonly sentFrames: Array<{ readonly kind: string; readonly payload: Record<string, unknown> }>;
  triggerOpen(): void;
  triggerReady(): void;
  triggerClose(code: number, reason?: string): void;
}

function createMockRealtimeSocket(): MockSocketRecord {
  let readyState = 0; // CONNECTING
  const sentFrames: Array<{ readonly kind: string; readonly payload: Record<string, unknown> }> = [];
  const socket: RealtimeWebSocket = {
    get readyState() {
      return readyState;
    },
    onopen: null,
    onmessage: null,
    onerror: null,
    onclose: null,
    send(data: string) {
      sentFrames.push(JSON.parse(data) as { readonly kind: string; readonly payload: Record<string, unknown> });
    },
    close(code = 1000, reason = '') {
      if (readyState === 3) return;
      readyState = 3;
      socket.onclose?.({ code, reason });
    },
  };

  return {
    socket,
    sentFrames,
    triggerOpen() {
      readyState = 1;
      socket.onopen?.({});
    },
    triggerReady() {
      socket.onmessage?.({
        data: JSON.stringify({
          protocolVersion: REALTIME_PROTOCOL_VERSION,
          messageId: crypto.randomUUID(),
          sentAt: Date.now(),
          kind: 'realtime.ready',
          payload: {
            connectionId: crypto.randomUUID(),
            heartbeatIntervalMs: REALTIME_HEARTBEAT_INTERVAL_MS,
            heartbeatTimeoutMs: REALTIME_HEARTBEAT_TIMEOUT_MS,
          },
        }),
      });
    },
    triggerClose(code: number, reason = '') {
      if (readyState === 3) return;
      readyState = 3;
      socket.onclose?.({ code, reason });
    },
  };
}

function createFakeTicket(): RealtimeTicket {
  return {
    ticket: `mock-ticket-${crypto.randomUUID()}`,
    realtime: {
      minVersion: REALTIME_PROTOCOL_VERSION,
      maxVersion: REALTIME_PROTOCOL_VERSION,
      capabilities: [],
    },
  };
}

describe('Tier 2 P1-1: Unified Connection & Probe State Machine Boundaries', () => {
  const cleanups: Array<() => Promise<void> | void> = [];

  afterEach(async () => {
    vi.useRealTimers();
    while (cleanups.length > 0) {
      await cleanups.pop()!();
    }
  });

  async function bootProxiedRealtime(): Promise<{
    readonly harness: GatewayHarness;
    readonly proxy: FaultWsProxy;
  }> {
    const harness = await createGatewayHarness();
    const proxy = await createFaultWsProxy(harness.baseUrl);
    cleanups.push(async () => {
      await proxy.close();
      await harness.close();
    });
    return { harness, proxy };
  }

  it('F7.B1: caps backoff at 300_000ms, escalates on <30s drops, and resets only after 30_000ms stable connected', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_700_000_000_000);

    const sockets: MockSocketRecord[] = [];
    const backoffSnapshots: Array<{ readonly attempt: number; readonly delayMs: number }> = [];

    const client = new RealtimeClient({
      clientId: 'f7-b1-mock',
      clientKind: 'web',
      getWebSocketUrl: () => 'ws://127.0.0.1:9999/api/realtime/v1/ws',
      issueTicket: async () => createFakeTicket(),
      createWebSocket: () => {
        const rec = createMockRealtimeSocket();
        sockets.push(rec);
        return rec.socket;
      },
      onTransportStateChange: (state) => {
        if (state.phase === 'backoff' && state.retryAt !== null) {
          backoffSnapshots.push({ attempt: state.attempt, delayMs: state.retryAt - Date.now() });
        }
      },
    });
    cleanups.push(() => client.disconnect());

    client.connect();
    await vi.advanceTimersByTimeAsync(0);
    expect(sockets).toHaveLength(1);
    sockets[0]!.triggerOpen();
    sockets[0]!.triggerReady();
    expect(client.getTransportState().phase).toBe('connected');

    // Drop #1 after 10s (< BACKOFF_RESET_AFTER_MS = 30s): established first-drop delay in [125, 250].
    await vi.advanceTimersByTimeAsync(10_000);
    sockets[0]!.triggerClose(1012, 'quick drop 1');
    expect(backoffSnapshots[0]?.attempt).toBe(1);
    expect(backoffSnapshots[0]!.delayMs).toBeGreaterThanOrEqual(125);
    expect(backoffSnapshots[0]!.delayMs).toBeLessThanOrEqual(250);

    // Advance through 10 quick reconnect/drop cycles (< 30s connected each) so backoff escalates to 300_000ms cap.
    for (let cycle = 1; cycle <= 10; cycle += 1) {
      const last = backoffSnapshots.at(-1)!;
      await vi.advanceTimersByTimeAsync(last.delayMs + 5);
      const sock = sockets.at(-1)!;
      sock.triggerOpen();
      sock.triggerReady();
      // Hold connected for only 5s (< 30_000ms): failureCount MUST NOT reset.
      await vi.advanceTimersByTimeAsync(5_000);
      sock.triggerClose(1012, `quick drop ${cycle + 1}`);

      const current = backoffSnapshots.at(-1)!;
      expect(current.attempt).toBe(cycle + 1);
      const expected = computeExpectedBackoffBounds(cycle, false);
      expect(current.delayMs).toBeGreaterThanOrEqual(expected.minMs);
      expect(current.delayMs).toBeLessThanOrEqual(expected.maxMs);
      expect(current.delayMs).toBeLessThanOrEqual(RETRY_MAX_DELAY_MS);
    }

    // At failureCount >= 8, ceiling is capped at RETRY_MAX_DELAY_MS (300_000ms) with 50%..100% jitter.
    const capped = backoffSnapshots.at(-1)!;
    expect(capped.delayMs).toBeGreaterThanOrEqual(RETRY_MAX_DELAY_MS / 2);
    expect(capped.delayMs).toBeLessThanOrEqual(RETRY_MAX_DELAY_MS);

    // Now hold connected >= BACKOFF_RESET_AFTER_MS (30_000ms) and verify backoff resets to attempt=1 (125..250ms).
    await vi.advanceTimersByTimeAsync(capped.delayMs + 5);
    const stableSock = sockets.at(-1)!;
    stableSock.triggerOpen();
    stableSock.triggerReady();
    await vi.advanceTimersByTimeAsync(BACKOFF_RESET_AFTER_MS + 100);
    stableSock.triggerClose(1012, 'drop after 30s stability');

    const postReset = backoffSnapshots.at(-1)!;
    expect(postReset.attempt).toBe(1);
    expect(postReset.delayMs).toBeGreaterThanOrEqual(125);
    expect(postReset.delayMs).toBeLessThanOrEqual(250);
  });

  it('F7.B2: escalates in-flight application-active probe to 1.5s application-active-long and triggers silent-socket replacement', async () => {
    const { harness, proxy } = await bootProxiedRealtime();
    const client = createRealtimeClientAdapter(proxy.baseUrl, harness.token);
    cleanups.push(() => client.disconnect());

    client.connect();
    await waitUntil(() => client.getTransportState().phase === 'connected', 8_000, 'initial connect');

    // Blackhole server->client frames so ping never gets pong back.
    proxy.setWsMode({ kind: 'blackhole', direction: 'server-to-client' });

    // 1. application-active uses 15s timeout and no silent check: socket is NOT replaced immediately.
    client.wakeup('application-active');
    await new Promise<void>((resolve) => setTimeout(resolve, 250));
    expect(proxy.getStats().wsUpgrades).toBe(1);

    // 2. Escalate in-flight probe with application-active-long -> arms 500ms silent check + 1.5s deadline.
    client.wakeup('application-active-long');
    await proxy.waitForWsUpgrades(2, 5_000);

    proxy.setWsMode({ kind: 'pass' });
    await waitUntil(() => client.getTransportState().phase === 'connected', 8_000, 'recovered after escalation');
    expect(proxy.getStats().wsUpgrades).toBeGreaterThanOrEqual(2);

    // 3. When /api/health returns 500 (checkHost fails), network-changed falls back to 3s probe deadline rather than 500ms.
    const upgradesBefore = proxy.getStats().wsUpgrades;
    proxy.setHttpFault('/api/health', { status: 500 });
    proxy.setWsMode({ kind: 'blackhole', direction: 'server-to-client' });

    client.wakeup('network-changed');
    await new Promise<void>((resolve) => setTimeout(resolve, 1_100));
    // Still waiting for the 3s QUICK_CONNECTION_PROBE_TIMEOUT_MS since checkHost returned false.
    expect(proxy.getStats().wsUpgrades).toBe(upgradesBefore);

    // Once 3s deadline expires, client replaces the socket even though checkHost failed.
    proxy.clearHttpFaults();
    await proxy.waitForWsUpgrades(upgradesBefore + 1, 5_000);
    proxy.setWsMode({ kind: 'pass' });
    await waitUntil(() => client.getTransportState().phase === 'connected', 8_000, 'recovered after 3s timeout');
  });

  it('F7.B3: application-active tolerates 1 probe miss (re-pings) and replaces socket only on 2nd miss', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_700_000_000_000);

    const sockets: MockSocketRecord[] = [];
    const client = new RealtimeClient({
      clientId: 'f7-b3-mock',
      clientKind: 'web',
      getWebSocketUrl: () => 'ws://127.0.0.1:9999/api/realtime/v1/ws',
      issueTicket: async () => createFakeTicket(),
      createWebSocket: () => {
        const rec = createMockRealtimeSocket();
        sockets.push(rec);
        return rec.socket;
      },
    });
    cleanups.push(() => client.disconnect());

    client.connect();
    await vi.advanceTimersByTimeAsync(0);
    sockets[0]!.triggerOpen();
    sockets[0]!.triggerReady();
    expect(client.getTransportState().phase).toBe('connected');

    const pingsCount = () => sockets[0]!.sentFrames.filter((f) => f.kind === 'realtime.ping').length;
    expect(pingsCount()).toBe(0);

    // Offset probe start by 5_000ms from heartbeat interval so the 15_000ms probe miss fires cleanly in isolation.
    await vi.advanceTimersByTimeAsync(5_000);
    client.wakeup('application-active');
    expect(pingsCount()).toBe(1);

    // 1st probe miss at +15_000ms: toleratesMiss consumes miss, sends 1 probe re-ping, keeps socket connected.
    await vi.advanceTimersByTimeAsync(CONNECTION_PROBE_TIMEOUT_MS - 100);
    const pingsBeforeMiss = pingsCount();
    await vi.advanceTimersByTimeAsync(100);
    expect(sockets).toHaveLength(1);
    expect(sockets[0]!.socket.readyState).toBe(1);
    expect(client.getTransportState().phase).toBe('connected');
    expect(pingsCount()).toBe(pingsBeforeMiss + 1);

    // 2nd probe miss at +15_000ms: replaces socket and opens connection #2.
    await vi.advanceTimersByTimeAsync(CONNECTION_PROBE_TIMEOUT_MS);
    expect(sockets[0]!.socket.readyState).toBe(3);
    expect(sockets).toHaveLength(2);
  });

  it('F7.B4: handles blocked states (426/4400/4403/maxReconnectAttempts) and gates credentials-changed to authentication only', async () => {
    const { harness, proxy } = await bootProxiedRealtime();

    // 1. HTTP 426 (with CLIENT_UPDATE_REQUIRED) -> blockedReason: 'unsupported'; resume & credentials-changed MUST NOT unblock.
    proxy.setHttpFault('/api/realtime/tickets', {
      status: 426,
      body: { error: { code: 'CLIENT_UPDATE_REQUIRED', message: 'CLIENT_UPDATE_REQUIRED' } },
    });
    const client = createRealtimeClientAdapter(proxy.baseUrl, harness.token);
    cleanups.push(() => client.disconnect());
    client.connect();

    await waitUntil(() => client.getTransportState().phase === 'blocked', 5_000, 'blocked on HTTP 426');
    expect(client.getTransportState().blockedReason).toBe('unsupported');
    const reqsAtUnsupported = proxy.getStats().httpRequests;

    client.resume();
    client.wakeup('application-active');
    client.wakeup('credentials-changed');
    await new Promise<void>((resolve) => setTimeout(resolve, 150));
    expect(client.getTransportState().phase).toBe('blocked');
    expect(proxy.getStats().httpRequests).toBe(reqsAtUnsupported);

    // Explicit retryNow() clears unsupported block once server recovers.
    proxy.clearHttpFaults();
    client.retryNow();
    await waitUntil(() => client.getTransportState().phase === 'connected', 5_000, 'retryNow recovers 426');

    // 2. WS close 4400 'CLIENT_UPDATE_REQUIRED' -> 'unsupported', 4400 generic -> 'configuration'.
    client.disconnect();
    proxy.setWsMode({ kind: 'reject-hello-close', code: 4400, reason: 'CLIENT_UPDATE_REQUIRED' });
    client.connect();
    await waitUntil(() => client.getTransportState().phase === 'blocked', 5_000, 'blocked on 4400 update');
    expect(client.getTransportState().blockedReason).toBe('unsupported');
    client.wakeup('credentials-changed');
    expect(client.getTransportState().phase).toBe('blocked');

    client.disconnect();
    proxy.setWsMode({ kind: 'reject-hello-close', code: 4400, reason: 'Invalid frame' });
    client.connect();
    await waitUntil(() => client.getTransportState().phase === 'blocked', 5_000, 'blocked on 4400 config');
    expect(client.getTransportState().blockedReason).toBe('configuration');
    client.wakeup('credentials-changed');
    expect(client.getTransportState().phase).toBe('blocked');

    // 3. WS close 4403 -> 'authentication'; resume stays blocked, credentials-changed unblocks!
    client.disconnect();
    proxy.setWsMode({ kind: 'reject-hello-close', code: 4403, reason: 'Revoked token' });
    client.connect();
    await waitUntil(() => client.getTransportState().phase === 'blocked', 5_000, 'blocked on 4403 auth');
    expect(client.getTransportState().blockedReason).toBe('authentication');

    const upgradesAtAuthBlock = proxy.getStats().wsUpgrades;
    client.resume();
    await new Promise<void>((resolve) => setTimeout(resolve, 100));
    expect(client.getTransportState().phase).toBe('blocked');
    expect(proxy.getStats().wsUpgrades).toBe(upgradesAtAuthBlock);

    proxy.setWsMode({ kind: 'pass' });
    client.wakeup('credentials-changed');
    await waitUntil(() => client.getTransportState().phase === 'connected', 5_000, 'credentials-changed unblocks 4403');
    client.disconnect();

    // 4. maxReconnectAttempts exceeded -> blockedReason: 'configuration'.
    proxy.setHttpFault('/api/realtime/tickets', { status: 503 });
    const boundedClient = createRealtimeClientAdapter(proxy.baseUrl, harness.token, {
      maxReconnectAttempts: 1,
    });
    cleanups.push(() => boundedClient.disconnect());
    boundedClient.connect();
    await waitUntil(
      () => boundedClient.getTransportState().phase === 'blocked',
      8_000,
      'blocked after maxReconnectAttempts=1',
    );
    expect(boundedClient.getTransportState().blockedReason).toBe('configuration');
    expect(boundedClient.getTransportState().attempt).toBe(2);
  });

  it('F7.B5: prevents cursor advance on false/rejected onEvent, async onGap rejection, and stale subGen/generation', async () => {
    const { harness, proxy } = await bootProxiedRealtime();

    // Part A: synchronous false return and async rejection do not advance cursor; transport stays connected.
    let mode: 'false' | 'reject' | 'defer-unsub' | 'defer-reconn' | 'allow' = 'false';
    let releaseDeferred: (() => void) | undefined;
    let gapRejectMode = true;
    const seenSubStates: SubscriptionState[] = [];

    const client = createRealtimeClientAdapter(proxy.baseUrl, harness.token, {
      onEvent: async () => {
        if (mode === 'false') return false;
        if (mode === 'reject') throw new Error('async apply boom');
        if (mode === 'defer-unsub' || mode === 'defer-reconn') {
          await new Promise<void>((resolve) => {
            releaseDeferred = resolve;
          });
          return true;
        }
        return true;
      },
      onGap: async () => {
        if (gapRejectMode) {
          throw new Error('gap recovery fetch failed');
        }
      },
      onSubscriptionStateChange: (_t, state) => {
        seenSubStates.push(state);
      },
    });
    cleanups.push(() => client.disconnect());

    const runA = `run-f7-b5-a-${crypto.randomUUID()}`;
    const topicA = `run:${runA}`;
    client.subscribe(topicA);
    client.connect();
    await waitUntil(
      () => client.getTransportState().phase === 'connected' && client.getSubscriptionState(topicA)?.status === 'live',
      8_000,
      'topicA live',
    );
    expect(client.getCursor(topicA)).toBe(0);

    // Event seq=1 returns false -> cursor stays 0.
    harness.realtime.broker.publish(topicA, 'assistant_delta', {
      type: 'assistant_delta',
      runId: runA,
      conversationId: crypto.randomUUID(),
      timestamp: Date.now(),
      payload: { messageId: 'm1', delta: 'drop-false' },
    });
    await new Promise<void>((resolve) => setTimeout(resolve, 80));
    expect(client.getCursor(topicA)).toBe(0);

    // Event seq=2 rejects async -> cursor stays 0 and state reflects error while transport stays connected.
    mode = 'reject';
    harness.realtime.broker.publish(topicA, 'assistant_delta', {
      type: 'assistant_delta',
      runId: runA,
      conversationId: crypto.randomUUID(),
      timestamp: Date.now(),
      payload: { messageId: 'm1', delta: 'drop-reject' },
    });
    await waitUntil(
      () => client.getSubscriptionState(topicA)?.error === 'async apply boom',
      5_000,
      'async reject recorded',
    );
    expect(client.getCursor(topicA)).toBe(0);
    expect(client.getTransportState().phase).toBe('connected');

    // Part B: async onGap rejection leaves cursor at 0, sets error, keeps transport connected.
    proxy.injectGap({ topic: topicA, requestedSeq: 0, earliestSeq: 10, recoverable: true });
    await waitUntil(
      () => client.getSubscriptionState(topicA)?.error === 'gap recovery fetch failed',
      5_000,
      'async onGap failure recorded',
    );
    expect(client.getCursor(topicA)).toBe(0);
    expect(client.getTransportState().phase).toBe('connected');
    expect(seenSubStates.some((s) => s.status === 'empty' && s.error === 'gap recovery fetch failed')).toBe(true);

    // Part C: unsubscribe while async onEvent is pending prevents stale subGen commit.
    gapRejectMode = false;
    mode = 'defer-unsub';
    const runB = `run-f7-b5-b-${crypto.randomUUID()}`;
    const topicB = `run:${runB}`;
    client.subscribe(topicB);
    await waitUntil(() => client.getSubscriptionState(topicB)?.status === 'live', 5_000, 'topicB live');

    harness.realtime.broker.publish(topicB, 'assistant_delta', {
      type: 'assistant_delta',
      runId: runB,
      conversationId: crypto.randomUUID(),
      timestamp: Date.now(),
      payload: { messageId: 'm1', delta: 'stale-subgen' },
    });
    await waitUntil(() => releaseDeferred !== undefined, 5_000, 'deferred onEvent entered for topicB');

    client.unsubscribe(topicB);
    releaseDeferred!();
    releaseDeferred = undefined;
    await new Promise<void>((resolve) => setTimeout(resolve, 60));
    expect(client.getCursor(topicB)).toBeUndefined();

    // Part D: reconnect() while async onEvent is pending prevents stale generation commit.
    mode = 'defer-reconn';
    const runC = `run-f7-b5-c-${crypto.randomUUID()}`;
    const topicC = `run:${runC}`;
    client.subscribe(topicC);
    await waitUntil(() => client.getSubscriptionState(topicC)?.status === 'live', 5_000, 'topicC live');

    harness.realtime.broker.publish(topicC, 'assistant_delta', {
      type: 'assistant_delta',
      runId: runC,
      conversationId: crypto.randomUUID(),
      timestamp: Date.now(),
      payload: { messageId: 'm1', delta: 'stale-generation' },
    });
    await waitUntil(() => releaseDeferred !== undefined, 5_000, 'deferred onEvent entered for topicC');

    const staleResolver = releaseDeferred!;
    releaseDeferred = undefined;
    client.reconnect();
    // Resolve stale generation's handler; must NOT advance cursor!
    staleResolver();
    await Promise.resolve();
    await Promise.resolve();
    expect(client.getCursor(topicC)).toBe(0);

    // New generation replays seq=1; allow it to resolve and verify cursor advances to 1 only now.
    await waitUntil(() => releaseDeferred !== undefined, 8_000, 'new generation replayed seq=1');
    mode = 'allow';
    releaseDeferred!();
    await waitUntil(() => client.getCursor(topicC) === 1, 5_000, 'new generation committed seq=1');
  });

  it('F7.B6: parks non-loopback offline with 0 HTTP requests, coerces loopback offline->unknown, and isolates topic protocol errors', async () => {
    const { harness, proxy } = await bootProxiedRealtime();

    // 1. Non-loopback offline parking -> zero HTTP ticket requests until network becomes online.
    const remoteClient = createRealtimeClientAdapter(proxy.baseUrl, harness.token, {
      isLoopback: () => false,
      initialNetworkStatus: 'offline',
    });
    cleanups.push(() => remoteClient.disconnect());

    remoteClient.connect();
    expect(remoteClient.getTransportState().phase).toBe('offline');
    expect(remoteClient.getTransportState().network).toBe('offline');
    remoteClient.wakeup('application-active');
    await new Promise<void>((resolve) => setTimeout(resolve, 100));
    expect(proxy.getStats().httpRequests).toBe(0);

    remoteClient.setNetworkStatus('online');
    await waitUntil(() => remoteClient.getTransportState().phase === 'connected', 5_000, 'online exits offline');
    expect(proxy.getStats().httpRequests).toBeGreaterThanOrEqual(1);
    remoteClient.disconnect();

    // 2. Loopback coerces offline -> unknown and connects normally.
    const loopbackClient = createRealtimeClientAdapter(proxy.baseUrl, harness.token, {
      isLoopback: () => true,
      initialNetworkStatus: 'offline',
    });
    cleanups.push(() => loopbackClient.disconnect());
    expect(loopbackClient.getTransportState().network).toBe('unknown');
    loopbackClient.connect();
    await waitUntil(() => loopbackClient.getTransportState().phase === 'connected', 5_000, 'loopback ignores offline');
    loopbackClient.disconnect();

    // 3. FORBIDDEN_TOPIC & TOO_MANY_SUBSCRIPTIONS keep transport 'connected' and transition topic out of 'synchronizing'.
    const protocolErrors: RealtimeProtocolError[] = [];
    const transportSnapshots: TransportState[] = [];
    const healthyTopic = `session:${crypto.randomUUID()}`;
    const forbiddenTopic = `unknown-namespace:secret`;
    const overflowTopic = `session:${crypto.randomUUID()}`;

    const realClient = createRealtimeClientAdapter(proxy.baseUrl, harness.token, {
      onProtocolError: (err) => {
        protocolErrors.push(err);
      },
      onTransportStateChange: (s) => {
        transportSnapshots.push(s);
      },
    });
    cleanups.push(() => realClient.disconnect());

    realClient.subscribe(healthyTopic);
    realClient.connect();
    await waitUntil(
      () => realClient.getTransportState().phase === 'connected' && realClient.getSubscriptionState(healthyTopic)?.status === 'live',
      5_000,
      'healthy topic live',
    );
    const upgradesBeforeError = proxy.getStats().wsUpgrades;

    // Real server FORBIDDEN_TOPIC on invalid namespace topic:
    realClient.subscribe(forbiddenTopic);
    await waitUntil(
      () => protocolErrors.some((e) => e.code === 'FORBIDDEN_TOPIC'),
      5_000,
      'FORBIDDEN_TOPIC received',
    );
    expect(realClient.getSubscriptionState(forbiddenTopic)?.status).toBe('empty');
    expect(realClient.getSubscriptionState(forbiddenTopic)?.error).toContain(forbiddenTopic);
    expect(realClient.getTransportState().phase).toBe('connected');
    expect(proxy.getStats().wsUpgrades).toBe(upgradesBeforeError);

    // Real server TOO_MANY_SUBSCRIPTIONS on 101st topic keeps transport 'connected':
    const batchTopics = Array.from({ length: 99 }, () => `session:${crypto.randomUUID()}`);
    for (const topic of batchTopics) {
      realClient.subscribe(topic);
    }
    await waitUntil(
      () => realClient.getSubscriptionState(batchTopics.at(-1)!)?.status === 'live',
      5_000,
      '100th subscription live',
    );
    realClient.subscribe(overflowTopic);
    await waitUntil(
      () => protocolErrors.some((e) => e.code === 'TOO_MANY_SUBSCRIPTIONS'),
      5_000,
      'TOO_MANY_SUBSCRIPTIONS received',
    );
    expect(realClient.getSubscriptionState(overflowTopic)?.status).toBe('empty');
    expect(realClient.getSubscriptionState(overflowTopic)?.error).toContain('100 topics');
    expect(realClient.getTransportState().phase).toBe('connected');
    expect(realClient.getSubscriptionState(healthyTopic)?.status).toBe('live');
    expect(proxy.getStats().wsUpgrades).toBe(upgradesBeforeError);
    expect(transportSnapshots.some((s) => s.phase === 'backoff' || s.phase === 'blocked')).toBe(false);
  });
});
