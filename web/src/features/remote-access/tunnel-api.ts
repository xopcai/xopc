import { fetchJson } from '@/lib/fetch';
import { apiUrl } from '@/lib/url';

export const TUNNEL_CONSOLE_REGISTRATION_KEY_URL = 'https://console.xopc.ai/access/keys?tab=tunnel';

export function tunnelApiErrorCode(error: unknown): string | undefined {
  if (!error || typeof error !== 'object') return undefined;
  const body = (error as { body?: unknown }).body;
  if (!body || typeof body !== 'object') return undefined;
  const topLevelCode = (body as { code?: unknown }).code;
  if (typeof topLevelCode === 'string') return topLevelCode;
  const responseError = (body as { error?: unknown }).error;
  if (!responseError || typeof responseError !== 'object') return undefined;
  const code = (responseError as { code?: unknown }).code;
  return typeof code === 'string' ? code : undefined;
}

/** Older gateways report the broker's rejected registration key as plain text. */
export function tunnelRegistrationKeyRejected(error: unknown): boolean {
  return tunnelApiErrorCode(error) === 'TUNNEL_REGISTRATION_KEY_REJECTED'
    || (error instanceof Error && /\bTunnel register failed: 401\b/.test(error.message));
}

export function tunnelRecoveryProofRejected(error: unknown): boolean {
  return tunnelApiErrorCode(error) === 'TUNNEL_RECOVERY_PROOF_REJECTED'
    || (error instanceof Error && error.message === 'Active lease ownership proof required');
}

export function tunnelApiRequiresAuthorization(error: unknown): boolean {
  return ['tunnel_oauth_required', 'invalid_token', 'insufficient_scope']
    .includes(tunnelApiErrorCode(error) ?? '');
}

export type TunnelStatusResponse = {
  enabled: boolean;
  state: 'disconnected' | 'connecting' | 'connected' | 'reconnecting' | 'error';
  subdomain: string | null;
  publicUrl: string | null;
  connectedSince: string | null;
  frpcPid: number | null;
  lastHeartbeatAt: string | null;
  lastError: string | null;
  frpcDownload?: {
    phase: 'downloading' | 'extracting';
    url?: string;
    bytesReceived?: number;
    totalBytes?: number | null;
    percent?: number | null;
  } | null;
  startProgress?: {
    phase: 'preparing_frpc' | 'registering' | 'starting_frpc' | 'reconnecting_frpc';
    startedAt: string;
    publicUrl?: string | null;
  } | null;
  consentRequired?: boolean;
  canAutoStart?: boolean;
  consent?: {
    currentVersion: string;
    acceptedVersion: string | null;
    acceptedAt: string | null;
    valid: boolean;
  };
  registrationSecret?: {
    configured: boolean;
    source: 'config' | 'dev_default' | 'missing';
  };
  config: {
    autoStart: boolean;
    brokerUrl: string;
    transport?: { tls: 'broker_terminated' };
  };
};

export type TunnelStartResponse = {
  publicUrl: string | null;
  subdomain: string | null;
};

export async function fetchTunnelStatus(): Promise<TunnelStatusResponse> {
  return fetchJson<TunnelStatusResponse>(apiUrl('/api/tunnel/status'));
}

export async function recordTunnelConsent(): Promise<void> {
  await fetchJson(apiUrl('/api/tunnel/consent'), { method: 'POST', body: JSON.stringify({}) });
}

export async function createTunnelBrowserCode(): Promise<{ code: string; expiresAt: number }> {
  return fetchJson(apiUrl('/api/tunnel/browser-sessions'), { method: 'POST' });
}

export async function revokeTunnelBrowsers(): Promise<void> {
  await fetchJson(apiUrl('/api/tunnel/browser-sessions'), { method: 'DELETE' });
}

export async function provisionTunnelRegistrationKey(): Promise<void> {
  await fetchJson(apiUrl('/api/tunnel/registration-key'), {
    method: 'POST',
    body: JSON.stringify({}),
  });
}

export async function startTunnel(options?: { recoverActiveLease?: boolean }): Promise<TunnelStartResponse> {
  return fetchJson<TunnelStartResponse>(apiUrl('/api/tunnel/start'), {
    method: 'POST',
    body: JSON.stringify({ recoverActiveLease: options?.recoverActiveLease === true }),
  });
}

export async function stopTunnel(opts?: { release?: boolean }): Promise<{ ok: boolean; released?: boolean }> {
  return fetchJson<{ ok: boolean; released?: boolean }>(apiUrl('/api/tunnel/stop'), {
    method: 'POST',
    body: JSON.stringify({ release: opts?.release === true }),
  });
}

export async function revealTunnelRegistrationSecret(): Promise<{
  registrationSecret: string | null;
  source: 'config' | 'none';
}> {
  const data = await fetchJson<{
    ok?: boolean;
    payload?: { registrationSecret?: string | null; source?: 'config' | 'none' };
  }>(apiUrl('/api/tunnel/reveal-registration-secret'), {
    method: 'POST',
    body: JSON.stringify({}),
  });
  const payload = data.payload;
  if (!payload) {
    throw new Error('Missing reveal payload');
  }
  return {
    registrationSecret: payload.registrationSecret ?? null,
    source: payload.source === 'config' ? 'config' : 'none',
  };
}

export async function patchTunnelConfig(patch: {
  enabled?: boolean;
  autoStart?: boolean;
  brokerUrl?: string;
  registrationSecret?: string | null;
}): Promise<void> {
  await fetchJson(apiUrl('/api/config'), {
    method: 'PATCH',
    body: JSON.stringify({ tunnel: patch }),
  });
}
