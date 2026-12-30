import { DEFAULT_GATEWAY_PORT } from '../daemon/constants.js';
import {
  enumerateLanGatewayCandidates,
  isAllInterfacesHost,
  isLoopbackHost,
  type LanGatewayCandidate,
} from '../infra/network-host.js';

export {
  enumerateLanGatewayCandidates,
  isAllInterfacesHost,
  isLoopbackHost,
  type LanGatewayCandidate,
};

/** Vite dev server origins for the gateway console (`web/` defaults to port 3000). */
export const GATEWAY_DEV_CONSOLE_ORIGINS = [
  'http://localhost:3000',
  'http://127.0.0.1:3000',
] as const;

/** Effective HTTP listen port: CLI `--port` override wins over config (default 18790). */
export function resolveEffectiveGatewayPort(
  config: { gateway?: { port?: number } },
  listenPortOverride?: number,
): number {
  if (typeof listenPortOverride === 'number' && Number.isFinite(listenPortOverride)) {
    return listenPortOverride;
  }
  return config.gateway?.port ?? DEFAULT_GATEWAY_PORT;
}

/** Resolve listen port from a gateway service (supports partial test mocks without `getEffectiveListenPort`). */
export function resolveGatewayServiceListenPort(service: {
  currentConfig: { gateway?: { port?: number } };
  getEffectiveListenPort?: () => number;
}): number {
  if (typeof service.getEffectiveListenPort === 'function') {
    return service.getEffectiveListenPort();
  }
  return resolveEffectiveGatewayPort(service.currentConfig);
}

export function buildDefaultCorsOrigins(params: { port: number; bindHost?: string }): string[] {
  const origins = new Set<string>([
    `http://localhost:${params.port}`,
    `http://127.0.0.1:${params.port}`,
    ...GATEWAY_DEV_CONSOLE_ORIGINS,
  ]);
  const bindHost = params.bindHost?.trim();
  if (bindHost && !isLoopbackHost(bindHost) && !isAllInterfacesHost(bindHost)) {
    origins.add(`http://${bindHost}:${params.port}`);
  }
  if (isAllInterfacesHost(bindHost)) {
    for (const candidate of enumerateLanGatewayCandidates(params.port)) {
      origins.add(candidate.url);
    }
  }
  return [...origins];
}

/**
 * Effective browser origins for CORS and CSRF checks.
 * Configured origins extend the gateway's own browser origins instead of replacing them.
 * This keeps the bundled console reachable while allowing explicit external frontends.
 */
export function resolveGatewayCorsOrigins(params: {
  configuredOrigins?: string[];
  port: number;
  bindHost?: string;
}): string[] {
  const configured = (params.configuredOrigins ?? [])
    .map((origin) => origin.trim())
    .filter(Boolean);
  return [...new Set([
    ...configured,
    ...buildDefaultCorsOrigins({ port: params.port, bindHost: params.bindHost }),
  ])];
}

/** Browser origin (`https://host`) from a gateway public/tunnel root URL. */
export function originFromGatewayPublicUrl(publicUrl: string | null | undefined): string | null {
  const trimmed = publicUrl?.trim();
  if (!trimmed) return null;
  try {
    return new URL(trimmed).origin.toLowerCase();
  } catch {
    return null;
  }
}

/** CORS + CSRF allowlist including active FRP tunnel + reverse-proxy origins. */
export function resolveAllowedBrowserOrigins(params: {
  configuredOrigins?: string[];
  port: number;
  bindHost?: string;
  tunnelPublicUrl?: string | null;
  /** User-configured reverse-proxy public URL (gateway.publicUrl). */
  reverseProxyPublicUrl?: string | null;
}): string[] {
  const origins = resolveGatewayCorsOrigins({
    configuredOrigins: params.configuredOrigins,
    port: params.port,
    bindHost: params.bindHost,
  });
  const tunnelOrigin = originFromGatewayPublicUrl(params.tunnelPublicUrl);
  if (tunnelOrigin && !origins.includes(tunnelOrigin)) {
    origins.push(tunnelOrigin);
  }
  const reverseProxyOrigin = originFromGatewayPublicUrl(params.reverseProxyPublicUrl);
  if (reverseProxyOrigin && !origins.includes(reverseProxyOrigin)) {
    origins.push(reverseProxyOrigin);
  }
  return origins;
}
