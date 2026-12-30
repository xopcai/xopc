import { getWebClientMetadataHeaders } from '@/lib/client-metadata';

export type CloudCellLifecycle = 'online' | 'wakeable' | 'waking' | 'hibernating';

export type CloudSocialProvider = 'google' | 'github' | 'apple' | 'oidc';

export type CloudAccessMode = 'invite_only' | 'open';

export interface CloudBootstrapAccess {
  allowed: boolean;
  mode: CloudAccessMode;
  status: 'active' | 'invite_required' | 'revoked';
  source?: string;
  waitlistStatus?: 'none' | 'pending' | 'approved' | 'rejected';
  reason?: string;
}

export interface CloudCompanionProjectSummary {
  id: string;
  label: string;
  tier: 'read_only' | 'code_edit' | 'dev_exec';
  gitBranch?: string;
  summary?: string;
  allowCodingAgent?: boolean;
}

export interface CloudCompanionDevice {
  deviceId: string;
  principalId?: string;
  kind: 'desktop' | 'browser_extension';
  displayName: string;
  platform: string;
  paused: boolean;
  screenLocked?: boolean;
  unattendedMode?: 'locked_block' | 'locked_projects_only';
  activeToolLabel?: string;
  chromeConnected: boolean;
  chromeTabsCount: number;
  projects: CloudCompanionProjectSummary[];
  capabilities: string[];
  codingAgents?: string[];
  connectedAt: number;
  lastHeartbeatAt: number;
}

export interface PairedCloudChromeDevice {
  deviceId: string;
  displayName: string;
  kind: 'desktop' | 'browser_extension';
  createdAt: number;
  lastSeenAt: number;
}

export interface CloudCompanionDevicesResponse {
  ok: true;
  workspaceId: string;
  cellLifecycle: CloudCellLifecycle | string;
  online: CloudCompanionDevice[];
  pairedChromeDevices: PairedCloudChromeDevice[];
  pairedDesktopDevices?: PairedCloudChromeDevice[];
}

export interface CloudBootstrapResponse {
  ok: true;
  user: {
    id: string;
    name: string | null;
    email: string | null;
  };
  tenant: {
    organizationId: string;
    workspaceId: string;
    principalId: string;
    roles: string[];
  };
  access?: CloudBootstrapAccess;
  credits: {
    availableCreditMicro: string;
    reservedCreditMicro: string;
    minWakeCreditMicro: string;
    grantedCreditMicro?: string;
    purchasedCreditMicro?: string;
    monthlyFreeCreditMicro?: string;
    expiring?: Array<{ id: string; creditMicro: string; expiresAt: number }>;
    isPaid?: boolean;
  };
  cell: {
    endpointId: string;
    lifecycle: CloudCellLifecycle;
    activeGeneration: number;
    onlineSince: number | null;
    hibernatedAt: number | null;
    nextWakeAtMs: number | null;
    wakeRequired: boolean;
  };
  companionDevices?: CloudCompanionDevice[];
  consoleUrl: string;
}

export interface CloudAuthProvidersResponse {
  ok: true;
  emailOtp: boolean;
  passkey: boolean;
  providers: CloudSocialProvider[];
  accessMode?: CloudAccessMode;
  appUrl?: string;
  companionDevices?: CloudCompanionDevice[];
  consoleUrl: string;
}

declare global {
  interface Window {
    __XOPC_CLOUD_MODE__?: boolean;
  }
}

/**
 * Returns true when this web bundle is running against `xopc-cloud-edge` (`app.xopc.ai`)
 * rather than a local/self-hosted Gateway.
 */
export function isCloudModeEnabled(): boolean {
  if (typeof window !== 'undefined' && typeof window.__XOPC_CLOUD_MODE__ === 'boolean') {
    return window.__XOPC_CLOUD_MODE__;
  }
  if (typeof document !== 'undefined') {
    const meta = document.querySelector('meta[name="xopc-cloud-mode"]');
    if (meta?.getAttribute('content') === 'true') {
      return true;
    }
  }
  return import.meta.env.VITE_XOPC_CLOUD_MODE === 'true';
}

/**
 * Enables Cloud Mode at runtime when a static bundle built without
 * `VITE_XOPC_CLOUD_MODE=true` discovers it is being served by `xopc-cloud-edge`.
 */
export function enableRuntimeCloudMode(): void {
  if (typeof window !== 'undefined') {
    window.__XOPC_CLOUD_MODE__ = true;
  }
}

/** Micro-credits per 1 Credit, aligned with `@xopcai/gateway-contract` (`creditUnitSchema.microPerCredit`). */
const MICRO_PER_CREDIT = 10_000;

/**
 * Formats integer `creditMicro` (10,000 = 1.00 Credit) into a compact human-readable label.
 */
export function formatCloudCredits(creditMicro: string | number | null | undefined): string {
  const numeric = typeof creditMicro === 'number' ? creditMicro : Number(creditMicro ?? 0);
  if (!Number.isFinite(numeric) || numeric <= 0) return '0.00';
  const credits = numeric / MICRO_PER_CREDIT;
  return credits >= 100 ? credits.toFixed(1) : credits.toFixed(2);
}

/**
 * Builds a Console billing / top-up URL that includes a safe `returnTo` callback
 * pointing back to the current Cloud Workspace page.
 */
export function buildCloudBillingUrl(
  consoleUrl: string | null | undefined,
  path: '/models/billing' | '/models/billing?pane=topup' | '/models/billing?pane=requests' = '/models/billing',
): string {
  const base = (consoleUrl?.trim() || 'https://console.xopc.ai').replace(/\/+$/, '');
  try {
    const target = new URL(path, `${base}/`);
    if (typeof window !== 'undefined' && window.location?.href) {
      target.searchParams.set('returnTo', window.location.href);
    }
    return target.toString();
  } catch {
    return `${base}${path}`;
  }
}

export async function fetchCloudBootstrap(signal?: AbortSignal): Promise<Response> {
  return fetch('/api/cloud/bootstrap', {
    method: 'GET',
    credentials: 'same-origin',
    redirect: 'error',
    headers: getWebClientMetadataHeaders(),
    signal: signal ?? AbortSignal.timeout(8_000),
  });
}

export async function fetchCloudAuthProviders(signal?: AbortSignal): Promise<CloudAuthProvidersResponse | null> {
  try {
    const res = await fetch('/api/cloud/auth/providers', {
      method: 'GET',
      credentials: 'same-origin',
      redirect: 'error',
      headers: getWebClientMetadataHeaders(),
      signal: signal ?? AbortSignal.timeout(8_000),
    });
    if (!res.ok) return null;
    return (await res.json()) as CloudAuthProvidersResponse;
  } catch {
    return null;
  }
}

export async function redeemCloudInviteCode(code: string): Promise<{
  ok: boolean;
  errorCode?: string;
  message?: string;
}> {
  const res = await fetch('/api/cloud/access/redeem', {
    method: 'POST',
    credentials: 'same-origin',
    redirect: 'error',
    headers: { ...getWebClientMetadataHeaders(), 'Content-Type': 'application/json' },
    body: JSON.stringify({ code: code.trim() }),
    signal: AbortSignal.timeout(10_000),
  });
  const body = (await res.json().catch(() => null)) as
    | { ok?: boolean; error?: { code?: string; message?: string } }
    | null;
  if (!res.ok || !body?.ok) {
    return {
      ok: false,
      errorCode: body?.error?.code,
      message: body?.error?.message,
    };
  }
  return { ok: true };
}

export async function submitCloudWaitlist(note?: string): Promise<{
  ok: boolean;
  message?: string;
}> {
  const res = await fetch('/api/cloud/access/waitlist', {
    method: 'POST',
    credentials: 'same-origin',
    redirect: 'error',
    headers: { ...getWebClientMetadataHeaders(), 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...(note?.trim() ? { note: note.trim() } : {}) }),
    signal: AbortSignal.timeout(10_000),
  });
  const body = (await res.json().catch(() => null)) as
    | { ok?: boolean; error?: { message?: string } }
    | null;
  if (!res.ok || !body?.ok) {
    return { ok: false, message: body?.error?.message };
  }
  return { ok: true };
}

export type CloudEmailEntryResult =
  | {
      ok: true;
      action: 'otp_sent';
      email: string;
      inviteValidated?: boolean;
      code?: string;
    }
  | {
      ok: true;
      action: 'waitlist_eligible' | 'waitlist_pending' | 'waitlist_rejected';
      email: string;
    }
  | {
      ok: true;
      action: 'revoked';
      email: string;
      reason?: string;
    }
  | {
      ok: false;
      status: number;
      errorCode?: string;
      message?: string;
    };

export async function requestCloudEmailEntry(
  email: string,
  inviteCode?: string,
): Promise<CloudEmailEntryResult> {
  const trimmedEmail = email.trim();
  const trimmedCode = inviteCode?.trim();
  const res = await fetch('/api/cloud/auth/email-entry', {
    method: 'POST',
    credentials: 'same-origin',
    redirect: 'error',
    headers: { ...getWebClientMetadataHeaders(), 'Content-Type': 'application/json' },
    body: JSON.stringify({
      email: trimmedEmail,
      ...(trimmedCode ? { inviteCode: trimmedCode } : {}),
    }),
    signal: AbortSignal.timeout(12_000),
  });
  const body = (await res.json().catch(() => null)) as
    | {
        ok?: boolean;
        action?: 'otp_sent' | 'waitlist_eligible' | 'waitlist_pending' | 'waitlist_rejected' | 'revoked';
        email?: string;
        inviteValidated?: boolean;
        code?: string;
        reason?: string;
        error?: { code?: string; message?: string };
      }
    | null;
  if (!res.ok || !body?.ok || !body.action) {
    return {
      ok: false,
      status: res.status,
      errorCode: body?.error?.code,
      message: body?.error?.message,
    };
  }
  if (body.action === 'otp_sent') {
    return {
      ok: true,
      action: 'otp_sent',
      email: body.email ?? trimmedEmail,
      ...(body.inviteValidated ? { inviteValidated: true } : {}),
      ...(body.code ? { code: body.code } : {}),
    };
  }
  if (body.action === 'revoked') {
    return {
      ok: true,
      action: 'revoked',
      email: body.email ?? trimmedEmail,
      ...(body.reason ? { reason: body.reason } : {}),
    };
  }
  return {
    ok: true,
    action: body.action,
    email: body.email ?? trimmedEmail,
  };
}

export async function submitPublicCloudWaitlist(
  email: string,
  note?: string,
): Promise<{
  ok: boolean;
  status?: 'allowed' | 'pending' | 'approved' | 'rejected';
  errorCode?: string;
  message?: string;
}> {
  const res = await fetch('/api/cloud/access/waitlist/public', {
    method: 'POST',
    credentials: 'same-origin',
    redirect: 'error',
    headers: { ...getWebClientMetadataHeaders(), 'Content-Type': 'application/json' },
    body: JSON.stringify({
      email: email.trim(),
      ...(note?.trim() ? { note: note.trim() } : {}),
    }),
    signal: AbortSignal.timeout(10_000),
  });
  const body = (await res.json().catch(() => null)) as
    | {
        ok?: boolean;
        status?: 'allowed' | 'pending' | 'approved' | 'rejected';
        error?: { code?: string; message?: string };
      }
    | null;
  if (!res.ok || !body?.ok) {
    return {
      ok: false,
      errorCode: body?.error?.code,
      message: body?.error?.message,
    };
  }
  return { ok: true, status: body.status };
}

let prewarmInFlight: Promise<void> | null = null;

/**
 * Fires a silent, non-blocking prewarm request so the user's Hosted Cell wakes up
 * while they are typing their first prompt.
 */
export function triggerCloudPrewarm(wait = false): Promise<void> {
  if (!isCloudModeEnabled()) return Promise.resolve();
  if (prewarmInFlight) return prewarmInFlight;
  const query = wait ? '' : '?wait=false';
  prewarmInFlight = fetch(`/api/cloud/prewarm${query}`, {
    method: 'POST',
    credentials: 'same-origin',
    redirect: 'error',
    headers: getWebClientMetadataHeaders(),
    signal: AbortSignal.timeout(wait ? 20_000 : 8_000),
  })
    .then(() => undefined)
    .catch(() => undefined)
    .finally(() => {
      prewarmInFlight = null;
    });
  return prewarmInFlight;
}

export async function fetchCloudCompanionDevices(
  signal?: AbortSignal,
): Promise<CloudCompanionDevicesResponse | null> {
  try {
    const res = await fetch('/api/cloud/companion/devices', {
      method: 'GET',
      credentials: 'same-origin',
      redirect: 'error',
      headers: getWebClientMetadataHeaders(),
      signal: signal ?? AbortSignal.timeout(8_000),
    });
    if (!res.ok) return null;
    return (await res.json()) as CloudCompanionDevicesResponse;
  } catch {
    return null;
  }
}

export async function issueCloudChromePairingToken(label?: string): Promise<{
  ok: boolean;
  pairingCode?: string;
  expiresAt?: number;
  message?: string;
}> {
  const res = await fetch('/api/cloud/companion/chrome/pairing-token', {
    method: 'POST',
    credentials: 'same-origin',
    redirect: 'error',
    headers: { ...getWebClientMetadataHeaders(), 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...(label?.trim() ? { label: label.trim() } : {}) }),
    signal: AbortSignal.timeout(10_000),
  });
  const body = (await res.json().catch(() => null)) as
    | { ok?: boolean; pairingCode?: string; expiresAt?: number; error?: { message?: string } }
    | null;
  if (!res.ok || !body?.ok || !body.pairingCode) {
    return { ok: false, message: body?.error?.message };
  }
  return { ok: true, pairingCode: body.pairingCode, expiresAt: body.expiresAt };
}

export async function revokePairedCloudChromeDevice(deviceId: string): Promise<boolean> {
  const res = await fetch(`/api/cloud/companion/chrome/devices/${encodeURIComponent(deviceId)}`, {
    method: 'DELETE',
    credentials: 'same-origin',
    redirect: 'error',
    headers: getWebClientMetadataHeaders(),
    signal: AbortSignal.timeout(10_000),
  });
  return res.ok;
}

export async function setCloudCompanionPaused(deviceId: string, paused: boolean): Promise<boolean> {
  const res = await fetch(`/api/cloud/companion/devices/${encodeURIComponent(deviceId)}/pause`, {
    method: 'POST',
    credentials: 'same-origin',
    redirect: 'error',
    headers: { ...getWebClientMetadataHeaders(), 'Content-Type': 'application/json' },
    body: JSON.stringify({ paused }),
    signal: AbortSignal.timeout(10_000),
  });
  return res.ok;
}
