import { revalidateGatewayConfig } from '@/features/gateway/gateway-config-swr';
import { apiFetch, fetchJson } from '@/lib/fetch';
import { isMaskedSecret } from '@/lib/is-masked-secret';
import { apiUrl } from '@/lib/url';

import {
  DEFAULT_AUTH_RATE_LIMIT,
  DEFAULT_GATEWAY_PORT,
  MAX_CHANNEL_DEFER_LIST_SIZE,
  type GatewayAuthMode,
  type GatewayAuthRateLimitState,
  type GatewayBindMode,
  type GatewayChannelConnectDeferMode,
  type GatewaySettingsState,
  type GatewayTrustedProxyState,
} from './gateway-settings.types';

export type {
  GatewayAuthMode,
  GatewayAuthRateLimitState,
  GatewayChannelConnectDeferMode,
  GatewaySettingsState,
  GatewayTrustedProxyState,
  UpdatePackageChannel,
} from './gateway-settings.types';

export type GatewayValidationErrorCode =
  | 'outboundProxy'
  | 'networkAuth'
  | 'trustedProxies'
  | 'userHeader'
  | 'corsWildcard'
  | 'customBind';

export type GatewayValidationMessages = {
  outboundProxyInvalid: string;
  validationErrorNetworkAuth: string;
  validationErrorTrustedProxies: string;
  validationErrorUserHeader: string;
  validationErrorCorsWildcard: string;
  validationErrorCustomBind: string;
};

const DEFAULT_VALIDATION_MESSAGES: Record<GatewayValidationErrorCode, string> = {
  outboundProxy: 'Use an HTTP or HTTPS proxy origin without credentials, path, query or fragment.',
  networkAuth: 'Network-accessible gateway requires authentication (token, password, or trusted-proxy).',
  trustedProxies: 'Trusted-proxy auth on a network bind requires at least one gateway.trustedProxies entry.',
  userHeader: 'Trusted-proxy auth requires gateway.auth.trustedProxy.userHeader.',
  corsWildcard: 'CORS wildcard "*" is not allowed on network-accessible binds.',
  customBind: 'Custom bind mode requires a bind address.',
};

function isRecord(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

export function isMaskedGatewaySecret(value: string): boolean {
  return isMaskedSecret(value);
}

export async function revealGatewayAuthSecret(
  field: 'token' | 'password',
): Promise<{ field: typeof field; secret: string | null; source: 'config' | 'none' }> {
  const data = await fetchJson<{
    ok?: boolean;
    payload?: { field: typeof field; secret: string | null; source: 'config' | 'none' };
    error?: { message?: string };
  }>(apiUrl(`/api/gateway/reveal-auth-secret/${encodeURIComponent(field)}`), {
    method: 'POST',
    body: '{}',
  });
  if (!data.ok || !data.payload) {
    throw new Error(data.error?.message ?? 'Reveal failed');
  }
  return data.payload;
}

function normalizeSecretForRestartCompare(value: string): string {
  return isMaskedGatewaySecret(value) ? '' : value.trim();
}

function sortedStringList(values: string[]): string[] {
  return [...values].map((value) => value.trim()).sort();
}

/** Snapshot of gateway settings that require a process restart. */
function snapshotGatewayRestartSettings(state: GatewaySettingsState): string {
  return JSON.stringify({
    outboundProxy: state.outboundProxy,
    bind: state.bind,
    customBindHost: state.customBindHost.trim(),
    port: state.port,
    auth: {
      mode: state.auth.mode,
      token: normalizeSecretForRestartCompare(state.auth.token),
      password: normalizeSecretForRestartCompare(state.auth.password),
      rateLimit: state.auth.rateLimit,
      trustedProxy: {
        userHeader: state.auth.trustedProxy.userHeader.trim(),
        requiredHeaders: sortedStringList(state.auth.trustedProxy.requiredHeaders),
        allowUsers: sortedStringList(state.auth.trustedProxy.allowUsers),
        allowLoopback: state.auth.trustedProxy.allowLoopback,
      },
    },
    trustedProxies: sortedStringList(state.trustedProxies),
    allowRealIpFallback: state.allowRealIpFallback,
    dangerouslyAllowHostHeaderOriginFallback: state.dangerouslyAllowHostHeaderOriginFallback,
    securityStrict: state.securityStrict,
    channelConnectDeferMode: state.channelConnectDeferMode,
    channelConnectDeferIds: sortedStringList(state.channelConnectDeferIds),
    channelConnectDeferSkipIds: sortedStringList(state.channelConnectDeferSkipIds),
  });
}

/** True when process-bound gateway settings differ between two states. */
export function gatewaySettingsRequireRestart(
  from: GatewaySettingsState,
  to: GatewaySettingsState,
): boolean {
  return snapshotGatewayRestartSettings(from) !== snapshotGatewayRestartSettings(to);
}

export type GatewayCorsOriginCandidate = {
  url: string;
  address: string;
  interfaceName: string;
};

export const GATEWAY_LISTENER_KEY = 'remote-access-gateway-listener';

type GatewayListener = {
  port: number;
  localOnly?: boolean;
  configuredForLan?: boolean;
  lanCandidates: GatewayCorsOriginCandidate[];
};

export async function fetchGatewayListener(): Promise<GatewayListener | null> {
  const response = await apiFetch(apiUrl('/api/gateway/cors-origin-candidates'));
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`Failed to load the gateway listener (${response.status})`);
  const { payload } = (await response.json()) as { payload?: { listener?: GatewayListener } };
  return payload?.listener ?? null;
}

export async function fetchGatewayCorsOriginCandidates(
  port: number,
): Promise<GatewayCorsOriginCandidate[]> {
  const response = await fetchJson<{
    payload?: { candidates?: GatewayCorsOriginCandidate[] };
  }>(apiUrl(`/api/gateway/cors-origin-candidates?port=${encodeURIComponent(String(port))}`));
  return response.payload?.candidates ?? [];
}

function normalizeAuthMode(raw: unknown): GatewayAuthMode {
  if (raw === 'none' || raw === 'token' || raw === 'password' || raw === 'trusted-proxy') return raw;
  return 'token';
}

function normalizeRateLimit(raw: unknown): GatewayAuthRateLimitState {
  const rl = isRecord(raw) ? raw : {};
  const burstCoalesceMs =
    typeof rl.burstCoalesceMs === 'number' && Number.isFinite(rl.burstCoalesceMs) && rl.burstCoalesceMs >= 0
      ? Math.floor(rl.burstCoalesceMs)
      : undefined;
  return {
    enabled: rl.enabled !== false,
    maxAttempts:
      typeof rl.maxAttempts === 'number' && Number.isFinite(rl.maxAttempts)
        ? Math.max(1, Math.floor(rl.maxAttempts))
        : DEFAULT_AUTH_RATE_LIMIT.maxAttempts,
    windowMs:
      typeof rl.windowMs === 'number' && Number.isFinite(rl.windowMs) && rl.windowMs > 0
        ? Math.floor(rl.windowMs)
        : DEFAULT_AUTH_RATE_LIMIT.windowMs,
    blockDurationMs:
      typeof rl.blockDurationMs === 'number' &&
      Number.isFinite(rl.blockDurationMs) &&
      rl.blockDurationMs > 0
        ? Math.floor(rl.blockDurationMs)
        : typeof rl.lockoutMs === 'number' &&
            Number.isFinite(rl.lockoutMs) &&
            rl.lockoutMs > 0
          ? Math.floor(rl.lockoutMs)
          : DEFAULT_AUTH_RATE_LIMIT.blockDurationMs,
    exemptLoopback: rl.exemptLoopback !== false,
    ...(burstCoalesceMs !== undefined ? { burstCoalesceMs } : {}),
  };
}

function normalizeTrustedProxy(raw: unknown): GatewayTrustedProxyState {
  const tp = isRecord(raw) ? raw : {};
  return {
    userHeader: typeof tp.userHeader === 'string' ? tp.userHeader : '',
    requiredHeaders: normalizeStringIdList(tp.requiredHeaders, 32),
    allowUsers: normalizeStringIdList(tp.allowUsers, 128),
    allowLoopback: tp.allowLoopback === true,
  };
}

function normalizeDeferMode(raw: unknown): GatewayChannelConnectDeferMode {
  if (raw === 'auto' || raw === 'off' || raw === 'explicit') return raw;
  return 'auto';
}

function normalizeStringIdList(raw: unknown, max = MAX_CHANNEL_DEFER_LIST_SIZE): string[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
    .map((x) => x.trim())
    .slice(0, max);
}

function normalizeBindMode(raw: unknown): GatewayBindMode {
  if (raw === 'auto' || raw === 'loopback' || raw === 'lan' || raw === 'tailnet' || raw === 'custom') {
    return raw;
  }
  return 'loopback';
}

/** True when the bind mode likely exposes the gateway beyond loopback. */
export function isNonLoopbackGatewayBind(state: GatewaySettingsState): boolean {
  if (state.bind === 'loopback') return false;
  if (state.bind === 'lan') return true;
  if (state.bind === 'custom') {
    const host = state.customBindHost.trim().toLowerCase();
    if (!host) return true;
    return host !== '127.0.0.1' && host !== 'localhost' && host !== '::1';
  }
  return true;
}

export function isValidOutboundProxyUrl(value: string): boolean {
  try {
    const url = new URL(value.trim());
    return ['http:', 'https:'].includes(url.protocol) && Boolean(url.hostname) && !url.username && !url.password
      && !url.search && !url.hash && (!url.pathname || url.pathname === '/');
  } catch { return false; }
}

export function validateGatewaySettingsCode(state: GatewaySettingsState): GatewayValidationErrorCode | null {
  const proxy = state.outboundProxy;
  if ((proxy.mode === 'custom' || proxy.url.trim()) && !isValidOutboundProxyUrl(proxy.url)) {
    return 'outboundProxy';
  }
  const nonLoopback = isNonLoopbackGatewayBind(state);

  if (nonLoopback && state.auth.mode === 'none') {
    return 'networkAuth';
  }

  if (nonLoopback && state.auth.mode === 'trusted-proxy' && state.trustedProxies.length === 0) {
    return 'trustedProxies';
  }

  if (state.auth.mode === 'trusted-proxy' && !state.auth.trustedProxy.userHeader.trim()) {
    return 'userHeader';
  }

  if (nonLoopback && state.corsOrigins.includes('*')) {
    return 'corsWildcard';
  }

  if (state.bind === 'custom' && !state.customBindHost.trim()) {
    return 'customBind';
  }

  return null;
}

export function validateGatewaySettings(
  state: GatewaySettingsState,
  localized?: GatewayValidationMessages,
): string | null {
  const code = validateGatewaySettingsCode(state);
  if (!code) return null;
  if (!localized) return DEFAULT_VALIDATION_MESSAGES[code];
  switch (code) {
    case 'outboundProxy':
      return localized.outboundProxyInvalid;
    case 'networkAuth':
      return localized.validationErrorNetworkAuth;
    case 'trustedProxies':
      return localized.validationErrorTrustedProxies;
    case 'userHeader':
      return localized.validationErrorUserHeader;
    case 'corsWildcard':
      return localized.validationErrorCorsWildcard;
    case 'customBind':
      return localized.validationErrorCustomBind;
  }
}

export function normalizeGatewayFromConfig(config: unknown): GatewaySettingsState {
  const c = isRecord(config) ? config : {};
  const gw = isRecord(c.gateway) ? c.gateway : {};
  const auth = isRecord(gw.auth) ? gw.auth : {};
  const security = isRecord(gw.security) ? gw.security : {};
  const corsOrigins = Array.isArray(gw.corsOrigins)
    ? gw.corsOrigins.filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
    : [];
  const bind = normalizeBindMode(gw.bind);
  const customBindHost =
    typeof gw.customBindHost === 'string' && gw.customBindHost.trim()
      ? gw.customBindHost.trim()
      : '';
  const proxy = isRecord(gw.outboundProxy) ? gw.outboundProxy : {};
  return {
    outboundProxy: {
      mode: proxy.mode === 'custom' || proxy.mode === 'direct' ? proxy.mode : 'environment',
      url: typeof proxy.url === 'string' ? proxy.url : '',
      noProxy: typeof proxy.noProxy === 'string' ? proxy.noProxy : '',
    },
    bind,
    customBindHost,
    port:
      typeof gw.port === 'number' && Number.isFinite(gw.port) ? Math.floor(gw.port) : DEFAULT_GATEWAY_PORT,
    auth: {
      mode: normalizeAuthMode(auth.mode),
      token: typeof auth.token === 'string' ? auth.token : '',
      password: typeof auth.password === 'string' ? auth.password : '',
      rateLimit: normalizeRateLimit(auth.rateLimit),
      trustedProxy: normalizeTrustedProxy(auth.trustedProxy),
    },
    corsOrigins,
    trustedProxies: normalizeStringIdList(gw.trustedProxies, 64),
    allowRealIpFallback: gw.allowRealIpFallback === true,
    dangerouslyAllowHostHeaderOriginFallback: gw.dangerouslyAllowHostHeaderOriginFallback === true,
    securityStrict: security.strict === true,
    channelConnectDeferMode: normalizeDeferMode(gw.channelConnectDeferMode),
    channelConnectDeferIds: normalizeStringIdList(gw.channelConnectDeferIds),
    channelConnectDeferSkipIds: normalizeStringIdList(gw.channelConnectDeferSkipIds),
  };
}

function buildAuthPatch(state: GatewaySettingsState): Record<string, unknown> {
  const { burstCoalesceMs, ...restRateLimit } = state.auth.rateLimit;
  const auth: Record<string, unknown> = {
    mode: state.auth.mode,
    rateLimit: {
      ...restRateLimit,
      ...(burstCoalesceMs !== undefined ? { burstCoalesceMs } : {}),
    },
  };

  if (state.auth.mode === 'token') {
    const token = state.auth.token.trim();
    if (token.length > 0 && !isMaskedGatewaySecret(token)) {
      auth.token = state.auth.token;
    }
    auth.password = null;
    auth.trustedProxy = null;
  } else if (state.auth.mode === 'password') {
    const password = state.auth.password.trim();
    if (password.length > 0 && !isMaskedGatewaySecret(password)) {
      auth.password = state.auth.password;
    }
    auth.token = null;
    auth.trustedProxy = null;
  } else if (state.auth.mode === 'trusted-proxy') {
    auth.token = null;
    auth.password = null;
    const tp = state.auth.trustedProxy;
    auth.trustedProxy = {
      userHeader: tp.userHeader.trim(),
      ...(tp.requiredHeaders.length > 0 ? { requiredHeaders: tp.requiredHeaders } : {}),
      ...(tp.allowUsers.length > 0 ? { allowUsers: tp.allowUsers } : {}),
      ...(tp.allowLoopback ? { allowLoopback: true } : {}),
    };
  } else {
    auth.token = null;
    auth.password = null;
    auth.trustedProxy = null;
  }

  return auth;
}

export async function patchGatewaySettings(
  state: GatewaySettingsState,
  localized?: GatewayValidationMessages,
): Promise<void> {
  const validationError = validateGatewaySettings(state, localized);
  if (validationError) {
    throw new Error(validationError);
  }

  await fetchJson(apiUrl('/api/config'), {
    method: 'PATCH',
    body: JSON.stringify({
      gateway: {
        outboundProxy: state.outboundProxy,
        bind: state.bind,
        ...(state.bind === 'custom' ? { customBindHost: state.customBindHost.trim() } : {}),
        port: state.port,
        auth: buildAuthPatch(state),
        corsOrigins: state.corsOrigins,
        trustedProxies: state.trustedProxies,
        allowRealIpFallback: state.allowRealIpFallback,
        dangerouslyAllowHostHeaderOriginFallback: state.dangerouslyAllowHostHeaderOriginFallback,
        security: { strict: state.securityStrict },
        channelConnectDeferMode: state.channelConnectDeferMode,
        channelConnectDeferIds: state.channelConnectDeferIds,
        channelConnectDeferSkipIds: state.channelConnectDeferSkipIds,
      },
    }),
  });
  void revalidateGatewayConfig();
}
