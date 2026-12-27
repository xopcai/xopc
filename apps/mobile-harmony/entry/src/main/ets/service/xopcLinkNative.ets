import xopcLinkNapi from 'libxopc_link_napi.so';
import { XopcLinkNativeModule, XopcLinkTransport, XopcVoiceNativeBridge } from './xopcLinkTransport';

const NATIVE_UNAVAILABLE_JSON: string = '{"ok":false,"error":"XOPC_LINK_NATIVE_UNAVAILABLE"}';

class NativeXopcLinkBridge implements XopcLinkNativeModule, XopcVoiceNativeBridge {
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

  isVoiceAvailable(): boolean {
    if (!this.isAvailable()) return false;
    try {
      return typeof xopcLinkNapi.voiceOpen === 'function'
        && typeof xopcLinkNapi.voiceStartAudio === 'function'
        && typeof xopcLinkNapi.voiceStopAudio === 'function'
        && typeof xopcLinkNapi.voiceSetMuted === 'function'
        && typeof xopcLinkNapi.voiceBargeInFade === 'function'
        && typeof xopcLinkNapi.voiceUpdateEpoch === 'function'
        && typeof xopcLinkNapi.voiceGetStats === 'function'
        && typeof xopcLinkNapi.voiceClose === 'function';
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

  voiceOpen(configJson: string, runtimeKey?: string): Promise<string> {
    if (!this.isVoiceAvailable()) return Promise.resolve(NATIVE_UNAVAILABLE_JSON);
    try {
      return xopcLinkNapi.voiceOpen(configJson, runtimeKey);
    } catch (_) {
      return Promise.resolve(NATIVE_UNAVAILABLE_JSON);
    }
  }

  voiceStartAudio(sampleRateIn?: number, sampleRateOut?: number): Promise<string> {
    if (!this.isVoiceAvailable()) return Promise.resolve(NATIVE_UNAVAILABLE_JSON);
    try {
      return xopcLinkNapi.voiceStartAudio(sampleRateIn, sampleRateOut);
    } catch (_) {
      return Promise.resolve(NATIVE_UNAVAILABLE_JSON);
    }
  }

  voiceStopAudio(): Promise<void> {
    if (!this.isVoiceAvailable()) return Promise.resolve();
    try {
      return xopcLinkNapi.voiceStopAudio();
    } catch (_) {
      return Promise.resolve();
    }
  }

  voiceSetMuted(muted: boolean): boolean {
    if (!this.isVoiceAvailable()) return false;
    try {
      return xopcLinkNapi.voiceSetMuted(muted);
    } catch (_) {
      return false;
    }
  }

  voiceBargeInFade(streamId: number, fadeMs?: number): number {
    if (!this.isVoiceAvailable()) return 0;
    try {
      return xopcLinkNapi.voiceBargeInFade(streamId, fadeMs);
    } catch (_) {
      return 0;
    }
  }

  voiceUpdateEpoch(epoch: number): number {
    if (!this.isVoiceAvailable()) return -1;
    try {
      return xopcLinkNapi.voiceUpdateEpoch(epoch);
    } catch (_) {
      return -1;
    }
  }

  voiceGetStats(): string {
    if (!this.isVoiceAvailable()) return NATIVE_UNAVAILABLE_JSON;
    try {
      return xopcLinkNapi.voiceGetStats();
    } catch (_) {
      return NATIVE_UNAVAILABLE_JSON;
    }
  }

  voiceClose(): Promise<void> {
    if (!this.isVoiceAvailable()) return Promise.resolve();
    try {
      return xopcLinkNapi.voiceClose();
    } catch (_) {
      return Promise.resolve();
    }
  }
}

const nativeBridge: NativeXopcLinkBridge = new NativeXopcLinkBridge();

export const xopcLinkTransport: XopcLinkTransport = new XopcLinkTransport(nativeBridge);
export const xopcVoiceNative: XopcVoiceNativeBridge = nativeBridge;
