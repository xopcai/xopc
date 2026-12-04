import type { Context } from 'hono';
import type { IncomingMessage } from 'node:http';

import { MCP_OAUTH_AS_METADATA_PATH, MCP_OAUTH_BASE_PATH, MCP_RESOURCE_METADATA_PATH, MCP_ROOT_RESOURCE_METADATA_PATH, REMOTE_MCP_PATH } from '../../mcp/remote-config.js';
import { requiredGatewayScope } from './gateway-scopes.js';

export const TUNNEL_INGRESS = Symbol('gateway.tunnelIngress');
const tunnelUpgrades = new WeakSet<IncomingMessage>();

export function markTunnelUpgrade(request: IncomingMessage): void {
  tunnelUpgrades.add(request);
}

export function isTunnelUpgrade(request: IncomingMessage): boolean {
  return tunnelUpgrades.has(request);
}

export function isTunnelIngress(c: Context): boolean {
  return c.env?.[TUNNEL_INGRESS] === true;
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
      || /^\/s\/[^/]+\/(?:download|view)$/.test(path);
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

export function isTunnelAuthenticatedRoute(method: string, path: string): boolean {
  return path.startsWith('/api/') && requiredGatewayScope(method, path) !== 'gateway.admin';
}
