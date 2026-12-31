// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { RealtimeEventPayload } from '@xopcai/realtime-protocol';
import { useGatewayStore } from '@/stores/gateway-store';
import { useGatewayRealtimeStore } from '@/stores/gateway-realtime-store';

function registrationGate() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}

const realtimeMock = vi.hoisted(() => ({
  instances: [] as Array<{
    options: Record<string, unknown>;
    subscriptions: Array<{ topic: string; afterSeq?: number }>;
    connect: ReturnType<typeof vi.fn>;
    setEndpoint: ReturnType<typeof vi.fn>;
    disconnect: ReturnType<typeof vi.fn>;
    reconnect: ReturnType<typeof vi.fn>;
    retryNow: ReturnType<typeof vi.fn>;
    resume: ReturnType<typeof vi.fn>;
    wakeup: ReturnType<typeof vi.fn>;
    setNetworkStatus: ReturnType<typeof vi.fn>;
  }>,
}));

vi.mock('@xopcai/realtime-client', () => ({
  RealtimeConnectionError: class RealtimeConnectionError extends Error {
    constructor(
      message: string,
      readonly retryable: boolean,
      readonly blockedReason?: string,
    ) {
      super(message);
    }
  },
  RealtimeClient: class MockRealtimeClient {
    readonly subscriptions: Array<{ topic: string; afterSeq?: number }> = [];
    readonly disconnect = vi.fn();
    readonly reconnect = vi.fn();
    readonly retryNow = vi.fn();
    readonly resume = vi.fn();
    readonly wakeup = vi.fn();
    readonly setNetworkStatus = vi.fn();

    constructor(readonly options: Record<string, unknown>) {
      realtimeMock.instances.push(this);
    }

    subscribe(topic: string, afterSeq?: number) {
      this.subscriptions.push({ topic, afterSeq });
    }

    unsubscribe() {}
    readonly connect = vi.fn();
    readonly setEndpoint = vi.fn();
    clearEndpoint() {}
    sendEndpointMessage() {}
  },
}));

import {
  attachGatewayRealtimeEndpoint,
  prepareGatewayRealtimeEndpoint,
  reconnectGatewayRealtime,
  setGatewayNetworkStatus,
  startGatewayRealtime,
  stopGatewayRealtime,
  subscribeRealtimeTopic,
  wakeupGatewayRealtime,
} from '@/features/gateway/gateway-realtime';

function emit(event: RealtimeEventPayload): unknown {
  const instance = realtimeMock.instances.at(-1);
  const onEvent = instance?.options.onEvent as ((value: RealtimeEventPayload) => unknown) | undefined;
  return onEvent?.(event);
}

function event(seq: number): RealtimeEventPayload {
  return {
    topic: 'run:r1',
    seq,
    event: 'assistant_delta',
    data: { payload: { delta: String(seq) } },
  };
}

describe('gateway realtime topic multiplexing', () => {
  const cleanups: Array<() => void> = [];

  beforeEach(() => {
    realtimeMock.instances.length = 0;
    sessionStorage.clear();
    useGatewayRealtimeStore.setState({ connectionState: 'idle', error: null });
    startGatewayRealtime();
  });

  afterEach(() => {
    for (const cleanup of cleanups.splice(0)) cleanup();
    stopGatewayRealtime();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('waits for registration, replays bootstrap cursors and refreshes only on reconnect', async () => {
    const refresh = vi.fn();
    window.addEventListener('gateway-realtime-connected', refresh);
    cleanups.push(() => window.removeEventListener('gateway-realtime-connected', refresh));
    const ready = registrationGate();
    cleanups.push(prepareGatewayRealtimeEndpoint(ready.promise));
    useGatewayStore.setState({ realtimeCursors: { gateway: 7, sessions: 11, 'resources:automations': 0 } });
    startGatewayRealtime();
    const client = realtimeMock.instances.at(-1)!;
    expect(client.connect).not.toHaveBeenCalled();
    cleanups.push(attachGatewayRealtimeEndpoint({} as Parameters<typeof attachGatewayRealtimeEndpoint>[0]));
    ready.resolve();
    await ready.promise;
    expect(client.setEndpoint).toHaveBeenCalledBefore(client.connect);
    expect(client.connect).toHaveBeenCalledTimes(1);
    expect(client.subscriptions).toContainEqual({ topic: 'gateway', afterSeq: 7 });
    expect(client.subscriptions).toContainEqual({ topic: 'sessions', afterSeq: 11 });
    const state = client.options.onStateChange as (state: string) => void;
    state('connected');
    expect(refresh).not.toHaveBeenCalled();
    state('reconnecting');
    state('connected');
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it('does not leave chat blocked by a slow device or connect a disposed client', async () => {
    vi.useFakeTimers();
    try {
      const ready = registrationGate();
      cleanups.push(prepareGatewayRealtimeEndpoint(ready.promise));
      const stop = startGatewayRealtime();
      const disposed = realtimeMock.instances.at(-1)!;
      stop();
      startGatewayRealtime();
      const client = realtimeMock.instances.at(-1)!;
      await vi.advanceTimersByTimeAsync(5_000);
      expect(client.connect).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(3_000);
      expect(client.connect).toHaveBeenCalledTimes(1);
      ready.resolve();
      await ready.promise;
      expect(disposed.connect).not.toHaveBeenCalled();
      expect(client.connect).toHaveBeenCalledTimes(1);
    } finally { vi.useRealTimers(); }
  });

  it('replays for a late listener without duplicating events for an existing listener', () => {
    const first = vi.fn();
    const second = vi.fn();
    cleanups.push(subscribeRealtimeTopic('run:r1', { onEvent: first }, 0));
    emit(event(1));
    emit(event(2));

    cleanups.push(subscribeRealtimeTopic('run:r1', { onEvent: second }, 0));
    const client = realtimeMock.instances.at(-1);
    expect(client?.subscriptions.filter(({ topic }) => topic === 'run:r1')).toEqual([
      { topic: 'run:r1', afterSeq: 0 },
      { topic: 'run:r1', afterSeq: 0 },
    ]);

    emit(event(1));
    emit(event(2));
    emit(event(3));

    expect(first.mock.calls.map(([value]) => value.seq)).toEqual([1, 2, 3]);
    expect(second.mock.calls.map(([value]) => value.seq)).toEqual([1, 2, 3]);
  });

  it('rewinds topicCursors when a late listener joins from an earlier seq so reconnect replays from the lower cursor', () => {
    cleanups.push(subscribeRealtimeTopic('run:r1', { onEvent: vi.fn() }, 0));
    emit(event(1));
    emit(event(2));

    cleanups.push(subscribeRealtimeTopic('run:r1', { onEvent: vi.fn() }, 0));
    startGatewayRealtime();

    const restarted = realtimeMock.instances.at(-1);
    expect(restarted?.subscriptions).toContainEqual({ topic: 'run:r1', afterSeq: 0 });
  });

  it('reuses the latest delivered cursor when the shared client restarts', () => {
    cleanups.push(subscribeRealtimeTopic('run:r1', { onEvent: vi.fn() }, 0));
    emit(event(7));

    startGatewayRealtime();

    const restarted = realtimeMock.instances.at(-1);
    expect(restarted?.subscriptions).toContainEqual({ topic: 'run:r1', afterSeq: 7 });
  });

  it('delivers events from the replacement Gateway after the sequence resets', async () => {
    const onEvent = vi.fn();
    const onGap = vi.fn();
    cleanups.push(subscribeRealtimeTopic('run:r1', { onEvent, onGap }, 0));
    emit(event(7));
    const client = realtimeMock.instances.at(-1)!;
    const gap = { topic: 'run:r1', requestedSeq: 7, earliestSeq: 1, recoverable: false };
    await (client.options.onGap as (gap: object) => Promise<void>)(gap);
    emit(event(1));
    expect(onGap).toHaveBeenCalledWith(gap);
    expect(onEvent.mock.calls.map(([value]) => value.seq)).toEqual([7, 1]);
  });

  it('isolates a failing topic listener from other consumers', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const healthy = vi.fn();
    cleanups.push(subscribeRealtimeTopic('run:r1', {
      onEvent: () => {
        throw new Error('consumer failed');
      },
    }, 0));
    cleanups.push(subscribeRealtimeTopic('run:r1', { onEvent: healthy }, 0));

    expect(() => emit(event(1))).not.toThrow();
    expect(healthy).toHaveBeenCalledOnce();
    expect(error).toHaveBeenCalledOnce();
  });

  it('does not advance topic or registration cursor when a listener fails or returns false', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    let shouldFail = true;
    const listener = vi.fn((ev: RealtimeEventPayload) => {
      if (shouldFail && ev.seq === 2) throw new Error('apply failed');
      if (ev.seq === 3) return false;
      return true;
    });
    cleanups.push(subscribeRealtimeTopic('run:r1', { onEvent: listener }, 0));

    expect(emit(event(1))).toBe(true);
    expect(emit(event(2))).toBe(false);
    expect(emit(event(3))).toBe(false);

    // Cursor remains at 1 so restarting or replaying seq 2 is NOT filtered out.
    startGatewayRealtime();
    const restarted = realtimeMock.instances.at(-1);
    expect(restarted?.subscriptions).toContainEqual({ topic: 'run:r1', afterSeq: 1 });

    shouldFail = false;
    expect(emit(event(2))).toBe(true);
    expect(listener.mock.calls.filter(([v]) => v.seq === 2)).toHaveLength(2);
  });

  it('withholds cursor commit and rethrows when onGap rejects, and ignores stale client completions', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    let rejectNextGap = true;
    let resolveStaleGap: (() => void) | undefined;
    cleanups.push(subscribeRealtimeTopic('run:r1', {
      onEvent: vi.fn(),
      onGap: () => {
        if (rejectNextGap) return Promise.reject(new Error('history sync failed'));
        return new Promise<void>((resolve) => { resolveStaleGap = resolve; });
      },
    }, 0));
    emit(event(7));

    const firstClient = realtimeMock.instances.at(-1)!;
    const gap = { topic: 'run:r1', requestedSeq: 7, earliestSeq: 2, recoverable: false };
    await expect((firstClient.options.onGap as (gap: object) => Promise<void>)(gap)).rejects.toThrow('history sync failed');

    // Cursor must still be 7, not earliestSeq - 1 (1).
    startGatewayRealtime();
    expect(realtimeMock.instances.at(-1)?.subscriptions).toContainEqual({ topic: 'run:r1', afterSeq: 7 });

    // Stale client callbacks after replacement must be ignored.
    (firstClient.options.onStateChange as (s: string, e?: string) => void)('error', 'stale error');
    expect(useGatewayRealtimeStore.getState().connectionState).toBe('connecting');

    // Stale onGap completion from old client must not overwrite topicCursors.
    rejectNextGap = false;
    const secondClient = realtimeMock.instances.at(-1)!;
    const pendingGap = (secondClient.options.onGap as (gap: object) => Promise<void>)(gap);
    startGatewayRealtime();
    resolveStaleGap?.();
    await pendingGap;

    const thirdClient = realtimeMock.instances.at(-1)!;
    expect(thirdClient.subscriptions).toContainEqual({ topic: 'run:r1', afterSeq: 7 });
  });

  it('routes reconnectGatewayRealtime through retryNow and delegates wakeup and network signals', () => {
    const client = realtimeMock.instances.at(-1)!;

    reconnectGatewayRealtime();
    expect(client.retryNow).toHaveBeenCalledOnce();
    expect(client.reconnect).not.toHaveBeenCalled();

    wakeupGatewayRealtime('application-active-long');
    expect(client.wakeup).toHaveBeenCalledWith('application-active-long');

    setGatewayNetworkStatus('offline');
    expect(client.setNetworkStatus).toHaveBeenCalledWith('offline');
  });

  it('wires checkHost to /api/health with cache: no-store without throwing on HTTP errors', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce({ ok: true, headers: new Headers() })
      .mockResolvedValueOnce({ ok: false, headers: new Headers() })
      .mockRejectedValueOnce(new Error('offline'));
    vi.stubGlobal('fetch', fetchMock);

    const client = realtimeMock.instances.at(-1)!;
    const checkHost = client.options.checkHost as (signal: AbortSignal) => Promise<boolean>;
    const signal = new AbortController().signal;

    await expect(checkHost(signal)).resolves.toBe(true);
    expect(fetchMock).toHaveBeenCalledWith(expect.stringContaining('/api/health'), {
      method: 'GET',
      cache: 'no-store',
      credentials: 'same-origin',
      headers: expect.objectContaining({
        'X-Xopc-Client-Kind': 'web',
        'X-Xopc-Client-Platform': 'web',
      }),
      signal,
    });
    await expect(checkHost(signal)).resolves.toBe(false);
    await expect(checkHost(signal)).resolves.toBe(false);
  });
});
