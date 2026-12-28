import type {
  BrowserInteractiveModifier,
  ManagedBrowserTabSummary,
  ManagedDataChannelClientMessage,
  ManagedDataChannelServerMessage,
  ManagedViewportPreset,
  RemoteFocusInfo,
} from '@xopcai/browser-control-contract';
import type { BrowserPreviewIce, BrowserPreviewQuality, BrowserPreviewSignal } from '@xopcai/realtime-protocol';

export type BrowserInteractiveKey =
  | 'Enter'
  | 'Backspace'
  | 'Tab'
  | 'Escape'
  | 'Delete'
  | 'Home'
  | 'End'
  | 'PageUp'
  | 'PageDown'
  | 'Space'
  | 'ArrowUp'
  | 'ArrowDown'
  | 'ArrowLeft'
  | 'ArrowRight';

export type BrowserInteractiveInput =
  | {
      kind: 'pointer';
      phase: 'down' | 'move' | 'up' | 'cancel' | 'click';
      x: number;
      y: number;
      button?: 'left' | 'right' | 'middle';
      inputMode?: 'touch' | 'mouse';
      clickCount?: 1 | 2 | 3;
      modifiers?: BrowserInteractiveModifier[];
    }
  | { kind: 'wheel'; x: number; y: number; deltaX: number; deltaY: number }
  | { kind: 'text'; text: string }
  | { kind: 'key'; key: BrowserInteractiveKey | string; modifiers?: BrowserInteractiveModifier[] }
  | { kind: 'navigate'; action: 'back' | 'forward' | 'reload' }
  | { kind: 'navigate'; action: 'goto'; url: string }
  | { kind: 'tab'; action: 'activate' | 'close' | 'create'; tabId?: string; url?: string };

export interface ManagedBrowserFrame {
  bytes: Uint8Array;
  width: number;
  height: number;
  timestamp: number;
}

export interface ManagedBrowserViewport {
  width: number;
  height: number;
  version: number;
  dpr?: number;
  preset?: ManagedViewportPreset;
}

export interface ManagedWebRtcPublisherSession {
  handleSignal(signal: BrowserPreviewSignal): Promise<void>;
  pushFrame(frame: ManagedBrowserFrame): void;
  setQuality(quality: BrowserPreviewQuality): void;
  setPrivacyPaused(active: boolean, controlOwner?: string): void;
  sendControl(message: ManagedDataChannelServerMessage): void;
  close(): Promise<void>;
}

export interface ManagedWebRtcPublisherCallbacks {
  onSignal: (signal: BrowserPreviewSignal) => void;
  onControl: (message: ManagedDataChannelClientMessage) => void;
  onClosed: (reason: 'ended' | 'expired') => void;
}

export interface ManagedBrowserLiveHandle {
  readonly sessionId: string;
  getViewport(): ManagedBrowserViewport;
  getUrl(): string;
  getActiveTabId?(): string | undefined;
  getTabs?(): ManagedBrowserTabSummary[];
  getTitle(): Promise<string>;
  startScreencast(onFrame: (frame: ManagedBrowserFrame) => void): Promise<() => Promise<void>>;
  dispatchInput(input: BrowserInteractiveInput): Promise<void>;
  /** Inject saved vault credentials directly into the active page (strictly origin-bound, never echoed). */
  fillCredentials?(
    origin: string,
    credentials: { username: string; password: string },
    options?: { focusForSubmit?: boolean },
  ): Promise<{ filledUsername: boolean; filledPassword: boolean }>;
  /** Inject a fresh TOTP 2FA code directly into the active page's OTP input(s) (strictly origin-bound). */
  fillTotpCode?(
    origin: string,
    code: string,
    options?: { focusForSubmit?: boolean },
  ): Promise<{ filled: boolean }>;
  setViewportPreset?(preset: ManagedViewportPreset): Promise<ManagedBrowserViewport>;
  startFocusProbe?(onFocus: (focus: RemoteFocusInfo) => void): Promise<() => Promise<void>>;
  createWebRtcPublisher?(
    ice: BrowserPreviewIce,
    callbacks: ManagedWebRtcPublisherCallbacks,
  ): Promise<ManagedWebRtcPublisherSession | undefined>;
  /** Clears any active in-page agent overlay when a human takes over control. */
  clearOverlay?(): Promise<void>;
  /** Subscribe to live overlay updates emitted by the driver for client-side vector rendering. */
  subscribeOverlay?(listener: (status: BrowserOverlayStatus) => void): () => void;
  /** Optional predicate telling the driver whether any live viewer consumes detailed overlay rects. */
  setOverlayConsumerCheck?(check?: () => boolean): void;
  /** Returns true while the captured frames already contain an in-page DOM agent overlay. */
  hasInPageOverlay?(): boolean;
  /** Capture a single clean JPEG thumbnail for post-run receipt cards when no fresh screencast frame was cached. */
  captureThumbnail?(): Promise<Uint8Array | undefined>;
  /** True when backed by a headed native OS browser window (e.g. Managed Real Chrome) that can be docked/focused. */
  hasNativeWindow?(): boolean;
  /** Restore, optionally dock beside the host window bounds, and OS-focus the native browser window. */
  focusNativeWindow?(anchorBounds?: { x: number; y: number; width: number; height: number }): Promise<void>;
  invalidateRefs(): void;
}

export interface BrowserOverlayStatus {
  phase: 'idle' | 'thinking' | 'acting' | 'needs_user';
  label?: string;
  x?: number;
  y?: number;
  targetRect?: { x: number; y: number; width: number; height: number } | null;
  ripple?: boolean;
}
