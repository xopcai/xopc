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
});
