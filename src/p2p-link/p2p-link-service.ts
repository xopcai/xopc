import { EventEmitter } from 'node:events';

import { createLogger } from '../utils/logger.js';
import { resolveP2pLinkDaemonBinary } from './p2p-link-binary.js';
import {
  bindDeviceP2pEndpoint,
  listAllowedP2pEndpointIds,
  resolveP2pLinkKeyPath,
  resolveP2pLinkPeersPath,
  unbindDeviceP2pEndpoint,
} from './p2p-link-peers.js';
import { spawnP2pLinkDaemon, type P2pLinkProcessHandle } from './p2p-link-process.js';
import type {
  P2pLinkServiceConfig,
  P2pLinkState,
  P2pLinkStatus,
  P2pPeerPathSnapshot,
} from './p2p-link-types.js';

const log = createLogger('P2pLink');
const MAX_RESTART_DELAY_MS = 15_000;
const DEFAULT_RELAY_URLS = ['https://relay.xopc.ai/'];
const DEFAULT_DISCOVERY_URL = 'https://discovery.xopc.ai/pkarr';

function computeRestartDelayMs(attempt: number): number {
  return Math.min(MAX_RESTART_DELAY_MS, 500 * 2 ** Math.min(attempt, 5));
}

export class P2pLinkService extends EventEmitter {
  private cfg: P2pLinkServiceConfig = {
    enabled: false,
    autoStart: false,
    relayUrls: [...DEFAULT_RELAY_URLS],
    discoveryUrl: DEFAULT_DISCOVERY_URL,
    disableRelays: false,
  };
  private handle: P2pLinkProcessHandle | null = null;
  private state: P2pLinkState = 'stopped';
  private endpointId: string | null = null;
  private startedAt: string | null = null;
  private lastError: string | null = null;
  private activePeers: P2pPeerPathSnapshot[] = [];
  private gatewayPort: number | null = null;
  private stopping = false;
  private restartAttempt = 0;
  private restartTimer: ReturnType<typeof setTimeout> | null = null;
  private startInFlight: Promise<P2pLinkStatus> | null = null;

  configure(cfg: Partial<P2pLinkServiceConfig>): void {
    this.cfg = {
      ...this.cfg,
      ...cfg,
      relayUrls: cfg.relayUrls && cfg.relayUrls.length > 0 ? [...cfg.relayUrls] : this.cfg.relayUrls,
    };
  }

  getStatus(): P2pLinkStatus {
    const peersPath = resolveP2pLinkPeersPath(this.cfg.peersPath);
    const binaryAvailable = resolveP2pLinkDaemonBinary(this.cfg.binaryPath) !== null;
    return {
      enabled: this.cfg.enabled,
      state: this.state,
      endpointId: this.endpointId,
      relayUrls: [...this.cfg.relayUrls],
      discoveryUrl: this.cfg.disableRelays ? null : this.cfg.discoveryUrl,
      disableRelays: this.cfg.disableRelays,
      pid: this.handle?.pid ?? null,
      startedAt: this.startedAt,
      lastError: this.lastError,
      allowedPeerCount: listAllowedP2pEndpointIds(peersPath).length,
      activePeers: [...this.activePeers],
      binaryAvailable,
      config: {
        autoStart: this.cfg.autoStart,
        relayUrls: [...this.cfg.relayUrls],
        discoveryUrl: this.cfg.discoveryUrl,
        disableRelays: this.cfg.disableRelays,
      },
    };
  }

  private emitStatus(): void {
    this.emit('p2p-link:status', this.getStatus());
  }

  async start(gatewayPort: number): Promise<P2pLinkStatus> {
    if (this.startInFlight) return this.startInFlight;
    if (this.handle && this.state === 'running' && this.gatewayPort === gatewayPort) {
      return this.getStatus();
    }

    this.gatewayPort = gatewayPort;
    this.stopping = false;
    this.clearRestartTimer();

    const task = this.startInternal(gatewayPort).finally(() => {
      if (this.startInFlight === task) this.startInFlight = null;
    });
    this.startInFlight = task;
    return task;
  }

  private async startInternal(gatewayPort: number): Promise<P2pLinkStatus> {
    if (this.handle) {
      await this.handle.stop();
      this.handle = null;
    }

    const binaryPath = resolveP2pLinkDaemonBinary(this.cfg.binaryPath);
    if (!binaryPath) {
      this.state = 'error';
      this.lastError = 'xopc-link-daemon binary not found';
      this.emitStatus();
      throw new Error('xopc-link-daemon binary not found. Build native/xopc-link or set XOPC_LINK_DAEMON_BIN.');
    }

    this.state = this.restartAttempt > 0 ? 'reconnecting' : 'starting';
    this.lastError = null;
    this.emitStatus();

    const keyPath = resolveP2pLinkKeyPath(this.cfg.keyPath);
    const peersPath = resolveP2pLinkPeersPath(this.cfg.peersPath);
    const allowPeers = listAllowedP2pEndpointIds(peersPath);
    const gatewayHost = this.cfg.gatewayHost ?? '127.0.0.1';
    const gatewayTarget = `${gatewayHost}:${gatewayPort}`;

    try {
      const handle = await spawnP2pLinkDaemon({
        binaryPath,
        gatewayTarget,
        keyPath,
        relayUrls: this.cfg.relayUrls,
        discoveryUrl: this.cfg.discoveryUrl,
        disableRelays: this.cfg.disableRelays,
        allowPeers,
        onExit: (code, signal) => {
          this.handleUnexpectedExit(handle, code, signal);
        },
      });

      this.handle = handle;
      this.endpointId = handle.endpointId;
      this.startedAt = new Date().toISOString();
      this.state = 'running';
      this.lastError = null;
      this.restartAttempt = 0;
      log.info(
        { endpointId: handle.endpointId, pid: handle.pid, gatewayTarget, allowedPeers: allowPeers.length },
        'xopc-link daemon started',
      );
      this.emitStatus();
      return this.getStatus();
    } catch (err) {
      const em = err instanceof Error ? err.message : String(err);
      this.state = 'error';
      this.lastError = em;
      this.handle = null;
      log.error({ err, gatewayTarget, errorMessage: em }, `Failed to start xopc-link daemon: ${em}`);
      this.emitStatus();
      throw err;
    }
  }

  private handleUnexpectedExit(
    exitedHandle: P2pLinkProcessHandle,
    code: number | null,
    signal: NodeJS.Signals | null,
  ): void {
    if (this.handle !== exitedHandle) return;
    this.handle = null;
    this.activePeers = [];

    if (this.stopping) {
      this.state = 'stopped';
      this.emitStatus();
      return;
    }

    this.restartAttempt += 1;
    const delayMs = computeRestartDelayMs(this.restartAttempt);
    this.state = 'reconnecting';
    this.lastError = `xopc-link-daemon exited unexpectedly (code=${code ?? 'null'}, signal=${signal ?? 'null'})`;
    log.warn(
      { code, signal, attempt: this.restartAttempt, delayMs },
      `xopc-link daemon exited unexpectedly; restarting in ${delayMs}ms`,
    );
    this.emitStatus();

    const port = this.gatewayPort;
    if (port === null) return;
    this.clearRestartTimer();
    this.restartTimer = setTimeout(() => {
      this.restartTimer = null;
      if (this.stopping) return;
      void this.start(port).catch((err) => {
        const em = err instanceof Error ? err.message : String(err);
        log.warn({ err, errorMessage: em }, `xopc-link daemon restart attempt failed: ${em}`);
      });
    }, delayMs);
  }

  private clearRestartTimer(): void {
    if (this.restartTimer) {
      clearTimeout(this.restartTimer);
      this.restartTimer = null;
    }
  }

  async stop(): Promise<void> {
    this.stopping = true;
    this.clearRestartTimer();
    const current = this.handle;
    this.handle = null;
    if (current) {
      await current.stop();
    }
    this.activePeers = [];
    this.startedAt = null;
    this.state = 'stopped';
    this.emitStatus();
  }

  async allowDevicePeer(deviceId: string, endpointId: string): Promise<void> {
    const peersPath = resolveP2pLinkPeersPath(this.cfg.peersPath);
    const binding = bindDeviceP2pEndpoint(deviceId, endpointId, peersPath);
    if (this.handle) {
      try {
        await this.handle.sendCommand({ cmd: 'allow_peer', endpoint_id: binding.endpointId });
      } catch (err) {
        const em = err instanceof Error ? err.message : String(err);
        log.warn({ deviceId, errorMessage: em }, `Failed to push allow_peer to daemon: ${em}`);
      }
    }
    this.emitStatus();
  }

  async revokeDevicePeer(deviceId: string): Promise<boolean> {
    const peersPath = resolveP2pLinkPeersPath(this.cfg.peersPath);
    const removed = unbindDeviceP2pEndpoint(deviceId, peersPath);
    if (!removed) return false;
    if (this.handle) {
      try {
        await this.handle.sendCommand({ cmd: 'revoke_peer', endpoint_id: removed.endpointId });
      } catch (err) {
        const em = err instanceof Error ? err.message : String(err);
        log.warn({ deviceId, errorMessage: em }, `Failed to push revoke_peer to daemon: ${em}`);
      }
    }
    this.emitStatus();
    return true;
  }

  async openPairingWindow(ttlSecs = 600): Promise<void> {
    if (!this.handle) return;
    try {
      await this.handle.sendCommand({ cmd: 'open_pairing_window', ttl_secs: Math.max(1, Math.floor(ttlSecs)) });
    } catch (err) {
      const em = err instanceof Error ? err.message : String(err);
      log.warn({ ttlSecs, errorMessage: em }, `Failed to open P2P pairing window: ${em}`);
    }
  }

  async closePairingWindow(): Promise<void> {
    if (!this.handle) return;
    try {
      await this.handle.sendCommand({ cmd: 'close_pairing_window' });
    } catch (err) {
      const em = err instanceof Error ? err.message : String(err);
      log.warn({ errorMessage: em }, `Failed to close P2P pairing window: ${em}`);
    }
  }

  async notifyNetworkChanged(reason = 'manual'): Promise<boolean> {
    if (!this.handle) return false;
    try {
      await this.handle.sendCommand({ cmd: 'network_changed' });
      log.info({ reason, phase: 'p2p_network_changed' }, `Notified xopc-link daemon of network change (${reason})`);
      return true;
    } catch (err) {
      const em = err instanceof Error ? err.message : String(err);
      log.warn({ reason, errorMessage: em }, `Failed to notify xopc-link daemon of network change: ${em}`);
      return false;
    }
  }

  async refreshStatus(): Promise<P2pLinkStatus> {
    if (this.handle) {
      try {
        const reply = await this.handle.sendCommand({ cmd: 'status' });
        if (reply.event === 'status') {
          this.endpointId = reply.endpoint_id;
          this.activePeers = reply.active_peers;
        }
      } catch (err) {
        const em = err instanceof Error ? err.message : String(err);
        log.debug({ errorMessage: em }, `Failed to refresh xopc-link peer snapshots: ${em}`);
      }
    }
    return this.getStatus();
  }
}

let singleton: P2pLinkService | null = null;

export function getP2pLinkService(): P2pLinkService {
  if (!singleton) singleton = new P2pLinkService();
  return singleton;
}

/** @internal */
export function resetP2pLinkServiceForTests(): void {
  singleton = null;
}
