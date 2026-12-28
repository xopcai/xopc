import { create } from 'zustand';
import { getWebClientMetadataHeaders } from '@/lib/client-metadata';
import {
  enableRuntimeCloudMode,
  fetchCloudAuthProviders,
  fetchCloudBootstrap,
  isCloudModeEnabled,
  triggerCloudPrewarm,
  type CloudBootstrapResponse,
} from '@/lib/cloud-mode';

const CLOUD_EDGE_ERROR_CODES = new Set([
  'unauthorized',
  'instance_waking',
  'cell_quiescing',
  'insufficient_credits',
  'invite_required',
  'access_revoked',
]);

export type BrowserSession = {
  conversationId: string;
  tunnel?: boolean;
  cloud?: boolean;
  realtimeCursors: Record<'gateway' | 'sessions' | 'resources:automations', number>;
};

export function expectedDevGatewayId(): string | undefined {
  const configured =
    typeof __XOPC_DEV_EXPECTED_GATEWAY_ID__ === 'string'
      ? __XOPC_DEV_EXPECTED_GATEWAY_ID__.trim()
      : '';
  return configured || undefined;
}

export function extractGatewayIdFromSession(conversationId: string | undefined): string | undefined {
  if (!conversationId) return undefined;
  const separator = conversationId.indexOf(':');
  return separator > 0 ? conversationId.slice(0, separator) : undefined;
}

export function checkExpectedDevGatewayIdentity(actualGatewayId: string | undefined): string | null {
  const expected = expectedDevGatewayId();
  if (!expected) return null;
  if (!actualGatewayId || actualGatewayId !== expected) {
    return `Connected Gateway (${actualGatewayId ?? 'unknown'}) does not match expected xopc-dev Gateway (${expected}).`;
  }
  return null;
}

export async function verifyDevGatewayIdentityChallenge(signal?: AbortSignal): Promise<string | null> {
  const expected = expectedDevGatewayId();
  if (!expected) return null;
  const nonceBytes = new Uint8Array(24);
  crypto.getRandomValues(nonceBytes);
  const nonce = btoa(String.fromCharCode(...nonceBytes))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
  let response: Response;
  try {
    response = await fetch('/api/gateway-identity/challenge', {
      method: 'POST',
      headers: { ...getWebClientMetadataHeaders(), 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      redirect: 'error',
      body: JSON.stringify({ nonce }),
      signal: signal ?? AbortSignal.timeout(4_000),
    });
  } catch {
    // Dev Gateway is unreachable; let the standard unreachable/retry flow handle it.
    return null;
  }
  if (response.status >= 500) {
    // Vite dev proxy returns 500/502/503/504 when the local dev Gateway is stopped.
    return null;
  }
  if (!response.ok) {
    return `Dev Gateway identity challenge failed (HTTP ${response.status}).`;
  }
  const body = (await response.json().catch(() => null)) as { signedPayload?: unknown } | null;
  if (typeof body?.signedPayload !== 'string') {
    return 'Dev Gateway identity challenge returned an invalid payload.';
  }
  try {
    const base64 = body.signedPayload.replace(/-/g, '+').replace(/_/g, '/');
    const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4);
    const parsed = JSON.parse(atob(padded)) as {
      purpose?: unknown;
      nonce?: unknown;
      gatewayId?: unknown;
      expiresAt?: unknown;
    };
    if (
      parsed.purpose !== 'gateway-route-v1'
      || parsed.nonce !== nonce
      || typeof parsed.gatewayId !== 'string'
      || typeof parsed.expiresAt !== 'number'
      || parsed.expiresAt <= Date.now()
    ) {
      return 'Dev Gateway identity challenge claims are invalid or expired.';
    }
    return checkExpectedDevGatewayIdentity(parsed.gatewayId);
  } catch {
    return 'Dev Gateway identity challenge payload could not be decoded.';
  }
}

export type GatewayState = {
  realtimeCursors?: BrowserSession['realtimeCursors'];
  baseUrl: string;
  /** Public cache namespace; never an authentication credential. */
  conversationId: string | undefined;
  tokenDialogOpen: boolean;
  tokenExpired: boolean;
  gatewayIdentityError: string | null;
  tunnelBrowser: boolean;
  credentialModeKnown: boolean;
  cloudMode: boolean;
  cloudBootstrap: CloudBootstrapResponse | null;
  cloudWaking: boolean;
  cloudWakeRetryAfterMs: number | null;
  cloudInsufficientCredits: boolean;
  setBrowserSession: (conversationId: string, realtimeCursors?: BrowserSession['realtimeCursors']) => void;
  setGatewayIdentityError: (message: string | null) => void;
  setCloudWaking: (waking: boolean, retryAfterMs?: number | null) => void;
  setCloudInsufficientCredits: (insufficient: boolean) => void;
  refreshCloudBootstrap: () => Promise<CloudBootstrapResponse | null>;
  clearBrowserSession: () => void;
  openTokenDialog: () => void;
  closeTokenDialog: () => void;
  onUnauthorized: () => void;
};
export const useGatewayStore = create<GatewayState>((set) => ({
  baseUrl: typeof window !== 'undefined' ? window.location.origin : '',
  conversationId: undefined,
  tokenDialogOpen: false,
  tokenExpired: false,
  gatewayIdentityError: null,
  tunnelBrowser: false,
  credentialModeKnown: false,
  cloudMode: isCloudModeEnabled(),
  cloudBootstrap: null,
  cloudWaking: false,
  cloudWakeRetryAfterMs: null,
  cloudInsufficientCredits: false,
  setBrowserSession: (conversationId, realtimeCursors) => {
    const mismatch = checkExpectedDevGatewayIdentity(extractGatewayIdFromSession(conversationId));
    if (mismatch) {
      set({
        conversationId: undefined,
        realtimeCursors: undefined,
        tokenDialogOpen: false,
        gatewayIdentityError: mismatch,
      });
      return;
    }
    set({
      conversationId,
      realtimeCursors,
      tokenDialogOpen: false,
      tokenExpired: false,
      gatewayIdentityError: null,
    });
    window.dispatchEvent(new CustomEvent('gateway-authenticated'));
  },
  setGatewayIdentityError: (message) =>
    set({
      gatewayIdentityError: message,
      ...(message ? { conversationId: undefined, realtimeCursors: undefined } : {}),
    }),
  setCloudWaking: (waking, retryAfterMs = null) =>
    set({ cloudWaking: waking, cloudWakeRetryAfterMs: waking ? retryAfterMs : null }),
  setCloudInsufficientCredits: (insufficient) =>
    set({ cloudInsufficientCredits: insufficient }),
  refreshCloudBootstrap: async () => {
    if (!isCloudModeEnabled()) return null;
    try {
      const response = await fetchCloudBootstrap();
      if (!response.ok) return null;
      const bootstrap = (await response.json()) as CloudBootstrapResponse;
      if (bootstrap.access && !bootstrap.access.allowed) {
        set({
          cloudBootstrap: bootstrap,
          conversationId: undefined,
          realtimeCursors: undefined,
          cloudWaking: false,
          cloudWakeRetryAfterMs: null,
        });
        return bootstrap;
      }
      const available = BigInt(bootstrap.credits.availableCreditMicro || '0');
      const minWake = BigInt(bootstrap.credits.minWakeCreditMicro || '0');
      const prevState = useGatewayStore.getState();
      const hadInsufficient = prevState.cloudInsufficientCredits;
      const recovered = hadInsufficient && available >= minWake;
      set({
        cloudBootstrap: bootstrap,
        ...(recovered ? { cloudInsufficientCredits: false } : {}),
      });
      if (!prevState.conversationId) {
        useGatewayStore.getState().setBrowserSession(bootstrap.cell.endpointId);
        if (bootstrap.cell.wakeRequired) {
          void triggerCloudPrewarm(false);
        }
      } else if (recovered) {
        if (bootstrap.cell.wakeRequired) {
          void triggerCloudPrewarm(false);
        }
        window.dispatchEvent(new CustomEvent('gateway-authenticated'));
      }
      return bootstrap;
    } catch {
      return null;
    }
  },
  clearBrowserSession: () => {
    if (isCloudModeEnabled()) {
      void fetch('/api/auth/sign-out', {
        method: 'POST',
        credentials: 'same-origin',
        redirect: 'error',
        headers: { ...getWebClientMetadataHeaders(), 'Content-Type': 'application/json' },
        body: '{}',
        signal: AbortSignal.timeout(8_000),
      }).catch(() => {});
      set({
        conversationId: undefined,
        realtimeCursors: undefined,
        cloudBootstrap: null,
        cloudWaking: false,
        cloudWakeRetryAfterMs: null,
        cloudInsufficientCredits: false,
      });
      return;
    }
    void fetch('/api/browser-session', { method: 'DELETE', credentials: 'same-origin', redirect: 'error', headers: getWebClientMetadataHeaders(), signal: AbortSignal.timeout(8_000) }).catch(() => {});
    set({ conversationId: undefined, realtimeCursors: undefined });
  },
  openTokenDialog: () => set({ tokenDialogOpen: true }),
  closeTokenDialog: () => set({ tokenDialogOpen: false }),
  onUnauthorized: () => {
    set((state) => ({
      conversationId: undefined,
      realtimeCursors: undefined,
      tokenDialogOpen: false,
      tokenExpired: state.tokenExpired || Boolean(state.conversationId),
      cloudBootstrap: null,
      cloudWaking: false,
      cloudWakeRetryAfterMs: null,
      cloudInsufficientCredits: false,
    }));
    window.dispatchEvent(new CustomEvent('gateway-auth-expired'));
  },
}));

export async function establishBrowserSession(credential: string): Promise<Response> {
  const { tunnelBrowser, credentialModeKnown } = useGatewayStore.getState();
  if (!credentialModeKnown) return new Response(null, { status: 503 });
  if (tunnelBrowser) {
    if (!/^xopc_web_[A-Za-z0-9_-]{43}$/.test(credential)) return new Response(null, { status: 401 });
    return fetch('/api/browser-session/tunnel', {
      method: 'POST', credentials: 'same-origin', redirect: 'error', signal: AbortSignal.timeout(8_000),
      headers: { ...getWebClientMetadataHeaders(), 'Content-Type': 'application/json' }, body: JSON.stringify({ code: credential }),
    });
  }
  return fetch('/api/browser-session', { method: 'POST', credentials: 'same-origin', redirect: 'error', signal: AbortSignal.timeout(8_000), headers: { ...getWebClientMetadataHeaders(), Authorization: `Bearer ${credential}` } });
}

export async function initGatewayFromWindow(): Promise<void> {
  if (isCloudModeEnabled()) {
    useGatewayStore.setState({ cloudMode: true, tunnelBrowser: false });
    try {
      const response = await fetchCloudBootstrap();
      if (response.ok) {
        const bootstrap = (await response.json()) as CloudBootstrapResponse;
        if (bootstrap.access && !bootstrap.access.allowed) {
          useGatewayStore.setState({
            cloudMode: true,
            cloudBootstrap: bootstrap,
            conversationId: undefined,
            realtimeCursors: undefined,
            credentialModeKnown: true,
            cloudWaking: false,
            cloudWakeRetryAfterMs: null,
          });
          return;
        }
        useGatewayStore.setState({
          cloudMode: true,
          cloudBootstrap: bootstrap,
          credentialModeKnown: true,
          cloudWaking: false,
          cloudWakeRetryAfterMs: null,
        });
        useGatewayStore.getState().setBrowserSession(bootstrap.cell.endpointId);
        if (bootstrap.cell.wakeRequired) {
          void triggerCloudPrewarm(false);
        }
        return;
      }
      if (response.status === 401) {
        useGatewayStore.setState({
          cloudMode: true,
          cloudBootstrap: null,
          conversationId: undefined,
          realtimeCursors: undefined,
          credentialModeKnown: true,
          cloudWaking: false,
        });
      }
    } catch {
      /* Keep bootstrap retryable if cloud-edge is briefly unreachable. */
    }
    return;
  }

  try {
    const identityMismatch = await verifyDevGatewayIdentityChallenge();
    if (identityMismatch) {
      useGatewayStore.getState().setGatewayIdentityError(identityMismatch);
      return;
    }
    useGatewayStore.getState().setGatewayIdentityError(null);
    const response = await fetch('/api/browser-session', { credentials: 'same-origin', redirect: 'error', headers: getWebClientMetadataHeaders(), signal: AbortSignal.timeout(8_000) });
    if (response.ok) {
      const body = await response.json() as BrowserSession;
      if (body.cloud === true) {
        enableRuntimeCloudMode();
        await initGatewayFromWindow();
        return;
      }
      useGatewayStore.setState({ tunnelBrowser: body.tunnel === true, credentialModeKnown: true });
      if (body.conversationId) { useGatewayStore.getState().setBrowserSession(body.conversationId, body.realtimeCursors); }
      return;
    }
    const body = await response.json().catch(() => null) as {
      ok?: boolean;
      code?: string;
      error?: { code?: string };
    } | null;
    if (
      body?.ok === false
      && typeof body.error?.code === 'string'
      && CLOUD_EDGE_ERROR_CODES.has(body.error.code)
    ) {
      const providers = await fetchCloudAuthProviders();
      if (providers?.ok) {
        enableRuntimeCloudMode();
        await initGatewayFromWindow();
        return;
      }
    }
    if (response.status !== 401) return;
    if (body?.code === 'browser_pairing_required') {
      useGatewayStore.setState({ tunnelBrowser: true, credentialModeKnown: true });
      return;
    }
    if (body?.code !== 'missing_credential' && body?.code !== 'browser_session_expired' && body?.code !== 'invalid_credential') return;
    useGatewayStore.setState({ tunnelBrowser: false, credentialModeKnown: true });
    const getCredential = window.electronAPI?.gateway?.getCredential;
    const credential = typeof getCredential === 'function' ? await getCredential() : undefined;
    if (!credential) return;
    const exchanged = await establishBrowserSession(credential);
    if (!exchanged.ok) return;
    const session = await exchanged.json() as BrowserSession;
    if (session.conversationId) useGatewayStore.getState().setBrowserSession(session.conversationId, session.realtimeCursors);
  } catch { /* Keep bootstrap retryable when the local Gateway is still starting. */ }
}
