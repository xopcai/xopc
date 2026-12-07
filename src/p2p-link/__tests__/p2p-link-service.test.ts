import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import {
  bindDeviceP2pEndpoint,
  getDeviceP2pEndpointId,
  isValidP2pEndpointId,
  listAllowedP2pEndpointIds,
  P2pLinkService,
  resolveP2pLinkDaemonBinary,
  unbindDeviceP2pEndpoint,
} from '../index.js';

describe('p2p-link peer bindings', () => {
  const dirs: string[] = [];

  afterEach(() => {
    while (dirs.length > 0) {
      rmSync(dirs.pop()!, { recursive: true, force: true });
    }
  });

  it('persists, normalizes, lists, and unbinds device endpoint mappings', () => {
    const dir = mkdtempSync(join(tmpdir(), 'xopc-p2p-peers-'));
    dirs.push(dir);
    const peersPath = join(dir, 'p2p-link-peers.json');
    const endpointA = 'AA'.repeat(32);
    const endpointB = 'bb'.repeat(32);

    expect(isValidP2pEndpointId(endpointA)).toBe(true);
    expect(isValidP2pEndpointId('short')).toBe(false);

    const bound = bindDeviceP2pEndpoint('dev-1', endpointA, peersPath);
    expect(bound.endpointId).toBe('aa'.repeat(32));
    bindDeviceP2pEndpoint('dev-2', endpointB, peersPath);

    expect(getDeviceP2pEndpointId('dev-1', peersPath)).toBe('aa'.repeat(32));
    expect(listAllowedP2pEndpointIds(peersPath)).toEqual(['aa'.repeat(32), 'bb'.repeat(32)]);

    const removed = unbindDeviceP2pEndpoint('dev-1', peersPath);
    expect(removed?.endpointId).toBe('aa'.repeat(32));
    expect(getDeviceP2pEndpointId('dev-1', peersPath)).toBeNull();
    expect(listAllowedP2pEndpointIds(peersPath)).toEqual(['bb'.repeat(32)]);
  });
});

describe('P2pLinkService integration with xopc-link-daemon', () => {
  const binary = resolveP2pLinkDaemonBinary();
  const dirs: string[] = [];

  afterEach(() => {
    while (dirs.length > 0) {
      rmSync(dirs.pop()!, { recursive: true, force: true });
    }
  });

  it.skipIf(!binary)('starts daemon, manages peers/pairing/network-change, and shuts down cleanly', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'xopc-p2p-daemon-'));
    dirs.push(dir);

    const mockGateway = createServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ status: 'ok', ready: true }));
    });
    await new Promise<void>((resolve) => mockGateway.listen(0, '127.0.0.1', resolve));
    const addr = mockGateway.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;

    const service = new P2pLinkService();
    service.configure({
      enabled: true,
      autoStart: true,
      relayUrls: ['https://relay.xopc.ai/'],
      discoveryUrl: 'https://discovery.xopc.ai/pkarr',
      disableRelays: true,
      keyPath: join(dir, 'p2p-link.key'),
      peersPath: join(dir, 'p2p-link-peers.json'),
      binaryPath: binary!,
    });

    try {
      const started = await service.start(port);
      expect(started.state).toBe('running');
      expect(started.endpointId).toMatch(/^[0-9a-f]{64}$/);
      expect(started.pid).toBeGreaterThan(0);

      const peerEndpointId = '12'.repeat(32);
      await service.allowDevicePeer('device-1', peerEndpointId);
      await service.openPairingWindow(60);
      expect(await service.notifyNetworkChanged('unit-test')).toBe(true);

      const refreshed = await service.refreshStatus();
      expect(refreshed.allowedPeerCount).toBe(1);
      expect(refreshed.endpointId).toBe(started.endpointId);

      await service.closePairingWindow();
      expect(await service.revokeDevicePeer('device-1')).toBe(true);
      expect(service.getStatus().allowedPeerCount).toBe(0);

      await service.stop();
      const stopped = service.getStatus();
      expect(stopped.state).toBe('stopped');
      expect(stopped.pid).toBeNull();
    } finally {
      await service.stop();
      await new Promise<void>((resolve) => mockGateway.close(() => resolve()));
    }
  });
});
