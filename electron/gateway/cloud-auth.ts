import { hostname } from 'node:os';

import { getElectronClientHeaders } from '../client-metadata.js';
import { normalizeGatewayOrigin } from './desktop-settings.js';

export const DEFAULT_CLOUD_APP_URL = 'https://app.xopc.ai';
export const ELECTRON_CLIENT_KIND = 'electron';

export interface CloudUserInfo {
  id: string;
  email: string | null;
  name: string | null;
}

export interface CloudMobileTokenBundle {
  accessToken: string;
  refreshToken: string;
  tokenType: string;
  expiresIn: number;
  refreshExpiresAt: number;
  grantId: string;
  baseUrl: string;
  user?: CloudUserInfo;
}

export interface CloudBootstrapAccess {
  allowed: boolean;
  mode: 'invite_only' | 'open';
  status: 'active' | 'invite_required' | 'revoked';
  source?: string;
  waitlistStatus?: 'none' | 'pending' | 'approved' | 'rejected';
  reason?: string;
}

export interface CloudBootstrapSummary {
  ok: boolean;
  user: CloudUserInfo;
  access?: CloudBootstrapAccess;
  credits: {
    availableCreditMicro: string;
    reservedCreditMicro: string;
    grantedCreditMicro?: string;
    purchasedCreditMicro?: string;
    monthlyFreeCreditMicro?: string;
    isPaid?: boolean;
  };
  cell: {
    endpointId: string;
    lifecycle: string;
    wakeRequired: boolean;
  };
  consoleUrl?: string;
}

function resolveBaseUrl(baseUrl?: string): string {
  return normalizeGatewayOrigin(baseUrl?.trim() || DEFAULT_CLOUD_APP_URL);
}

export class CloudAuthHttpError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = 'CloudAuthHttpError';
    this.status = status;
  }
}

async function parseErrorMessage(res: Response, fallback: string): Promise<string> {
  const body = (await res.json().catch(() => null)) as {
    error?: { message?: string; code?: string } | string;
    message?: string;
  } | null;
  if (typeof body?.error === 'string' && body.error.trim()) return body.error.trim();
  if (body?.error && typeof body.error === 'object' && body.error.message?.trim()) {
    return body.error.message.trim();
  }
  if (body?.message?.trim()) return body.message.trim();
  return `${fallback} (HTTP ${res.status})`;
}

export async function sendCloudEmailOtp(input: {
  email: string;
  baseUrl?: string;
  fetchImpl?: typeof fetch;
}): Promise<void> {
  const email = input.email.trim().toLowerCase();
  if (!email || !email.includes('@')) {
    throw new Error('Enter a valid email address');
  }
  const origin = resolveBaseUrl(input.baseUrl);
  const fetchImpl = input.fetchImpl ?? fetch;
  const res = await fetchImpl(`${origin}/api/auth/email-otp/send-verification-otp`, {
    method: 'POST',
    headers: {
      ...getElectronClientHeaders(),
      'content-type': 'application/json',
      accept: 'application/json',
    },
    body: JSON.stringify({ email, type: 'sign-in' }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) {
    throw new Error(await parseErrorMessage(res, 'Failed to send verification code'));
  }
}

export async function verifyCloudEmailOtp(input: {
  email: string;
  otp: string;
  deviceName?: string;
  baseUrl?: string;
  fetchImpl?: typeof fetch;
}): Promise<CloudMobileTokenBundle> {
  const email = input.email.trim().toLowerCase();
  const otp = input.otp.trim();
  if (!email || !otp) {
    throw new Error('Email and verification code are required');
  }
  const origin = resolveBaseUrl(input.baseUrl);
  const fetchImpl = input.fetchImpl ?? fetch;
  const deviceName = (input.deviceName?.trim() || hostname() || 'xopc Desktop').slice(0, 120);
  const res = await fetchImpl(`${origin}/api/cloud/mobile/auth/email-otp`, {
    method: 'POST',
    headers: {
      ...getElectronClientHeaders(),
      'content-type': 'application/json',
      accept: 'application/json',
    },
    body: JSON.stringify({
      email,
      otp,
      clientKind: ELECTRON_CLIENT_KIND,
      deviceName,
    }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) {
    throw new Error(await parseErrorMessage(res, 'Invalid or expired verification code'));
  }
  const data = (await res.json()) as Partial<CloudMobileTokenBundle>;
  if (!data.accessToken || !data.refreshToken) {
    throw new Error('Unexpected response from XOPC Cloud');
  }
  return {
    accessToken: data.accessToken,
    refreshToken: data.refreshToken,
    tokenType: data.tokenType ?? 'Bearer',
    expiresIn: typeof data.expiresIn === 'number' && data.expiresIn > 0 ? data.expiresIn : 3600,
    refreshExpiresAt: typeof data.refreshExpiresAt === 'number' ? data.refreshExpiresAt : Date.now() + 30 * 86_400_000,
    grantId: data.grantId ?? '',
    baseUrl: normalizeGatewayOrigin(data.baseUrl || origin),
    ...(data.user ? { user: data.user } : {}),
  };
}

export async function refreshCloudSession(input: {
  refreshToken: string;
  baseUrl?: string;
  fetchImpl?: typeof fetch;
}): Promise<CloudMobileTokenBundle> {
  const origin = resolveBaseUrl(input.baseUrl);
  const fetchImpl = input.fetchImpl ?? fetch;
  const res = await fetchImpl(`${origin}/api/cloud/mobile/auth/refresh`, {
    method: 'POST',
    headers: {
      ...getElectronClientHeaders(),
      'content-type': 'application/json',
      accept: 'application/json',
    },
    body: JSON.stringify({ refreshToken: input.refreshToken }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) {
    throw new CloudAuthHttpError(res.status, await parseErrorMessage(res, 'Cloud session expired'));
  }
  const data = (await res.json()) as Partial<CloudMobileTokenBundle>;
  if (!data.accessToken || !data.refreshToken) {
    throw new Error('Unexpected refresh response from XOPC Cloud');
  }
  return {
    accessToken: data.accessToken,
    refreshToken: data.refreshToken,
    tokenType: data.tokenType ?? 'Bearer',
    expiresIn: typeof data.expiresIn === 'number' && data.expiresIn > 0 ? data.expiresIn : 3600,
    refreshExpiresAt: typeof data.refreshExpiresAt === 'number' ? data.refreshExpiresAt : Date.now() + 30 * 86_400_000,
    grantId: data.grantId ?? '',
    baseUrl: normalizeGatewayOrigin(data.baseUrl || origin),
  };
}

export async function logoutCloudSession(input: {
  accessToken?: string;
  refreshToken?: string;
  baseUrl?: string;
  fetchImpl?: typeof fetch;
}): Promise<void> {
  const origin = resolveBaseUrl(input.baseUrl);
  const fetchImpl = input.fetchImpl ?? fetch;
  const headers: Record<string, string> = {
    ...getElectronClientHeaders(),
    'content-type': 'application/json',
    accept: 'application/json',
  };
  if (input.accessToken) {
    headers.authorization = `Bearer ${input.accessToken}`;
  }
  await fetchImpl(`${origin}/api/cloud/mobile/auth/logout`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ ...(input.refreshToken ? { refreshToken: input.refreshToken } : {}) }),
    signal: AbortSignal.timeout(10_000),
  }).catch(() => {});
}

export async function fetchCloudBootstrap(input: {
  accessToken: string;
  baseUrl?: string;
  fetchImpl?: typeof fetch;
}): Promise<CloudBootstrapSummary> {
  const origin = resolveBaseUrl(input.baseUrl);
  const fetchImpl = input.fetchImpl ?? fetch;
  const res = await fetchImpl(`${origin}/api/cloud/bootstrap`, {
    method: 'GET',
    headers: {
      ...getElectronClientHeaders(),
      accept: 'application/json',
      authorization: `Bearer ${input.accessToken}`,
    },
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) {
    throw new CloudAuthHttpError(res.status, await parseErrorMessage(res, 'Failed to verify XOPC Cloud session'));
  }
  return (await res.json()) as CloudBootstrapSummary;
}

export async function prewarmCloudCell(input: {
  accessToken: string;
  baseUrl?: string;
  fetchImpl?: typeof fetch;
}): Promise<void> {
  const origin = resolveBaseUrl(input.baseUrl);
  const fetchImpl = input.fetchImpl ?? fetch;
  await fetchImpl(`${origin}/api/cloud/prewarm?wait=false`, {
    method: 'POST',
    headers: {
      ...getElectronClientHeaders(),
      accept: 'application/json',
      authorization: `Bearer ${input.accessToken}`,
    },
    signal: AbortSignal.timeout(10_000),
  }).catch(() => {});
}

export async function redeemCloudInviteCode(input: {
  accessToken: string;
  code: string;
  baseUrl?: string;
  fetchImpl?: typeof fetch;
}): Promise<{ ok: true } | { ok: false; code?: string; error: string }> {
  const cleaned = input.code.trim();
  if (!cleaned) {
    return { ok: false, code: 'invalid_invite_code', error: 'Enter an invite code' };
  }
  const origin = resolveBaseUrl(input.baseUrl);
  const fetchImpl = input.fetchImpl ?? fetch;
  const res = await fetchImpl(`${origin}/api/cloud/access/redeem`, {
    method: 'POST',
    headers: {
      ...getElectronClientHeaders(),
      'content-type': 'application/json',
      accept: 'application/json',
      authorization: `Bearer ${input.accessToken}`,
    },
    body: JSON.stringify({ code: cleaned }),
    signal: AbortSignal.timeout(15_000),
  });
  const body = (await res.json().catch(() => null)) as {
    ok?: boolean;
    error?: { code?: string; message?: string };
  } | null;
  if (!res.ok || !body?.ok) {
    return {
      ok: false,
      code: body?.error?.code,
      error: body?.error?.message || `Failed to redeem invite code (HTTP ${res.status})`,
    };
  }
  return { ok: true };
}

export async function submitCloudWaitlist(input: {
  accessToken: string;
  note?: string;
  baseUrl?: string;
  fetchImpl?: typeof fetch;
}): Promise<{ ok: true } | { ok: false; error: string }> {
  const origin = resolveBaseUrl(input.baseUrl);
  const fetchImpl = input.fetchImpl ?? fetch;
  const res = await fetchImpl(`${origin}/api/cloud/access/waitlist`, {
    method: 'POST',
    headers: {
      ...getElectronClientHeaders(),
      'content-type': 'application/json',
      accept: 'application/json',
      authorization: `Bearer ${input.accessToken}`,
    },
    body: JSON.stringify({ ...(input.note?.trim() ? { note: input.note.trim() } : {}) }),
    signal: AbortSignal.timeout(15_000),
  });
  const body = (await res.json().catch(() => null)) as {
    ok?: boolean;
    error?: { message?: string };
  } | null;
  if (!res.ok || !body?.ok) {
    return {
      ok: false,
      error: body?.error?.message || `Failed to join waitlist (HTTP ${res.status})`,
    };
  }
  return { ok: true };
}
