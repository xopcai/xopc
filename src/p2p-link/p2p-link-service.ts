import { EventEmitter } from 'node:events';

import { listDevices } from '../storage/sqlite/device-access-repository.js';
import { getMaxActiveMobilePairingExpiresAt } from '../storage/sqlite/device-pairing-repository.js';
import { createLogger } from '../utils/logger.js';
import { resolveP2pLinkDaemonBinary } from './p2p-link-binary.js';
import {
  bindDeviceP2pEndpoint,
  loadP2pPeerBindings,
  resolveP2pLinkKeyPath,
  resolveP2pLinkPeersPath,
  unbindDeviceP2pEndpoint,
} from './p2p-link-peers.js';
import {
  spawnP2pLinkDaemon,
  type DaemonEvent,
  type DaemonVoiceEouRequest,
  type DaemonVoiceEouResponse,
  type DaemonVoiceSignalPayload,
  type DaemonVoiceStats,
  type P2pLinkProcessHandle,
} from './p2p-link-process.js';
import type {
  P2pLinkPairedPeer,
  P2pLinkServiceConfig,
  P2pLinkState,
  P2pLinkStatus,
  P2pPeerPathSnapshot,
} from './p2p-link-types.js';

const log = createLogger('P2pLink');
const MAX_RESTART_DELAY_MS = 15_000;
const DEFAULT_WATCHDOG_INTERVAL_MS = 30_000;
const WATCHDOG_FAILURE_THRESHOLD = 2;
const DEFAULT_RELAY_URLS = ['https://relay.xopc.ai/'];
const DEFAULT_DISCOVERY_URL = 'https://discovery.xopc.ai/pkarr';

function computeRestartDelayMs(attempt: number): number {
  return Math.min(MAX_RESTART_DELAY_MS, 500 * 2 ** Math.min(attempt, 5));
}

const SOCKET_ADDR_V4_RE = /^(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}):(\d{1,5})$/;
const SOCKET_ADDR_V6_RE = /^\[([0-9a-fA-F:]+)\]:(\d{1,5})$/;

function classifyDirectAddr(raw: string): 'lan' | 'public' | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const v4 = SOCKET_ADDR_V4_RE.exec(trimmed);
  if (v4) {
    const port = Number(v4[2]);
    if (port < 1 || port > 65535) return null;
    const octets = v4[1].split('.').map(Number);
    if (octets.some((n) => n < 0 || n > 255)) return null;
    const [a, b] = octets;
    if (a === 127 || a === 0 || (a === 169 && b === 254) || a >= 224) return null;
    const isPrivate = a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
    return isPrivate ? 'lan' : 'public';
  }
  const v6 = SOCKET_ADDR_V6_RE.exec(trimmed);
  if (v6) {
    const port = Number(v6[2]);
    if (port < 1 || port > 65535) return null;
    const ip = v6[1].toLowerCase();
    if (ip === '::1' || ip === '::' || ip.startsWith('fe80:') || ip.startsWith('ff')) return null;
    const isUla = ip.startsWith('fc') || ip.startsWith('fd');
    return isUla ? 'lan' : 'public';
  }
  return null;
}

function normalizeDirectAddrs(values: unknown): string[] {
  if (!Array.isArray(values)) return [];
  const seen = new Set<string>();
  const lan: string[] = [];
  const pub: string[] = [];
  for (const item of values) {
    if (typeof item !== 'string') continue;
    const trimmed = item.trim();
    const kind = classifyDirectAddr(trimmed);
    if (!kind || seen.has(trimmed)) continue;
    seen.add(trimmed);
    if (kind === 'lan') lan.push(trimmed);
    else pub.push(trimmed);
  }
  return [...lan, ...pub].slice(0, 8);
}

function extractDirectAddrsFromEndpointAddr(endpointAddr: unknown): string[] {
  if (!endpointAddr || typeof endpointAddr !== 'object') return [];
  const record = endpointAddr as { addrs?: unknown; direct_addrs?: unknown };
  if (Array.isArray(record.direct_addrs)) {
    return normalizeDirectAddrs(record.direct_addrs);
  }
  if (!Array.isArray(record.addrs)) return [];
  const rawIps: string[] = [];
  for (const entry of record.addrs) {
    if (typeof entry === 'string') {
      rawIps.push(entry);
    } else if (entry && typeof entry === 'object' && 'Ip' in entry && typeof (entry as { Ip?: unknown }).Ip === 'string') {
      rawIps.push((entry as { Ip: string }).Ip);
    }
  }
  return normalizeDirectAddrs(rawIps);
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
  private directAddrs: string[] = [];
  private startedAt: string | null = null;
  private uptimeSecs: number | null = null;
  private relayConnected: boolean | null = null;
  private lastError: string | null = null;
  private activePeers: P2pPeerPathSnapshot[] = [];
  private gatewayPort: number | null = null;
  private ingressPort: number | undefined;
  private ingressPortProvider: (() => Promise<number>) | undefined;
  private stopping = false;
  private restartAttempt = 0;
  private restartTimer: ReturnType<typeof setTimeout> | null = null;
  private watchdogTimer: ReturnType<typeof setInterval> | null = null;
  private watchdogProbeInFlight = false;
  private consecutiveWatchdogFailures = 0;
  private startInFlight: Promise<P2pLinkStatus> | null = null;

  configure(cfg: Partial<P2pLinkServiceConfig>): void {
    const nextDisableRelays = cfg.disableRelays ?? this.cfg.disableRelays;
    const nextRelayUrls =
      cfg.relayUrls !== undefined
        ? cfg.relayUrls.length > 0 || nextDisableRelays
          ? [...cfg.relayUrls]
          : this.cfg.relayUrls
        : this.cfg.relayUrls;
    this.cfg = {
      ...this.cfg,
      ...cfg,
      relayUrls: nextRelayUrls,
      disableRelays: nextDisableRelays,
    };
  }

  /** Sets the dedicated loopback remote-ingress port managed by GatewayServer. */
  setIngressPort(port: number | undefined): void {
    this.ingressPort = port;
  }

  /** Registers a lazy provider that binds the isolated P2P loopback ingress listener on first use. */
  setIngressPortProvider(provider: (() => Promise<number>) | undefined): void {
    this.ingressPortProvider = provider;
  }

  async ensureIngressPort(): Promise<number | undefined> {
    if (this.ingressPort !== undefined) return this.ingressPort;
    const provider = this.ingressPortProvider;
    if (!provider) return undefined;
    const port = await provider();
    if (this.ingressPortProvider !== provider) return undefined;
    if (this.ingressPort === undefined) this.setIngressPort(port);
    return this.ingressPort;
  }

  getIngressPort(): number | undefined {
    return this.ingressPort;
  }

  private resolvePeerSummary(): {
    allowedEndpointIds: string[];
    activePeers: P2pPeerPathSnapshot[];
    pairedPeers: P2pLinkPairedPeer[];
  } {
    const peersPath = resolveP2pLinkPeersPath(this.cfg.peersPath);
    const bindings = loadP2pPeerBindings(peersPath);

    let activeDevicesById: Map<string, { displayName: string; platform: string }> | null = null;
    try {
      const devices = listDevices();
      activeDevicesById = new Map(
        devices
          .filter((d) => d.revokedAt === undefined)
          .map((d) => [d.id, { displayName: d.displayName, platform: d.platform }]),
      );
    } catch {
      // SQLite may be closed in standalone unit tests without a database.
      activeDevicesById = null;
    }

    const activeBindings = activeDevicesById
      ? bindings.filter((item) => activeDevicesById.has(item.deviceId))
      : bindings;

    const allowedEndpointIds = [...new Set(activeBindings.map((item) => item.endpointId))];

    const endpointMeta = new Map<string, { deviceId: string; displayName: string | null; platform: string | null }>();
    for (const binding of activeBindings) {
      const dev = activeDevicesById?.get(binding.deviceId);
      endpointMeta.set(binding.endpointId.toLowerCase(), {
        deviceId: binding.deviceId,
        displayName: dev?.displayName ?? null,
        platform: dev?.platform ?? null,
      });
    }

    const activeEndpointSet = new Set(
      this.activePeers.map((peer) => peer.remote_endpoint_id.toLowerCase()),
    );

    const activePeers: P2pPeerPathSnapshot[] = this.activePeers.map((peer) => {
      const meta = endpointMeta.get(peer.remote_endpoint_id.toLowerCase());
      return {
        ...peer,
        deviceId: meta?.deviceId ?? null,
        displayName: meta?.displayName ?? null,
        platform: meta?.platform ?? null,
      };
    });

    const pairedPeers: P2pLinkPairedPeer[] = activeBindings.map((binding) => {
      const dev = activeDevicesById?.get(binding.deviceId);
      return {
        deviceId: binding.deviceId,
        endpointId: binding.endpointId,
        boundAt: binding.boundAt,
        displayName: dev?.displayName ?? null,
        platform: dev?.platform ?? null,
        active: activeEndpointSet.has(binding.endpointId.toLowerCase()),
      };
    });

    return { allowedEndpointIds, activePeers, pairedPeers };
  }

  private resolveActiveAllowedEndpointIds(): string[] {
    return this.resolvePeerSummary().allowedEndpointIds;
  }

  getStatus(): P2pLinkStatus {
    const binaryAvailable = resolveP2pLinkDaemonBinary(this.cfg.binaryPath) !== null;
    const summary = this.resolvePeerSummary();
    return {
      enabled: this.cfg.enabled,
      state: this.state,
      endpointId: this.endpointId,
      directAddrs: [...this.directAddrs],
      relayUrls: [...this.cfg.relayUrls],
      discoveryUrl: this.cfg.disableRelays ? null : this.cfg.discoveryUrl,
      disableRelays: this.cfg.disableRelays,
      pid: this.handle?.pid ?? null,
      startedAt: this.startedAt,
      uptimeSecs: this.uptimeSecs,
      relayConnected: this.relayConnected,
      lastError: this.lastError,
      allowedPeerCount: summary.allowedEndpointIds.length,
      activePeers: summary.activePeers,
      pairedPeers: summary.pairedPeers,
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

  async start(gatewayPort?: number): Promise<P2pLinkStatus> {
    if (this.startInFlight) return this.startInFlight;
    const ingressPort = await this.ensureIngressPort();
    const targetPort = ingressPort ?? gatewayPort ?? this.gatewayPort ?? undefined;
    if (!targetPort || targetPort <= 0) {
      throw new Error('P2P ingress port is not configured');
    }
    if (this.startInFlight) return this.startInFlight;
    if (this.handle && this.state === 'running' && this.gatewayPort === targetPort) {
      return this.getStatus();
    }

    this.gatewayPort = targetPort;
    this.stopping = false;
    this.clearRestartTimer();

    const task = this.startInternal(targetPort).finally(() => {
      if (this.startInFlight === task) this.startInFlight = null;
    });
    this.startInFlight = task;
    return task;
  }

  async restart(gatewayPort?: number): Promise<P2pLinkStatus> {
    const targetPort = this.ingressPort ?? gatewayPort ?? this.gatewayPort ?? undefined;
    await this.stop();
    return this.start(targetPort);
  }

  private async startInternal(targetPort: number): Promise<P2pLinkStatus> {
    this.clearWatchdogTimer();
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
    const allowPeers = this.resolveActiveAllowedEndpointIds();
    const gatewayHost = this.ingressPort !== undefined ? '127.0.0.1' : (this.cfg.gatewayHost ?? '127.0.0.1');
    const gatewayTarget = `${gatewayHost}:${targetPort}`;

    let handle: P2pLinkProcessHandle | null = null;
    try {
      handle = await spawnP2pLinkDaemon({
        binaryPath,
        gatewayTarget,
        keyPath,
        relayUrls: this.cfg.relayUrls,
        discoveryUrl: this.cfg.discoveryUrl,
        disableRelays: this.cfg.disableRelays,
        allowPeers,
        commandTimeoutMs: this.cfg.commandTimeoutMs,
        onExit: (code, signal) => {
          if (handle) {
            this.handleUnexpectedExit(handle, code, signal);
          }
        },
      });

      if (this.stopping) {
        await handle.stop().catch(() => {});
        this.handle = null;
        this.activePeers = [];
        this.startedAt = null;
        this.uptimeSecs = null;
        this.relayConnected = null;
        this.state = 'stopped';
        this.emitStatus();
        return this.getStatus();
      }

      this.handle = handle;
      this.endpointId = handle.endpointId;
      this.directAddrs = extractDirectAddrsFromEndpointAddr(handle.endpointAddr);
      this.startedAt = new Date().toISOString();
      this.uptimeSecs = null;
      this.relayConnected = null;
      this.state = 'running';
      this.lastError = null;
      this.restartAttempt = 0;

      // Reconcile allowlist and pairing window immediately after startup to eliminate any
      // window between reading peer state and the daemon becoming ready.
      await this.syncAllowedPeers();
      await this.syncPairingWindow();

      if (this.stopping) {
        return this.getStatus();
      }

      this.startWatchdog();

      log.info(
        { endpointId: handle.endpointId, pid: handle.pid, gatewayTarget, allowedPeers: this.resolveActiveAllowedEndpointIds().length },
        'xopc-link daemon started',
      );
      this.emitStatus();
      return this.getStatus();
    } catch (err) {
      const em = err instanceof Error ? err.message : String(err);
      this.state = 'error';
      this.lastError = em;
      this.handle = null;
      this.uptimeSecs = null;
      this.relayConnected = null;
      log.error({ err, gatewayTarget, errorMessage: em }, `Failed to start xopc-link daemon: ${em}`);
      this.emitStatus();
      throw err;
    }
  }

  private scheduleRestart(port: number, lastError: string): void {
    if (this.stopping) return;
    this.restartAttempt += 1;
    const delayMs = computeRestartDelayMs(this.restartAttempt);
    this.state = 'reconnecting';
    this.lastError = lastError;
    log.warn(
      { attempt: this.restartAttempt, delayMs, lastError },
      `xopc-link daemon restart scheduled in ${delayMs}ms`,
    );
    this.emitStatus();

    this.clearRestartTimer();
    this.restartTimer = setTimeout(() => {
      this.restartTimer = null;
      if (this.stopping) return;
      void this.start(port).catch((err) => {
        const em = err instanceof Error ? err.message : String(err);
        log.warn({ err, attempt: this.restartAttempt, errorMessage: em }, `xopc-link daemon restart attempt failed: ${em}`);
        if (!this.stopping) {
          this.scheduleRestart(port, em);
        }
      });
    }, delayMs);
  }

  private handleUnexpectedExit(
    exitedHandle: P2pLinkProcessHandle,
    code: number | null,
    signal: NodeJS.Signals | null,
  ): void {
    if (this.handle !== exitedHandle) return;
    this.clearWatchdogTimer();
    this.handle = null;
    this.activePeers = [];
    this.directAddrs = [];
    this.uptimeSecs = null;
    this.relayConnected = null;

    if (this.stopping) {
      this.state = 'stopped';
      this.emitStatus();
      return;
    }

    const port = this.ingressPort ?? this.gatewayPort;
    const reason = `xopc-link-daemon exited unexpectedly (code=${code ?? 'null'}, signal=${signal ?? 'null'})`;
    if (port === null) {
      this.state = 'error';
      this.lastError = reason;
      this.emitStatus();
      return;
    }
    this.scheduleRestart(port, reason);
  }

  private clearRestartTimer(): void {
    if (this.restartTimer) {
      clearTimeout(this.restartTimer);
      this.restartTimer = null;
    }
  }

  private startWatchdog(): void {
    this.clearWatchdogTimer();
    const intervalMs = Math.max(50, this.cfg.watchdogIntervalMs ?? DEFAULT_WATCHDOG_INTERVAL_MS);
    this.watchdogTimer = setInterval(() => {
      void this.runWatchdogProbe();
    }, intervalMs);
    this.watchdogTimer.unref?.();
  }

  private clearWatchdogTimer(): void {
    if (this.watchdogTimer) {
      clearInterval(this.watchdogTimer);
      this.watchdogTimer = null;
    }
    this.watchdogProbeInFlight = false;
    this.consecutiveWatchdogFailures = 0;
  }

  private applyStatusReply(reply: Extract<DaemonEvent, { event: 'status' }>): void {
    this.endpointId = reply.endpoint_id;
    this.activePeers = reply.active_peers;
    if (Array.isArray(reply.direct_addrs)) {
      this.directAddrs = normalizeDirectAddrs(reply.direct_addrs);
    }
    this.uptimeSecs = typeof reply.uptime_secs === 'number' ? reply.uptime_secs : null;
    this.relayConnected = typeof reply.relay_connected === 'boolean' ? reply.relay_connected : null;
  }

  private async runWatchdogProbe(): Promise<void> {
    if (this.stopping || this.state !== 'running' || !this.handle || this.watchdogProbeInFlight) {
      return;
    }
    const probedHandle = this.handle;
    this.watchdogProbeInFlight = true;
    try {
      const reply = await probedHandle.sendCommand({ cmd: 'status' });
      if (this.handle !== probedHandle || this.stopping) return;
      if (reply.event === 'status') {
        this.consecutiveWatchdogFailures = 0;
        this.applyStatusReply(reply);
        return;
      }
      throw new Error(reply.event === 'error' ? reply.message : `Unexpected watchdog status reply: ${reply.event}`);
    } catch (err) {
      if (this.handle !== probedHandle || this.stopping || this.state !== 'running') {
        return;
      }
      const em = err instanceof Error ? err.message : String(err);
      this.consecutiveWatchdogFailures += 1;
      if (this.consecutiveWatchdogFailures < WATCHDOG_FAILURE_THRESHOLD) {
        log.warn(
          {
            phase: 'watchdog_probe_failed',
            pid: probedHandle.pid,
            consecutiveFailures: this.consecutiveWatchdogFailures,
            errorMessage: em,
          },
          `xopc-link daemon watchdog probe failed (${this.consecutiveWatchdogFailures}/${WATCHDOG_FAILURE_THRESHOLD}): ${em}`,
        );
        return;
      }

      const failures = this.consecutiveWatchdogFailures;
      log.warn(
        {
          phase: 'watchdog_restart',
          pid: probedHandle.pid,
          consecutiveFailures: failures,
          errorMessage: em,
        },
        `xopc-link daemon failed ${failures} consecutive watchdog probes; forcing restart`,
      );
      await this.forceRestartFromWatchdog(probedHandle, `Watchdog probe failed ${failures} times: ${em}`);
    } finally {
      this.watchdogProbeInFlight = false;
    }
  }

  private async forceRestartFromWatchdog(
    hungHandle: P2pLinkProcessHandle,
    reason: string,
  ): Promise<void> {
    this.clearWatchdogTimer();
    if (this.handle !== hungHandle || this.stopping) return;

    const port = this.ingressPort ?? this.gatewayPort;
    this.handle = null;
    this.activePeers = [];
    this.directAddrs = [];
    this.uptimeSecs = null;
    this.relayConnected = null;
    this.state = 'reconnecting';
    this.lastError = reason;
    this.emitStatus();

    await hungHandle.stop().catch(() => {});

    if (this.stopping) return;
    if (!port || port <= 0) {
      this.state = 'error';
      this.emitStatus();
      return;
    }

    try {
      await this.start(port);
    } catch (err) {
      const em = err instanceof Error ? err.message : String(err);
      log.warn(
        { err, errorMessage: em, phase: 'watchdog_restart' },
        `xopc-link daemon watchdog restart failed: ${em}`,
      );
      if (!this.stopping) {
        this.scheduleRestart(port, em);
      }
    }
  }

  async stop(): Promise<void> {
    this.stopping = true;
    this.clearRestartTimer();
    this.clearWatchdogTimer();
    const inFlight = this.startInFlight;
    if (inFlight) {
      await inFlight.catch(() => {});
    }
    this.clearWatchdogTimer();
    const current = this.handle;
    this.handle = null;
    if (current) {
      await current.stop();
    }
    this.activePeers = [];
    this.directAddrs = [];
    this.startedAt = null;
    this.uptimeSecs = null;
    this.relayConnected = null;
    this.state = 'stopped';
    this.emitStatus();
  }

  async shutdown(): Promise<void> {
    this.ingressPort = undefined;
    this.ingressPortProvider = undefined;
    await this.stop();
  }

  /** Reconciles the daemon allowlist with active (non-revoked) devices in SQLite + peer bindings. */
  async syncAllowedPeers(): Promise<string[]> {
    const endpointIds = this.resolveActiveAllowedEndpointIds();
    if (this.handle) {
      try {
        await this.handle.sendCommand({ cmd: 'replace_allowed_peers', endpoint_ids: endpointIds });
      } catch (err) {
        const em = err instanceof Error ? err.message : String(err);
        log.warn({ count: endpointIds.length, errorMessage: em }, `Failed to sync allowed peers to daemon: ${em}`);
      }
    }
    return endpointIds;
  }

  async allowDevicePeer(deviceId: string, endpointId: string): Promise<void> {
    const peersPath = resolveP2pLinkPeersPath(this.cfg.peersPath);
    const binding = bindDeviceP2pEndpoint(deviceId, endpointId, peersPath);
    await this.syncAllowedPeers();
    log.info({ phase: 'peer_allowed', deviceId, endpointId: binding.endpointId }, 'P2P peer allowed');
    this.emitStatus();
  }

  isDevicePeer(deviceId: string, endpointId: string): boolean {
    const peers = loadP2pPeerBindings(resolveP2pLinkPeersPath(this.cfg.peersPath));
    return peers.some(peer => peer.deviceId === deviceId && peer.endpointId === endpointId);
  }

  async revokeDevicePeer(deviceId: string): Promise<boolean> {
    const peersPath = resolveP2pLinkPeersPath(this.cfg.peersPath);
    const removed = unbindDeviceP2pEndpoint(deviceId, peersPath);
    await this.syncAllowedPeers();
    log.info(
      {
        phase: 'peer_revoked',
        deviceId,
        endpointId: removed?.endpointId ?? null,
        removed: removed !== null,
      },
      removed ? 'P2P peer revoked' : 'P2P peer revoke requested for unbound device',
    );
    this.emitStatus();
    return removed !== null;
  }

  /** Reconciles the daemon pairing window with remaining active mobile pairing setups in SQLite. */
  async syncPairingWindow(now = Date.now()): Promise<boolean> {
    if (!this.handle) return false;
    let maxExpiresAt: number | null = null;
    try {
      maxExpiresAt = getMaxActiveMobilePairingExpiresAt(now);
    } catch {
      // SQLite may be closed in standalone unit tests without a database.
      return false;
    }
    if (maxExpiresAt !== null && maxExpiresAt > now) {
      const ttlSecs = Math.max(1, Math.ceil((maxExpiresAt - now) / 1_000));
      await this.openPairingWindow(ttlSecs);
      return true;
    }
    await this.closePairingWindow();
    return false;
  }

  async openPairingWindow(ttlSecs = 600): Promise<void> {
    if (!this.handle) return;
    const normalizedTtl = Math.max(1, Math.floor(ttlSecs));
    try {
      await this.handle.sendCommand({ cmd: 'open_pairing_window', ttl_secs: normalizedTtl });
      log.info({ phase: 'pairing_window_opened', ttlSecs: normalizedTtl }, `Opened P2P pairing window (${normalizedTtl}s)`);
    } catch (err) {
      const em = err instanceof Error ? err.message : String(err);
      log.warn({ ttlSecs: normalizedTtl, errorMessage: em }, `Failed to open P2P pairing window: ${em}`);
    }
  }

  async closePairingWindow(): Promise<void> {
    if (!this.handle) return;
    try {
      await this.handle.sendCommand({ cmd: 'close_pairing_window' });
      log.info({ phase: 'pairing_window_closed' }, 'Closed P2P pairing window');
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
      await this.refreshStatus();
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
          this.applyStatusReply(reply);
        }
      } catch (err) {
        const em = err instanceof Error ? err.message : String(err);
        log.debug({ errorMessage: em }, `Failed to refresh xopc-link peer snapshots: ${em}`);
      }
    }
    return this.getStatus();
  }

  /** Returns true when xopc-link-daemon is running and ready to serve Voice v4 media & EOU IPC. */
  isVoiceMediaAvailable(): boolean {
    return this.state === 'running' && this.handle !== null;
  }

  async openVoiceMediaSession(input: {
    sessionId: string;
    mediaToken: string;
    mode: 'quic_opus' | 'webrtc_opus';
    ipcSocketPath?: string;
    connectionEpoch?: number;
    opusConfig?: {
      sampleRate: number;
      channels: number;
      uplinkBitrateBps: number;
      downlinkBitrateBps: number;
      dtx: boolean;
      inbandFec: boolean;
    };
  }): Promise<boolean> {
    if (!this.handle) return false;
    try {
      const reply = await this.handle.sendCommand({
        cmd: 'voice_open_session',
        session_id: input.sessionId,
        media_token: input.mediaToken,
        mode: input.mode,
        ...(input.ipcSocketPath ? { ipc_socket_path: input.ipcSocketPath } : {}),
        ...(input.connectionEpoch !== undefined ? { connection_epoch: input.connectionEpoch } : {}),
        ...(input.opusConfig ? { opus_config: input.opusConfig } : {}),
      });
      return reply.event === 'ok';
    } catch (err) {
      const em = err instanceof Error ? err.message : String(err);
      log.warn({ sessionId: input.sessionId, mode: input.mode, errorMessage: em }, `Failed to open daemon voice media session: ${em}`);
      return false;
    }
  }

  async updateVoiceMediaEpoch(sessionId: string, connectionEpoch: number): Promise<boolean> {
    if (!this.handle) return false;
    try {
      const reply = await this.handle.sendCommand({
        cmd: 'voice_update_epoch',
        session_id: sessionId,
        connection_epoch: connectionEpoch,
      });
      return reply.event === 'ok';
    } catch {
      return false;
    }
  }

  async sendVoiceWebRtcSignal(
    sessionId: string,
    signal: DaemonVoiceSignalPayload,
  ): Promise<DaemonVoiceSignalPayload | null> {
    if (!this.handle) return null;
    const reply = await this.handle.sendCommand({
      cmd: 'voice_web_rtc_signal',
      session_id: sessionId,
      signal,
    });
    if (reply.event === 'voice_web_rtc_signal') {
      return reply.signal ?? null;
    }
    if (reply.event === 'error') {
      throw new Error(reply.message);
    }
    return null;
  }

  async closeVoiceMediaSession(sessionId: string): Promise<boolean> {
    if (!this.handle) return false;
    try {
      const reply = await this.handle.sendCommand({
        cmd: 'voice_close_session',
        session_id: sessionId,
      });
      return reply.event === 'ok';
    } catch {
      return false;
    }
  }

  async getVoiceMediaStats(sessionId: string): Promise<DaemonVoiceStats | null> {
    if (!this.handle) return null;
    try {
      const reply = await this.handle.sendCommand({
        cmd: 'voice_session_stats',
        session_id: sessionId,
      });
      return reply.event === 'voice_stats' ? reply.stats : null;
    } catch {
      return null;
    }
  }

  async evaluateVoiceTurn(request: DaemonVoiceEouRequest): Promise<DaemonVoiceEouResponse | null> {
    if (!this.handle) return null;
    try {
      const reply = await this.handle.sendCommand({
        cmd: 'voice_eval_turn',
        request,
      });
      return reply.event === 'voice_turn_evaluated' ? reply.result : null;
    } catch {
      return null;
    }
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
