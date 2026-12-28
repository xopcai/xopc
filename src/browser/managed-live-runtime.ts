import type {
  BrowserInteractiveModifier,
  ManagedBrowserOverlayTelemetry,
  ManagedBrowserPendingApproval,
  ManagedBrowserTabSummary,
  ManagedDataChannelClientMessage,
  ManagedDataChannelServerMessage,
  ManagedViewportPreset,
  RemoteFocusInfo,
} from '@xopcai/browser-control-contract';
import { browserVaultOrigin, type BrowserActivityDriver } from '@xopcai/gateway-contract';
import {
  BROWSER_PREVIEW_LEASE_MS,
  type BrowserPreviewQuality,
  type BrowserPreviewServerMessage,
  type BrowserPreviewSignal,
} from '@xopcai/realtime-protocol';

import { browserPreviewIce } from '../realtime/browser-preview-ice.js';
import { createLogger } from '../utils/logger.js';
import {
  latestBrowserOutcome,
  MAX_OUTCOME_THUMBNAIL_BYTES,
  saveBrowserOutcome,
  saveBrowserOutcomeThumbnail,
} from './browser-outcome.js';
import { activeBrowserApproval, cancelBrowserApproval, getBrowserApprovalRect } from './browser-approval.js';
import { browserAssistance, cancelBrowserAssistance, type BrowserAssistanceCheckpoint } from './assistance.js';
import type { BrowserAssistanceCategory, BrowserLoginFormHints } from './takeover-detection.js';
import type {
  BrowserInteractiveInput,
  BrowserInteractiveKey,
  BrowserOverlayStatus,
  ManagedBrowserFrame,
  ManagedBrowserLiveHandle,
  ManagedBrowserViewport,
  ManagedWebRtcPublisherSession,
} from './drivers/browser-driver.js';

const log = createLogger('ManagedBrowserLive');

export const MANAGED_BROWSER_CONTROL_LEASE_MS = 10_000;
export const MANAGED_BROWSER_BACKGROUND_GRACE_MS = 60_000;
const SCREENCAST_IDLE_STOP_MS = 15_000;
const MAX_PENDING_INPUTS = 32;
const MAX_WEBRTC_VIEWERS_PER_CONVERSATION = 2;

const BARRIER_URL_RE = /(?:^|[/?#._-])(?:login|signin|sign-in|log-in|passport|sso|oauth|authorize|auth\/login|account\/login|cas\/login|captcha|challenge|verify|turnstile|arkose|geetest|waf-verify|security-check|2fa|mfa|otp|checkout|payment|pay|cashier)(?:$|[/?#._-])/i;

function isHttpUrl(raw?: string): boolean {
  return Boolean(raw && /^https?:\/\//i.test(raw.trim()));
}

function normalizedUrlPath(raw: string): string {
  try {
    const parsed = new URL(raw);
    return `${parsed.origin}${parsed.pathname}`.replace(/\/+$/, '');
  } catch {
    return raw.trim();
  }
}

function computeLooksResolved(wait: ReturnType<typeof browserAssistance>, currentUrl: string): boolean {
  if (!wait || wait.status !== 'open' || !isHttpUrl(currentUrl) || !isHttpUrl(wait.checkpoint.url)) {
    return false;
  }
  const category = wait.checkpoint.category;
  const startedOnBarrier = BARRIER_URL_RE.test(wait.checkpoint.url)
    || category === 'login'
    || category === 'captcha'
    || category === 'mfa'
    || category === 'payment';
  if (!startedOnBarrier) return false;
  if (normalizedUrlPath(currentUrl) === normalizedUrlPath(wait.checkpoint.url)) return false;
  return !BARRIER_URL_RE.test(currentUrl);
}

const ALLOWED_KEYS = new Set<BrowserInteractiveKey>([
  'Enter', 'Backspace', 'Tab', 'Escape', 'Delete', 'Home', 'End',
  'PageUp', 'PageDown', 'Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight',
]);

const ALLOWED_MODIFIERS = new Set<BrowserInteractiveModifier>(['Control', 'Meta', 'Alt', 'Shift']);

function validateModifiers(raw: unknown): BrowserInteractiveModifier[] | undefined {
  if (raw === undefined) return undefined;
  if (!Array.isArray(raw) || raw.length > 4) return undefined;
  const out: BrowserInteractiveModifier[] = [];
  for (const item of raw) {
    if (typeof item !== 'string' || !ALLOWED_MODIFIERS.has(item as BrowserInteractiveModifier)) return undefined;
    if (!out.includes(item as BrowserInteractiveModifier)) out.push(item as BrowserInteractiveModifier);
  }
  return out.length ? out : undefined;
}

export interface ManagedBrowserActor {
  deviceId?: string;
  actorKey: string;
  principalId: string;
  deviceName: string;
}

export interface ManagedBrowserLiveSnapshot {
  available: boolean;
  mode: 'managed';
  interactive: boolean;
  webrtcAvailable: boolean;
  /** True when backed by a headed native OS browser window (e.g. Managed Real Chrome) that can be focused. */
  nativeWindowAvailable?: boolean;
  vaultAvailable?: boolean;
  vaultOrigin?: string;
  status: 'running' | 'needs_user' | 'human' | 'ended';
  stopped?: boolean;
  takeoverPending?: boolean;
  approvalPending?: boolean;
  pendingApproval?: ManagedBrowserPendingApproval;
  overlay?: ManagedBrowserOverlayTelemetry;
  /** True when the captured stream already contains an in-page DOM agent overlay. */
  inPageOverlay?: boolean;
  outcome?: 'completed' | 'stopped' | 'incomplete';
  runId?: string;
  driver?: BrowserActivityDriver;
  browserSessionId?: string;
  browserTabId?: string;
  tabs?: ManagedBrowserTabSummary[];
  assistanceId?: string;
  assistanceStatus?: 'open' | 'queued' | 'resuming';
  assistanceCategory?: BrowserAssistanceCategory;
  assistanceVaultAvailable?: boolean;
  assistanceFormHints?: BrowserLoginFormHints;
  reason?: string;
  actionLabel?: string;
  url: string;
  title: string;
  viewport: ManagedBrowserViewport;
  ownControl: boolean;
  controlOwner?: string;
  controlEpoch: number;
  privacyPaused: boolean;
  /** True when the user appears to have navigated past the login/verification barrier during takeover. */
  looksResolved?: boolean;
  hasThumbnail?: boolean;
  focus?: RemoteFocusInfo;
}

export interface ManagedBrowserStoredFrame extends ManagedBrowserFrame {
  seq: number;
}

export type ManagedBrowserFrameResult =
  | { kind: 'frame'; frame: ManagedBrowserStoredFrame }
  | { kind: 'empty' }
  | { kind: 'privacy_paused' }
  | { kind: 'unavailable' };

export interface ManagedWebRtcViewerPeer {
  peerId: string;
  actor: ManagedBrowserActor;
  isActive: () => boolean;
  send: (message: BrowserPreviewServerMessage) => void;
}

export class ManagedBrowserLiveError extends Error {
  constructor(readonly code: string, message: string, readonly status = 409) {
    super(message);
    this.name = 'ManagedBrowserLiveError';
  }
}

interface ControlLease extends ManagedBrowserActor {
  epoch: number;
  leaseExpiresAt: number;
  lastSeq: number;
}

interface FrameWaiter {
  deviceId?: string;
  actorKey: string;
  resolve: (result: ManagedBrowserFrameResult) => void;
}

interface WebRtcViewerSession {
  requestId: string;
  conversationId: string;
  peer: ManagedWebRtcViewerPeer;
  publisher?: ManagedWebRtcPublisherSession;
  expiresAt: number;
  closed: boolean;
}

interface ManagedLiveEntry {
  conversationId: string;
  runId?: string;
  driver?: BrowserActivityDriver;
  browserSessionId: string;
  handle: ManagedBrowserLiveHandle;
  url: string;
  title: string;
  actionLabel?: string;
  controlEpoch: number;
  controlOwner?: ControlLease;
  vaultOwner?: ManagedBrowserActor;
  takeoverPending?: boolean;
  stopped?: boolean;
  latestFocus?: RemoteFocusInfo;
  focusProbeStop?: () => Promise<void>;
  overlaySeq: number;
  latestOverlay?: ManagedBrowserOverlayTelemetry;
  overlayUnsub?: () => void;
  screencastStop?: () => Promise<void>;
  screencastStarting?: Promise<void>;
  screencastStopping?: Promise<void>;
  screencastGeneration: number;
  lastFramePollAt: number;
  frameSeq: number;
  latestFrame?: ManagedBrowserStoredFrame;
  /** Last non-sensitive Agent-driven JPEG frame kept for post-run visual receipt (cleared on human takeover). */
  lastCleanFrame?: Uint8Array;
  lastCleanFrameAt?: number;
  lastResolvedHintUrl?: string;
  frameWaiters: Set<FrameWaiter>;
  webrtcViewers: Map<string, WebRtcViewerSession>;
  inputQueue: Promise<unknown>;
  pendingInputs: number;
  pendingMoveEvent?: {
    actorKey: string;
    epoch: number;
    event: Extract<BrowserInteractiveInput, { kind: 'pointer' }>;
  };
  closed: boolean;
}

export interface ManagedBrowserLiveRuntimeDeps {
  isRunActive: (conversationId: string) => boolean;
  getActiveRunId?: (conversationId: string) => string | undefined;
  waitForIdle: (conversationId: string) => Promise<void>;
  pinSession: (conversationId: string) => void;
  unpinSession: (conversationId: string) => void;
  setHumanControlled?: (conversationId: string, active: boolean) => void;
  markProtectedValues?: (conversationId: string, values: readonly string[]) => void;
  suspendForTakeover?: (conversationId: string, checkpoint: BrowserAssistanceCheckpoint) => void;
  resumeBrowserAssistance: (conversationId: string, waitId: string) => void;
  abortRun?: (conversationId: string, runId?: string) => Promise<void> | void;
  onStatusChanged?: (conversationId: string, status: ManagedBrowserLiveSnapshot) => void;
}

function validateDataChannelEvent(raw: unknown): BrowserInteractiveInput | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const candidate = raw as Record<string, unknown>;
  if (candidate.kind === 'pointer') {
    const phase = candidate.phase;
    const x = candidate.x;
    const y = candidate.y;
    const button = candidate.button;
    const inputMode = candidate.inputMode;
    const clickCount = candidate.clickCount;
    const modifiers = candidate.modifiers !== undefined ? validateModifiers(candidate.modifiers) : undefined;
    if (
      (phase !== 'down' && phase !== 'move' && phase !== 'up' && phase !== 'cancel' && phase !== 'click')
      || typeof x !== 'number' || !Number.isFinite(x) || x < 0 || x > 1
      || typeof y !== 'number' || !Number.isFinite(y) || y < 0 || y > 1
      || (button !== undefined && button !== 'left' && button !== 'right' && button !== 'middle')
      || (inputMode !== undefined && inputMode !== 'touch' && inputMode !== 'mouse')
      || (clickCount !== undefined && clickCount !== 1 && clickCount !== 2 && clickCount !== 3)
      || (candidate.modifiers !== undefined && !modifiers)
    ) return undefined;
    return {
      kind: 'pointer',
      phase,
      x,
      y,
      ...(button ? { button } : {}),
      ...(inputMode ? { inputMode } : {}),
      ...(clickCount ? { clickCount } : {}),
      ...(modifiers ? { modifiers } : {}),
    };
  }
  if (candidate.kind === 'wheel') {
    const { x, y, deltaX, deltaY } = candidate;
    if (
      typeof x !== 'number' || !Number.isFinite(x) || x < 0 || x > 1
      || typeof y !== 'number' || !Number.isFinite(y) || y < 0 || y > 1
      || typeof deltaX !== 'number' || !Number.isFinite(deltaX) || deltaX < -2000 || deltaX > 2000
      || typeof deltaY !== 'number' || !Number.isFinite(deltaY) || deltaY < -2000 || deltaY > 2000
    ) return undefined;
    return { kind: 'wheel', x, y, deltaX, deltaY };
  }
  if (candidate.kind === 'text') {
    if (typeof candidate.text !== 'string' || candidate.text.length < 1 || candidate.text.length > 1024) return undefined;
    return { kind: 'text', text: candidate.text };
  }
  if (candidate.kind === 'key') {
    const key = candidate.key;
    const modifiers = candidate.modifiers !== undefined ? validateModifiers(candidate.modifiers) : undefined;
    if (typeof key !== 'string' || (candidate.modifiers !== undefined && !modifiers)) return undefined;
    const isSpecial = ALLOWED_KEYS.has(key as BrowserInteractiveKey);
    const isModifiedShortcut = Boolean(modifiers && modifiers.length > 0 && /^[a-zA-Z0-9]$/.test(key));
    if (!isSpecial && !isModifiedShortcut) return undefined;
    return { kind: 'key', key, ...(modifiers ? { modifiers } : {}) };
  }
  if (candidate.kind === 'navigate') {
    if (candidate.action === 'back' || candidate.action === 'forward' || candidate.action === 'reload') {
      return { kind: 'navigate', action: candidate.action };
    }
    if (candidate.action === 'goto' && typeof candidate.url === 'string') {
      const trimmed = candidate.url.trim();
      if (trimmed.length >= 1 && trimmed.length <= 2048 && /^https?:\/\//i.test(trimmed)) {
        return { kind: 'navigate', action: 'goto', url: trimmed };
      }
    }
    return undefined;
  }
  if (candidate.kind === 'tab') {
    const action = candidate.action;
    if (action !== 'activate' && action !== 'close' && action !== 'create') return undefined;
    const tabId = typeof candidate.tabId === 'string' && candidate.tabId.trim() ? candidate.tabId.trim() : undefined;
    const rawUrl = typeof candidate.url === 'string' && candidate.url.trim() ? candidate.url.trim() : undefined;
    if ((action === 'activate' || action === 'close') && !tabId) return undefined;
    if (rawUrl && (rawUrl.length > 2048 || !/^https?:\/\//i.test(rawUrl))) return undefined;
    return { kind: 'tab', action, ...(tabId ? { tabId } : {}), ...(rawUrl ? { url: rawUrl } : {}) };
  }
  return undefined;
}

// Control expires on disconnect. A filled form stays private until explicit handback.
// Only a paired device can reconnect with a new client ID.
function privacyPausedFor(entry: ManagedLiveEntry, actorKey?: string, deviceId?: string): boolean {
  if (entry.controlOwner) return entry.controlOwner.actorKey !== actorKey;
  const owner = entry.vaultOwner;
  return Boolean(owner && owner.actorKey !== actorKey && (!owner.deviceId || owner.deviceId !== deviceId));
}

export class ManagedBrowserLiveRuntime {
  private readonly entries = new Map<string, ManagedLiveEntry>();
  private readonly webrtcByRequestId = new Map<string, WebRtcViewerSession>();
  private readonly sweepTimer: ReturnType<typeof setInterval>;

  constructor(private readonly deps: ManagedBrowserLiveRuntimeDeps) {
    this.sweepTimer = setInterval(() => this.sweep(), 1000);
    this.sweepTimer.unref?.();
  }

  close(): void {
    clearInterval(this.sweepTimer);
    for (const conversationId of [...this.entries.keys()]) {
      this.clearSource(conversationId);
    }
  }

  setSource(
    conversationId: string,
    source: { browserSessionId: string; handle: ManagedBrowserLiveHandle; url: string; title: string; driver?: BrowserActivityDriver; actionLabel?: string },
  ): void {
    const existing = this.entries.get(conversationId);
    const runId = this.deps.getActiveRunId?.(conversationId);
    if (existing && existing.browserSessionId === source.browserSessionId && !existing.closed
      && (!existing.stopped || runId === existing.runId)) {
      const nextLabel = source.actionLabel !== undefined ? source.actionLabel : existing.actionLabel;
      const changed = existing.url !== source.url || existing.title !== source.title
        || existing.actionLabel !== nextLabel
        || Boolean(runId && existing.runId !== runId);
      if (runId) existing.runId = runId;
      if (existing.handle !== source.handle) {
        existing.overlayUnsub?.();
        existing.handle.setOverlayConsumerCheck?.(undefined);
        existing.handle = source.handle;
        source.handle.setOverlayConsumerCheck?.(() => this.hasActiveViewers(conversationId));
        existing.overlayUnsub = source.handle.subscribeOverlay?.((overlay) => {
          this.handleOverlayUpdate(existing, overlay);
        });
      }
      existing.url = source.url;
      existing.title = source.title;
      existing.actionLabel = nextLabel;
      if (changed) this.emitStatusChanged(conversationId);
      return;
    }
    if (existing) this.clearSource(conversationId);
    const entry: ManagedLiveEntry = {
      conversationId,
      runId,
      driver: source.driver,
      browserSessionId: source.browserSessionId,
      handle: source.handle,
      url: source.url,
      title: source.title,
      actionLabel: source.actionLabel,
      controlEpoch: 0,
      overlaySeq: 0,
      screencastGeneration: 0,
      lastFramePollAt: 0,
      frameSeq: 0,
      frameWaiters: new Set(),
      webrtcViewers: new Map(),
      inputQueue: Promise.resolve(),
      pendingInputs: 0,
      closed: false,
    };
    this.entries.set(conversationId, entry);
    source.handle.setOverlayConsumerCheck?.(() => this.hasActiveViewers(conversationId));
    entry.overlayUnsub = source.handle.subscribeOverlay?.((overlay) => {
      this.handleOverlayUpdate(entry, overlay);
    });
    this.emitStatusChanged(conversationId);
  }

  notifyNeedsUser(conversationId: string): void {
    const entry = this.entries.get(conversationId);
    if (entry) entry.actionLabel = undefined;
    this.emitStatusChanged(conversationId);
  }

  setActionLabel(conversationId: string, actionLabel?: string): void {
    const entry = this.entries.get(conversationId);
    if (!entry || entry.closed) return;
    const normalized = actionLabel?.trim() || undefined;
    if (entry.actionLabel === normalized) return;
    entry.actionLabel = normalized;
    this.emitStatusChanged(conversationId);
  }

  finishRun(conversationId: string, runId: string, status: string): void {
    const entry = this.entries.get(conversationId);
    if (entry?.runId !== runId || status === 'suspended') return;
    if (status !== 'success' && status !== 'error' && status !== 'aborted' && status !== 'cancelled') return;
    const wait = browserAssistance(conversationId);
    // Note: when a `browser_resume` run ends normally (`success`/`cancelled`/`aborted`),
    // `wait.status` is still `'resuming'` until `SessionInputCoordinator` calls `finishBrowserAssistance`
    // right after `agent.run.ended`. Only preserve a `'resuming'` wait on `'error'` (which reopens it).
    const hasActiveAssistance = Boolean(
      wait
      && wait.checkpoint.browserSessionId === entry.browserSessionId
      && (wait.status === 'open' || wait.status === 'queued' || (wait.status === 'resuming' && status === 'error')),
    );
    // Preserve the live session while human takeover, Vault injection, or an active assistance wait is in progress.
    if (entry.controlOwner || entry.vaultOwner || entry.takeoverPending || hasActiveAssistance) {
      this.emitStatusChanged(conversationId);
      return;
    }
    const outcome = status === 'success' ? 'completed' : 'incomplete';
    const eligibleForThumbnail = outcome === 'completed' && !entry.stopped;
    const staleOrMissingFrame = !entry.lastCleanFrame
      || !entry.lastCleanFrameAt
      || (Date.now() - entry.lastCleanFrameAt > 1_000);
    const captureHandle = eligibleForThumbnail && staleOrMissingFrame && entry.handle.captureThumbnail
      ? entry.handle
      : undefined;
    const sessionId = entry.browserSessionId;
    const controlEpoch = entry.controlEpoch;
    const viewport = entry.handle.getViewport();
    this.recordOutcome(entry, outcome);
    this.clearSource(conversationId);
    if (captureHandle) {
      void this.captureFinalOutcomeThumbnail(conversationId, runId, sessionId, captureHandle, controlEpoch, viewport);
    }
  }

  private async captureFinalOutcomeThumbnail(
    conversationId: string,
    runId: string,
    browserSessionId: string,
    handle: ManagedBrowserLiveHandle,
    controlEpoch: number,
    viewport: ManagedBrowserViewport,
  ): Promise<void> {
    if (!handle.captureThumbnail) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const bytes = await Promise.race([
        handle.captureThumbnail(),
        new Promise<undefined>((resolve) => {
          timer = setTimeout(() => resolve(undefined), 2_500);
          timer.unref?.();
        }),
      ]);
      if (!bytes || bytes.byteLength === 0 || bytes.byteLength > MAX_OUTCOME_THUMBNAIL_BYTES) return;
      const saved = saveBrowserOutcomeThumbnail(conversationId, runId, bytes);
      if (!saved) return;
      // Only push an ended status refresh if no newer live browser session has taken over this conversation.
      if (this.entries.has(conversationId)) return;
      const latest = latestBrowserOutcome(conversationId);
      const result = latest?.runId === runId ? latest : undefined;
      this.deps.onStatusChanged?.(conversationId, {
        available: false,
        mode: 'managed',
        interactive: false,
        webrtcAvailable: false,
        status: 'ended',
        stopped: false,
        outcome: result?.outcome ?? 'completed',
        runId,
        browserSessionId,
        url: result?.url ?? '',
        title: result?.title ?? '',
        viewport,
        ownControl: false,
        controlEpoch,
        privacyPaused: false,
        hasThumbnail: true,
      });
    } catch {
      // Final-frame thumbnail capture is strictly best-effort.
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  private recordOutcome(entry: ManagedLiveEntry, outcome: 'completed' | 'stopped' | 'incomplete'): void {
    const cleanThumbnail = outcome === 'completed' && !entry.controlOwner && !entry.vaultOwner && !entry.takeoverPending && !entry.stopped
      ? entry.lastCleanFrame
      : undefined;
    if (entry.runId) saveBrowserOutcome(entry.conversationId, {
      runId: entry.runId,
      browserSessionId: entry.browserSessionId,
      url: entry.url,
      ...(entry.title ? { title: entry.title } : {}),
      outcome,
      ...(cleanThumbnail ? { thumbnail: cleanThumbnail } : {}),
    });
  }

  clearSource(conversationId: string): void {
    const entry = this.entries.get(conversationId);
    if (!entry) return;
    entry.closed = true;
    this.entries.delete(conversationId);
    entry.overlayUnsub?.();
    entry.overlayUnsub = undefined;
    entry.handle.setOverlayConsumerCheck?.(undefined);
    entry.latestOverlay = undefined;
    this.stopFocusProbe(entry);
    this.deps.setHumanControlled?.(conversationId, false);
    this.deps.unpinSession(conversationId);
    for (const waiter of entry.frameWaiters) {
      waiter.resolve({ kind: 'unavailable' });
    }
    entry.frameWaiters.clear();
    for (const viewer of [...entry.webrtcViewers.values()]) {
      this.closeWebRtcSessionInternal(entry, viewer, 'ended');
    }
    this.stopScreencast(entry);
    const latest = latestBrowserOutcome(conversationId);
    const result = latest?.runId === entry.runId ? latest : undefined;
    this.deps.onStatusChanged?.(conversationId, {
      available: false,
      mode: 'managed',
      interactive: false,
      webrtcAvailable: false,
      status: 'ended',
      stopped: entry.stopped,
      outcome: result?.outcome,
      runId: entry.runId,
      browserSessionId: entry.browserSessionId,
      url: result?.url ?? '',
      title: '',
      viewport: entry.handle.getViewport(),
      ownControl: false,
      controlEpoch: entry.controlEpoch,
      privacyPaused: false,
      ...(result?.hasThumbnail ? { hasThumbnail: true } : {}),
    });
  }

  isSessionPinned(conversationId: string): boolean {
    const entry = this.entries.get(conversationId);
    if (!entry || entry.closed) return false;
    const now = Date.now();
    if (entry.controlOwner && entry.controlOwner.leaseExpiresAt > now) return true;
    if (entry.runId && activeBrowserApproval(conversationId, entry.runId)) return true;
    const wait = browserAssistance(conversationId);
    if (!wait) return false;
    if (wait.status === 'queued' || wait.status === 'resuming') return true;
    if (wait.status === 'open') {
      return !wait.pinDeadlineAt || now < wait.pinDeadlineAt;
    }
    return false;
  }

  isHumanControlled(conversationId: string): boolean {
    const entry = this.entries.get(conversationId);
    if (!entry || entry.closed) return false;
    return Boolean(entry.controlOwner && entry.controlOwner.leaseExpiresAt > Date.now());
  }

  hasActiveViewers(conversationId: string): boolean {
    const entry = this.entries.get(conversationId);
    if (!entry || entry.closed || entry.stopped) return false;
    return entry.webrtcViewers.size > 0
      || entry.frameWaiters.size > 0
      || (entry.lastFramePollAt > 0 && Date.now() - entry.lastFramePollAt <= 5_000);
  }

  /** Number of managed browser sessions actively pinned by human takeover, assistance waits, or live viewers. */
  getPinnedSessionCount(): number {
    let count = 0;
    for (const [conversationId, entry] of this.entries.entries()) {
      if (entry.closed || entry.stopped) continue;
      if (this.isSessionPinned(conversationId) || this.hasActiveViewers(conversationId)) {
        count += 1;
      }
    }
    return count;
  }

  available(conversationId: string): boolean {
    const entry = this.entries.get(conversationId);
    if (!entry || entry.closed || entry.stopped) return false;
    if (this.deps.isRunActive(conversationId) || this.isSessionPinned(conversationId)) return true;
    // Keep a still-alive managed browser accessible for an open assistance wait even after
    // the soft Cloud Cell `pinDeadlineAt` expires, so users are not locked out of live takeover/Vault.
    const wait = browserAssistance(conversationId);
    return Boolean(wait?.status === 'open' && wait.checkpoint.browserSessionId === entry.browserSessionId);
  }

  status(conversationId: string, actorKey?: string, deviceId?: string): ManagedBrowserLiveSnapshot | undefined {
    const entry = this.entries.get(conversationId);
    if (!entry || entry.closed || (!entry.stopped && !this.available(conversationId))) return undefined;
    this.expireControlLeaseIfNeeded(entry);
    const wait = browserAssistance(conversationId);
    const openWait = wait?.checkpoint.browserSessionId === entry.browserSessionId
      && (wait.status === 'open' || wait.status === 'queued' || wait.status === 'resuming') ? wait : undefined;
    const owner = entry.controlOwner;
    const ownControl = Boolean(owner && actorKey && owner.actorKey === actorKey);
    const privacyPaused = privacyPausedFor(entry, actorKey, deviceId);
    const url = privacyPaused ? '' : entry.handle.getUrl() || '';
    const vaultOrigin = ownControl && entry.handle.fillCredentials ? browserVaultOrigin(url) : undefined;
    const approvalWait = entry.runId ? activeBrowserApproval(conversationId, entry.runId) : undefined;
    const assistanceVaultAvailable = Boolean(
      openWait?.status === 'open'
      && !owner
      && !entry.takeoverPending
      && !approvalWait
      && !privacyPaused
      && !entry.stopped
      && entry.handle.fillCredentials
      && browserVaultOrigin(url || entry.url),
    );
    const state: ManagedBrowserLiveSnapshot['status'] = owner
      ? 'human'
      : openWait?.status === 'open'
        ? 'needs_user'
        : 'running';
    const approvalTargetRect = approvalWait ? getBrowserApprovalRect(approvalWait.approvalKey) : undefined;
    const pendingApproval: ManagedBrowserPendingApproval | undefined = !privacyPaused && approvalWait
      ? {
          requestId: approvalWait.id,
          version: approvalWait.version,
          operation: approvalWait.approval?.operation || 'Browser action',
          target: approvalWait.approval?.target || '',
          ...(approvalWait.approval?.impact ? { impact: approvalWait.approval.impact } : {}),
          question: approvalWait.question,
          ...(approvalWait.approval?.riskTier ? { riskTier: approvalWait.approval.riskTier } : {}),
          ...(approvalWait.expiresAt ? { expiresAt: approvalWait.expiresAt } : {}),
          ...(approvalWait.approval?.allowedDecisions ? { allowedDecisions: approvalWait.approval.allowedDecisions } : {}),
          ...(approvalWait.approval?.rememberScope?.label ? { rememberLabel: approvalWait.approval.rememberScope.label } : {}),
          ...(approvalTargetRect ? { targetRect: approvalTargetRect } : {}),
        }
      : undefined;
    const looksResolved = ownControl && openWait?.status === 'open'
      ? computeLooksResolved(openWait, url || entry.url)
      : false;
    return {
      available: !entry.stopped,
      mode: 'managed',
      interactive: !entry.stopped,
      webrtcAvailable: typeof entry.handle.createWebRtcPublisher === 'function',
      ...(entry.handle.hasNativeWindow?.() ? { nativeWindowAvailable: true } : {}),
      vaultAvailable: Boolean(entry.handle.fillCredentials),
      ...(vaultOrigin ? { vaultOrigin } : {}),
      status: entry.stopped ? 'ended' : state,
      stopped: entry.stopped,
      takeoverPending: entry.takeoverPending,
      approvalPending: Boolean(approvalWait),
      ...(pendingApproval ? { pendingApproval } : {}),
      ...(!privacyPaused && !owner && !entry.stopped && entry.latestOverlay ? { overlay: entry.latestOverlay } : {}),
      ...(typeof entry.handle.hasInPageOverlay === 'function' ? { inPageOverlay: entry.handle.hasInPageOverlay() } : {}),
      ...(entry.runId ? { runId: entry.runId } : {}),
      ...(entry.driver ? { driver: entry.driver } : {}),
      browserSessionId: entry.browserSessionId,
      browserTabId: entry.handle.getActiveTabId?.(),
      ...(!privacyPaused && entry.handle.getTabs ? { tabs: entry.handle.getTabs() } : {}),
      assistanceId: openWait?.id,
      assistanceStatus: openWait?.status as ManagedBrowserLiveSnapshot['assistanceStatus'],
      ...(openWait?.checkpoint.category ? { assistanceCategory: openWait.checkpoint.category } : {}),
      ...(assistanceVaultAvailable ? { assistanceVaultAvailable } : {}),
      ...(openWait?.checkpoint.formHints ? { assistanceFormHints: openWait.checkpoint.formHints } : {}),
      reason: openWait?.checkpoint.reason,
      ...(entry.actionLabel && state === 'running' ? { actionLabel: entry.actionLabel } : {}),
      url: url || (privacyPaused || ownControl ? '' : entry.url),
      title: privacyPaused ? '' : entry.title,
      viewport: entry.handle.getViewport(),
      ownControl,
      controlOwner: owner?.deviceName,
      controlEpoch: entry.controlEpoch,
      privacyPaused,
      ...(looksResolved ? { looksResolved: true } : {}),
      ...(ownControl && entry.latestFocus ? { focus: entry.latestFocus } : {}),
    };
  }

  async openWebRtcViewer(
    conversationId: string,
    requestId: string,
    peer: ManagedWebRtcViewerPeer,
  ): Promise<boolean> {
    if (!peer.isActive()) return false;
    const entry = this.entries.get(conversationId);
    if (!entry || entry.closed || !this.available(conversationId) || !entry.handle.createWebRtcPublisher) {
      peer.send({ type: 'closed', requestId, reason: 'unavailable' });
      return false;
    }
    if (this.webrtcByRequestId.has(requestId) || entry.webrtcViewers.size >= MAX_WEBRTC_VIEWERS_PER_CONVERSATION) {
      peer.send({ type: 'closed', requestId, reason: 'busy' });
      return false;
    }
    const viewer: WebRtcViewerSession = {
      requestId,
      conversationId,
      peer,
      expiresAt: Date.now() + BROWSER_PREVIEW_LEASE_MS,
      closed: false,
    };
    entry.webrtcViewers.set(requestId, viewer);
    this.webrtcByRequestId.set(requestId, viewer);

    const ice = browserPreviewIce();
    try {
      // Capture and negotiate in parallel. The source owns the only frame cache,
      // invalidated on every privacy boundary, including while the page opens.
      this.expireControlLeaseIfNeeded(entry);
      if (!privacyPausedFor(entry, peer.actor.actorKey, peer.actor.deviceId)) {
        const generation = entry.screencastGeneration;
        void this.ensureScreencast(entry).catch((err) => {
          if (viewer.closed || entry.screencastGeneration !== generation) return;
          this.closeWebRtcSessionInternal(entry, viewer, 'unavailable');
          log.warn({ err, conversationId }, 'Failed to start managed screencast for WebRTC viewer');
        });
      }
      const publisher = await entry.handle.createWebRtcPublisher(ice, {
        onSignal: (signal) => {
          if (!viewer.closed && viewer.peer.isActive()) {
            viewer.peer.send({ type: 'signal', requestId, signal });
          }
        },
        onControl: (message) => {
          void this.handleDataChannelControl(entry, viewer, message);
        },
        onClosed: (reason) => {
          this.closeWebRtcSessionInternal(entry, viewer, reason);
        },
      });
      if (!publisher || viewer.closed || entry.closed || !peer.isActive()
        || viewer.expiresAt <= Date.now() || !this.available(conversationId)) {
        await publisher?.close().catch(() => {});
        this.closeWebRtcSessionInternal(entry, viewer, 'unavailable');
        return false;
      }
      viewer.publisher = publisher;
      this.expireControlLeaseIfNeeded(entry);
      const isPrivacyPaused = privacyPausedFor(entry, peer.actor.actorKey, peer.actor.deviceId);
      if (isPrivacyPaused) {
        publisher.setPrivacyPaused(true, (entry.controlOwner ?? entry.vaultOwner)?.deviceName);
      } else if (entry.latestFrame) {
        publisher.pushFrame(entry.latestFrame);
      }
      if (entry.controlOwner && !entry.focusProbeStop) {
        this.startFocusProbe(entry);
      }
      peer.send({ type: 'accepted', requestId, ice, mode: 'managed', dataChannel: true });
      peer.send({ type: 'lease', requestId });
      return true;
    } catch (error) {
      log.warn({ err: error, conversationId }, 'Failed to open Chromium WebRTC publisher; viewer will fall back to snapshot');
      this.closeWebRtcSessionInternal(entry, viewer, 'unavailable');
      return false;
    }
  }

  hasWebRtcRequest(requestId: string): boolean {
    return this.webrtcByRequestId.has(requestId);
  }

  async handleWebRtcSignal(requestId: string, peerId: string, signal: BrowserPreviewSignal): Promise<void> {
    const viewer = this.webrtcByRequestId.get(requestId);
    if (!viewer || viewer.closed || viewer.peer.peerId !== peerId || !viewer.publisher) return;
    viewer.expiresAt = Date.now() + BROWSER_PREVIEW_LEASE_MS;
    await viewer.publisher.handleSignal(signal);
  }

  renewWebRtcViewer(requestId: string, peerId: string): void {
    const viewer = this.webrtcByRequestId.get(requestId);
    if (!viewer || viewer.closed || viewer.peer.peerId !== peerId) return;
    viewer.expiresAt = Date.now() + BROWSER_PREVIEW_LEASE_MS;
    viewer.peer.send({ type: 'lease', requestId });
  }

  setWebRtcQuality(requestId: string, peerId: string, quality: BrowserPreviewQuality): void {
    const viewer = this.webrtcByRequestId.get(requestId);
    if (!viewer || viewer.closed || viewer.peer.peerId !== peerId) return;
    viewer.publisher?.setQuality(quality);
    viewer.peer.send({ type: 'quality', requestId, quality });
  }

  closeWebRtcViewer(requestId: string, peerId?: string): void {
    const viewer = this.webrtcByRequestId.get(requestId);
    if (!viewer || (peerId && viewer.peer.peerId !== peerId)) return;
    const entry = this.entries.get(viewer.conversationId);
    if (entry) {
      this.closeWebRtcSessionInternal(entry, viewer, 'ended');
    } else {
      viewer.closed = true;
      this.webrtcByRequestId.delete(requestId);
      void viewer.publisher?.close().catch(() => {});
    }
  }

  closeWebRtcPeer(peerId: string): void {
    for (const viewer of [...this.webrtcByRequestId.values()]) {
      if (viewer.peer.peerId === peerId) {
        this.closeWebRtcViewer(viewer.requestId);
      }
    }
  }

  async focusNativeWindow(
    conversationId: string,
    anchorBounds?: { x: number; y: number; width: number; height: number },
  ): Promise<boolean> {
    const entry = this.entries.get(conversationId);
    if (!entry || entry.closed || entry.stopped || !entry.handle.focusNativeWindow) {
      return false;
    }
    await entry.handle.focusNativeWindow(anchorBounds);
    return true;
  }

  async takeover(
    conversationId: string, actor: ManagedBrowserActor, browserSessionId?: string, assistanceId?: string,
    stillViewing?: () => boolean,
    options?: { nativeView?: boolean },
  ): Promise<ManagedBrowserLiveSnapshot> {
    const entry = this.requireLiveEntry(conversationId);
    this.checkTarget(entry, browserSessionId, assistanceId);
    if (entry.runId && activeBrowserApproval(conversationId, entry.runId)) {
      throw new ManagedBrowserLiveError('BROWSER_APPROVAL_PENDING', 'Review the pending website approval before taking control.', 409);
    }
    this.expireControlLeaseIfNeeded(entry);
    if (!entry.controlOwner && privacyPausedFor(entry, actor.actorKey, actor.deviceId)) {
      throw new ManagedBrowserLiveError('BROWSER_CONTROL_BUSY', 'Resume on the device that filled the form.', 409);
    }
    if (entry.controlOwner && entry.controlOwner.actorKey !== actor.actorKey) {
      throw new ManagedBrowserLiveError('BROWSER_CONTROL_BUSY', `${entry.controlOwner.deviceName} is currently controlling this browser.`, 409);
    }
    if (entry.controlOwner) {
      entry.controlOwner.leaseExpiresAt = Date.now() + MANAGED_BROWSER_CONTROL_LEASE_MS;
      return this.status(conversationId, actor.actorKey)!;
    }
    if (entry.takeoverPending) throw new ManagedBrowserLiveError('BROWSER_CONTROL_BUSY', 'Browser control is being transferred.', 409);
    entry.takeoverPending = true;
    entry.lastCleanFrame = undefined;
    entry.lastCleanFrameAt = undefined;
    this.deps.pinSession(conversationId);
    this.deps.setHumanControlled?.(conversationId, true);
    this.emitStatusChanged(conversationId);
    try {
      try {
        await this.deps.waitForIdle(conversationId);
      } catch (error) {
        throw new ManagedBrowserLiveError('BROWSER_CONTROL_BUSY', error instanceof Error ? error.message : 'A browser action is still in progress.', 409);
      }
      if (entry.closed || entry.stopped) throw new ManagedBrowserLiveError('BROWSER_SESSION_CLOSED', 'The managed browser session has ended.', 404);
      this.checkTarget(entry, browserSessionId, assistanceId);
      if (stillViewing && !stillViewing()) {
        throw new ManagedBrowserLiveError('BROWSER_CONTROL_LOST', 'Viewer disconnected before control was granted.', 409);
      }
      if (entry.runId && activeBrowserApproval(conversationId, entry.runId)) {
        throw new ManagedBrowserLiveError('BROWSER_APPROVAL_PENDING', 'Review the pending website approval before taking control.', 409);
      }
      const wait = browserAssistance(conversationId);
      if (wait?.status !== 'open' || wait.checkpoint.browserSessionId !== entry.browserSessionId) {
        this.deps.suspendForTakeover?.(conversationId, {
          browserSessionId: entry.browserSessionId,
          reason: 'The user took control of the browser.',
          url: entry.handle.getUrl() || entry.url,
          title: entry.title,
        });
      }
      entry.controlEpoch += 1;
      entry.lastResolvedHintUrl = undefined;
      entry.controlOwner = {
        actorKey: actor.actorKey,
        principalId: actor.principalId,
        deviceId: actor.deviceId,
        deviceName: actor.deviceName,
        epoch: entry.controlEpoch,
        leaseExpiresAt: Date.now() + MANAGED_BROWSER_CONTROL_LEASE_MS,
        lastSeq: 0,
      };
      this.notifyPrivacyPauseToOthers(entry, actor.actorKey, actor.deviceName);
      this.clearLiveOverlay(entry);
      void entry.handle.clearOverlay?.().catch(() => {});
      if (!options?.nativeView || entry.webrtcViewers.size > 0) {
        this.startFocusProbe(entry);
      }
    } finally {
      entry.takeoverPending = false;
      if (!entry.closed && !entry.stopped && !entry.controlOwner) {
        this.deps.setHumanControlled?.(conversationId, false);
        if (!this.isSessionPinned(conversationId)) this.deps.unpinSession(conversationId);
        this.emitStatusChanged(conversationId);
      }
    }
    if (!options?.nativeView || entry.webrtcViewers.size > 0 || entry.frameWaiters.size > 0) {
      void this.ensureScreencast(entry).catch((err) => {
        log.warn({ err, conversationId }, 'Failed to start managed browser screencast during takeover');
      });
    }
    const snapshot = this.status(conversationId, actor.actorKey)!;
    this.emitStatusChanged(conversationId);
    return snapshot;
  }

  heartbeat(conversationId: string, actorKey: string, epoch: number): ManagedBrowserLiveSnapshot {
    const entry = this.requireLiveEntry(conversationId);
    this.expireControlLeaseIfNeeded(entry);
    if (!entry.controlOwner || entry.controlOwner.actorKey !== actorKey || entry.controlOwner.epoch !== epoch) {
      throw new ManagedBrowserLiveError('BROWSER_CONTROL_LOST', 'Browser control lease is no longer active.', 409);
    }
    entry.controlOwner.leaseExpiresAt = Date.now() + MANAGED_BROWSER_CONTROL_LEASE_MS;
    this.maybeEmitTakeoverResolvedHint(entry);
    return this.status(conversationId, actorKey)!;
  }

  /**
   * Temporarily extends the control lease (up to 60s) when a mobile user switches to
   * SMS / Authenticator / WeChat during login, MFA, or CAPTCHA verification so control
   * is not lost while fetching a verification code or scanning a QR code.
   */
  pauseForBackgroundGrace(
    conversationId: string,
    actorKey: string,
    epoch: number,
    graceMs = MANAGED_BROWSER_BACKGROUND_GRACE_MS,
  ): ManagedBrowserLiveSnapshot {
    const entry = this.requireLiveEntry(conversationId);
    this.expireControlLeaseIfNeeded(entry);
    if (!entry.controlOwner || entry.controlOwner.actorKey !== actorKey || entry.controlOwner.epoch !== epoch) {
      throw new ManagedBrowserLiveError('BROWSER_CONTROL_LOST', 'Browser control lease is no longer active.', 409);
    }
    const clampedGrace = Math.min(MANAGED_BROWSER_BACKGROUND_GRACE_MS, Math.max(MANAGED_BROWSER_CONTROL_LEASE_MS, Math.floor(graceMs)));
    entry.controlOwner.leaseExpiresAt = Date.now() + clampedGrace;
    return this.status(conversationId, actorKey)!;
  }

  private maybeEmitTakeoverResolvedHint(entry: ManagedLiveEntry): void {
    const owner = entry.controlOwner;
    if (!owner) return;
    const wait = browserAssistance(entry.conversationId);
    const currentUrl = entry.handle.getUrl() || '';
    if (!currentUrl || currentUrl === entry.lastResolvedHintUrl) return;
    if (!computeLooksResolved(wait, currentUrl)) return;
    entry.lastResolvedHintUrl = currentUrl;
    for (const viewer of entry.webrtcViewers.values()) {
      if (!viewer.closed && viewer.peer.actor.actorKey === owner.actorKey) {
        viewer.publisher?.sendControl({ type: 'takeover_hint', looksResolved: true, url: currentUrl });
      }
    }
    this.emitStatusChanged(entry.conversationId);
  }

  release(conversationId: string, actorKey: string, epoch?: number): ManagedBrowserLiveSnapshot | undefined {
    const entry = this.entries.get(conversationId);
    if (!entry || entry.closed) return undefined;
    if (entry.controlOwner && entry.controlOwner.actorKey === actorKey
      && (epoch === undefined || entry.controlOwner.epoch === epoch)) {
      entry.controlOwner = undefined;
      this.stopFocusProbe(entry);
      this.deps.setHumanControlled?.(conversationId, false);
      this.refreshViewerPrivacy(entry);
      if (!this.isSessionPinned(conversationId)) this.deps.unpinSession(conversationId);
      const snapshot = this.status(conversationId, actorKey);
      this.emitStatusChanged(conversationId);
      return snapshot;
    }
    return this.status(conversationId, actorKey);
  }

  handback(conversationId: string, actorKey: string, epoch?: number, browserSessionId?: string, assistanceId?: string, deviceId?: string): ManagedBrowserLiveSnapshot {
    const entry = this.requireLiveEntry(conversationId);
    this.checkTarget(entry, browserSessionId, assistanceId);
    this.expireControlLeaseIfNeeded(entry);
    const wait = browserAssistance(conversationId);
    if (entry.takeoverPending || (entry.runId && activeBrowserApproval(conversationId, entry.runId))) {
      throw new ManagedBrowserLiveError('BROWSER_CONTROL_BUSY', 'Review the pending browser action first.', 409);
    }
    if (!entry.controlOwner && privacyPausedFor(entry, actorKey, deviceId)) {
      throw new ManagedBrowserLiveError('BROWSER_CONTROL_BUSY', 'Resume on the device that filled the form.', 409);
    }
    const openMatchingWait = Boolean(
      epoch === undefined
      && assistanceId
      && wait?.id === assistanceId
      && wait.status === 'open'
      && wait.checkpoint.browserSessionId === entry.browserSessionId,
    );
    if ((entry.controlOwner && browserSessionId && epoch !== entry.controlOwner.epoch) || (!entry.controlOwner && !openMatchingWait)) {
      const status = this.status(conversationId, actorKey);
      if (status && assistanceId && wait?.id === assistanceId && (wait.status === 'queued' || wait.status === 'resuming')) return status;
      throw new ManagedBrowserLiveError('BROWSER_CONTROL_LOST', 'Browser control is no longer active. Take over again to continue.', 409);
    }
    if (entry.controlOwner && (entry.controlOwner.actorKey !== actorKey || (epoch !== undefined && entry.controlOwner.epoch !== epoch))) {
      throw new ManagedBrowserLiveError('BROWSER_CONTROL_BUSY', `${entry.controlOwner.deviceName} is currently controlling this browser.`, 409);
    }
    if (entry.pendingInputs > 0) {
      throw new ManagedBrowserLiveError('BROWSER_CONTROL_BUSY', 'Input is still being applied. Try returning control again.', 409);
    }
    if (wait?.status === 'open' && wait.checkpoint.browserSessionId === entry.browserSessionId) {
      this.deps.resumeBrowserAssistance(conversationId, wait.id);
    }
    entry.controlOwner = undefined;
    entry.vaultOwner = undefined;
    entry.lastResolvedHintUrl = undefined;
    this.stopFocusProbe(entry);
    this.deps.setHumanControlled?.(conversationId, false);
    this.refreshViewerPrivacy(entry);
    entry.handle.invalidateRefs();
    this.deps.unpinSession(conversationId);
    const snapshot = this.status(conversationId, actorKey) ?? {
      available: false,
      mode: 'managed',
      interactive: false,
      webrtcAvailable: typeof entry.handle.createWebRtcPublisher === 'function',
      status: 'running',
      browserSessionId: entry.browserSessionId,
      url: entry.handle.getUrl() || entry.url,
      title: entry.title,
      viewport: entry.handle.getViewport(),
      ownControl: false,
      controlEpoch: entry.controlEpoch,
      privacyPaused: false,
    };
    this.emitStatusChanged(conversationId);
    return snapshot;
  }

  /**
   * Release any active live control lease when handback is initiated externally
   * (for example from the Chrome extension side panel) so the resumed agent is
   * not blocked by an orphaned human-control flag.
   */
  clearControlForExternalHandback(conversationId: string): void {
    const entry = this.entries.get(conversationId);
    if (!entry || entry.closed) return;
    entry.controlOwner = undefined;
    entry.vaultOwner = undefined;
    entry.lastResolvedHintUrl = undefined;
    this.stopFocusProbe(entry);
    this.deps.setHumanControlled?.(conversationId, false);
    this.refreshViewerPrivacy(entry);
    entry.handle.invalidateRefs();
    this.deps.unpinSession(conversationId);
    this.emitStatusChanged(conversationId);
  }

  async fillVaultCredentials(
    conversationId: string,
    actorKey: string,
    epoch: number,
    expectedOrigin: string,
    credentials: { username: string; password: string },
  ): Promise<{ filledUsername: boolean; filledPassword: boolean; origin: string }> {
    return this.queueVaultInput(conversationId, actorKey, epoch, expectedOrigin, async handle => {
      if (!handle.fillCredentials) throw new ManagedBrowserLiveError('VAULT_FILL_UNSUPPORTED', 'Autofill is unavailable.', 409);
      const res = await handle.fillCredentials(expectedOrigin, credentials);
      const protectedVals = [
        ...(res.filledPassword ? [credentials.password] : []),
        ...(res.filledUsername ? [credentials.username] : []),
      ];
      if (protectedVals.length > 0) {
        this.deps.markProtectedValues?.(conversationId, protectedVals);
      }
      return { ...res, origin: expectedOrigin };
    });
  }

  async fillVaultTotp(
    conversationId: string,
    actorKey: string,
    epoch: number,
    expectedOrigin: string,
    code: string,
  ): Promise<{ filled: boolean; origin: string }> {
    return this.queueVaultInput(conversationId, actorKey, epoch, expectedOrigin, async handle => {
      if (!handle.fillTotpCode) throw new ManagedBrowserLiveError('VAULT_FILL_UNSUPPORTED', 'Autofill is unavailable.', 409);
      const res = await handle.fillTotpCode(expectedOrigin, code);
      if (res.filled) {
        this.deps.markProtectedValues?.(conversationId, [code]);
      }
      return { ...res, origin: expectedOrigin };
    });
  }

  /**
   * Inject credentials directly from an in-chat Vault login prompt while the browser
   * is paused on an open assistance wait (without requiring manual browser takeover).
   */
  async fillAssistanceVaultCredentials(
    conversationId: string,
    assistanceId: string,
    expectedOrigin: string,
    credentials: { username: string; password: string },
  ): Promise<{ filledUsername: boolean; filledPassword: boolean; origin: string }> {
    return this.queueAssistanceVaultInput(conversationId, assistanceId, expectedOrigin, async handle => {
      if (!handle.fillCredentials) throw new ManagedBrowserLiveError('VAULT_FILL_UNSUPPORTED', 'Autofill is unavailable.', 409);
      const res = await handle.fillCredentials(expectedOrigin, credentials);
      const protectedVals = [
        ...(res.filledPassword ? [credentials.password] : []),
        ...(res.filledUsername ? [credentials.username] : []),
      ];
      if (protectedVals.length > 0) {
        this.deps.markProtectedValues?.(conversationId, protectedVals);
      }
      return { ...res, origin: expectedOrigin };
    });
  }

  /**
   * Inject a TOTP or one-time verification code directly from an in-chat Vault prompt
   * while the browser is paused on an open assistance wait.
   */
  async fillAssistanceVaultTotp(
    conversationId: string,
    assistanceId: string,
    expectedOrigin: string,
    code: string,
  ): Promise<{ filled: boolean; origin: string }> {
    return this.queueAssistanceVaultInput(conversationId, assistanceId, expectedOrigin, async handle => {
      if (!handle.fillTotpCode) throw new ManagedBrowserLiveError('VAULT_FILL_UNSUPPORTED', 'Autofill is unavailable.', 409);
      const res = await handle.fillTotpCode(expectedOrigin, code);
      if (res.filled) {
        this.deps.markProtectedValues?.(conversationId, [code]);
      }
      return { ...res, origin: expectedOrigin };
    });
  }

  /**
   * Clear transient privacy/pin state and emit a live status update when an in-chat
   * assistance Vault login/OTP resumes the paused browser wait without manual takeover.
   */
  notifyAssistanceResumed(conversationId: string): void {
    const entry = this.entries.get(conversationId);
    if (!entry || entry.closed) return;
    entry.vaultOwner = undefined;
    this.refreshViewerPrivacy(entry);
    entry.handle.invalidateRefs();
    this.deps.unpinSession(conversationId);
    this.emitStatusChanged(conversationId);
  }

  private queueAssistanceVaultInput<T>(
    conversationId: string,
    assistanceId: string,
    expectedOrigin: string,
    fill: (handle: ManagedBrowserLiveHandle) => Promise<T>,
  ): Promise<T> {
    const entry = this.requireLiveEntry(conversationId);
    this.expireControlLeaseIfNeeded(entry);
    if (entry.controlOwner) {
      throw new ManagedBrowserLiveError(
        'BROWSER_CONTROL_BUSY',
        `${entry.controlOwner.deviceName} is currently controlling this browser.`,
        409,
      );
    }
    if (entry.takeoverPending || entry.vaultOwner || (entry.runId && activeBrowserApproval(conversationId, entry.runId))) {
      throw new ManagedBrowserLiveError(
        'BROWSER_CONTROL_BUSY',
        'Finish the active browser review or control handoff before filling credentials.',
        409,
      );
    }
    if (entry.pendingInputs) {
      throw new ManagedBrowserLiveError('BROWSER_CONTROL_BUSY', 'Wait for the page to settle and retry.', 409);
    }
    const wait = browserAssistance(conversationId);
    if (!wait || wait.status !== 'open' || wait.id !== assistanceId || wait.checkpoint.browserSessionId !== entry.browserSessionId) {
      throw new ManagedBrowserLiveError(
        'BROWSER_TARGET_CHANGED',
        'The browser login request is no longer active. Refresh and try again.',
        409,
      );
    }
    entry.pendingInputs += 1;
    const task = entry.inputQueue.catch(() => undefined).then(async () => {
      const currentWait = browserAssistance(conversationId);
      if (
        entry.closed
        || entry.stopped
        || entry.controlOwner
        || entry.takeoverPending
        || entry.vaultOwner
        || (entry.runId && activeBrowserApproval(conversationId, entry.runId))
        || !currentWait
        || currentWait.status !== 'open'
        || currentWait.id !== assistanceId
      ) {
        throw new ManagedBrowserLiveError('BROWSER_TARGET_CHANGED', 'The browser login request changed. Retry from the latest prompt.', 409);
      }
      if (URL.parse(entry.handle.getUrl())?.origin !== expectedOrigin) {
        throw new ManagedBrowserLiveError('VAULT_ORIGIN_MISMATCH', 'The active site changed. Check the page and retry.', 409);
      }
      const result = await fill(entry.handle);
      entry.handle.invalidateRefs();
      return result;
    });
    entry.inputQueue = task.then(() => undefined, () => undefined);
    return task.finally(() => {
      entry.pendingInputs = Math.max(0, entry.pendingInputs - 1);
    });
  }

  private queueVaultInput<T>(
    conversationId: string, actorKey: string, epoch: number, expectedOrigin: string,
    fill: (handle: ManagedBrowserLiveHandle) => Promise<T>,
  ): Promise<T> {
    const entry = this.requireLiveEntry(conversationId);
    this.heartbeat(conversationId, actorKey, epoch);
    if (entry.pendingInputs) throw new ManagedBrowserLiveError('BROWSER_CONTROL_BUSY', 'Wait for the page to settle and retry.', 409);
    return this.queueInput(entry, actorKey, epoch, async () => {
      if (URL.parse(entry.handle.getUrl())?.origin !== expectedOrigin) {
        throw new ManagedBrowserLiveError('VAULT_ORIGIN_MISMATCH', 'The active site changed. Check the page and retry.', 409);
      }
      // A driver can partially fill the page before failing or losing the lease.
      entry.vaultOwner = entry.controlOwner;
      const result = await fill(entry.handle);
      entry.handle.invalidateRefs();
      return result;
    });
  }

  private checkTarget(entry: ManagedLiveEntry, browserSessionId?: string, assistanceId?: string): void {
    const wait = assistanceId ? browserAssistance(entry.conversationId) : undefined;
    if ((browserSessionId && browserSessionId !== entry.browserSessionId)
      || (assistanceId && (wait?.id !== assistanceId || wait.checkpoint.browserSessionId !== entry.browserSessionId))) {
      throw new ManagedBrowserLiveError('BROWSER_TARGET_CHANGED', 'The browser target changed. Open the current browser to continue.', 409);
    }
  }

  async setViewportPreset(
    conversationId: string,
    actorKey: string,
    preset: ManagedViewportPreset,
    epoch?: number,
  ): Promise<ManagedBrowserLiveSnapshot> {
    const entry = this.requireLiveEntry(conversationId);
    this.expireControlLeaseIfNeeded(entry);
    if (entry.controlOwner && (entry.controlOwner.actorKey !== actorKey || (epoch !== undefined && entry.controlOwner.epoch !== epoch))) {
      throw new ManagedBrowserLiveError('BROWSER_CONTROL_BUSY', `${entry.controlOwner.deviceName} is currently controlling this browser.`, 409);
    }
    if (!entry.controlOwner && (entry.vaultOwner || this.deps.isRunActive(conversationId))) {
      throw new ManagedBrowserLiveError('BROWSER_CONTROL_BUSY', 'Take over the browser before changing the viewport while a task is running.', 409);
    }
    if (!entry.handle.setViewportPreset) {
      throw new ManagedBrowserLiveError('VIEWPORT_UNSUPPORTED', 'Dynamic viewport switching is not supported by this browser driver.', 409);
    }
    await entry.handle.setViewportPreset(preset);
    const snapshot = this.status(conversationId, actorKey);
    if (!snapshot) {
      throw new ManagedBrowserLiveError('BROWSER_SESSION_CLOSED', 'Browser session closed.', 404);
    }
    this.emitStatusChanged(conversationId);
    return snapshot;
  }

  async stopTask(conversationId: string, actorKey: string, browserSessionId?: string, assistanceId?: string, runId?: string): Promise<void> {
    const entry = this.entries.get(conversationId);
    const currentRunId = this.deps.getActiveRunId?.(conversationId);
    if (entry) this.checkTarget(entry, browserSessionId, assistanceId);
    else if (browserSessionId || assistanceId) this.requireLiveEntry(conversationId);
    if (entry?.stopped) return;
    if ((runId && entry?.runId !== runId) || (entry?.runId && currentRunId && entry.runId !== currentRunId)) {
      throw new ManagedBrowserLiveError('BROWSER_TARGET_CHANGED', 'The browser run changed. Open the current browser to continue.', 409);
    }
    if (entry && !entry.closed) {
      entry.stopped = true;
      this.recordOutcome(entry, 'stopped');
      entry.controlOwner = undefined;
      this.clearLiveOverlay(entry);
      this.stopFocusProbe(entry);
      this.deps.setHumanControlled?.(conversationId, true);
      entry.latestFrame = undefined;
      for (const waiter of entry.frameWaiters) waiter.resolve({ kind: 'unavailable' });
      for (const viewer of [...entry.webrtcViewers.values()]) this.closeWebRtcSessionInternal(entry, viewer, 'ended');
      this.stopScreencast(entry);
    }
    cancelBrowserAssistance(conversationId);
    cancelBrowserApproval(conversationId, entry?.runId);
    if (entry) this.emitStatusChanged(conversationId);
    await this.deps.abortRun?.(conversationId, entry?.runId ?? currentRunId);
    if (entry && this.entries.get(conversationId) === entry) {
      this.deps.unpinSession(conversationId);
      this.deps.setHumanControlled?.(conversationId, false);
      this.emitStatusChanged(conversationId);
    } else {
      log.info({ conversationId, actorKey }, 'Stopped managed browser task');
    }
  }

  async input(
    conversationId: string,
    actorKey: string,
    epoch: number,
    seq: number,
    event: BrowserInteractiveInput,
  ): Promise<void> {
    const entry = this.requireLiveEntry(conversationId);
    this.expireControlLeaseIfNeeded(entry);
    const owner = entry.controlOwner;
    if (!owner || owner.actorKey !== actorKey || owner.epoch !== epoch) {
      throw new ManagedBrowserLiveError('BROWSER_CONTROL_LOST', 'Browser control lease is no longer active.', 409);
    }
    if (!Number.isSafeInteger(seq) || seq <= owner.lastSeq) {
      throw new ManagedBrowserLiveError('BROWSER_INPUT_SEQUENCE', 'Stale input sequence.', 409);
    }
    owner.lastSeq = seq;
    owner.leaseExpiresAt = Date.now() + MANAGED_BROWSER_CONTROL_LEASE_MS;

    // Coalesce high-frequency pointer moves when inputs are already queued (crucial for smooth slider CAPTCHAs),
    // while sealing the slot on any non-move event so moves never reorder ahead of pointer down/up/click.
    if (event.kind === 'pointer' && event.phase === 'move' && entry.pendingInputs > 0) {
      if (entry.pendingMoveEvent) {
        entry.pendingMoveEvent.actorKey = actorKey;
        entry.pendingMoveEvent.epoch = epoch;
        entry.pendingMoveEvent.event = event;
        return;
      }
      const slot = { actorKey, epoch, event };
      entry.pendingMoveEvent = slot;
      entry.pendingInputs += 1;
      const moveWork = entry.inputQueue.catch(() => {}).then(async () => {
        if (entry.pendingMoveEvent === slot) {
          entry.pendingMoveEvent = undefined;
        }
        if (entry.closed) return;
        this.expireControlLeaseIfNeeded(entry);
        if (!entry.controlOwner || entry.controlOwner.actorKey !== slot.actorKey || entry.controlOwner.epoch !== slot.epoch) {
          return;
        }
        await entry.handle.dispatchInput(slot.event);
      }).finally(() => {
        entry.pendingInputs = Math.max(0, entry.pendingInputs - 1);
      });
      entry.inputQueue = moveWork;
      await moveWork;
      return;
    }

    // Seal any pending move slot so subsequent moves queue AFTER this non-move event.
    entry.pendingMoveEvent = undefined;
    return this.queueInput(entry, actorKey, epoch, async () => {
      await entry.handle.dispatchInput(event);
      if (event.kind === 'navigate' || event.kind === 'tab') {
        this.emitStatusChanged(conversationId);
      }
    });
  }

  private queueInput<T>(entry: ManagedLiveEntry, actorKey: string, epoch: number, apply: () => Promise<T>): Promise<T> {
    if (entry.pendingInputs >= MAX_PENDING_INPUTS) {
      throw new ManagedBrowserLiveError('BROWSER_INPUT_BACKPRESSURE', 'Input queue is full.', 429);
    }
    entry.pendingInputs += 1;
    const work = entry.inputQueue.catch(() => {}).then(async () => {
      if (entry.closed) throw new ManagedBrowserLiveError('BROWSER_SESSION_CLOSED', 'Browser session closed.', 404);
      this.expireControlLeaseIfNeeded(entry);
      if (!entry.controlOwner || entry.controlOwner.actorKey !== actorKey || entry.controlOwner.epoch !== epoch) {
        throw new ManagedBrowserLiveError('BROWSER_CONTROL_LOST', 'Browser control lease expired.', 409);
      }
      return apply();
    }).finally(() => {
      entry.pendingInputs = Math.max(0, entry.pendingInputs - 1);
    });
    entry.inputQueue = work;
    return work;
  }

  async waitForFrame(
    conversationId: string,
    actorKey: string,
    afterSeq: number,
    timeoutMs = 1200,
    signal?: AbortSignal,
    browserSessionId?: string,
    deviceId?: string,
  ): Promise<ManagedBrowserFrameResult> {
    const entry = this.entries.get(conversationId);
    if (!entry || entry.closed || (browserSessionId && browserSessionId !== entry.browserSessionId)
      || !this.available(conversationId)) return { kind: 'unavailable' };
    this.expireControlLeaseIfNeeded(entry);
    if (privacyPausedFor(entry, actorKey, deviceId)) {
      return { kind: 'privacy_paused' };
    }
    entry.lastFramePollAt = Date.now();
    await this.ensureScreencast(entry);
    if (entry.closed || entry.stopped || !this.available(conversationId)) return { kind: 'unavailable' };
    if (privacyPausedFor(entry, actorKey, deviceId)) {
      return { kind: 'privacy_paused' };
    }
    if (entry.latestFrame && entry.latestFrame.seq > afterSeq) {
      return { kind: 'frame', frame: entry.latestFrame };
    }
    return new Promise<ManagedBrowserFrameResult>((resolve) => {
      let settled = false;
      const done = (result: ManagedBrowserFrameResult) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        entry.frameWaiters.delete(waiter);
        resolve(result);
      };
      const waiter: FrameWaiter = { actorKey, deviceId, resolve: done };
      const onAbort = () => done({ kind: 'empty' });
      const timer = setTimeout(() => done({ kind: 'empty' }), timeoutMs);
      signal?.addEventListener('abort', onAbort, { once: true });
      entry.frameWaiters.add(waiter);
    });
  }

  private async handleDataChannelControl(
    entry: ManagedLiveEntry,
    viewer: WebRtcViewerSession,
    message: ManagedDataChannelClientMessage,
  ): Promise<void> {
    const stillViewing = () => !entry.closed && !entry.stopped && !viewer.closed && viewer.peer.isActive()
      && viewer.expiresAt > Date.now() && entry.webrtcViewers.get(viewer.requestId) === viewer;
    if (!stillViewing()) return;
    const actor = viewer.peer.actor;
    const send = (payload: ManagedDataChannelServerMessage) => viewer.publisher?.sendControl(payload);
    try {
      if (message.type === 'handback' || message.type === 'release') {
        this.expireControlLeaseIfNeeded(entry);
        if (!entry.controlOwner || entry.controlOwner.actorKey !== actor.actorKey || entry.controlOwner.epoch !== message.epoch) {
          throw new ManagedBrowserLiveError('BROWSER_CONTROL_LOST', 'Browser control lease is no longer active.', 409);
        }
      }
      if (message.type === 'input') {
        const validated = validateDataChannelEvent(message.event);
        if (!validated) {
          send({ type: 'error', code: 'BAD_REQUEST', message: 'Invalid input event.', seq: message.seq });
          return;
        }
        await this.input(entry.conversationId, actor.actorKey, message.epoch, message.seq, validated);
        send({ type: 'ack', seq: message.seq });
      } else if (message.type === 'takeover') {
        const snapshot = await this.takeover(entry.conversationId, actor, message.browserSessionId ?? entry.browserSessionId,
          message.assistanceId, stillViewing);
        send({ type: 'status', snapshot: snapshot as unknown as Record<string, unknown> });
      } else if (message.type === 'heartbeat') {
        const snapshot = this.heartbeat(entry.conversationId, actor.actorKey, message.epoch);
        send({ type: 'status', snapshot: snapshot as unknown as Record<string, unknown> });
      } else if (message.type === 'release') {
        const snapshot = this.release(entry.conversationId, actor.actorKey, message.epoch);
        if (snapshot) send({ type: 'status', snapshot: snapshot as unknown as Record<string, unknown> });
      } else if (message.type === 'handback') {
        const snapshot = this.handback(entry.conversationId, actor.actorKey, message.epoch, message.browserSessionId, message.assistanceId, actor.deviceId);
        send({ type: 'status', snapshot: snapshot as unknown as Record<string, unknown> });
      } else if (message.type === 'viewport') {
        if (message.preset !== 'mobile' && message.preset !== 'desktop') {
          send({ type: 'error', code: 'BAD_REQUEST', message: 'Invalid viewport preset.' });
          return;
        }
        const snapshot = await this.setViewportPreset(entry.conversationId, actor.actorKey, message.preset, message.epoch);
        send({ type: 'status', snapshot: snapshot as unknown as Record<string, unknown> });
      } else if (message.type === 'stop_task') {
        await this.stopTask(entry.conversationId, actor.actorKey, entry.browserSessionId);
        send({ type: 'ack' });
      }
    } catch (error) {
      const code = error instanceof ManagedBrowserLiveError ? error.code : 'BROWSER_LIVE_ERROR';
      const msg = error instanceof Error ? error.message : String(error);
      send({
        type: 'error',
        code,
        message: msg,
        ...(message.type === 'input' ? { seq: message.seq } : {}),
      });
    }
  }

  getFrameOverlayMeta(
    conversationId: string,
    actorKey: string,
    deviceId?: string,
  ): { overlay?: ManagedBrowserOverlayTelemetry; inPageOverlay?: boolean } {
    const entry = this.entries.get(conversationId);
    if (!entry || entry.closed || entry.stopped) return {};
    const inPageOverlay = typeof entry.handle.hasInPageOverlay === 'function'
      ? entry.handle.hasInPageOverlay()
      : undefined;
    if (entry.controlOwner || privacyPausedFor(entry, actorKey, deviceId)) {
      return { ...(inPageOverlay !== undefined ? { inPageOverlay } : {}) };
    }
    const overlay: ManagedBrowserOverlayTelemetry | undefined = entry.latestOverlay
      ?? (entry.overlaySeq > 0 ? { phase: 'idle', seq: entry.overlaySeq } : undefined);
    return {
      ...(overlay ? { overlay } : {}),
      ...(inPageOverlay !== undefined ? { inPageOverlay } : {}),
    };
  }

  private handleOverlayUpdate(entry: ManagedLiveEntry, raw: BrowserOverlayStatus): void {
    if (entry.closed || entry.stopped || entry.controlOwner) return;
    const vp = entry.handle.getViewport();
    const vw = Math.max(1, vp.width || 1280);
    const vh = Math.max(1, vp.height || 720);
    const clamp01 = (v: number) => Math.max(0, Math.min(1, v));
    entry.overlaySeq += 1;
    const overlay: ManagedBrowserOverlayTelemetry = {
      phase: raw.phase,
      ...(raw.label ? { label: raw.label } : {}),
      ...(typeof raw.x === 'number' && Number.isFinite(raw.x) ? { x: clamp01(raw.x / vw) } : {}),
      ...(typeof raw.y === 'number' && Number.isFinite(raw.y) ? { y: clamp01(raw.y / vh) } : {}),
      ...(raw.targetRect && raw.targetRect.width > 0 && raw.targetRect.height > 0
        ? {
            targetRect: {
              x: clamp01(raw.targetRect.x / vw),
              y: clamp01(raw.targetRect.y / vh),
              width: clamp01(raw.targetRect.width / vw),
              height: clamp01(raw.targetRect.height / vh),
            },
          }
        : {}),
      ...(raw.ripple ? { ripple: true } : {}),
      seq: entry.overlaySeq,
    };
    entry.latestOverlay = raw.phase === 'idle' ? undefined : overlay;
    for (const viewer of entry.webrtcViewers.values()) {
      if (viewer.closed) continue;
      if (!privacyPausedFor(entry, viewer.peer.actor.actorKey, viewer.peer.actor.deviceId)) {
        viewer.publisher?.sendControl({ type: 'overlay', overlay });
      }
    }
  }

  private clearLiveOverlay(entry: ManagedLiveEntry): void {
    if (!entry.latestOverlay) return;
    entry.latestOverlay = undefined;
    entry.overlaySeq += 1;
    const idle: ManagedBrowserOverlayTelemetry = { phase: 'idle', seq: entry.overlaySeq };
    for (const viewer of entry.webrtcViewers.values()) {
      if (!viewer.closed) {
        viewer.publisher?.sendControl({ type: 'overlay', overlay: idle });
      }
    }
  }

  private startFocusProbe(entry: ManagedLiveEntry): void {
    this.stopFocusProbe(entry);
    const owner = entry.controlOwner;
    if (!owner || !entry.handle.startFocusProbe) return;
    void entry.handle.startFocusProbe((focus) => {
      if (entry.closed || entry.controlOwner !== owner) return;
      entry.latestFocus = focus;
      for (const viewer of entry.webrtcViewers.values()) {
        if (!viewer.closed && viewer.peer.actor.actorKey === owner.actorKey) {
          viewer.publisher?.sendControl({ type: 'focus', focus });
        }
      }
    }).then((stop) => {
      if (entry.closed || entry.controlOwner !== owner) {
        void stop().catch(() => {});
        return;
      }
      entry.focusProbeStop = stop;
    }).catch(() => {});
  }

  private stopFocusProbe(entry: ManagedLiveEntry): void {
    entry.latestFocus = undefined;
    const stop = entry.focusProbeStop;
    entry.focusProbeStop = undefined;
    if (stop) void stop().catch(() => {});
  }

  private closeWebRtcSessionInternal(
    entry: ManagedLiveEntry,
    viewer: WebRtcViewerSession,
    reason: 'unavailable' | 'ended' | 'expired' | 'busy',
  ): void {
    if (viewer.closed) return;
    viewer.closed = true;
    entry.webrtcViewers.delete(viewer.requestId);
    this.webrtcByRequestId.delete(viewer.requestId);
    const publisher = viewer.publisher;
    viewer.publisher = undefined;
    if (publisher) void publisher.close().catch(() => {});
    if (!entry.closed && !entry.stopped && !entry.controlOwner && !entry.webrtcViewers.size
      && !entry.frameWaiters.size && Date.now() - entry.lastFramePollAt > SCREENCAST_IDLE_STOP_MS) {
      this.stopScreencast(entry);
    }
    if (viewer.peer.isActive()) {
      viewer.peer.send({ type: 'closed', requestId: viewer.requestId, reason });
    }
  }

  private emitStatusChanged(conversationId: string): void {
    const entry = this.entries.get(conversationId);
    if (!entry || entry.closed) return;
    for (const viewer of entry.webrtcViewers.values()) {
      if (viewer.closed) continue;
      const perViewer = this.status(conversationId, viewer.peer.actor.actorKey, viewer.peer.actor.deviceId);
      if (perViewer) {
        viewer.publisher?.sendControl({ type: 'status', snapshot: perViewer as unknown as Record<string, unknown> });
      }
    }
    const neutral = this.status(conversationId);
    if (neutral) {
      this.deps.onStatusChanged?.(conversationId, neutral);
    }
  }

  private requireLiveEntry(conversationId: string): ManagedLiveEntry {
    const entry = this.entries.get(conversationId);
    if (!entry || entry.closed || !this.available(conversationId)) {
      throw new ManagedBrowserLiveError('BROWSER_SESSION_UNAVAILABLE', 'No active managed browser session for this conversation.', 404);
    }
    return entry;
  }

  private async ensureScreencast(entry: ManagedLiveEntry): Promise<void> {
    if (entry.closed || entry.stopped || entry.screencastStop) return;
    if (entry.screencastStopping) {
      const generation = entry.screencastGeneration;
      await entry.screencastStopping;
      if (entry.screencastGeneration !== generation) return;
      return this.ensureScreencast(entry);
    }
    if (entry.screencastStarting) {
      await entry.screencastStarting;
      return;
    }
    const generation = entry.screencastGeneration;
    const starting = entry.handle.startScreencast((frame) => {
      if (entry.closed || entry.screencastGeneration !== generation) return;
      entry.frameSeq += 1;
      const stored: ManagedBrowserStoredFrame = { ...frame, seq: entry.frameSeq };
      entry.latestFrame = stored;
      if (!entry.controlOwner && !entry.vaultOwner && !entry.takeoverPending && !entry.stopped
        && frame.bytes.byteLength > 0 && frame.bytes.byteLength <= MAX_OUTCOME_THUMBNAIL_BYTES) {
        entry.lastCleanFrame = frame.bytes;
        entry.lastCleanFrameAt = Date.now();
      }
      for (const waiter of [...entry.frameWaiters]) {
        if (privacyPausedFor(entry, waiter.actorKey, waiter.deviceId)) {
          waiter.resolve({ kind: 'privacy_paused' });
        } else {
          waiter.resolve({ kind: 'frame', frame: stored });
        }
      }
      for (const viewer of entry.webrtcViewers.values()) {
        if (viewer.closed || !viewer.publisher) continue;
        if (!privacyPausedFor(entry, viewer.peer.actor.actorKey, viewer.peer.actor.deviceId)) {
          viewer.publisher.pushFrame(frame);
        }
      }
    }).then(async (stop) => {
      if (entry.closed || entry.screencastGeneration !== generation) {
        await stop().catch(() => {});
        return;
      }
      entry.screencastStop = stop;
    }).finally(() => {
      if (entry.screencastStarting === starting) entry.screencastStarting = undefined;
    });
    entry.screencastStarting = starting;
    await starting;
  }

  private stopScreencast(entry: ManagedLiveEntry): void {
    entry.screencastGeneration += 1;
    entry.latestFrame = undefined;
    const stop = entry.screencastStop;
    const startup = entry.screencastStarting;
    entry.screencastStop = undefined;
    entry.screencastStarting = undefined;
    const teardown = stop ? stop() : startup;
    if (!teardown) return;
    const stopping = teardown.catch(() => {}).finally(() => {
      if (entry.screencastStopping === stopping) entry.screencastStopping = undefined;
    });
    entry.screencastStopping = stopping;
  }

  private notifyPrivacyPauseToOthers(entry: ManagedLiveEntry, ownerActorKey: string, ownerDeviceName: string): void {
    this.stopScreencast(entry);
    for (const waiter of [...entry.frameWaiters]) {
      if (waiter.actorKey !== ownerActorKey) {
        waiter.resolve({ kind: 'privacy_paused' });
      }
    }
    for (const viewer of entry.webrtcViewers.values()) {
      if (!viewer.closed && viewer.peer.actor.actorKey !== ownerActorKey) {
        viewer.publisher?.setPrivacyPaused(true, ownerDeviceName);
      }
    }
  }

  private refreshViewerPrivacy(entry: ManagedLiveEntry): void {
    // Retire the producer as well as its cache so in-flight private frames cannot be published.
    this.stopScreencast(entry);
    for (const viewer of entry.webrtcViewers.values()) {
      if (!viewer.closed) {
        const { actorKey, deviceId } = viewer.peer.actor;
        if (privacyPausedFor(entry, actorKey, deviceId)) viewer.publisher?.setPrivacyPaused(true, entry.vaultOwner?.deviceName);
        else viewer.publisher?.setPrivacyPaused(false);
      }
    }
    if (entry.webrtcViewers.size || entry.frameWaiters.size) {
      void this.ensureScreencast(entry).catch(err => {
        log.warn({ err, conversationId: entry.conversationId }, 'Failed to restart managed browser screencast');
      });
    }
  }

  private expireControlLeaseIfNeeded(entry: ManagedLiveEntry): void {
    if (entry.controlOwner && entry.controlOwner.leaseExpiresAt <= Date.now()) {
      entry.controlOwner = undefined;
      this.stopFocusProbe(entry);
      this.deps.setHumanControlled?.(entry.conversationId, false);
      this.refreshViewerPrivacy(entry);
      if (!this.isSessionPinned(entry.conversationId)) {
        this.deps.unpinSession(entry.conversationId);
      }
      this.emitStatusChanged(entry.conversationId);
    }
  }

  sweep(): void {
    const now = Date.now();
    for (const entry of [...this.entries.values()]) {
      if (entry.closed) continue;
      this.expireControlLeaseIfNeeded(entry);
      if (entry.controlOwner) {
        this.maybeEmitTakeoverResolvedHint(entry);
      }
      for (const viewer of [...entry.webrtcViewers.values()]) {
        if (viewer.expiresAt <= now || !viewer.peer.isActive() || !this.available(entry.conversationId)) {
          this.closeWebRtcSessionInternal(entry, viewer, 'expired');
        }
      }
      if (entry.screencastStop && !entry.controlOwner && entry.frameWaiters.size === 0
        && entry.webrtcViewers.size === 0
        && now - entry.lastFramePollAt > SCREENCAST_IDLE_STOP_MS) {
        this.stopScreencast(entry);
      }
    }
  }
}
