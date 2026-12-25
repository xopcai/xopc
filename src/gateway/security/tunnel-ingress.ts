import type { Context } from 'hono';
import type { IncomingMessage } from 'node:http';

import { MCP_OAUTH_AS_METADATA_PATH, MCP_OAUTH_BASE_PATH, MCP_RESOURCE_METADATA_PATH, MCP_ROOT_RESOURCE_METADATA_PATH, REMOTE_MCP_PATH } from '../../mcp/remote-config.js';

export const TUNNEL_INGRESS = Symbol('gateway.tunnelIngress');
export const P2P_INGRESS = Symbol('gateway.p2pIngress');
export const P2P_PEER_ID_HEADER = 'x-xopc-link-peer-id';
const P2P_PEER_ID_PATTERN = /^[0-9a-f]{64}$/i;
const tunnelUpgrades = new WeakSet<IncomingMessage>();
const p2pUpgradePeers = new WeakMap<IncomingMessage, string>();

export function markTunnelUpgrade(request: IncomingMessage): void {
  tunnelUpgrades.add(request);
}

export function isTunnelUpgrade(request: IncomingMessage): boolean {
  return tunnelUpgrades.has(request);
}

export function markP2pUpgrade(request: IncomingMessage): void {
  markTunnelUpgrade(request);
  const peer = request.headers[P2P_PEER_ID_HEADER];
  if (typeof peer === 'string' && P2P_PEER_ID_PATTERN.test(peer)) p2pUpgradePeers.set(request, peer.toLowerCase());
}

export function resolveP2pUpgradePeerId(request: IncomingMessage): string | undefined {
  return p2pUpgradePeers.get(request);
}

export function isTunnelIngress(c: Context): boolean {
  return c.env?.[TUNNEL_INGRESS] === true;
}

export function isP2pIngress(c: Context): boolean {
  return c.env?.[P2P_INGRESS] === true;
}

export function isRemoteIngress(c: Context): boolean {
  return isTunnelIngress(c) || isP2pIngress(c);
}

/**
 * Returns the verified 64-hex QUIC peer EndpointId injected by `xopc-link-core`
 * when the request arrived via the dedicated P2P ingress listener.
 */
export function resolveP2pIngressPeerId(c: Context): string | undefined {
  if (!isP2pIngress(c)) return undefined;
  const raw = c.req.header(P2P_PEER_ID_HEADER)?.trim().toLowerCase();
  return raw && P2P_PEER_ID_PATTERN.test(raw) ? raw : undefined;
}

export function isLegacyTunnelHost(host: string | undefined, publicUrl: string | null | undefined): boolean {
  if (!host || !publicUrl) return false;
  try {
    return new URL(`http://${host}`).hostname.toLowerCase().replace(/\.$/, '')
      === new URL(publicUrl).hostname.toLowerCase().replace(/\.$/, '');
  } catch {
    return false;
  }
}

const publicDevicePosts = new Set([
  '/api/gateway-identity/challenge',
  '/api/device-auth/refresh',
  '/api/device-auth/execution-stops',
  '/api/device-pairing/probe',
  '/api/device-pairing/requests',
]);
const publicConsoleAssets = new Set([
  '/', '/logo.svg', '/logo-dark.svg', '/favicon.ico', '/favicon.svg', '/favicon.png',
  '/apple-touch-icon.png', '/favicon-16x16.png', '/favicon-32x32.png', '/notification-sw.js',
  '/pwa-192x192.png', '/pwa-512x512.png', '/site.webmanifest',
]);

export function isP2pPublicRoute(method: string, path: string): boolean {
  if (method === 'POST') {
    return publicDevicePosts.has(path)
      || /^\/api\/device-pairing\/requests\/[^/]+\/(?:status|complete|cancel)$/.test(path);
  }
  const artifact = /^\/api\/endpoint-artifacts\/presigned\/[^/]+$/.test(path);
  if (method === 'PUT') return artifact;
  if (method !== 'GET' && method !== 'HEAD') return false;
  return artifact
    || path === '/health' || path === '/api/health'
    || /^\/(?:channel-icons|connector-icons)\/[a-z0-9_%.-]+(?:\/[a-z0-9_%.-]+)?$/i.test(path)
    || /^\/mcp-setup\/callback\/mobile\/[^/]+$/.test(path);
}

export function isTunnelPublicRoute(method: string, path: string): boolean {
  if (path === REMOTE_MCP_PATH || path === MCP_RESOURCE_METADATA_PATH || path === MCP_ROOT_RESOURCE_METADATA_PATH
    || path === MCP_OAUTH_AS_METADATA_PATH || path === `${MCP_OAUTH_BASE_PATH}/jwks`) return true;
  if (path.startsWith('/webhooks/')) return true;
  if (method === 'POST') {
    return path === '/api/browser-session/tunnel' || publicDevicePosts.has(path)
      || path.startsWith('/slack/') || path === '/api/connectors/composio/webhook'
      || /^\/api\/automation-hooks\/[^/]+$/.test(path)
      || [`${MCP_OAUTH_BASE_PATH}/register`, `${MCP_OAUTH_BASE_PATH}/token`, `${MCP_OAUTH_BASE_PATH}/revoke`].includes(path)
      || /^\/api\/device-pairing\/requests\/[^/]+\/(?:status|complete|cancel)$/.test(path)
      || /^\/s\/[^/]+\/(?:download|view|playback)$/.test(path);
  }
  const artifact = /^\/api\/endpoint-artifacts\/presigned\/[^/]+$/.test(path);
  if (method === 'PUT') return artifact;
  if (method !== 'GET' && method !== 'HEAD') return false;
  return artifact || path === '/health' || path === '/api/health'
    || publicConsoleAssets.has(path) || path.startsWith('/assets/')
    || /^\/(?:channel-icons|connector-icons)\/[a-z0-9_%.-]+(?:\/[a-z0-9_%.-]+)?$/i.test(path)
    || /^\/mcp-setup\/callback\/mobile\/[^/]+$/.test(path)
    || path.startsWith('/s/');
}
