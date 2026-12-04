import { create } from 'zustand';

export type GatewayState = {
  baseUrl: string;
  /** Public cache namespace; never an authentication credential. */
  conversationId: string | undefined;
  tokenDialogOpen: boolean;
  tokenExpired: boolean;
  tunnelBrowser: boolean;
  credentialModeKnown: boolean;
  setBrowserSession: (conversationId: string) => void;
  clearBrowserSession: () => void;
  openTokenDialog: () => void;
  closeTokenDialog: () => void;
  onUnauthorized: () => void;
};
export const useGatewayStore = create<GatewayState>((set) => ({
  baseUrl: typeof window !== 'undefined' ? window.location.origin : '',
  conversationId: undefined, tokenDialogOpen: false, tokenExpired: false, tunnelBrowser: false, credentialModeKnown: false,
  setBrowserSession: (conversationId) => {
    set({ conversationId, tokenDialogOpen: false, tokenExpired: false });
    window.dispatchEvent(new CustomEvent('gateway-authenticated'));
  },
  clearBrowserSession: () => {
    void fetch('/api/browser-session', { method: 'DELETE', credentials: 'same-origin', redirect: 'error', signal: AbortSignal.timeout(8_000) }).catch(() => {});
    set({ conversationId: undefined });
  },
  openTokenDialog: () => set({ tokenDialogOpen: true }),
  closeTokenDialog: () => set({ tokenDialogOpen: false }),
  onUnauthorized: () => {
    set({ conversationId: undefined, tokenDialogOpen: false, tokenExpired: true });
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
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: credential }),
    });
  }
  return fetch('/api/browser-session', { method: 'POST', credentials: 'same-origin', redirect: 'error', signal: AbortSignal.timeout(8_000), headers: { Authorization: `Bearer ${credential}` } });
}

export async function initGatewayFromWindow(): Promise<void> {
  try {
    const response = await fetch('/api/browser-session', { credentials: 'same-origin', redirect: 'error', signal: AbortSignal.timeout(8_000) });
    if (response.ok) {
      const body = await response.json() as { conversationId?: string; tunnel?: boolean };
      useGatewayStore.setState({ tunnelBrowser: body.tunnel === true, credentialModeKnown: true });
      if (body.conversationId) { useGatewayStore.getState().setBrowserSession(body.conversationId); return; }
    }
    if (response.status !== 401) return;
    const body = await response.json().catch(() => null) as { code?: string } | null;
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
    const session = await exchanged.json() as { conversationId?: string };
    if (session.conversationId) useGatewayStore.getState().setBrowserSession(session.conversationId);
  } catch { /* Keep bootstrap retryable when the local Gateway is still starting. */ }
}
