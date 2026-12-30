vi.mock('../entry/src/main/ets/service/requestProof.ets', () => ({ connectionProof: async () => ({ 'X-Xopc-Proof': 'test-proof' }) }));
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => {
  Object.assign(globalThis, { ObservedV2: (value: unknown) => value, Trace: () => undefined });
  return {
    create: vi.fn(), request: vi.fn(), watch: vi.fn(), networkId: 1, foreground: true, origin: '',
    p2pOwnsOrigin: vi.fn(() => false), p2pHasActiveRuntime: vi.fn(() => false),
    p2pNotifyNetworkChanged: vi.fn(async () => {}), p2pScheduleNetworkChanged: vi.fn(),
    updateNetworkEnvironment: vi.fn(), evaluateBestRoute: vi.fn(async () => false),
  };
});
vi.mock('@kit.NetworkKit', () => ({
  webSocket: { createWebSocket: mocks.create },
  connection: {
    createNetConnection: mocks.watch,
    getDefaultNetSync: () => ({ netId: mocks.networkId }),
    getNetCapabilitiesSync: ({ netId }: { netId: number }) => ({ bearerTypes: [netId === 2 ? 0 : 1] }),
    NetCap: { NET_CAPABILITY_VALIDATED: 16 },
    NetBearType: { BEARER_CELLULAR: 0, BEARER_WIFI: 1, BEARER_ETHERNET: 3 },
  },
}));
vi.mock('../entry/src/main/ets/service/deviceLocation.ets', () => ({ invokeDeviceLocation: vi.fn(), cancelDeviceLocation: vi.fn(), cancelAllDeviceLocations: vi.fn() }));
vi.mock('../entry/src/main/ets/service/deviceDataTools.ets', () => ({ invokeDeviceDataTool: vi.fn(), cancelDeviceDataTool: vi.fn(), cancelAllDeviceDataTools: vi.fn() }));
vi.mock('@kit.BasicServicesKit', () => ({ batteryInfo: { batterySOC: 0, isBatteryPresent: true, chargingStatus: 0, BatteryChargeState: { NONE: 0, ENABLE: 1, FULL: 2 } } }));
vi.mock('@kit.LocalizationKit', () => ({ i18n: { getTimeZone: () => ({ getID: () => 'UTC' }), System: { getSystemLocale: () => 'en' } } }));
vi.mock('@kit.PerformanceAnalysisKit', () => ({ hilog: { warn: vi.fn(), info: vi.fn() } }));
vi.mock('../entry/src/main/ets/common/appInfo.ets', () => ({
  XOPC_CLIENT_KIND: 'harmony',
  XOPC_CLIENT_PLATFORM: 'harmonyos',
  xopcAppVersion: () => '0.1.0-test',
  xopcAppBuild: () => '1',
  xopcClientUserAgent: () => 'xopc-harmony/0.1.0-test (harmonyos; build/1)',
  xopcClientMetadataHeaders: () => ({
    'X-Xopc-Client-Kind': 'harmony',
    'X-Xopc-Client-Version': '0.1.0-test',
    'X-Xopc-Client-Build': '1',
    'X-Xopc-Client-Platform': 'harmonyos',
  }),
  mergeClientMetadataHeaders: (extra?: Record<string, string>) => ({
    'X-Xopc-Client-Kind': 'harmony',
    'X-Xopc-Client-Version': '0.1.0-test',
    'X-Xopc-Client-Build': '1',
    'X-Xopc-Client-Platform': 'harmonyos',
    ...(extra ?? {}),
  }),
}));
vi.mock('../entry/src/main/ets/service/deviceCrypto.ets', () => ({ XopcDeviceCrypto: class {
  uuid() { return randomUUID(); } async publicKeyDer() { return 'public-key'; } async sign() { return 'signature'; }
} }));
vi.mock('../entry/src/main/ets/service/gatewaySession.ets', () => ({ gatewaySession: {
  recoverRouteWithCandidate: async () => {
    const result = await mocks.request('/api/health');
    const origin = mocks.origin;
    return { result, origin, route: { origin } };
  },
  currentProfile: () => ({ deviceId: 'device-1' }), request: mocks.request,
  requestOnRoute: async (route: { origin: string }, ...args: unknown[]) => {
    return { origin: route.origin, route, result: await mocks.request(...args) };
  },
  activeOrigin: () => mocks.origin, verifyRoute: async () => {},
  updateNetworkEnvironment: mocks.updateNetworkEnvironment, evaluateBestRoute: mocks.evaluateBestRoute,
  isForeground: () => mocks.foreground,
} }));
vi.mock('../entry/src/main/ets/service/transport.ets', () => ({
  gatewayWebSocketOrigin: (origin: string) => origin.replace(/^http(s?):/, 'ws$1:'),
  XopcHttpError: class extends Error {
    constructor(public status: number, public body: string = '') { super('HTTP_' + status); }
  },
}));
vi.mock('../entry/src/main/ets/service/xopcLinkNative.ets', () => ({
  xopcLinkTransport: {
    ownsProxyOrigin: (origin: string) => mocks.p2pOwnsOrigin(origin),
    hasActiveRuntime: () => mocks.p2pHasActiveRuntime(),
    notifyNetworkChanged: () => mocks.p2pNotifyNetworkChanged(),
    scheduleNetworkChanged: () => mocks.p2pScheduleNetworkChanged(),
  },
}));
import { APP_TOOL_NAME, APP_TOOL_REVISION, DEVICE_TOOL_REVISIONS } from '../entry/src/main/ets/common/deviceToolCatalog';
import { cancelDeviceLocation } from '../entry/src/main/ets/service/deviceLocation.ets';
import { XopcRealtimeClient } from '../entry/src/main/ets/service/realtimeClient.ets';
import { xopcNetBridge } from '../entry/src/main/ets/service/xopcNetBridge.ets';
import { XopcHttpError } from '../entry/src/main/ets/service/transport.ets';

class FakeSocket {
  listeners = new Map<string, (...args: any[]) => void>();
  send = vi.fn(async (_text: string) => {}); close = vi.fn(async () => {});
  connect = vi.fn(async (_url: string) => { this.listeners.get('open')?.(null, {}); });
  on(event: string, listener: (...args: any[]) => void) { this.listeners.set(event, listener); }
  off(event: string) { this.listeners.delete(event); }
  frame(kind: string, payload: object) { this.listeners.get('message')?.(null, JSON.stringify({ protocolVersion: 2, messageId: randomUUID(), sentAt: Date.now(), kind, payload })); }
  ready() { this.frame('realtime.ready', { endpoint: { endpointId: 'harmonyos:device-1', turnToken: 'token' }, heartbeatIntervalMs: 15000, heartbeatTimeoutMs: 45000 }); }
  frames() { return this.send.mock.calls.map(([frame]) => JSON.parse(frame)); }
}

class FakeNetworkWatch {
  listeners = new Map<string, (event: unknown) => void>();
  on(event: string, callback: (event: unknown) => void) { this.listeners.set(event, callback); }
  register(callback: () => void) { callback(); }
  unregister = vi.fn();
  capabilities(netId: number, validated: boolean, bandwidth: number) {
    const message = { netHandle: { netId }, netCap: { bearerTypes: [1], networkCap: validated ? [16] : [], linkUpBandwidthKbps: bandwidth } };
    this.listeners.get('netCapabilitiesChange')?.(message);
  }
  properties(netId: number, ip: string, dns: string[]) {
    const message = { netHandle: { netId }, connectionProperties: {
      interfaceName: 'wlan0', linkAddresses: [{ address: { address: ip }, prefixLength: 24 }],
      routes: [{ isDefaultRoute: true, gateway: { address: '192.168.1.1' } }], dnses: dns.map(address => ({ address })),
    } };
    this.listeners.get('netConnectionPropertiesChange')?.(message);
  }
  emit(event: string, netId: number) { this.listeners.get(event)?.({ netId }); }
}

describe('Harmony realtime lifecycle', () => {
  let client: XopcRealtimeClient; let sockets: FakeSocket[]; let network: FakeNetworkWatch;
  beforeEach(() => {
    vi.useFakeTimers(); vi.clearAllMocks(); sockets = []; mocks.foreground = true;
    mocks.networkId = 1; mocks.origin = 'https://gateway.example';
    mocks.p2pOwnsOrigin.mockReturnValue(false);
    mocks.p2pHasActiveRuntime.mockReturnValue(false);
    mocks.p2pNotifyNetworkChanged.mockResolvedValue(undefined);
    mocks.p2pScheduleNetworkChanged.mockReset();
    network = new FakeNetworkWatch();
    mocks.watch.mockReturnValue(network);
    mocks.create.mockImplementation(() => { const socket = new FakeSocket(); sockets.push(socket); return socket; });
    mocks.request.mockImplementation(async (path: string) => path.endsWith('/compatibility')
      ? JSON.stringify({ payload: { deviceStateToolsV1: true } }) : path.endsWith('/tickets')
      ? JSON.stringify({ payload: { ticket: 'ticket', realtime: { minVersion: 2, maxVersion: 2, capabilities: ['endpoint.tools.v3'] } } })
      : '{}');
    client = new XopcRealtimeClient();
    xopcNetBridge.reset();
  });
  afterEach(() => { client.stop(); vi.useRealTimers(); });
  async function connect() { client.start(); await vi.advanceTimersByTimeAsync(0); sockets.at(-1)!.ready(); return sockets.at(-1)!; }
  it('acknowledges the current Provider revision and refuses foreground-only execution in the background', async () => {
    const socket = await connect();
    expect(socket.frames().find(frame => frame.payload.type === 'provider.catalog.replace')?.payload).toMatchObject({ payload: { revision: 1 } });
    const invoke = () => socket.frame('endpoint.message', { protocolVersion: 3, type: 'tool.invoke', payload: {
      invocationId: randomUUID(), toolName: APP_TOOL_NAME, descriptorRevision: APP_TOOL_REVISION,
      arguments: {}, confirmationRequired: false, deadlineAt: Date.now() + 10000,
    } });
    invoke();
    expect(socket.frames().at(-1)?.payload.payload.code).toBe('ENDPOINT_NOT_FOREGROUND');
    socket.frame('endpoint.message', { protocolVersion: 3, type: 'provider.catalog.ack', payload: { revision: 1, accepted: true } });
    expect(socket.frames().at(-1)?.payload).toMatchObject({ type: 'provider.state.changed', payload: { reason: 'ready', sequence: 1 } });
    invoke();
    expect(socket.frames().at(-1)?.payload).toMatchObject({ type: 'tool.result', payload: { content: [{ type: 'json', value: { active: true } }] } });
    mocks.foreground = false;
    await vi.advanceTimersByTimeAsync(5000);
    expect(socket.frames().at(-1)?.payload).toMatchObject({ type: 'provider.state.changed', payload: { reason: 'needs_foreground', sequence: 2 } });
    invoke();
    expect(socket.frames().at(-1)?.payload.payload.code).toBe('ENDPOINT_NOT_FOREGROUND');
  });
  it('authenticates with v2 hello and reconnects with the last sequence without duplicate events', async () => {
    client.subscribe('run:r1'); const socket = await connect(); const events = vi.fn(); client.onEvent = events;
    expect(socket.connect).toHaveBeenCalledWith('wss://gateway.example/api/realtime/v1/ws', { header: { 'X-Xopc-Proof': 'test-proof' } });
    expect(JSON.parse(mocks.request.mock.calls.find(([path]) => path.endsWith('/tickets'))![2])).toEqual({
      clientId: 'harmonyos:device-1', protocolVersion: 2,
    });
    expect(socket.frames()[0]).toMatchObject({ protocolVersion: 2, kind: 'realtime.hello', payload: { clientKind: 'harmony', ticket: 'ticket', subscriptions: [{ topic: 'run:r1', afterSeq: 0 }] } });
    expect(socket.frames()[0].payload.endpoint.appVersion).toBe('0.1.0-test');
    const event = { topic: 'run:r1', seq: 1, event: 'assistant_delta', data: { text: 'a' } };
    socket.frame('realtime.event', event); socket.frame('realtime.event', event); expect(events).toHaveBeenCalledOnce();
    socket.listeners.get('close')?.(null, { code: 1006 }); await vi.advanceTimersByTimeAsync(1500);
    expect(sockets).toHaveLength(2); expect(sockets[1]!.frames()[0].payload.subscriptions).toEqual([{ topic: 'run:r1', afterSeq: 1, view: 'compact' }]);
    expect(socket.listeners.size).toBe(0);
  });
  it('silently checks a network restored under the same id during the loss debounce', async () => {
    const socket = await connect();
    const states = vi.fn();
    client.onTransportState = states;
    network.emit('netLost', 1);
    await vi.advanceTimersByTimeAsync(200);
    network.emit('netAvailable', 1);
    network.emit('netAvailable', 1);
    socket.frame('realtime.pong', {});
    await vi.advanceTimersByTimeAsync(3000);
    expect(socket.frames().filter(frame => frame.kind === 'realtime.ping')).toHaveLength(2);
    expect(states).not.toHaveBeenCalled();
    expect(socket.close).not.toHaveBeenCalled();
  });
  it('coalesces changed paths on the same network without reacting to bandwidth or DNS order', async () => {
    mocks.p2pHasActiveRuntime.mockReturnValue(true);
    const socket = await connect();
    const pings = () => socket.frames().filter(item => item.kind === 'realtime.ping').length;
    network.capabilities(1, false, 100);
    network.properties(1, '192.168.1.2', ['a', 'b']);
    network.capabilities(1, false, 200);
    network.properties(1, '192.168.1.2', ['b', 'a']);
    await vi.advanceTimersByTimeAsync(300);
    expect(pings()).toBe(1);
    network.properties(1, '192.168.1.3', ['a', 'b']);
    network.capabilities(1, true, 300);
    await vi.advanceTimersByTimeAsync(250);
    expect(pings()).toBe(2);
    expect(mocks.p2pScheduleNetworkChanged).toHaveBeenCalledOnce();
    socket.frame('realtime.pong', {});
    network.capabilities(1, false, 400);
    await vi.advanceTimersByTimeAsync(250);
    expect(pings()).toBe(3);
    socket.frame('realtime.pong', {});
    await vi.advanceTimersByTimeAsync(3000);
    expect(socket.close).not.toHaveBeenCalled();
  });
  it('discards pending property changes from a superseded network', async () => {
    const socket = await connect();
    network.properties(1, '192.168.1.2', []);
    network.properties(1, '192.168.1.3', []);
    mocks.networkId = 2;
    network.emit('netAvailable', 2);
    socket.frame('realtime.pong', {});
    network.properties(1, '192.168.1.4', []);
    await vi.advanceTimersByTimeAsync(3000);
    expect(socket.frames().filter(item => item.kind === 'realtime.ping')).toHaveLength(2);
    expect(socket.close).not.toHaveBeenCalled();
  });
  it('keeps a healthy socket when Wi-Fi to cellular handoff selects a new HTTP route', async () => {
    mocks.evaluateBestRoute.mockResolvedValueOnce(true);
    const socket = await connect(); const states = vi.fn(); client.onTransportState = states;
    network.emit('netLost', 1);
    await vi.advanceTimersByTimeAsync(200);
    mocks.networkId = 2; network.emit('netAvailable', 2);
    expect(mocks.updateNetworkEnvironment).toHaveBeenLastCalledWith('cellular');
    expect(socket.frames().at(-1)?.kind).toBe('realtime.ping');
    socket.frame('realtime.pong', {});
    await vi.advanceTimersByTimeAsync(3000);
    expect(mocks.evaluateBestRoute).toHaveBeenCalledWith('cellular', false);
    expect(socket.close).not.toHaveBeenCalled();
    expect(states).not.toHaveBeenCalled();
  });
  it('resumes a P2P chat in both handoff directions without dropping or applying an event twice', async () => {
    mocks.origin = 'http://127.0.0.1:14900';
    mocks.p2pOwnsOrigin.mockReturnValue(true);
    mocks.p2pHasActiveRuntime.mockReturnValue(true);
    const applied = vi.fn();
    client.onEvent = applied;
    client.subscribe('run:r1');
    let socket = await connect();
    const event = (seq: number) => ({ topic: 'run:r1', seq, event: 'assistant_delta', data: { text: String(seq) } });
    socket.frame('realtime.event', event(1));

    for (const [netId, cursor] of [[2, 1], [1, 2]]) {
      mocks.networkId = netId;
      network.emit('netAvailable', netId);
      await vi.advanceTimersByTimeAsync(2499);
      expect(socket.close).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(socket.close).toHaveBeenCalledOnce();
      socket = sockets.at(-1)!;
      expect(socket.frames()[0].payload.subscriptions).toEqual([{ topic: 'run:r1', afterSeq: cursor, view: 'compact' }]);
      socket.ready();
      socket.frame('realtime.event', event(cursor));
      socket.frame('realtime.event', event(cursor + 1));
    }

    expect(sockets).toHaveLength(3);
    expect(applied).toHaveBeenCalledTimes(3);
    expect(client.cursorSeq('run:r1')).toBe(3);
    expect(mocks.p2pScheduleNetworkChanged).toHaveBeenCalledTimes(2);
  });
  it('uses the ticket origin even if a concurrent request switches routes', async () => {
    const original = mocks.request.getMockImplementation()!;
    mocks.request.mockImplementation(async (path: string) => {
      if (path.endsWith('/tickets')) mocks.origin = 'https://other.example';
      return original(path);
    });
    const socket = await connect();
    expect(socket.connect).toHaveBeenCalledWith('wss://gateway.example/api/realtime/v1/ws', expect.anything());
  });

  it('reopens a stale socket on a new network and rediscovers the route before getting a ticket', async () => {
    const socket = await connect();
    mocks.request.mockClear();
    mocks.request.mockImplementationOnce(async () => {
      mocks.origin = 'https://fallback.example';
      return '{}';
    });
    mocks.networkId = 2; network.emit('netAvailable', 2);
    await vi.advanceTimersByTimeAsync(2500);
    expect(socket.close).toHaveBeenCalledOnce();
    expect(mocks.request.mock.calls[0]?.[0]).toBe('/api/health');
    expect(mocks.request.mock.calls.at(-1)?.[0]).toBe('/api/realtime/tickets');
    expect(sockets[1]?.connect).toHaveBeenCalledWith('wss://fallback.example/api/realtime/v1/ws', expect.anything());
    expect(client.currentTransportState().phase).toBe('connecting');
    expect(client.currentTransportState().recovering).toBe(true);
    sockets[1]?.ready();
    expect(client.currentTransportState().phase).toBe('connected');
  });
  it('waits for the phone network then attempts recovery immediately', async () => {
    mocks.networkId = 0;
    client.start(); await vi.advanceTimersByTimeAsync(30000);
    expect(client.currentTransportState().phase).toBe('offline');
    expect(mocks.request).not.toHaveBeenCalled();
    mocks.networkId = 2; network.emit('netAvailable', 2);
    await vi.advanceTimersByTimeAsync(0);
    expect(sockets).toHaveLength(1);
    sockets[0].ready();
    mocks.networkId = 0; network.emit('netLost', 2);
    mocks.request.mockRejectedValue(new Error('OFFLINE'));
    await vi.advanceTimersByTimeAsync(400);
    expect(client.currentTransportState().phase).toBe('connected');
    expect(sockets[0].close).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(3000);
    expect(client.currentTransportState().phase).toBe('offline');
    expect(sockets[0].close).toHaveBeenCalledOnce();
  });
  it('makes a manual retry skip the existing backoff without scheduling a second connection', async () => {
    const socket = await connect();
    socket.listeners.get('close')?.(null, { code: 1006 });
    client.reconnect();
    await vi.advanceTimersByTimeAsync(0);
    expect(sockets).toHaveLength(2);
    sockets[1].ready();
    await vi.advanceTimersByTimeAsync(2000);
    expect(sockets).toHaveLength(2);
  });
  it('round-trips endpoint envelopes and cancels location through the same realtime wire', async () => {
    const socket = await connect();
    socket.frame('endpoint.message', { protocolVersion: 3, type: 'tool.invoke', payload: {
      invocationId: 'read-power', toolName: 'mobile.device.get_power', descriptorRevision: DEVICE_TOOL_REVISIONS[1],
      arguments: {}, confirmationRequired: false, deadlineAt: Date.now() + 10000,
    } });
    expect(socket.frames().at(-1)).toMatchObject({ kind: 'endpoint.message', payload: { protocolVersion: 3, type: 'tool.result', payload: { invocationId: 'read-power' } } });
    socket.frame('endpoint.message', { protocolVersion: 3, type: 'tool.cancel', payload: { invocationId: 'location' } });
    expect(cancelDeviceLocation).toHaveBeenCalledWith('location');
  });
  it('rebases restarted topic cursors and requests live subscription after an unrecoverable gap', async () => {
    client.subscribe('run:r1'); const socket = await connect(); const gap = vi.fn(); const event = vi.fn(); client.onGap = gap; client.onEvent = event;
    socket.frame('realtime.event', { topic: 'run:r1', seq: 80, event: 'assistant_delta', data: {} });
    socket.frame('realtime.gap', { topic: 'run:r1', requestedSeq: 80, earliestSeq: 1, recoverable: false });
    expect(gap).toHaveBeenCalledWith('run:r1');
    expect(socket.frames().at(-1)).toMatchObject({ kind: 'realtime.subscribe', payload: { subscriptions: [{ topic: 'run:r1' }] } });
    socket.frame('realtime.subscribed', { topic: 'run:r1', cursor: 0 });
    socket.frame('realtime.event', { topic: 'run:r1', seq: 1, event: 'assistant_delta', data: {} });
    expect(event).toHaveBeenCalledTimes(2);
    const sent = socket.send.mock.calls.length; client.subscribe('run:r1'); expect(socket.send.mock.calls).toHaveLength(sent);
  });
  it('accepts payload-free invalidations without entering a reconnect loop', async () => {
    client.subscribe('gateway'); const socket = await connect(); const events = vi.fn(); client.onEvent = events;
    socket.frame('realtime.event', { topic: 'gateway', seq: 1, event: 'config.reload', data: null });
    expect(client.turnClaim().endpointId).toBe('harmonyos:device-1'); expect(socket.close).not.toHaveBeenCalled();
    socket.frame('realtime.event', { topic: 'gateway', seq: 2, event: 'config.reload', data: {} });
    expect(events).toHaveBeenCalledOnce();
  });
  it('stops retrying revoked authentication and directional compatibility failures', async () => {
    const states = vi.fn(); client.onTransportState = states;
    mocks.request.mockRejectedValueOnce(new XopcHttpError(403));
    client.start(); await vi.advanceTimersByTimeAsync(60000);
    expect(states).toHaveBeenLastCalledWith(expect.objectContaining({ phase: 'blocked', blockedReason: 'authentication' })); expect(mocks.request).toHaveBeenCalledOnce();
    mocks.request.mockRejectedValueOnce(new XopcHttpError(426, JSON.stringify({ error: { code: 'CLIENT_UPDATE_REQUIRED' } })));
    client.start(); await vi.advanceTimersByTimeAsync(60000);
    expect(states).toHaveBeenLastCalledWith(expect.objectContaining({ phase: 'blocked', blockedReason: 'unsupported', lastError: 'CLIENT_UPDATE_REQUIRED' }));
    const socket = await connect(); socket.listeners.get('close')?.(null, { code: 4409 });
    await vi.advanceTimersByTimeAsync(60000); expect(states).toHaveBeenLastCalledWith(expect.objectContaining({ phase: 'blocked', blockedReason: 'unsupported', lastError: 'WS_4409' })); expect(sockets).toHaveLength(1);
  });
  it('rejects an incompatible successful ticket before opening a socket', async () => {
    const states = vi.fn(); client.onTransportState = states;
    mocks.request.mockImplementation(async (path: string) => path.endsWith('/compatibility')
      ? JSON.stringify({ payload: { deviceStateToolsV1: true } }) : path.endsWith('/tickets')
      ? JSON.stringify({ payload: { ticket: 'ticket', realtime: { minVersion: 3, maxVersion: 3, capabilities: [] } } })
      : '{}');
    client.start(); await vi.advanceTimersByTimeAsync(60000);
    expect(states).toHaveBeenLastCalledWith(expect.objectContaining({ phase: 'blocked', blockedReason: 'unsupported', lastError: 'CLIENT_UPDATE_REQUIRED' }));
    expect(sockets).toHaveLength(0);
  });
  it('releases timers and listeners on background stop', async () => {
    const socket = await connect(); client.stop(); const requests = mocks.request.mock.calls.length;
    await vi.advanceTimersByTimeAsync(120000);
    expect(socket.listeners.size).toBe(0); expect(socket.close).toHaveBeenCalledOnce(); expect(mocks.request).toHaveBeenCalledTimes(requests);
    expect(network.unregister).toHaveBeenCalledOnce();
    expect(() => client.turnClaim()).toThrow('REALTIME_NOT_READY');
  });

  it('uses 125..250ms first established loss, 30s stability reset, and 50..100% jittered backoff up to 300s', async () => {
    const phases: string[] = [];
    client.onTransportState = (s) => { phases.push(s.phase + ':' + s.attempt); };
    const socket1 = await connect();
    const randomSpy = vi.spyOn(Math, 'random').mockReturnValue(0.5);
    try {
      // First loss of established session -> round(250 * 0.75) = 188ms
      socket1.listeners.get('close')?.(null, { code: 1006 });
      expect(client.currentTransportState().phase).toBe('backoff');
      await vi.advanceTimersByTimeAsync(180);
      expect(sockets).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(10);
      expect(sockets).toHaveLength(2);

      // Fail before ready -> failureCount=1, established=false -> ceiling=4000, 75% => 3000ms
      sockets[1].listeners.get('close')?.(null, { code: 1006 });
      await vi.advanceTimersByTimeAsync(2900);
      expect(sockets).toHaveLength(2);
      await vi.advanceTimersByTimeAsync(200);
      expect(sockets).toHaveLength(3);

      // Connect and drop BEFORE 30s stability -> failureCount stays escalated (not reset!)
      sockets[2].ready();
      await vi.advanceTimersByTimeAsync(5000);
      sockets[2].listeners.get('close')?.(null, { code: 1006 });
      // failureCount=2, established=true -> ceiling=8000, 75% => 6000ms (NOT 188ms)
      await vi.advanceTimersByTimeAsync(1000);
      expect(sockets).toHaveLength(3);
      await vi.advanceTimersByTimeAsync(5100);
      expect(sockets).toHaveLength(4);

      // Stay connected >= 30s -> resets failureCount=0, next loss uses 125..250ms again
      sockets[3].ready();
      await vi.advanceTimersByTimeAsync(16000);
      sockets[3].frame('realtime.pong', {});
      await vi.advanceTimersByTimeAsync(14000);
      expect(client.currentTransportState().attempt).toBe(0);
      sockets[3].listeners.get('close')?.(null, { code: 1006 });
      await vi.advanceTimersByTimeAsync(250);
      expect(sockets).toHaveLength(5);
      expect(phases.some((entry) => entry.startsWith('backoff:'))).toBe(true);
    } finally {
      randomSpy.mockRestore();
    }
  });

  it('recovers from congestion and handshake timeouts with bounded foreground delays', async () => {
    const socket = await connect();
    const random = vi.spyOn(Math, 'random').mockReturnValue(1);
    try {
      socket.listeners.get('close')?.(null, { code: 4413 });
      for (const delay of [250, 4000, 8000, 15000, 15000]) {
        const count = sockets.length;
        expect(client.currentTransportState().phase).toBe('backoff');
        await vi.advanceTimersByTimeAsync(delay - 1);
        expect(sockets).toHaveLength(count);
        await vi.advanceTimersByTimeAsync(1);
        expect(sockets).toHaveLength(count + 1);
        sockets.at(-1)!.listeners.get('close')?.(null, { code: 4408 });
      }
      await vi.advanceTimersByTimeAsync(15000);
      sockets.at(-1)!.ready();
      expect(client.currentTransportState().phase).toBe('connected');
      sockets.at(-1)!.listeners.get('close')?.(null, { code: 1009 });
      expect(client.currentTransportState().blockedReason).toBe('configuration');
    } finally {
      random.mockRestore();
    }
  });

  it.each([false, true])('keeps the socket when a delayed pong follows HTTP success on resume (Link=%s)', async (link) => {
    if (link) {
      mocks.origin = 'http://127.0.0.1:45678';
      mocks.p2pOwnsOrigin.mockReturnValue(true);
    }
    client.start();
    await vi.advanceTimersByTimeAsync(0);
    const socket = sockets[0];
    socket.frame('realtime.ready', {
      endpoint: { endpointId: 'harmonyos:device-1', turnToken: 'token' },
      heartbeatTimeoutMs: 45000, backgroundHeartbeatTimeoutMs: 120000,
    });
    mocks.foreground = false;
    client.onAppForegroundChanged(false);
    await vi.advanceTimersByTimeAsync(49000);
    mocks.foreground = true;
    client.onAppForegroundChanged(true);
    await vi.advanceTimersByTimeAsync(2000);
    socket.frame('realtime.pong', {});
    await vi.advanceTimersByTimeAsync(5000);
    expect(socket.close).not.toHaveBeenCalled();
    expect(sockets).toHaveLength(1);
    expect(client.currentTransportState().phase).toBe('connected');
  });

  it('parks WS 4401/4403/4409 in blocked with zero retry timers and wakes on notifyCredentialsChanged', async () => {
    const socket = await connect();
    socket.listeners.get('close')?.(null, { code: 4401 });
    expect(client.currentTransportState()).toMatchObject({ phase: 'blocked', blockedReason: 'authentication' });
    await vi.advanceTimersByTimeAsync(60000);
    expect(sockets).toHaveLength(1);

    client.notifyCredentialsChanged();
    await vi.advanceTimersByTimeAsync(0);
    expect(sockets).toHaveLength(2);
    sockets[1].ready();
    expect(client.currentTransportState().phase).toBe('connected');
  });

  it('maps loopback networkId=0 to unknown, probes instead of parking offline, and allows explicit reconnect while offline', async () => {
    mocks.origin = 'https://127.0.0.1:8443';
    mocks.networkId = 0;
    client.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(sockets).toHaveLength(1);
    expect(client.currentTransportState().networkStatus).toBe('unknown');
    sockets[0].ready();

    // Even if netLost reports 0, loopback probes instead of parking
    mocks.networkId = 1; network.emit('netAvailable', 1);
    sockets[0].frame('realtime.pong', {});
    mocks.networkId = 0; network.emit('netLost', 1);
    await vi.advanceTimersByTimeAsync(400);
    expect(sockets[0].frames().at(-1)?.kind).toBe('realtime.ping');
    sockets[0].frame('realtime.pong', {});
    await vi.advanceTimersByTimeAsync(3500);
    expect(sockets[0].close).not.toHaveBeenCalled();
    expect(client.currentTransportState().phase).toBe('connected');

    // Non-loopback offline allows explicit reconnect()
    client.stop();
    mocks.origin = 'https://gateway.example';
    mocks.networkId = 0;
    client.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(client.currentTransportState().phase).toBe('offline');
    client.reconnect();
    await vi.advanceTimersByTimeAsync(0);
    expect(sockets).toHaveLength(2);
  });

  it('tolerates one foreground miss and bounds the remote long-background probe at 3s', async () => {
    const socket = await connect();

    // Short background (<30s) -> 15s probe + 1 miss tolerance (30s total before closing)
    client.onAppForegroundChanged(false);
    await vi.advanceTimersByTimeAsync(5000);
    client.onAppForegroundChanged(true);
    expect(socket.frames().at(-1)?.kind).toBe('realtime.ping');
    await vi.advanceTimersByTimeAsync(15000);
    // First miss tolerated: still open and sends a 2nd ping
    expect(socket.close).not.toHaveBeenCalled();
    const pings = socket.frames().filter((f) => f.kind === 'realtime.ping');
    expect(pings.length).toBeGreaterThanOrEqual(2);
    // Pong before second 15s deadline keeps socket alive
    socket.frame('realtime.pong', {});
    await vi.advanceTimersByTimeAsync(15000);
    expect(socket.close).not.toHaveBeenCalled();

    // Refresh the heartbeat before simulating a second background spell.
    socket.frame('realtime.pong', {});
    mocks.request.mockRejectedValue(new Error('OFFLINE'));
    client.onAppForegroundChanged(false);
    await vi.advanceTimersByTimeAsync(31000);
    client.onAppForegroundChanged(true);
    await vi.advanceTimersByTimeAsync(2999);
    expect(socket.close).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(socket.close).toHaveBeenCalledOnce();
  });

  it('detects silent sockets via 500ms /api/health check and isolates /api/health HTTP errors from healthy WS', async () => {
    // 1) Healthy socket with failing /api/health must NEVER close on HTTP failure
    const socket1 = await connect();
    mocks.request.mockRejectedValue(new Error('HTTP_503'));
    client.reconnect(); // probes with 3s + 500ms silent-socket check
    await vi.advanceTimersByTimeAsync(1000);
    expect(socket1.close).not.toHaveBeenCalled();
    socket1.frame('realtime.pong', {});
    await vi.advanceTimersByTimeAsync(3000);
    expect(socket1.close).not.toHaveBeenCalled();
    expect(client.currentTransportState().phase).toBe('connected');

    // 2) Loopback silent socket replaced immediately at 500ms when /api/health succeeds with 0 WS frames
    client.stop();
    mocks.origin = 'https://127.0.0.1:8443';
    mocks.request.mockImplementation(async (path: string) => path.endsWith('/compatibility')
      ? JSON.stringify({ payload: { deviceStateToolsV1: true } }) : path.endsWith('/tickets')
      ? JSON.stringify({ payload: { ticket: 'ticket', realtime: { minVersion: 2, maxVersion: 2, capabilities: ['endpoint.tools.v3'] } } })
      : '{}');
    const socket2 = await connect();
    client.reconnect();
    await vi.advanceTimersByTimeAsync(500);
    expect(socket2.close).toHaveBeenCalledOnce();
    expect(sockets).toHaveLength(3);
  });

  it('handles realtime.error FORBIDDEN_TOPIC/TOO_MANY_SUBSCRIPTIONS without closing healthy WS', async () => {
    client.subscribe('run:r1');
    const subStates: string[] = [];
    client.onSubscriptionState = (s) => { subStates.push(`${s.topic}:${s.syncState}:${s.error ?? ''}`); };
    const socket = await connect();
    socket.frame('realtime.error', { code: 'FORBIDDEN_TOPIC', message: 'Forbidden' });
    expect(socket.close).not.toHaveBeenCalled();
    expect(client.currentTransportState().phase).toBe('connected');
    expect(client.subscriptionState('run:r1')).toMatchObject({ syncState: 'empty', error: 'FORBIDDEN_TOPIC' });
    expect(subStates.at(-1)).toBe('run:r1:empty:FORBIDDEN_TOPIC');
  });

  it('commits cursors atomically only after onEvent succeeds and ownerGen matches', async () => {
    client.subscribe('run:r1');
    const socket = await connect();
    // Returning false does not advance cursor
    client.onEvent = () => false;
    socket.frame('realtime.event', { topic: 'run:r1', seq: 1, event: 'assistant_delta', data: { delta: 'a' } });
    expect(client.cursorSeq('run:r1')).toBe(0);

    // Returning true advances cursor
    client.onEvent = () => true;
    socket.frame('realtime.event', { topic: 'run:r1', seq: 1, event: 'assistant_delta', data: { delta: 'a' } });
    expect(client.cursorSeq('run:r1')).toBe(1);

    // Unsubscribing + resubscribing inside onEvent prevents old ownerGen from committing
    client.onEvent = () => {
      client.unsubscribe('run:r1');
      client.subscribe('run:r1');
      return true;
    };
    socket.frame('realtime.event', { topic: 'run:r1', seq: 5, event: 'assistant_delta', data: { delta: 'b' } });
    expect(client.cursorSeq('run:r1')).toBe(0);

    // Throwing inside onEvent does not advance cursor and keeps healthy WS connected
    client.onEvent = () => { throw new Error('APPLY_FAILED'); };
    socket.frame('realtime.event', { topic: 'run:r1', seq: 2, event: 'assistant_delta', data: { delta: 'c' } });
    expect(client.cursorSeq('run:r1')).toBe(0);
    expect(client.currentTransportState().phase).toBe('connected');
    expect(socket.close).not.toHaveBeenCalled();
    expect(client.subscriptionState('run:r1')).toMatchObject({ syncState: 'empty', error: 'APPLY_FAILED' });
  });

  it('gives a new network a full response window when the offline probe is about to expire', async () => {
    const socket = await connect();
    mocks.networkId = 0;
    network.emit('netLost', 1);
    await vi.advanceTimersByTimeAsync(400 + 2400);
    mocks.networkId = 2;
    network.emit('netAvailable', 2);
    expect(socket.frames().filter((frame) => frame.kind === 'realtime.ping')).toHaveLength(3);
    await vi.advanceTimersByTimeAsync(1800);
    socket.frame('realtime.pong', {});
    await vi.advanceTimersByTimeAsync(3000);
    expect(socket.close).not.toHaveBeenCalled();
    expect(sockets).toHaveLength(1);
    expect(client.currentTransportState().phase).toBe('connected');
  });

  it('confirms a missed heartbeat, accepts late traffic and replaces a silent socket', async () => {
    const socket = await connect();
    await vi.advanceTimersByTimeAsync(21000);
    expect(socket.frames().filter((frame) => frame.kind === 'realtime.ping')).toHaveLength(3);
    socket.frame('realtime.pong', {});
    await vi.advanceTimersByTimeAsync(3000);
    expect(socket.close).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(25000);
    expect(socket.close).toHaveBeenCalledOnce();
    expect(sockets).toHaveLength(2);
  });

  it('uses 15000ms network-changed probe on remote online routes vs 3000ms when offline', async () => {
    const socket = await connect();
    mocks.request.mockRejectedValue(new Error('HTTP_503'));
    mocks.networkId = 2;
    network.emit('netAvailable', 2);
    await vi.advanceTimersByTimeAsync(3000);
    expect(socket.close).not.toHaveBeenCalled();
    expect(client.currentTransportState().phase).toBe('connected');
    await vi.advanceTimersByTimeAsync(11900);
    expect(socket.close).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(100);
    expect(socket.close).toHaveBeenCalledOnce();
  });

  it('isolates throwing onEvent without closing a healthy socket and preserves cached syncState when data exists', async () => {
    client.subscribe('run:r1');
    const socket = await connect();
    client.onEvent = () => true;
    socket.frame('realtime.event', { topic: 'run:r1', seq: 1, event: 'assistant_delta', data: { delta: 'ok' } });
    expect(client.cursorSeq('run:r1')).toBe(1);

    const subStates: string[] = [];
    client.onSubscriptionState = (s) => { subStates.push(`${s.topic}:${s.syncState}:${s.error ?? ''}`); };
    client.onEvent = () => { throw new Error('REDUCER_CRASH'); };
    socket.frame('realtime.event', { topic: 'run:r1', seq: 2, event: 'assistant_delta', data: { delta: 'boom' } });

    expect(client.cursorSeq('run:r1')).toBe(1);
    expect(client.currentTransportState().phase).toBe('connected');
    expect(socket.close).not.toHaveBeenCalled();
    expect(client.subscriptionState('run:r1')).toMatchObject({ syncState: 'cached', afterSeq: 1, error: 'REDUCER_CRASH' });
    expect(subStates.at(-1)).toBe('run:r1:cached:REDUCER_CRASH');
  });

  it('reconciles realtime.gap atomically after sync or async onGap completion and rolls back on throw or reject', async () => {
    client.subscribe('run:r1');
    const socket = await connect();
    client.onEvent = () => true;
    socket.frame('realtime.event', { topic: 'run:r1', seq: 5, event: 'assistant_delta', data: { delta: 'a' } });
    expect(client.cursorSeq('run:r1')).toBe(5);

    // 1) Synchronous throw preserves cursor=5, keeps WS connected, and withholds realtime.subscribe
    let cursorDuringOnGap: number | undefined;
    let stateDuringOnGap: string | undefined;
    client.onGap = (topic) => {
      cursorDuringOnGap = client.cursorSeq(topic);
      stateDuringOnGap = client.subscriptionState(topic)?.syncState;
      throw new Error('GAP_SYNC_FAILED');
    };
    const sendsBefore = socket.send.mock.calls.length;
    socket.frame('realtime.gap', { topic: 'run:r1', requestedSeq: 5, earliestSeq: 20, recoverable: false });
    expect(cursorDuringOnGap).toBe(5);
    expect(stateDuringOnGap).toBe('synchronizing');
    expect(client.cursorSeq('run:r1')).toBe(5);
    expect(client.currentTransportState().phase).toBe('connected');
    expect(socket.close).not.toHaveBeenCalled();
    expect(socket.send.mock.calls).toHaveLength(sendsBefore);
    expect(client.subscriptionState('run:r1')).toMatchObject({ syncState: 'cached', afterSeq: 5, error: 'GAP_SYNC_FAILED' });

    // 2) Async Promise rejection leaves cursor=5 and does not send realtime.subscribe
    let rejectGap!: (err: Error) => void;
    client.onGap = () => new Promise<void>((_resolve, reject) => { rejectGap = reject; });
    socket.frame('realtime.gap', { topic: 'run:r1', requestedSeq: 5, earliestSeq: 20, recoverable: false });
    expect(client.cursorSeq('run:r1')).toBe(5);
    expect(client.subscriptionState('run:r1')?.syncState).toBe('synchronizing');
    expect(socket.send.mock.calls).toHaveLength(sendsBefore);
    rejectGap(new Error('ASYNC_GAP_FAILED'));
    await vi.advanceTimersByTimeAsync(0);
    expect(client.cursorSeq('run:r1')).toBe(5);
    expect(client.currentTransportState().phase).toBe('connected');
    expect(socket.send.mock.calls).toHaveLength(sendsBefore);
    expect(client.subscriptionState('run:r1')).toMatchObject({ syncState: 'cached', afterSeq: 5, error: 'ASYNC_GAP_FAILED' });

    // 3) Async Promise resolution commits earliestSeq - 1, sends realtime.subscribe, and emits 'live'
    let resolveGap!: () => void;
    client.onGap = () => new Promise<void>((resolve) => { resolveGap = resolve; });
    socket.frame('realtime.gap', { topic: 'run:r1', requestedSeq: 5, earliestSeq: 20, recoverable: false });
    expect(client.cursorSeq('run:r1')).toBe(5);
    expect(socket.send.mock.calls).toHaveLength(sendsBefore);
    resolveGap();
    await vi.advanceTimersByTimeAsync(0);
    expect(client.cursorSeq('run:r1')).toBe(19);
    expect(client.subscriptionState('run:r1')?.syncState).toBe('live');
    expect(socket.frames().at(-1)).toMatchObject({ kind: 'realtime.subscribe', payload: { subscriptions: [{ topic: 'run:r1' }] } });
  });

  it('lets close(4401) park blocked after socket error and retries standalone socket errors after 50ms', async () => {
    const socket1 = await connect();
    socket1.listeners.get('error')?.({ code: 100 });
    socket1.listeners.get('close')?.(null, { code: 4401 });
    expect(client.currentTransportState()).toMatchObject({ phase: 'blocked', blockedReason: 'authentication' });
    await vi.advanceTimersByTimeAsync(60000);
    expect(sockets).toHaveLength(1);

    // Standalone error without close retries after 50ms
    client.notifyCredentialsChanged();
    await vi.advanceTimersByTimeAsync(0);
    const socket2 = sockets[1]!;
    socket2.ready();
    socket2.listeners.get('error')?.({ code: 100 });
    await vi.advanceTimersByTimeAsync(40);
    expect(client.currentTransportState().phase).toBe('connected');
    await vi.advanceTimersByTimeAsync(10);
    expect(client.currentTransportState().phase).toBe('backoff');
    await vi.advanceTimersByTimeAsync(250);
    expect(sockets).toHaveLength(3);
  });

  it('replaces a stalled connecting attempt on application-active-long foregrounding', async () => {
    let resolveTicket!: (body: string) => void;
    mocks.request.mockImplementation(async (path: string) => {
      if (path.endsWith('/compatibility')) return JSON.stringify({ payload: { deviceStateToolsV1: true } });
      if (path.endsWith('/tickets')) return await new Promise<string>((resolve) => { resolveTicket = resolve; });
      return '{}';
    });

    client.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(client.currentTransportState().phase).toBe('connecting');
    const gen1 = client.currentTransportState().generation;
    expect(sockets).toHaveLength(0);

    client.onAppForegroundChanged(false);
    await vi.advanceTimersByTimeAsync(30000);
    mocks.request.mockImplementation(async (path: string) => path.endsWith('/compatibility')
      ? JSON.stringify({ payload: { deviceStateToolsV1: true } }) : path.endsWith('/tickets')
      ? JSON.stringify({ payload: { ticket: 'ticket-2', realtime: { minVersion: 2, maxVersion: 2, capabilities: ['endpoint.tools.v3'] } } })
      : '{}');

    client.onAppForegroundChanged(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(client.currentTransportState().generation).toBeGreaterThan(gen1);
    expect(sockets).toHaveLength(1);
    sockets[0]!.ready();
    expect(client.currentTransportState().phase).toBe('connected');

    // Resolving the stale ticket must not replace the healthy socket
    resolveTicket(JSON.stringify({ payload: { ticket: 'ticket-stale', realtime: { minVersion: 2, maxVersion: 2, capabilities: ['endpoint.tools.v3'] } } }));
    await vi.advanceTimersByTimeAsync(0);
    expect(sockets).toHaveLength(1);
  });

  it('treats P2P loopback proxy origin as remote on offline/probe and notifies xopcLinkTransport on network change', async () => {
    mocks.origin = 'http://127.0.0.1:45678';
    mocks.p2pOwnsOrigin.mockImplementation((url: string) => url.startsWith('http://127.0.0.1:45678'));
    mocks.p2pHasActiveRuntime.mockReturnValue(true);

    const socket = await connect();
    expect(client.currentTransportState().phase).toBe('connected');
    mocks.request.mockRejectedValue(new Error('HTTP_503'));

    // Allow the Link migration window even when the HTTP health probe fails.
    mocks.networkId = 2;
    network.emit('netAvailable', 2);
    expect(mocks.p2pScheduleNetworkChanged).toHaveBeenCalledTimes(1);
    expect(mocks.p2pNotifyNetworkChanged).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2900);
    expect(socket.close).not.toHaveBeenCalled();
    socket.frame('realtime.pong', {});

    // Going offline on P2P loopback parks offline (isLoopback = false).
    mocks.networkId = 0;
    network.emit('netLost', 2);
    await vi.advanceTimersByTimeAsync(400);
    expect(mocks.p2pScheduleNetworkChanged).toHaveBeenCalledTimes(2);
    expect(client.currentTransportState().networkStatus).toBe('offline');
  });

  it('advertises browser preview capabilities and dispatches browser.preview and browser.live.updated frames', async () => {
    client.subscribe('sessions');
    const socket = await connect();
    const helloCaps = socket.frames()[0].payload.capabilities as string[];
    expect(helloCaps).toContain('browser.preview.v1');
    expect(helloCaps).toContain('browser.managed.v1');

    const previewFrames: Object[] = [];
    const liveEvents: Object[] = [];
    const unsubPreview = client.addBrowserPreviewListener((payload) => { previewFrames.push(payload); });
    const unsubLive = client.addBrowserLiveListener((ev) => { liveEvents.push(ev); });

    expect(client.sendBrowserPreview({ type: 'view', requestId: 'req-1', conversationId: 'conv-1', mode: 'managed' })).toBe(true);
    expect(socket.frames().at(-1)).toMatchObject({
      kind: 'browser.preview',
      payload: { type: 'view', requestId: 'req-1', conversationId: 'conv-1', mode: 'managed' },
    });

    socket.frame('browser.preview', { type: 'accepted', requestId: 'req-1', mode: 'managed', dataChannel: true });
    expect(previewFrames).toEqual([{ type: 'accepted', requestId: 'req-1', mode: 'managed', dataChannel: true }]);

    socket.frame('realtime.event', {
      topic: 'sessions',
      seq: 1,
      event: 'browser.live.updated',
      data: { conversationId: 'conv-1', available: true, status: 'needs_user' },
    });
    expect(liveEvents).toHaveLength(1);
    expect(liveEvents[0]).toMatchObject({ event: 'browser.live.updated' });

    unsubPreview();
    unsubLive();
  });
});
