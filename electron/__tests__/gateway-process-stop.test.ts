import { EventEmitter } from 'node:events';
import type { ChildProcess } from 'node:child_process';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => {
  const listeners = new Map<string, Set<() => void>>();
  return {
    spawn: vi.fn(),
    spawnSync: vi.fn(),
    powerMonitor: {
      on(event: string, listener: () => void) {
        const set = listeners.get(event) ?? new Set<() => void>();
        set.add(listener);
        listeners.set(event, set);
      },
      removeListener(event: string, listener: () => void) {
        listeners.get(event)?.delete(listener);
      },
      emit(event: string) {
        for (const listener of [...(listeners.get(event) ?? [])]) listener();
      },
      removeAllListeners() {
        listeners.clear();
      },
    },
  };
});

vi.mock('node:child_process', () => ({ spawn: mocks.spawn, spawnSync: mocks.spawnSync }));

vi.mock('electron', () => ({
  app: {
    getAppPath: () => process.cwd(),
    isPackaged: false,
  },
  powerMonitor: mocks.powerMonitor,
  safeStorage: { isEncryptionAvailable: () => false },
}));

import { registerEmbeddedGatewayRuntime, registerGatewayConnection, spawnGatewayProcess, stopGatewayProcessAndWait } from '../gateway-process.js';

class FakeChildProcess extends EventEmitter {
  pid = 12345;
  exitCode: number | null = null;
  signalCode: NodeJS.Signals | null = null;
  stdout = null;
  stderr = null;
  readonly killSignals: Array<NodeJS.Signals | undefined> = [];

  constructor(private readonly exitOnSigterm: boolean) {
    super();
  }

  kill(signal?: NodeJS.Signals): boolean {
    this.killSignals.push(signal);
    if (signal === 'SIGKILL' || ((!signal || signal === 'SIGTERM') && this.exitOnSigterm)) {
      this.signalCode = signal ?? 'SIGTERM';
      queueMicrotask(() => this.emit('exit', null, signal));
    }
    return true;
  }
}

function spawnFakeGateway(child: FakeChildProcess, onUnexpectedExit?: () => void): void {
  mocks.spawn.mockReturnValue(child as unknown as ChildProcess);
  spawnGatewayProcess({
    configPath: '/tmp/xopc-test/xopc.json',
    workspacePath: '/tmp/xopc-test/workspace',
    port: 18790,
    bind: 'loopback',
    onUnexpectedExit,
  });
}

describe('embedded gateway shutdown', () => {
  beforeEach(() => {
    mocks.spawn.mockReset();
    mocks.spawnSync.mockReset();
    vi.stubGlobal('process', { ...process, platform: 'darwin' });
  });
  afterEach(() => {
    registerGatewayConnection({ port: 18790, token: 'test' });
    mocks.powerMonitor.removeAllListeners();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('cancels pending crash recovery when the desktop stops the Gateway', async () => {
    vi.useFakeTimers();
    const child = new FakeChildProcess(true);
    const onUnexpectedExit = vi.fn();
    spawnFakeGateway(child, onUnexpectedExit);
    registerEmbeddedGatewayRuntime({ port: 18790, authToken: 'test', bind: 'loopback',
      configPath: '/tmp/xopc-test/xopc.json', workspacePath: '/tmp/xopc-test/workspace', onUnexpectedExit });
    child.signalCode = 'SIGKILL';
    child.emit('exit', null, 'SIGKILL');

    await stopGatewayProcessAndWait();
    await vi.advanceTimersByTimeAsync(15_000);

    expect(mocks.spawn).toHaveBeenCalledOnce();
    expect(onUnexpectedExit).not.toHaveBeenCalled();
  });

  it('reports the crash only after three failed recovery attempts', async () => {
    vi.useFakeTimers();
    const child = new FakeChildProcess(true);
    const onUnexpectedExit = vi.fn();
    spawnFakeGateway(child, onUnexpectedExit);
    registerEmbeddedGatewayRuntime({ port: 18790, authToken: 'test', bind: 'loopback',
      configPath: '/tmp/xopc-test/xopc.json', workspacePath: '/tmp/xopc-test/workspace', onUnexpectedExit });
    mocks.spawn.mockImplementation(() => { throw new Error('spawn failed'); });
    child.signalCode = 'SIGKILL';
    child.emit('exit', null, 'SIGKILL');

    await vi.advanceTimersByTimeAsync(13_999);
    expect(mocks.spawn).toHaveBeenCalledTimes(3);
    expect(onUnexpectedExit).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(mocks.spawn).toHaveBeenCalledTimes(4);
    expect(onUnexpectedExit).toHaveBeenCalledExactlyOnceWith(null, 'SIGKILL');
  });

  it('rejects an unconfirmed shutdown and retains the owned handle for cleanup', async () => {
    vi.useFakeTimers();
    const child = new FakeChildProcess(false);
    child.kill = vi.fn(() => false);
    spawnFakeGateway(child);
    const stopped = expect(stopGatewayProcessAndWait(10)).rejects.toThrow('did not exit');
    await vi.advanceTimersByTimeAsync(2010);
    await stopped;
    child.kill = vi.fn(() => {
      child.signalCode = 'SIGKILL';
      queueMicrotask(() => child.emit('exit', null, 'SIGKILL'));
      return true;
    });
    await stopGatewayProcessAndWait(10);
    expect(child.kill).toHaveBeenCalledWith('SIGTERM');
  });

  it('waits for a graceful SIGTERM exit', async () => {
    const child = new FakeChildProcess(true);
    spawnFakeGateway(child);

    await stopGatewayProcessAndWait(50);

    expect(child.killSignals).toEqual(['SIGTERM']);
  });

  it('escalates to SIGKILL when the child ignores SIGTERM', async () => {
    const child = new FakeChildProcess(false);
    spawnFakeGateway(child);

    await stopGatewayProcessAndWait(10);

    expect(child.killSignals).toEqual(['SIGTERM', 'SIGKILL']);
  });

  it('stops the owned Windows process tree without opening a console', async () => {
    vi.stubGlobal('process', { ...process, platform: 'win32' });
    const child = new FakeChildProcess(true);
    spawnFakeGateway(child);
    mocks.spawnSync.mockImplementation(() => {
      child.signalCode = 'SIGKILL';
      queueMicrotask(() => child.emit('exit', null, 'SIGKILL'));
      return { status: 0 };
    });
    await stopGatewayProcessAndWait(50);
    expect(mocks.spawnSync).toHaveBeenCalledWith('taskkill', ['/PID', '12345', '/T', '/F'],
      expect.objectContaining({ windowsHide: true, stdio: 'ignore', timeout: 5000 }));
    expect(child.killSignals).toEqual([]);
  });

  it.each([{ status: 1 }, { status: null, error: new Error('taskkill unavailable') }])('falls back when Windows taskkill fails: %j', async result => {
    vi.stubGlobal('process', { ...process, platform: 'win32' });
    const child = new FakeChildProcess(true);
    spawnFakeGateway(child);
    mocks.spawnSync.mockReturnValue(result);
    await stopGatewayProcessAndWait(50);
    expect(child.killSignals).toEqual([undefined]);
  });

  it('requests in-band HTTP graceful shutdown with launch secret before killing on Windows', async () => {
    vi.stubGlobal('process', { ...process, platform: 'win32' });
    const child = new FakeChildProcess(true);
    spawnFakeGateway(child);
    registerEmbeddedGatewayRuntime({
      port: 18790,
      authToken: 'test-token',
      bind: 'loopback',
      configPath: '/tmp/xopc-test/xopc.json',
      workspacePath: '/tmp/xopc-test/workspace',
    });
    const fetchMock = vi.fn(async () => {
      child.exitCode = 0;
      queueMicrotask(() => child.emit('exit', 0, null));
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    });
    vi.stubGlobal('fetch', fetchMock);

    await stopGatewayProcessAndWait(200, 'restart', 'update');

    expect(fetchMock).toHaveBeenCalledWith(
      'http://127.0.0.1:18790/api/runtime/shutdown',
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({
          Authorization: 'Bearer test-token',
          'x-xopc-launch-secret': expect.any(String),
        }),
        body: JSON.stringify({ mode: 'restart', reason: 'update' }),
      }),
    );
    expect(mocks.spawnSync).not.toHaveBeenCalled();
  });

  it('escalates directly to SIGKILL when in-band graceful shutdown times out on Unix', async () => {
    vi.useFakeTimers();
    const child = new FakeChildProcess(false);
    spawnFakeGateway(child);
    registerEmbeddedGatewayRuntime({
      port: 18790,
      authToken: 'test-token',
      bind: 'loopback',
      configPath: '/tmp/xopc-test/xopc.json',
      workspacePath: '/tmp/xopc-test/workspace',
    });
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    const stopping = stopGatewayProcessAndWait(7000, 'restart', 'update');
    await vi.advanceTimersByTimeAsync(3_000);
    await stopping;

    expect(child.killSignals).toEqual(['SIGKILL']);
  });

  it('pauses health-check kills during system suspend and post-resume grace period', async () => {
    vi.useFakeTimers();
    const child = new FakeChildProcess(true);
    spawnFakeGateway(child);
    const fetchMock = vi.fn(async () => { throw new Error('timeout'); });
    vi.stubGlobal('fetch', fetchMock);
    registerEmbeddedGatewayRuntime({
      port: 18790,
      authToken: 'test-token',
      bind: 'loopback',
      configPath: '/tmp/xopc-test/xopc.json',
      workspacePath: '/tmp/xopc-test/workspace',
    });

    await vi.advanceTimersByTimeAsync(20_000);
    expect(fetchMock).toHaveBeenCalledTimes(2);

    mocks.powerMonitor.emit('suspend');
    await vi.advanceTimersByTimeAsync(60_000);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(child.killSignals).toEqual([]);

    mocks.powerMonitor.emit('resume');
    // Failures inside the 30s resume grace window must not kill the Gateway.
    await vi.advanceTimersByTimeAsync(25_000);
    expect(child.killSignals).toEqual([]);

    // Once /health responds again, supervision stays healthy without restarting.
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ status: 'ok' }), { status: 200 }));
    await vi.advanceTimersByTimeAsync(15_000);
    expect(child.killSignals).toEqual([]);
    expect(mocks.spawn).toHaveBeenCalledOnce();
  });

  it('rescues a busy gateway when the final confirmation probe succeeds after 5 failed probes', async () => {
    vi.useFakeTimers();
    const child = new FakeChildProcess(true);
    spawnFakeGateway(child);
    let attempts = 0;
    const fetchMock = vi.fn(async () => {
      attempts += 1;
      if (attempts <= 5) throw new Error('busy');
      return new Response(JSON.stringify({ status: 'ok' }), { status: 200 });
    });
    vi.stubGlobal('fetch', fetchMock);
    registerEmbeddedGatewayRuntime({
      port: 18790,
      authToken: 'test-token',
      bind: 'loopback',
      configPath: '/tmp/xopc-test/xopc.json',
      workspacePath: '/tmp/xopc-test/workspace',
    });

    await vi.advanceTimersByTimeAsync(50_000);
    expect(attempts).toBe(6);
    expect(child.killSignals).toEqual([]);
    expect(mocks.spawn).toHaveBeenCalledOnce();
  });

  it('stops and recovers the gateway only after 5 failed probes and a failed confirmation probe', async () => {
    vi.useFakeTimers();
    const child = new FakeChildProcess(true);
    spawnFakeGateway(child);
    const fetchMock = vi.fn(async () => { throw new Error('unresponsive'); });
    vi.stubGlobal('fetch', fetchMock);
    registerEmbeddedGatewayRuntime({
      port: 18790,
      authToken: 'test-token',
      bind: 'loopback',
      configPath: '/tmp/xopc-test/xopc.json',
      workspacePath: '/tmp/xopc-test/workspace',
    });

    await vi.advanceTimersByTimeAsync(40_000);
    expect(child.killSignals).toEqual([]);

    await vi.advanceTimersByTimeAsync(10_000);
    expect(child.killSignals).toEqual(['SIGTERM']);
  });
});
