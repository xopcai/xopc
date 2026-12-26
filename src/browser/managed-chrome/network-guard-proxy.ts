import { lookup as dnsLookup } from 'node:dns/promises';
import {
  createServer,
  request as httpRequest,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from 'node:http';
import { connect as netConnect, isIP, type AddressInfo, type Socket } from 'node:net';

import {
  resolveGatewayHttpProxySettings,
  resolveProxyUrlForTarget,
  type ResolvedHttpProxySettings,
} from '../../infra/http-proxy-env.js';
import { createLogger } from '../../utils/logger.js';
import {
  isAlwaysBlockedHostnameOrIp,
  isPrivateOrReservedIp,
  matchesDomainRule,
  normalizeBrowserHostname,
  type BrowserDomainPolicy,
} from '../url-policy.js';

const log = createLogger('ManagedChromeProxy');

export interface ManagedNetworkGuardPolicy {
  allowedPrivateHosts: string[];
  domainPolicy?: Partial<BrowserDomainPolicy>;
  navigationOrigin?: string;
}

export type DnsLookupFn = (hostname: string) => Promise<Array<{ address: string; family: number }>>;

export interface NetworkGuardProxyOptions {
  /** Injectable DNS resolver for deterministic testing. */
  lookup?: DnsLookupFn;
  /** Optional explicit upstream proxy settings (defaults to `resolveGatewayHttpProxySettings()`). */
  upstreamProxy?: ResolvedHttpProxySettings | null;
  /** Connection timeout in milliseconds (default 15_000). */
  connectTimeoutMs?: number;
}

function isLoopbackRemoteAddress(addr?: string): boolean {
  if (!addr) return false;
  return addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1';
}

function parseConnectAuthority(raw: string): { hostname: string; port: number } | undefined {
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  if (trimmed.startsWith('[')) {
    const endBracket = trimmed.indexOf(']');
    if (endBracket < 0) return undefined;
    const hostname = trimmed.slice(1, endBracket);
    const rest = trimmed.slice(endBracket + 1);
    const port = rest.startsWith(':') ? Number.parseInt(rest.slice(1), 10) : 443;
    if (!hostname || !Number.isInteger(port) || port <= 0 || port > 65535) return undefined;
    return { hostname, port };
  }
  const colon = trimmed.lastIndexOf(':');
  if (colon <= 0) {
    return { hostname: trimmed, port: 443 };
  }
  const hostname = trimmed.slice(0, colon);
  const port = Number.parseInt(trimmed.slice(colon + 1), 10);
  if (!hostname || !Number.isInteger(port) || port <= 0 || port > 65535) return undefined;
  return { hostname, port };
}

function isInternalHostname(host: string): boolean {
  return host === 'localhost'
    || host.endsWith('.localhost')
    || host.endsWith('.local')
    || host.endsWith('.internal');
}

/**
 * Zero-MITM loopback HTTP / HTTPS-CONNECT proxy embedded in Gateway for
 * managed real Chrome processes.
 *
 * - Never terminates TLS (zero custom CA, preserves Chrome TLS/JA3 & HTTP cache)
 * - Blocks cloud metadata IPs unconditionally and enforces RFC1918/loopback SSRF
 *   protection AFTER DNS resolution (defending against DNS Rebinding by dialing
 *   the validated IP directly)
 * - Enforces host-level `domainPolicy` (denylist / allowlist) and `navigationOrigin`
 * - Chains allowed external traffic to the user's configured `outboundProxy` while
 *   bypassing upstream proxy for allowlisted local/private hosts.
 */
export class ManagedChromeNetworkGuardProxy {
  private server: Server | null = null;
  private port = 0;
  private readonly policies = new Map<string, ManagedNetworkGuardPolicy>();
  private readonly allowedInternalLoopbackPorts = new Set<number>();
  private readonly activeSockets = new Set<Socket>();
  private readonly lookupFn: DnsLookupFn;
  private readonly connectTimeoutMs: number;

  constructor(private readonly options: NetworkGuardProxyOptions = {}) {
    this.lookupFn = options.lookup ?? ((hostname) => dnsLookup(hostname, { all: true }));
    this.connectTimeoutMs = options.connectTimeoutMs ?? 15_000;
  }

  get proxyUrl(): string {
    if (!this.port) throw new Error('ManagedChromeNetworkGuardProxy has not been started.');
    return `http://127.0.0.1:${this.port}`;
  }

  get listenPort(): number {
    return this.port;
  }

  setSessionPolicy(sessionId: string, policy: ManagedNetworkGuardPolicy): void {
    this.policies.set(sessionId, policy);
  }

  removeSessionPolicy(sessionId: string): void {
    this.policies.delete(sessionId);
  }

  /**
   * Temporarily allow an ephemeral Gateway-owned loopback port (e.g. the token-authenticated
   * `127.0.0.1` WebRTC preview publisher page) through the proxy without exposing other local ports.
   */
  allowLoopbackPort(port: number): () => void {
    if (!Number.isInteger(port) || port <= 0 || port > 65535) {
      return () => {};
    }
    this.allowedInternalLoopbackPorts.add(port);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.allowedInternalLoopbackPorts.delete(port);
    };
  }

  async start(): Promise<string> {
    if (this.server && this.port) return this.proxyUrl;

    const server = createServer((req, res) => {
      void this.handleHttpRequest(req, res);
    });
    server.on('connect', (req, clientSocket, head) => {
      void this.handleConnectRequest(req, clientSocket as Socket, head);
    });
    server.on('connection', (socket) => {
      this.activeSockets.add(socket);
      socket.once('close', () => {
        this.activeSockets.delete(socket);
      });
    });

    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => {
        server.off('error', reject);
        resolve();
      });
    });

    const address = server.address() as AddressInfo;
    this.server = server;
    this.port = address.port;
    return this.proxyUrl;
  }

  async close(): Promise<void> {
    const server = this.server;
    this.server = null;
    this.port = 0;
    for (const socket of this.activeSockets) {
      socket.destroy();
    }
    this.activeSockets.clear();
    this.allowedInternalLoopbackPorts.clear();
    if (!server) return;
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
    });
  }

  private resolveUpstreamSettings(): ResolvedHttpProxySettings | undefined {
    if (this.options.upstreamProxy !== undefined) {
      return this.options.upstreamProxy ?? undefined;
    }
    return resolveGatewayHttpProxySettings();
  }

  private evaluateHostPolicy(
    rawHostname: string,
    protocol: 'http:' | 'https:',
    port: number,
  ): { allowed: true; privateHostAllowed: boolean } | { allowed: false; reason: string } {
    const host = normalizeBrowserHostname(rawHostname);
    if (!host) {
      return { allowed: false, reason: 'Missing target hostname' };
    }
    if (isAlwaysBlockedHostnameOrIp(host)) {
      return { allowed: false, reason: `Blocked cloud metadata endpoint: ${host}` };
    }

    // Internal Gateway-owned loopback endpoints (such as the ephemeral WebRTC publisher page)
    // are explicitly registered by port and bypass session domain/origin restrictions.
    if (host === '127.0.0.1' && this.allowedInternalLoopbackPorts.has(port)) {
      return { allowed: true, privateHostAllowed: true };
    }

    const active = [...this.policies.values()];
    const privateHostAllowed = active.some((policy) =>
      policy.allowedPrivateHosts.some((allowed) => normalizeBrowserHostname(allowed) === host),
    );

    if (!privateHostAllowed) {
      if (isInternalHostname(host)) {
        return { allowed: false, reason: `Blocked internal hostname: ${host}` };
      }
      if (isIP(host) && isPrivateOrReservedIp(host)) {
        return { allowed: false, reason: `Blocked private IP address: ${host}` };
      }
    }

    if (active.length > 0) {
      // Enforce navigationOrigin when all active sessions share a pinned origin constraint.
      if (active.every((p) => Boolean(p.navigationOrigin))) {
        const defaultPort = protocol === 'https:' ? 443 : 80;
        const formattedHost = host.includes(':') ? `[${host}]` : host;
        const candidateOrigin = `${protocol}//${formattedHost}${port === defaultPort ? '' : `:${port}`}`;
        const matchesAnyOrigin = active.some((p) => p.navigationOrigin === candidateOrigin);
        if (!matchesAnyOrigin) {
          return { allowed: false, reason: `Blocked off-origin request: ${candidateOrigin}` };
        }
      }

      // Denylist: reject if any active session denies this host.
      for (const policy of active) {
        const denylist = policy.domainPolicy?.denylist ?? [];
        if (denylist.some((rule) => matchesDomainRule(host, rule))) {
          return { allowed: false, reason: `Blocked denied domain: ${host}` };
        }
      }

      // Allowlist: if every active session is in allowlist mode, require at least one allow match.
      if (active.every((p) => p.domainPolicy?.mode === 'allowlist')) {
        const allowedByAny = active.some((p) =>
          (p.domainPolicy?.allowlist ?? []).some((rule) => matchesDomainRule(host, rule)),
        );
        if (!allowedByAny) {
          return { allowed: false, reason: `Domain not in allowlist: ${host}` };
        }
      }
    }

    return { allowed: true, privateHostAllowed };
  }

  private async resolveAndValidateTarget(
    rawHostname: string,
    protocol: 'http:' | 'https:',
    port: number,
  ): Promise<
    | { ok: true; connectHost: string; upstreamProxyUrl?: string }
    | { ok: false; status: number; reason: string }
  > {
    const decision = this.evaluateHostPolicy(rawHostname, protocol, port);
    if (!decision.allowed) {
      return { ok: false, status: 403, reason: decision.reason };
    }

    const host = normalizeBrowserHostname(rawHostname);
    const defaultPort = protocol === 'https:' ? 443 : 80;
    const formattedHost = host.includes(':') ? `[${host}]` : host;
    const targetUrl = new URL(`${protocol}//${formattedHost}${port === defaultPort ? '' : `:${port}`}/`);

    // Allowlisted private hosts bypass upstream corporate/Clash proxies and connect directly.
    const upstreamProxyUrl = decision.privateHostAllowed
      ? undefined
      : resolveProxyUrlForTarget(targetUrl, this.resolveUpstreamSettings());

    if (isIP(host)) {
      if (isAlwaysBlockedHostnameOrIp(host)) {
        return { ok: false, status: 403, reason: `Blocked cloud metadata IP: ${host}` };
      }
      if (!decision.privateHostAllowed && isPrivateOrReservedIp(host)) {
        return { ok: false, status: 403, reason: `Blocked private IP: ${host}` };
      }
      return { ok: true, connectHost: host, upstreamProxyUrl };
    }

    // Resolve DNS and validate ALL returned IPs to defend against DNS Rebinding SSRF.
    try {
      const records = await this.lookupFn(host);
      if (!records.length) {
        if (upstreamProxyUrl) {
          return { ok: true, connectHost: host, upstreamProxyUrl };
        }
        return { ok: false, status: 502, reason: `DNS lookup returned no addresses for ${host}` };
      }
      for (const rec of records) {
        if (isAlwaysBlockedHostnameOrIp(rec.address)) {
          return { ok: false, status: 403, reason: `DNS resolved to cloud metadata IP (${rec.address})` };
        }
        if (!decision.privateHostAllowed && isPrivateOrReservedIp(rec.address)) {
          return { ok: false, status: 403, reason: `DNS resolved to private IP (${rec.address})` };
        }
      }
      // Dial the exact validated IP when connecting directly so DNS cannot rebind between check & connect.
      return {
        ok: true,
        connectHost: upstreamProxyUrl ? host : records[0]!.address,
        upstreamProxyUrl,
      };
    } catch (err) {
      // When behind an upstream proxy (e.g. corporate VPN/proxy where local DNS is split),
      // let the upstream proxy resolve non-private hostnames if local DNS failed.
      if (upstreamProxyUrl) {
        return { ok: true, connectHost: host, upstreamProxyUrl };
      }
      const message = err instanceof Error ? err.message : String(err);
      return { ok: false, status: 502, reason: `DNS lookup failed for ${host}: ${message}` };
    }
  }

  private async handleConnectRequest(
    req: IncomingMessage,
    clientSocket: Socket,
    head: Buffer,
  ): Promise<void> {
    clientSocket.on('error', () => {
      clientSocket.destroy();
    });

    if (!isLoopbackRemoteAddress(clientSocket.remoteAddress)) {
      clientSocket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
      return;
    }

    const authority = parseConnectAuthority(req.url ?? '');
    if (!authority) {
      clientSocket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
      return;
    }

    const resolved = await this.resolveAndValidateTarget(authority.hostname, 'https:', authority.port);
    if (!resolved.ok) {
      log.debug({ host: authority.hostname, port: authority.port, reason: resolved.reason }, 'Blocked CONNECT tunnel');
      const statusText = resolved.status === 403 ? 'Forbidden' : 'Bad Gateway';
      clientSocket.end(`HTTP/1.1 ${resolved.status} ${statusText}\r\nConnection: close\r\n\r\n`);
      return;
    }

    if (resolved.upstreamProxyUrl) {
      this.tunnelViaUpstreamProxy(clientSocket, head, authority.hostname, authority.port, resolved.upstreamProxyUrl);
      return;
    }

    const upstream = netConnect({
      host: resolved.connectHost,
      port: authority.port,
    });
    upstream.setTimeout(this.connectTimeoutMs, () => {
      upstream.destroy(new Error('Upstream CONNECT timeout'));
    });

    upstream.once('connect', () => {
      upstream.setTimeout(0);
      if (clientSocket.destroyed) {
        upstream.destroy();
        return;
      }
      clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head.length > 0) {
        upstream.write(head);
      }
      upstream.pipe(clientSocket);
      clientSocket.pipe(upstream);
    });

    upstream.on('error', () => {
      if (!clientSocket.writableEnded && !clientSocket.destroyed) {
        clientSocket.end('HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n');
      }
      upstream.destroy();
    });

    clientSocket.once('close', () => {
      upstream.destroy();
    });
  }

  private tunnelViaUpstreamProxy(
    clientSocket: Socket,
    head: Buffer,
    targetHost: string,
    targetPort: number,
    upstreamProxyUrl: string,
  ): void {
    let proxy: URL;
    try {
      proxy = new URL(upstreamProxyUrl);
    } catch {
      clientSocket.end('HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n');
      return;
    }
    const proxyHost = proxy.hostname.replace(/^\[|\]$/g, '');
    const proxyPort = Number.parseInt(proxy.port, 10) || (proxy.protocol === 'https:' ? 443 : 80);
    const formattedTarget = targetHost.includes(':') ? `[${targetHost}]:${targetPort}` : `${targetHost}:${targetPort}`;

    const headers: Record<string, string> = {
      Host: formattedTarget,
    };
    if (proxy.username || proxy.password) {
      const auth = Buffer.from(`${decodeURIComponent(proxy.username)}:${decodeURIComponent(proxy.password)}`).toString('base64');
      headers['Proxy-Authorization'] = `Basic ${auth}`;
    }

    const proxyReq = httpRequest({
      host: proxyHost,
      port: proxyPort,
      method: 'CONNECT',
      path: formattedTarget,
      headers,
      timeout: this.connectTimeoutMs,
    });

    proxyReq.once('connect', (proxyRes, upstreamSocket, proxyHead) => {
      upstreamSocket.on('error', () => {
        clientSocket.destroy();
      });
      if (proxyRes.statusCode !== 200) {
        clientSocket.end(`HTTP/1.1 ${proxyRes.statusCode ?? 502} Bad Gateway\r\nConnection: close\r\n\r\n`);
        upstreamSocket.destroy();
        return;
      }
      if (clientSocket.destroyed) {
        upstreamSocket.destroy();
        return;
      }
      clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (proxyHead.length > 0) clientSocket.write(proxyHead);
      if (head.length > 0) upstreamSocket.write(head);
      upstreamSocket.pipe(clientSocket);
      clientSocket.pipe(upstreamSocket);
      clientSocket.once('close', () => {
        upstreamSocket.destroy();
      });
    });

    proxyReq.on('error', () => {
      if (!clientSocket.writableEnded && !clientSocket.destroyed) {
        clientSocket.end('HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n');
      }
    });

    proxyReq.on('timeout', () => {
      proxyReq.destroy(new Error('Upstream proxy CONNECT timeout'));
    });

    proxyReq.end();
  }

  private async handleHttpRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (!isLoopbackRemoteAddress(req.socket.remoteAddress)) {
      res.writeHead(403, { Connection: 'close' });
      res.end('Forbidden');
      return;
    }

    let target: URL;
    try {
      target = new URL(req.url ?? '');
    } catch {
      res.writeHead(400, { Connection: 'close' });
      res.end('Bad Request');
      return;
    }

    if (target.protocol !== 'http:' && target.protocol !== 'https:') {
      res.writeHead(403, { Connection: 'close' });
      res.end('Unsupported protocol');
      return;
    }

    const port = Number.parseInt(target.port, 10) || (target.protocol === 'https:' ? 443 : 80);
    const resolved = await this.resolveAndValidateTarget(target.hostname, target.protocol, port);
    if (!resolved.ok) {
      log.debug({ host: target.hostname, port, reason: resolved.reason }, 'Blocked HTTP proxy request');
      res.writeHead(resolved.status, { 'Content-Type': 'text/plain; charset=utf-8', Connection: 'close' });
      res.end(resolved.reason);
      return;
    }

    const forwardHeaders: Record<string, string | string[] | undefined> = { ...req.headers };
    delete forwardHeaders['proxy-connection'];
    delete forwardHeaders['proxy-authorization'];

    if (resolved.upstreamProxyUrl) {
      let proxy: URL;
      try {
        proxy = new URL(resolved.upstreamProxyUrl);
      } catch {
        res.writeHead(502, { Connection: 'close' });
        res.end('Invalid upstream proxy URL');
        return;
      }
      if (proxy.username || proxy.password) {
        const auth = Buffer.from(`${decodeURIComponent(proxy.username)}:${decodeURIComponent(proxy.password)}`).toString('base64');
        forwardHeaders['proxy-authorization'] = `Basic ${auth}`;
      }
      const upstreamReq = httpRequest(
        {
          host: proxy.hostname.replace(/^\[|\]$/g, ''),
          port: Number.parseInt(proxy.port, 10) || (proxy.protocol === 'https:' ? 443 : 80),
          method: req.method,
          path: target.href,
          headers: forwardHeaders,
          timeout: this.connectTimeoutMs,
        },
        (upstreamRes) => {
          res.writeHead(upstreamRes.statusCode ?? 502, upstreamRes.headers);
          upstreamRes.pipe(res);
        },
      );
      upstreamReq.on('error', () => {
        if (!res.headersSent) res.writeHead(502, { Connection: 'close' });
        res.end('Upstream proxy error');
      });
      upstreamReq.on('timeout', () => {
        upstreamReq.destroy(new Error('Upstream proxy request timeout'));
      });
      req.pipe(upstreamReq);
      return;
    }

    // Direct HTTP connection using the validated IP to prevent DNS Rebinding.
    forwardHeaders.host = target.host;
    const upstreamReq = httpRequest(
      {
        host: resolved.connectHost,
        port,
        method: req.method,
        path: `${target.pathname}${target.search}`,
        headers: forwardHeaders,
        timeout: this.connectTimeoutMs,
      },
      (upstreamRes) => {
        res.writeHead(upstreamRes.statusCode ?? 502, upstreamRes.headers);
        upstreamRes.pipe(res);
      },
    );
    upstreamReq.on('error', () => {
      if (!res.headersSent) res.writeHead(502, { Connection: 'close' });
      res.end('Upstream connection failed');
    });
    upstreamReq.on('timeout', () => {
      upstreamReq.destroy(new Error('Upstream HTTP request timeout'));
    });
    req.pipe(upstreamReq);
  }
}
