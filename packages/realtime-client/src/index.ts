import type {
  ClientEndpointMessage,
  EndpointAvailability,
  EndpointHelloPayload,
  ServerEndpointMessage,
} from '@xopcai/endpoint-tools-protocol';
import {
  ENDPOINT_V3_CAPABILITY,
  REALTIME_CAPABILITIES,
  REALTIME_MAX_CLIENT_FRAME_BYTES,
  REALTIME_PROTOCOL_VERSION,
  parseServerRealtimeMessage,
  type BrowserPreviewClientMessage,
  type BrowserPreviewServerMessage,
  type ClientRealtimeMessage,
  type EndpointEnvironment,
  type RealtimeCapability,
  type RealtimeClientKind,
  type RealtimeEventPayload,
  type RealtimeSubscription,
} from '@xopcai/realtime-protocol';

export type RealtimeConnectionState = 'idle' | 'connecting' | 'connected' | 'reconnecting' | 'disconnected' | 'error';

export type NetworkStatus = 'unknown' | 'offline' | 'online';

export type RouteKind = 'loopback' | 'lan' | 'remote';

export type TransportPhase = 'available' | 'offline' | 'connecting' | 'backoff' | 'connected' | 'blocked';

export type ConnectionAttemptStage = 'preparing' | 'opening' | 'synchronizing';

export type TransportBlockedReason = 'authentication' | 'unsupported' | 'configuration' | 'permission';

export type ConnectionWakeupReason =
  | 'application-active'
  | 'application-active-probe'
  | 'application-active-long'
  | 'application-focused'
  | 'credentials-changed'
  | 'network-changed';

export type ProbeTrigger =
  | Exclude<ConnectionWakeupReason, 'application-focused' | 'credentials-changed'>
  | 'retry-requested'
  | 'network-offline';

export type SubscriptionSyncStatus = 'empty' | 'cached' | 'synchronizing' | 'live';

export interface SubscriptionState {
  readonly status: SubscriptionSyncStatus;
  readonly cursor?: number | undefined;
  readonly error?: string | undefined;
  readonly hasData: boolean;
}

export interface TransportState {
  readonly phase: TransportPhase;
  readonly stage: ConnectionAttemptStage | null;
  readonly attempt: number;
  readonly generation: number;
  readonly retryAt: number | null;
  readonly error?: string | undefined;
  readonly blockedReason?: TransportBlockedReason | undefined;
  readonly network: NetworkStatus;
}

export interface RealtimeProtocolError {
  readonly code: string;
  readonly message: string;
  readonly topic?: string;
}

export const RETRY_BASE_DELAY_MS = 1_000;
export const RETRY_MAX_DELAY_MS = 300_000;
export const SESSION_LOSS_RETRY_DELAY_MS = 250;
export const BACKOFF_RESET_AFTER_MS = 30_000;
export const CONNECTION_ESTABLISHMENT_TIMEOUT_MS = 15_000;
export const CONNECTION_PROBE_TIMEOUT_MS = 15_000;
export const QUICK_CONNECTION_PROBE_TIMEOUT_MS = 3_000;
export const LONG_RESUME_PROBE_TIMEOUT_MS = 1_500;
export const SILENT_SOCKET_CHECK_AFTER_MS = 500;
export const SILENT_SOCKET_RECHECK_EVERY_MS = 1_000;
export const FRAME_CHECK_EVERY_MS = 100;
export const REMOTE_SILENT_SOCKET_AFTER_MS = 2_500;

export function isLoopbackHost(hostname: string): boolean {
  const normalized = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
  return normalized === 'localhost'
    || normalized.endsWith('.localhost')
    || normalized === '::1'
    || normalized === '0:0:0:0:0:0:0:1'
    || normalized === '127.0.0.1'
    || normalized.startsWith('127.');
}

export function classifyRouteKindFromUrl(urlString: string): RouteKind {
  try {
    const parsed = new URL(urlString);
    const host = parsed.hostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
    if (isLoopbackHost(host)) return 'loopback';
    if (host.endsWith('.local')) return 'lan';
    const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
    if (ipv4) {
      const a = Number(ipv4[1]);
      const b = Number(ipv4[2]);
      if (
        a === 10
        || (a === 172 && b >= 16 && b <= 31)
        || (a === 192 && b === 168)
        || (a === 169 && b === 254)
        || (a === 100 && b >= 64 && b <= 127)
      ) {
        return 'lan';
      }
    }
    if (host.startsWith('fe80:') || host.startsWith('fc') || host.startsWith('fd')) {
      return 'lan';
    }
  } catch {
    // Fall back to conservative remote timing when URL cannot be parsed.
  }
  return 'remote';
}

export function resolveEffectiveNetworkStatus(status: NetworkStatus, loopback: boolean): NetworkStatus {
  if (loopback && status === 'offline') return 'unknown';
  return status;
}

export function computeRetryDelayMs(params: {
  failureCount: number;
  established: boolean;
  random?: number;
}): number {
  const random = params.random ?? Math.random();
  if (params.established && params.failureCount === 0) {
    return Math.round(SESSION_LOSS_RETRY_DELAY_MS * (0.5 + random * 0.5));
  }
  const ceiling = Math.min(RETRY_MAX_DELAY_MS, RETRY_BASE_DELAY_MS * 2 ** (params.failureCount + 1));
  return Math.round(ceiling / 2 + (ceiling / 2) * random);
}

export class RealtimeConnectionError extends Error {
  constructor(
    message: string,
    readonly retryable: boolean,
    readonly blockedReason?: TransportBlockedReason,
  ) {
    super(message);
    this.name = 'RealtimeConnectionError';
  }
}

export class RealtimeFrameTooLargeError extends Error {
  constructor(readonly bytes: number, readonly maxBytes: number) {
    super(`Realtime client frame is ${bytes} bytes; maximum is ${maxBytes} bytes`);
    this.name = 'RealtimeFrameTooLargeError';
  }
}

export interface RealtimeWebSocket {
  readonly readyState: number;
  onopen: ((event: unknown) => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
  onerror: ((event: unknown) => void) | null;
  onclose: ((event: { code?: number; reason?: string }) => void) | null;
  send(data: string): void;
  close(code?: number, reason?: string): void;
}

export interface RealtimeClientOptions {
  clientId: string;
  clientKind: RealtimeClientKind;
  createMessageId?: () => string;
  getWebSocketUrl: () => string;
  issueTicket: (signal?: AbortSignal) => Promise<RealtimeTicket>;
  createWebSocket: (url: string) => RealtimeWebSocket;
  checkHost?: (signal: AbortSignal) => Promise<boolean>;
  isLoopback?: () => boolean;
  routeKind?: () => RouteKind;
  initialNetworkStatus?: NetworkStatus;
  maxReconnectAttempts?: number;
  connectionTimeoutMs?: number;
  onStateChange?: (state: RealtimeConnectionState, error?: string) => void;
  onTransportStateChange?: (state: TransportState) => void;
  onSubscriptionStateChange?: (topic: string, state: SubscriptionState) => void;
  onProtocolError?: (error: RealtimeProtocolError) => void;
  onEvent?: (event: RealtimeEventPayload) => void | boolean | Promise<void | boolean>;
  onSubscribed?: (subscription: { topic: string; cursor: number }) => void;
  onGap?: (gap: { topic: string; requestedSeq: number; earliestSeq: number; recoverable: boolean }) => void | Promise<void>;
  onBrowserPreview?: (message: BrowserPreviewServerMessage) => void;
  onEndpointMessage?: (message: ServerEndpointMessage) => void;
  onCapabilities?: (capabilities: readonly RealtimeCapability[]) => void;
}

export interface RealtimeTicket {
  connectionProof?: string;
  ticket: string;
  realtime: {
    minVersion: number;
    maxVersion: number;
    capabilities: readonly string[];
  };
}

export interface RealtimeEndpointBinding {
  createHello: () => Promise<EndpointHelloPayload>;
  getEnvironment?: () => Pick<EndpointEnvironment, 'timezone' | 'locale'>;
  getHeartbeat?: () => { availability: EndpointAvailability; contextAvailability?: EndpointAvailability };
  onReady: (endpoint: { endpointId: string; turnToken: string }) => void;
  onMessage: (message: ServerEndpointMessage) => void;
  onDisconnected?: () => void;
  onAuthenticationFailed?: (reason: string) => void;
}

function frameText(data: unknown): string {
  if (typeof data === 'string') return data;
  if (data instanceof ArrayBuffer) return new TextDecoder().decode(data);
  if (ArrayBuffer.isView(data)) {
    const bytes = Uint8Array.from(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
    return new TextDecoder().decode(bytes);
  }
  throw new Error('Realtime server sent a non-text frame');
}

function classifyBlockedCloseCode(code: number | undefined, reason?: string): TransportBlockedReason | undefined {
  if (code === 4401 || code === 4403) return 'authentication';
  if (code === 4409) return 'unsupported';
  if (code === 4400) {
    if (reason && (reason.includes('CLIENT_UPDATE_REQUIRED') || reason.includes('GATEWAY_UPDATE_REQUIRED'))) {
      return 'unsupported';
    }
    return 'configuration';
  }
  if (code === 1009 || code === 4413) return 'configuration';
  return undefined;
}

function classifyBlockedError(error: unknown): TransportBlockedReason | undefined {
  if (!(error instanceof RealtimeConnectionError) || error.retryable) return undefined;
  if (error.blockedReason) return error.blockedReason;
  const msg = error.message;
  if (
    msg.includes('CLIENT_UPDATE_REQUIRED')
    || msg.includes('GATEWAY_UPDATE_REQUIRED')
    || msg.includes('INCOMPATIBLE')
  ) {
    return 'unsupported';
  }
  if (
    msg.includes('401')
    || msg.includes('403')
    || msg.includes('UNAUTHORIZED')
    || msg.includes('AUTH')
    || msg.includes('INVALID_REALTIME_TICKET')
  ) {
    return 'authentication';
  }
  return 'configuration';
}

function classifyBlockedProtocolErrorCode(code: string): TransportBlockedReason | undefined {
  switch (code) {
    case 'CLIENT_UPDATE_REQUIRED':
    case 'GATEWAY_UPDATE_REQUIRED':
      return 'unsupported';
    case 'DEVICE_AUTH_DENIED':
    case 'INVALID_REALTIME_TICKET':
    case 'UNAUTHORIZED':
    case 'NOT_PAIRED':
    case 'GATEWAY_IDENTITY_MISMATCH':
      return 'authentication';
    default:
      return undefined;
  }
}

function isThenable<T>(value: unknown): value is PromiseLike<T> {
  return Boolean(value && (typeof value === 'object' || typeof value === 'function') && typeof (value as PromiseLike<T>).then === 'function');
}

function inferErrorTopic(message: string, candidateTopics: readonly string[]): string | undefined {
  const unavailableMatch = /Topic is not available:\s*(.+)$/i.exec(message);
  if (unavailableMatch?.[1]) {
    const extracted = unavailableMatch[1].trim();
    if (extracted) return extracted;
  }
  return candidateTopics.find((topic) => message.includes(topic));
}

interface ActiveProbe {
  readonly generation: number;
  toleratesMiss: boolean;
  longResume: boolean;
  longResumeStartedAt: number;
  deadlineAt: number;
  timer: ReturnType<typeof setTimeout> | undefined;
  silentStarted: boolean;
  silentAbort: AbortController;
  silentTimer: ReturnType<typeof setTimeout> | undefined;
  framesBeforeSilentCheck: number | undefined;
  silentCheckStartedAt: number;
}

export class RealtimeClient {
  private readonly desiredSubscriptions = new Map<string, number | undefined>();
  private readonly cursors = new Map<string, number>();
  private readonly subscriptionStates = new Map<string, SubscriptionState>();
  private readonly subscriptionGenerations = new Map<string, number>();
  private readonly pendingSubscribeAcks = new Map<string, Array<{ subGen: number; afterSeq: number | undefined }>>();
  private readonly supersededSubscribeAcks = new Map<
    string,
    Array<{ subGen: number; afterSeq: number | undefined; expectedEarliestSeq?: number }>
  >();
  private readonly pendingPostAckGaps = new Map<
    string,
    { subGen: number; afterSeq: number; expectedEarliestSeq: number }
  >();
  private readonly pendingRewindSubGens = new Map<string, number>();
  private readonly helloSubscriptionGenerations = new Map<string, number>();
  private recentSubscribeBatch: string[] = [];

  private socket: RealtimeWebSocket | undefined;
  private reconnectTimer: ReturnType<typeof setTimeout> | undefined;
  private heartbeatTimer: ReturnType<typeof setInterval> | undefined;
  private connectionTimer: ReturnType<typeof setTimeout> | undefined;
  private stabilityTimer: ReturnType<typeof setTimeout> | undefined;
  private ticketAbort: AbortController | undefined;
  private activeProbe: ActiveProbe | undefined;

  private generation = 0;
  private failureCount = 0;
  private hasEverConnected = false;
  private shouldReconnect = false;
  private ready = false;
  private connectedAt = 0;
  private lastServerMessageAt = 0;
  private inboundFrames = 0;
  private rawNetworkStatus: NetworkStatus;
  private endpointBinding: RealtimeEndpointBinding | undefined;
  private endpointAvailability: EndpointAvailability | undefined;
  private environment: EndpointEnvironment | undefined;
  private environmentAcknowledged = false;
  private reconnectWhenSocketOpens = false;
  private endpointRefreshQueued = false;
  private offeredCapabilities = new Set<RealtimeCapability>();

  private transportState: TransportState;
  private legacyState: RealtimeConnectionState = 'idle';

  constructor(private readonly options: RealtimeClientOptions) {
    this.rawNetworkStatus = options.initialNetworkStatus ?? 'unknown';
    this.transportState = {
      phase: 'available',
      stage: null,
      attempt: 0,
      generation: 0,
      retryAt: null,
      network: this.effectiveNetwork(),
    };
  }

  getTransportState(): TransportState {
    return this.transportState;
  }

  getSubscriptionState(topic: string): SubscriptionState | undefined {
    return this.subscriptionStates.get(topic);
  }

  getCursor(topic: string): number | undefined {
    return this.cursors.get(topic);
  }

  connect(): void {
    if (this.shouldReconnect && this.transportState.phase !== 'blocked') return;
    this.shouldReconnect = true;
    if (this.transportState.phase === 'blocked') {
      this.failureCount = 0;
    }
    this.startAttemptOrPark({ reconnecting: false, ignoreOffline: false });
  }

  disconnect(): void {
    this.shouldReconnect = false;
    this.reconnectWhenSocketOpens = false;
    this.endpointRefreshQueued = false;
    this.generation += 1;
    this.clearTimers();
    this.clearProbe();
    this.ready = false;
    this.failureCount = 0;
    this.offeredCapabilities.clear();
    this.clearSubscribeAckTracking();
    this.endpointBinding?.onDisconnected?.();
    this.closeSocketCleanly(1000, 'Client disconnected');
    this.demoteSubscriptionsOnDisconnect();
    this.updateTransportState({
      phase: 'available',
      stage: null,
      attempt: 0,
      generation: this.generation,
      retryAt: null,
      error: undefined,
      blockedReason: undefined,
      network: this.effectiveNetwork(),
    }, 'disconnected');
  }

  reconnect(): void {
    this.reconnectWhenSocketOpens = false;
    this.endpointRefreshQueued = false;
    this.generation += 1;
    this.clearTimers();
    this.clearProbe();
    this.ready = false;
    this.failureCount = 0;
    this.shouldReconnect = true;
    this.clearSubscribeAckTracking();
    this.demoteSubscriptionsOnDisconnect();
    this.endpointBinding?.onDisconnected?.();
    this.closeSocketCleanly(1000, 'Client reconnecting');
    void this.open(true, true);
  }

  retryNow(): void {
    if (this.ready && this.socket?.readyState === 1) {
      this.probe('retry-requested');
      return;
    }
    this.shouldReconnect = true;
    this.failureCount = 0;
    this.reconnectWhenSocketOpens = false;
    this.generation += 1;
    this.clearTimers();
    this.clearProbe();
    this.ready = false;
    this.clearSubscribeAckTracking();
    this.demoteSubscriptionsOnDisconnect();
    this.endpointBinding?.onDisconnected?.();
    this.closeSocketCleanly(1000, 'Client reconnecting');
    void this.open(this.hasEverConnected, true);
  }

  /** Resume after a network or visibility change, probing healthy connections and staying parked when blocked. */
  resume(): void {
    if (this.transportState.phase === 'blocked') return;
    if (!this.shouldReconnect) return;
    if (this.ready && this.socket?.readyState === 1) {
      this.probe('application-active');
      return;
    }
    if (this.transportState.phase === 'connecting') return;
    this.wakeup('application-active');
  }

  wakeup(reason: ConnectionWakeupReason): void {
    if (reason === 'application-focused') return;

    if (reason === 'credentials-changed') {
      if (this.ready && this.socket?.readyState === 1) {
        return;
      }
      if (this.transportState.phase === 'blocked' && this.transportState.blockedReason === 'authentication') {
        this.failureCount = 0;
        this.shouldReconnect = true;
        this.startAttemptOrPark({ reconnecting: this.hasEverConnected, ignoreOffline: false });
        return;
      }
      if (this.transportState.phase === 'backoff') {
        this.failureCount = 0;
        this.clearReconnectTimer();
        void this.open(this.hasEverConnected, false);
      }
      return;
    }

    if (!this.shouldReconnect) return;
    if (this.transportState.phase === 'blocked') return;

    if (this.ready && this.socket?.readyState === 1) {
      this.probe(reason);
      return;
    }

    if (this.transportState.phase === 'connecting') {
      if (reason === 'application-active-long') {
        this.failureCount = 0;
        this.replaceConnection({ resetBackoff: true, reason: 'Client reconnecting', ignoreOffline: false });
      }
      return;
    }

    if (this.transportState.phase === 'backoff') {
      this.failureCount = 0;
      this.clearReconnectTimer();
      this.startAttemptOrPark({ reconnecting: true, ignoreOffline: false });
      return;
    }

    if (this.transportState.phase === 'offline') {
      this.failureCount = 0;
      if (this.effectiveNetwork() !== 'offline') {
        void this.open(this.hasEverConnected, false);
      }
    }
  }

  setNetworkStatus(status: NetworkStatus): void {
    const previousEffective = this.effectiveNetwork();
    this.rawNetworkStatus = status;
    const nextEffective = this.effectiveNetwork();
    if (this.transportState.network !== nextEffective) {
      this.updateTransportState({
        ...this.transportState,
        network: nextEffective,
      });
    }

    if (!this.shouldReconnect) return;
    if (this.transportState.phase === 'blocked') return;

    if (this.ready && this.socket?.readyState === 1) {
      if (status === 'offline') {
        this.probe('network-offline');
      } else if (previousEffective !== nextEffective && nextEffective !== 'offline') {
        this.probe('network-changed');
      }
      return;
    }

    if (this.transportState.phase === 'connecting') {
      if (!this.isLoopbackTarget() && nextEffective === 'offline') {
        this.parkOffline('Network offline');
      } else if (this.isLoopbackTarget() && status === 'online' && previousEffective !== 'online') {
        this.replaceConnection({ resetBackoff: false, reason: 'Client reconnecting', ignoreOffline: false });
      }
      return;
    }

    if (this.transportState.phase === 'offline' && nextEffective !== 'offline') {
      this.failureCount = 0;
      void this.open(this.hasEverConnected, false);
    }
  }

  probe(trigger: ProbeTrigger): void {
    if (!this.ready || !this.socket || this.socket.readyState !== 1) return;
    const now = Date.now();
    const timeoutMs = this.probeTimeoutFor(trigger);
    const isForeground = trigger === 'application-active';
    const isLong = trigger === 'application-active-long';

    if (this.activeProbe && this.activeProbe.generation === this.generation) {
      const active = this.activeProbe;
      if (!isForeground) active.toleratesMiss = false;
      if (isLong && !active.longResume) {
        active.longResume = true;
        active.longResumeStartedAt = now;
      }
      const nextDeadline = now + timeoutMs;
      if (nextDeadline < active.deadlineAt) {
        active.deadlineAt = nextDeadline;
        this.rescheduleProbeTimer(active);
      }
      if (!isForeground && !active.silentStarted) {
        this.startSilentSocketCheck(active);
      }
      return;
    }

    this.clearProbe();
    const probeState: ActiveProbe = {
      generation: this.generation,
      toleratesMiss: isForeground,
      longResume: isLong,
      longResumeStartedAt: now,
      deadlineAt: now + timeoutMs,
      timer: undefined,
      silentStarted: false,
      silentAbort: new AbortController(),
      silentTimer: undefined,
      framesBeforeSilentCheck: undefined,
      silentCheckStartedAt: 0,
    };
    this.activeProbe = probeState;
    this.sendPing();
    this.rescheduleProbeTimer(probeState);
    if (!isForeground) {
      this.startSilentSocketCheck(probeState);
    }
  }

  subscribe(topic: string, afterSeq?: number): void {
    this.promotePendingPostAckGap(topic);
    const hadActiveSubscription = this.desiredSubscriptions.has(topic);
    const prevCursor = this.cursors.get(topic);
    const hadPendingRewind = this.pendingRewindSubGens.has(topic);
    const nextSubGen = (this.subscriptionGenerations.get(topic) ?? 0) + 1;
    this.subscriptionGenerations.set(topic, nextSubGen);
    this.desiredSubscriptions.set(topic, afterSeq);
    if (afterSeq !== undefined) this.cursors.set(topic, afterSeq);

    const prev = this.subscriptionStates.get(topic);
    this.setSubscriptionState(topic, {
      status: 'synchronizing',
      cursor: afterSeq ?? prev?.cursor,
      error: undefined,
      hasData: prev?.hasData ?? false,
    });

    if (this.ready && this.socket?.readyState === 1) {
      const isRewind = hadActiveSubscription && afterSeq !== undefined && prevCursor !== undefined && afterSeq < prevCursor;
      const continuesRewind = hadPendingRewind && afterSeq !== undefined && (prevCursor === undefined || afterSeq <= prevCursor);
      if (isRewind || continuesRewind) {
        // Fence stale in-flight live events until the server acks the rewind so they cannot
        // advance the cursor ahead of the incoming replay stream.
        this.pendingRewindSubGens.set(topic, nextSubGen);
      } else {
        this.pendingRewindSubGens.delete(topic);
      }
      const requestedAfterSeq = this.cursors.get(topic) ?? afterSeq;
      this.recentSubscribeBatch = [topic];
      this.sendSubscriptions([{ topic, afterSeq: requestedAfterSeq }]);
      const queue = this.pendingSubscribeAcks.get(topic) ?? [];
      queue.push({ subGen: nextSubGen, afterSeq: requestedAfterSeq });
      this.pendingSubscribeAcks.set(topic, queue);
    } else {
      this.pendingRewindSubGens.delete(topic);
    }
  }

  unsubscribe(topic: string): void {
    this.promotePendingPostAckGap(topic);
    const nextSubGen = (this.subscriptionGenerations.get(topic) ?? 0) + 1;
    this.subscriptionGenerations.set(topic, nextSubGen);
    this.pendingRewindSubGens.delete(topic);
    this.desiredSubscriptions.delete(topic);
    this.subscriptionStates.delete(topic);
    this.cursors.delete(topic);
    if (this.ready) this.send(this.clientMessage('realtime.unsubscribe', { topics: [topic] }));
  }

  sendBrowserPreview(message: BrowserPreviewClientMessage): void {
    if (!this.ready) throw new Error('Realtime connection is not ready');
    this.send(this.clientMessage('browser.preview', message));
  }

  sendEndpointMessage(message: ClientEndpointMessage): void {
    if (!this.ready) throw new Error('Realtime connection is not ready');
    this.send(this.clientMessage('endpoint.message', message));
  }

  setEndpoint(binding: RealtimeEndpointBinding): void {
    if (this.endpointBinding === binding) return;
    this.endpointBinding = binding;
    this.refreshEndpointConnection();
  }

  clearEndpoint(binding?: RealtimeEndpointBinding): void {
    if (binding && this.endpointBinding !== binding) return;
    if (!this.endpointBinding) return;
    const previous = this.endpointBinding;
    this.endpointBinding = undefined;
    previous.onDisconnected?.();
    this.refreshEndpointConnection();
  }

  private refreshEndpointConnection(): void {
    if (!this.shouldReconnect) return;
    if (this.socket?.readyState === 0) {
      this.reconnectWhenSocketOpens = true;
      return;
    }
    if (this.transportState.phase === 'connecting' || this.transportState.phase === 'backoff') {
      this.replaceConnection({ resetBackoff: false, reason: 'Client reconnecting', ignoreOffline: false });
      return;
    }
    if (this.ready && this.socket?.readyState === 1) {
      if (this.endpointRefreshQueued) return;
      this.endpointRefreshQueued = true;
      const expectedGen = this.generation;
      const expectedBinding = this.endpointBinding;
      queueMicrotask(() => {
        this.endpointRefreshQueued = false;
        if (expectedGen !== this.generation || !this.shouldReconnect) return;
        if (this.endpointBinding !== expectedBinding) return;
        this.replaceConnection({ resetBackoff: false, reason: 'Client reconnecting', ignoreOffline: false });
      });
    }
  }

  private isLoopbackTarget(): boolean {
    if (this.options.isLoopback) return this.options.isLoopback();
    try {
      return isLoopbackHost(new URL(this.options.getWebSocketUrl()).hostname);
    } catch {
      return false;
    }
  }

  private currentRouteKind(): RouteKind {
    if (this.options.routeKind) return this.options.routeKind();
    return classifyRouteKindFromUrl(this.options.getWebSocketUrl());
  }

  private effectiveNetwork(): NetworkStatus {
    return resolveEffectiveNetworkStatus(this.rawNetworkStatus, this.isLoopbackTarget());
  }

  private probeTimeoutFor(trigger: ProbeTrigger): number {
    switch (trigger) {
      case 'application-active':
        return CONNECTION_PROBE_TIMEOUT_MS;
      case 'application-active-long':
        return LONG_RESUME_PROBE_TIMEOUT_MS;
      case 'retry-requested':
      case 'network-offline':
        return QUICK_CONNECTION_PROBE_TIMEOUT_MS;
      case 'application-active-probe':
      case 'network-changed': {
        const route = this.currentRouteKind();
        return route === 'loopback' || route === 'lan'
          ? QUICK_CONNECTION_PROBE_TIMEOUT_MS
          : CONNECTION_PROBE_TIMEOUT_MS;
      }
    }
  }

  private pendingEnvironment(): EndpointEnvironment | undefined {
    const read = this.endpointBinding?.getEnvironment;
    if (!read) return;
    const { timezone, locale } = read();
    if (this.environment?.timezone !== timezone || this.environment.locale !== locale) {
      this.environment = { sequence: (this.environment?.sequence ?? 0) + 1, timezone, locale };
      this.environmentAcknowledged = false;
    }
    return this.environmentAcknowledged ? undefined : this.environment;
  }

  sendPing(): void {
    if (!this.ready) return;
    try {
      const payload = this.endpointBinding?.getHeartbeat?.();
      const availability = payload?.availability ?? this.endpointAvailability;
      let environment: EndpointEnvironment | undefined;
      if ((payload?.contextAvailability ?? availability) === 'foreground') {
        try { environment = this.pendingEnvironment(); } catch { /* Settings are optional. */ }
      }
      this.send(this.clientMessage('realtime.ping', { availability, contextAvailability: payload?.contextAvailability, environment }));
    } catch {
      // Ignore send errors here; close/failure handler owns recovery.
    }
  }

  private rescheduleProbeTimer(probe: ActiveProbe): void {
    if (probe.timer) clearTimeout(probe.timer);
    const delayMs = Math.max(0, probe.deadlineAt - Date.now());
    probe.timer = setTimeout(() => {
      if (this.activeProbe !== probe || probe.generation !== this.generation) return;
      if (probe.toleratesMiss) {
        probe.toleratesMiss = false;
        this.sendPing();
        probe.deadlineAt = Date.now() + CONNECTION_PROBE_TIMEOUT_MS;
        this.rescheduleProbeTimer(probe);
        return;
      }
      this.clearProbe();
      this.replaceConnection({
        resetBackoff: true,
        reason: 'Client reconnecting',
        ignoreOffline: true,
      });
    }, delayMs);
  }

  private startSilentSocketCheck(probe: ActiveProbe): void {
    if (!this.options.checkHost) return;
    probe.silentAbort.abort();
    const abortController = new AbortController();
    probe.silentAbort = abortController;
    probe.silentStarted = true;
    probe.silentCheckStartedAt = Date.now();
    if (probe.silentTimer) clearTimeout(probe.silentTimer);
    probe.silentTimer = setTimeout(() => {
      if (
        this.activeProbe !== probe
        || probe.generation !== this.generation
        || abortController.signal.aborted
      ) {
        return;
      }
      probe.framesBeforeSilentCheck = this.inboundFrames;
      void this.runSilentHostCheckLoop(probe, abortController.signal);
    }, SILENT_SOCKET_CHECK_AFTER_MS);
  }

  private async runSilentHostCheckLoop(probe: ActiveProbe, signal: AbortSignal): Promise<void> {
    const checkHost = this.options.checkHost;
    if (!checkHost) return;
    const framesBefore = probe.framesBeforeSilentCheck ?? this.inboundFrames;
    while (
      this.activeProbe === probe
      && probe.generation === this.generation
      && !signal.aborted
    ) {
      if (this.inboundFrames > framesBefore) {
        this.clearProbe();
        return;
      }
      let answered = false;
      try {
        answered = await checkHost(signal);
      } catch {
        answered = false;
      }
      if (
        this.activeProbe !== probe
        || probe.generation !== this.generation
        || signal.aborted
      ) {
        return;
      }
      if (this.inboundFrames > framesBefore) {
        this.clearProbe();
        return;
      }
      if (!answered) {
        await this.sleepAbortable(SILENT_SOCKET_RECHECK_EVERY_MS, signal);
        continue;
      }
      const route = this.currentRouteKind();
      const answersQuickly = route === 'loopback' || route === 'lan';
      if (!answersQuickly && !probe.longResume) {
        const silentFor = Date.now() - probe.silentCheckStartedAt;
        const remaining = REMOTE_SILENT_SOCKET_AFTER_MS - silentFor;
        if (remaining > 0) {
          await this.sleepAbortable(remaining, signal);
          if (
            this.activeProbe !== probe
            || probe.generation !== this.generation
            || signal.aborted
          ) {
            return;
          }
        }
      }
      if (this.inboundFrames > framesBefore) {
        this.clearProbe();
        return;
      }
      this.clearProbe();
      this.replaceConnection({
        resetBackoff: true,
        reason: 'Client reconnecting',
        ignoreOffline: true,
      });
      return;
    }
  }

  private notifyProbeFrame(): void {
    const probe = this.activeProbe;
    if (!probe || probe.generation !== this.generation) return;
    this.clearProbe();
  }

  private clearProbe(): void {
    const probe = this.activeProbe;
    if (!probe) return;
    this.activeProbe = undefined;
    if (probe.timer) clearTimeout(probe.timer);
    if (probe.silentTimer) clearTimeout(probe.silentTimer);
    probe.silentAbort.abort();
  }

  private sleepAbortable(ms: number, signal: AbortSignal): Promise<void> {
    if (signal.aborted || ms <= 0) return Promise.resolve();
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        signal.removeEventListener('abort', onAbort);
        resolve();
      }, ms);
      const onAbort = () => {
        clearTimeout(timer);
        signal.removeEventListener('abort', onAbort);
        resolve();
      };
      signal.addEventListener('abort', onAbort, { once: true });
    });
  }

  private startAttemptOrPark(options: { reconnecting: boolean; ignoreOffline: boolean }): void {
    if (!this.shouldReconnect) return;
    if (!options.ignoreOffline && this.effectiveNetwork() === 'offline') {
      this.parkOffline('Network offline');
      return;
    }
    void this.open(options.reconnecting, options.ignoreOffline);
  }

  private parkOffline(error: string): void {
    this.generation += 1;
    this.clearTimers();
    this.clearProbe();
    this.ready = false;
    this.clearSubscribeAckTracking();
    this.demoteSubscriptionsOnDisconnect();
    this.endpointBinding?.onDisconnected?.();
    this.closeSocketCleanly(1000, 'Network offline');
    this.updateTransportState({
      phase: 'offline',
      stage: null,
      attempt: this.failureCount + 1,
      generation: this.generation,
      retryAt: null,
      error,
      blockedReason: undefined,
      network: this.effectiveNetwork(),
    }, this.hasEverConnected ? 'reconnecting' : 'disconnected');
  }

  private replaceConnection(options: {
    resetBackoff: boolean;
    reason: string;
    ignoreOffline: boolean;
  }): void {
    this.reconnectWhenSocketOpens = false;
    this.endpointRefreshQueued = false;
    this.generation += 1;
    this.clearTimers();
    this.clearProbe();
    this.ready = false;
    if (options.resetBackoff) this.failureCount = 0;
    this.clearSubscribeAckTracking();
    this.demoteSubscriptionsOnDisconnect();
    this.endpointBinding?.onDisconnected?.();
    this.closeSocketCleanly(1000, options.reason);
    if (!this.shouldReconnect) return;
    this.startAttemptOrPark({ reconnecting: true, ignoreOffline: options.ignoreOffline });
  }

  private closeSocketCleanly(code: number, reason: string): void {
    const socket = this.socket;
    this.socket = undefined;
    if (!socket) return;
    socket.onopen = null;
    socket.onmessage = null;
    socket.onerror = null;
    socket.onclose = null;
    socket.close(code, reason);
  }

  private async open(reconnecting: boolean, ignoreOffline: boolean): Promise<void> {
    if (!this.shouldReconnect) return;
    if (!ignoreOffline && this.effectiveNetwork() === 'offline') {
      this.parkOffline('Network offline');
      return;
    }

    const generation = ++this.generation;
    const attempt = this.failureCount + 1;
    const timeoutMs = this.options.connectionTimeoutMs ?? CONNECTION_ESTABLISHMENT_TIMEOUT_MS;
    const ticketAbort = new AbortController();
    this.ticketAbort?.abort();
    this.ticketAbort = ticketAbort;

    let socket: RealtimeWebSocket | undefined;
    let closed = false;
    let established = false;
    let messageQueue: Promise<void> | undefined;

    const failAttempt = (error: string, blockedReason?: TransportBlockedReason) => {
      if (closed || generation !== this.generation) return;
      closed = true;
      this.clearConnectionTimer();
      this.clearStabilityTimer();
      this.clearProbe();
      ticketAbort.abort();
      if (this.ticketAbort === ticketAbort) this.ticketAbort = undefined;
      const wasConnected = established;
      const connectedForMs = wasConnected ? Date.now() - this.connectedAt : 0;
      this.ready = false;
      this.offeredCapabilities.clear();
      this.clearSubscribeAckTracking();
      this.demoteSubscriptionsOnDisconnect();
      this.endpointBinding?.onDisconnected?.();
      this.clearHeartbeat();
      if (this.socket === socket) this.socket = undefined;
      if (socket) {
        socket.onopen = null;
        socket.onmessage = null;
        socket.onerror = null;
        socket.onclose = null;
        socket.close(4000, error.slice(0, 120));
      }

      if (wasConnected && connectedForMs >= BACKOFF_RESET_AFTER_MS) {
        this.failureCount = 0;
      }

      if (!this.shouldReconnect) {
        this.updateTransportState({
          phase: 'available',
          stage: null,
          attempt: 0,
          generation: this.generation,
          retryAt: null,
          error: undefined,
          blockedReason: undefined,
          network: this.effectiveNetwork(),
        }, 'disconnected');
        return;
      }

      if (blockedReason) {
        this.updateTransportState({
          phase: 'blocked',
          stage: null,
          attempt,
          generation: this.generation,
          retryAt: null,
          error,
          blockedReason,
          network: this.effectiveNetwork(),
        }, 'error');
        return;
      }

      if (!ignoreOffline && this.effectiveNetwork() === 'offline') {
        this.parkOffline(error);
        return;
      }

      this.scheduleReconnect(error, wasConnected);
    };

    this.connectionTimer = setTimeout(() => failAttempt('Realtime connection timed out'), timeoutMs);
    this.updateTransportState({
      phase: 'connecting',
      stage: 'preparing',
      attempt,
      generation,
      retryAt: null,
      error: undefined,
      blockedReason: undefined,
      network: this.effectiveNetwork(),
    }, reconnecting || this.hasEverConnected || attempt > 1 ? 'reconnecting' : 'connecting');

    try {
      const [issuedTicket, endpoint] = await Promise.all([
        this.options.issueTicket(ticketAbort.signal),
        this.endpointBinding?.createHello(),
      ]);
      if (closed || !this.shouldReconnect || generation !== this.generation) return;
      this.endpointAvailability = endpoint?.availability;
      this.environment = undefined;
      this.environmentAcknowledged = false;
      const ticket = issuedTicket.ticket;
      if (REALTIME_PROTOCOL_VERSION < issuedTicket.realtime.minVersion) {
        throw new RealtimeConnectionError('CLIENT_UPDATE_REQUIRED', false, 'unsupported');
      }
      if (REALTIME_PROTOCOL_VERSION > issuedTicket.realtime.maxVersion) {
        throw new RealtimeConnectionError('GATEWAY_UPDATE_REQUIRED', false, 'unsupported');
      }
      const capabilities = REALTIME_CAPABILITIES.filter((capability) =>
        issuedTicket.realtime.capabilities.includes(capability));
      if (endpoint && !capabilities.includes(ENDPOINT_V3_CAPABILITY)) {
        throw new RealtimeConnectionError('GATEWAY_UPDATE_REQUIRED', false, 'unsupported');
      }
      if (closed || !this.shouldReconnect || generation !== this.generation) return;

      this.offeredCapabilities = new Set(capabilities);
      this.updateTransportState({
        phase: 'connecting',
        stage: 'opening',
        attempt,
        generation,
        retryAt: null,
        error: undefined,
        blockedReason: undefined,
        network: this.effectiveNetwork(),
      });

      socket = this.options.createWebSocket(this.options.getWebSocketUrl());
      this.socket = socket;
      socket.onopen = () => {
        if (closed || generation !== this.generation) return;
        if (this.reconnectWhenSocketOpens) {
          this.reconnect();
          return;
        }
        this.clearSubscribeAckTracking();
        const subscriptions: RealtimeSubscription[] = [];
        const helloEntries: Array<{ topic: string; subGen: number; afterSeq: number | undefined }> = [];
        for (const [topic, afterSeq] of this.desiredSubscriptions.entries()) {
          const requestedAfterSeq = this.cursors.get(topic) ?? afterSeq;
          const subGen = this.subscriptionGenerations.get(topic) ?? 0;
          helloEntries.push({ topic, subGen, afterSeq: requestedAfterSeq });
          subscriptions.push({ topic, afterSeq: requestedAfterSeq });
        }
        this.recentSubscribeBatch = subscriptions.map((sub) => sub.topic);
        this.updateTransportState({
          phase: 'connecting',
          stage: 'synchronizing',
          attempt,
          generation,
          retryAt: null,
          error: undefined,
          blockedReason: undefined,
          network: this.effectiveNetwork(),
        });
        if (closed || generation !== this.generation || this.socket !== socket || !socket || socket.readyState !== 1) return;
        this.send(this.clientMessage('realtime.hello', {
          ticket,
          ...(issuedTicket.connectionProof ? { connectionProof: issuedTicket.connectionProof } : {}),
          clientId: this.options.clientId,
          clientKind: this.options.clientKind,
          subscriptions,
          ...(capabilities.length ? { capabilities } : {}),
          ...(endpoint ? { endpoint } : {}),
        }));
        for (const entry of helloEntries) {
          this.helloSubscriptionGenerations.set(entry.topic, entry.subGen);
          const queue = this.pendingSubscribeAcks.get(entry.topic) ?? [];
          queue.push({ subGen: entry.subGen, afterSeq: entry.afterSeq });
          this.pendingSubscribeAcks.set(entry.topic, queue);
        }
      };
      socket.onmessage = (event) => {
        if (closed || generation !== this.generation) return;
        const process = () => {
          if (closed || generation !== this.generation) return;
          return this.handleServerMessage(frameText(event.data), generation, () => {
            established = true;
          });
        };
        if (!messageQueue) {
          try {
            const pending = process();
            if (!pending) return;
            const current = pending
              .catch((error) => failAttempt(
                error instanceof Error ? error.message : 'Invalid realtime server message',
                classifyBlockedError(error),
              ))
              .then(() => undefined);
            messageQueue = current;
            void current.finally(() => {
              if (messageQueue === current) messageQueue = undefined;
            });
          } catch (error) {
            failAttempt(
              error instanceof Error ? error.message : 'Invalid realtime server message',
              classifyBlockedError(error),
            );
          }
          return;
        }
        const current = messageQueue
          .then(process)
          .catch((error) => failAttempt(
            error instanceof Error ? error.message : 'Invalid realtime server message',
            classifyBlockedError(error),
          ))
          .then(() => undefined);
        messageQueue = current;
        void current.finally(() => {
          if (messageQueue === current) messageQueue = undefined;
        });
      };
      // Browsers report `error` immediately before `close`. Wait for `close` so
      // its code and reason can decide whether reconnecting is safe.
      socket.onerror = () => {};
      socket.onclose = (event) => {
        const reason = event.reason || `WebSocket closed (${event.code ?? 0})`;
        if (event.code === 4401 && /endpoint/i.test(reason)) {
          this.endpointBinding?.onAuthenticationFailed?.(reason);
        }
        failAttempt(
          reason,
          classifyBlockedCloseCode(event.code, event.reason),
        );
      };
    } catch (error) {
      failAttempt(
        error instanceof Error ? error.message : 'Realtime connection failed',
        classifyBlockedError(error),
      );
    }
  }

  private handleServerMessage(
    text: string,
    attemptGeneration: number,
    markEstablished: () => void,
  ): void | Promise<void> {
    if (attemptGeneration !== this.generation) return;
    const message = parseServerRealtimeMessage(JSON.parse(text));
    this.lastServerMessageAt = Date.now();
    this.inboundFrames += 1;
    this.notifyProbeFrame();

    if (message.kind === 'realtime.pong') {
      if (this.environment && message.payload.environmentSequence === this.environment.sequence) {
        this.environmentAcknowledged = true;
      }
      return;
    }

    if (message.kind === 'realtime.ready') {
      const negotiated = message.payload.negotiatedCapabilities ?? [];
      if (negotiated.some((capability) => !this.offeredCapabilities.has(capability as RealtimeCapability))) {
        throw new Error('Realtime server negotiated a capability the client did not offer');
      }
      markEstablished();
      this.hasEverConnected = true;
      this.connectedAt = Date.now();
      this.clearConnectionTimer();
      this.ticketAbort = undefined;
      this.armStabilityTimer(attemptGeneration);
      this.reconcileMidHandshakeSubscriptions();
      this.ready = true;
      for (const topic of this.desiredSubscriptions.keys()) {
        const prev = this.subscriptionStates.get(topic);
        this.setSubscriptionState(topic, {
          status: 'synchronizing',
          cursor: prev?.cursor,
          error: undefined,
          hasData: prev?.hasData ?? false,
        });
      }
      this.updateTransportState({
        phase: 'connected',
        stage: null,
        attempt: this.transportState.attempt,
        generation: attemptGeneration,
        retryAt: null,
        error: undefined,
        blockedReason: undefined,
        network: this.effectiveNetwork(),
      }, 'connected');
      this.options.onCapabilities?.(negotiated as RealtimeCapability[]);
      if (message.payload.endpoint) {
        this.endpointBinding?.onReady(message.payload.endpoint);
        if (this.endpointBinding?.getHeartbeat || this.endpointBinding?.getEnvironment) this.sendPing();
      }
      this.clearHeartbeat();
      this.heartbeatTimer = setInterval(() => {
        if (!this.ready || attemptGeneration !== this.generation) return;
        if (Date.now() - this.lastServerMessageAt >= message.payload.heartbeatTimeoutMs) {
          this.replaceConnection({
            resetBackoff: false,
            reason: 'Client reconnecting',
            ignoreOffline: false,
          });
          return;
        }
        this.sendPing();
      }, message.payload.heartbeatIntervalMs);
      return;
    }

    if (message.kind === 'realtime.event') {
      const { topic, seq } = message.payload;
      const expectedSubGen = this.subscriptionGenerations.get(topic);
      if (expectedSubGen !== undefined && this.pendingRewindSubGens.get(topic) === expectedSubGen) {
        return;
      }
      const cursor = this.cursors.get(topic);
      if (cursor !== undefined && seq <= cursor) return;
      const commit = (applied: boolean | void) => {
        if (applied === false) return;
        if (
          attemptGeneration !== this.generation
          || expectedSubGen !== this.subscriptionGenerations.get(topic)
          || !this.desiredSubscriptions.has(topic)
        ) {
          return;
        }
        this.cursors.set(topic, seq);
        const prev = this.subscriptionStates.get(topic);
        this.setSubscriptionState(topic, {
          status: prev?.status ?? 'live',
          cursor: seq,
          error: undefined,
          hasData: true,
        });
      };

      const recordFailure = (error: unknown) => {
        if (
          attemptGeneration === this.generation
          && expectedSubGen === this.subscriptionGenerations.get(topic)
          && this.desiredSubscriptions.has(topic)
        ) {
          const prev = this.subscriptionStates.get(topic);
          const errMsg = error instanceof Error ? error.message : String(error);
          this.setSubscriptionState(topic, {
            status: prev?.hasData ? 'cached' : 'empty',
            cursor: this.cursors.get(topic),
            error: errMsg,
            hasData: prev?.hasData ?? false,
          });
        }
      };

      let result: void | boolean | Promise<void | boolean>;
      try {
        result = this.options.onEvent?.(message.payload);
      } catch (error) {
        recordFailure(error);
        return;
      }
      if (isThenable<boolean | void>(result)) {
        return Promise.resolve(result).then(
          (applied) => {
            commit(applied);
          },
          (error) => {
            recordFailure(error);
          },
        );
      }
      commit(result);
      return;
    }

    if (message.kind === 'realtime.subscribed') {
      const { topic, cursor } = message.payload;
      const queue = this.pendingSubscribeAcks.get(topic);
      const acked = queue?.shift();
      if (queue && queue.length === 0) {
        this.pendingSubscribeAcks.delete(topic);
      }
      const currentSubGen = this.subscriptionGenerations.get(topic);
      if (
        attemptGeneration !== this.generation
        || !this.desiredSubscriptions.has(topic)
        || (acked !== undefined && acked.subGen !== currentSubGen)
      ) {
        if (
          attemptGeneration === this.generation
          && acked !== undefined
          && acked.subGen !== currentSubGen
          && acked.afterSeq !== undefined
          && acked.afterSeq !== cursor
          && !topic.startsWith('tool-output:')
        ) {
          this.pushSupersededSubscribeAck(topic, {
            subGen: acked.subGen,
            afterSeq: acked.afterSeq,
            expectedEarliestSeq: cursor + 1,
          });
        }
        return;
      }
      const currentExpectedEarliestSeq =
        acked !== undefined
        && acked.afterSeq !== undefined
        && acked.afterSeq !== cursor
        && !topic.startsWith('tool-output:')
          ? cursor + 1
          : undefined;
      if (currentExpectedEarliestSeq !== undefined) {
        const supersededList = this.supersededSubscribeAcks.get(topic);
        if (supersededList && supersededList.length > 0) {
          const remaining = supersededList.filter(
            (entry) =>
              !(entry.afterSeq === acked!.afterSeq && entry.expectedEarliestSeq === currentExpectedEarliestSeq),
          );
          if (remaining.length === 0) {
            this.supersededSubscribeAcks.delete(topic);
          } else {
            this.supersededSubscribeAcks.set(topic, remaining);
          }
        }
      }
      this.pendingPostAckGaps.delete(topic);
      if (this.pendingRewindSubGens.get(topic) === currentSubGen) {
        this.pendingRewindSubGens.delete(topic);
      }
      if (
        acked !== undefined
        && acked.afterSeq !== undefined
        && acked.afterSeq !== cursor
        && !topic.startsWith('tool-output:')
      ) {
        this.pendingPostAckGaps.set(topic, {
          subGen: acked.subGen,
          afterSeq: acked.afterSeq,
          expectedEarliestSeq: cursor + 1,
        });
      }
      const currentCursor = this.cursors.get(topic);
      const nextCursor = acked?.afterSeq !== undefined && cursor < acked.afterSeq
        ? cursor
        : currentCursor !== undefined
          ? Math.max(currentCursor, cursor)
          : cursor;
      this.cursors.set(topic, nextCursor);
      const prev = this.subscriptionStates.get(topic);
      this.setSubscriptionState(topic, {
        status: 'live',
        cursor: nextCursor,
        error: undefined,
        hasData: prev?.hasData ?? false,
      });
      this.options.onSubscribed?.(message.payload);
      return;
    }

    if (message.kind === 'realtime.gap') {
      const { topic, requestedSeq, earliestSeq, recoverable } = message.payload;
      if (attemptGeneration !== this.generation) return;
      const expectedSubGen = this.subscriptionGenerations.get(topic);
      const isDesired = this.desiredSubscriptions.has(topic);

      const supersededList = this.supersededSubscribeAcks.get(topic);
      if (supersededList && supersededList.length > 0) {
        const matchIndex = supersededList.findIndex(
          (entry) =>
            entry.subGen !== expectedSubGen
            && entry.afterSeq === requestedSeq
            && (entry.expectedEarliestSeq === undefined || entry.expectedEarliestSeq === earliestSeq),
        );
        if (matchIndex !== -1) {
          supersededList.splice(matchIndex, 1);
          if (supersededList.length === 0) {
            this.supersededSubscribeAcks.delete(topic);
          }
          return;
        }
      }

      const pendingPostAck = this.pendingPostAckGaps.get(topic);
      if (pendingPostAck && pendingPostAck.subGen === expectedSubGen) {
        this.pendingPostAckGaps.delete(topic);
      }

      const queue = this.pendingSubscribeAcks.get(topic);
      if (queue && queue.length > 0 && queue[0]?.afterSeq === requestedSeq) {
        if (!recoverable && earliestSeq === 1) {
          const acked = queue.shift();
          if (queue.length === 0) {
            this.pendingSubscribeAcks.delete(topic);
          }
          if (!isDesired || (acked !== undefined && acked.subGen !== expectedSubGen)) {
            return;
          }
        } else if (!isDesired || queue[0]!.subGen !== expectedSubGen) {
          queue.shift();
          if (queue.length === 0) {
            this.pendingSubscribeAcks.delete(topic);
          }
          return;
        }
      }

      if (!isDesired) return;

      if (this.pendingRewindSubGens.get(topic) === expectedSubGen) {
        this.pendingRewindSubGens.delete(topic);
      }

      const prev = this.subscriptionStates.get(topic);
      this.setSubscriptionState(topic, {
        status: 'synchronizing',
        cursor: prev?.cursor,
        error: undefined,
        hasData: prev?.hasData ?? false,
      });

      const finishGap = () => {
        if (
          attemptGeneration !== this.generation
          || expectedSubGen !== this.subscriptionGenerations.get(topic)
          || !this.desiredSubscriptions.has(topic)
        ) {
          return;
        }
        const committedCursor = earliestSeq - 1;
        this.cursors.set(topic, committedCursor);
        const latest = this.subscriptionStates.get(topic);
        this.setSubscriptionState(topic, {
          status: 'live',
          cursor: committedCursor,
          error: undefined,
          hasData: latest?.hasData ?? false,
        });
      };

      const failGap = (error: unknown) => {
        if (
          attemptGeneration !== this.generation
          || expectedSubGen !== this.subscriptionGenerations.get(topic)
          || !this.desiredSubscriptions.has(topic)
        ) {
          return;
        }
        const latest = this.subscriptionStates.get(topic);
        const errMsg = error instanceof Error ? error.message : String(error);
        this.setSubscriptionState(topic, {
          status: latest?.hasData ? 'cached' : 'empty',
          cursor: this.cursors.get(topic),
          error: errMsg,
          hasData: latest?.hasData ?? false,
        });
      };

      let pending: void | Promise<void>;
      try {
        pending = this.options.onGap?.(message.payload);
      } catch (error) {
        failGap(error);
        return;
      }
      if (isThenable<void>(pending)) {
        return Promise.resolve(pending).then(finishGap, failGap);
      }
      finishGap();
      return;
    }

    if (message.kind === 'browser.preview') {
      this.options.onBrowserPreview?.(message.payload);
      return;
    }

    if (message.kind === 'realtime.error') {
      const blockedReason = classifyBlockedProtocolErrorCode(message.payload.code);
      if (blockedReason) {
        this.options.onProtocolError?.({
          code: message.payload.code,
          message: message.payload.message,
        });
        throw new RealtimeConnectionError(
          message.payload.message || message.payload.code,
          false,
          blockedReason,
        );
      }
      const topic = inferErrorTopic(message.payload.message, this.recentSubscribeBatch);
      const targets = topic
        ? [topic]
        : [...this.subscriptionStates.entries()]
          .filter(([, state]) => state.status === 'synchronizing')
          .map(([t]) => t);
      for (const targetTopic of targets) {
        this.pendingPostAckGaps.delete(targetTopic);
        this.pendingRewindSubGens.delete(targetTopic);
        const queue = this.pendingSubscribeAcks.get(targetTopic);
        if (queue && queue.length > 0) {
          queue.shift();
          if (queue.length === 0) {
            this.pendingSubscribeAcks.delete(targetTopic);
          }
        }
        const prev = this.subscriptionStates.get(targetTopic);
        if (!prev) continue;
        this.setSubscriptionState(targetTopic, {
          status: prev.hasData ? 'cached' : 'empty',
          cursor: prev.cursor,
          error: message.payload.message,
          hasData: prev.hasData,
        });
      }
      this.options.onProtocolError?.({
        code: message.payload.code,
        message: message.payload.message,
        ...(topic ? { topic } : {}),
      });
      return;
    }

    if (message.kind === 'endpoint.message') {
      this.endpointBinding?.onMessage(message.payload);
      this.options.onEndpointMessage?.(message.payload);
    }
  }

  private reconcileMidHandshakeSubscriptions(): void {
    const topicsToUnsubscribe: string[] = [];
    for (const topic of this.helloSubscriptionGenerations.keys()) {
      if (!this.desiredSubscriptions.has(topic)) {
        topicsToUnsubscribe.push(topic);
      }
    }

    const subscriptionsToSend: Array<{ subGen: number; sub: RealtimeSubscription }> = [];
    for (const [topic, afterSeq] of this.desiredSubscriptions.entries()) {
      const currentSubGen = this.subscriptionGenerations.get(topic) ?? 0;
      if (this.helloSubscriptionGenerations.get(topic) !== currentSubGen) {
        const requestedAfterSeq = this.cursors.get(topic) ?? afterSeq;
        subscriptionsToSend.push({
          subGen: currentSubGen,
          sub: { topic, afterSeq: requestedAfterSeq },
        });
      }
    }

    this.helloSubscriptionGenerations.clear();

    if (topicsToUnsubscribe.length > 0) {
      this.send(this.clientMessage('realtime.unsubscribe', { topics: topicsToUnsubscribe }));
    }
    if (subscriptionsToSend.length > 0 && this.socket?.readyState === 1) {
      const wireSubs = subscriptionsToSend.map((item) => item.sub);
      this.recentSubscribeBatch = wireSubs.map((sub) => sub.topic);
      this.sendSubscriptions(wireSubs);
      for (const item of subscriptionsToSend) {
        const queue = this.pendingSubscribeAcks.get(item.sub.topic) ?? [];
        queue.push({ subGen: item.subGen, afterSeq: item.sub.afterSeq });
        this.pendingSubscribeAcks.set(item.sub.topic, queue);
      }
    }
  }

  private promotePendingPostAckGap(topic: string): void {
    const pending = this.pendingPostAckGaps.get(topic);
    if (!pending) return;
    this.pendingPostAckGaps.delete(topic);
    this.pushSupersededSubscribeAck(topic, pending);
  }

  private pushSupersededSubscribeAck(
    topic: string,
    entry: { subGen: number; afterSeq: number | undefined; expectedEarliestSeq?: number },
  ): void {
    const supersededList = this.supersededSubscribeAcks.get(topic) ?? [];
    supersededList.push(entry);
    if (supersededList.length > 64) {
      supersededList.shift();
    }
    this.supersededSubscribeAcks.set(topic, supersededList);
  }

  private clearSubscribeAckTracking(): void {
    this.pendingSubscribeAcks.clear();
    this.supersededSubscribeAcks.clear();
    this.pendingPostAckGaps.clear();
    this.pendingRewindSubGens.clear();
    this.helloSubscriptionGenerations.clear();
  }

  private armStabilityTimer(expectedGeneration: number): void {
    this.clearStabilityTimer();
    this.stabilityTimer = setTimeout(() => {
      if (expectedGeneration !== this.generation || !this.ready) return;
      this.failureCount = 0;
    }, BACKOFF_RESET_AFTER_MS);
  }

  private clearStabilityTimer(): void {
    if (this.stabilityTimer) clearTimeout(this.stabilityTimer);
    this.stabilityTimer = undefined;
  }

  private demoteSubscriptionsOnDisconnect(): void {
    for (const [topic, state] of this.subscriptionStates.entries()) {
      if (state.status === 'live' || state.status === 'synchronizing') {
        this.setSubscriptionState(topic, {
          status: state.hasData ? 'cached' : 'empty',
          cursor: state.cursor,
          error: state.error,
          hasData: state.hasData,
        });
      }
    }
  }

  private setSubscriptionState(topic: string, next: SubscriptionState): void {
    const prev = this.subscriptionStates.get(topic);
    if (
      prev
      && prev.status === next.status
      && prev.cursor === next.cursor
      && prev.error === next.error
      && prev.hasData === next.hasData
    ) {
      return;
    }
    this.subscriptionStates.set(topic, next);
    this.options.onSubscriptionStateChange?.(topic, next);
  }

  private updateTransportState(next: TransportState, legacyOverride?: RealtimeConnectionState): void {
    this.transportState = next;
    this.options.onTransportStateChange?.(next);
    const nextLegacy = legacyOverride ?? this.projectLegacyState(next);
    const changed = nextLegacy !== this.legacyState;
    if (changed || (legacyOverride !== undefined && next.error !== undefined)) {
      this.legacyState = nextLegacy;
      this.options.onStateChange?.(nextLegacy, next.error);
    }
  }

  private projectLegacyState(state: TransportState): RealtimeConnectionState {
    switch (state.phase) {
      case 'available':
        return this.hasEverConnected ? 'disconnected' : 'idle';
      case 'offline':
        return this.hasEverConnected ? 'reconnecting' : 'disconnected';
      case 'connecting':
        return !this.hasEverConnected && state.attempt <= 1 ? 'connecting' : 'reconnecting';
      case 'backoff':
        return 'reconnecting';
      case 'connected':
        return 'connected';
      case 'blocked':
        return 'error';
    }
  }

  private sendSubscriptions(subscriptions: RealtimeSubscription[]): void {
    this.send(this.clientMessage('realtime.subscribe', { subscriptions }));
  }

  private clientMessage<T extends ClientRealtimeMessage['kind']>(
    kind: T,
    payload: Extract<ClientRealtimeMessage, { kind: T }>['payload'],
  ): Extract<ClientRealtimeMessage, { kind: T }> {
    const messageId = this.options.createMessageId?.() ?? globalThis.crypto?.randomUUID?.();
    if (!messageId) throw new Error('RealtimeClient requires createMessageId when crypto.randomUUID is unavailable');
    return {
      protocolVersion: REALTIME_PROTOCOL_VERSION,
      messageId,
      kind,
      sentAt: Date.now(),
      payload,
    } as Extract<ClientRealtimeMessage, { kind: T }>;
  }

  private send(message: ClientRealtimeMessage): void {
    if (!this.socket || this.socket.readyState !== 1) return;
    const data = JSON.stringify(message);
    const bytes = new TextEncoder().encode(data).byteLength;
    if (bytes > REALTIME_MAX_CLIENT_FRAME_BYTES) {
      throw new RealtimeFrameTooLargeError(bytes, REALTIME_MAX_CLIENT_FRAME_BYTES);
    }
    this.socket.send(data);
  }

  private scheduleReconnect(error: string, established: boolean): void {
    if (!this.shouldReconnect) return;
    const priorFailures = this.failureCount;
    this.failureCount += 1;
    const max = this.options.maxReconnectAttempts;
    if (max !== undefined && this.failureCount > max) {
      this.shouldReconnect = false;
      this.updateTransportState({
        phase: 'blocked',
        stage: null,
        attempt: this.failureCount,
        generation: this.generation,
        retryAt: null,
        error,
        blockedReason: 'configuration',
        network: this.effectiveNetwork(),
      }, 'error');
      return;
    }

    const delay = computeRetryDelayMs({
      failureCount: priorFailures,
      established,
    });
    const retryAt = Date.now() + delay;
    this.updateTransportState({
      phase: 'backoff',
      stage: null,
      attempt: this.failureCount,
      generation: this.generation,
      retryAt,
      error,
      blockedReason: undefined,
      network: this.effectiveNetwork(),
    }, 'reconnecting');

    this.clearReconnectTimer();
    const expectedGeneration = this.generation;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = undefined;
      if (expectedGeneration !== this.generation || !this.shouldReconnect) return;
      this.startAttemptOrPark({ reconnecting: true, ignoreOffline: false });
    }, delay);
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = undefined;
  }

  private clearHeartbeat(): void {
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    this.heartbeatTimer = undefined;
  }

  private clearTimers(): void {
    this.clearReconnectTimer();
    this.clearConnectionTimer();
    this.clearStabilityTimer();
    this.ticketAbort?.abort();
    this.ticketAbort = undefined;
    this.clearHeartbeat();
  }

  private clearConnectionTimer(): void {
    if (this.connectionTimer) clearTimeout(this.connectionTimer);
    this.connectionTimer = undefined;
  }
}
