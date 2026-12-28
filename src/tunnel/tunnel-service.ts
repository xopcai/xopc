import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';

import { PACKAGE_VERSION } from '../package-version.js';
import { createLogger } from '../utils/logger.js';
import { TunnelBrokerClient, TunnelBrokerError, resolveBrokerApiBase } from './broker-client.js';
import { clearFrpcPathForProcess, ensureFrpcBinary, publishFrpcPathForProcess } from './frpc-binary.js';
import { removeFrpcConfig, writeFrpcConfig } from './frpc-config.js';
import { type FrpcProcessHandle, spawnFrpcProcess } from './frpc-process.js';
import { TunnelRegistrationSecretError } from './env.js';
import {
  canResumePersistedTunnel,
  persistedFromRegistration,
  registrationFromPersisted,
} from './tunnel-persist.js';
import { clearTunnelState, loadTunnelState, saveTunnelState, updateTunnelState } from './tunnel-state.js';
import { logTunnelAudit } from './tunnel-audit.js';
import type { PersistedTunnelState, TunnelRegistration, TunnelStatus } from './tunnel-types.js';
import type { FrpcDownloadProgress, TunnelStartPhase, TunnelStartProgress } from './tunnel-types.js';

const log = createLogger('Tunnel');
const PUBLIC_PROBE_INTERVAL_MS = 10_000;
const PUBLIC_PROBE_FAILURE_LIMIT = 3;
const MAX_RECONNECT_DELAY_MS = 60_000;
const delay = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

type ActiveTunnelSession = {
  frpcBin: string;
  configPath: string;
  broker: TunnelBrokerClient;
  state: PersistedTunnelState;
  heartbeatIntervalMs: number;
};

type ReconnectOptions = {
  leaseExpired?: boolean;
  immediate?: boolean;
};

export type TunnelNudgeAction =
  | 'woke_reconnect'
  | 'probed_ok'
  | 'triggered_reconnect'
  | 'noop';

function isFatalTunnelAuthError(err: unknown): boolean {
  if (err instanceof TunnelRegistrationSecretError) return true;
  return err instanceof TunnelBrokerError && (err.status === 401 || err.status === 403);
}

function computeReconnectDelayMs(attempt: number): number {
  const exponent = Math.min(Math.max(attempt - 1, 0), 6);
  return Math.min(MAX_RECONNECT_DELAY_MS, 1000 * 2 ** exponent);
}

async function probePublicRoute(publicUrl: string): Promise<void> {
  const url = new URL('/api/health', publicUrl);
  if (url.protocol !== 'https:' || url.username || url.password) throw new Error('Tunnel public route requires HTTPS');
  const response = await fetch(url, {
    redirect: 'error', cache: 'no-store', headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(5_000),
  });
  if (!response.ok || !response.headers.get('content-type')?.startsWith('application/json')) {
    await response.body?.cancel();
    throw new Error(`Tunnel public route did not reach the Gateway (HTTP ${response.status})`);
  }
  const health = await response.json() as { status?: string; ready?: boolean } | null;
  if (!(health?.status === 'ok' && health.ready === true) && !(health?.status === 'starting' && health.ready === false)) {
    throw new Error('Tunnel public route did not return Gateway health');
  }
}

export type TunnelServiceConfig = {
  brokerUrl: string;
  registrationSecret?: string;
  autoStart: boolean;
  gatewayHost: string;
  frpSubdomainHost: string;
};

export function hashGatewayToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

function platformLabel(): string {
  return `${process.platform}-${process.arch}`;
}

let singleton: TunnelService | null = null;

export function getTunnelService(): TunnelService {
  if (!singleton) singleton = new TunnelService();
  return singleton;
}

export class TunnelService extends EventEmitter {
  private serviceConfig: TunnelServiceConfig | null = null;
  private frpcHandle: FrpcProcessHandle | null = null;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private publicProbeTimer: ReturnType<typeof setInterval> | null = null;
  private connectedSince: string | null = null;
  private lastHeartbeatAt: string | null = null;
  private lastError: string | null = null;
  private state: TunnelStatus['state'] = 'disconnected';
  private reconnectAttempt = 0;
  private reconnectTask: Promise<void> | null = null;
  private wakeReconnectSleep: (() => void) | null = null;
  private activeSession: ActiveTunnelSession | null = null;
  private wakeProbeTask: Promise<{ action: TunnelNudgeAction }> | null = null;
  private authBlocked = false;
  private lifecycle = 0;
  private stopping = false;
  private ingressPort?: number;
  private ingressPortProvider?: () => Promise<number>;
  private frpcDownload: FrpcDownloadProgress | null = null;
  private startProgress: TunnelStartProgress | null = null;

  configure(cfg: TunnelServiceConfig): void {
    this.serviceConfig = cfg;
    this.authBlocked = false;
  }

  canAutoRecover(): boolean {
    return !this.authBlocked;
  }

  setIngressPort(port: number | undefined): void {
    this.ingressPort = port;
  }

  /** Register a lazy provider that binds the isolated FRP loopback ingress listener on first use. */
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

  async shutdown(): Promise<void> {
    this.ingressPort = undefined;
    this.ingressPortProvider = undefined;
    if (this.startTask || this.frpcHandle || this.reconnectTask) await this.stop();
  }

  getStatus(): TunnelStatus {
    const cfg = this.serviceConfig;
    const persisted = loadTunnelState();
    return {
      enabled: this.state === 'connected' || this.state === 'connecting' || this.state === 'reconnecting',
      state: this.state,
      subdomain: persisted?.subdomain ?? null,
      publicUrl: persisted?.publicUrl ?? null,
      connectedSince: this.connectedSince,
      frpcPid: this.frpcHandle?.pid ?? null,
      lastHeartbeatAt: this.lastHeartbeatAt,
      lastError: this.lastError,
      frpcDownload: this.frpcDownload,
      startProgress: this.startProgress,
      config: {
        autoStart: cfg?.autoStart ?? false,
        brokerUrl: cfg?.brokerUrl ?? 'https://frp.xopc.ai/api',
        transport: { tls: 'broker_terminated' },
      },
    };
  }

  private setStartPhase(phase: TunnelStartPhase, patch?: Partial<Pick<TunnelStartProgress, 'publicUrl'>>): void {
    const prev = this.startProgress;
    const samePhase = prev?.phase === phase;
    this.startProgress = {
      phase,
      startedAt: samePhase && prev ? prev.startedAt : new Date().toISOString(),
      publicUrl:
        patch?.publicUrl !== undefined
          ? patch.publicUrl
          : samePhase
            ? (prev?.publicUrl ?? null)
            : (prev?.publicUrl ?? null),
    };
    this.emit('tunnel:progress');
  }

  private clearStartProgress(): void {
    if (!this.startProgress) return;
    this.startProgress = null;
    this.emit('tunnel:progress');
  }

  private startTask: Promise<void> | null = null;

  async start(gatewayToken: string, options?: { recoverActiveLease?: boolean }): Promise<void> {
    if (this.startTask) return this.startTask;
    const port = await this.ensureIngressPort();
    if (port === undefined) throw new Error('Gateway tunnel ingress is unavailable');
    if (this.startTask) return this.startTask;
    const task = this.startOnce(port, gatewayToken, options).finally(() => {
      if (this.startTask === task) this.startTask = null;
    });
    this.startTask = task;
    return task;
  }

  private async startOnce(ingressPort: number, gatewayToken: string, options?: { recoverActiveLease?: boolean }): Promise<void> {
    const cfg = this.serviceConfig;
    if (!cfg) throw new Error('Tunnel service not configured');
    if (options?.recoverActiveLease) await this.stop();
    if (ingressPort !== this.ingressPort) throw new Error('Gateway tunnel ingress is unavailable');

    this.stopping = false;
    this.authBlocked = false;
    const lifecycle = ++this.lifecycle;
    this.interruptReconnectSleep();
    this.reconnectTask = null;
    this.activeSession = null;
    this.clearHeartbeat();
    this.clearPublicProbe();
    this.state = 'connecting';
    this.lastError = null;
    this.frpcDownload = null;
    this.startProgress = null;
    this.setStartPhase('preparing_frpc');
    this.emit('tunnel:connecting');

    let frpcBin: string;
    try {
      frpcBin = await ensureFrpcBinary({
        onProgress: (progress) => {
          if (lifecycle !== this.lifecycle) return;
          this.frpcDownload = progress;
          this.setStartPhase('preparing_frpc');
        },
      });
      this.frpcDownload = null;
      this.emit('tunnel:progress');
    } catch (err) {
      if (lifecycle !== this.lifecycle) throw err;
      this.frpcDownload = null;
      this.clearStartProgress();
      this.state = 'error';
      this.lastError = err instanceof Error ? err.message : String(err);
      this.emit('tunnel:error', this.lastError);
      throw err;
    }
    if (lifecycle !== this.lifecycle) throw new Error('Tunnel start superseded');
    publishFrpcPathForProcess(frpcBin);
    const persisted = loadTunnelState();
    const broker = new TunnelBrokerClient(resolveBrokerApiBase(cfg.brokerUrl));

    let registration: TunnelRegistration;
    try {
      this.setStartPhase('registering');
      registration = await this.resolveRegistration(broker, cfg, persisted, options?.recoverActiveLease === true);
    } catch (err) {
      if (lifecycle !== this.lifecycle) throw err;
      this.clearStartProgress();
      this.state = 'error';
      this.lastError = err instanceof Error ? err.message : String(err);
      if (isFatalTunnelAuthError(err)) this.authBlocked = true;
      this.emit('tunnel:error', this.lastError);
      throw err;
    }

    const state = persistedFromRegistration(registration);
    if (lifecycle !== this.lifecycle) throw new Error('Tunnel start superseded');
    let configPath: string | undefined;
    try {
      saveTunnelState(state);
      this.setStartPhase('registering', { publicUrl: registration.publicUrl });
      configPath = writeFrpcConfig(registration, ingressPort);
      this.setStartPhase('starting_frpc', { publicUrl: registration.publicUrl });
      await this.spawnAndWait(frpcBin, configPath, broker, state, registration.heartbeatIntervalMs);
    } catch (err) {
      if (lifecycle !== this.lifecycle) throw err;
      this.clearStartProgress();
      this.state = 'error';
      this.lastError = err instanceof Error ? err.message : String(err);
      this.emit('tunnel:error', this.lastError);
      if (configPath && cfg.autoStart && persisted?.enabled && !options?.recoverActiveLease) {
        void this.scheduleReconnect(frpcBin, configPath, broker, state, registration.heartbeatIntervalMs);
      }
      throw err;
    }

    if (lifecycle !== this.lifecycle) throw new Error('Tunnel start superseded');
    this.markConnected();

    logTunnelAudit(
      'tunnel.start',
      {
        subdomain: registration.subdomain,
        publicUrl: registration.publicUrl,
        tunnelId: registration.tunnelId,
        gatewayTokenHash: hashGatewayToken(gatewayToken).slice(0, 12),
        recoveredActiveLease: options?.recoverActiveLease === true,
      },
      'Remote access tunnel started',
    );
  }

  private markConnected(): void {
    this.clearStartProgress();
    this.state = 'connected';
    this.connectedSince = new Date().toISOString();
    this.lastError = null;
    this.reconnectAttempt = 0;
    this.emit('tunnel:connected');
  }

  async stop(opts?: { release?: boolean }): Promise<{ released: boolean }> {
    const release = opts?.release === true;
    this.stopping = true;
    this.authBlocked = false;
    this.lifecycle++;
    this.interruptReconnectSleep();
    this.reconnectTask = null;
    this.reconnectAttempt = 0;
    this.activeSession = null;
    this.clearHeartbeat();
    this.clearPublicProbe();
    if (this.frpcHandle) {
      await this.frpcHandle.kill();
      this.frpcHandle = null;
    }
    clearFrpcPathForProcess();

    let released = false;
    const persisted = loadTunnelState();
    const cfg = this.serviceConfig;
    if (persisted) removeFrpcConfig(persisted.tunnelId);
    if (release && persisted && cfg) {
      const broker = new TunnelBrokerClient(resolveBrokerApiBase(cfg.brokerUrl));
      try {
        await broker.deregister(persisted.tunnelId, persisted.tunnelToken);
        released = true;
      } catch (err) {
        const em = err instanceof Error ? err.message : String(err);
        log.warn({ err, tunnelId: persisted.tunnelId, phase: 'tunnel_release' }, `Tunnel deregister failed: ${em}`);
      }
      if (released) {
        clearTunnelState();
        logTunnelAudit(
          'tunnel.release',
          { tunnelId: persisted.tunnelId, subdomain: persisted.subdomain },
          'Released tunnel registration and cleared local credentials',
        );
      } else {
        updateTunnelState({ enabled: false });
      }
    } else {
      updateTunnelState({ enabled: false });
      logTunnelAudit(
        'tunnel.stop',
        { tunnelId: persisted?.tunnelId ?? null, subdomain: persisted?.subdomain ?? null },
        'Remote access tunnel stopped (registration retained)',
      );
    }

    this.state = 'disconnected';
    this.connectedSince = null;
    this.clearStartProgress();
    this.emit('tunnel:disconnected');
    return { released };
  }

  private async resolveRegistration(
    broker: TunnelBrokerClient,
    cfg: TunnelServiceConfig,
    persisted: PersistedTunnelState | null,
    recoverActiveLease = false,
  ): Promise<TunnelRegistration> {
    if (!recoverActiveLease && canResumePersistedTunnel(persisted)) {
      const resumed = registrationFromPersisted(persisted)!;
      try {
        await broker.heartbeat(persisted.tunnelId, persisted.tunnelToken);
        log.info({ tunnelId: persisted.tunnelId, subdomain: persisted.subdomain }, 'Resumed tunnel from persisted credentials');
        return resumed;
      } catch (err) {
        if (!(err instanceof TunnelBrokerError) || ![401, 403, 410].includes(err.status)) {
          log.warn({ err, tunnelId: persisted.tunnelId }, 'Broker temporarily unavailable; trying the saved tunnel credentials');
          return resumed;
        }
        log.info(
          { err, tunnelId: persisted.tunnelId, phase: 'tunnel_resume' },
          'Persisted tunnel not resumable — registering again',
        );
      }
    }

    if (!cfg.registrationSecret) {
      throw new TunnelRegistrationSecretError(cfg.brokerUrl);
    }

    return (recoverActiveLease ? broker.recover.bind(broker) : broker.register.bind(broker))({
      brokerUrl: resolveBrokerApiBase(cfg.brokerUrl),
      registrationSecret: cfg.registrationSecret,
      gatewayVersion: PACKAGE_VERSION,
      platform: platformLabel(),
      recoveryToken: persisted?.tunnelToken,
      preferredSubdomain: persisted?.subdomain,
    });
  }

  private async spawnAndWait(
    frpcBin: string,
    configPath: string,
    broker: TunnelBrokerClient,
    state: PersistedTunnelState,
    heartbeatIntervalMs: number,
  ): Promise<void> {
    const lifecycle = this.lifecycle;
    this.clearPublicProbe();
    if (this.frpcHandle) {
      const previousHandle = this.frpcHandle;
      this.frpcHandle = null;
      await previousHandle.kill();
    }
    if (this.stopping || lifecycle !== this.lifecycle) throw new Error('Tunnel start superseded');

    const handle = spawnFrpcProcess(frpcBin, configPath);
    this.frpcHandle = handle;
    this.activeSession = { frpcBin, configPath, broker, state, heartbeatIntervalMs };

    let loggedIn = false;
    handle.onExit((code, signal) => {
      // Replacing frpc intentionally kills the previous handle. Ignore that
      // stale exit instead of turning it into another reconnect attempt.
      if (this.stopping || lifecycle !== this.lifecycle || this.frpcHandle !== handle || !loggedIn) return;
      log.warn({ code, signal, pid: handle.pid }, 'frpc process exited');
      this.clearHeartbeat();
      this.clearPublicProbe();
      this.frpcHandle = null;
      void this.scheduleReconnect(frpcBin, configPath, broker, state, heartbeatIntervalMs);
    });

    try {
      await handle.waitForLoginSuccess;
      for (let attempt = 1; ; attempt++) {
        if (this.stopping || this.frpcHandle !== handle) throw new Error('Tunnel start superseded');
        try {
          await probePublicRoute(state.publicUrl);
          break;
        } catch (error) {
          if (attempt >= PUBLIC_PROBE_FAILURE_LIMIT) throw error;
          await delay(1000);
        }
      }
      if (this.stopping || this.frpcHandle !== handle) throw new Error('Tunnel start superseded');
      loggedIn = true;
      this.startHeartbeat(broker, state, heartbeatIntervalMs);
      this.monitorPublicRoute(handle, frpcBin, configPath, broker, state, heartbeatIntervalMs);
    } catch (error) {
      if (this.frpcHandle === handle) this.frpcHandle = null;
      await handle.kill();
      throw error;
    }
  }

  private monitorPublicRoute(
    handle: FrpcProcessHandle,
    frpcBin: string,
    configPath: string,
    broker: TunnelBrokerClient,
    state: PersistedTunnelState,
    heartbeatIntervalMs: number,
  ): void {
    const lifecycle = this.lifecycle;
    let failures = 0;
    let pending = false;
    this.publicProbeTimer = setInterval(async () => {
      if (pending || lifecycle !== this.lifecycle || this.frpcHandle !== handle) return;
      pending = true;
      try {
        await probePublicRoute(state.publicUrl);
        failures = 0;
      } catch (err) {
        if (lifecycle !== this.lifecycle || this.frpcHandle !== handle || ++failures < PUBLIC_PROBE_FAILURE_LIMIT) return;
        log.warn({ err, failures, tunnelId: state.tunnelId }, 'Public tunnel route is unavailable; reconnecting');
        this.lastError = err instanceof Error ? err.message : String(err);
        this.clearHeartbeat();
        this.clearPublicProbe();
        void this.scheduleReconnect(frpcBin, configPath, broker, state, heartbeatIntervalMs);
      } finally {
        pending = false;
      }
    }, PUBLIC_PROBE_INTERVAL_MS);
    this.publicProbeTimer.unref();
  }

  private clearPublicProbe(): void {
    if (this.publicProbeTimer) clearInterval(this.publicProbeTimer);
    this.publicProbeTimer = null;
  }

  private waitForReconnectDelay(ms: number): Promise<void> {
    this.interruptReconnectSleep();
    return new Promise<void>((resolve) => {
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (this.wakeReconnectSleep === finish) this.wakeReconnectSleep = null;
        resolve();
      };
      const timer = setTimeout(finish, ms);
      timer.unref?.();
      this.wakeReconnectSleep = finish;
    });
  }

  private interruptReconnectSleep(): void {
    const wake = this.wakeReconnectSleep;
    this.wakeReconnectSleep = null;
    wake?.();
  }

  async nudgeReconnect(): Promise<{ action: TunnelNudgeAction }> {
    if (this.stopping) return { action: 'noop' };

    if (this.state === 'reconnecting' && this.reconnectTask) {
      this.reconnectAttempt = 0;
      log.info({ phase: 'tunnel_wake' }, 'Waking tunnel reconnect loop immediately');
      this.interruptReconnectSleep();
      return { action: 'woke_reconnect' };
    }

    if (this.state !== 'connected' || !this.activeSession || !this.frpcHandle) {
      return { action: 'noop' };
    }

    if (this.wakeProbeTask) return this.wakeProbeTask;

    const lifecycle = this.lifecycle;
    const handle = this.frpcHandle;
    const session = this.activeSession;

    const task = (async (): Promise<{ action: TunnelNudgeAction }> => {
      try {
        await probePublicRoute(session.state.publicUrl);
        return { action: 'probed_ok' };
      } catch {
        if (this.stopping || lifecycle !== this.lifecycle || this.frpcHandle !== handle) {
          return { action: 'noop' };
        }
        await delay(1000);
        if (this.stopping || lifecycle !== this.lifecycle || this.frpcHandle !== handle) {
          return { action: 'noop' };
        }
        try {
          await probePublicRoute(session.state.publicUrl);
          return { action: 'probed_ok' };
        } catch (err) {
          if (this.stopping || lifecycle !== this.lifecycle || this.frpcHandle !== handle) {
            return { action: 'noop' };
          }
          const em = err instanceof Error ? err.message : String(err);
          log.warn(
            { err, tunnelId: session.state.tunnelId, phase: 'tunnel_wake' },
            `Public tunnel route failed wake verification; reconnecting immediately: ${em}`,
          );
          this.lastError = em;
          this.clearHeartbeat();
          this.clearPublicProbe();
          void this.scheduleReconnect(
            session.frpcBin,
            session.configPath,
            session.broker,
            session.state,
            session.heartbeatIntervalMs,
            { immediate: true },
          );
          return { action: 'triggered_reconnect' };
        }
      }
    })().finally(() => {
      if (this.wakeProbeTask === task) this.wakeProbeTask = null;
    });

    this.wakeProbeTask = task;
    return task;
  }

  private async renewExpiredLease(
    broker: TunnelBrokerClient,
    previous: PersistedTunnelState,
    lifecycle: number,
  ): Promise<ActiveTunnelSession | null> {
    const ingressPort = this.ingressPort;
    const cfg = this.serviceConfig;
    if (ingressPort === undefined || !cfg) {
      throw new Error('Gateway tunnel ingress is unavailable');
    }
    if (!cfg.registrationSecret) {
      throw new TunnelRegistrationSecretError(cfg.brokerUrl);
    }

    const registration = await broker.register({
      brokerUrl: resolveBrokerApiBase(cfg.brokerUrl),
      registrationSecret: cfg.registrationSecret,
      gatewayVersion: PACKAGE_VERSION,
      platform: platformLabel(),
      recoveryToken: previous.tunnelToken,
      preferredSubdomain: previous.subdomain,
    });
    if (this.stopping || lifecycle !== this.lifecycle || ingressPort !== this.ingressPort) {
      return null;
    }

    const next = persistedFromRegistration(registration);
    removeFrpcConfig(previous.tunnelId);
    saveTunnelState(next);
    const frpcBin = await ensureFrpcBinary();
    if (this.stopping || lifecycle !== this.lifecycle || ingressPort !== this.ingressPort) {
      return null;
    }
    publishFrpcPathForProcess(frpcBin);
    const configPath = writeFrpcConfig(registration, ingressPort);
    const session: ActiveTunnelSession = {
      frpcBin,
      configPath,
      broker,
      state: next,
      heartbeatIntervalMs: registration.heartbeatIntervalMs,
    };
    this.activeSession = session;
    return session;
  }

  private async failWithAuthRevoked(message: string): Promise<void> {
    await this.stop();
    this.authBlocked = true;
    this.lastError = message;
    this.state = 'error';
    this.emit('tunnel:error', this.lastError);
  }

  private async scheduleReconnect(
    frpcBin: string,
    configPath: string,
    broker: TunnelBrokerClient,
    state: PersistedTunnelState,
    heartbeatIntervalMs: number,
    options?: ReconnectOptions,
  ): Promise<void> {
    if (this.stopping) return;
    if (this.reconnectTask) return this.reconnectTask;

    const task = this.runReconnectLoop(frpcBin, configPath, broker, state, heartbeatIntervalMs, options)
      .finally(() => {
        if (this.reconnectTask === task) this.reconnectTask = null;
      });
    this.reconnectTask = task;
    return task;
  }

  private async runReconnectLoop(
    frpcBin: string,
    configPath: string,
    broker: TunnelBrokerClient,
    state: PersistedTunnelState,
    heartbeatIntervalMs: number,
    options?: ReconnectOptions,
  ): Promise<void> {
    const lifecycle = this.lifecycle;
    let currentBin = frpcBin;
    let currentConfigPath = configPath;
    let currentState = state;
    let currentHeartbeatIntervalMs = heartbeatIntervalMs;
    let needsLeaseRenewal = options?.leaseExpired === true;
    let immediateNext = options?.immediate === true;

    while (!this.stopping && lifecycle === this.lifecycle) {
      this.reconnectAttempt += 1;
      this.state = 'reconnecting';
      this.connectedSince = null;
      this.setStartPhase('reconnecting_frpc', { publicUrl: currentState.publicUrl ?? null });

      if (!immediateNext) {
        const delayMs = computeReconnectDelayMs(this.reconnectAttempt);
        log.info({ attempt: this.reconnectAttempt, delayMs }, 'Scheduling frpc reconnect');
        await this.waitForReconnectDelay(delayMs);
        if (this.stopping || lifecycle !== this.lifecycle) return;
      }
      immediateNext = false;

      try {
        if (!needsLeaseRenewal) {
          try {
            await broker.heartbeat(currentState.tunnelId, currentState.tunnelToken);
          } catch (hbErr) {
            if (this.stopping || lifecycle !== this.lifecycle) return;
            if (hbErr instanceof TunnelBrokerError && (hbErr.status === 401 || hbErr.status === 403)) {
              await this.failWithAuthRevoked('TUNNEL_AUTH_REVOKED');
              return;
            }
            if (hbErr instanceof TunnelBrokerError && hbErr.status === 410) {
              log.info(
                { tunnelId: currentState.tunnelId, phase: 'tunnel_reconnect' },
                'Tunnel lease expired before reconnect; renewing registration',
              );
              needsLeaseRenewal = true;
            } else {
              const em = hbErr instanceof Error ? hbErr.message : String(hbErr);
              log.warn(
                { err: hbErr, tunnelId: currentState.tunnelId, phase: 'tunnel_reconnect' },
                `Broker heartbeat unavailable during reconnect; trying saved credentials: ${em}`,
              );
            }
          }
        }

        if (needsLeaseRenewal) {
          const renewed = await this.renewExpiredLease(broker, currentState, lifecycle);
          if (!renewed || this.stopping || lifecycle !== this.lifecycle) return;
          currentBin = renewed.frpcBin;
          currentConfigPath = renewed.configPath;
          currentState = renewed.state;
          currentHeartbeatIntervalMs = renewed.heartbeatIntervalMs;
          needsLeaseRenewal = false;
          this.setStartPhase('reconnecting_frpc', { publicUrl: currentState.publicUrl ?? null });
        }

        await this.spawnAndWait(currentBin, currentConfigPath, broker, currentState, currentHeartbeatIntervalMs);
        if (this.stopping || lifecycle !== this.lifecycle) return;
        this.markConnected();
        return;
      } catch (err) {
        if (this.stopping || lifecycle !== this.lifecycle) return;
        const em = err instanceof Error ? err.message : String(err);
        if (isFatalTunnelAuthError(err)) {
          log.error({ err, phase: 'tunnel_reconnect' }, `Tunnel reconnect stopped due to auth error: ${em}`);
          await this.failWithAuthRevoked(em);
          return;
        }
        this.lastError = em;
        log.warn(
          { err, attempt: this.reconnectAttempt, phase: 'tunnel_reconnect' },
          `Tunnel reconnect attempt failed; will retry: ${em}`,
        );
      }
    }
  }

  private heartbeatGeneration = 0;

  private startHeartbeat(
    broker: TunnelBrokerClient,
    state: PersistedTunnelState,
    intervalMs: number,
  ): void {
    this.clearHeartbeat();
    const generation = this.heartbeatGeneration;
    let pending = false;
    const tick = async () => {
      if (pending || this.stopping || generation !== this.heartbeatGeneration) return;
      pending = true;
      try {
        await broker.heartbeat(state.tunnelId, state.tunnelToken);
        if (generation === this.heartbeatGeneration) this.lastHeartbeatAt = new Date().toISOString();
      } catch (err) {
        log.warn({ err, tunnelId: state.tunnelId }, 'Tunnel heartbeat failed');
        if (this.stopping || generation !== this.heartbeatGeneration) return;
        if (!(err instanceof TunnelBrokerError) || ![401, 403, 410].includes(err.status)) return;
        this.clearHeartbeat();
        if (err.status === 401 || err.status === 403) {
          await this.failWithAuthRevoked('TUNNEL_AUTH_REVOKED');
          return;
        }
        const session = this.activeSession;
        if (!session) return;
        this.clearPublicProbe();
        log.info(
          { tunnelId: state.tunnelId, phase: 'tunnel_heartbeat_410' },
          'Tunnel lease expired (410); scheduling renewal and reconnect',
        );
        void this.scheduleReconnect(
          session.frpcBin,
          session.configPath,
          broker,
          state,
          intervalMs,
          { leaseExpired: true, immediate: true },
        );
      } finally { pending = false; }
    };
    void tick();
    this.heartbeatTimer = setInterval(() => void tick(), intervalMs);
    this.heartbeatTimer.unref?.();
  }

  private clearHeartbeat(): void {
    this.heartbeatGeneration += 1;
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }
}
