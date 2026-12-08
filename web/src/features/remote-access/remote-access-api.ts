import { apiFetch } from '@/lib/fetch';

export type P2pLinkPeerPathKind = 'direct_lan' | 'direct_ipv6' | 'direct_ipv4' | 'relay' | 'unknown';

export type P2pLinkPeerPathEntry = {
  kind: P2pLinkPeerPathKind;
  selected: boolean;
  remote_addr: string;
  rtt_ms: number;
};

export type P2pLinkPeerPathSnapshot = {
  remote_endpoint_id: string;
  selected_kind: P2pLinkPeerPathKind;
  selected_remote_addr: string | null;
  rtt_ms: number | null;
  paths: P2pLinkPeerPathEntry[];
  deviceId?: string | null;
  displayName?: string | null;
  platform?: string | null;
};

export type P2pLinkPairedPeer = {
  deviceId: string;
  endpointId: string;
  boundAt: string;
  displayName: string | null;
  platform: string | null;
  active: boolean;
};

export type P2pLinkStatusResponse = {
  enabled: boolean;
  state: 'stopped' | 'starting' | 'running' | 'reconnecting' | 'error';
  endpointId: string | null;
  relayUrls: string[];
  discoveryUrl: string | null;
  disableRelays: boolean;
  pid: number | null;
  startedAt: string | null;
  uptimeSecs?: number | null;
  relayConnected?: boolean | null;
  lastError: string | null;
  allowedPeerCount: number;
  activePeers: P2pLinkPeerPathSnapshot[];
  pairedPeers?: P2pLinkPairedPeer[];
  binaryAvailable: boolean;
  config: {
    autoStart: boolean;
    relayUrls: string[];
    discoveryUrl: string;
    disableRelays: boolean;
  };
};

export type ExposureStatusResponse = {
  bindMode: string;
  tailscale: {
    mode: 'off' | 'serve' | 'funnel';
    active: boolean;
    hostname: string | null;
    resetOnExit: boolean;
    cliAvailable?: boolean;
    platform?: string;
    connectionState?: 'missing' | 'needs-login' | 'stopped' | 'connected' | 'unavailable';
  };
  tunnel: Record<string, unknown>;
  p2pLink?: P2pLinkStatusResponse;
  conflicts: Array<{ code: string; message: string }>;
};

export async function fetchExposureStatus(): Promise<ExposureStatusResponse> {
  const res = await apiFetch('/api/exposure/status');
  if (!res.ok) {
    throw new Error(`Failed to load exposure status (${res.status})`);
  }
  return (await res.json()) as ExposureStatusResponse;
}

export async function startTailscaleExposure(mode: 'serve' | 'funnel' = 'serve'): Promise<ExposureStatusResponse> {
  const res = await apiFetch('/api/exposure/tailscale/start', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ mode }),
  });
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { error?: string; code?: string; setupUrl?: string };
    if (body.code === 'tailscale_serve_setup_required' && body.setupUrl) {
      const url = new URL(body.setupUrl);
      if (url.origin === 'https://login.tailscale.com' && url.pathname === '/f/serve') {
        throw new TailscaleServeSetupRequiredError(url.href);
      }
    }
    throw new Error(body.error ?? `Start failed (${res.status})`);
  }
  return (await res.json()) as ExposureStatusResponse;
}

export class TailscaleServeSetupRequiredError extends Error {
  constructor(readonly setupUrl: string) {
    super('Tailscale Serve setup required');
    this.name = 'TailscaleServeSetupRequiredError';
  }
}

export async function stopTailscaleExposure(): Promise<ExposureStatusResponse> {
  const res = await apiFetch('/api/exposure/tailscale/stop', { method: 'POST' });
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(body.error ?? `Stop failed (${res.status})`);
  }
  return (await res.json()) as ExposureStatusResponse;
}

export async function fetchP2pLinkStatus(): Promise<P2pLinkStatusResponse> {
  const res = await apiFetch('/api/p2p-link/status');
  if (!res.ok) {
    throw new Error(`Failed to load P2P link status (${res.status})`);
  }
  return (await res.json()) as P2pLinkStatusResponse;
}

export async function startP2pLink(options?: {
  autoStart?: boolean;
  relayUrls?: string[];
  discoveryUrl?: string;
}): Promise<P2pLinkStatusResponse> {
  const res = await apiFetch('/api/p2p-link/start', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(options ?? {}),
  });
  const body = (await res.json().catch(() => ({}))) as { error?: string; status?: P2pLinkStatusResponse };
  if (!res.ok || !body.status) {
    throw new Error(body.error ?? `Failed to start P2P link (${res.status})`);
  }
  return body.status;
}

export async function stopP2pLink(): Promise<P2pLinkStatusResponse> {
  const res = await apiFetch('/api/p2p-link/stop', { method: 'POST' });
  const body = (await res.json().catch(() => ({}))) as { error?: string; status?: P2pLinkStatusResponse };
  if (!res.ok || !body.status) {
    throw new Error(body.error ?? `Failed to stop P2P link (${res.status})`);
  }
  return body.status;
}

export async function triggerP2pLinkNetworkRefresh(): Promise<void> {
  const res = await apiFetch('/api/p2p-link/network-changed', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ reason: 'web-ui-refresh' }),
  });
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(body.error ?? `Failed to re-probe P2P network (${res.status})`);
  }
}

export async function revokeP2pLinkPeer(deviceId: string): Promise<{
  ok: true;
  deviceId: string;
  revoked: boolean;
  status: P2pLinkStatusResponse;
}> {
  const res = await apiFetch(`/api/p2p-link/peers/${encodeURIComponent(deviceId)}/revoke`, {
    method: 'POST',
  });
  const body = (await res.json().catch(() => ({}))) as {
    ok?: boolean;
    deviceId?: string;
    revoked?: boolean;
    status?: P2pLinkStatusResponse;
    error?: string;
  };
  if (!res.ok || !body.status) {
    throw new Error(body.error ?? `Failed to revoke P2P peer (${res.status})`);
  }
  return {
    ok: true,
    deviceId: body.deviceId ?? deviceId,
    revoked: body.revoked === true,
    status: body.status,
  };
}
