import { XopcNetworkEnvironment } from '../model/gateway';
import { XopcLinkNativeModule, XopcLinkPathKind } from './xopcLinkTransport';

export type NetworkQuality = 'good' | 'degraded' | 'poor' | 'offline';
export type RequestPriority = 'p0_critical' | 'p1_visible' | 'p2_background';
export type RouteTrafficBucket = 'p2p_direct' | 'p2p_relay' | 'frp' | 'tailscale' | 'custom_https' | 'cloud' | 'other';

export interface RouteTrafficCounter {
  requests: number;
  bytes: number;
}

export interface RouteTelemetrySnapshot {
  buckets: Record<string, RouteTrafficCounter>;
  totalRequests: number;
  totalBytes: number;
  p2pDirectRequestRatio: number;
  publicRelayRequestRatio: number;
}

export function classifyRouteTrafficBucket(routeKind: string, p2pPath?: XopcLinkPathKind): RouteTrafficBucket {
  const normalized = routeKind.toLowerCase();
  if (normalized === 'p2p' || normalized === 'xopc-link') {
    if (p2pPath === 'direct_lan' || p2pPath === 'direct_ipv6' || p2pPath === 'direct_ipv4') {
      return 'p2p_direct';
    }
    return 'p2p_relay';
  }
  if (normalized === 'xopc-secure-link' || normalized === 'frp') return 'frp';
  if (normalized === 'tailscale') return 'tailscale';
  if (normalized === 'custom-https') return 'custom_https';
  if (normalized === 'cloud') return 'cloud';
  return 'other';
}

export interface ImageCompressionTarget {
  maxDimension: number;
  targetBytes: number;
  quality: number;
}

export interface AdaptiveNetworkPolicy {
  quality: NetworkQuality;
  pingIntervalMs: number;
  quickProbeTimeoutMs: number;
  remoteSilentFloorMs: number;
  tolerateProbeMiss: boolean;
  maxTotalConcurrency: number;
  maxP2Concurrency: number;
  pauseP2Background: boolean;
  interactiveDeadlineMs: number;
  uploadChunkBytes: number;
  imageTarget: ImageCompressionTarget;
}

export function adaptivePolicyForQuality(quality: NetworkQuality): AdaptiveNetworkPolicy {
  if (quality === 'good') {
    return {
      quality,
      pingIntervalMs: 15000,
      quickProbeTimeoutMs: 3000,
      remoteSilentFloorMs: 2500,
      tolerateProbeMiss: false,
      maxTotalConcurrency: 8,
      maxP2Concurrency: 4,
      pauseP2Background: false,
      interactiveDeadlineMs: 12000,
      uploadChunkBytes: 512 * 1024,
      imageTarget: { maxDimension: 2048, targetBytes: 2 * 1024 * 1024, quality: 85 }
    };
  }
  if (quality === 'degraded') {
    return {
      quality,
      pingIntervalMs: 15000,
      quickProbeTimeoutMs: 5000,
      remoteSilentFloorMs: 3000,
      tolerateProbeMiss: false,
      maxTotalConcurrency: 4,
      maxP2Concurrency: 1,
      pauseP2Background: false,
      interactiveDeadlineMs: 15000,
      uploadChunkBytes: 256 * 1024,
      imageTarget: { maxDimension: 1600, targetBytes: 1024 * 1024, quality: 74 }
    };
  }
  if (quality === 'poor') {
    return {
      quality,
      pingIntervalMs: 18000,
      quickProbeTimeoutMs: 8000,
      remoteSilentFloorMs: 4000,
      tolerateProbeMiss: true,
      maxTotalConcurrency: 2,
      maxP2Concurrency: 0,
      pauseP2Background: true,
      interactiveDeadlineMs: 15000,
      uploadChunkBytes: 128 * 1024,
      imageTarget: { maxDimension: 1280, targetBytes: 400 * 1024, quality: 64 }
    };
  }
  return {
    quality: 'offline',
    pingIntervalMs: 25000,
    quickProbeTimeoutMs: 3000,
    remoteSilentFloorMs: 2500,
    tolerateProbeMiss: false,
    maxTotalConcurrency: 0,
    maxP2Concurrency: 0,
    pauseP2Background: true,
    interactiveDeadlineMs: 0,
    uploadChunkBytes: 128 * 1024,
    imageTarget: { maxDimension: 1280, targetBytes: 400 * 1024, quality: 64 }
  };
}

interface QualitySample {
  atMs: number;
  failed: boolean;
}

interface RouteCircuitState {
  consecutiveFailures: number;
  circuitOpenUntilMs: number;
  ewmaRttMs?: number;
}

const WINDOW_MS: number = 30000;
const MAX_SAMPLES: number = 24;
const UPGRADE_STABLE_MS: number = 10000;
const ROUTE_CIRCUIT_FAILURE_THRESHOLD: number = 2;
const ROUTE_CIRCUIT_OPEN_MS: number = 15000;
const P2P_CELLULAR_OBSERVATION_WINDOW_MS: number = 2000;
const P2P_PROMOTION_BACKOFF_MS: number[] = [30000, 60000, 180000, 300000];

function qualityRank(q: NetworkQuality): number {
  if (q === 'good') return 3;
  if (q === 'degraded') return 2;
  if (q === 'poor') return 1;
  return 0;
}

interface NativeNetResponse {
  ok?: boolean;
  quality?: string;
}

interface NativeUpdateOsStateCommand {
  cmd: 'update_os_state';
  environment: XopcNetworkEnvironment;
  constrained: boolean;
  foreground: boolean;
}

interface NativeRecordSampleCommand {
  cmd: 'record_sample';
  routeId?: string;
  rttMs?: number;
  failed: boolean;
}

interface NativeRecordTrafficCommand {
  cmd: 'record_traffic';
  routeKind: string;
  p2pPath?: string;
  bytes: number;
}

type NativeNetCommand = NativeUpdateOsStateCommand | NativeRecordSampleCommand | NativeRecordTrafficCommand;

function parseWireQuality(value?: string): NetworkQuality {
  if (value === 'good' || value === 'degraded' || value === 'poor' || value === 'offline') {
    return value;
  }
  return 'good';
}

export class XopcNetBridge {
  private nativeModule: XopcLinkNativeModule | null;
  private nativeHandle: number = 0;
  private nativeFailed: boolean = false;
  private environment: XopcNetworkEnvironment = 'other';
  private constrained: boolean = false;
  private ewmaRttMs?: number;
  private samples: QualitySample[] = [];
  private routeCircuits: Map<string, RouteCircuitState> = new Map<string, RouteCircuitState>();
  private traffic: Map<RouteTrafficBucket, RouteTrafficCounter> = new Map<RouteTrafficBucket, RouteTrafficCounter>();
  private current: NetworkQuality = 'good';
  private lastDowngradeAtMs: number = 0;

  constructor(nativeModule: XopcLinkNativeModule | null = null) {
    this.nativeModule = nativeModule;
  }

  attachNativeModule(nativeModule: XopcLinkNativeModule | null): void {
    this.nativeModule = nativeModule;
    this.nativeFailed = false;
  }

  private tryNativeCommand(command: NativeNetCommand): NativeNetResponse | null {
    const mod = this.nativeModule;
    if (this.nativeFailed || !mod || !mod.netCreate || !mod.netCommand) return null;
    try {
      if (this.nativeHandle === 0) {
        this.nativeHandle = mod.netCreate();
        if (this.nativeHandle <= 0) {
          this.nativeHandle = 0;
          this.nativeFailed = true;
          return null;
        }
      }
      const raw = mod.netCommand(this.nativeHandle, JSON.stringify(command));
      return JSON.parse(raw) as NativeNetResponse;
    } catch (_) {
      this.nativeFailed = true;
      return null;
    }
  }

  currentQuality(): NetworkQuality {
    return this.current;
  }

  currentPolicy(): AdaptiveNetworkPolicy {
    return adaptivePolicyForQuality(this.current);
  }

  shouldDeferBackgroundWork(): boolean {
    return this.currentPolicy().pauseP2Background;
  }

  updateOsState(
    environment: XopcNetworkEnvironment,
    constrained: boolean = false,
    nowMs: number = Date.now()
  ): NetworkQuality {
    const command: NativeUpdateOsStateCommand = {
      cmd: 'update_os_state',
      environment,
      constrained,
      foreground: true
    };
    const envChanged = this.environment !== environment;
    this.environment = environment;
    this.constrained = constrained;
    if (envChanged) {
      this.samples = [];
      this.ewmaRttMs = undefined;
      this.lastDowngradeAtMs = 0;
      if (environment !== 'offline') {
        this.routeCircuits.clear();
      }
    }
    const nativeRes = this.tryNativeCommand(command);
    if (nativeRes?.ok === true && nativeRes.quality) {
      this.current = parseWireQuality(nativeRes.quality);
      return this.current;
    }
    return this.recompute(nowMs, envChanged);
  }

  recordRouteOutcome(
    routeId: string,
    rttMs?: number,
    failed: boolean = false,
    nowMs: number = Date.now()
  ): NetworkQuality {
    const existing: RouteCircuitState = this.routeCircuits.get(routeId) ?? {
      consecutiveFailures: 0,
      circuitOpenUntilMs: 0,
    };
    if (failed) {
      existing.consecutiveFailures += 1;
      if (existing.consecutiveFailures >= ROUTE_CIRCUIT_FAILURE_THRESHOLD) {
        existing.circuitOpenUntilMs = nowMs + ROUTE_CIRCUIT_OPEN_MS;
      }
    } else {
      existing.consecutiveFailures = 0;
      existing.circuitOpenUntilMs = 0;
      if (rttMs !== undefined && Number.isFinite(rttMs) && rttMs >= 0) {
        existing.ewmaRttMs = existing.ewmaRttMs !== undefined ? existing.ewmaRttMs * 0.7 + rttMs * 0.3 : rttMs;
      }
    }
    this.routeCircuits.set(routeId, existing);
    const command: NativeRecordSampleCommand = {
      cmd: 'record_sample',
      routeId,
      rttMs,
      failed,
    };
    const nativeRes = this.tryNativeCommand(command);
    if (nativeRes?.ok === true && nativeRes.quality) {
      this.current = parseWireQuality(nativeRes.quality);
      return this.current;
    }
    return this.recordSample(rttMs, failed, nowMs);
  }

  isRouteCircuitOpen(routeId: string, nowMs: number = Date.now()): boolean {
    const entry = this.routeCircuits.get(routeId);
    return entry !== undefined && entry.circuitOpenUntilMs > nowMs;
  }

  realtimeStaggerMs(
    p2pRouteId: string,
    p2pWarm: boolean,
    recovering: boolean = false,
    nowMs: number = Date.now()
  ): number {
    if (this.isRouteCircuitOpen(p2pRouteId, nowMs)) return 0;
    if (p2pWarm) return this.current === 'poor' ? 900 : 1200;
    if (recovering || this.current === 'poor') return 700;
    if (this.environment === 'cellular' || this.current === 'degraded') return 900;
    return 1200;
  }

  p2pObservationWindowMs(env?: XopcNetworkEnvironment): number {
    const effective = env ?? this.environment;
    return effective === 'wifi' ? 0 : P2P_CELLULAR_OBSERVATION_WINDOW_MS;
  }

  nextP2pPromotionDelayMs(attempt: number): number {
    const clamped = Math.max(0, Math.min(attempt, P2P_PROMOTION_BACKOFF_MS.length - 1));
    return P2P_PROMOTION_BACKOFF_MS[clamped];
  }

  shouldAttemptP2pPromotion(foreground: boolean, busy: boolean): boolean {
    return foreground && this.environment !== 'offline' && !this.constrained && !busy;
  }

  recordTraffic(routeKind: string, p2pPath?: XopcLinkPathKind, bytes: number = 0): void {
    const bucket = classifyRouteTrafficBucket(routeKind, p2pPath);
    const prev = this.traffic.get(bucket) ?? { requests: 0, bytes: 0 };
    const safeBytes = Number.isFinite(bytes) && bytes > 0 ? Math.floor(bytes) : 0;
    this.traffic.set(bucket, { requests: prev.requests + 1, bytes: prev.bytes + safeBytes });
    const normalizedKind = routeKind.toLowerCase();
    const wireKind = normalizedKind === 'p2p' || normalizedKind === 'xopc-link'
      ? 'p2p'
      : normalizedKind === 'xopc-secure-link' || normalizedKind === 'frp'
        ? 'xopc-secure-link'
        : normalizedKind === 'tailscale'
          ? 'tailscale'
          : normalizedKind === 'cloud'
            ? 'cloud'
            : 'custom-https';
    this.tryNativeCommand({
      cmd: 'record_traffic',
      routeKind: wireKind,
      p2pPath,
      bytes: safeBytes,
    });
  }

  telemetrySnapshot(): RouteTelemetrySnapshot {
    const buckets: Record<string, RouteTrafficCounter> = {};
    let totalRequests = 0;
    let totalBytes = 0;
    let directRequests = 0;
    let publicRelayRequests = 0;
    this.traffic.forEach((counter: RouteTrafficCounter, bucket: RouteTrafficBucket): void => {
      buckets[bucket] = { requests: counter.requests, bytes: counter.bytes };
      totalRequests += counter.requests;
      totalBytes += counter.bytes;
      if (bucket === 'p2p_direct') directRequests += counter.requests;
      if (bucket === 'frp' || bucket === 'p2p_relay') publicRelayRequests += counter.requests;
    });
    const denom = totalRequests === 0 ? 1 : totalRequests;
    return {
      buckets,
      totalRequests,
      totalBytes,
      p2pDirectRequestRatio: totalRequests === 0 ? 0 : directRequests / denom,
      publicRelayRequestRatio: totalRequests === 0 ? 0 : publicRelayRequests / denom,
    };
  }

  recordSample(rttMs?: number, failed: boolean = false, nowMs: number = Date.now()): NetworkQuality {
    const command: NativeRecordSampleCommand = {
      cmd: 'record_sample',
      rttMs,
      failed
    };
    const nativeRes = this.tryNativeCommand(command);
    if (nativeRes?.ok === true && nativeRes.quality) {
      this.current = parseWireQuality(nativeRes.quality);
      return this.current;
    }
    this.prune(nowMs);
    if (this.samples.length >= MAX_SAMPLES) {
      this.samples.shift();
    }
    this.samples.push({ atMs: nowMs, failed });
    if (!failed && rttMs !== undefined && Number.isFinite(rttMs) && rttMs >= 0) {
      this.ewmaRttMs = this.ewmaRttMs !== undefined ? this.ewmaRttMs * 0.7 + rttMs * 0.3 : rttMs;
    }
    return this.recompute(nowMs, false);
  }

  reset(): void {
    if (this.nativeHandle > 0 && this.nativeModule?.netDestroy) {
      try { this.nativeModule.netDestroy(this.nativeHandle); } catch (_) {}
      this.nativeHandle = 0;
    }
    this.nativeFailed = false;
    this.environment = 'other';
    this.constrained = false;
    this.ewmaRttMs = undefined;
    this.samples = [];
    this.routeCircuits.clear();
    this.traffic.clear();
    this.current = 'good';
    this.lastDowngradeAtMs = 0;
  }

  private prune(nowMs: number): void {
    while (this.samples.length > 0 && nowMs - this.samples[0].atMs > WINDOW_MS) {
      this.samples.shift();
    }
  }

  private failureRate(nowMs: number): number {
    this.prune(nowMs);
    if (this.samples.length === 0) return 0;
    let failed = 0;
    for (let i = 0; i < this.samples.length; i++) {
      if (this.samples[i].failed) failed++;
    }
    return failed / this.samples.length;
  }

  private recompute(nowMs: number, immediateUpgrade: boolean): NetworkQuality {
    let raw: NetworkQuality;
    if (this.environment === 'offline') {
      raw = 'offline';
    } else if (this.constrained) {
      raw = 'poor';
    } else {
      const rtt = this.ewmaRttMs ?? 0;
      const rate = this.failureRate(nowMs);
      if (rtt > 800 || rate > 0.1) raw = 'poor';
      else if (rtt >= 250 || rate >= 0.02) raw = 'degraded';
      else raw = 'good';
    }
    if (raw === 'offline' || this.current === 'offline' || immediateUpgrade) {
      this.current = raw;
      if (qualityRank(raw) < qualityRank('good')) this.lastDowngradeAtMs = nowMs;
    } else if (qualityRank(raw) < qualityRank(this.current)) {
      this.current = raw;
      this.lastDowngradeAtMs = nowMs;
    } else if (qualityRank(raw) > qualityRank(this.current) && nowMs - this.lastDowngradeAtMs >= UPGRADE_STABLE_MS) {
      this.current = raw;
    }
    return this.current;
  }
}

export const xopcNetBridge: XopcNetBridge = new XopcNetBridge();
