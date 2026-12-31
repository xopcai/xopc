import {
  RealtimeClient,
  RealtimeConnectionError,
  type ConnectionWakeupReason,
  type NetworkStatus,
  type RealtimeConnectionState,
  type RealtimeEndpointBinding,
  type RealtimeWebSocket,
  type SubscriptionState,
  type TransportBlockedReason,
  type TransportState,
} from '@xopcai/realtime-client';
import type { ClientEndpointMessage } from '@xopcai/endpoint-tools-protocol';
import { REALTIME_PROTOCOL_VERSION, type BrowserPreviewClientMessage, type BrowserPreviewServerMessage, type RealtimeEventPayload } from '@xopcai/realtime-protocol';

import { dispatchGatewayRealtimeEvent } from '@/features/gateway/dispatch-realtime-event';
import {
  WEB_BUILD_HEADER,
  observeWebBuildHeader,
  reportWebClientUpdateRequired,
} from '@/features/gateway/web-update-monitor';
import { getWebClientMetadataHeaders } from '@/lib/client-metadata';
import { isCloudModeEnabled } from '@/lib/cloud-mode';
import { apiUrl } from '@/lib/url';
import { useGatewayStore, verifyDevGatewayIdentityChallenge } from '@/stores/gateway-store';
import { setRealtimeConnectionState } from '@/stores/gateway-realtime-store';

type TopicListener = {
  onEvent: (event: RealtimeEventPayload) => void | boolean;
  onGap?: (gap: { topic: string; requestedSeq: number; earliestSeq: number; recoverable: boolean }) => void | Promise<void>;
};

type TopicListenerRegistration = {
  listener: TopicListener;
  cursor?: number;
};

const listeners = new Map<string, Set<TopicListenerRegistration>>();
const topicCursors = new Map<string, number | undefined>();
const subscriptionStates = new Map<string, SubscriptionState>();
const browserPreviewListeners = new Set<(message: BrowserPreviewServerMessage) => void>();
let activeClient: RealtimeClient | undefined;
let endpointBinding: RealtimeEndpointBinding | undefined;
let endpointStartup: Promise<void> | undefined;

/** Register the browser endpoint before sending the initial realtime hello. */
export function prepareGatewayRealtimeEndpoint(ready: Promise<void>): () => void {
  endpointStartup = ready;
  const clear = () => { if (endpointStartup === ready) endpointStartup = undefined; };
  void ready.then(clear, clear);
  return clear;
}

function resolveClientId(): string {
  const key = 'xopc:realtime-client-id';
  const existing = sessionStorage.getItem(key);
  if (existing) return existing;
  const created = crypto.randomUUID();
  sessionStorage.setItem(key, created);
  return created;
}

function websocketUrl(): string {
  const url = new URL(apiUrl('/api/realtime/v1/ws'));
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  return url.toString();
}

function blockedReasonForTicketStatus(status: number, message?: string): TransportBlockedReason | undefined {
  if (status === 401 || status === 403) return 'authentication';
  if (status === 426) return 'unsupported';
  if (message && (message.includes('CLIENT_UPDATE_REQUIRED') || message.includes('GATEWAY_UPDATE_REQUIRED'))) {
    return 'unsupported';
  }
  return undefined;
}

export function startGatewayRealtime(): () => void {
  const id = resolveClientId();
  const kind = window.electronAPI ? 'electron' as const : 'web' as const;
  const initialNetworkStatus: NetworkStatus = typeof navigator !== 'undefined' && navigator.onLine === false
    ? 'offline'
    : 'unknown';

  const initialCursors = useGatewayStore.getState().realtimeCursors;
  const cloudMode = isCloudModeEnabled();
  let connected = false;
  const client = new RealtimeClient({
    clientId: id,
    clientKind: kind,
    initialNetworkStatus,
    getWebSocketUrl: websocketUrl,
    checkHost: async (signal) => {
      try {
        // Raw fetch avoids apiFetch's 401 -> onUnauthorized() side effect during probes.
        const response = await fetch(apiUrl('/api/health'), {
          method: 'GET',
          credentials: 'same-origin',
          cache: 'no-store',
          headers: getWebClientMetadataHeaders(),
          signal,
        });
        observeWebBuildHeader(response.headers.get(WEB_BUILD_HEADER));
        if (cloudMode && response.status === 503) {
          const payload = (await response.json().catch(() => null)) as {
            error?: { code?: string; retryAfterMs?: number };
            code?: string;
          } | null;
          const code = payload?.error?.code ?? payload?.code;
          if (!code || code === 'instance_waking' || code === 'cell_quiescing') {
            useGatewayStore.getState().setCloudWaking(true, payload?.error?.retryAfterMs ?? null);
          }
          return false;
        }
        if (cloudMode && response.status === 402) {
          useGatewayStore.getState().setCloudInsufficientCredits(true);
          return false;
        }
        if (!response.ok) return false;
        const mismatch = await verifyDevGatewayIdentityChallenge(signal);
        if (mismatch) {
          useGatewayStore.getState().setGatewayIdentityError(mismatch);
          return false;
        }
        return true;
      } catch {
        return false;
      }
    },
    issueTicket: async (signal) => {
      const mismatch = await verifyDevGatewayIdentityChallenge(signal);
      if (mismatch) {
        useGatewayStore.getState().setGatewayIdentityError(mismatch);
        throw new RealtimeConnectionError(mismatch, false, 'configuration');
      }
      const response = await fetch(apiUrl('/api/realtime/tickets'), {
        method: 'POST',
        credentials: 'same-origin',
        headers: {
          'Content-Type': 'application/json',
          ...getWebClientMetadataHeaders(),
        },
        body: JSON.stringify({ clientId: id, protocolVersion: REALTIME_PROTOCOL_VERSION }),
        signal,
      });
      observeWebBuildHeader(response.headers.get(WEB_BUILD_HEADER));
      const body = await response.json().catch(() => null) as {
        payload?: { ticket?: string; realtime?: { minVersion: number; maxVersion: number; capabilities: string[] } };
        error?: { code?: string; message?: string; retryable?: boolean; retryAfterMs?: number };
        code?: string;
      } | null;
      const errorCode = body?.error?.code ?? body?.code;
      if (
        response.status === 426
        || errorCode === 'CLIENT_UPDATE_REQUIRED'
        || errorCode === 'INVALID_CLIENT_METADATA'
      ) {
        reportWebClientUpdateRequired('protocol');
      }
      if (cloudMode && response.status === 503) {
        const code = body?.error?.code ?? body?.code;
        if (!code || code === 'instance_waking' || code === 'cell_quiescing') {
          useGatewayStore.getState().setCloudWaking(true, body?.error?.retryAfterMs ?? null);
        }
      }
      if (cloudMode && response.status === 402) {
        useGatewayStore.getState().setCloudInsufficientCredits(true);
        throw new RealtimeConnectionError(
          body?.error?.message ?? 'Insufficient Credits',
          false,
          'authentication',
        );
      }
      if (!response.ok || !body?.payload?.ticket || !body.payload.realtime) {
        const isUnsupportedClient = response.status === 426
          || errorCode === 'CLIENT_UPDATE_REQUIRED'
          || errorCode === 'INVALID_CLIENT_METADATA';
        const retryable = !isUnsupportedClient
          && ![401, 403].includes(response.status)
          && body?.error?.retryable !== false;
        const blockedReason = retryable
          ? undefined
          : isUnsupportedClient
            ? 'unsupported'
            : (blockedReasonForTicketStatus(response.status, body?.error?.message) ?? 'configuration');
        throw new RealtimeConnectionError(
          body?.error?.message ?? `Realtime ticket failed (${response.status})`,
          retryable,
          blockedReason,
        );
      }
      return { ticket: body.payload.ticket, realtime: body.payload.realtime };
    },
    createWebSocket: (url) => new WebSocket(url) as unknown as RealtimeWebSocket,
    onStateChange: (state: RealtimeConnectionState, error?: string) => {
      if (activeClient !== client) return;
      setRealtimeConnectionState({ connectionState: state, error: error ?? null });
      if (state === 'connected') {
        if (cloudMode) {
          const gw = useGatewayStore.getState();
          if (gw.cloudWaking) gw.setCloudWaking(false);
          if (gw.cloudInsufficientCredits) gw.setCloudInsufficientCredits(false);
        }
        // Initial HTTP reads are covered by replay. Only recovery needs a fresh snapshot.
        if (connected || !initialCursors) window.dispatchEvent(new CustomEvent('gateway-realtime-connected'));
        connected = true;
      }
    },
    onSubscriptionStateChange: (topic, state) => {
      if (activeClient !== client) return;
      subscriptionStates.set(topic, state);
    },
    onBrowserPreview: (message) => {
      if (activeClient !== client) return;
      for (const listener of browserPreviewListeners) listener(message);
    },
    onEvent: (event) => {
      if (activeClient !== client) return false;
      if (event.topic === 'gateway' || event.topic === 'sessions') {
        dispatchGatewayRealtimeEvent(event.event, event.data);
      }
      const topicListeners = listeners.get(event.topic);
      if (!topicListeners || topicListeners.size === 0) {
        const previousTopicCursor = topicCursors.get(event.topic);
        if (previousTopicCursor === undefined || event.seq > previousTopicCursor) {
          topicCursors.set(event.topic, event.seq);
        }
        return true;
      }
      let allSucceeded = true;
      for (const registration of [...topicListeners]) {
        if (registration.cursor !== undefined && event.seq <= registration.cursor) continue;
        try {
          const applied = registration.listener.onEvent(event);
          if (applied === false) {
            allSucceeded = false;
            continue;
          }
          if (activeClient === client && topicListeners.has(registration)) {
            registration.cursor = Math.max(registration.cursor ?? 0, event.seq);
          }
        } catch (error) {
          allSucceeded = false;
          console.error('[realtime] topic listener failed:', error);
        }
      }
      if (allSucceeded && activeClient === client && listeners.has(event.topic)) {
        const previousTopicCursor = topicCursors.get(event.topic);
        if (previousTopicCursor === undefined || event.seq > previousTopicCursor) {
          topicCursors.set(event.topic, event.seq);
        }
      }
      return allSucceeded;
    },
    onGap: async (gap) => {
      if (activeClient !== client) return;
      const topicListeners = listeners.get(gap.topic);
      const affected = [...(topicListeners ?? [])].filter(
        (registration) =>
          !gap.recoverable
          || registration.cursor === undefined
          || registration.cursor < gap.earliestSeq - 1,
      );
      window.dispatchEvent(new CustomEvent('realtime-gap', { detail: gap }));
      const results = await Promise.allSettled(
        affected.map((registration) => registration.listener.onGap?.(gap)),
      );
      if (activeClient !== client) return;
      let firstRejection: unknown;
      let hasFailure = false;
      results.forEach((result, index) => {
        const registration = affected[index];
        if (!registration) return;
        if (result.status === 'rejected') {
          hasFailure = true;
          if (firstRejection === undefined) firstRejection = result.reason;
          console.error('[realtime] topic gap handler failed:', result.reason);
        } else if (!gap.recoverable && topicListeners?.has(registration)) {
          // The Gateway may have restarted with a new sequence range for this topic.
          registration.cursor = gap.earliestSeq - 1;
        }
      });
      if (!gap.recoverable && !hasFailure && listeners.has(gap.topic)) {
        topicCursors.set(gap.topic, gap.earliestSeq - 1);
      }
      if (hasFailure) {
        throw firstRejection instanceof Error
          ? firstRejection
          : new Error(`Realtime gap reconciliation failed for ${gap.topic}`);
      }
    },
  });
  activeClient?.disconnect();
  activeClient = client;
  subscriptionStates.clear();
  if (endpointBinding) client.setEndpoint(endpointBinding);
  client.subscribe('gateway', initialCursors?.gateway);
  client.subscribe('sessions', initialCursors?.sessions);
  if (initialCursors && !topicCursors.has('resources:automations')) {
    topicCursors.set('resources:automations', initialCursors['resources:automations']);
  }
  for (const topic of listeners.keys()) client.subscribe(topic, topicCursors.get(topic));
  setRealtimeConnectionState({ connectionState: 'connecting', error: null });
  let started = false;
  let timeout: number | undefined;
  const connect = () => {
    window.clearTimeout(timeout);
    if (started || activeClient !== client) return;
    started = true;
    if (initialCursors && initialCursors === useGatewayStore.getState().realtimeCursors) {
      useGatewayStore.setState({ realtimeCursors: undefined });
    }
    client.connect();
  };
  const startup = endpointStartup;
  if (startup) {
    // Allow for cold browser startup, but never block chat indefinitely on a stalled device.
    timeout = window.setTimeout(connect, 8_000);
    void startup.then(connect, connect);
  } else connect();
  return () => {
    window.clearTimeout(timeout);
    if (activeClient !== client) return;
    client.disconnect();
    activeClient = undefined;
    subscriptionStates.clear();
  };
}

export function attachGatewayRealtimeEndpoint(binding: RealtimeEndpointBinding): () => void {
  endpointBinding = binding;
  activeClient?.setEndpoint(binding);
  return () => {
    if (endpointBinding !== binding) return;
    endpointBinding = undefined;
    activeClient?.clearEndpoint(binding);
  };
}

export function sendGatewayEndpointHeartbeat(): void {
  if (endpointBinding) activeClient?.sendPing();
}

export function sendGatewayEndpointMessage(message: ClientEndpointMessage): void {
  activeClient?.sendEndpointMessage(message);
}

export function listenGatewayBrowserPreview(listener: (message: BrowserPreviewServerMessage) => void): () => void {
  browserPreviewListeners.add(listener);
  return () => { browserPreviewListeners.delete(listener); };
}

export function sendGatewayBrowserPreview(message: BrowserPreviewClientMessage): void {
  if (!activeClient) throw new Error('Gateway Realtime is unavailable');
  activeClient.sendBrowserPreview(message);
}

export function stopGatewayRealtime(): void {
  activeClient?.disconnect();
  activeClient = undefined;
  subscriptionStates.clear();
  setRealtimeConnectionState({ connectionState: 'disconnected', error: null });
}

export function reconnectGatewayRealtime(): void {
  retryGatewayRealtime();
}

export function retryGatewayRealtime(): void {
  if (!activeClient) return;
  if (typeof activeClient.retryNow === 'function') {
    activeClient.retryNow();
    return;
  }
  activeClient.reconnect();
}

export function resumeGatewayRealtime(): void {
  activeClient?.resume();
}

export function wakeupGatewayRealtime(reason: ConnectionWakeupReason): void {
  activeClient?.wakeup?.(reason);
}

export function setGatewayNetworkStatus(status: NetworkStatus): void {
  activeClient?.setNetworkStatus?.(status);
}

export function getGatewayTransportState(): TransportState | undefined {
  return activeClient?.getTransportState?.();
}

export function getGatewaySubscriptionState(topic: string): SubscriptionState | undefined {
  return activeClient?.getSubscriptionState?.(topic) ?? subscriptionStates.get(topic);
}

export function isGatewayRealtimeActive(): boolean {
  return activeClient !== undefined;
}

export function subscribeRealtimeTopic(topic: string, listener: TopicListener, afterSeq?: number): () => void {
  const topicListeners = listeners.get(topic) ?? new Set<TopicListenerRegistration>();
  const wasEmpty = topicListeners.size === 0;
  const currentTopicCursor = topicCursors.get(topic);
  const registration: TopicListenerRegistration = {
    listener,
    cursor: afterSeq ?? currentTopicCursor,
  };
  topicListeners.add(registration);
  listeners.set(topic, topicListeners);
  if (wasEmpty) {
    const requestedCursor = afterSeq ?? currentTopicCursor;
    topicCursors.set(topic, requestedCursor);
    activeClient?.subscribe(topic, requestedCursor);
  } else if (
    afterSeq !== undefined
    && (currentTopicCursor === undefined || afterSeq < currentTopicCursor)
  ) {
    // A second consumer may join after another listener already replayed the topic.
    // Rewind the shared transport; per-listener cursors suppress duplicates for incumbents.
    topicCursors.set(topic, afterSeq);
    activeClient?.subscribe(topic, afterSeq);
  }
  return () => {
    const current = listeners.get(topic);
    current?.delete(registration);
    if (!current || current.size === 0) {
      listeners.delete(topic);
      topicCursors.delete(topic);
      subscriptionStates.delete(topic);
      activeClient?.unsubscribe(topic);
    }
  };
}
