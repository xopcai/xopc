import { generateKeyPairSync } from 'node:crypto';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  closeXopcDatabase,
  createDevice,
  openXopcDatabase,
  resetXopcDatabaseSingletonForTest,
  revokeDevice,
} from '../../storage/sqlite/index.js';
import {
  bindDeviceP2pEndpoint,
  getDeviceP2pEndpointId,
  isValidP2pEndpointId,
  listAllowedP2pEndpointIds,
  P2pLinkService,
  resolveP2pLinkDaemonBinary,
  unbindDeviceP2pEndpoint,
} from '../index.js';
import { buildDaemonProcessEnv, spawnP2pLinkDaemon } from '../p2p-link-process.js';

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

describe('P2pLinkService lifecycle hardening, IPC correlation, and SQLite allowlist reconciliation', () => {
  const dirs: string[] = [];

  afterEach(() => {
    vi.restoreAllMocks();
    closeXopcDatabase();
    resetXopcDatabaseSingletonForTest();
    while (dirs.length > 0) {
      rmSync(dirs.pop()!, { recursive: true, force: true });
    }
  });

  function makeFakeDaemonScript(dir: string, filename: string, body: string): string {
    const scriptPath = join(dir, filename);
    writeFileSync(scriptPath, `#!/usr/bin/env node\n${body}\n`, 'utf8');
    chmodSync(scriptPath, 0o755);
    return scriptPath;
  }

  it('filters child process env to the strict allowlist (never leaking secrets)', () => {
    const filtered = buildDaemonProcessEnv({
      PATH: '/usr/bin',
      HOME: '/tmp/home',
      RUST_LOG: 'info',
      HTTPS_PROXY: 'http://127.0.0.1:7890',
      OPENAI_API_KEY: 'sk-secret',
      ANTHROPIC_API_KEY: 'sk-ant-secret',
      XOPC_GATEWAY_TOKEN: 'owner-secret',
    });
    expect(filtered.PATH).toBe('/usr/bin');
    expect(filtered.HOME).toBe('/tmp/home');
    expect(filtered.RUST_LOG).toBe('info');
    expect(filtered.HTTPS_PROXY).toBe('http://127.0.0.1:7890');
    expect(filtered.OPENAI_API_KEY).toBeUndefined();
    expect(filtered.ANTHROPIC_API_KEY).toBeUndefined();
    expect(filtered.XOPC_GATEWAY_TOKEN).toBeUndefined();
  });

  it('does not throw TDZ ReferenceError when daemon exits immediately before ready', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'xopc-p2p-tdz-'));
    dirs.push(dir);
    const script = makeFakeDaemonScript(dir, 'crash-early.mjs', 'process.exit(1);');
    const onExit = vi.fn();

    await expect(
      spawnP2pLinkDaemon({
        binaryPath: script,
        gatewayTarget: '127.0.0.1:18790',
        keyPath: join(dir, 'p2p-link.key'),
        relayUrls: [],
        disableRelays: true,
        onExit,
      }),
    ).rejects.toThrow(/exited before ready/);
    expect(onExit).not.toHaveBeenCalled();

    const service = new P2pLinkService();
    service.configure({
      enabled: true,
      disableRelays: true,
      keyPath: join(dir, 'p2p-link.key'),
      peersPath: join(dir, 'p2p-link-peers.json'),
      binaryPath: script,
    });
    await expect(service.start(18790)).rejects.toThrow(/exited before ready/);
    expect(service.getStatus().state).toBe('error');
  });

  it('correlates IPC replies by monotonic id and ignores stale/unmatched ids', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'xopc-p2p-ipc-'));
    dirs.push(dir);
    const script = makeFakeDaemonScript(
      dir,
      'ipc-daemon.mjs',
      `
      import { createInterface } from 'node:readline';
      process.stdout.write(JSON.stringify({ event: 'ready', endpoint_id: '${'ab'.repeat(32)}', endpoint_addr: {} }) + '\\n');
      const rl = createInterface({ input: process.stdin });
      rl.on('line', (line) => {
        const msg = JSON.parse(line);
        if (msg.cmd === 'shutdown') {
          process.stdout.write(JSON.stringify({ id: msg.id, event: 'ok', cmd: 'shutdown' }) + '\\n');
          process.exit(0);
        }
        // Emit an unmatched stale reply first, then the matching reply.
        process.stdout.write(JSON.stringify({ id: 99999, event: 'ok', cmd: 'stale' }) + '\\n');
        process.stdout.write(JSON.stringify({ id: msg.id, event: 'ok', cmd: msg.cmd, detail: 'matched-' + msg.id }) + '\\n');
      });
      `,
    );

    const handle = await spawnP2pLinkDaemon({
      binaryPath: script,
      gatewayTarget: '127.0.0.1:18790',
      keyPath: join(dir, 'p2p-link.key'),
      relayUrls: [],
      disableRelays: true,
    });
    try {
      const reply1 = await handle.sendCommand({ cmd: 'network_changed' });
      expect(reply1).toMatchObject({ event: 'ok', cmd: 'network_changed', detail: 'matched-1' });
      const reply2 = await handle.sendCommand({ cmd: 'close_pairing_window' });
      expect(reply2).toMatchObject({ event: 'ok', cmd: 'close_pairing_window', detail: 'matched-2' });
    } finally {
      await handle.stop();
    }
  });

  it('handles start()/stop() race without leaking a running daemon', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'xopc-p2p-race-'));
    dirs.push(dir);
    const script = makeFakeDaemonScript(
      dir,
      'slow-ready.mjs',
      `
      import { createInterface } from 'node:readline';
      setTimeout(() => {
        process.stdout.write(JSON.stringify({ event: 'ready', endpoint_id: '${'cd'.repeat(32)}', endpoint_addr: {} }) + '\\n');
      }, 150);
      const rl = createInterface({ input: process.stdin });
      rl.on('line', (line) => {
        const msg = JSON.parse(line);
        if (msg.cmd === 'shutdown') {
          process.stdout.write(JSON.stringify({ id: msg.id, event: 'ok', cmd: 'shutdown' }) + '\\n');
          process.exit(0);
        }
        process.stdout.write(JSON.stringify({ id: msg.id, event: 'ok', cmd: msg.cmd }) + '\\n');
      });
      `,
    );

    const service = new P2pLinkService();
    service.configure({
      enabled: true,
      disableRelays: true,
      keyPath: join(dir, 'p2p-link.key'),
      peersPath: join(dir, 'p2p-link-peers.json'),
      binaryPath: script,
    });

    const startPromise = service.start(18790);
    await new Promise((resolve) => setTimeout(resolve, 30));
    await service.stop();
    await startPromise;

    const status = service.getStatus();
    expect(status.state).toBe('stopped');
    expect(status.pid).toBeNull();
  });

  it('reconciles allowlist via replace_allowed_peers on re-bind, shared endpointId, and SQLite revocation', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'xopc-p2p-reconcile-'));
    dirs.push(dir);
    resetXopcDatabaseSingletonForTest();
    openXopcDatabase({ path: join(dir, 'xopc.db') });

    const keys = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    const devA = createDevice({
      displayName: 'Phone A',
      platform: 'ios',
      publicKeyJwk: keys.publicKey.export({ format: 'jwk' }),
      scopes: ['device.self'],
    });
    const devB = createDevice({
      displayName: 'Phone B',
      platform: 'android',
      publicKeyJwk: keys.publicKey.export({ format: 'jwk' }),
      scopes: ['device.self'],
    });

    const script = makeFakeDaemonScript(
      dir,
      'reconcile-daemon.mjs',
      `
      import { createInterface } from 'node:readline';
      let allowed = [];
      process.stdout.write(JSON.stringify({ event: 'ready', endpoint_id: '${'ef'.repeat(32)}', endpoint_addr: {} }) + '\\n');
      const rl = createInterface({ input: process.stdin });
      rl.on('line', (line) => {
        const msg = JSON.parse(line);
        if (msg.cmd === 'replace_allowed_peers') {
          allowed = msg.endpoint_ids;
          process.stdout.write(JSON.stringify({ id: msg.id, event: 'ok', cmd: msg.cmd, detail: JSON.stringify(allowed) }) + '\\n');
        } else if (msg.cmd === 'status') {
          process.stdout.write(JSON.stringify({ id: msg.id, event: 'status', endpoint_id: '${'ef'.repeat(32)}', allowed_peers: allowed.length, active_peers: [] }) + '\\n');
        } else if (msg.cmd === 'shutdown') {
          process.stdout.write(JSON.stringify({ id: msg.id, event: 'ok', cmd: 'shutdown' }) + '\\n');
          process.exit(0);
        } else {
          process.stdout.write(JSON.stringify({ id: msg.id, event: 'ok', cmd: msg.cmd }) + '\\n');
        }
      });
      `,
    );

    const service = new P2pLinkService();
    service.configure({
      enabled: true,
      disableRelays: true,
      keyPath: join(dir, 'p2p-link.key'),
      peersPath: join(dir, 'p2p-link-peers.json'),
      binaryPath: script,
    });

    const ep1 = '11'.repeat(32);
    const ep2 = '22'.repeat(32);

    try {
      await service.start(18790);

      // Re-bind devA from ep1 -> ep2 removes stale ep1.
      await service.allowDevicePeer(devA.id, ep1);
      expect(await service.syncAllowedPeers()).toEqual([ep1]);
      await service.allowDevicePeer(devA.id, ep2);
      expect(await service.syncAllowedPeers()).toEqual([ep2]);

      // Shared endpointId between devA and devB: revoking devA keeps ep2 active for devB.
      await service.allowDevicePeer(devB.id, ep2);
      revokeDevice(devA.id);
      await service.revokeDevicePeer(devA.id);
      expect(await service.syncAllowedPeers()).toEqual([ep2]);

      // Revoking devB removes ep2 completely.
      revokeDevice(devB.id);
      await service.revokeDevicePeer(devB.id);
      expect(await service.syncAllowedPeers()).toEqual([]);
    } finally {
      await service.stop();
    }
  });

  it('enriches activePeers and pairedPeers with SQLite device metadata and exposes uptimeSecs/relayConnected', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'xopc-p2p-meta-'));
    dirs.push(dir);
    resetXopcDatabaseSingletonForTest();
    openXopcDatabase({ path: join(dir, 'xopc.db') });

    const keys = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    const phone = createDevice({
      displayName: 'Alice iPhone 16',
      platform: 'ios',
      publicKeyJwk: keys.publicKey.export({ format: 'jwk' }),
      scopes: ['device.self'],
    });
    const peerEp = '33'.repeat(32);

    const script = makeFakeDaemonScript(
      dir,
      'meta-daemon.mjs',
      `
      import { createInterface } from 'node:readline';
      process.stdout.write(JSON.stringify({ event: 'ready', endpoint_id: '${'ab'.repeat(32)}', endpoint_addr: {} }) + '\\n');
      const rl = createInterface({ input: process.stdin });
      rl.on('line', (line) => {
        const msg = JSON.parse(line);
        if (msg.cmd === 'status') {
          process.stdout.write(JSON.stringify({
            id: msg.id,
            event: 'status',
            endpoint_id: '${'ab'.repeat(32)}',
            allowed_peers: 1,
            uptime_secs: 421,
            relay_connected: true,
            active_peers: [{
              remote_endpoint_id: '${peerEp}',
              selected_kind: 'direct_lan',
              selected_remote_addr: 'Ip(192.168.1.20:51234)',
              rtt_ms: 4,
              paths: [],
            }],
          }) + '\\n');
        } else if (msg.cmd === 'shutdown') {
          process.stdout.write(JSON.stringify({ id: msg.id, event: 'ok', cmd: 'shutdown' }) + '\\n');
          process.exit(0);
        } else {
          process.stdout.write(JSON.stringify({ id: msg.id, event: 'ok', cmd: msg.cmd }) + '\\n');
        }
      });
      `,
    );

    const service = new P2pLinkService();
    service.configure({
      enabled: true,
      disableRelays: true,
      keyPath: join(dir, 'p2p-link.key'),
      peersPath: join(dir, 'p2p-link-peers.json'),
      binaryPath: script,
    });

    try {
      await service.start(18790);
      await service.allowDevicePeer(phone.id, peerEp);
      const status = await service.refreshStatus();

      expect(status.uptimeSecs).toBe(421);
      expect(status.relayConnected).toBe(true);
      expect(status.activePeers).toEqual([
        expect.objectContaining({
          remote_endpoint_id: peerEp,
          deviceId: phone.id,
          displayName: 'Alice iPhone 16',
          platform: 'ios',
          selected_kind: 'direct_lan',
          rtt_ms: 4,
        }),
      ]);
      expect(status.pairedPeers).toEqual([
        expect.objectContaining({
          deviceId: phone.id,
          endpointId: peerEp,
          displayName: 'Alice iPhone 16',
          platform: 'ios',
          active: true,
        }),
      ]);
    } finally {
      await service.stop();
    }
  });

  it('forces daemon restart after 2 consecutive IPC watchdog probe failures and recovers', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'xopc-p2p-watchdog-'));
    dirs.push(dir);
    const runCounterPath = join(dir, 'runs.txt');

    // Run 1 hangs on all `status` commands (triggering 2 consecutive timeouts);
    // Run 2 responds normally to `status`, proving the watchdog forced a restart and recovered.
    const script = makeFakeDaemonScript(
      dir,
      'watchdog-daemon.mjs',
      `
      import { appendFileSync, readFileSync } from 'node:fs';
      import { createInterface } from 'node:readline';
      appendFileSync(${JSON.stringify(runCounterPath)}, '1\\n', 'utf8');
      const runNumber = readFileSync(${JSON.stringify(runCounterPath)}, 'utf8').trim().split('\\n').length;
      process.stdout.write(JSON.stringify({ event: 'ready', endpoint_id: '${'cd'.repeat(32)}', endpoint_addr: {} }) + '\\n');
      const rl = createInterface({ input: process.stdin });
      rl.on('line', (line) => {
        const msg = JSON.parse(line);
        if (msg.cmd === 'status') {
          if (runNumber === 1) {
            // Simulate hung IPC on run 1 by ignoring status probes.
            return;
          }
          process.stdout.write(JSON.stringify({
            id: msg.id,
            event: 'status',
            endpoint_id: '${'cd'.repeat(32)}',
            allowed_peers: 0,
            uptime_secs: 5,
            relay_connected: false,
            active_peers: [],
          }) + '\\n');
        } else if (msg.cmd === 'shutdown') {
          process.stdout.write(JSON.stringify({ id: msg.id, event: 'ok', cmd: 'shutdown' }) + '\\n');
          process.exit(0);
        } else {
          process.stdout.write(JSON.stringify({ id: msg.id, event: 'ok', cmd: msg.cmd }) + '\\n');
        }
      });
      `,
    );

    const service = new P2pLinkService();
    service.configure({
      enabled: true,
      disableRelays: true,
      keyPath: join(dir, 'p2p-link.key'),
      peersPath: join(dir, 'p2p-link-peers.json'),
      binaryPath: script,
      watchdogIntervalMs: 80,
      commandTimeoutMs: 120,
    });

    const states: string[] = [];
    service.on('p2p-link:status', (status) => {
      states.push(status.state);
    });

    try {
      const initial = await service.start(18790);
      const initialPid = initial.pid;
      expect(initialPid).toBeGreaterThan(0);

      await vi.waitFor(
        () => {
          const current = service.getStatus();
          expect(current.state).toBe('running');
          expect(current.pid).toBeGreaterThan(0);
          expect(current.pid).not.toBe(initialPid);
          expect(current.uptimeSecs).toBe(5);
        },
        { timeout: 5_000, interval: 40 },
      );

      expect(states).toContain('reconnecting');
    } finally {
      await service.stop();
    }
  });
});
