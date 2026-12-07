import type { XopcP2pLinkInvitation } from '../model/gateway';

export const XOPC_LINK_LOCAL_GUARD_HEADER: string = 'X-Xopc-Link-Guard';
export const XOPC_LINK_DEFAULT_RELAY_URL: string = 'https://relay.xopc.ai/';
export const XOPC_LINK_DEFAULT_DISCOVERY_URL: string = 'https://discovery.xopc.ai/pkarr';

export type XopcLinkPathKind = 'direct_lan' | 'direct_ipv6' | 'direct_ipv4' | 'relay' | 'unknown';

export interface XopcLinkPathSnapshot {
  remoteEndpointId: string;
  selectedKind: XopcLinkPathKind;
  selectedRemoteAddr?: string;
  rttMs?: number;
}

export interface XopcLinkStartResult {
  clientEndpointId: string;
  localGuardToken: string;
}

export interface XopcLinkPeerProxy {
  localBaseUrl: string;
  localWsUrl: string;
  localGuardToken: string;
}

/**
 * Native NAPI bridge contract implemented by `libxopc_link_mobile_ffi.so`
 * (compiled for `aarch64-unknown-linux-ohos` via `native/xopc-link/scripts/build-mobile.sh ohos`).
 */
export interface XopcLinkNativeModule {
  start(configJson: string): string;
  ensurePeerProxy(peerJson: string): string;
  notifyNetworkChanged(): string;
  peerPath(endpointId: string): string;
  close(): void;
}

/**
 * HarmonyOS NEXT userspace Iroh QUIC transport manager (no system VPN permission).
 * Degrades cleanly when the native `.so` is not bundled in preview/unit-test environments.
 */
export class XopcLinkTransport {
  private nativeModule: XopcLinkNativeModule | null;
  private clientEndpointId: string | null = null;
  private localGuardToken: string | null = null;

  constructor(nativeModule: XopcLinkNativeModule | null = null) {
    this.nativeModule = nativeModule;
  }

  isNativeAvailable(): boolean {
    return this.nativeModule !== null;
  }

  getLocalGuardToken(): string | null {
    return this.localGuardToken;
  }

  start(secretKeyHex: string, relayUrls: string[] = [XOPC_LINK_DEFAULT_RELAY_URL], discoveryUrl: string = XOPC_LINK_DEFAULT_DISCOVERY_URL): XopcLinkStartResult {
    if (this.clientEndpointId && this.localGuardToken) {
      return { clientEndpointId: this.clientEndpointId, localGuardToken: this.localGuardToken };
    }
    if (!this.nativeModule) {
      throw new Error('XOPC_LINK_NATIVE_UNAVAILABLE');
    }
    const raw = this.nativeModule.start(JSON.stringify({
      secretKeyHex,
      relayUrls,
      discoveryUrl,
      disableRelays: false,
    }));
    const parsed = JSON.parse(raw) as { ok?: boolean; clientEndpointId?: string; localGuardToken?: string; error?: string };
    if (!parsed.ok || !parsed.clientEndpointId || !parsed.localGuardToken) {
      throw new Error(parsed.error ?? 'XOPC_LINK_START_FAILED');
    }
    this.clientEndpointId = parsed.clientEndpointId;
    this.localGuardToken = parsed.localGuardToken;
    return { clientEndpointId: parsed.clientEndpointId, localGuardToken: parsed.localGuardToken };
  }

  ensurePeerProxy(peer: XopcP2pLinkInvitation): XopcLinkPeerProxy {
    if (!this.nativeModule || !this.localGuardToken) {
      throw new Error('XOPC_LINK_NOT_STARTED');
    }
    const raw = this.nativeModule.ensurePeerProxy(JSON.stringify({
      endpointId: peer.endpointId,
      relayUrl: peer.relayUrl,
    }));
    const parsed = JSON.parse(raw) as { ok?: boolean; localBaseUrl?: string; localWsUrl?: string; error?: string };
    if (!parsed.ok || !parsed.localBaseUrl || !parsed.localWsUrl) {
      throw new Error(parsed.error ?? 'XOPC_LINK_PROXY_FAILED');
    }
    return {
      localBaseUrl: parsed.localBaseUrl,
      localWsUrl: parsed.localWsUrl,
      localGuardToken: this.localGuardToken,
    };
  }

  notifyNetworkChanged(): void {
    if (!this.nativeModule) return;
    this.nativeModule.notifyNetworkChanged();
  }

  applyLocalGuardHeaders(targetUrl: string, headers: Record<string, string>): Record<string, string> {
    if (!this.localGuardToken) return headers;
    if (!targetUrl.startsWith('http://127.0.0.1:') && !targetUrl.startsWith('ws://127.0.0.1:')) {
      return headers;
    }
    headers[XOPC_LINK_LOCAL_GUARD_HEADER] = this.localGuardToken;
    return headers;
  }

  close(): void {
    if (this.nativeModule) {
      this.nativeModule.close();
    }
    this.localGuardToken = null;
  }
}
