import { connectionProof } from './requestProof';
import { XopcEndpointContextPublisher } from './endpointContext';
import { cancelDeviceDataTool, cancelAllDeviceDataTools } from './deviceDataTools';
import { cancelDeviceLocation, cancelAllDeviceLocations } from './deviceLocation';
import { cancelMobileAppTool } from './mobileAppToolBridge';
import { i18n } from '@kit.LocalizationKit';
import { XopcEndpointContext } from '../model/sessionCommand';
import { deviceToolCatalog, invokeDeviceTool } from './deviceTools';
import { connection, webSocket } from '@kit.NetworkKit';
import { BusinessError } from '@kit.BasicServicesKit';
import { hilog } from '@kit.PerformanceAnalysisKit';
import { XopcDeviceCrypto } from './deviceCrypto';
import { gatewaySession } from './gatewaySession';
import { xopcLinkTransport } from './xopcLinkNative';
import { gatewayWebSocketOrigin, XopcHttpError } from './transport';
import { xopcAppVersion } from '../common/appInfo';
import {
  BACKOFF_RESET_AFTER_MS, BlockedReason, classifyRouteKind, computeRetryDelayMs, ConnectingStage,
  endpointProof, isLoopbackOrigin, LONG_BACKGROUND_AFTER_MS, NetworkStatus, probeTimeoutMs,
  REMOTE_SILENT_SOCKET_AFTER_MS, resolveNetworkStatus, shouldTolerateProbeMiss,
  SILENT_SOCKET_CHECK_AFTER_MS, SILENT_SOCKET_RECHECK_EVERY_MS, TransportPhase, WakeupReason,
  XOPC_REALTIME_PROTOCOL_VERSION, XopcCursors, XopcSubscriptionState, XopcTransportState
} from '../common/realtimeProtocol';
import { APP_PROVIDER_ID, APP_PROVIDER_JSON } from '../common/deviceToolCatalog';
import { XopcNetworkEnvironment } from '../model/gateway';
import {
  XopcEndpointHello, XopcEndpointRegistration, XopcTicketRequest, XopcTicket, XopcPayload,
  XopcHello, XopcFrame, XopcTurnClaim, XopcReady, XopcEvent, XopcGap, XopcRealtimeError,
  XopcSubscriptions, XopcTopics, XopcSubscribed, XopcErrorEnvelope, XopcPingPayload
} from '../model/realtime';

interface XopcDeviceEndpointMessage { protocolVersion: number; type: string; payload: Object; }
interface XopcDeviceCancellation { invocationId: string; }
interface AppProviderAck { revision: number; accepted: boolean; }
interface AppProviderState { localId: string; catalogRevision: number; sequence: number; validForMs: number; reason: string; }
interface AppAvailability { availability: string; }
interface XopcDeviceEndpointFrame { protocolVersion: number; messageId: string; type: string; sentAt: number; payload: Object; }
interface XopcClarificationHealth { clarificationVersions?: number[]; }
interface XopcDeviceCompatibility { turnDeviceContextV1?: boolean; endpointEnvironmentV1?: boolean; deviceStateToolsV1?: boolean; deviceLocationTasksV1?: boolean; mobileDeviceDataToolsV1?: boolean; mobileExtendedDeviceDataToolsV1?: boolean; }

export class XopcRealtimeClient {
  private crypto: XopcDeviceCrypto = new XopcDeviceCrypto('endpoint-key');
  private socket?: webSocket.WebSocket;
  private socketOrigin: string = '';
  private generation: number = 0;
  private stopped: boolean = true;
  private ready: boolean = false;
  private providerAccepted: boolean = false;
  private providerSequence: number = 0;
  private reconnectTimer: number = -1;
  private heartbeatTimer: number = -1;
  private probeTimer: number = -1;
  private silentCheckTimer: number = -1;
  private stabilityTimer: number = -1;
  private networkLossTimer: number = -1;
  private pathChangeTimer: number = -1;
  private pathCapabilities?: string;
  private pathProperties?: string;
  private routeEvalTimer: number = -1;
  private errorRetryTimer: number = -1;
  private networkWatch?: connection.NetConnection;
  private networkId?: number;
  private state: string = 'offline';
  private transportPhase: TransportPhase = 'offline';
  private connectingStage?: ConnectingStage;
  private blockedReason?: BlockedReason;
  private lastError?: string;
  private retryAtMs?: number;
  private failureCount: number = 0;
  private sessionEstablished: boolean = false;
  private connectedAtMs: number = 0;
  private inboundFrames: number = 0;
  private backgroundedAt: number = 0;
  private suspendedFromBackground: boolean = false;
  private activeProbeSeq: number = 0;
  private activeProbeDeadlineMs: number = 0;
  private activeProbeToleratesMiss: boolean = false;
  private activeProbeTimeoutMs: number = 0;
  private activeProbeStartedAt: number = 0;
  private silentCheckRunning: boolean = false;
  private lastReceived: number = 0;
  private lastPingSent: number = 0;
  private lastProviderReport: number = 0;
  private lastReportedForeground?: boolean;
  private foregroundTimeoutMs: number = 45000;
  private backgroundTimeoutMs: number = 45000;
  private bootstrapCacheKey: string = '';
  private cachedCompatibility?: XopcDeviceCompatibility;
  private cachedClarificationV2: boolean = false;
  private claim?: XopcTurnClaim;
  private supportsDeviceContext: boolean = false;
  private clarificationV2: boolean = false;
  supportsClarificationV2(): boolean { return !!this.claim && this.clarificationV2; }
  private supportsEnvironment: boolean = false;
  private contextPublisher: XopcEndpointContextPublisher = new XopcEndpointContextPublisher((): string => this.crypto.uuid());

  environment(): XopcEndpointContext | undefined {
    if (!this.supportsDeviceContext || !this.claim) return undefined;
    return { version: 1, capturedAt: Date.now(), timezone: i18n.getTimeZone().getID(), locale: i18n.System.getSystemLocale() };
  }
  private cursors: XopcCursors = new XopcCursors();
  onState: (state: string) => void = (_state: string): void => {};
  onTransportState: (state: XopcTransportState) => void = (_state: XopcTransportState): void => {};
  onSubscriptionState: (state: XopcSubscriptionState) => void = (_state: XopcSubscriptionState): void => {};
  onEvent: (event: XopcEvent) => boolean | void = (_event: XopcEvent): void => {};
  onGap: (topic: string) => void | Promise<void> = (_topic: string): void => {};
  private sessionListeners: Set<(event: XopcEvent) => void> = new Set<(event: XopcEvent) => void>();
  private browserPreviewListeners: Set<(payload: Object) => void> = new Set<(payload: Object) => void>();
  private computerTakeoverListeners: Set<(payload: Object) => void> = new Set<(payload: Object) => void>();
  private takeoverSupported: boolean = false;
  private browserLiveListeners: Set<(event: XopcEvent) => void> = new Set<(event: XopcEvent) => void>();
  private eventListeners: Set<(event: XopcEvent) => void> = new Set<(event: XopcEvent) => void>();
  private gapListeners: Set<(topic: string) => void> = new Set<(topic: string) => void>();

  addEventListener(listener: (event: XopcEvent) => void): () => void {
    this.eventListeners.add(listener);
    return (): void => { this.eventListeners.delete(listener); };
  }

  addGapListener(listener: (topic: string) => void): () => void {
    this.gapListeners.add(listener);
    return (): void => { this.gapListeners.delete(listener); };
  }

  addSessionListener(listener: (event: XopcEvent) => void): () => void {
    this.sessionListeners.add(listener);
    return (): void => { this.sessionListeners.delete(listener); };
  }

  addBrowserPreviewListener(listener: (payload: Object) => void): () => void {
    this.browserPreviewListeners.add(listener);
    return (): void => { this.browserPreviewListeners.delete(listener); };
  }

  addBrowserLiveListener(listener: (event: XopcEvent) => void): () => void {
    this.browserLiveListeners.add(listener);
    return (): void => { this.browserLiveListeners.delete(listener); };
  }

  sendBrowserPreview(payload: Object): boolean {
    if (!this.ready || !this.socket) return false;
    this.send('browser.preview', payload);
    return true;
  }

  supportsComputerTakeover(): boolean { return this.ready && this.takeoverSupported; }

  addComputerTakeoverListener(listener: (payload: Object) => void): () => void {
    this.computerTakeoverListeners.add(listener);
    return (): void => { this.computerTakeoverListeners.delete(listener); };
  }

  sendComputerTakeover(payload: Object): boolean {
    if (!this.supportsComputerTakeover() || !this.socket) return false;
    this.send('computer.takeover', payload);
    return true;
  }

  activeClientId(): string {
    const profile = gatewaySession.currentProfile();
    return profile?.deviceId ? 'harmonyos:' + profile.deviceId : '';
  }

  private notifySessionListeners(event: XopcEvent): void {
    this.sessionListeners.forEach((listener: (ev: XopcEvent) => void): void => {
      try { listener(event); } catch (_) {}
    });
  }

  private notifyBrowserPreviewListeners(payload: Object): void {
    this.browserPreviewListeners.forEach((listener: (frame: Object) => void): void => {
      try { listener(payload); } catch (_) {}
    });
  }

  private notifyBrowserLiveListeners(event: XopcEvent): void {
    this.browserLiveListeners.forEach((listener: (ev: XopcEvent) => void): void => {
      try { listener(event); } catch (_) {}
    });
  }

  currentState(): string { return this.state; }
  inboundFrameCount(): number { return this.inboundFrames; }
  cursorSeq(topic: string): number | undefined { return this.cursors.seqOf(topic); }
  subscriptionState(topic: string): XopcSubscriptionState | undefined { return this.cursors.stateOf(topic); }

  private activeOriginSafe(): string {
    if (this.socketOrigin) return this.socketOrigin;
    try { return gatewaySession.activeOrigin(); } catch (_) { return ''; }
  }

  private isP2pProxyOrigin(origin: string): boolean {
    return origin.length > 0 && xopcLinkTransport.ownsProxyOrigin(origin);
  }

  private currentNetworkStatus(): NetworkStatus {
    const raw: NetworkStatus = this.networkId === 0
      ? 'offline'
      : this.networkId !== undefined && this.networkId > 0 ? 'online' : 'unknown';
    const origin = this.activeOriginSafe();
    return resolveNetworkStatus(raw, isLoopbackOrigin(origin, this.isP2pProxyOrigin(origin)));
  }

  currentTransportState(): XopcTransportState {
    return {
      phase: this.transportPhase,
      stage: this.connectingStage,
      generation: this.generation,
      networkStatus: this.currentNetworkStatus(),
      attempt: this.failureCount,
      retryAtMs: this.retryAtMs,
      blockedReason: this.blockedReason,
      lastError: this.lastError
    };
  }

  private setState(state: string): void {
    if (this.state === state) return;
    this.state = state;
    this.onState(state);
  }

  private emitTransportState(): void {
    this.onTransportState(this.currentTransportState());
  }

  private setTransport(
    phase: TransportPhase,
    legacyState?: string,
    stage?: ConnectingStage,
    blockedReason?: BlockedReason,
    lastError?: string,
    retryAtMs?: number
  ): void {
    this.transportPhase = phase;
    this.connectingStage = stage;
    this.blockedReason = blockedReason;
    this.lastError = lastError;
    this.retryAtMs = retryAtMs;
    this.emitTransportState();
    if (legacyState !== undefined) this.setState(legacyState);
  }

  start(ignoreOfflineOnce: boolean = false): void {
    if (!this.stopped) return;
    this.stopped = false;
    this.failureCount = 0;
    this.sessionEstablished = false;
    this.connectedAtMs = 0;
    this.blockedReason = undefined;
    this.lastError = undefined;
    this.retryAtMs = undefined;
    this.watchNetwork();
    void this.connect(false, ignoreOfflineOnce);
  }

  reconnect(): void {
    if (this.stopped) { this.start(true); return; }
    if (this.ready && this.socket) {
      this.probeRoute('retry-requested');
      return;
    }
    this.restartConnection(true, true);
  }

  notifyCredentialsChanged(): void {
    if (this.transportPhase === 'blocked' && this.blockedReason === 'authentication') {
      this.stopped = true;
      this.start(true);
    }
  }

  stop(): void {
    this.shutdown();
    this.setTransport('offline', 'offline');
  }

  private shutdown(): void {
    this.stopped = true;
    this.generation++;
    clearTimeout(this.reconnectTimer); this.reconnectTimer = -1;
    this.retryAtMs = undefined;
    this.stopNetworkWatch();
    this.release();
  }

  suspendForBackground(): void {
    this.suspendedFromBackground = true;
    if (!this.backgroundedAt) this.backgroundedAt = Date.now();
    if (!this.stopped) this.stop();
  }

  onAppForegroundChanged(foreground: boolean): void {
    if (!foreground) {
      if (!this.backgroundedAt) this.backgroundedAt = Date.now();
      this.clearProbe();
      if (this.ready && this.socket) {
        const availability: AppAvailability = { availability: 'background' };
        this.send('endpoint.availability_changed', availability);
        this.publishProviderState(true);
      }
      return;
    }
    const hiddenMs = this.backgroundedAt > 0 ? Date.now() - this.backgroundedAt : 0;
    const wasSuspended = this.suspendedFromBackground;
    this.backgroundedAt = 0;
    this.suspendedFromBackground = false;
    const reason: WakeupReason = (wasSuspended || hiddenMs >= LONG_BACKGROUND_AFTER_MS)
      ? 'application-active-long'
      : 'application-active';
    if (this.stopped) {
      if (this.state === 'offline' || this.state === 'network_offline') this.start();
      return;
    }
    const networkId = this.defaultNetworkId();
    if (this.networkWatch && networkId !== undefined && networkId !== this.networkId) {
      this.networkChanged(networkId);
    }
    if (this.reconnectTimer !== -1 || this.transportPhase === 'offline'
      || (this.transportPhase === 'connecting' && reason === 'application-active-long')) {
      this.restartConnection(true);
      return;
    }
    if (this.ready && this.socket) {
      const availability: AppAvailability = { availability: 'foreground' };
      this.send('endpoint.availability_changed', availability);
      this.publishProviderState(true);
      this.probeRoute(reason);
    }
  }

  private clearProbe(): void {
    this.activeProbeSeq++;
    clearTimeout(this.probeTimer); this.probeTimer = -1;
    clearTimeout(this.silentCheckTimer); this.silentCheckTimer = -1;
    this.silentCheckRunning = false;
    this.activeProbeDeadlineMs = 0;
    this.activeProbeToleratesMiss = false;
    this.activeProbeTimeoutMs = 0;
    this.activeProbeStartedAt = 0;
  }

  private armProbeTimer(waitMs: number): void {
    const generation = this.generation;
    const probeSeq = this.activeProbeSeq;
    const clampedWait = Math.max(0, waitMs);
    this.activeProbeDeadlineMs = Date.now() + clampedWait;
    clearTimeout(this.probeTimer);
    this.probeTimer = setTimeout((): void => {
      this.probeTimer = -1;
      if (generation !== this.generation || probeSeq !== this.activeProbeSeq || this.stopped) return;
      if (this.activeProbeToleratesMiss) {
        this.activeProbeToleratesMiss = false;
        this.lastPingSent = Date.now();
        const ping: XopcPingPayload = { availability: gatewaySession.isForeground() ? 'foreground' : 'background' };
        this.send('realtime.ping', ping);
        this.armProbeTimer(this.activeProbeTimeoutMs);
        return;
      }
      this.handleProbeFailure(false);
    }, clampedWait);
  }

  private scheduleSilentCheck(probeSeq: number, delayMs: number): void {
    const generation = this.generation;
    clearTimeout(this.silentCheckTimer);
    this.silentCheckTimer = setTimeout((): void => {
      this.silentCheckTimer = -1;
      if (generation !== this.generation || probeSeq !== this.activeProbeSeq || this.stopped || !this.ready) return;
      void this.runSilentSocketCheck(generation, probeSeq);
    }, delayMs);
  }

  private async runSilentSocketCheck(generation: number, probeSeq: number): Promise<void> {
    if (this.silentCheckRunning || generation !== this.generation || probeSeq !== this.activeProbeSeq || this.stopped || !this.ready) return;
    this.silentCheckRunning = true;
    const framesBefore = this.inboundFrames;
    try {
      await gatewaySession.request('/api/health');
    } catch (_) {
      if (generation !== this.generation || probeSeq !== this.activeProbeSeq || this.stopped || !this.ready) return;
      this.silentCheckRunning = false;
      if (this.probeTimer !== -1) this.scheduleSilentCheck(probeSeq, SILENT_SOCKET_RECHECK_EVERY_MS);
      return;
    }
    if (generation !== this.generation || probeSeq !== this.activeProbeSeq || this.stopped || !this.ready) return;
    this.silentCheckRunning = false;
    if (this.inboundFrames > framesBefore) return;
    const origin = this.activeOriginSafe();
    const isP2pLink = this.isP2pProxyOrigin(origin);
    const routeKind = classifyRouteKind(origin, isP2pLink);
    const answersQuickly = routeKind === 'loopback' || routeKind === 'lan';
    if (!answersQuickly) {
      const elapsed = Date.now() - this.activeProbeStartedAt;
      const remaining = REMOTE_SILENT_SOCKET_AFTER_MS - elapsed;
      if (remaining > 0) {
        clearTimeout(this.silentCheckTimer);
        this.silentCheckTimer = setTimeout((): void => {
          this.silentCheckTimer = -1;
          if (generation !== this.generation || probeSeq !== this.activeProbeSeq || this.stopped || !this.ready) return;
          if (this.inboundFrames > framesBefore) return;
          this.handleProbeFailure(true);
        }, remaining);
        return;
      }
    }
    this.handleProbeFailure(true);
  }

  private handleProbeFailure(hostAnswered: boolean): void {
    this.clearProbe();
    if (!hostAnswered && this.currentNetworkStatus() === 'offline') {
      this.generation++;
      clearTimeout(this.reconnectTimer); this.reconnectTimer = -1;
      this.retryAtMs = undefined;
      this.release();
      this.setTransport('offline', 'network_offline');
      return;
    }
    hilog.info(0x0000, 'XopcRealtime', 'Realtime route probe timed out, reconnecting');
    this.restartConnection(true, hostAnswered);
  }

  private probeRoute(reason: WakeupReason = 'application-active-probe'): void {
    if (!this.ready || !this.socket || this.stopped) return;
    const origin = this.activeOriginSafe();
    const isP2pLink = this.isP2pProxyOrigin(origin);
    const routeKind = classifyRouteKind(origin, isP2pLink);
    // An earlier probe may have only milliseconds left when a replacement network appears.
    if (reason === 'network-changed') this.clearProbe();
    const timeoutMs = probeTimeoutMs(reason, routeKind, this.currentNetworkStatus(), isP2pLink);
    const now = Date.now();
    const candidateDeadline = now + timeoutMs;
    if (this.probeTimer !== -1) {
      if (reason !== 'application-active') this.activeProbeToleratesMiss = false;
      if (candidateDeadline < this.activeProbeDeadlineMs) {
        this.activeProbeTimeoutMs = timeoutMs;
        this.armProbeTimer(candidateDeadline - now);
      }
      if (reason !== 'application-active' && !this.silentCheckRunning && this.silentCheckTimer === -1) {
        this.scheduleSilentCheck(this.activeProbeSeq, SILENT_SOCKET_CHECK_AFTER_MS);
      }
      return;
    }
    const probeSeq = ++this.activeProbeSeq;
    this.activeProbeStartedAt = now;
    this.activeProbeTimeoutMs = timeoutMs;
    this.activeProbeToleratesMiss = shouldTolerateProbeMiss(reason);
    this.armProbeTimer(timeoutMs);
    this.lastPingSent = now;
    const ping: XopcPingPayload = { availability: gatewaySession.isForeground() ? 'foreground' : 'background' };
    this.send('realtime.ping', ping);
    if (reason !== 'application-active') {
      this.scheduleSilentCheck(probeSeq, SILENT_SOCKET_CHECK_AFTER_MS);
    }
  }

  private defaultNetworkId(): number | undefined {
    try { return connection.getDefaultNetSync().netId; } catch (_) { return undefined; }
  }

  private classifyNetworkEnvironment(handle?: connection.NetHandle): XopcNetworkEnvironment {
    try {
      const target = handle ?? connection.getDefaultNetSync();
      if (!target || !target.netId) return 'offline';
      const caps = connection.getNetCapabilitiesSync(target);
      const types = caps.bearerTypes ?? [];
      if (types.includes(connection.NetBearType.BEARER_WIFI) || types.includes(connection.NetBearType.BEARER_ETHERNET)) {
        return 'wifi';
      }
      if (types.includes(connection.NetBearType.BEARER_CELLULAR)) {
        return 'cellular';
      }
      return 'other';
    } catch (_) {
      return this.currentNetworkStatus() === 'offline' ? 'offline' : 'other';
    }
  }

  private scheduleBestRouteEvaluation(environment: XopcNetworkEnvironment): void {
    clearTimeout(this.routeEvalTimer);
    this.routeEvalTimer = -1;
    if (environment === 'offline' || this.stopped) return;
    const generation = this.generation;
    const framesBefore = this.inboundFrames;
    this.routeEvalTimer = setTimeout((): void => {
      this.routeEvalTimer = -1;
      if (this.stopped || generation !== this.generation) return;
      void gatewaySession.evaluateBestRoute(environment, false).then((switched: boolean): void => {
        // A better HTTP route does not invalidate a socket that survived the handoff.
        if (switched && !this.stopped && generation === this.generation && this.inboundFrames === framesBefore) {
          this.probeRoute('retry-requested');
        }
      }).catch((_error: Error): void => {
        // The live socket probe owns recovery when route discovery fails.
      });
    }, 700);
  }

  private watchNetwork(): void {
    try {
      const watcher = connection.createNetConnection();
      this.networkWatch = watcher;
      this.networkId = this.defaultNetworkId();
      gatewaySession.updateNetworkEnvironment(this.classifyNetworkEnvironment());
      watcher.on('netAvailable', (handle: connection.NetHandle): void => {
        if (this.networkWatch !== watcher || !handle.netId) return;
        const recoveredDuringDebounce = this.networkLossTimer !== -1;
        clearTimeout(this.networkLossTimer); this.networkLossTimer = -1;
        this.networkChanged(handle.netId, handle, recoveredDuringDebounce);
      });
      watcher.on('netCapabilitiesChange', (info: connection.NetCapabilityInfo): void => {
        if (this.networkWatch !== watcher || !info.netHandle.netId || info.netHandle.netId !== this.networkId) return;
        const validated = info.netCap.networkCap?.includes(connection.NetCap.NET_CAPABILITY_VALIDATED) === true;
        const signature = info.netCap.bearerTypes.slice().sort().join(',') + '/' + String(validated);
        if (this.pathCapabilities !== undefined && this.pathCapabilities !== signature) {
          this.schedulePathChange(watcher, info.netHandle);
        }
        this.pathCapabilities = signature;
      });
      watcher.on('netConnectionPropertiesChange', (info: connection.NetConnectionPropertyInfo): void => {
        if (this.networkWatch !== watcher || !info.netHandle.netId || info.netHandle.netId !== this.networkId) return;
        const properties = info.connectionProperties;
        const addresses = properties.linkAddresses.map((link: connection.LinkAddress): string =>
          link.address.address + '/' + link.prefixLength).sort();
        const gateways = properties.routes.filter((route: connection.RouteInfo): boolean => route.isDefaultRoute)
          .map((route: connection.RouteInfo): string => route.gateway.address).sort();
        const dns = properties.dnses.map((item: connection.NetAddress): string => item.address).sort();
        const signature = properties.interfaceName + '|' + addresses.join(',') + '|' + gateways.join(',') + '|' + dns.join(',');
        if (this.pathProperties !== undefined && this.pathProperties !== signature) {
          this.schedulePathChange(watcher, info.netHandle);
        }
        this.pathProperties = signature;
      });
      watcher.on('netLost', (handle: connection.NetHandle): void => {
        if (this.networkWatch !== watcher || (this.networkId !== undefined && handle.netId !== this.networkId)) return;
        this.checkNetworkAfterLoss(watcher);
      });
      watcher.on('netUnavailable', (): void => { this.checkNetworkAfterLoss(watcher); });
      watcher.register((error: BusinessError): void => {
        if (this.networkWatch !== watcher) {
          if (!error) this.unregisterNetworkWatch(watcher);
        } else if (error) {
          this.stopNetworkWatch();
          if (this.state === 'network_offline') this.restartConnection(true);
        }
      });
    } catch (_) { this.stopNetworkWatch(); }
  }

  private schedulePathChange(watcher: connection.NetConnection, handle: connection.NetHandle): void {
    if (this.pathChangeTimer !== -1) return;
    this.pathChangeTimer = setTimeout((): void => {
      this.pathChangeTimer = -1;
      if (this.networkWatch !== watcher || this.networkId !== handle.netId || this.networkLossTimer !== -1) return;
      this.networkChanged(handle.netId, handle, true);
    }, 250);
  }

  private clearPathState(): void {
    clearTimeout(this.pathChangeTimer); this.pathChangeTimer = -1;
    this.pathCapabilities = undefined;
    this.pathProperties = undefined;
  }

  private checkNetworkAfterLoss(watcher: connection.NetConnection): void {
    if (this.networkWatch !== watcher) return;
    // HarmonyOS can deliver netLost immediately before the replacement network becomes available.
    clearTimeout(this.networkLossTimer);
    this.networkLossTimer = setTimeout((): void => {
      this.networkLossTimer = -1;
      const next = this.defaultNetworkId() ?? 0;
      this.networkChanged(next, undefined, next > 0);
    }, 400);
  }

  private networkChanged(id: number, handle?: connection.NetHandle, pathChanged: boolean = false): void {
    if (id === this.networkId && !pathChanged) return;
    if (id !== this.networkId) this.clearPathState();
    clearTimeout(this.pathChangeTimer); this.pathChangeTimer = -1;
    const previous = this.networkId;
    this.networkId = id;
    const environment: XopcNetworkEnvironment = id === 0 ? 'offline' : this.classifyNetworkEnvironment(handle);
    gatewaySession.updateNetworkEnvironment(environment);
    if (xopcLinkTransport.hasActiveRuntime()) {
      xopcLinkTransport.scheduleNetworkChanged();
    }
    const status = this.currentNetworkStatus();
    if (status === 'offline') {
      clearTimeout(this.routeEvalTimer); this.routeEvalTimer = -1;
      if (this.ready && this.socket) {
        this.probeRoute('network-changed');
      } else {
        this.generation++;
        clearTimeout(this.reconnectTimer); this.reconnectTimer = -1;
        this.retryAtMs = undefined;
        this.release();
        this.setTransport('offline', 'network_offline');
      }
      return;
    }
    if (this.ready && this.socket) {
      this.probeRoute('network-changed');
      this.scheduleBestRouteEvaluation(environment);
    } else if (previous !== undefined || this.reconnectTimer !== -1 || this.transportPhase === 'offline') {
      this.restartConnection(true);
    }
  }

  private unregisterNetworkWatch(watcher: connection.NetConnection): void {
    try { watcher.unregister((_error: BusinessError): void => {}); } catch (_) {}
  }

  private stopNetworkWatch(): void {
    this.clearPathState();
    clearTimeout(this.networkLossTimer); this.networkLossTimer = -1;
    clearTimeout(this.routeEvalTimer); this.routeEvalTimer = -1;
    const watcher = this.networkWatch;
    this.networkWatch = undefined; this.networkId = undefined;
    if (watcher) this.unregisterNetworkWatch(watcher);
  }

  private restartConnection(resetBackoff: boolean = true, ignoreOfflineOnce: boolean = false): void {
    this.generation++;
    clearTimeout(this.reconnectTimer); this.reconnectTimer = -1;
    this.retryAtMs = undefined;
    this.release();
    if (resetBackoff) {
      this.failureCount = 0;
      this.sessionEstablished = false;
      this.connectedAtMs = 0;
    }
    void this.connect(true, ignoreOfflineOnce);
  }

  reset(): void {
    this.clearBootstrapCache();
    this.stop();
    this.cursors.clear();
  }

  private clearBootstrapCache(): void {
    this.bootstrapCacheKey = '';
    this.cachedCompatibility = undefined;
    this.cachedClarificationV2 = false;
  }

  async forgetIdentity(): Promise<void> { this.reset(); await this.crypto.clearKey(); }

  turnClaim(): XopcTurnClaim {
    if (!this.ready || !this.claim) throw new Error('REALTIME_NOT_READY');
    return this.claim;
  }

  subscribe(topic: string): void {
    if (this.cursors.has(topic)) return;
    this.cursors.add(topic);
    const subState = this.cursors.stateOf(topic);
    if (subState) this.onSubscriptionState(subState);
    if (this.ready) {
      const payload: XopcSubscriptions = { subscriptions: this.cursors.snapshot().filter((s): boolean => s.topic === topic) };
      this.send('realtime.subscribe', payload);
    }
  }

  unsubscribe(topic: string): void {
    this.cursors.remove(topic);
    const payload: XopcTopics = { topics: [topic] };
    if (this.ready) this.send('realtime.unsubscribe', payload);
  }

  private release(): void {
    this.contextPublisher.stop();
    cancelAllDeviceLocations(); cancelAllDeviceDataTools();
    this.ready = false; this.claim = undefined;
    this.providerAccepted = false; this.providerSequence = 0;
    this.lastReportedForeground = undefined; this.lastProviderReport = 0;
    clearTimeout(this.stabilityTimer); this.stabilityTimer = -1;
    clearInterval(this.heartbeatTimer); this.heartbeatTimer = -1;
    clearTimeout(this.errorRetryTimer); this.errorRetryTimer = -1;
    this.clearProbe();
    const old = this.socket; this.socket = undefined;
    this.socketOrigin = '';
    if (old) {
      old.off('open'); old.off('message'); old.off('close'); old.off('error');
      old.close().catch((_error: Error): void => {});
    }
  }

  private retry(generation: number): void {
    if (generation !== this.generation || this.stopped || this.reconnectTimer !== -1) return;
    if (this.connectedAtMs > 0 && Date.now() - this.connectedAtMs >= BACKOFF_RESET_AFTER_MS) {
      this.failureCount = 0;
    }
    const established = this.sessionEstablished;
    const delay = computeRetryDelayMs(this.failureCount, established, Math.random(), gatewaySession.isForeground());
    this.failureCount++;
    this.sessionEstablished = false;
    this.connectedAtMs = 0;
    this.generation++;
    this.release();
    const retryAt = Date.now() + delay;
    this.setTransport('backoff', 'reconnecting', undefined, undefined, undefined, retryAt);
    this.reconnectTimer = setTimeout((): void => {
      this.reconnectTimer = -1;
      this.retryAtMs = undefined;
      void this.connect(true);
    }, delay);
  }

  private async connect(recovering: boolean = false, ignoreOfflineOnce: boolean = false): Promise<void> {
    if (!ignoreOfflineOnce && this.currentNetworkStatus() === 'offline') {
      this.setTransport('offline', 'network_offline');
      return;
    }
    const generation = ++this.generation;
    let phase: string = 'profile';
    this.setTransport('connecting', recovering ? 'reconnecting' : 'connecting', 'preparing');
    try {
      const profile = gatewaySession.currentProfile();
      if (!profile) throw new Error('NOT_PAIRED');
      let health: string = '';
      if (recovering || !this.activeOriginSafe()) {
        // Resolve the best reachable route via environment-aware Happy Eyeballs before requesting a one-time ticket.
        phase = 'route';
        health = recovering
          ? await gatewaySession.recoverRoute(this.classifyNetworkEnvironment())
          : await gatewaySession.request('/api/health');
        if (generation !== this.generation) return;
      }
      const origin = gatewaySession.activeOrigin();
      const cacheKey = profile.gatewayId + ':' + profile.deviceId + ':' + origin;
      let compatibilityPayload: XopcDeviceCompatibility | undefined = this.bootstrapCacheKey === cacheKey ? this.cachedCompatibility : undefined;
      if (!compatibilityPayload) {
        phase = 'compatibility';
        const compatibility = JSON.parse(await gatewaySession.request('/api/endpoint-tools/compatibility')) as XopcPayload<XopcDeviceCompatibility>;
        if (generation !== this.generation) return;
        compatibilityPayload = compatibility.payload ?? {};
        let clarificationV2 = false;
        try {
          const healthPayload = JSON.parse(health || await gatewaySession.request('/api/health')) as XopcClarificationHealth;
          clarificationV2 = healthPayload.clarificationVersions?.includes(2) === true;
        } catch (_error) {}
        if (generation !== this.generation) return;
        const registration: XopcEndpointRegistration = {
          principalId: profile.deviceId, displayName: 'xopc HarmonyOS', kind: 'mobile', platform: 'harmonyos',
          publicKey: await this.crypto.publicKeyDer()
        };
        if (generation !== this.generation) return;
        phase = 'register';
        await gatewaySession.request('/api/endpoint-tools/principals', 'POST', JSON.stringify(registration));
        if (generation !== this.generation) return;
        this.bootstrapCacheKey = cacheKey;
        this.cachedCompatibility = compatibilityPayload;
        this.cachedClarificationV2 = clarificationV2;
      }
      this.supportsDeviceContext = compatibilityPayload.turnDeviceContextV1 === true;
      this.clarificationV2 = this.cachedClarificationV2;
      this.supportsEnvironment = compatibilityPayload.endpointEnvironmentV1 === true;
      const clientId = 'harmonyos:' + profile.deviceId;
      const ticketRequest: XopcTicketRequest = {
        clientId,
        clientKind: 'mobile',
        protocolVersion: XOPC_REALTIME_PROTOCOL_VERSION
      };
      phase = 'ticket';
      const ticket = await gatewaySession.requestWithOrigin('/api/realtime/tickets', 'POST', JSON.stringify(ticketRequest));
      if (generation !== this.generation) return;
      const response = JSON.parse(ticket.result) as XopcPayload<XopcTicket>;
      if (!response.payload?.ticket || !response.payload.realtime) {
        this.failBlocked('authentication', 'unauthorized', 'INVALID_REALTIME_TICKET');
        return;
      }
      if (XOPC_REALTIME_PROTOCOL_VERSION < response.payload.realtime.minVersion) {
        this.failBlocked('unsupported', 'client_update_required', 'CLIENT_UPDATE_REQUIRED');
        return;
      }
      if (XOPC_REALTIME_PROTOCOL_VERSION > response.payload.realtime.maxVersion) {
        this.failBlocked('unsupported', 'gateway_update_required', 'GATEWAY_UPDATE_REQUIRED');
        return;
      }
      if (!response.payload.realtime.capabilities.includes('endpoint.tools.v3')) {
        this.failBlocked('unsupported', 'gateway_update_required', 'GATEWAY_UPDATE_REQUIRED');
        return;
      }
      const initialAvailability = gatewaySession.isForeground() ? 'foreground' : 'background';
      const endpoint: XopcEndpointHello = {
        principalId: profile.deviceId, endpointId: clientId, connectionInstanceId: this.crypto.uuid(),
        displayName: 'xopc HarmonyOS', kind: 'mobile', platform: 'harmonyos', appVersion: xopcAppVersion(),
        availability: initialAvailability, nonce: this.crypto.uuid(), signedAt: Date.now(), signature: '',
        tools: compatibilityPayload.deviceStateToolsV1 === true
          ? deviceToolCatalog(compatibilityPayload.deviceLocationTasksV1 === true, compatibilityPayload.mobileDeviceDataToolsV1 === true, compatibilityPayload.mobileExtendedDeviceDataToolsV1 === true)
          : []
      };
      phase = 'sign';
      endpoint.signature = await this.crypto.sign(endpointProof(endpoint));
      if (generation !== this.generation || this.stopped) return;
      phase = 'verify-route';
      await gatewaySession.verifyRoute(profile, ticket.origin);
      if (generation !== this.generation || this.stopped) return;
      this.setTransport('connecting', undefined, 'opening');
      const socket = webSocket.createWebSocket(); this.socket = socket;
      this.socketOrigin = ticket.origin;
      socket.on('open', (_error: BusinessError, _value: Object): void => {
        if (generation !== this.generation) return;
        this.setTransport('connecting', undefined, 'synchronizing');
        const synced = this.cursors.markAllSynchronizing();
        synced.forEach((subState: XopcSubscriptionState): void => { this.onSubscriptionState(subState); });
        const hello: XopcHello = {
          ticket: response.payload.ticket, clientId, clientKind: 'mobile',
          subscriptions: this.cursors.snapshot(), endpoint,
          capabilities: [
            'endpoint.tools.v3',
            'mobile.mcp-setup-card.v1',
            'realtime.background-keepalive.v1',
            'endpoint.background-tools.v1',
            'browser.preview.v1',
            'browser.managed.v1',
            'computer.takeover.v1'
          ]
        };
        this.send('realtime.hello', hello);
      });
      socket.on('message', (_error: BusinessError, value: string | ArrayBuffer): void => {
        if (generation !== this.generation) return;
        if (typeof value !== 'string' || value.length > 4 * 1024 * 1024) {
          hilog.warn(0x0000, 'XopcRealtime', 'Rejected frame: type=%{public}s', typeof value);
          this.retry(generation); return;
        }
        try { this.receive(value, generation); } catch (error) {
          const message = (error as Error).message;
          const reason = ['INVALID_REALTIME_FRAME', 'INVALID_EVENT', 'MISSING_ENDPOINT_CLAIM'].includes(message) ? message : 'CALLBACK_OR_JSON';
          hilog.warn(0x0000, 'XopcRealtime', 'Frame processing failed: %{public}s', reason); this.retry(generation);
        }
      });
      socket.on('close', (_error: BusinessError, value: webSocket.CloseResult): void => {
        if (generation !== this.generation) return;
        hilog.info(0x0000, 'XopcRealtime', 'Socket closed: %{public}d', value.code);
        if (value.code === 4409 || value.code === 4403 || value.code === 4401) {
          this.clearBootstrapCache();
        }
        if (value.code === 4409) {
          this.failBlocked('unsupported', 'gateway_update_required', 'WS_4409');
        } else if (value.code === 4401 || value.code === 4403) {
          this.failBlocked('authentication', 'unauthorized', 'WS_' + value.code);
        } else if (value.code === 1009 || value.code === 4400) {
          this.failBlocked('configuration', 'error:WS_' + value.code, 'WS_' + value.code);
        } else {
          this.retry(generation);
        }
      });
      socket.on('error', (error: BusinessError): void => {
        if (generation !== this.generation) return;
        hilog.warn(0x0000, 'XopcRealtime', 'Socket failed: %{public}d', error.code);
        if (this.errorRetryTimer === -1) {
          this.errorRetryTimer = setTimeout((): void => {
            this.errorRetryTimer = -1;
            this.retry(generation);
          }, 50);
        }
      });
      const now = Date.now();
      this.lastReceived = now;
      this.lastPingSent = now;
      this.heartbeatTimer = setInterval((): void => {
        if (generation !== this.generation || this.stopped) return;
        const current = Date.now();
        const foreground = gatewaySession.isForeground();
        const activeTimeout = foreground ? this.foregroundTimeoutMs : this.backgroundTimeoutMs;
        if (this.probeTimer === -1 && current - this.lastReceived > (this.ready ? activeTimeout : 10000)) {
          this.retry(generation);
          return;
        }
        if (this.ready) {
          const pingInterval = foreground ? 15000 : 25000;
          if (foreground && this.probeTimer === -1 && this.lastPingSent > this.lastReceived
            && current - this.lastReceived >= 20000 && current - this.lastPingSent >= 5000) {
            this.probeRoute('application-active-probe');
          } else if (current - this.lastPingSent >= pingInterval) {
            this.lastPingSent = current;
            const ping: XopcPingPayload = { availability: foreground ? 'foreground' : 'background' };
            this.send('realtime.ping', ping);
          }
          this.publishProviderState(false);
        }
      }, 5000);
      phase = 'socket';
      const socketUrl = gatewayWebSocketOrigin(ticket.origin) + '/api/realtime/v1/ws';
      const header = await connectionProof(socketUrl, response.payload.ticket);
      if (generation !== this.generation) return;
      await socket.connect(socketUrl, { header });
    } catch (error) {
      if (generation !== this.generation) return;
      const reason = (error as Error).message ?? '';
      const safeReason = /^[A-Z][A-Z_]{1,79}$/.test(reason) ? reason : 'PLATFORM_ERROR';
      hilog.warn(0x0000, 'XopcRealtime', 'Connection setup failed: phase=%{public}s HTTP=%{public}d reason=%{public}s code=%{public}d', phase, error instanceof XopcHttpError ? error.status : 0, safeReason, (error as BusinessError).code ?? 0);
      if ((error instanceof XopcHttpError && (error.status === 401 || error.status === 403))
        || reason === 'DEVICE_AUTH_DENIED' || reason === 'INVALID_REALTIME_TICKET') {
        this.failBlocked('authentication', 'unauthorized', safeReason);
      } else if (error instanceof XopcHttpError && error.status === 426) {
        const compatState = this.compatibilityState(error.body);
        this.failBlocked('unsupported', compatState, safeReason);
      } else {
        this.retry(generation);
      }
    }
  }

  private failBlocked(reason: BlockedReason, legacyState: string, lastError?: string): void {
    this.clearBootstrapCache();
    this.shutdown();
    this.failureCount = 0;
    this.sessionEstablished = false;
    this.connectedAtMs = 0;
    this.setTransport('blocked', legacyState, undefined, reason, lastError ?? legacyState);
  }

  private send(kind: string, payload: Object): void {
    if (!this.socket) return;
    if (kind.startsWith('tool.') || kind.startsWith('provider.') || kind === 'endpoint.availability_changed') {
      const inner: XopcDeviceEndpointFrame = { protocolVersion: 3, messageId: this.crypto.uuid(), type: kind, sentAt: Date.now(), payload };
      this.send('endpoint.message', inner); return;
    }
    const generation = this.generation;
    const frame: XopcFrame<Object> = { protocolVersion: XOPC_REALTIME_PROTOCOL_VERSION, messageId: this.crypto.uuid(), kind, sentAt: Date.now(), payload };
    this.socket.send(JSON.stringify(frame)).catch((_error: Error): void => { this.retry(generation); });
  }

  private publishProviderState(force: boolean = false): void {
    if (!this.providerAccepted) return;
    const now = Date.now();
    const foreground = gatewaySession.isForeground();
    if (!force && foreground === this.lastReportedForeground && now - this.lastProviderReport < 15000) return;
    this.lastReportedForeground = foreground;
    this.lastProviderReport = now;
    const availability: AppAvailability = { availability: foreground ? 'foreground' : 'background' };
    this.send('endpoint.availability_changed', availability);
    const state: AppProviderState = { localId: APP_PROVIDER_ID, catalogRevision: 1, sequence: ++this.providerSequence,
      validForMs: 30000, reason: foreground ? 'ready' : 'needs_foreground' };
    this.send('provider.state.changed', state);
  }

  private receive(raw: string, generation: number): void {
    const frame = JSON.parse(raw) as XopcFrame<Object>;
    if (frame.protocolVersion !== XOPC_REALTIME_PROTOCOL_VERSION || !frame.payload) throw new Error('INVALID_REALTIME_FRAME');
    this.inboundFrames++;
    this.clearProbe();
    this.lastReceived = Date.now();
    if (frame.kind === 'realtime.ready') {
      const payload = frame.payload as XopcReady;
      this.takeoverSupported = (payload.negotiatedCapabilities?.includes('computer.takeover.v1') ?? false)
        && this.isP2pProxyOrigin(this.activeOriginSafe());
      if (!payload.endpoint?.turnToken || !payload.endpoint.endpointId) throw new Error('MISSING_ENDPOINT_CLAIM');
      this.foregroundTimeoutMs = payload.heartbeatTimeoutMs > 0 ? payload.heartbeatTimeoutMs : 45000;
      this.backgroundTimeoutMs = payload.backgroundHeartbeatTimeoutMs && payload.backgroundHeartbeatTimeoutMs > 0
        ? payload.backgroundHeartbeatTimeoutMs : this.foregroundTimeoutMs;
      this.claim = { type: 'endpoint', endpointId: payload.endpoint.endpointId, token: payload.endpoint.turnToken };
      if (this.supportsEnvironment) this.contextPublisher.start(this.claim);
      this.ready = true;
      this.sessionEstablished = true;
      this.connectedAtMs = Date.now();
      clearTimeout(this.stabilityTimer);
      this.stabilityTimer = setTimeout((): void => {
        this.stabilityTimer = -1;
        if (generation !== this.generation || this.stopped || !this.ready) return;
        this.failureCount = 0;
        this.emitTransportState();
      }, BACKOFF_RESET_AFTER_MS);
      this.send('provider.catalog.replace', JSON.parse(APP_PROVIDER_JSON) as Object);
      this.setTransport('connected', 'connected');
    } else if (frame.kind === 'endpoint.message') {
      const inner = frame.payload as XopcDeviceEndpointMessage;
      if (inner.protocolVersion !== 3) throw new Error('INVALID_ENDPOINT_FRAME');
      if (inner.type === 'provider.catalog.ack') {
        const ack = inner.payload as AppProviderAck;
        this.providerAccepted = ack.revision === 1 && ack.accepted;
        this.publishProviderState(true);
      } else if (inner.type === 'tool.invoke') invokeDeviceTool(inner.payload, (kind: string, body: Object): void => { this.send(kind, body); }, this.providerAccepted && gatewaySession.isForeground());
      else if (inner.type === 'tool.cancel') {
        const cancelId = (inner.payload as XopcDeviceCancellation).invocationId;
        cancelDeviceLocation(cancelId);
        cancelDeviceDataTool(cancelId);
        cancelMobileAppTool(cancelId);
      }
    } else if (frame.kind === 'realtime.event') {
      const event = frame.payload as XopcEvent;
      if (typeof event.topic !== 'string' || typeof event.event !== 'string') throw new Error('INVALID_EVENT');
      const ownerGen = this.cursors.ownerOf(event.topic);
      if (ownerGen === undefined || !this.cursors.canAccept(event.topic, event.seq, ownerGen)) return;
      // Gateway invalidations may have a null payload. Advance their cursor without invoking onEvent.
      if (event.data !== null && event.data !== undefined) {
        try {
          const applied = this.onEvent(event);
          this.eventListeners.forEach((listener: (item: XopcEvent) => void): void => {
            try { listener(event); } catch (_) {}
          });
          if (event.topic === 'sessions') this.notifySessionListeners(event);
          if (event.event === 'browser.live.updated') this.notifyBrowserLiveListeners(event);
          if (applied === false) return;
        } catch (error) {
          if (generation !== this.generation || this.stopped) return;
          const message = (error as Error)?.message || 'EVENT_APPLY_FAILED';
          if (this.cursors.markSyncError(event.topic, message, undefined, ownerGen)) {
            const subState = this.cursors.stateOf(event.topic);
            if (subState) this.onSubscriptionState(subState);
          }
          return;
        }
      }
      if (generation !== this.generation || this.stopped) return;
      if (this.cursors.commit(event.topic, event.seq, ownerGen)) {
        const subState = this.cursors.stateOf(event.topic);
        if (subState) this.onSubscriptionState(subState);
      }
    } else if (frame.kind === 'realtime.subscribed') {
      const subscribed = frame.payload as XopcSubscribed;
      if (this.cursors.rebase(subscribed.topic, subscribed.cursor)) {
        const subState = this.cursors.stateOf(subscribed.topic);
        if (subState) this.onSubscriptionState(subState);
      }
      if (subscribed.topic === 'sessions') {
        const event: XopcEvent = {
          topic: 'sessions',
          seq: subscribed.cursor,
          event: 'realtime.subscribed',
          data: subscribed,
        };
        this.notifySessionListeners(event);
      }
    } else if (frame.kind === 'realtime.gap') {
      // Snapshot recovery belongs to the repository; never append partial replay onto stale state.
      const gap = frame.payload as XopcGap;
      if (!this.cursors.has(gap.topic)) return;
      const ownerGen = this.cursors.ownerOf(gap.topic);
      if (ownerGen === undefined) return;
      if (this.cursors.markSynchronizing(gap.topic, ownerGen)) {
        const syncingState = this.cursors.stateOf(gap.topic);
        if (syncingState) this.onSubscriptionState(syncingState);
      }
      const commitGap = (): void => {
        if (generation !== this.generation || this.stopped) return;
        if (!this.cursors.rebaseForGap(gap.topic, Math.max(0, gap.earliestSeq - 1), ownerGen, 'live')) return;
        if (!gap.recoverable) {
          // A lost run buffer cannot be replayed. Subscribe live while the view reloads persisted history.
          const subscriptions: XopcSubscriptions = { subscriptions: [{ topic: gap.topic }] };
          this.send('realtime.subscribe', subscriptions);
        }
        const gapState = this.cursors.stateOf(gap.topic);
        if (gapState) this.onSubscriptionState(gapState);
      };
      const failGap = (error: Error): void => {
        if (generation !== this.generation || this.stopped) return;
        const message = (error as Error)?.message || 'REALTIME_GAP';
        if (this.cursors.markSyncError(gap.topic, message, undefined, ownerGen)) {
          const errState = this.cursors.stateOf(gap.topic);
          if (errState) this.onSubscriptionState(errState);
        }
      };
      try {
        this.gapListeners.forEach((listener: (topic: string) => void): void => {
          try { listener(gap.topic); } catch (_) {}
        });
        const pending: void | Promise<void> = this.onGap(gap.topic);
        if (pending instanceof Promise) {
          pending.then((): void => {
            commitGap();
          }, (error: Error): void => {
            failGap(error);
          });
        } else {
          commitGap();
        }
      } catch (error) {
        failGap(error as Error);
      }
    } else if (frame.kind === 'browser.preview') {
      this.notifyBrowserPreviewListeners(frame.payload);
    } else if (frame.kind === 'computer.takeover') {
      this.computerTakeoverListeners.forEach((listener: (payload: Object) => void): void => {
        try { listener(frame.payload); } catch (_) {}
      });
    } else if (frame.kind === 'realtime.error') {
      const errPayload = frame.payload as XopcRealtimeError;
      if (errPayload.code === 'FORBIDDEN_TOPIC' || errPayload.code === 'TOO_MANY_SUBSCRIPTIONS') {
        const syncing = this.cursors.synchronizingTopics();
        const targets = syncing.length > 0 ? syncing : this.cursors.snapshotStates().map((s: XopcSubscriptionState): string => s.topic);
        targets.forEach((topic: string): void => {
          if (this.cursors.markSyncError(topic, errPayload.code)) {
            const subState = this.cursors.stateOf(topic);
            if (subState) this.onSubscriptionState(subState);
          }
        });
        return;
      }
      if (errPayload.code === 'CLIENT_UPDATE_REQUIRED') {
        this.failBlocked('unsupported', 'client_update_required', errPayload.code);
      } else if (errPayload.code === 'GATEWAY_UPDATE_REQUIRED') {
        this.failBlocked('unsupported', 'gateway_update_required', errPayload.code);
      } else if (errPayload.code === 'DEVICE_AUTH_DENIED' || errPayload.code === 'UNAUTHORIZED' || errPayload.code === 'INVALID_REALTIME_TICKET') {
        this.failBlocked('authentication', 'unauthorized', errPayload.code);
      } else {
        this.failBlocked('configuration', 'error:' + errPayload.code, errPayload.code);
      }
    }
  }

  private compatibilityState(body: string): string {
    try {
      const envelope = JSON.parse(body) as XopcErrorEnvelope;
      if (envelope.error?.code === 'CLIENT_UPDATE_REQUIRED') return 'client_update_required';
      if (envelope.error?.code === 'GATEWAY_UPDATE_REQUIRED') return 'gateway_update_required';
    } catch (_) {}
    return 'gateway_update_required';
  }
}

export const realtimeClient: XopcRealtimeClient = new XopcRealtimeClient();
