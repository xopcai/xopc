import { XopcP2pLinkInvitation } from '../model/gateway';

export const XOPC_LINK_LOCAL_GUARD_HEADER: string = 'X-Xopc-Link-Guard';
export const XOPC_LINK_DEFAULT_RELAY_URL: string = 'https://relay.xopc.ai/';
export const XOPC_LINK_DEFAULT_DISCOVERY_URL: string = 'https://discovery.xopc.ai/pkarr';
export const XOPC_LINK_NETWORK_DEBOUNCE_MS: number = 350;
export const XOPC_LINK_NETWORK_FOLLOWUP_MS: number = 1500;

export type XopcLinkPathKind = 'direct_lan' | 'direct_ipv6' | 'direct_ipv4' | 'relay' | 'unknown';

export interface XopcLinkPathSnapshot {
  remoteEndpointId: string;
  selectedKind: XopcLinkPathKind;
  selectedRemoteAddr?: string;
  rttMs?: number;
}

function normalizeLinkUrl(url: string): string {
  const value = url.trim();
  const parts = /^([a-z][a-z0-9+.-]*:\/\/)(\[[0-9a-f:.]+\]|[a-z0-9.-]+)(:[0-9]+)?(.*)$/i.exec(value);
  if (!parts) return value;
  const path = parts[4] === '/' ? '' : parts[4];
  return parts[1].toLowerCase() + parts[2].toLowerCase() + (parts[3] ?? '') + path;
}

/**
 * Runtimes are keyed by identity, relay set and discovery URL. Preserve the path and query so distinct
 * discovery endpoints cannot share a runtime. Treat the empty HTTP path and root slash as equivalent.
 */
export function xopcLinkRuntimeKey(secretKeyHex: string, relayUrls: string[], discoveryUrl: string): string {
  const relays = Array.from(new Set(relayUrls.map(normalizeLinkUrl).filter((item: string): boolean => item.length > 0))).sort();
  return JSON.stringify([secretKeyHex.toLowerCase(), relays, normalizeLinkUrl(discoveryUrl)]);
}

export interface XopcLinkStartResult {
  clientEndpointId: string;
  localGuardToken: string;
  runtimeKey: string;
}

export interface XopcLinkPeerProxy {
  localBaseUrl: string;
  localWsUrl: string;
  localGuardToken: string;
}

interface XopcLinkRuntime {
  key: string;
  clientEndpointId: string;
  localGuardToken: string;
}

interface XopcLinkStartConfig {
  secretKeyHex: string;
  relayUrls: string[];
  discoveryUrl: string;
  disableRelays: boolean;
}

interface XopcLinkStartResponse {
  ok?: boolean;
  clientEndpointId?: string;
  localGuardToken?: string;
  error?: string;
}

interface XopcLinkPeerProxyRequest {
  endpointId: string;
  relayUrl?: string;
  directAddrs?: string[];
}

interface XopcLinkPeerProxyResponse {
  ok?: boolean;
  localBaseUrl?: string;
  localWsUrl?: string;
  error?: string;
}

interface XopcLinkPathRaw {
  remote_endpoint_id?: string;
  selected_kind?: XopcLinkPathKind;
  selected_remote_addr?: string;
  rtt_ms?: number;
}

interface XopcLinkPathResponse {
  ok?: boolean;
  path?: XopcLinkPathRaw;
  error?: string;
}

/**
 * Native NAPI bridge contract for Voice Protocol v4 QUIC-Opus + OHAudio engine.
 */
export interface XopcVoiceNativeBridge {
  isVoiceAvailable(): boolean;
  voiceOpen(configJson: string, runtimeKey?: string): Promise<string>;
  voiceStartAudio(sampleRateIn?: number, sampleRateOut?: number): Promise<string>;
  voiceStopAudio(): Promise<void>;
  voiceSetMuted(muted: boolean): boolean;
  voiceBargeInFade(streamId: number, fadeMs?: number): number;
  voiceUpdateEpoch(epoch: number): number;
  voiceGetStats(): string;
  voiceClose(): Promise<void>;
}

/**
 * Native NAPI bridge contract implemented by `libxopc_link_napi.so`
 * (wrapping `libxopc_link_mobile_ffi.so` compiled for `aarch64-unknown-linux-ohos`).
 */
export interface XopcLinkNativeModule {
  isAvailable?: () => boolean;
  start(configJson: string, runtimeKey?: string): Promise<string>;
  ensurePeerProxy(peerJson: string, runtimeKey?: string): Promise<string>;
  notifyNetworkChanged(runtimeKey?: string): Promise<string>;
  peerPath(endpointId: string, runtimeKey?: string): Promise<string>;
  generateSecretKeyHex?: () => string;
  close(runtimeKey?: string): Promise<void>;
  voiceOpen?: (configJson: string, runtimeKey?: string) => Promise<string>;
  voiceStartAudio?: (sampleRateIn?: number, sampleRateOut?: number) => Promise<string>;
  voiceStopAudio?: () => Promise<void>;
  voiceSetMuted?: (muted: boolean) => boolean;
  voiceBargeInFade?: (streamId: number, fadeMs?: number) => number;
  voiceUpdateEpoch?: (epoch: number) => number;
  voiceGetStats?: () => string;
  voiceClose?: () => Promise<void>;
  netCreate?: () => number;
  netCommand?: (handle: number, commandJson: string) => string;
  netDestroy?: (handle: number) => void;
}

function cloneHeaders(headers: Record<string, string>): Record<string, string> {
  const copy: Record<string, string> = {};
  const keys = Object.keys(headers);
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i];
    copy[key] = headers[key];
  }
  return copy;
}

function extractOrigin(url: string): string {
  return url.split('/').slice(0, 3).join('/');
}

/**
 * HarmonyOS NEXT userspace Iroh QUIC transport manager (no system VPN permission).
 * Degrades cleanly when the native `.so` is not bundled in preview/unit-test environments.
 */
export class XopcLinkTransport {
  private nativeModule: XopcLinkNativeModule | null;
  private runtimes: Map<string, XopcLinkRuntime> = new Map<string, XopcLinkRuntime>();
  private startTasks: Map<string, Promise<XopcLinkStartResult>> = new Map<string, Promise<XopcLinkStartResult>>();
  private proxies: Map<string, XopcLinkPeerProxy> = new Map<string, XopcLinkPeerProxy>();
  private proxyRuntimeKeys: Map<string, string> = new Map<string, string>();
  private proxyDirectAddrs: Map<string, string> = new Map<string, string>();
  private proxyTasks: Map<string, Promise<XopcLinkPeerProxy>> = new Map<string, Promise<XopcLinkPeerProxy>>();
  private originGuards: Map<string, string> = new Map<string, string>();
  private lastRuntimeKey: string = '';
  private epoch: number = 0;
  private networkChangeDebounceTimer: number = -1;
  private networkChangeFollowupTimer: number = -1;
  private onOriginsClosed?: (origins: string[]) => void;

  constructor(nativeModule: XopcLinkNativeModule | null = null, onOriginsClosed?: (origins: string[]) => void) {
    this.nativeModule = nativeModule;
    this.onOriginsClosed = onOriginsClosed;
  }

  setOnOriginsClosed(callback: ((origins: string[]) => void) | undefined): void {
    this.onOriginsClosed = callback;
  }

  isNativeAvailable(): boolean {
    if (this.nativeModule === null) {
      return false;
    }
    if (this.nativeModule.isAvailable !== undefined) {
      return this.nativeModule.isAvailable();
    }
    return true;
  }

  hasActiveRuntime(): boolean {
    return this.runtimes.size > 0;
  }

  activeRuntimeKey(): string | undefined {
    return this.lastRuntimeKey || undefined;
  }

  getLocalGuardToken(runtimeKey?: string): string | null {
    const key = runtimeKey ?? this.lastRuntimeKey;
    if (!key) return null;
    const runtime = this.runtimes.get(key);
    return runtime ? runtime.localGuardToken : null;
  }

  peerProxy(endpointId: string, runtimeKey?: string): XopcLinkPeerProxy | undefined {
    const proxy = this.proxies.get(endpointId);
    if (!proxy) return undefined;
    if (runtimeKey !== undefined && this.proxyRuntimeKeys.get(endpointId) !== runtimeKey) {
      return undefined;
    }
    return proxy;
  }

  isPeerWarm(endpointId: string): boolean {
    return this.proxies.has(endpointId) && this.runtimes.size > 0;
  }

  ownsProxyOrigin(origin: string): boolean {
    return this.originGuards.has(extractOrigin(origin));
  }

  generateSecretKeyHex(): string {
    if (!this.nativeModule || !this.nativeModule.generateSecretKeyHex) {
      throw new Error('XOPC_LINK_NATIVE_UNAVAILABLE');
    }
    const key = this.nativeModule.generateSecretKeyHex();
    if (!key || key.length !== 64) {
      throw new Error('XOPC_LINK_KEYGEN_FAILED');
    }
    return key;
  }

  async start(
    secretKeyHex: string,
    relayUrls: string[] = [XOPC_LINK_DEFAULT_RELAY_URL],
    discoveryUrl: string = XOPC_LINK_DEFAULT_DISCOVERY_URL
  ): Promise<XopcLinkStartResult> {
    if (!this.nativeModule || !this.isNativeAvailable()) {
      throw new Error('XOPC_LINK_NATIVE_UNAVAILABLE');
    }
    const runtimeKey = xopcLinkRuntimeKey(secretKeyHex, relayUrls, discoveryUrl);
    const existing = this.runtimes.get(runtimeKey);
    if (existing) {
      this.lastRuntimeKey = runtimeKey;
      return {
        clientEndpointId: existing.clientEndpointId,
        localGuardToken: existing.localGuardToken,
        runtimeKey: existing.key
      };
    }
    const inFlight = this.startTasks.get(runtimeKey);
    if (inFlight) {
      return inFlight;
    }
    const config: XopcLinkStartConfig = {
      secretKeyHex,
      relayUrls,
      discoveryUrl,
      disableRelays: false
    };
    const encoded = JSON.stringify(config);
    const nativeModule = this.nativeModule;
    const epoch = this.epoch;
    const task = (async (): Promise<XopcLinkStartResult> => {
      const raw = await nativeModule.start(encoded, runtimeKey);
      if (this.epoch !== epoch) {
        throw new Error('OPERATION_CANCELLED');
      }
      const parsed = JSON.parse(raw) as XopcLinkStartResponse;
      if (!parsed.ok || !parsed.clientEndpointId || !parsed.localGuardToken) {
        throw new Error(parsed.error ?? 'XOPC_LINK_START_FAILED');
      }
      const runtime: XopcLinkRuntime = {
        key: runtimeKey,
        clientEndpointId: parsed.clientEndpointId,
        localGuardToken: parsed.localGuardToken
      };
      this.runtimes.set(runtimeKey, runtime);
      this.lastRuntimeKey = runtimeKey;
      return {
        clientEndpointId: runtime.clientEndpointId,
        localGuardToken: runtime.localGuardToken,
        runtimeKey: runtime.key
      };
    })();
    this.startTasks.set(runtimeKey, task);
    try {
      return await task;
    } finally {
      if (this.startTasks.get(runtimeKey) === task) {
        this.startTasks.delete(runtimeKey);
      }
    }
  }

  async ensurePeerProxy(peer: XopcP2pLinkInvitation | string, runtimeKey?: string): Promise<XopcLinkPeerProxy> {
    const key = runtimeKey ?? this.lastRuntimeKey;
    const runtime = key ? this.runtimes.get(key) : undefined;
    if (!this.nativeModule || !runtime) {
      throw new Error('XOPC_LINK_NOT_STARTED');
    }
    const request: XopcLinkPeerProxyRequest = typeof peer === 'string'
      ? { endpointId: peer }
      : {
          endpointId: peer.endpointId,
          relayUrl: peer.relayUrl,
          directAddrs: peer.directAddrs && peer.directAddrs.length > 0 ? peer.directAddrs : undefined,
        };
    const addrsKey = JSON.stringify(request.directAddrs ?? []);
    const cachedProxy = this.proxies.get(request.endpointId);
    if (cachedProxy && this.proxyRuntimeKeys.get(request.endpointId) === key && this.proxyDirectAddrs.get(request.endpointId) === addrsKey) {
      return cachedProxy;
    }
    const taskKey = key + '|' + request.endpointId + '|' + addrsKey;
    const inFlight = this.proxyTasks.get(taskKey);
    if (inFlight) {
      return inFlight;
    }
    const nativeModule = this.nativeModule;
    const guardToken = runtime.localGuardToken;
    const epoch = this.epoch;
    const task = (async (): Promise<XopcLinkPeerProxy> => {
      const raw = await nativeModule.ensurePeerProxy(JSON.stringify(request), key);
      if (this.epoch !== epoch || this.runtimes.get(key)?.localGuardToken !== guardToken) {
        throw new Error('OPERATION_CANCELLED');
      }
      const parsed = JSON.parse(raw) as XopcLinkPeerProxyResponse;
      if (!parsed.ok || !parsed.localBaseUrl || !parsed.localWsUrl) {
        throw new Error(parsed.error ?? 'XOPC_LINK_PROXY_FAILED');
      }
      const proxy: XopcLinkPeerProxy = {
        localBaseUrl: parsed.localBaseUrl,
        localWsUrl: parsed.localWsUrl,
        localGuardToken: guardToken
      };
      const previous = this.proxies.get(request.endpointId);
      if (previous && (previous.localBaseUrl !== proxy.localBaseUrl || previous.localWsUrl !== proxy.localWsUrl)) {
        this.originGuards.delete(previous.localBaseUrl);
        this.originGuards.delete(previous.localWsUrl);
        if (this.onOriginsClosed) {
          this.onOriginsClosed([previous.localBaseUrl, previous.localWsUrl]);
        }
      }
      this.proxies.set(request.endpointId, proxy);
      this.proxyRuntimeKeys.set(request.endpointId, key);
      this.proxyDirectAddrs.set(request.endpointId, addrsKey);
      this.originGuards.set(proxy.localBaseUrl, guardToken);
      this.originGuards.set(proxy.localWsUrl, guardToken);
      return proxy;
    })();
    this.proxyTasks.set(taskKey, task);
    try {
      return await task;
    } finally {
      if (this.proxyTasks.get(taskKey) === task) {
        this.proxyTasks.delete(taskKey);
      }
    }
  }

  async peerPath(endpointId: string, runtimeKey?: string): Promise<XopcLinkPathSnapshot | null> {
    const key = runtimeKey ?? this.proxyRuntimeKeys.get(endpointId) ?? this.lastRuntimeKey;
    if (!this.nativeModule || !key || !this.runtimes.has(key)) {
      return null;
    }
    const raw = await this.nativeModule.peerPath(endpointId, key);
    const parsed = JSON.parse(raw) as XopcLinkPathResponse;
    if (!parsed.ok || !parsed.path || !parsed.path.remote_endpoint_id || !parsed.path.selected_kind) {
      return null;
    }
    return {
      remoteEndpointId: parsed.path.remote_endpoint_id,
      selectedKind: parsed.path.selected_kind,
      selectedRemoteAddr: parsed.path.selected_remote_addr,
      rttMs: parsed.path.rtt_ms
    };
  }

  invalidatePeerProxy(endpointId: string): boolean {
    const proxy = this.proxies.get(endpointId);
    const ownerKey = this.proxyRuntimeKeys.get(endpointId);
    if (ownerKey !== undefined) {
      const prefix = ownerKey + '|' + endpointId + '|';
      this.proxyTasks.forEach((_task: Promise<XopcLinkPeerProxy>, taskKey: string): void => {
        if (taskKey.startsWith(prefix)) this.proxyTasks.delete(taskKey);
      });
    }
    this.proxyDirectAddrs.delete(endpointId);
    if (!proxy) return false;
    const removedOrigins: string[] = [proxy.localBaseUrl, proxy.localWsUrl];
    this.originGuards.delete(proxy.localBaseUrl);
    this.originGuards.delete(proxy.localWsUrl);
    this.proxies.delete(endpointId);
    this.proxyRuntimeKeys.delete(endpointId);
    if (this.onOriginsClosed) {
      this.onOriginsClosed(removedOrigins);
    }
    return true;
  }

  private clearNetworkChangeTimers(): void {
    if (this.networkChangeDebounceTimer !== -1) {
      clearTimeout(this.networkChangeDebounceTimer);
      this.networkChangeDebounceTimer = -1;
    }
    if (this.networkChangeFollowupTimer !== -1) {
      clearTimeout(this.networkChangeFollowupTimer);
      this.networkChangeFollowupTimer = -1;
    }
  }

  scheduleNetworkChanged(runtimeKey?: string): void {
    if (!this.nativeModule || this.runtimes.size === 0) return;
    this.clearNetworkChangeTimers();
    const epoch = this.epoch;
    this.networkChangeDebounceTimer = setTimeout((): void => {
      this.networkChangeDebounceTimer = -1;
      if (this.epoch !== epoch || !this.nativeModule || this.runtimes.size === 0) return;
      void this.notifyNetworkChanged(runtimeKey).catch((_error: Error): void => {});
      this.networkChangeFollowupTimer = setTimeout((): void => {
        this.networkChangeFollowupTimer = -1;
        if (this.epoch !== epoch || !this.nativeModule || this.runtimes.size === 0) return;
        void this.notifyNetworkChanged(runtimeKey).catch((_error: Error): void => {});
      }, XOPC_LINK_NETWORK_FOLLOWUP_MS);
    }, XOPC_LINK_NETWORK_DEBOUNCE_MS);
  }

  async notifyNetworkChanged(runtimeKey?: string): Promise<void> {
    if (!this.nativeModule || this.runtimes.size === 0) return;
    await this.nativeModule.notifyNetworkChanged(runtimeKey);
  }

  applyLocalGuardHeaders(targetUrl: string, headers: Record<string, string>): Record<string, string> {
    const copy = cloneHeaders(headers);
    const guardToken = this.originGuards.get(extractOrigin(targetUrl));
    if (!guardToken) {
      return copy;
    }
    copy[XOPC_LINK_LOCAL_GUARD_HEADER] = guardToken;
    return copy;
  }

  async close(runtimeKey?: string): Promise<void> {
    const removedOrigins: string[] = [];
    if (runtimeKey === undefined) {
      this.epoch++;
      this.clearNetworkChangeTimers();
      this.originGuards.forEach((_token: string, origin: string): void => {
        removedOrigins.push(origin);
      });
      this.runtimes.clear();
      this.startTasks.clear();
      this.proxies.clear();
      this.proxyRuntimeKeys.clear();
      this.proxyDirectAddrs.clear();
      this.proxyTasks.clear();
      this.originGuards.clear();
      this.lastRuntimeKey = '';
    } else {
      this.runtimes.delete(runtimeKey);
      this.startTasks.delete(runtimeKey);
      const removedEndpoints: string[] = [];
      this.proxyRuntimeKeys.forEach((ownerKey: string, endpointId: string): void => {
        if (ownerKey === runtimeKey) removedEndpoints.push(endpointId);
      });
      for (let i = 0; i < removedEndpoints.length; i++) {
        const endpointId = removedEndpoints[i];
        const proxy = this.proxies.get(endpointId);
        if (proxy) {
          removedOrigins.push(proxy.localBaseUrl);
          removedOrigins.push(proxy.localWsUrl);
          this.originGuards.delete(proxy.localBaseUrl);
          this.originGuards.delete(proxy.localWsUrl);
        }
        this.proxies.delete(endpointId);
        this.proxyRuntimeKeys.delete(endpointId);
        this.proxyDirectAddrs.delete(endpointId);
        const prefix = runtimeKey + '|' + endpointId + '|';
        this.proxyTasks.forEach((_task: Promise<XopcLinkPeerProxy>, taskKey: string): void => {
          if (taskKey.startsWith(prefix)) this.proxyTasks.delete(taskKey);
        });
      }
      if (this.lastRuntimeKey === runtimeKey) {
        let nextKey = '';
        this.runtimes.forEach((_runtime: XopcLinkRuntime, key: string): void => {
          nextKey = key;
        });
        this.lastRuntimeKey = nextKey;
      }
      if (this.runtimes.size === 0) {
        this.clearNetworkChangeTimers();
      }
    }
    if (removedOrigins.length > 0 && this.onOriginsClosed) {
      this.onOriginsClosed(removedOrigins);
    }
    if (this.nativeModule) {
      await this.nativeModule.close(runtimeKey);
    }
  }
}
