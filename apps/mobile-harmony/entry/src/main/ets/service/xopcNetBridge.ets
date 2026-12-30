import { XopcNetworkEnvironment } from '../model/gateway';
import { XopcLinkNativeModule } from './xopcLinkTransport';

export type NetworkQuality = 'good' | 'degraded' | 'poor' | 'offline';
export type RequestPriority = 'p0_critical' | 'p1_visible' | 'p2_background';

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

const WINDOW_MS: number = 30000;
const MAX_SAMPLES: number = 24;
const UPGRADE_STABLE_MS: number = 10000;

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
  rttMs?: number;
  failed: boolean;
}

type NativeNetCommand = NativeUpdateOsStateCommand | NativeRecordSampleCommand;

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
    const nativeRes = this.tryNativeCommand(command);
    if (nativeRes?.ok === true && nativeRes.quality) {
      this.current = parseWireQuality(nativeRes.quality);
      return this.current;
    }
    const envChanged = this.environment !== environment;
    this.environment = environment;
    this.constrained = constrained;
    if (envChanged) {
      this.samples = [];
      this.ewmaRttMs = undefined;
      this.lastDowngradeAtMs = 0;
    }
    return this.recompute(nowMs, envChanged);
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
