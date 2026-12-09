import { describe, expect, it, vi } from 'vitest';

import {
  formatMobilePairingInvitation,
  formatMobilePairingInvitationV5,
  readMobilePairingInvitation,
} from '../entry/src/main/ets/common/protocol.ets';
import {
  classifyRouteKind,
  isLoopbackOrigin,
  probeTimeoutMs,
  resolveNetworkStatus,
} from '../entry/src/main/ets/common/realtimeProtocol.ets';
import {
  XOPC_LINK_LOCAL_GUARD_HEADER,
  XopcLinkTransport,
  type XopcLinkNativeModule,
} from '../entry/src/main/ets/service/xopcLinkTransport.ets';

describe('HarmonyOS v4/v5 mobile pairing protocol & XopcLinkTransport', () => {
  const pairingToken = `xopc_pair_11111111-2222-4333-8444-555555555555_${'A'.repeat(43)}`;
  const gatewayId = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
  const gatewayPublicKey = 'A'.repeat(43);
  const expiresAt = 2_000_000_000_000;
  const now = 1_700_000_000_000;

  it('round trips v4 and v5 dual-route + P2P-only invitations', () => {
    const v4Link = formatMobilePairingInvitation({
      version: 4,
      pairingToken,
      gatewayId,
      gatewayPublicKey,
      origins: ['https://abc.frp.xopc.ai'],
      expiresAt,
    });
    const parsedV4 = readMobilePairingInvitation(v4Link, now);
    expect(parsedV4.version).toBe(4);
    expect(parsedV4.origins).toEqual(['https://abc.frp.xopc.ai']);
    expect(parsedV4.p2pLink).toBeUndefined();

    const v5DualLink = formatMobilePairingInvitationV5({
      version: 5,
      pairingToken,
      gatewayId,
      gatewayPublicKey,
      origins: ['https://abc.frp.xopc.ai'],
      p2pLink: {
        endpointId: 'ab'.repeat(32),
        relayUrl: 'https://relay.xopc.ai/',
        discoveryUrl: 'https://discovery.xopc.ai/pkarr',
      },
      expiresAt,
    });
    const parsedDual = readMobilePairingInvitation(v5DualLink, now);
    expect(parsedDual.version).toBe(5);
    expect(parsedDual.origins).toEqual(['https://abc.frp.xopc.ai']);
    expect(parsedDual.p2pLink).toEqual({
      endpointId: 'ab'.repeat(32),
      relayUrl: 'https://relay.xopc.ai/',
      discoveryUrl: 'https://discovery.xopc.ai/pkarr',
    });

    const v5P2pOnlyLink = formatMobilePairingInvitationV5({
      version: 5,
      pairingToken,
      gatewayId,
      gatewayPublicKey,
      origins: [],
      p2pLink: {
        endpointId: 'cd'.repeat(32),
        relayUrl: 'https://relay.xopc.ai/',
      },
      expiresAt,
    });
    const parsedP2pOnly = readMobilePairingInvitation(v5P2pOnlyLink, now);
    expect(parsedP2pOnly.version).toBe(5);
    expect(parsedP2pOnly.origins).toEqual([]);
    expect(parsedP2pOnly.p2pLink).toEqual({
      endpointId: 'cd'.repeat(32),
      relayUrl: 'https://relay.xopc.ai/',
    });
  });

  it('accepts IPv6 literal HTTPS relay and discovery URLs without explicit ports and rejects invalid ports', () => {
    const v5Ipv6 = formatMobilePairingInvitationV5({
      version: 5,
      pairingToken,
      gatewayId,
      gatewayPublicKey,
      origins: [],
      p2pLink: {
        endpointId: 'ab'.repeat(32),
        relayUrl: 'https://[2001:db8::0]/relay',
        discoveryUrl: 'https://[2001:db8::0]/pkarr',
      },
      expiresAt,
    });
    const parsed = readMobilePairingInvitation(v5Ipv6, now);
    expect(parsed.p2pLink).toEqual({
      endpointId: 'ab'.repeat(32),
      relayUrl: 'https://[2001:db8::0]/relay',
      discoveryUrl: 'https://[2001:db8::0]/pkarr',
    });

    const v5Ipv6Port = formatMobilePairingInvitationV5({
      version: 5,
      pairingToken,
      gatewayId,
      gatewayPublicKey,
      origins: [],
      p2pLink: {
        endpointId: 'ab'.repeat(32),
        relayUrl: 'https://[2001:db8::0]:8443/relay',
      },
      expiresAt,
    });
    expect(readMobilePairingInvitation(v5Ipv6Port, now).p2pLink?.relayUrl).toBe('https://[2001:db8::0]:8443/relay');

    expect(() => formatMobilePairingInvitationV5({
      version: 5,
      pairingToken,
      gatewayId,
      gatewayPublicKey,
      origins: [],
      p2pLink: {
        endpointId: 'ab'.repeat(32),
        relayUrl: 'https://[2001:db8::0]:0/relay',
      },
      expiresAt,
    })).toThrow('INVALID_SECURE_URL');

    expect(() => formatMobilePairingInvitationV5({
      version: 5,
      pairingToken,
      gatewayId,
      gatewayPublicKey,
      origins: [],
      p2pLink: {
        endpointId: 'ab'.repeat(32),
        relayUrl: 'https://[2001:db8::0]:70000/relay',
      },
      expiresAt,
    })).toThrow('INVALID_SECURE_URL');
  });

  it('scopes X-Xopc-Link-Guard without mutating caller headers and notifies on close', async () => {
    const mockNative: XopcLinkNativeModule = {
      start: vi.fn(async () => JSON.stringify({ ok: true, clientEndpointId: '11'.repeat(32), localGuardToken: 'secret-guard' })),
      ensurePeerProxy: vi.fn(async () => JSON.stringify({
        ok: true,
        localBaseUrl: 'http://127.0.0.1:45678',
        localWsUrl: 'ws://127.0.0.1:45678',
      })),
      notifyNetworkChanged: vi.fn(async () => '{"ok":true}'),
      peerPath: vi.fn(async () => '{"ok":true,"path":null}'),
      close: vi.fn(async () => {}),
    };

    const closedOrigins: string[][] = [];
    const transport = new XopcLinkTransport(mockNative, (origins) => { closedOrigins.push(origins); });
    const started = await transport.start('22'.repeat(32));
    expect(started.clientEndpointId).toBe('11'.repeat(32));

    const proxy = await transport.ensurePeerProxy({
      endpointId: 'ab'.repeat(32),
      relayUrl: 'https://relay.xopc.ai/',
    });
    expect(proxy.localBaseUrl).toBe('http://127.0.0.1:45678');
    expect(mockNative.ensurePeerProxy).toHaveBeenLastCalledWith(
      JSON.stringify({
        endpointId: 'ab'.repeat(32),
        relayUrl: 'https://relay.xopc.ai/',
      }),
      started.runtimeKey
    );

    await transport.ensurePeerProxy('cd'.repeat(32));
    expect(mockNative.ensurePeerProxy).toHaveBeenLastCalledWith(
      JSON.stringify({ endpointId: 'cd'.repeat(32) }),
      started.runtimeKey
    );

    const inputHeaders: Record<string, string> = { Authorization: 'Bearer tok' };
    const localHeaders = transport.applyLocalGuardHeaders('http://127.0.0.1:45678/api/health', inputHeaders);
    expect(localHeaders).not.toBe(inputHeaders);
    expect(inputHeaders[XOPC_LINK_LOCAL_GUARD_HEADER]).toBeUndefined();
    expect(localHeaders[XOPC_LINK_LOCAL_GUARD_HEADER]).toBe('secret-guard');
    expect(localHeaders['Authorization']).toBe('Bearer tok');

    expect(transport.applyLocalGuardHeaders('http://127.0.0.1:54321/api/health', {})[XOPC_LINK_LOCAL_GUARD_HEADER]).toBeUndefined();
    const remoteHeaders = transport.applyLocalGuardHeaders('https://abc.frp.xopc.ai/api/health', inputHeaders);
    expect(remoteHeaders).not.toBe(inputHeaders);
    expect(remoteHeaders[XOPC_LINK_LOCAL_GUARD_HEADER]).toBeUndefined();

    await transport.notifyNetworkChanged();
    expect(await transport.peerPath('ab'.repeat(32))).toBeNull();
    await transport.close();
    expect(mockNative.notifyNetworkChanged).toHaveBeenCalledTimes(1);
    expect(mockNative.close).toHaveBeenCalledTimes(1);
    expect(closedOrigins).toEqual([['http://127.0.0.1:45678', 'ws://127.0.0.1:45678']]);
  });

  it('isolates multi-gateway runtimes without killing active proxy and coalesces concurrent ensurePeerProxy', async () => {
    let startCount = 0;
    let proxyPort = 41000;
    let resolveDial!: (value: string) => void;
    const mockNative: XopcLinkNativeModule = {
      start: vi.fn(async () => {
        const n = ++startCount;
        return JSON.stringify({ ok: true, clientEndpointId: '11'.repeat(32), localGuardToken: `guard-${n}` });
      }),
      ensurePeerProxy: vi.fn(async (peerJson: string) => {
        const parsed = JSON.parse(peerJson) as { endpointId: string };
        if (parsed.endpointId === 'cc'.repeat(32)) {
          return new Promise<string>((resolve) => { resolveDial = resolve; });
        }
        const port = ++proxyPort;
        return JSON.stringify({
          ok: true,
          localBaseUrl: `http://127.0.0.1:${port}`,
          localWsUrl: `ws://127.0.0.1:${port}`,
        });
      }),
      notifyNetworkChanged: vi.fn(async () => '{"ok":true}'),
      peerPath: vi.fn(async () => '{"ok":true,"path":null}'),
      close: vi.fn(async () => {}),
    };

    const transport = new XopcLinkTransport(mockNative);
    const keyHex = '22'.repeat(32);

    // Gateway A active on default discovery
    const rtA = await transport.start(keyHex, ['https://relay-a.xopc.ai/'], 'https://discovery-a.xopc.ai/pkarr');
    const proxyA = await transport.ensurePeerProxy({ endpointId: 'aa'.repeat(32), relayUrl: 'https://relay-a.xopc.ai/' }, rtA.runtimeKey);

    // Probing Gateway B with different discoveryUrl does NOT close Gateway A
    const rtB = await transport.start(keyHex, ['https://relay-b.xopc.ai/'], 'https://discovery-b.xopc.ai/pkarr');
    const proxyB = await transport.ensurePeerProxy({ endpointId: 'bb'.repeat(32), relayUrl: 'https://relay-b.xopc.ai/' }, rtB.runtimeKey);

    expect(mockNative.close).not.toHaveBeenCalled();
    expect(transport.ownsProxyOrigin(proxyA.localBaseUrl)).toBe(true);
    expect(transport.ownsProxyOrigin(proxyB.localBaseUrl)).toBe(true);
    expect(transport.applyLocalGuardHeaders(proxyA.localBaseUrl + '/api/status', {})[XOPC_LINK_LOCAL_GUARD_HEADER]).toBe('guard-1');
    expect(transport.applyLocalGuardHeaders(proxyB.localBaseUrl + '/api/status', {})[XOPC_LINK_LOCAL_GUARD_HEADER]).toBe('guard-2');

    // Concurrent ensurePeerProxy calls for the same endpoint coalesce to one native call
    const p1 = transport.ensurePeerProxy({ endpointId: 'cc'.repeat(32), relayUrl: 'https://relay-a.xopc.ai/' }, rtA.runtimeKey);
    const p2 = transport.ensurePeerProxy({ endpointId: 'cc'.repeat(32), relayUrl: 'https://relay-a.xopc.ai/' }, rtA.runtimeKey);
    resolveDial(JSON.stringify({ ok: true, localBaseUrl: 'http://127.0.0.1:49999', localWsUrl: 'ws://127.0.0.1:49999' }));
    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1).toEqual(r2);
    expect(mockNative.ensurePeerProxy).toHaveBeenCalledTimes(3);
  });

  it('shares one runtime for equivalent relay/discovery URLs and splits different relays', async () => {
    let startCount = 0;
    const mockNative: XopcLinkNativeModule = {
      start: vi.fn(async () => JSON.stringify({ ok: true, clientEndpointId: '11'.repeat(32), localGuardToken: `guard-${++startCount}` })),
      ensurePeerProxy: vi.fn(async () => '{"ok":false}'),
      notifyNetworkChanged: vi.fn(async () => '{"ok":true}'),
      peerPath: vi.fn(async () => '{"ok":true,"path":null}'),
      close: vi.fn(async () => {}),
    };
    const transport = new XopcLinkTransport(mockNative);
    const key = '22'.repeat(32);
    const a = await transport.start(key, ['https://relay.xopc.ai/'], 'https://discovery.xopc.ai/pkarr');
    const b = await transport.start(key.toUpperCase(), ['https://relay.xopc.ai'], 'https://DISCOVERY.xopc.ai/pkarr');
    const c = await transport.start(key, [' https://RELAY.xopc.ai/ '], 'https://discovery.xopc.ai/pkarr');
    expect(b.runtimeKey).toBe(a.runtimeKey);
    expect(c.runtimeKey).toBe(a.runtimeKey);
    expect(startCount).toBe(1);
    const other = await transport.start(key, ['https://relay-b.xopc.ai/'], 'https://discovery.xopc.ai/pkarr');
    expect(other.runtimeKey).not.toBe(a.runtimeKey);
    expect(startCount).toBe(2);
  });

  it('keeps case-sensitive discovery paths, trailing slashes and query values separate', async () => {
    const mockNative: XopcLinkNativeModule = {
      start: vi.fn(async () => JSON.stringify({ ok: true, clientEndpointId: '11'.repeat(32), localGuardToken: 'guard' })),
      ensurePeerProxy: vi.fn(async () => '{"ok":false}'),
      notifyNetworkChanged: vi.fn(async () => '{"ok":true}'),
      peerPath: vi.fn(async () => '{"ok":true,"path":null}'),
      close: vi.fn(async () => {}),
    };
    const transport = new XopcLinkTransport(mockNative);
    const addresses = ['TeamA?Key=AbC', 'teama?Key=AbC', 'TeamA/?Key=AbC', 'TeamA?Key=abc'];
    const runtimes = await Promise.all(addresses.map(path =>
      transport.start('22'.repeat(32), ['https://relay.xopc.ai/'], `https://discovery.xopc.ai/${path}`),
    ));
    expect(new Set(runtimes.map(runtime => runtime.runtimeKey)).size).toBe(addresses.length);
    expect(mockNative.start).toHaveBeenCalledTimes(addresses.length);
  });

  it('classifies P2P loopback proxy origins as remote rather than loopback', () => {
    const proxyOrigin = 'http://127.0.0.1:45678';
    expect(isLoopbackOrigin(proxyOrigin, false)).toBe(true);
    expect(isLoopbackOrigin(proxyOrigin, true)).toBe(false);
    expect(classifyRouteKind(proxyOrigin, false)).toBe('loopback');
    expect(classifyRouteKind(proxyOrigin, true)).toBe('remote');
    expect(resolveNetworkStatus('offline', isLoopbackOrigin(proxyOrigin, true))).toBe('offline');
    expect(probeTimeoutMs('network-changed', classifyRouteKind(proxyOrigin, true), 'online')).toBe(15000);
    expect(probeTimeoutMs('application-active-probe', classifyRouteKind(proxyOrigin, true), 'online')).toBe(15000);
  });

  it('debounces scheduleNetworkChanged (350ms + 1500ms follow-up) and clears timers on close', async () => {
    vi.useFakeTimers();
    try {
      const mockNative: XopcLinkNativeModule = {
        start: vi.fn(async () => JSON.stringify({ ok: true, clientEndpointId: '11'.repeat(32), localGuardToken: 'guard' })),
        ensurePeerProxy: vi.fn(async () => JSON.stringify({
          ok: true,
          localBaseUrl: 'http://127.0.0.1:45678',
          localWsUrl: 'ws://127.0.0.1:45678',
        })),
        notifyNetworkChanged: vi.fn(async () => '{"ok":true}'),
        peerPath: vi.fn(async () => '{"ok":true,"path":null}'),
        close: vi.fn(async () => {}),
      };
      const transport = new XopcLinkTransport(mockNative);
      // No-op before start
      transport.scheduleNetworkChanged();
      await vi.advanceTimersByTimeAsync(2000);
      expect(mockNative.notifyNetworkChanged).not.toHaveBeenCalled();

      await transport.start('22'.repeat(32));

      // Burst of network changes coalesces into a single 350ms trigger + 1500ms follow-up
      transport.scheduleNetworkChanged();
      await vi.advanceTimersByTimeAsync(200);
      transport.scheduleNetworkChanged();
      await vi.advanceTimersByTimeAsync(200);
      expect(mockNative.notifyNetworkChanged).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(150);
      expect(mockNative.notifyNetworkChanged).toHaveBeenCalledTimes(1);

      await vi.advanceTimersByTimeAsync(1499);
      expect(mockNative.notifyNetworkChanged).toHaveBeenCalledTimes(1);

      await vi.advanceTimersByTimeAsync(1);
      expect(mockNative.notifyNetworkChanged).toHaveBeenCalledTimes(2);

      // Direct notifyNetworkChanged fires immediately
      await transport.notifyNetworkChanged();
      expect(mockNative.notifyNetworkChanged).toHaveBeenCalledTimes(3);

      // close() cancels pending debounce and follow-up timers
      transport.scheduleNetworkChanged();
      await vi.advanceTimersByTimeAsync(100);
      await transport.close();
      await vi.advanceTimersByTimeAsync(3000);
      expect(mockNative.notifyNetworkChanged).toHaveBeenCalledTimes(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it('invalidates a dead peer proxy, unregisters its origins, and recreates cleanly on next ensurePeerProxy', async () => {
    let port = 45678;
    const mockNative: XopcLinkNativeModule = {
      start: vi.fn(async () => JSON.stringify({ ok: true, clientEndpointId: '11'.repeat(32), localGuardToken: 'guard-tok' })),
      ensurePeerProxy: vi.fn(async () => {
        const current = port++;
        return JSON.stringify({
          ok: true,
          localBaseUrl: `http://127.0.0.1:${current}`,
          localWsUrl: `ws://127.0.0.1:${current}`,
        });
      }),
      notifyNetworkChanged: vi.fn(async () => '{"ok":true}'),
      peerPath: vi.fn(async () => '{"ok":true,"path":null}'),
      close: vi.fn(async () => {}),
    };
    const closedOrigins: string[][] = [];
    const transport = new XopcLinkTransport(mockNative, (origins) => { closedOrigins.push(origins); });
    const started = await transport.start('22'.repeat(32));
    const endpointId = 'ab'.repeat(32);

    const first = await transport.ensurePeerProxy({ endpointId, relayUrl: 'https://relay.xopc.ai/' }, started.runtimeKey);
    expect(first.localBaseUrl).toBe('http://127.0.0.1:45678');
    expect(transport.ownsProxyOrigin(first.localBaseUrl)).toBe(true);
    expect(transport.peerProxy(endpointId, started.runtimeKey)).toEqual(first);

    expect(transport.invalidatePeerProxy(endpointId)).toBe(true);
    expect(transport.invalidatePeerProxy(endpointId)).toBe(false);
    expect(transport.peerProxy(endpointId, started.runtimeKey)).toBeUndefined();
    expect(transport.ownsProxyOrigin(first.localBaseUrl)).toBe(false);
    expect(transport.applyLocalGuardHeaders(first.localBaseUrl + '/api/status', {})[XOPC_LINK_LOCAL_GUARD_HEADER]).toBeUndefined();
    expect(closedOrigins).toEqual([['http://127.0.0.1:45678', 'ws://127.0.0.1:45678']]);

    const second = await transport.ensurePeerProxy({ endpointId, relayUrl: 'https://relay.xopc.ai/' }, started.runtimeKey);
    expect(second.localBaseUrl).toBe('http://127.0.0.1:45679');
    expect(transport.ownsProxyOrigin(second.localBaseUrl)).toBe(true);
    expect(transport.applyLocalGuardHeaders(second.localBaseUrl + '/api/status', {})[XOPC_LINK_LOCAL_GUARD_HEADER]).toBe('guard-tok');
  });
});
