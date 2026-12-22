import { networkInterfaces } from 'node:os';

import { powerMonitor } from 'electron';

import {
  mapTunnelTrayStatus,
  pollIntervalForTunnelTrayStatus,
  type TunnelTrayStatus,
} from './tunnel-tray-status.js';
import { updateTrayTunnelStatus } from './tray.js';

const RESUME_SETTLE_DELAY_MS = 4_000;
const RECONNECT_REQUEST_TIMEOUT_MS = 10_000;
const NETWORK_SIGNATURE_POLL_MS = 10_000;

let embeddedGatewayPort: number | null = null;
let embeddedGatewayToken: string | null = null;
let tunnelPollTimer: ReturnType<typeof setInterval> | null = null;
let networkWatchTimer: ReturnType<typeof setInterval> | null = null;
let resumeSettleTimer: ReturnType<typeof setTimeout> | null = null;
let lastTunnelTrayStatus: TunnelTrayStatus | null = null;
let lastNetworkSignature: string | null = null;
let tunnelPollIntervalMs = 30_000;
let powerMonitorRegistered = false;
let reconnectInFlight: Promise<void> | null = null;
let p2pNetworkNotifyInFlight: Promise<void> | null = null;

export function setEmbeddedGatewayCredentials(port: number, token: string): void {
  embeddedGatewayPort = port;
  embeddedGatewayToken = token;
}

function authHeaders(): Record<string, string> {
  return embeddedGatewayToken
    ? { Authorization: `Bearer ${embeddedGatewayToken}` }
    : {};
}

export function getActiveNetworkSignature(): string {
  const interfaces = networkInterfaces();
  const entries: string[] = [];
  for (const [name, list] of Object.entries(interfaces)) {
    if (!list) continue;
    for (const info of list) {
      if (info.internal) continue;
      if (info.family !== 'IPv4' && info.family !== 'IPv6') continue;
      // Ignore link-local IPv6 addresses that churn without affecting internet routing.
      if (info.family === 'IPv6' && info.address.toLowerCase().startsWith('fe80:')) continue;
      entries.push(`${name}:${info.address}`);
    }
  }
  entries.sort();
  return entries.join('|');
}

type TunnelStatusPayload = {
  enabled: boolean;
  state?: string;
  lastError?: string | null;
  consentRequired?: boolean;
  canAutoStart?: boolean;
  config?: { autoStart?: boolean };
};

async function fetchTunnelStatus(): Promise<TunnelStatusPayload | null> {
  if (!embeddedGatewayPort || !embeddedGatewayToken) return null;
  try {
    const res = await fetch(`http://127.0.0.1:${embeddedGatewayPort}/api/tunnel/status`, {
      headers: authHeaders(),
      signal: AbortSignal.timeout(RECONNECT_REQUEST_TIMEOUT_MS),
    });
    if (!res.ok) return null;
    return (await res.json()) as TunnelStatusPayload;
  } catch {
    return null;
  }
}

function isTunnelAlreadyActive(status: TunnelStatusPayload): boolean {
  const state = status.state;
  return (
    state === 'connected' ||
    state === 'connecting' ||
    state === 'reconnecting' ||
    status.enabled
  );
}

function canAutoRecoverFromStatus(status: TunnelStatusPayload): boolean {
  return Boolean(
    status.config?.autoStart &&
      !status.consentRequired &&
      status.canAutoStart &&
      status.lastError !== 'TUNNEL_AUTH_REVOKED',
  );
}

export async function notifyP2pLinkNetworkChanged(reason: string): Promise<void> {
  if (!embeddedGatewayPort || !embeddedGatewayToken) return;
  if (p2pNetworkNotifyInFlight) return p2pNetworkNotifyInFlight;

  const task = (async () => {
    try {
      await fetch(`http://127.0.0.1:${embeddedGatewayPort}/api/p2p-link/network-changed`, {
        method: 'POST',
        headers: { ...authHeaders(), 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason }),
        signal: AbortSignal.timeout(RECONNECT_REQUEST_TIMEOUT_MS),
      });
    } catch {
      /* p2p-link may be stopped or gateway still waking */
    }
  })().finally(() => {
    if (p2pNetworkNotifyInFlight === task) p2pNetworkNotifyInFlight = null;
  });

  p2pNetworkNotifyInFlight = task;
  return task;
}

export async function triggerTunnelReconnect(reason: string): Promise<void> {
  if (!embeddedGatewayPort || !embeddedGatewayToken) return;
  if (reconnectInFlight) return reconnectInFlight;

  const task = (async () => {
    try {
      await fetch(`http://127.0.0.1:${embeddedGatewayPort}/api/tunnel/reconnect`, {
        method: 'POST',
        headers: { ...authHeaders(), 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason }),
        signal: AbortSignal.timeout(RECONNECT_REQUEST_TIMEOUT_MS),
      });
    } catch {
      /* gateway may still be waking or restarting; subsequent poll/backoff will recover */
    }
  })().finally(() => {
    if (reconnectInFlight === task) reconnectInFlight = null;
  });

  reconnectInFlight = task;
  return task;
}

export async function maybeAutoStartTunnel(): Promise<void> {
  if (process.env.XOPC_DISABLE_AUTO_TUNNEL === '1' || process.env.XOPC_DISABLE_AUTO_TUNNEL === 'true') {
    return;
  }
  const status = await fetchTunnelStatus();
  if (!status?.config?.autoStart) return;
  if (status.consentRequired) return;
  if (!status.canAutoStart) return;
  if (isTunnelAlreadyActive(status)) return;
  if (!embeddedGatewayPort || !embeddedGatewayToken) return;
  try {
    const res = await fetch(`http://127.0.0.1:${embeddedGatewayPort}/api/tunnel/start`, {
      method: 'POST',
      headers: { ...authHeaders(), 'Content-Type': 'application/json' },
      body: '{}',
    });
    if (!res.ok) {
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      console.error('[Electron] Auto-start tunnel failed:', body.error ?? res.status);
    }
  } catch (err) {
    console.error('[Electron] Auto-start tunnel failed:', err);
  }
}

/**
 * Checks whether active non-internal network interfaces changed since the last check.
 * Consumes the change atomically so P2P and FRP never double-fire on the same transition.
 */
function consumeNetworkSignatureChange(): { changed: boolean; hasActiveNetwork: boolean } {
  const currentNetworkSig = getActiveNetworkSignature();
  const changed =
    lastNetworkSignature !== null &&
    currentNetworkSig !== lastNetworkSignature &&
    currentNetworkSig.length > 0;
  lastNetworkSignature = currentNetworkSig;
  return { changed, hasActiveNetwork: currentNetworkSig.length > 0 };
}

async function handleNetworkSignatureWatchTick(): Promise<void> {
  const { changed } = consumeNetworkSignatureChange();
  if (!changed) return;

  // Always notify P2P link independently of FRP status or availability.
  void notifyP2pLinkNetworkChanged('network-change');

  const data = await fetchTunnelStatus();
  if (
    data &&
    (data.state === 'connected' ||
      data.state === 'reconnecting' ||
      (data.state === 'error' && canAutoRecoverFromStatus(data)))
  ) {
    void triggerTunnelReconnect('network-change');
  }
}

function scheduleTunnelPoll(runImmediately: boolean): void {
  if (tunnelPollTimer) {
    clearInterval(tunnelPollTimer);
    tunnelPollTimer = null;
  }
  const poll = async () => {
    const { changed: networkChanged, hasActiveNetwork } = consumeNetworkSignatureChange();
    if (networkChanged) {
      void notifyP2pLinkNetworkChanged('network-change');
    }

    const data = await fetchTunnelStatus();
    if (!data) return;
    const next = mapTunnelTrayStatus(data);
    if (next !== lastTunnelTrayStatus) {
      lastTunnelTrayStatus = next;
      updateTrayTunnelStatus(next);
    }

    if (
      networkChanged &&
      (data.state === 'connected' ||
        data.state === 'reconnecting' ||
        (data.state === 'error' && canAutoRecoverFromStatus(data)))
    ) {
      void triggerTunnelReconnect('network-change');
    } else if (data.state === 'error' && hasActiveNetwork && canAutoRecoverFromStatus(data)) {
      void triggerTunnelReconnect('poll-recovery');
    }

    const desiredInterval = pollIntervalForTunnelTrayStatus(next);
    if (desiredInterval !== tunnelPollIntervalMs) {
      tunnelPollIntervalMs = desiredInterval;
      scheduleTunnelPoll(false);
      return;
    }
  };
  if (runImmediately) void poll();
  tunnelPollTimer = setInterval(() => void poll(), tunnelPollIntervalMs);
}

export function startTunnelStatusPolling(): void {
  stopTunnelStatusPolling();
  tunnelPollIntervalMs = 30_000;
  lastTunnelTrayStatus = null;
  lastNetworkSignature = getActiveNetworkSignature();
  networkWatchTimer = setInterval(() => void handleNetworkSignatureWatchTick(), NETWORK_SIGNATURE_POLL_MS);
  scheduleTunnelPoll(true);
}

export function stopTunnelStatusPolling(): void {
  if (tunnelPollTimer) {
    clearInterval(tunnelPollTimer);
    tunnelPollTimer = null;
  }
  if (networkWatchTimer) {
    clearInterval(networkWatchTimer);
    networkWatchTimer = null;
  }
  if (resumeSettleTimer) {
    clearTimeout(resumeSettleTimer);
    resumeSettleTimer = null;
  }
}

export function registerTunnelPowerMonitor(): void {
  if (powerMonitorRegistered) return;
  powerMonitorRegistered = true;

  powerMonitor.on('resume', () => {
    void notifyP2pLinkNetworkChanged('system-resume');
    void triggerTunnelReconnect('system-resume');
    if (resumeSettleTimer) clearTimeout(resumeSettleTimer);
    resumeSettleTimer = setTimeout(() => {
      resumeSettleTimer = null;
      void notifyP2pLinkNetworkChanged('system-resume-settle');
      void triggerTunnelReconnect('system-resume-settle');
    }, RESUME_SETTLE_DELAY_MS);
  });

  powerMonitor.on('unlock-screen', () => {
    void notifyP2pLinkNetworkChanged('screen-unlock');
    void triggerTunnelReconnect('screen-unlock');
  });
}

/** @internal */
export function resetTunnelMainStateForTests(): void {
  stopTunnelStatusPolling();
  embeddedGatewayPort = null;
  embeddedGatewayToken = null;
  lastTunnelTrayStatus = null;
  lastNetworkSignature = null;
  tunnelPollIntervalMs = 30_000;
  powerMonitorRegistered = false;
  reconnectInFlight = null;
  p2pNetworkNotifyInFlight = null;
}
