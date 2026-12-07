import { describe, expect, it, vi } from 'vitest';

import {
  formatMobilePairingInvitation,
  formatMobilePairingInvitationV5,
  readMobilePairingInvitation,
} from '../entry/src/main/ets/common/protocol.ets';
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

  it('scopes X-Xopc-Link-Guard header strictly to 127.0.0.1 loopback proxies', () => {
    const mockNative: XopcLinkNativeModule = {
      start: vi.fn(() => JSON.stringify({ ok: true, clientEndpointId: '11'.repeat(32), localGuardToken: 'secret-guard' })),
      ensurePeerProxy: vi.fn(() => JSON.stringify({
        ok: true,
        localBaseUrl: 'http://127.0.0.1:45678',
        localWsUrl: 'ws://127.0.0.1:45678',
      })),
      notifyNetworkChanged: vi.fn(() => '{"ok":true}'),
      peerPath: vi.fn(() => '{"ok":true,"path":null}'),
      close: vi.fn(),
    };

    const transport = new XopcLinkTransport(mockNative);
    const started = transport.start('22'.repeat(32));
    expect(started.clientEndpointId).toBe('11'.repeat(32));

    const proxy = transport.ensurePeerProxy({
      endpointId: 'ab'.repeat(32),
      relayUrl: 'https://relay.xopc.ai/',
    });
    expect(proxy.localBaseUrl).toBe('http://127.0.0.1:45678');

    const localHeaders = transport.applyLocalGuardHeaders('http://127.0.0.1:45678/api/health', {});
    expect(localHeaders[XOPC_LINK_LOCAL_GUARD_HEADER]).toBe('secret-guard');

    const remoteHeaders = transport.applyLocalGuardHeaders('https://abc.frp.xopc.ai/api/health', {});
    expect(remoteHeaders[XOPC_LINK_LOCAL_GUARD_HEADER]).toBeUndefined();

    transport.notifyNetworkChanged();
    transport.close();
    expect(mockNative.notifyNetworkChanged).toHaveBeenCalledTimes(1);
    expect(mockNative.close).toHaveBeenCalledTimes(1);
  });
});
