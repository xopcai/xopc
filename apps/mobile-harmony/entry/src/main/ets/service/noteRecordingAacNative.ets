import xopcLinkNapi from 'libxopc_link_napi.so';

export interface XopcNoteAacNativeBridge {
  isAvailable(): boolean;
  open(fd: number, sampleRate: number, bitRate: number): number;
  feed(handleId: number, pcm: ArrayBuffer): boolean;
  finish(handleId: number): Promise<boolean>;
  abort(handleId: number): void;
}

class NativeNoteAacBridge implements XopcNoteAacNativeBridge {
  isAvailable(): boolean {
    try {
      return xopcLinkNapi !== undefined && xopcLinkNapi !== null
        && typeof xopcLinkNapi.noteAacOpen === 'function'
        && typeof xopcLinkNapi.noteAacFeed === 'function'
        && typeof xopcLinkNapi.noteAacFinish === 'function'
        && typeof xopcLinkNapi.noteAacAbort === 'function';
    } catch (_error) {
      return false;
    }
  }

  open(fd: number, sampleRate: number, bitRate: number): number {
    if (!this.isAvailable()) return 0;
    try {
      return xopcLinkNapi.noteAacOpen(fd, sampleRate, bitRate);
    } catch (_error) {
      return 0;
    }
  }

  feed(handleId: number, pcm: ArrayBuffer): boolean {
    if (!this.isAvailable() || handleId <= 0) return false;
    try {
      return xopcLinkNapi.noteAacFeed(handleId, pcm);
    } catch (_error) {
      return false;
    }
  }

  finish(handleId: number): Promise<boolean> {
    if (!this.isAvailable() || handleId <= 0) return Promise.resolve(false);
    try {
      return xopcLinkNapi.noteAacFinish(handleId);
    } catch (_error) {
      return Promise.resolve(false);
    }
  }

  abort(handleId: number): void {
    if (!this.isAvailable() || handleId <= 0) return;
    try {
      xopcLinkNapi.noteAacAbort(handleId);
    } catch (_error) {}
  }
}

export const noteAacNativeBridge: XopcNoteAacNativeBridge = new NativeNoteAacBridge();
