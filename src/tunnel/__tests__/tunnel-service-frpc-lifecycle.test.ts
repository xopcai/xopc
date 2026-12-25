import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { TunnelBrokerError } from '../broker-client.js';
import type { FrpcProcessHandle } from '../frpc-process.js';
import type { PersistedTunnelState, TunnelRegistration } from '../tunnel-types.js';

const mocks = vi.hoisted(() => ({
  spawnFrpcProcess: vi.fn(),
  ensureFrpcBinary: vi.fn(async () => '/tmp/frpc'),
}));

vi.mock('../frpc-process.js', () => ({
  spawnFrpcProcess: mocks.spawnFrpcProcess,
}));

vi.mock('../frpc-binary.js', () => ({
  ensureFrpcBinary: mocks.ensureFrpcBinary,
  publishFrpcPathForProcess: vi.fn(),
  clearFrpcPathForProcess: vi.fn(),
}));

import { TunnelService } from '../tunnel-service.js';

type FakeHandle = FrpcProcessHandle & {
  exit(code?: number | null, signal?: NodeJS.Signals | null): void;
};

function createHandle(pid: number): FakeHandle {
  let exitHandler: ((code: number | null, signal: NodeJS.Signals | null) => void) | undefined;
  const handle: FakeHandle = {
    pid,
    waitForLoginSuccess: Promise.resolve(),
    onExit: (handler) => {
      exitHandler = handler;
    },
    kill: vi.fn(async () => {
      exitHandler?.(null, 'SIGTERM');
    }),
    exit: (code = 1, signal = null) => {
      exitHandler?.(code, signal);
    },
  };
  return handle;
}

const persistedState: PersistedTunnelState = {
  tunnelId: 't_lifecycle',
  tunnelToken: 'tunnel-token',
  subdomain: 'lifecycle',
  publicUrl: 'https://lifecycle.frp.xopc.ai',
  frpcAuthToken: 'frpc-token',
  registeredAt: new Date().toISOString(),
  enabled: true,
};

describe('TunnelService frpc lifecycle', () => {
  let previousStateDir: string | undefined;
  let stateDir: string;

  const up = () => Response.json({ status: 'ok', ready: true });
  const missing = () => new Response('<title>Not Found</title>', { status: 404 });

  beforeEach(() => {
    previousStateDir = process.env.XOPC_STATE_DIR;
    stateDir = mkdtempSync(join(tmpdir(), 'xopc-tunnel-lifecycle-'));
    process.env.XOPC_STATE_DIR = stateDir;
    mocks.spawnFrpcProcess.mockReset();
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => up());
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
    if (previousStateDir === undefined) delete process.env.XOPC_STATE_DIR;
    else process.env.XOPC_STATE_DIR = previousStateDir;
    rmSync(stateDir, { recursive: true, force: true });
  });

  it('does not reconnect when replacing the current frpc handle intentionally', async () => {
    const first = createHandle(101);
    const second = createHandle(102);
    mocks.spawnFrpcProcess.mockReturnValueOnce(first).mockReturnValueOnce(second);

    const service = new TunnelService();
    const reconnect = vi.fn().mockResolvedValue(undefined);
    const internal = service as unknown as {
      spawnAndWait(
        frpcBin: string,
        configPath: string,
        broker: { heartbeat: () => Promise<void> },
        state: PersistedTunnelState,
        heartbeatIntervalMs: number,
      ): Promise<void>;
      scheduleReconnect: typeof reconnect;
    };
    internal.scheduleReconnect = reconnect;
    const broker = { heartbeat: vi.fn().mockResolvedValue(undefined) };

    await internal.spawnAndWait('/tmp/frpc', '/tmp/first.toml', broker, persistedState, 30_000);
    await internal.spawnAndWait('/tmp/frpc', '/tmp/second.toml', broker, persistedState, 30_000);

    expect(first.kill).toHaveBeenCalledOnce();
    expect(reconnect).not.toHaveBeenCalled();

    await service.stop();
  });

  it('kills a child that fails login without starting a competing reconnect loop', async () => {
    const handle = createHandle(301);
    handle.waitForLoginSuccess = Promise.reject(new Error('frpc login timeout'));
    mocks.spawnFrpcProcess.mockReturnValueOnce(handle);
    const service = new TunnelService();
    const reconnect = vi.fn();
    const internal = service as unknown as {
      spawnAndWait(bin: string, path: string, broker: { heartbeat: () => Promise<void> }, state: PersistedTunnelState, interval: number): Promise<void>;
      scheduleReconnect: typeof reconnect;
    };
    internal.scheduleReconnect = reconnect;
    await expect(internal.spawnAndWait('/tmp/frpc', '/tmp/config.toml',
      { heartbeat: vi.fn() }, persistedState, 30_000)).rejects.toThrow('frpc login timeout');
    expect(handle.kill).toHaveBeenCalledOnce();
    expect(service.getStatus().frpcPid).toBeNull();
    expect(reconnect).not.toHaveBeenCalled();
    await service.stop();
  });

  it('reconnects when the active frpc handle exits unexpectedly', async () => {
    const handle = createHandle(201);
    mocks.spawnFrpcProcess.mockReturnValueOnce(handle);

    const service = new TunnelService();
    const reconnect = vi.fn().mockResolvedValue(undefined);
    const internal = service as unknown as {
      spawnAndWait(
        frpcBin: string,
        configPath: string,
        broker: { heartbeat: () => Promise<void> },
        state: PersistedTunnelState,
        heartbeatIntervalMs: number,
      ): Promise<void>;
      scheduleReconnect: typeof reconnect;
    };
    internal.scheduleReconnect = reconnect;
    const broker = { heartbeat: vi.fn().mockResolvedValue(undefined) };

    await internal.spawnAndWait('/tmp/frpc', '/tmp/current.toml', broker, persistedState, 30_000);
    handle.exit(1);

    expect(reconnect).toHaveBeenCalledOnce();
    await service.stop();
  });

  it('waits for the public gateway and replaces an frpc handle that stays alive while the route is missing', async () => {
    vi.useFakeTimers();
    const first = createHandle(401);
    const replacement = createHandle(402);
    mocks.spawnFrpcProcess.mockReturnValueOnce(first).mockReturnValueOnce(replacement);
    const publicFetch = vi.mocked(fetch);
    publicFetch.mockResolvedValueOnce(missing());
    const service = new TunnelService();
    const internal = service as unknown as {
      spawnAndWait(bin: string, path: string, broker: { heartbeat: () => Promise<void> }, state: PersistedTunnelState, interval: number): Promise<void>;
    };
    const broker = { heartbeat: vi.fn().mockResolvedValue(undefined) };
    const started = internal.spawnAndWait('/tmp/frpc', '/tmp/current.toml', broker, persistedState, 30_000);
    await vi.advanceTimersByTimeAsync(0);
    expect(broker.heartbeat).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1000);
    await started;
    expect(publicFetch).toHaveBeenCalledWith(new URL('/api/health', persistedState.publicUrl), expect.objectContaining({ redirect: 'error' }));

    publicFetch.mockResolvedValueOnce(missing()).mockImplementationOnce(async () => up());
    await vi.advanceTimersByTimeAsync(20_000);
    expect(first.kill).not.toHaveBeenCalled();

    publicFetch.mockResolvedValueOnce(missing()).mockResolvedValueOnce(missing()).mockResolvedValueOnce(missing());
    await vi.advanceTimersByTimeAsync(30_000);
    expect(service.getStatus().state).toBe('reconnecting');
    await vi.advanceTimersByTimeAsync(1000);
    expect(first.kill).toHaveBeenCalledOnce();
    expect(mocks.spawnFrpcProcess).toHaveBeenLastCalledWith('/tmp/frpc', '/tmp/current.toml');
    expect(service.getStatus()).toMatchObject({ state: 'connected', frpcPid: 402, lastError: null });
    await service.stop();
  });

  it('keeps retrying beyond 5 failed reconnect attempts and recovers when network returns', async () => {
    vi.useFakeTimers();
    const initial = createHandle(501);
    const recovered = createHandle(599);

    mocks.spawnFrpcProcess.mockReturnValueOnce(initial);
    for (let i = 0; i < 6; i++) {
      mocks.spawnFrpcProcess.mockImplementationOnce(() => {
        const h = createHandle(510 + i);
        h.waitForLoginSuccess = Promise.reject(new Error('network unreachable'));
        return h;
      });
    }
    mocks.spawnFrpcProcess.mockReturnValueOnce(recovered);

    const service = new TunnelService();
    const internal = service as unknown as {
      spawnAndWait(bin: string, path: string, broker: { heartbeat: () => Promise<void> }, state: PersistedTunnelState, interval: number): Promise<void>;
    };
    const broker = { heartbeat: vi.fn().mockResolvedValue(undefined) };

    await internal.spawnAndWait('/tmp/frpc', '/tmp/current.toml', broker, persistedState, 30_000);
    initial.exit(1);

    // 6 failed attempts with exponential backoff: 1s, 2s, 4s, 8s, 16s, 32s (total 63s),
    // then 7th attempt after 60s cap succeeds.
    for (const stepMs of [1_000, 2_000, 4_000, 8_000, 16_000, 32_000]) {
      await vi.advanceTimersByTimeAsync(stepMs);
      expect(service.getStatus().state).toBe('reconnecting');
    }

    await vi.advanceTimersByTimeAsync(60_000);
    expect(service.getStatus()).toMatchObject({ state: 'connected', frpcPid: 599, lastError: null });
    expect(service.canAutoRecover()).toBe(true);
    await service.stop();
  });

  it('renews an expired lease (410) during reconnect and retries if registration fails transiently', async () => {
    vi.useFakeTimers();
    const initial = createHandle(601);
    const replacement = createHandle(602);
    mocks.spawnFrpcProcess.mockReturnValueOnce(initial).mockReturnValueOnce(replacement);

    const renewedReg: TunnelRegistration = {
      tunnelId: 't_renewed',
      tunnelToken: 'renewed-token',
      subdomain: 'lifecycle',
      publicUrl: 'https://lifecycle.frp.xopc.ai',
      frpc: {
        serverAddr: 'frp.xopc.ai',
        serverPort: 7000,
        authToken: 'renewed-frpc-token',
        proxyName: 'gw-renewed',
        subdomain: 'lifecycle',
      },
      expiresAt: '2099-01-01T00:00:00.000Z',
      heartbeatIntervalMs: 30_000,
    };

    const service = new TunnelService();
    service.setIngressPort(23891);
    service.configure({
      brokerUrl: 'https://frp.xopc.ai/api',
      registrationSecret: 'valid-key',
      autoStart: true,
      gatewayHost: '127.0.0.1',
      frpSubdomainHost: 'frp.xopc.ai',
    });

    const broker = {
      heartbeat: vi.fn()
        .mockResolvedValueOnce(undefined) // initial heartbeat after first spawn
        .mockRejectedValueOnce(new TunnelBrokerError(410, 'Lease expired')) // reconnect attempt 1 check
        .mockResolvedValue(undefined), // after renewed spawn
      register: vi.fn()
        .mockRejectedValueOnce(new Error('Temporary DNS failure'))
        .mockResolvedValueOnce(renewedReg),
    };

    const internal = service as unknown as {
      spawnAndWait(bin: string, path: string, b: typeof broker, state: PersistedTunnelState, interval: number): Promise<void>;
    };

    await internal.spawnAndWait('/tmp/frpc', '/tmp/old.toml', broker, persistedState, 30_000);
    initial.exit(1);

    // Attempt 1 (1s): heartbeat returns 410, register fails transiently -> stays reconnecting.
    await vi.advanceTimersByTimeAsync(1_000);
    expect(broker.register).toHaveBeenCalledTimes(1);
    expect(service.getStatus().state).toBe('reconnecting');

    // Attempt 2 (2s): register succeeds, writes fresh config and reconnects.
    await vi.advanceTimersByTimeAsync(2_000);
    expect(broker.register).toHaveBeenCalledTimes(2);
    expect(mocks.spawnFrpcProcess).toHaveBeenLastCalledWith('/tmp/frpc', expect.stringContaining('frpc-t_renewed.toml'));
    expect(service.getStatus()).toMatchObject({ state: 'connected', frpcPid: 602, lastError: null });
    await service.stop();
  });

  it('retries transiently when heartbeat 410 renewal fails and stops on 401 auth revocation', async () => {
    vi.useFakeTimers();
    const initial = createHandle(701);
    const renewed = createHandle(702);
    mocks.spawnFrpcProcess.mockReturnValueOnce(initial).mockReturnValueOnce(renewed);

    const renewedReg: TunnelRegistration = {
      tunnelId: 't_hb410',
      tunnelToken: 'hb410-token',
      subdomain: 'lifecycle',
      publicUrl: 'https://lifecycle.frp.xopc.ai',
      frpc: {
        serverAddr: 'frp.xopc.ai',
        serverPort: 7000,
        authToken: 'hb410-frpc-token',
        proxyName: 'gw-hb410',
        subdomain: 'lifecycle',
      },
      expiresAt: '2099-01-01T00:00:00.000Z',
      heartbeatIntervalMs: 30_000,
    };

    const service = new TunnelService();
    service.setIngressPort(23891);
    service.configure({
      brokerUrl: 'https://frp.xopc.ai/api',
      registrationSecret: 'valid-key',
      autoStart: true,
      gatewayHost: '127.0.0.1',
      frpSubdomainHost: 'frp.xopc.ai',
    });

    const broker = {
      heartbeat: vi.fn()
        .mockResolvedValueOnce(undefined) // initial tick
        .mockRejectedValueOnce(new TunnelBrokerError(410, 'Lease expired')) // 30s tick triggers immediate renewal
        .mockResolvedValueOnce(undefined) // tick after renewed spawn
        .mockRejectedValueOnce(new TunnelBrokerError(401, 'Revoked')), // next 30s tick revokes auth
      register: vi.fn()
        .mockRejectedValueOnce(new Error('Network offline'))
        .mockResolvedValueOnce(renewedReg),
    };

    const internal = service as unknown as {
      spawnAndWait(bin: string, path: string, b: typeof broker, state: PersistedTunnelState, interval: number): Promise<void>;
    };

    await internal.spawnAndWait('/tmp/frpc', '/tmp/old.toml', broker, persistedState, 30_000);

    // 30s heartbeat returns 410 -> immediate attempt 1 fails transiently -> retries after 2s and succeeds.
    await vi.advanceTimersByTimeAsync(30_000);
    expect(broker.register).toHaveBeenCalledTimes(1);
    expect(service.getStatus().state).toBe('reconnecting');

    await vi.advanceTimersByTimeAsync(2_000);
    expect(broker.register).toHaveBeenCalledTimes(2);
    expect(service.getStatus()).toMatchObject({ state: 'connected', frpcPid: 702 });

    // Next heartbeat returns 401 -> fatal auth revocation, stops auto-recovery.
    await vi.advanceTimersByTimeAsync(30_000);
    expect(service.getStatus()).toMatchObject({ state: 'error', lastError: 'TUNNEL_AUTH_REVOKED' });
    expect(service.canAutoRecover()).toBe(false);
    await service.stop();
  });

  it('nudgeReconnect wakes a sleeping backoff immediately and reconnects stale connected tunnels', async () => {
    vi.useFakeTimers();
    const first = createHandle(801);
    const recovered = createHandle(803);
    const afterStale = createHandle(804);

    mocks.spawnFrpcProcess
      .mockReturnValueOnce(first)
      .mockImplementationOnce(() => {
        const failed = createHandle(802);
        failed.waitForLoginSuccess = Promise.reject(new Error('still offline'));
        return failed;
      })
      .mockReturnValueOnce(recovered)
      .mockReturnValueOnce(afterStale);

    const service = new TunnelService();
    const broker = { heartbeat: vi.fn().mockResolvedValue(undefined) };
    const internal = service as unknown as {
      spawnAndWait(bin: string, path: string, b: typeof broker, state: PersistedTunnelState, interval: number): Promise<void>;
    };

    await internal.spawnAndWait('/tmp/frpc', '/tmp/current.toml', broker, persistedState, 30_000);
    first.exit(1);

    // Attempt 1 fails after 1s; loop enters 2s sleep for attempt 2.
    await vi.advanceTimersByTimeAsync(1_000);
    expect(service.getStatus().state).toBe('reconnecting');

    // Nudge immediately wakes the sleeping backoff without waiting 2s.
    const woke = await service.nudgeReconnect();
    expect(woke.action).toBe('woke_reconnect');
    await vi.advanceTimersByTimeAsync(0);
    expect(service.getStatus()).toMatchObject({ state: 'connected', frpcPid: 803 });

    // Now simulate system resume where public route is dead while state is still connected.
    const publicFetch = vi.mocked(fetch);
    publicFetch
      .mockResolvedValueOnce(missing())
      .mockResolvedValueOnce(missing())
      .mockImplementation(async () => up());

    const nudgePromise = service.nudgeReconnect();
    await vi.advanceTimersByTimeAsync(1_000);
    const result = await nudgePromise;
    expect(result.action).toBe('triggered_reconnect');
    await vi.advanceTimersByTimeAsync(0);
    expect(service.getStatus()).toMatchObject({ state: 'connected', frpcPid: 804 });
    await service.stop();
  });
});
