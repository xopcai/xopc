import type {
  BrowserActionInput,
  BrowserControlResult,
  BrowserInteractiveModifier,
  BrowserLiveFocusInput,
  BrowserLiveFocusTabInput,
  BrowserLiveFrameInput,
  BrowserLiveInputInput,
  BrowserLiveVaultFillInput,
  BrowserLiveViewportInput,
  BrowserNavigateInput,
  BrowserObservation,
  BrowserObserveInput,
  BrowserTabsInput,
  BrowserTarget,
  BrowserVisual,
  ManagedBrowserTabSummary,
  ManagedDataChannelClientMessage,
  ManagedDataChannelServerMessage,
  ManagedViewportPreset,
  RemoteFocusInfo,
} from '@xopcai/browser-control-contract';
import type { BrowserPreviewIce, BrowserPreviewQuality, BrowserPreviewSignal } from '@xopcai/realtime-protocol';
import type { BrowserActionApproval } from '../browser-approval.js';
import type { PointTargetInspection } from './point-guard.js';

export type BrowserPrimitiveInput = Exclude<
  BrowserActionInput,
  | BrowserNavigateInput
  | BrowserObserveInput
  | BrowserTabsInput
  | BrowserLiveFrameInput
  | BrowserLiveInputInput
  | BrowserLiveFocusInput
  | BrowserLiveVaultFillInput
  | BrowserLiveViewportInput
  | BrowserLiveFocusTabInput
  | { action: 'sequence' }
  | { action: 'run_script' }
  | { action: 'close' }
>;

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
  ): Promise<{ filledUsername: boolean; filledPassword: boolean }>;
  /** Inject a fresh TOTP 2FA code directly into the active page's OTP input(s) (strictly origin-bound). */
  fillTotpCode?(
    origin: string,
    code: string,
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
  /** Returns true while the captured frames already contain an in-page DOM agent overlay. */
  hasInPageOverlay?(): boolean;
  /** Capture a single clean JPEG thumbnail for post-run receipt cards when no fresh screencast frame was cached. */
  captureThumbnail?(): Promise<Uint8Array | undefined>;
  invalidateRefs(): void;
}

export interface BrowserCreateSessionOptions {
  viewportPreset?: ManagedViewportPreset;
}

export interface BrowserOverlayStatus {
  phase: 'idle' | 'thinking' | 'acting' | 'needs_user';
  label?: string;
  x?: number;
  y?: number;
  targetRect?: { x: number; y: number; width: number; height: number } | null;
  ripple?: boolean;
}

export interface BrowserDriver {
  readonly kind: 'playwright' | 'extension' | 'desktop';
  readonly activityDriver?: 'cdp' | 'remote' | 'device';
  readonly abortClosesSession?: boolean;
  previewEndpoint?(sessionId: string): string | undefined;
  getLiveHandle?(sessionId: string): ManagedBrowserLiveHandle | undefined;
  setOverlayStatus?(sessionId: string, status: BrowserOverlayStatus, signal?: AbortSignal): Promise<void>;
  /** Inspect the real DOM element at viewport coordinates `(x, y)` before dispatching a coordinate/visual click. */
  inspectPoint?(
    sessionId: string,
    x: number,
    y: number,
    targetHint?: string,
    signal?: AbortSignal,
  ): Promise<PointTargetInspection | undefined>;
  prepareActionApproval?(sessionId: string, input: BrowserPrimitiveInput, observation: BrowserObservation, signal?: AbortSignal): Promise<{
    approval: BrowserActionApproval;
    execute: () => Promise<BrowserControlResult>;
  } | undefined>;
  /** Optional high-resolution viewport region screenshot for 2-stage crop-and-ground or visual_read. */
  captureRegion?(
    sessionId: string,
    clip: { x: number; y: number; width: number; height: number },
    signal?: AbortSignal,
  ): Promise<BrowserVisual | undefined>;
  /** Optional parallel multi-tab read-only fan-out across validated URLs in the same session context. */
  mapUrls?(
    sessionId: string,
    params: {
      urls: string[];
      concurrency?: number;
      selector?: string;
      fields?: Record<string, string>;
      limit?: number;
      maxChars?: number;
      query?: string;
    },
    signal?: AbortSignal,
  ): Promise<Array<{
    url: string;
    ok: boolean;
    finalUrl?: string;
    title?: string;
    text?: string;
    items?: Array<Record<string, string>>;
    totalMatched?: number;
    error?: string;
    blockedCode?: 'BLOCKED_URL' | 'POLICY_REQUIRES_USER';
  }>>;
  connect(): Promise<void>;
  disconnect(): Promise<void>;
  createSession(sessionId: string, options?: BrowserCreateSessionOptions): Promise<void>;
  closeSession(sessionId: string, target?: BrowserTarget): Promise<void>;
  navigate(sessionId: string, input: BrowserNavigateInput, signal?: AbortSignal, approvedOrigin?: string): Promise<BrowserControlResult>;
  observe(sessionId: string, input: BrowserObserveInput, signal?: AbortSignal): Promise<BrowserObservation>;
  perform(sessionId: string, input: BrowserPrimitiveInput, signal?: AbortSignal, onMutation?: () => void): Promise<BrowserControlResult>;
  tabs(sessionId: string, input: BrowserTabsInput, signal?: AbortSignal): Promise<BrowserControlResult>;
}
