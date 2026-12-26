export type CloudCellLifecycle = 'online' | 'wakeable' | 'waking' | 'hibernating';

export type CloudSocialProvider = 'google' | 'github' | 'apple' | 'oidc';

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
  consoleUrl: string;
}

export interface CloudAuthProvidersResponse {
  ok: true;
  emailOtp: boolean;
  passkey: boolean;
  providers: CloudSocialProvider[];
  appUrl?: string;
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
  return import.meta.env.VITE_XOPC_CLOUD_MODE === 'true';
}

/**
 * Formats integer `creditMicro` (1,000,000 = 1.00 Credit) into a compact human-readable label.
 */
export function formatCloudCredits(creditMicro: string | number | null | undefined): string {
  const numeric = typeof creditMicro === 'number' ? creditMicro : Number(creditMicro ?? 0);
  if (!Number.isFinite(numeric) || numeric <= 0) return '0.00';
  const credits = numeric / 1_000_000;
  return credits >= 100 ? credits.toFixed(1) : credits.toFixed(2);
}

/**
 * Builds a Console billing / top-up URL that includes a safe `returnTo` callback
 * pointing back to the current Cloud Workspace page.
 */
export function buildCloudBillingUrl(
  consoleUrl: string | null | undefined,
  path: '/models/billing' | '/models/credits/purchase' = '/models/billing',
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
    signal: signal ?? AbortSignal.timeout(8_000),
  });
}

export async function fetchCloudAuthProviders(signal?: AbortSignal): Promise<CloudAuthProvidersResponse | null> {
  try {
    const res = await fetch('/api/cloud/auth/providers', {
      method: 'GET',
      credentials: 'same-origin',
      redirect: 'error',
      signal: signal ?? AbortSignal.timeout(8_000),
    });
    if (!res.ok) return null;
    return (await res.json()) as CloudAuthProvidersResponse;
  } catch {
    return null;
  }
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
    signal: AbortSignal.timeout(wait ? 20_000 : 8_000),
  })
    .then(() => undefined)
    .catch(() => undefined)
    .finally(() => {
      prewarmInFlight = null;
    });
  return prewarmInFlight;
}
