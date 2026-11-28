import crypto from 'node:crypto';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  computeRetryDelayMs,
  type SubscriptionState,
  type TransportState,
} from '../../packages/realtime-client/src/index.ts';
import {
  CONNECTION_PARITY_VECTORS,
  CONNECTION_SM_SPEC,
  computeExpectedBackoffBounds,
  inspectFourClientParity,
} from './helpers/client-parity.ts';
import { createFaultWsProxy, type FaultWsProxy } from './helpers/fault-ws-proxy.ts';
import { createGatewayHarness, type GatewayHarness } from './helpers/gateway-harness.ts';
import { createRealtimeClientAdapter } from './helpers/ws-client.ts';

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(__dirname, '../..');

async function waitUntil(
  predicate: () => boolean,
  timeoutMs = 10_000,
  label = 'condition',
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise<void>((resolveWait) => setTimeout(resolveWait, 25));
  }
  throw new Error(`Timed out after ${timeoutMs}ms waiting for ${label}`);
}

describe('Tier 1 P1-1: Unified Four-Client Connection & Probe State Machine', () => {
  const cleanups: Array<() => Promise<void> | void> = [];

  afterEach(async () => {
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

  it('F7.1: separates transport phases (connecting -> connected) from subscription sync (synchronizing -> live)', async () => {
    const { harness, proxy } = await bootProxiedRealtime();
    const transportTrace: TransportState[] = [];
    const subscriptionTrace: Array<{ readonly topic: string; readonly state: SubscriptionState }> = [];

    const client = createRealtimeClientAdapter(proxy.baseUrl, harness.token, {
      onTransportStateChange: (state) => {
        transportTrace.push(state);
      },
      onSubscriptionStateChange: (topic, state) => {
        subscriptionTrace.push({ topic, state });
      },
    });
    cleanups.push(() => client.disconnect());

    const topic = `session:${crypto.randomUUID()}`;
    client.subscribe(topic);
    expect(client.getSubscriptionState(topic)?.status).toBe('synchronizing');

    client.connect();
    await waitUntil(
      () =>
        client.getTransportState().phase === 'connected'
        && client.getSubscriptionState(topic)?.status === 'live',
      8_000,
      'transport connected and topic live',
    );

    const phases = transportTrace.map((t) => `${t.phase}:${t.stage ?? 'none'}`);
    expect(phases).toContain('connecting:preparing');
    expect(phases).toContain('connecting:opening');
    expect(phases).toContain('connecting:synchronizing');
    expect(phases).toContain('connected:none');

    expect(subscriptionTrace.some((s) => s.topic === topic && s.state.status === 'synchronizing')).toBe(true);
    expect(subscriptionTrace.some((s) => s.topic === topic && s.state.status === 'live')).toBe(true);
    expect(proxy.getStats().wsUpgrades).toBe(1);
  });

  it('F7.2: foreground wakeup probes existing WS via ping/pong without replacing healthy socket', async () => {
    const { harness, proxy } = await bootProxiedRealtime();
    const received: Array<{ readonly seq: number; readonly event: string }> = [];

    const client = createRealtimeClientAdapter(proxy.baseUrl, harness.token, {
      onEvent: (event) => {
        received.push({ seq: event.seq, event: event.event });
      },
    });
    cleanups.push(() => client.disconnect());

    const runId = `run-f7-2-${crypto.randomUUID()}`;
    const topic = `run:${runId}`;
    client.subscribe(topic);
    client.connect();

    await waitUntil(
      () => client.getTransportState().phase === 'connected' && client.getSubscriptionState(topic)?.status === 'live',
      8_000,
      'initial connect and live subscription',
    );

    const upgradesBefore = proxy.getStats().wsUpgrades;
    const clientFramesBefore = proxy.getStats().clientFramesForwarded;

    // Focus-only wakeup must NOT probe, whereas resume() probes without tearing down WS.
    client.wakeup('application-focused');
    await new Promise<void>((resolveWait) => setTimeout(resolveWait, 100));
    expect(proxy.getStats().clientFramesForwarded).toBe(clientFramesBefore);

    client.resume();

    await waitUntil(
      () => proxy.getStats().clientFramesForwarded > clientFramesBefore,
      5_000,
      'realtime.ping probe forwarded',
    );

    harness.realtime.broker.publish(topic, 'assistant_delta', {
      type: 'assistant_delta',
      runId,
      conversationId: crypto.randomUUID(),
      timestamp: Date.now(),
      payload: { messageId: 'm1', delta: 'post-probe-ok' },
    });

    await waitUntil(() => received.length === 1, 5_000, 'live event after probe');
    expect(proxy.getStats().wsUpgrades).toBe(upgradesBefore);
    expect(client.getTransportState().phase).toBe('connected');
  });

  it('F7.3: silent-socket blackhole triggers probe timeout and clean reconnect replay', async () => {
    const { harness, proxy } = await bootProxiedRealtime();
    const receivedDeltas: string[] = [];

    const client = createRealtimeClientAdapter(proxy.baseUrl, harness.token, {
      onEvent: (event) => {
        const data = event.data as { readonly payload?: { readonly delta?: string } } | undefined;
        if (data?.payload?.delta) {
          receivedDeltas.push(data.payload.delta);
        }
      },
    });
    cleanups.push(() => client.disconnect());

    const runId = `run-f7-3-${crypto.randomUUID()}`;
    const topic = `run:${runId}`;
    client.subscribe(topic);
    client.connect();

    await waitUntil(
      () => client.getTransportState().phase === 'connected' && client.getSubscriptionState(topic)?.status === 'live',
      8_000,
      'initial live socket',
    );

    // Put WS into silent server-to-client blackhole, emit event #1, and trigger fast long-resume probe (1.5s).
    proxy.setWsMode({ kind: 'blackhole', direction: 'server-to-client' });
    harness.realtime.broker.publish(topic, 'assistant_delta', {
      type: 'assistant_delta',
      runId,
      conversationId: crypto.randomUUID(),
      timestamp: Date.now(),
      payload: { messageId: 'm1', delta: 'missed-during-blackhole' },
    });

    client.wakeup('application-active-long');
    await proxy.waitForWsUpgrades(2, 8_000);

    proxy.setWsMode({ kind: 'pass' });
    await waitUntil(
      () => client.getTransportState().phase === 'connected' && receivedDeltas.includes('missed-during-blackhole'),
      8_000,
      'reconnect and replay after blackhole',
    );

    expect(proxy.getStats().wsUpgrades).toBeGreaterThanOrEqual(2);
    expect(proxy.getStats().framesDropped).toBeGreaterThanOrEqual(1);
  });

  it('F7.4: HTTP 500 on /api/realtime/tickets and /api/health does not drop healthy live WS', async () => {
    const { harness, proxy } = await bootProxiedRealtime();
    const receivedEvents: string[] = [];

    const client = createRealtimeClientAdapter(proxy.baseUrl, harness.token, {
      onEvent: (event) => {
        receivedEvents.push(event.event);
      },
    });
    cleanups.push(() => client.disconnect());

    const runId = `run-f7-4-${crypto.randomUUID()}`;
    const topic = `run:${runId}`;
    client.subscribe(topic);
    client.connect();

    await waitUntil(
      () => client.getTransportState().phase === 'connected' && client.getSubscriptionState(topic)?.status === 'live',
      8_000,
      'healthy live WS',
    );

    proxy.setHttpFault('/api/realtime/tickets', { status: 500 });
    proxy.setHttpFault('/api/health', { status: 500 });

    // Hold client-to-server ping briefly so RealtimeClient's silent-socket check executes checkHost (/api/health -> 500).
    const faultedBefore = proxy.getStats().httpFaulted;
    proxy.setWsMode({ kind: 'blackhole', direction: 'client-to-server' });
    client.wakeup('application-active-probe');

    await waitUntil(
      () => proxy.getStats().httpFaulted > faultedBefore,
      3_000,
      'RealtimeClient checkHost hitting HTTP 500 on /api/health',
    );

    // Restore WS forwarding before the 3s probe deadline and confirm the existing WS keeps delivering live events.
    proxy.setWsMode({ kind: 'pass' });
    harness.realtime.broker.publish(topic, 'assistant_delta', {
      type: 'assistant_delta',
      runId,
      conversationId: crypto.randomUUID(),
      timestamp: Date.now(),
      payload: { messageId: 'm1', delta: 'still-alive-after-http-500' },
    });

    await waitUntil(() => receivedEvents.includes('assistant_delta'), 5_000, 'event delivered despite HTTP 500');
    expect(proxy.getStats().httpFaulted).toBeGreaterThan(faultedBefore);
    expect(client.getTransportState().phase).toBe('connected');
    expect(proxy.getStats().activeWsCount).toBe(1);
    expect(proxy.getStats().wsUpgrades).toBe(1);
  });

  it('F7.5: enforces atomic cursor commit (skipping failed apply) and handles unrecoverable realtime.gap', async () => {
    const { harness, proxy } = await bootProxiedRealtime();
    let shouldThrowOnNextEvent = true;
    const appliedSeqs: number[] = [];
    const gaps: Array<{ readonly topic: string; readonly recoverable: boolean }> = [];

    const client = createRealtimeClientAdapter(proxy.baseUrl, harness.token, {
      onEvent: (event) => {
        if (shouldThrowOnNextEvent) {
          shouldThrowOnNextEvent = false;
          throw new Error('Simulated state apply failure');
        }
        appliedSeqs.push(event.seq);
      },
      onGap: (gap) => {
        gaps.push({ topic: gap.topic, recoverable: gap.recoverable });
      },
    });
    cleanups.push(() => client.disconnect());

    const runId = `run-f7-5-${crypto.randomUUID()}`;
    const topic = `run:${runId}`;
    client.subscribe(topic);
    client.connect();

    await waitUntil(
      () => client.getTransportState().phase === 'connected' && client.getSubscriptionState(topic)?.status === 'live',
      8_000,
      'connected and live',
    );

    const initialCursor = client.getCursor(topic) ?? 0;
    harness.realtime.broker.publish(topic, 'assistant_delta', {
      type: 'assistant_delta',
      runId,
      conversationId: crypto.randomUUID(),
      timestamp: Date.now(),
      payload: { messageId: 'm1', delta: 'fail-apply-1' },
    });

    // Wait a tick for the frame to arrive and throw in onEvent.
    await new Promise<void>((resolveWait) => setTimeout(resolveWait, 100));
    expect(client.getCursor(topic)).toBe(initialCursor);
    expect(appliedSeqs).toHaveLength(0);

    // Force reconnect: because cursor did not advance, seq=1 must replay and succeed.
    proxy.closeActiveWs(1012, 'Force replay from uncommitted cursor');
    await waitUntil(() => appliedSeqs.includes(1), 8_000, 'replayed seq=1 after uncommitted failure');
    expect(client.getCursor(topic)).toBe(1);

    // Inject unrecoverable gap: transport remains connected and onGap fires.
    const delivered = proxy.injectGap({
      topic,
      requestedSeq: 1,
      earliestSeq: 50,
      recoverable: false,
    });
    expect(delivered).toBe(1);
    await waitUntil(() => gaps.length === 1, 5_000, 'gap delivered');
    expect(gaps[0]).toEqual({ topic, recoverable: false });
    expect(client.getTransportState().phase).toBe('connected');
  });

  it('F7.6: validates backoff bounds, 4401/4409 blocked states, HarmonyOS .ets SM, and 4-client parity', async () => {
    // 1. Verify backoff formula bounds & Parity Vectors
    expect(CONNECTION_PARITY_VECTORS.length).toBeGreaterThanOrEqual(7);
    const firstDrop = computeExpectedBackoffBounds(0, true);
    expect(firstDrop).toEqual({ minMs: 125, maxMs: 250 });
    for (const random of [0, 0.5, 1]) {
      const delayFirst = computeRetryDelayMs({ failureCount: 0, established: true, random });
      expect(delayFirst).toBeGreaterThanOrEqual(firstDrop.minMs);
      expect(delayFirst).toBeLessThanOrEqual(firstDrop.maxMs);
    }

    for (let failureCount = 0; failureCount <= 10; failureCount += 1) {
      const bounds = computeExpectedBackoffBounds(failureCount, false);
      expect(bounds.maxMs).toBeLessThanOrEqual(CONNECTION_SM_SPEC.maxBackoffCeilingMs);
      for (const random of [0, 0.5, 1]) {
        const d = computeRetryDelayMs({ failureCount, established: false, random });
        expect(d).toBeGreaterThanOrEqual(bounds.minMs);
        expect(d).toBeLessThanOrEqual(bounds.maxMs);
      }
    }

    // 2. Verify 4401 & 4409 enter non-retryable 'blocked' state
    const { harness, proxy } = await bootProxiedRealtime();
    for (const closeCode of [4401, 4409] as const) {
      proxy.setWsMode({ kind: 'reject-hello-close', code: closeCode, reason: `Test close ${closeCode}` });
      const client = createRealtimeClientAdapter(proxy.baseUrl, harness.token);
      cleanups.push(() => client.disconnect());
      client.connect();

      await waitUntil(() => client.getTransportState().phase === 'blocked', 5_000, `blocked on ${closeCode}`);
      const state = client.getTransportState();
      expect(state.blockedReason).toBe(closeCode === 4401 ? 'authentication' : 'unsupported');
      client.disconnect();
    }

    // 3. Execute HarmonyOS .ets state machine primitives directly via Vitest .ets transform
    const harmonyProtocolPath = join(repoRoot, 'apps/mobile-harmony/entry/src/main/ets/common/realtimeProtocol.ets');
    const harmonyMod = await vi.importActual<{
      readonly computeRetryDelayMs: (failureCount: number, established: boolean, random?: number) => number;
      readonly XopcCursors: new () => {
        add(topic: string, afterSeq?: number): void;
        accept(topic: string, seq: number): boolean;
        seqOf(topic: string): number | undefined;
      };
    }>(harmonyProtocolPath);

    const harmonyDelay = harmonyMod.computeRetryDelayMs(0, true, 0.5);
    expect(harmonyDelay).toBeGreaterThanOrEqual(125);
    expect(harmonyDelay).toBeLessThanOrEqual(250);
    const cursors = new harmonyMod.XopcCursors();
    cursors.add('run:harmony-1', 0);
    expect(cursors.accept('run:harmony-1', 3)).toBe(true);
    expect(cursors.seqOf('run:harmony-1')).toBe(3);

    // 4. Four-client parity file & invariant check
    const parity = inspectFourClientParity(repoRoot);
    for (const entry of parity.connectionSm) {
      expect(
        entry.exists,
        `Missing connection SM files for ${entry.client}: ${entry.missingPaths.join(', ')}`,
      ).toBe(true);
      expect(
        entry.notes,
        `Connection SM parity issues for ${entry.client}: ${entry.notes.join('; ')}`,
      ).toEqual([]);
    }
  });
});
