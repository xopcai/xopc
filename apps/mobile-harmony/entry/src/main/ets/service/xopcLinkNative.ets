import xopcLinkNapi from 'libxopc_link_napi.so';
import { XopcLinkNativeModule, XopcLinkTransport } from './xopcLinkTransport';

const NATIVE_UNAVAILABLE_JSON: string = '{"ok":false,"error":"XOPC_LINK_NATIVE_UNAVAILABLE"}';

class NativeXopcLinkBridge implements XopcLinkNativeModule {
  private hasNative(): boolean {
    try {
      return xopcLinkNapi !== undefined && xopcLinkNapi !== null && typeof xopcLinkNapi.isAvailable === 'function';
    } catch (_) {
      return false;
    }
  }

  isAvailable(): boolean {
    if (!this.hasNative()) return false;
    try {
      return xopcLinkNapi.isAvailable();
    } catch (_) {
      return false;
    }
  }

  start(configJson: string, runtimeKey?: string): Promise<string> {
    if (!this.hasNative()) return Promise.resolve(NATIVE_UNAVAILABLE_JSON);
    try {
      return xopcLinkNapi.start(configJson, runtimeKey);
    } catch (_) {
      return Promise.resolve(NATIVE_UNAVAILABLE_JSON);
    }
  }

  ensurePeerProxy(peerJson: string, runtimeKey?: string): Promise<string> {
    if (!this.hasNative()) return Promise.resolve(NATIVE_UNAVAILABLE_JSON);
    try {
      return xopcLinkNapi.ensurePeerProxy(peerJson, runtimeKey);
    } catch (_) {
      return Promise.resolve(NATIVE_UNAVAILABLE_JSON);
    }
  }

  notifyNetworkChanged(runtimeKey?: string): Promise<string> {
    if (!this.hasNative()) return Promise.resolve(NATIVE_UNAVAILABLE_JSON);
    try {
      return xopcLinkNapi.notifyNetworkChanged(runtimeKey);
    } catch (_) {
      return Promise.resolve(NATIVE_UNAVAILABLE_JSON);
    }
  }

  peerPath(endpointId: string, runtimeKey?: string): Promise<string> {
    if (!this.hasNative()) return Promise.resolve(NATIVE_UNAVAILABLE_JSON);
    try {
      return xopcLinkNapi.peerPath(endpointId, runtimeKey);
    } catch (_) {
      return Promise.resolve(NATIVE_UNAVAILABLE_JSON);
    }
  }

  generateSecretKeyHex(): string {
    if (!this.hasNative()) return '';
    try {
      return xopcLinkNapi.generateSecretKeyHex();
    } catch (_) {
      return '';
    }
  }

  close(runtimeKey?: string): Promise<void> {
    if (!this.hasNative()) return Promise.resolve();
    try {
      return xopcLinkNapi.close(runtimeKey);
    } catch (_) {
      return Promise.resolve();
    }
  }
}

export const xopcLinkTransport: XopcLinkTransport = new XopcLinkTransport(new NativeXopcLinkBridge());
