import { enumerateLanGatewayCandidates } from '../infra/network-host.js';
import { getTailscaleExposureState } from '../gateway/tailscale-lifecycle.js';

import type { ResolvedShareUrl, ShareReachability } from './share-types.js';

export interface ShareUrlContext {
  gatewayHost: string;
  gatewayPort: number;
  /**
   * User-configured reverse-proxy origin (`gateway.publicUrl`), already
   * normalized to `${protocol}//${host}` (no trailing slash).
   *
   * When present, the gateway is publicly reachable at this URL — local direct
   * file shares can be served at `<publicUrl>/s/<token>` and site shares at
   * `<publicUrl>/site/<token>/`.
   */
  reverseProxyPublicUrl?: string | null;
}

function activeTailscaleOrigin(): { origin: string; reachability: 'public' | 'tailnet' } | null {
  const ts = getTailscaleExposureState();
  if (!ts.active || !ts.hostname) return null;
  const host = ts.hostname.trim().replace(/\.$/, '');
  if (!host) return null;
  return {
    origin: `https://${host}`,
    reachability: ts.mode === 'funnel' ? 'public' : 'tailnet',
  };
}

/**
 * Resolve the direct local-gateway URL for a private file/directory share.
 *
 * FRP public tunnels intentionally NEVER serve anonymous `/s/*` routes (so
 * public shares cannot share origin with tunnel control cookies or wake/DoS
 * personal hosts). Public internet sharing uses `xopc-share` hosted publications.
 *
 * Priority:
 *  1. Reverse-proxy `gateway.publicUrl` → `public`
 *  2. Tailscale Funnel / Serve → `public` / `tailnet`
 *  3. Non-loopback LAN bind → `lan`
 *  4. Loopback bind → `local-only`
 */
export function resolveShareUrl(token: string, ctx: ShareUrlContext): ResolvedShareUrl {
  const { gatewayHost, gatewayPort, reverseProxyPublicUrl } = ctx;
  const path = `/s/${token}`;

  const reverseProxy = reverseProxyPublicUrl?.trim();
  if (reverseProxy) {
    const base = reverseProxy.replace(/\/+$/, '');
    return {
      shareUrl: `${base}${path}`,
      lanUrl: buildLanUrl(gatewayHost, gatewayPort, path),
      reachability: 'public',
      reachabilityHint: null,
    };
  }

  const tailscale = activeTailscaleOrigin();
  if (tailscale) {
    return {
      shareUrl: `${tailscale.origin}${path}`,
      lanUrl: buildLanUrl(gatewayHost, gatewayPort, path),
      reachability: tailscale.reachability,
      reachabilityHint:
        tailscale.reachability === 'tailnet'
          ? '当前 Tailnet 私有网络内可访问；如需公网分享请使用托管分享服务或配置自有反代域名'
          : null,
    };
  }

  if (!isLoopbackHost(gatewayHost)) {
    return {
      shareUrl: `http://${gatewayHost}:${gatewayPort}${path}`,
      lanUrl: null,
      reachability: 'lan',
      reachabilityHint: '当前局域网内可访问；如需公网分享请使用托管分享服务或配置自有反代域名',
    };
  }

  return {
    shareUrl: `http://localhost:${gatewayPort}${path}`,
    lanUrl: null,
    reachability: 'local-only',
    reachabilityHint: '当前仅本机可访问；如需公网分享请使用托管分享服务或配置 Tailscale / 自有反代域名',
  };
}

function buildLanUrl(host: string, port: number, path: string): string | null {
  const lanBase = isLoopbackHost(host)
    ? null
    : enumerateLanGatewayCandidates(port).find((candidate) => candidate.address === host)?.url
      ?? `http://${host.includes(':') ? `[${host}]` : host}:${port}`;
  if (!lanBase) return null;
  return `${lanBase.replace(/\/+$/, '')}${path}`;
}

function isLoopbackHost(host: string): boolean {
  return host === '127.0.0.1' || host === 'localhost' || host === '::1';
}

export function resolveReachabilityForList(ctx: ShareUrlContext): ShareReachability {
  if (ctx.reverseProxyPublicUrl?.trim()) return 'public';
  const tailscale = activeTailscaleOrigin();
  if (tailscale) return tailscale.reachability;
  if (!isLoopbackHost(ctx.gatewayHost)) return 'lan';
  return 'local-only';
}

// ── Site shares ────────────────────────────────────────────────────────────

export interface SiteShareUrlContext extends ShareUrlContext {
  /** Token used as the `/site/:token/` subpath label. */
  token: string;
  /** Optional custom subdomain label when self-hosting with wildcard reverse proxy. */
  subdomainLabel: string;
  /** From `siteShare.publicHostSuffix` (empty by default). */
  publicHostSuffix: string;
}

export interface ResolvedSiteShareUrl {
  /** URL the recipient lands on. */
  shareUrl: string;
  /** URL for the auto-rendered site thumbnail. */
  thumbnailUrl: string;
  reachability: ShareReachability;
  reachabilityHint: string | null;
}

/**
 * Resolve the URL pair for a local site share.
 *
 * Interactive site shares are blocked on FRP tunnel and P2P ingress (`404`) so
 * untrusted HTML never shares origin with remote control sessions.
 * Priority:
 *  1. Reverse-proxy `publicUrl` → `<publicUrl>/site/<token>/` (`public`).
 *  2. Tailscale Funnel / Serve → `https://<tailscaleHost>/site/<token>/` (`public` / `tailnet`).
 *  3. Direct gateway bind → `http://<host>:<port>/site/<token>/` (`local-only` / `lan`).
 */
export function resolveSiteShareUrl(ctx: SiteShareUrlContext): ResolvedSiteShareUrl {
  const reverseProxy = ctx.reverseProxyPublicUrl?.trim();
  if (reverseProxy) {
    const base = reverseProxy.replace(/\/+$/, '');
    return {
      shareUrl: `${base}/site/${ctx.token}/`,
      thumbnailUrl: `${base}/site/${ctx.token}/thumbnail`,
      reachability: 'public',
      reachabilityHint: null,
    };
  }

  const tailscale = activeTailscaleOrigin();
  if (tailscale) {
    return {
      shareUrl: `${tailscale.origin}/site/${ctx.token}/`,
      thumbnailUrl: `${tailscale.origin}/site/${ctx.token}/thumbnail`,
      reachability: tailscale.reachability,
      reachabilityHint:
        tailscale.reachability === 'tailnet'
          ? '当前 Tailnet 私有网络内可访问；如需公网分享请使用托管静态站或配置自有反代域名'
          : null,
    };
  }

  const base = `http://${ctx.gatewayHost}:${ctx.gatewayPort}`;
  const loopback = isLoopbackHost(ctx.gatewayHost);
  return {
    shareUrl: `${base}/site/${ctx.token}/`,
    thumbnailUrl: `${base}/site/${ctx.token}/thumbnail`,
    reachability: loopback ? 'local-only' : 'lan',
    reachabilityHint: loopback
      ? '当前仅本机可访问；公网访问请使用云端托管分享或配置自有反代域名'
      : '当前局域网内可访问；公网访问请使用云端托管分享或配置自有反代域名',
  };
}
