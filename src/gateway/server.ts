import { serve, type ServerType } from '@hono/node-server';
import type { IncomingMessage } from 'node:http';
import type { Socket } from 'node:net';

import { ensureXopcCliOnPath } from '../infra/path-env.js';

ensureXopcCliOnPath();

import type { GatewayBindMode } from '../config/schema.js';
import { resolveGatewayBindHost, resolveGatewayListenHosts } from '../config/gateway-bind.js';
import { resolveGatewayListenPlan } from './listen.js';
import { GatewayService } from './service.js';
import { createHonoApp } from './hono/app.js';
import { handleSiteShareUpgrade } from '../share/site-share-router.js';
import { configureTunnelFromGatewayConfig } from '../tunnel/gateway-lifecycle.js';
import { getTunnelService } from '../tunnel/tunnel-service.js';
import { loadTunnelState } from '../tunnel/tunnel-state.js';
import { getP2pLinkService } from '../p2p-link/p2p-link-service.js';
import { isLegacyTunnelHost, markP2pUpgrade, markTunnelUpgrade, P2P_INGRESS, TUNNEL_INGRESS } from './security/tunnel-ingress.js';
import { CloudCellControlServer } from './cloud-cell/cloud-cell-control.js';
import { EDGE_ASSERTION_HEADER, isCloudCellMode, verifyCloudEdgeAssertion } from './security/cloud-edge-assertion.js';

export interface GatewayServerConfig {
  port: number;
  /** Resolved listen address (sync plan); re-validated async at start when possible. */
  bindHost: string;
  bind?: GatewayBindMode;
  customBindHost?: string;
  token?: string;
  verbose?: boolean;
  configPath?: string;
  enableHotReload?: boolean;
}

export class GatewayServer {
  private server?: ServerType;
  private tunnelServer?: ServerType;
  private p2pServer?: ServerType;
  private tunnelIngressPort?: number;
  private p2pIngressPort?: number;
  private tunnelIngressStarting: Promise<number> | null = null;
  private p2pIngressStarting: Promise<number> | null = null;
  private cloudCellControl?: CloudCellControlServer;
  private extraServers: ServerType[] = [];
  private readonly serverSockets = new Map<ServerType, Set<Socket>>();
  private stopPromise: Promise<void> | null = null;
  private config: GatewayServerConfig;
  private service: GatewayService;

  constructor(config: GatewayServerConfig) {
    this.config = config;
    this.service = new GatewayService({
      configPath: config.configPath,
      enableHotReload: config.enableHotReload,
      deferChannelConnectUntilAfterHttp: true,
      listenBind: config.bind,
      listenCustomBindHost: config.customBindHost,
      listenPort: config.port,
    });
  }

  async start(): Promise<void> {
    const cfg = this.service.currentConfig;
    const plan = resolveGatewayListenPlan({
      cfg,
      bindOverride: this.config.bind,
    });

    let bindHost: string;
    try {
      bindHost = await resolveGatewayBindHost({
        bindMode: plan.bindMode,
        customBindHost: plan.customBindHost ?? this.config.customBindHost,
      });
    } catch (err) {
      bindHost = plan.bindHost;
      if (plan.bindMode === 'custom') {
        throw err;
      }
    }

    if (plan.bindMode === 'custom') {
      const expected = plan.customBindHost?.trim();
      if (!expected || bindHost !== expected) {
        throw new Error(
          `gateway bind=custom requested ${expected ?? '(missing)'} but resolved ${bindHost}`,
        );
      }
    }

    const listenHosts = await resolveGatewayListenHosts(bindHost);
    console.log(`[GatewayServer] Starting gateway server on ${bindHost}:${this.config.port}...`);

    await this.service.start();
    this.service.registerGatewayShutdownForRestart(async (opts) => {
      await this.stop(opts);
    });

    if (!isCloudCellMode()) {
      await configureTunnelFromGatewayConfig(this.service.currentConfig, { deferWellKnownFetch: true });
    }

    const app = createHonoApp({ service: this.service, listenHost: bindHost });

    const primaryHost = listenHosts[0] ?? bindHost;
    const attachUpgrade = (server: ServerType, ingressMode: 'local' | 'tunnel' | 'p2p' = 'local'): void => {
      // `@hono/node-server`'s `serve()` returns the underlying `http.Server`.
      const inner = server as unknown as {
        on(event: 'connection', listener: (socket: Socket) => void): void;
        on(event: 'upgrade', listener: (req: IncomingMessage, socket: Socket, head: Buffer) => void): void;
      };
      const sockets = new Set<Socket>();
      this.serverSockets.set(server, sockets);
      inner.on('connection', (socket) => {
        sockets.add(socket);
        socket.once('close', () => sockets.delete(socket));
      });
      inner.on('upgrade', (req, socket, head) => {
        try {
          const cloudEdge = this.service.getResolvedAuth().cloudEdge;
          if (cloudEdge) {
            const rawHeader = req.headers[EDGE_ASSERTION_HEADER];
            const token = Array.isArray(rawHeader) ? rawHeader[0] : rawHeader;
            const verified = verifyCloudEdgeAssertion({
              token,
              remoteAddress: req.socket?.remoteAddress,
              config: cloudEdge,
            });
            if (verified.ok === false) {
              socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
              socket.destroy();
              return;
            }
          }
          if (ingressMode === 'p2p') {
            markP2pUpgrade(req);
          } else if (ingressMode === 'tunnel') {
            markTunnelUpgrade(req);
          } else if (isLegacyTunnelHost(req.headers.host, loadTunnelState()?.publicUrl)) {
            socket.destroy();
            return;
          }
          if (this.service.voiceRealtime.handleUpgrade(req, socket, head)) return;
          if (this.service.noteRecordingLiveStreams.handleUpgrade(req, socket, head)) return;
          if (this.service.tuiTerminalWs?.handleUpgrade(req, socket, head)) return;
          if (this.service.realtime.handleUpgrade(req, socket, head)) return;
          if (
            ingressMode === 'local'
            && handleSiteShareUpgrade(this.service, req, socket, head)
          ) {
            return;
          }
          socket.destroy();
        } catch (err) {
          console.error('[GatewayServer] WebSocket upgrade error:', err);
          try {
            socket.destroy();
          } catch {
            /* ignore */
          }
        }
      });
    };

    // Register lazy remote-ingress loopback listeners so FRP tunnel and Iroh P2P
    // only allocate dedicated HTTP servers when those features actually start.
    // Cloud Cells sit behind Cloud Edge and never run local FRP tunnel or Iroh P2P listeners.
    if (!isCloudCellMode()) {
      const startIsolatedIngress = (kind: 'tunnel' | 'p2p'): Promise<number> => {
        if (this.stopPromise) {
          return Promise.reject(new Error(`Gateway ${kind} ingress is unavailable because the server is stopping`));
        }
        const existingPort = kind === 'tunnel' ? this.tunnelIngressPort : this.p2pIngressPort;
        if (existingPort !== undefined) return Promise.resolve(existingPort);
        const inFlight = kind === 'tunnel' ? this.tunnelIngressStarting : this.p2pIngressStarting;
        if (inFlight) return inFlight;

        const ingressKey = kind === 'tunnel' ? TUNNEL_INGRESS : P2P_INGRESS;
        const starting = new Promise<number>((resolve, reject) => {
          const isolatedServer = serve({
            fetch: (request, env) => app.fetch(request, { ...env, [ingressKey]: true }),
            port: 0,
            hostname: '127.0.0.1',
          }, (address) => {
            isolatedServer.off('error', reject);
            if (this.stopPromise) {
              isolatedServer.close();
              reject(new Error(`Gateway ${kind} ingress is unavailable because the server is stopping`));
              return;
            }
            if (kind === 'tunnel') {
              this.tunnelServer = isolatedServer;
              this.tunnelIngressPort = address.port;
            } else {
              this.p2pServer = isolatedServer;
              this.p2pIngressPort = address.port;
            }
            attachUpgrade(isolatedServer, kind);
            resolve(address.port);
          });
          isolatedServer.once('error', reject);
        }).finally(() => {
          if (kind === 'tunnel' && this.tunnelIngressStarting === starting) {
            this.tunnelIngressStarting = null;
          } else if (kind === 'p2p' && this.p2pIngressStarting === starting) {
            this.p2pIngressStarting = null;
          }
        });

        if (kind === 'tunnel') {
          this.tunnelIngressStarting = starting;
        } else {
          this.p2pIngressStarting = starting;
        }
        return starting;
      };

      getTunnelService().setIngressPortProvider(() => startIsolatedIngress('tunnel'));
      getP2pLinkService().setIngressPortProvider(() => startIsolatedIngress('p2p'));
    }

    this.server = serve(
      {
        fetch: app.fetch,
        port: this.config.port,
        hostname: primaryHost,
      },
      () => {
        console.log(`[GatewayServer] Gateway server running at http://${primaryHost}:${this.config.port}`);
        this.service.markHttpListening();
        void this.service.onHttpListening().catch((err) => {
          console.error('[GatewayServer] Deferred channel startup failed:', err);
        });
      },
    );
    attachUpgrade(this.server);

    for (const aliasHost of listenHosts.slice(1)) {
      const extra = serve({
        fetch: app.fetch,
        port: this.config.port,
        hostname: aliasHost,
      });
      attachUpgrade(extra);
      this.extraServers.push(extra);
    }

    if (isCloudCellMode()) {
      const control = new CloudCellControlServer();
      await control.start({
        hooks: {
          getActiveConnectionsCount: () => this.serverSockets.get(this.server!)?.size ?? 0,
          getPinnedBrowserSessionsCount: () => this.service.getPinnedBrowserSessionsCount(),
          onBeforeQuiesce: () => this.service.shutdownManagedBrowsersForQuiesce(),
          ...this.service.getCloudCellStateSyncHooks(),
        },
      });
      this.cloudCellControl = control;
    }
  }

  async close(opts?: { reason?: string; restartExpectedMs?: number | null }): Promise<void> {
    const reason = opts?.reason ?? 'gateway stopping';
    const isRestart = opts?.restartExpectedMs != null || /\brestart/i.test(reason);
    console.log(`[GatewayServer] Closing gateway server: ${reason}`);
    await this.stop({ mode: isRestart ? 'restart' : 'stop', reason: 'graceful_restart' });
  }

  async stop(options?: { mode?: 'stop' | 'restart'; reason?: 'graceful_restart' | 'update' }): Promise<void> {
    if (this.stopPromise) return this.stopPromise;

    this.stopPromise = this.stopInternal(options);
    return this.stopPromise;
  }

  private async stopInternal(options?: { mode?: 'stop' | 'restart'; reason?: 'graceful_restart' | 'update' }): Promise<void> {
    console.log('[GatewayServer] Stopping gateway server...');

    const forceCloseServer = (server: ServerType) => {
      (server as { closeAllConnections?: () => void }).closeAllConnections?.();
      for (const socket of this.serverSockets.get(server) ?? []) {
        socket.destroy();
      }
    };

    const closeServer = async (server: ServerType | undefined) => {
      if (!server) {
        return;
      }
      const forceClose = setTimeout(() => {
        forceCloseServer(server);
      }, 2000);
      forceClose.unref?.();
      await new Promise<void>((resolve) => {
        server.close(() => {
          clearTimeout(forceClose);
          resolve();
        });
      });
    };

    getTunnelService().setIngressPortProvider(undefined);
    getP2pLinkService().setIngressPortProvider(undefined);

    const pendingIngressStarts = [this.tunnelIngressStarting, this.p2pIngressStarting].filter(
      (task): task is Promise<number> => task != null,
    );
    if (pendingIngressStarts.length > 0) {
      await Promise.allSettled(pendingIngressStarts);
    }

    const primaryServer = this.server;
    const extraServers = [
      ...this.extraServers,
      ...(this.tunnelServer ? [this.tunnelServer] : []),
      ...(this.p2pServer ? [this.p2pServer] : []),
    ];
    const closePromises = [closeServer(primaryServer), ...extraServers.map(closeServer)];
    const activeServers = [primaryServer, ...extraServers].filter(
      (server): server is ServerType => server !== undefined,
    );

    // Tear down external ingress sockets (frpc / xopc-link) before stopping their daemons so
    // proxied WebSocket/HTTP streams terminate immediately instead of deadlocking daemon shutdown.
    if (this.tunnelServer) forceCloseServer(this.tunnelServer);
    if (this.p2pServer) forceCloseServer(this.p2pServer);

    // Begin refusing new HTTP connections first, then stop external ingress daemons in parallel
    // and close realtime WebSockets and remaining service resources.
    try {
      const ingressShutdowns: Promise<void>[] = [];
      if (this.tunnelServer) {
        ingressShutdowns.push(
          getTunnelService().shutdown().catch((err) => {
            console.error('[GatewayServer] Tunnel shutdown failed:', err);
          }),
        );
      }
      if (this.p2pServer) {
        ingressShutdowns.push(
          getP2pLinkService().shutdown().catch((err) => {
            console.error('[GatewayServer] P2P link shutdown failed:', err);
          }),
        );
      }
      if (ingressShutdowns.length > 0) {
        await Promise.all(ingressShutdowns);
      }
      await this.service.stop(options);
      if (this.cloudCellControl) {
        await this.cloudCellControl.stop().catch((err) => {
          console.error('[GatewayServer] Cloud Cell control server shutdown failed:', err);
        });
        this.cloudCellControl = undefined;
      }
    } finally {
      for (const server of activeServers) forceCloseServer(server);
      await Promise.all(closePromises);
    }
    for (const server of activeServers) this.serverSockets.delete(server);

    this.server = undefined;
    this.tunnelServer = undefined;
    this.p2pServer = undefined;
    this.tunnelIngressPort = undefined;
    this.p2pIngressPort = undefined;
    this.tunnelIngressStarting = null;
    this.p2pIngressStarting = null;
    this.extraServers = [];

    console.log('[GatewayServer] Gateway server stopped');
  }

  forceCloseConnections(): void {
    const close = (server: ServerType | undefined) => {
      if (!server) return;
      (server as { closeAllConnections?: () => void } | undefined)?.closeAllConnections?.();
      for (const socket of this.serverSockets.get(server) ?? []) {
        socket.destroy();
      }
    };

    close(this.server);
    close(this.tunnelServer);
    close(this.p2pServer);
    for (const extra of this.extraServers) {
      close(extra);
    }
  }

  get isRunning(): boolean {
    return this.server !== undefined;
  }

  get serviceInstance(): GatewayService {
    return this.service;
  }
}
