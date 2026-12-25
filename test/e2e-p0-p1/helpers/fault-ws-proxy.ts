import crypto from 'node:crypto';
import { once } from 'node:events';
import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import { createRequire } from 'node:module';
import type { AddressInfo, Socket } from 'node:net';
import { REALTIME_PROTOCOL_VERSION } from '@xopcai/realtime-protocol';
import type { RawData, WebSocket as WsWebSocketType } from 'ws';

const { WebSocket, WebSocketServer } = createRequire(import.meta.url)('ws') as typeof import('ws');

export interface HttpFaultRule {
  readonly status: number;
  readonly body?: unknown;
  readonly headers?: Readonly<Record<string, string>>;
  /** Number of matching requests to fault; undefined = persistent until cleared. */
  remaining?: number;
}

export type BlackholeDirection = 'both' | 'server-to-client' | 'client-to-server';

export type WsMode =
  | { readonly kind: 'pass' }
  | { readonly kind: 'blackhole'; readonly direction: BlackholeDirection }
  | { readonly kind: 'reject-hello-close'; readonly code: number; readonly reason?: string };

export interface FaultProxyStats {
  readonly httpRequests: number;
  readonly httpFaulted: number;
  readonly wsUpgrades: number;
  readonly activeWsCount: number;
  readonly clientFramesForwarded: number;
  readonly serverFramesForwarded: number;
  readonly framesDropped: number;
}

export interface FaultWsProxy {
  readonly port: number;
  readonly baseUrl: string;
  readonly wsUrl: string;
  setHttpFault(pathname: string, rule: HttpFaultRule | null): void;
  clearHttpFaults(): void;
  setWsMode(mode: WsMode): void;
  closeActiveWs(code?: number, reason?: string): void;
  terminateActiveWs(): void;
  injectGap(gap: {
    readonly topic: string;
    readonly requestedSeq: number;
    readonly earliestSeq: number;
    readonly recoverable: boolean;
  }): number;
  injectRealtimeError(code: string, message: string): number;
  getStats(): FaultProxyStats;
  waitForWsUpgrades(count: number, timeoutMs?: number): Promise<void>;
  close(): Promise<void>;
}

interface ProxiedConnection {
  readonly clientWs: WsWebSocketType;
  readonly upstreamWs: WsWebSocketType;
  readonly pendingClientFrames: Array<{ readonly data: RawData; readonly isBinary: boolean }>;
  helloHandled: boolean;
  closed: boolean;
}

function safeCloseCode(code: number): number | undefined {
  if (code >= 1000 && code <= 4999 && code !== 1004 && code !== 1005 && code !== 1006 && code !== 1015) {
    return code;
  }
  return undefined;
}

function rawDataToString(data: RawData): string {
  if (typeof data === 'string') return data;
  if (Array.isArray(data)) return Buffer.concat(data).toString('utf8');
  if (data instanceof ArrayBuffer) return Buffer.from(data).toString('utf8');
  return data.toString('utf8');
}

export async function createFaultWsProxy(targetBaseUrl: string): Promise<FaultWsProxy> {
  const targetUrl = new URL(targetBaseUrl);
  const targetWsBase = `${targetUrl.protocol === 'https:' ? 'wss:' : 'ws:'}//${targetUrl.host}`;

  const httpFaults = new Map<string, HttpFaultRule>();
  const activeConnections = new Set<ProxiedConnection>();
  const upgradeWaiters: Array<{
    readonly targetCount: number;
    readonly resolve: () => void;
    readonly reject: (err: Error) => void;
    readonly timer: ReturnType<typeof setTimeout>;
  }> = [];

  let wsMode: WsMode = { kind: 'pass' };
  let httpRequests = 0;
  let httpFaulted = 0;
  let wsUpgrades = 0;
  let clientFramesForwarded = 0;
  let serverFramesForwarded = 0;
  let framesDropped = 0;

  const notifyUpgradeWaiters = (): void => {
    for (let i = upgradeWaiters.length - 1; i >= 0; i -= 1) {
      const waiter = upgradeWaiters[i]!;
      if (wsUpgrades >= waiter.targetCount) {
        clearTimeout(waiter.timer);
        upgradeWaiters.splice(i, 1);
        waiter.resolve();
      }
    }
  };

  const wss = new WebSocketServer({ noServer: true });

  const forwardHttpRequest = (req: IncomingMessage, res: ServerResponse): void => {
    const reqUrl = new URL(req.url ?? '/', 'http://proxy.local');
    const pathname = reqUrl.pathname;
    httpRequests += 1;

    const fault = httpFaults.get(pathname);
    if (fault && (fault.remaining === undefined || fault.remaining > 0)) {
      if (fault.remaining !== undefined) {
        fault.remaining -= 1;
        if (fault.remaining <= 0) {
          httpFaults.delete(pathname);
        }
      }
      httpFaulted += 1;
      const bodyPayload = JSON.stringify(
        fault.body ?? {
          ok: false,
          error: {
            code: 'INJECTED_HTTP_FAULT',
            message: `Injected HTTP ${fault.status} fault for ${pathname}`,
          },
        },
      );
      res.writeHead(fault.status, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
        ...(fault.headers ?? {}),
      });
      res.end(bodyPayload);
      return;
    }

    const upstreamReq = http.request(
      {
        hostname: targetUrl.hostname,
        port: Number(targetUrl.port || (targetUrl.protocol === 'https:' ? 443 : 80)),
        path: `${reqUrl.pathname}${reqUrl.search}`,
        method: req.method,
        headers: {
          ...req.headers,
          host: targetUrl.host,
        },
      },
      (upstreamRes) => {
        res.writeHead(upstreamRes.statusCode ?? 502, upstreamRes.headers);
        upstreamRes.pipe(res);
      },
    );

    upstreamReq.on('error', (err) => {
      if (!res.headersSent) {
        res.writeHead(502, { 'Content-Type': 'application/json' });
      }
      res.end(JSON.stringify({ ok: false, error: { code: 'PROXY_UPSTREAM_ERROR', message: err.message } }));
    });

    req.pipe(upstreamReq);
  };

  const server = http.createServer(forwardHttpRequest);

  server.on('upgrade', (req: IncomingMessage, socket: Socket, head: Buffer) => {
    wss.handleUpgrade(req, socket, head, (clientWs) => {
      wsUpgrades += 1;
      notifyUpgradeWaiters();

      const forwardHeaders: Record<string, string> = {};
      for (const headerName of ['x-xopc-proof', 'authorization', 'cookie'] as const) {
        const value = req.headers[headerName];
        if (typeof value === 'string') {
          forwardHeaders[headerName] = value;
        }
      }

      const upstreamWs = new WebSocket(`${targetWsBase}${req.url ?? '/api/realtime/v1/ws'}`, {
        headers: forwardHeaders,
        perMessageDeflate: false,
      });

      const conn: ProxiedConnection = {
        clientWs,
        upstreamWs,
        pendingClientFrames: [],
        helloHandled: false,
        closed: false,
      };
      activeConnections.add(conn);

      const closePair = (code?: number, reason?: string): void => {
        if (conn.closed) return;
        conn.closed = true;
        activeConnections.delete(conn);
        const closeCode = code !== undefined ? safeCloseCode(code) : undefined;
        if (clientWs.readyState === WebSocket.OPEN || clientWs.readyState === WebSocket.CONNECTING) {
          if (closeCode !== undefined) {
            clientWs.close(closeCode, reason ?? '');
          } else {
            clientWs.terminate();
          }
        }
        if (upstreamWs.readyState === WebSocket.OPEN || upstreamWs.readyState === WebSocket.CONNECTING) {
          if (closeCode !== undefined) {
            upstreamWs.close(closeCode, reason ?? '');
          } else {
            upstreamWs.terminate();
          }
        }
      };

      const forwardClientFrame = (data: RawData, isBinary: boolean): void => {
        if (!conn.helloHandled && wsMode.kind === 'reject-hello-close') {
          conn.helloHandled = true;
          const text = rawDataToString(data);
          let isHello = false;
          try {
            const parsed = JSON.parse(text) as { kind?: unknown };
            isHello = parsed?.kind === 'realtime.hello';
          } catch {
            isHello = false;
          }
          if (isHello) {
            closePair(wsMode.code, wsMode.reason ?? 'Rejected by fault proxy');
            return;
          }
        }
        conn.helloHandled = true;

        if (
          wsMode.kind === 'blackhole'
          && (wsMode.direction === 'both' || wsMode.direction === 'client-to-server')
        ) {
          framesDropped += 1;
          return;
        }

        if (upstreamWs.readyState === WebSocket.OPEN) {
          upstreamWs.send(data, { binary: isBinary });
          clientFramesForwarded += 1;
        }
      };

      upstreamWs.once('open', () => {
        while (conn.pendingClientFrames.length > 0 && !conn.closed) {
          const item = conn.pendingClientFrames.shift()!;
          forwardClientFrame(item.data, item.isBinary);
        }
      });

      clientWs.on('message', (data, isBinary) => {
        if (conn.closed) return;
        if (upstreamWs.readyState === WebSocket.CONNECTING) {
          conn.pendingClientFrames.push({ data, isBinary });
          return;
        }
        forwardClientFrame(data, isBinary);
      });

      upstreamWs.on('message', (data, isBinary) => {
        if (conn.closed) return;
        if (
          wsMode.kind === 'blackhole'
          && (wsMode.direction === 'both' || wsMode.direction === 'server-to-client')
        ) {
          framesDropped += 1;
          return;
        }
        if (clientWs.readyState === WebSocket.OPEN) {
          clientWs.send(data, { binary: isBinary });
          serverFramesForwarded += 1;
        }
      });

      upstreamWs.on('close', (code, reasonBuf) => {
        closePair(code, reasonBuf.toString('utf8'));
      });

      upstreamWs.on('error', () => {
        closePair(1011, 'Upstream error');
      });

      clientWs.on('close', (code, reasonBuf) => {
        closePair(code, reasonBuf.toString('utf8'));
      });

      clientWs.on('error', () => {
        closePair(1011, 'Client error');
      });
    });
  });

  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const port = (server.address() as AddressInfo).port;
  const baseUrl = `http://127.0.0.1:${port}`;
  const wsUrl = `ws://127.0.0.1:${port}/api/realtime/v1/ws`;

  const broadcastServerFrame = (kind: string, payload: Record<string, unknown>): number => {
    const serialized = JSON.stringify({
      protocolVersion: REALTIME_PROTOCOL_VERSION,
      messageId: crypto.randomUUID(),
      sentAt: Date.now(),
      kind,
      payload,
    });
    let delivered = 0;
    for (const conn of activeConnections) {
      if (!conn.closed && conn.clientWs.readyState === WebSocket.OPEN) {
        conn.clientWs.send(serialized);
        delivered += 1;
      }
    }
    return delivered;
  };

  return {
    port,
    baseUrl,
    wsUrl,

    setHttpFault(pathname: string, rule: HttpFaultRule | null): void {
      if (rule === null) {
        httpFaults.delete(pathname);
      } else {
        httpFaults.set(pathname, { ...rule });
      }
    },

    clearHttpFaults(): void {
      httpFaults.clear();
    },

    setWsMode(mode: WsMode): void {
      wsMode = mode;
    },

    closeActiveWs(code = 1001, reason = 'Proxy forced close'): void {
      const safe = safeCloseCode(code) ?? 1000;
      for (const conn of [...activeConnections]) {
        conn.closed = true;
        activeConnections.delete(conn);
        if (conn.clientWs.readyState === WebSocket.OPEN) {
          conn.clientWs.close(safe, reason);
        } else {
          conn.clientWs.terminate();
        }
        if (conn.upstreamWs.readyState === WebSocket.OPEN) {
          conn.upstreamWs.close(safe, reason);
        } else {
          conn.upstreamWs.terminate();
        }
      }
    },

    terminateActiveWs(): void {
      for (const conn of [...activeConnections]) {
        conn.closed = true;
        activeConnections.delete(conn);
        conn.clientWs.terminate();
        conn.upstreamWs.terminate();
      }
    },

    injectGap(gap): number {
      return broadcastServerFrame('realtime.gap', { ...gap });
    },

    injectRealtimeError(code: string, message: string): number {
      return broadcastServerFrame('realtime.error', { code, message });
    },

    getStats(): FaultProxyStats {
      return {
        httpRequests,
        httpFaulted,
        wsUpgrades,
        activeWsCount: activeConnections.size,
        clientFramesForwarded,
        serverFramesForwarded,
        framesDropped,
      };
    },

    waitForWsUpgrades(count: number, timeoutMs = 10_000): Promise<void> {
      if (wsUpgrades >= count) return Promise.resolve();
      return new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => {
          const idx = upgradeWaiters.findIndex((item) => item.resolve === resolve);
          if (idx >= 0) upgradeWaiters.splice(idx, 1);
          reject(new Error(`Timed out waiting for ${count} WS upgrades (saw ${wsUpgrades})`));
        }, timeoutMs);
        upgradeWaiters.push({ targetCount: count, resolve, reject, timer });
      });
    },

    async close(): Promise<void> {
      while (upgradeWaiters.length > 0) {
        const waiter = upgradeWaiters.shift()!;
        clearTimeout(waiter.timer);
        waiter.reject(new Error('Fault proxy closed'));
      }
      for (const conn of [...activeConnections]) {
        conn.closed = true;
        conn.clientWs.terminate();
        conn.upstreamWs.terminate();
      }
      activeConnections.clear();
      await new Promise<void>((resolve) => {
        wss.close(() => resolve());
      });
      const closeAll = (server as http.Server & { closeAllConnections?: () => void }).closeAllConnections;
      closeAll?.call(server);
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
      });
    },
  };
}
