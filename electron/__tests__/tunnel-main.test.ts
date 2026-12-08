import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => {
  const listeners = new Map<string, Array<() => void>>();
  return {
    powerMonitor: {
      on(event: string, fn: () => void) {
        const list = listeners.get(event) ?? [];
        list.push(fn);
        listeners.set(event, list);
      },
      emit(event: string) {
        for (const fn of listeners.get(event) ?? []) fn();
      },
      removeAllListeners() {
        listeners.clear();
      },
    },
    updateTrayTunnelStatus: vi.fn(),
    networkInterfaces: vi.fn(),
  };
});

vi.mock('electron', () => ({
  powerMonitor: mocks.powerMonitor,
}));

vi.mock('../tray.js', () => ({
  updateTrayTunnelStatus: mocks.updateTrayTunnelStatus,
}));

vi.mock('node:os', () => ({
  networkInterfaces: mocks.networkInterfaces,
}));

import {
  registerTunnelPowerMonitor,
  resetTunnelMainStateForTests,
  setEmbeddedGatewayCredentials,
  startTunnelStatusPolling,
} from '../tunnel-main.js';

function wifiInterface(address: string) {
  return {
    en0: [{ address, netmask: '255.255.255.0', family: 'IPv4', mac: '00:00:00:00:00:00', internal: false, cidr: `${address}/24` }],
    lo0: [{ address: '127.0.0.1', netmask: '255.0.0.0', family: 'IPv4', mac: '00:00:00:00:00:00', internal: true, cidr: '127.0.0.1/8' }],
  };
}

describe('electron tunnel-main keep-alive hooks', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    mocks.powerMonitor.removeAllListeners();
    mocks.updateTrayTunnelStatus.mockReset();
    mocks.networkInterfaces.mockReturnValue(wifiInterface('192.168.1.10'));
    resetTunnelMainStateForTests();
    setEmbeddedGatewayCredentials(18790, 'secret-token');
  });

  afterEach(() => {
    resetTunnelMainStateForTests();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('triggers immediate and settled reconnect on system resume and unlock-screen', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      Response.json({ ok: true, action: 'woke_reconnect' }),
    );

    registerTunnelPowerMonitor();
    mocks.powerMonitor.emit('resume');
    await vi.advanceTimersByTimeAsync(0);

    expect(fetchMock).toHaveBeenCalledWith(
      'http://127.0.0.1:18790/api/tunnel/reconnect',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ reason: 'system-resume' }),
      }),
    );

    await vi.advanceTimersByTimeAsync(4_000);
    expect(fetchMock).toHaveBeenCalledWith(
      'http://127.0.0.1:18790/api/tunnel/reconnect',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ reason: 'system-resume-settle' }),
      }),
    );

    mocks.powerMonitor.emit('unlock-screen');
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchMock).toHaveBeenCalledWith(
      'http://127.0.0.1:18790/api/tunnel/reconnect',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ reason: 'screen-unlock' }),
      }),
    );
  });

  it('triggers reconnect when active network interfaces change during polling', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith('/api/tunnel/status')) {
        return Response.json({
          enabled: true,
          state: 'connected',
          consentRequired: false,
          canAutoStart: true,
          config: { autoStart: true },
        });
      }
      return Response.json({ ok: true, action: 'probed_ok' });
    });

    startTunnelStatusPolling();
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchMock).not.toHaveBeenCalledWith(
      'http://127.0.0.1:18790/api/tunnel/reconnect',
      expect.anything(),
    );

    // Simulate switching Wi-Fi / IP change.
    mocks.networkInterfaces.mockReturnValue(wifiInterface('10.0.2.45'));
    await vi.advanceTimersByTimeAsync(30_000);

    expect(fetchMock).toHaveBeenCalledWith(
      'http://127.0.0.1:18790/api/tunnel/reconnect',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ reason: 'network-change' }),
      }),
    );
  });

  it('recovers autoStart error state on poll unless auth was revoked', async () => {
    let lastError: string | null = 'network unreachable';
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith('/api/tunnel/status')) {
        return Response.json({
          enabled: false,
          state: 'error',
          lastError,
          consentRequired: false,
          canAutoStart: true,
          config: { autoStart: true },
        });
      }
      return Response.json({ ok: true, action: 'started_recovery' });
    });

    startTunnelStatusPolling();
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchMock).toHaveBeenCalledWith(
      'http://127.0.0.1:18790/api/tunnel/reconnect',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ reason: 'poll-recovery' }),
      }),
    );

    fetchMock.mockClear();
    lastError = 'TUNNEL_AUTH_REVOKED';
    await vi.advanceTimersByTimeAsync(30_000);
    expect(fetchMock).not.toHaveBeenCalledWith(
      'http://127.0.0.1:18790/api/tunnel/reconnect',
      expect.anything(),
    );
  });

  it('notifies P2P network-changed exactly once on network switch when FRP is active', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith('/api/tunnel/status')) {
        return Response.json({
          enabled: true,
          state: 'connected',
          consentRequired: false,
          canAutoStart: true,
          config: { autoStart: true },
        });
      }
      return Response.json({ ok: true });
    });

    startTunnelStatusPolling();
    await vi.advanceTimersByTimeAsync(0);
    fetchMock.mockClear();

    mocks.networkInterfaces.mockReturnValue(wifiInterface('10.0.9.42'));
    await vi.advanceTimersByTimeAsync(30_000);

    const p2pCalls = fetchMock.mock.calls.filter(([url]) =>
      String(url).endsWith('/api/p2p-link/network-changed'),
    );
    expect(p2pCalls).toHaveLength(1);
    const frpCalls = fetchMock.mock.calls.filter(([url]) =>
      String(url).endsWith('/api/tunnel/reconnect'),
    );
    expect(frpCalls).toHaveLength(1);
  });

  it('notifies P2P network-changed independently even when /api/tunnel/status fails', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith('/api/tunnel/status')) {
        return new Response('unavailable', { status: 503 });
      }
      return Response.json({ ok: true });
    });

    startTunnelStatusPolling();
    await vi.advanceTimersByTimeAsync(0);
    fetchMock.mockClear();

    mocks.networkInterfaces.mockReturnValue(wifiInterface('172.16.0.22'));
    await vi.advanceTimersByTimeAsync(10_000);

    const p2pCalls = fetchMock.mock.calls.filter(([url]) =>
      String(url).endsWith('/api/p2p-link/network-changed'),
    );
    expect(p2pCalls).toHaveLength(1);
  });
});
