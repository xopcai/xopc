import {
  buildAgentOverlayScript,
  type BrowserActionInput,
  type BrowserControlResult,
  type BrowserLiveActionResult,
  type BrowserLiveInteractiveEvent,
  type BrowserTab,
  type RemoteFocusInfo,
} from '@xopcai/browser-control-contract';

import * as cdp from './cdp';
import { addTabToAutomationGroup, automationSessions } from './session-manager';

export type BrowserLiveActionInput = Extract<
  BrowserActionInput,
  | { action: 'live_frame' }
  | { action: 'live_input' }
  | { action: 'live_focus' }
  | { action: 'live_vault_fill' }
  | { action: 'live_viewport' }
  | { action: 'live_focus_tab' }
>;

export function isLiveTakeoverAction(input: BrowserActionInput): input is BrowserLiveActionInput {
  return input.action === 'live_frame'
    || input.action === 'live_input'
    || input.action === 'live_focus'
    || input.action === 'live_vault_fill'
    || input.action === 'live_viewport'
    || input.action === 'live_focus_tab';
}

const LIVE_FOCUS_PROBE_SCRIPT = `(() => {
  const resolveActive = (root) => {
    let el = root && root.activeElement;
    while (el && el.shadowRoot && el.shadowRoot.activeElement) {
      el = el.shadowRoot.activeElement;
    }
    return el;
  };
  const el = resolveActive(document);
  if (!el) return { editable: false };
  const tag = (el.tagName || '').toLowerCase();
  const isContentEditable = Boolean(el.isContentEditable);
  const nonTextTypes = new Set(['button', 'submit', 'reset', 'checkbox', 'radio', 'file', 'image', 'range', 'color', 'hidden']);
  const rawType = tag === 'input' ? String(el.getAttribute('type') || el.type || 'text').toLowerCase() : tag === 'textarea' ? 'textarea' : 'text';
  const editable = ((tag === 'input' && !nonTextTypes.has(rawType)) || tag === 'textarea' || isContentEditable) && !el.disabled && !el.readOnly;
  if (!editable) return { editable: false };
  const rect = el.getBoundingClientRect();
  const vw = Math.max(1, window.innerWidth || document.documentElement.clientWidth || 1);
  const vh = Math.max(1, window.innerHeight || document.documentElement.clientHeight || 1);
  const ac = String(el.getAttribute('autocomplete') || '').toLowerCase();
  const autocomplete = ac.includes('one-time-code') ? 'one-time-code'
    : ac.includes('current-password') ? 'current-password'
    : ac.includes('new-password') ? 'new-password'
    : ac.includes('username') ? 'username'
    : ac.includes('email') ? 'email'
    : ac.includes('tel') ? 'tel'
    : undefined;
  const inputType = ['password', 'email', 'tel', 'number', 'search', 'url', 'textarea'].includes(rawType) ? rawType : 'text';
  return {
    editable: true,
    inputType,
    ...(autocomplete ? { autocomplete } : {}),
    ...(rect.width > 0 && rect.height > 0 ? {
      rect: {
        x: Math.max(0, Math.min(1, rect.left / vw)),
        y: Math.max(0, Math.min(1, rect.top / vh)),
        width: Math.max(0, Math.min(1, rect.width / vw)),
        height: Math.max(0, Math.min(1, rect.height / vh)),
      },
    } : {}),
  };
})()`;

interface CdpKeySpec {
  key: string;
  code: string;
  windowsVirtualKeyCode: number;
  text?: string;
}

const SPECIAL_KEY_MAP: Record<string, CdpKeySpec> = {
  Enter: { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' },
  Backspace: { key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8 },
  Tab: { key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 },
  Escape: { key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 },
  Delete: { key: 'Delete', code: 'Delete', windowsVirtualKeyCode: 46 },
  Home: { key: 'Home', code: 'Home', windowsVirtualKeyCode: 36 },
  End: { key: 'End', code: 'End', windowsVirtualKeyCode: 35 },
  PageUp: { key: 'PageUp', code: 'PageUp', windowsVirtualKeyCode: 33 },
  PageDown: { key: 'PageDown', code: 'PageDown', windowsVirtualKeyCode: 34 },
  Space: { key: ' ', code: 'Space', windowsVirtualKeyCode: 32, text: ' ' },
  ' ': { key: ' ', code: 'Space', windowsVirtualKeyCode: 32, text: ' ' },
  ArrowUp: { key: 'ArrowUp', code: 'ArrowUp', windowsVirtualKeyCode: 38 },
  ArrowDown: { key: 'ArrowDown', code: 'ArrowDown', windowsVirtualKeyCode: 40 },
  ArrowLeft: { key: 'ArrowLeft', code: 'ArrowLeft', windowsVirtualKeyCode: 37 },
  ArrowRight: { key: 'ArrowRight', code: 'ArrowRight', windowsVirtualKeyCode: 39 },
};

const LIVE_OVERLAY_SUPPRESSION_TTL_MS = 5_000;
const SCREENCAST_IDLE_STOP_MS = 5_000;
const EXTERNAL_FOCUS_GRACE_MS = 2_500;
const sessionViewportPresets = new Map<string, 'mobile' | 'desktop'>();
const inFlightFrames = new Set<string>();
const suspendedFrameSessions = new Map<string, number>();
const externalFocusPauseUntil = new Map<number, number>();
const cachedViewportMetrics = new Map<number, {
  width: number;
  height: number;
  scrollX: number;
  scrollY: number;
  dpr: number;
  at: number;
}>();
const VIEWPORT_METRICS_CACHE_TTL_MS = 1_000;
const suppressedOverlayUntil = new Map<string, number>();
const overlayClearedTabs = new Set<number>();

interface TabScreencastState {
  sessionId: string;
  tabId: number;
  lastUrl?: string;
  latestData?: string;
  idleTimer?: ReturnType<typeof setTimeout>;
  unsubscribe?: () => void;
  waiters: Set<(data?: string) => void>;
}

const activeScreencasts = new Map<number, TabScreencastState>();

async function isTabUserFocused(tab: chrome.tabs.Tab): Promise<boolean> {
  const tabId = tab.id;
  if (typeof tabId === 'number') {
    const pauseUntil = externalFocusPauseUntil.get(tabId);
    if (pauseUntil !== undefined) {
      if (Date.now() < pauseUntil) return true;
      externalFocusPauseUntil.delete(tabId);
    }
  }
  if (!tab.active || typeof tab.windowId !== 'number') return false;
  if (typeof chrome.windows?.get !== 'function') return false;
  const win = await chrome.windows.get(tab.windowId).catch(() => null);
  return Boolean(win?.focused);
}

function stopTabScreencast(tabId: number): void {
  const state = activeScreencasts.get(tabId);
  if (!state) return;
  activeScreencasts.delete(tabId);
  if (state.idleTimer) clearTimeout(state.idleTimer);
  state.unsubscribe?.();
  for (const waiter of state.waiters) waiter(undefined);
  state.waiters.clear();
  void Promise.resolve(cdp.sendCommand(tabId, 'Page.stopScreencast', {})).catch(() => {});
}

if (typeof chrome !== 'undefined') {
  chrome.windows?.onFocusChanged?.addListener((windowId) => {
    if (windowId === chrome.windows?.WINDOW_ID_NONE || activeScreencasts.size === 0) return;
    for (const tabId of [...activeScreencasts.keys()]) {
      void chrome.tabs?.get?.(tabId).then((tab) => {
        if (tab.active && tab.windowId === windowId) {
          stopTabScreencast(tabId);
        }
      }).catch(() => {});
    }
  });
  chrome.tabs?.onActivated?.addListener(({ tabId, windowId }) => {
    if (!activeScreencasts.has(tabId)) return;
    void chrome.windows?.get?.(windowId).then((win) => {
      if (win?.focused) {
        stopTabScreencast(tabId);
      }
    }).catch(() => {});
  });
  chrome.tabs?.onRemoved?.addListener((tabId) => {
    externalFocusPauseUntil.delete(tabId);
    stopTabScreencast(tabId);
  });
}

async function downscaleJpegBase64(base64: string, maxWidth: number, quality: number): Promise<string | undefined> {
  if (typeof OffscreenCanvas === 'undefined' || typeof createImageBitmap !== 'function') return undefined;
  try {
    const raw = atob(base64);
    const bytes = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i += 1) bytes[i] = raw.charCodeAt(i);
    const blob = new Blob([bytes], { type: 'image/jpeg' });
    const bitmap = await createImageBitmap(blob);
    try {
      const scale = Math.min(1, maxWidth / Math.max(1, bitmap.width));
      const targetW = Math.max(1, Math.round(bitmap.width * scale));
      const targetH = Math.max(1, Math.round(bitmap.height * scale));
      const canvas = new OffscreenCanvas(targetW, targetH);
      const ctx = canvas.getContext('2d');
      if (!ctx) return undefined;
      ctx.drawImage(bitmap, 0, 0, targetW, targetH);
      const outBlob = await canvas.convertToBlob({
        type: 'image/jpeg',
        quality: Math.max(0.2, Math.min(0.85, quality / 100)),
      });
      const outBytes = new Uint8Array(await outBlob.arrayBuffer());
      let binary = '';
      for (let i = 0; i < outBytes.length; i += 0x8000) {
        binary += String.fromCharCode(...outBytes.subarray(i, i + 0x8000));
      }
      return btoa(binary);
    } finally {
      bitmap.close();
    }
  } catch {
    return undefined;
  }
}

async function acquireScreencastFrame(
  sessionId: string,
  tabId: number,
  quality: number,
  tabUrl?: string,
): Promise<string | undefined> {
  if (!('onTabCdpEvent' in cdp) || typeof cdp.onTabCdpEvent !== 'function') return undefined;
  for (const [otherTabId, other] of [...activeScreencasts.entries()]) {
    if (other.sessionId === sessionId && otherTabId !== tabId) {
      stopTabScreencast(otherTabId);
    }
  }
  let state = activeScreencasts.get(tabId);
  if (!state) {
    state = { sessionId, tabId, lastUrl: tabUrl, waiters: new Set() };
    activeScreencasts.set(tabId, state);
    const current = state;
    current.unsubscribe = cdp.onTabCdpEvent(tabId, (method, params) => {
      if (method !== 'Page.screencastFrame') return;
      const frame = params as { data?: string; sessionId?: number } | undefined;
      if (typeof frame?.sessionId === 'number') {
        void Promise.resolve(
          cdp.sendCommand(tabId, 'Page.screencastFrameAck', { sessionId: frame.sessionId }),
        ).catch(() => {});
      }
      if (!frame?.data || activeScreencasts.get(tabId) !== current) return;
      current.latestData = frame.data;
      if (current.waiters.size > 0) {
        for (const waiter of [...current.waiters]) waiter(frame.data);
        current.waiters.clear();
      }
    });
    try {
      await cdp.sendCommand(tabId, 'Page.startScreencast', {
        format: 'jpeg',
        quality,
        maxWidth: MAX_LIVE_FRAME_WIDTH,
        maxHeight: MAX_LIVE_FRAME_WIDTH,
        everyNthFrame: 1,
      });
    } catch {
      stopTabScreencast(tabId);
      return undefined;
    }
  } else {
    state.sessionId = sessionId;
    if (tabUrl && state.lastUrl && tabUrl !== state.lastUrl) {
      state.latestData = undefined;
    }
    if (tabUrl) state.lastUrl = tabUrl;
  }
  if (state.idleTimer) clearTimeout(state.idleTimer);
  state.idleTimer = setTimeout(() => stopTabScreencast(tabId), SCREENCAST_IDLE_STOP_MS);
  if (state.latestData) return state.latestData;
  const active = state;
  return await new Promise<string | undefined>((resolve) => {
    let settled = false;
    const finish = (data?: string) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      active.waiters.delete(finish);
      resolve(data);
    };
    const timer = setTimeout(() => finish(active.latestData), 250);
    active.waiters.add(finish);
  });
}

export function isInPageOverlaySuppressed(sessionId: string): boolean {
  const until = suppressedOverlayUntil.get(sessionId);
  if (until === undefined) return false;
  if (Date.now() >= until) {
    suppressedOverlayUntil.delete(sessionId);
    return false;
  }
  return true;
}

export function markInPageOverlayDirty(tabId: number): void {
  overlayClearedTabs.delete(tabId);
}

export function suspendLiveFrameCapture(sessionId: string): () => void {
  suspendedFrameSessions.set(sessionId, (suspendedFrameSessions.get(sessionId) ?? 0) + 1);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const next = (suspendedFrameSessions.get(sessionId) ?? 0) - 1;
    if (next <= 0) suspendedFrameSessions.delete(sessionId);
    else suspendedFrameSessions.set(sessionId, next);
  };
}

export function clearLiveTakeoverState(sessionId: string): void {
  sessionViewportPresets.delete(sessionId);
  inFlightFrames.delete(sessionId);
  suspendedFrameSessions.delete(sessionId);
  suppressedOverlayUntil.delete(sessionId);
  for (const [tabId, state] of [...activeScreencasts.entries()]) {
    if (state.sessionId === sessionId) {
      externalFocusPauseUntil.delete(tabId);
      stopTabScreencast(tabId);
    }
  }
}

function modifierMask(modifiers?: string[]): number {
  if (!modifiers?.length) return 0;
  let mask = 0;
  for (const mod of modifiers) {
    if (mod === 'Alt') mask |= 1;
    else if (mod === 'Control') mask |= 2;
    else if (mod === 'Meta') mask |= 4;
    else if (mod === 'Shift') mask |= 8;
  }
  return mask;
}

function resolveKeySpec(key: string): CdpKeySpec {
  const mapped = SPECIAL_KEY_MAP[key];
  if (mapped) return mapped;
  if (key.length === 1) {
    const upper = key.toUpperCase();
    const code = /^[A-Z]$/.test(upper)
      ? `Key${upper}`
      : /^[0-9]$/.test(key)
        ? `Digit${key}`
        : '';
    return {
      key,
      code,
      windowsVirtualKeyCode: upper.charCodeAt(0),
      text: key,
    };
  }
  return { key, code: key, windowsVirtualKeyCode: 0 };
}

async function listSessionTabs(sessionId: string): Promise<BrowserTab[]> {
  const session = automationSessions.get(sessionId);
  if (!session) return [];
  const tabs: BrowserTab[] = [];
  for (const tabId of [...session.tabIds]) {
    const tab = await chrome.tabs.get(tabId).catch(() => null);
    if (!tab) {
      session.tabIds = session.tabIds.filter((id) => id !== tabId);
      continue;
    }
    tabs.push({
      id: String(tabId),
      url: tab.url ?? '',
      title: tab.title ?? '',
      active: tabId === session.activeTabId,
    });
  }
  return tabs;
}

const MAX_LIVE_FRAME_WIDTH = 1120;
/** Keep base64 JPEG well below the 256 KiB Realtime WebSocket maxPayload limit. */
const MAX_LIVE_FRAME_BASE64_BYTES = 180 * 1024;
const HARD_LIVE_FRAME_BASE64_BYTES = 200 * 1024;

async function resolveViewportMetrics(tabId: number, allowCached = false): Promise<{
  width: number;
  height: number;
  scrollX: number;
  scrollY: number;
  dpr: number;
}> {
  if (allowCached) {
    const cached = cachedViewportMetrics.get(tabId);
    if (cached && Date.now() - cached.at < VIEWPORT_METRICS_CACHE_TTL_MS) {
      return cached;
    }
  }
  try {
    const metrics = await cdp.sendCommand(tabId, 'Page.getLayoutMetrics', {}) as {
      cssVisualViewport?: { pageX?: number; pageY?: number; clientWidth?: number; clientHeight?: number };
      cssLayoutViewport?: { pageX?: number; pageY?: number; clientWidth?: number; clientHeight?: number };
    };
    const width = Math.max(1, Math.round(
      metrics.cssVisualViewport?.clientWidth ?? metrics.cssLayoutViewport?.clientWidth ?? 1280,
    ));
    const height = Math.max(1, Math.round(
      metrics.cssVisualViewport?.clientHeight ?? metrics.cssLayoutViewport?.clientHeight ?? 720,
    ));
    const scrollX = Math.max(0, Math.round(
      metrics.cssVisualViewport?.pageX ?? metrics.cssLayoutViewport?.pageX ?? 0,
    ));
    const scrollY = Math.max(0, Math.round(
      metrics.cssVisualViewport?.pageY ?? metrics.cssLayoutViewport?.pageY ?? 0,
    ));
    const resolved = { width, height, scrollX, scrollY, dpr: 1 };
    cachedViewportMetrics.set(tabId, { ...resolved, at: Date.now() });
    return resolved;
  } catch {
    const cached = cachedViewportMetrics.get(tabId);
    if (cached) return cached;
    return { width: 1280, height: 720, scrollX: 0, scrollY: 0, dpr: 1 };
  }
}

async function tryEnsureFocusEmulation(tabId: number): Promise<void> {
  try {
    if ('ensureFocusEmulation' in cdp && typeof cdp.ensureFocusEmulation === 'function') {
      await cdp.ensureFocusEmulation(tabId);
    }
  } catch {
    // Partial unit-test mock or unsupported Chrome build.
  }
}

function okReceipt(action: BrowserLiveActionInput['action'], startedAt: number, live: BrowserLiveActionResult): BrowserControlResult {
  return {
    ok: true,
    receipt: {
      action,
      risk: 'read',
      durationMs: Date.now() - startedAt,
      verified: true,
      ...(live.tabs ? { tabs: live.tabs } : {}),
      live,
    },
  };
}

function failLive(code: 'INVALID_INPUT' | 'SESSION_NOT_FOUND' | 'DRIVER_UNAVAILABLE' | 'BLOCKED_URL', message: string): BrowserControlResult {
  return { ok: false, error: { code, message } };
}

async function dispatchLiveInteractiveEvent(
  sessionId: string,
  tabId: number,
  event: BrowserLiveInteractiveEvent,
): Promise<number> {
  if (event.kind === 'pointer') {
    await tryEnsureFocusEmulation(tabId);
    const { width, height } = await resolveViewportMetrics(tabId, true);
    const x = Math.max(0, Math.min(width - 1, Math.round(event.x * width)));
    const y = Math.max(0, Math.min(height - 1, Math.round(event.y * height)));
    const button = event.button ?? 'left';
    const buttons = button === 'right' ? 2 : button === 'middle' ? 4 : 1;
    const modifiers = modifierMask(event.modifiers);
    const clickCount = event.clickCount ?? 1;

    if (event.phase === 'click') {
      await cdp.dispatchInput(tabId, 'dispatchMouseEvent', { type: 'mouseMoved', x, y, modifiers });
      await cdp.dispatchInput(tabId, 'dispatchMouseEvent', { type: 'mousePressed', x, y, button, buttons, clickCount, modifiers });
      await cdp.dispatchInput(tabId, 'dispatchMouseEvent', { type: 'mouseReleased', x, y, button, buttons: 0, clickCount, modifiers });
    } else if (event.phase === 'down') {
      await cdp.dispatchInput(tabId, 'dispatchMouseEvent', { type: 'mouseMoved', x, y, modifiers });
      await cdp.dispatchInput(tabId, 'dispatchMouseEvent', { type: 'mousePressed', x, y, button, buttons, clickCount, modifiers });
    } else if (event.phase === 'move') {
      await cdp.dispatchInput(tabId, 'dispatchMouseEvent', { type: 'mouseMoved', x, y, buttons: event.button ? buttons : 0, modifiers });
    } else {
      await cdp.dispatchInput(tabId, 'dispatchMouseEvent', { type: 'mouseReleased', x, y, button, buttons: 0, clickCount, modifiers });
    }
    return tabId;
  }

  if (event.kind === 'wheel') {
    const { width, height } = await resolveViewportMetrics(tabId, true);
    const x = Math.max(0, Math.min(width - 1, Math.round(event.x * width)));
    const y = Math.max(0, Math.min(height - 1, Math.round(event.y * height)));
    await cdp.dispatchInput(tabId, 'dispatchMouseEvent', {
      type: 'mouseWheel',
      x,
      y,
      deltaX: Math.max(-2000, Math.min(2000, event.deltaX)),
      deltaY: Math.max(-2000, Math.min(2000, event.deltaY)),
    });
    return tabId;
  }

  if (event.kind === 'text') {
    const text = event.text.slice(0, 1024);
    if (text) {
      await tryEnsureFocusEmulation(tabId);
      await cdp.dispatchInput(tabId, 'insertText', { text });
    }
    return tabId;
  }

  if (event.kind === 'key') {
    await tryEnsureFocusEmulation(tabId);
    const modifiers = modifierMask(event.modifiers);
    const spec = resolveKeySpec(event.key);
    const hasCommandModifier = (modifiers & (1 | 2 | 4)) !== 0;
    await cdp.dispatchInput(tabId, 'dispatchKeyEvent', {
      type: spec.text && !hasCommandModifier ? 'keyDown' : 'rawKeyDown',
      key: spec.key,
      ...(spec.code ? { code: spec.code } : {}),
      windowsVirtualKeyCode: spec.windowsVirtualKeyCode,
      nativeVirtualKeyCode: spec.windowsVirtualKeyCode,
      modifiers,
      ...(spec.text && !hasCommandModifier ? { text: spec.text, unmodifiedText: spec.text } : {}),
    });
    await cdp.dispatchInput(tabId, 'dispatchKeyEvent', {
      type: 'keyUp',
      key: spec.key,
      ...(spec.code ? { code: spec.code } : {}),
      windowsVirtualKeyCode: spec.windowsVirtualKeyCode,
      nativeVirtualKeyCode: spec.windowsVirtualKeyCode,
      modifiers,
    });
    return tabId;
  }

  if (event.kind === 'navigate') {
    if (event.action === 'back') {
      await chrome.tabs.goBack(tabId).catch(() => {});
    } else if (event.action === 'forward') {
      await chrome.tabs.goForward(tabId).catch(() => {});
    } else if (event.action === 'reload') {
      await chrome.tabs.reload(tabId).catch(() => {});
    } else if (event.action === 'goto') {
      let parsed: URL;
      try {
        parsed = new URL(event.url);
      } catch {
        throw new Error('Invalid navigation URL.');
      }
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        throw new Error('Only http and https URLs are supported.');
      }
      await chrome.tabs.update(tabId, { url: parsed.toString() });
    }
    return tabId;
  }

  if (event.kind === 'tab') {
    const session = automationSessions.get(sessionId);
    if (!session) return tabId;
    if (event.action === 'activate' && event.tabId) {
      const targetId = Number(event.tabId);
      if (Number.isInteger(targetId) && session.tabIds.includes(targetId)) {
        session.activeTabId = targetId;
        await chrome.tabs.update(targetId, { active: true }).catch(() => {});
        return targetId;
      }
    } else if (event.action === 'close' && event.tabId) {
      const targetId = Number(event.tabId);
      if (Number.isInteger(targetId) && session.tabIds.includes(targetId) && session.tabIds.length > 1) {
        session.tabIds = session.tabIds.filter((id) => id !== targetId);
        await chrome.tabs.remove(targetId).catch(() => {});
        if (session.activeTabId === targetId) {
          session.activeTabId = session.tabIds[session.tabIds.length - 1] ?? null;
          if (session.activeTabId !== null) {
            await chrome.tabs.update(session.activeTabId, { active: true }).catch(() => {});
          }
        }
        return session.activeTabId ?? tabId;
      }
    } else if (event.action === 'create') {
      const targetUrl = event.url && /^https?:\/\//i.test(event.url) ? event.url : 'about:blank';
      const { tabId: createdId } = await addTabToAutomationGroup(targetUrl, sessionId);
      return createdId;
    }
  }
  return tabId;
}

export async function executeLiveTakeoverAction(
  sessionId: string,
  input: BrowserLiveActionInput,
  startedAt: number,
): Promise<BrowserControlResult> {
  if (input.action === 'live_focus_tab') {
    const session = automationSessions.get(sessionId);
    const targetTabId = session?.activeTabId ?? (typeof input.tabId === 'number' ? input.tabId : undefined);
    if (typeof targetTabId !== 'number') {
      return failLive('SESSION_NOT_FOUND', 'No active Chrome tab for this browser session.');
    }
    const targetTab = await chrome.tabs.get(targetTabId).catch(() => null);
    if (!targetTab) {
      return failLive('SESSION_NOT_FOUND', 'The Chrome session tab is no longer available.');
    }
    // Pause background screencast and focus emulation before bringing Chrome to the front
    // so the real tab never flickers while the user interacts with it directly.
    externalFocusPauseUntil.set(targetTabId, Date.now() + EXTERNAL_FOCUS_GRACE_MS);
    stopTabScreencast(targetTabId);
    if ('clearFocusEmulation' in cdp && typeof cdp.clearFocusEmulation === 'function') {
      await cdp.clearFocusEmulation(targetTabId).catch(() => {});
    }
    await chrome.tabs.update(targetTabId, { active: true }).catch(() => {});
    if (typeof targetTab.windowId === 'number') {
      await chrome.windows.update(targetTab.windowId, { focused: true }).catch(() => {});
    }
    return okReceipt('live_focus_tab', startedAt, {
      url: targetTab.url ?? '',
      title: targetTab.title ?? '',
      activeTabId: String(targetTabId),
    });
  }

  if (await cdp.isControlPaused()) {
    return failLive('DRIVER_UNAVAILABLE', 'BROWSER_CONTROL_REVOKED: Chrome browser control is paused.');
  }
  const session = automationSessions.get(sessionId);
  const tabId = session?.activeTabId ?? undefined;
  if (!session || typeof tabId !== 'number') {
    return failLive('SESSION_NOT_FOUND', 'No active Chrome tab for this browser session.');
  }

  const tab = await chrome.tabs.get(tabId).catch(() => null);
  if (!tab) {
    return failLive('SESSION_NOT_FOUND', 'The Chrome session tab is no longer available.');
  }

  if (input.action === 'live_frame') {
    const suppressOverlay = input.suppressOverlay === true;
    if (suppressOverlay) {
      suppressedOverlayUntil.set(sessionId, Date.now() + LIVE_OVERLAY_SUPPRESSION_TTL_MS);
    } else {
      suppressedOverlayUntil.delete(sessionId);
    }
    if (inFlightFrames.has(sessionId) || (suspendedFrameSessions.get(sessionId) ?? 0) > 0) {
      return okReceipt('live_frame', startedAt, {
        url: tab.url ?? '',
        title: tab.title ?? '',
        activeTabId: String(tabId),
        ...(suppressOverlay ? { overlaySuppressed: true } : {}),
      });
    }
    if (await isTabUserFocused(tab)) {
      // User is actively viewing/operating this tab directly in foreground Chrome;
      // stop CDP screencast and skip screenshot readbacks to guarantee zero flicker.
      stopTabScreencast(tabId);
      const cached = cachedViewportMetrics.get(tabId);
      const tabs = await listSessionTabs(sessionId);
      return okReceipt('live_frame', startedAt, {
        ...(cached ? { width: cached.width, height: cached.height, dpr: cached.dpr } : {}),
        url: tab.url ?? '',
        title: tab.title ?? '',
        activeTabId: String(tabId),
        tabs,
        ...(suppressOverlay ? { overlaySuppressed: true } : {}),
      });
    }
    inFlightFrames.add(sessionId);
    try {
      if (suppressOverlay && !overlayClearedTabs.has(tabId)) {
        await Promise.resolve(
          cdp.sendCommand(tabId, 'Runtime.evaluate', {
            expression: buildAgentOverlayScript({ phase: 'idle' }),
            returnByValue: true,
          }),
        ).catch(() => {});
        overlayClearedTabs.add(tabId);
      }
      const [metrics, tabs] = await Promise.all([
        resolveViewportMetrics(tabId, true),
        listSessionTabs(sessionId),
      ]);
      const requestedQuality = Math.max(25, Math.min(80, input.quality ?? 55));
      // Prefer GPU compositor Page.startScreencast (zero viewport resize / zero visible Chrome flicker).
      // Fall back to clip-free Page.captureScreenshot + OffscreenCanvas downscaling; NEVER pass `clip`
      // on a live tab because Chromium toggles SetDeviceMetricsOverride per call and visibly flashes Chrome.
      let frameBase64 = await acquireScreencastFrame(sessionId, tabId, requestedQuality, tab.url);
      let usedScreenshotFallback = false;
      if (!frameBase64) {
        usedScreenshotFallback = true;
        frameBase64 = await cdp.captureScreenshot(tabId, {
          format: 'jpeg',
          quality: requestedQuality,
          fromSurface: true,
        });
      }
      if (frameBase64.length > MAX_LIVE_FRAME_BASE64_BYTES) {
        const downscaled = await downscaleJpegBase64(frameBase64, MAX_LIVE_FRAME_WIDTH, Math.min(45, requestedQuality))
          ?? await downscaleJpegBase64(frameBase64, Math.round(MAX_LIVE_FRAME_WIDTH * 0.7), 35);
        if (downscaled) {
          frameBase64 = downscaled;
        } else {
          frameBase64 = await cdp.captureScreenshot(tabId, {
            format: 'jpeg',
            quality: Math.min(35, requestedQuality),
            fromSurface: true,
          });
        }
      }
      // Seed the active screencast cache once on static pages so subsequent polls
      // do not keep timing out and repeating Page.captureScreenshot every tick.
      if (usedScreenshotFallback && frameBase64.length <= HARD_LIVE_FRAME_BASE64_BYTES) {
        const activeScreencast = activeScreencasts.get(tabId);
        if (activeScreencast && !activeScreencast.latestData) {
          activeScreencast.latestData = frameBase64;
        }
      }
      const latestTab = await chrome.tabs.get(tabId).catch(() => tab);
      const preset = sessionViewportPresets.get(sessionId) ?? (metrics.height > metrics.width ? 'mobile' : 'desktop');
      return okReceipt('live_frame', startedAt, {
        ...(frameBase64.length <= HARD_LIVE_FRAME_BASE64_BYTES ? { frameBase64 } : {}),
        width: metrics.width,
        height: metrics.height,
        dpr: metrics.dpr,
        preset,
        url: latestTab.url ?? '',
        title: latestTab.title ?? '',
        activeTabId: String(tabId),
        tabs,
        ...(suppressOverlay ? { overlaySuppressed: true } : {}),
      });
    } finally {
      inFlightFrames.delete(sessionId);
    }
  }

  if (input.action === 'live_focus') {
    if (await isTabUserFocused(tab)) {
      return okReceipt('live_focus', startedAt, {
        focus: { editable: false },
        url: tab.url ?? '',
        title: tab.title ?? '',
        activeTabId: String(tabId),
      });
    }
    const raw = await cdp.evaluate(tabId, LIVE_FOCUS_PROBE_SCRIPT).catch(() => ({ editable: false })) as RemoteFocusInfo | undefined;
    const focus: RemoteFocusInfo = raw && typeof raw.editable === 'boolean' ? raw : { editable: false };
    return okReceipt('live_focus', startedAt, {
      focus,
      url: tab.url ?? '',
      title: tab.title ?? '',
      activeTabId: String(tabId),
    });
  }

  if (input.action === 'live_input') {
    const nextTabId = await dispatchLiveInteractiveEvent(sessionId, tabId, input.event);
    if (input.event.kind === 'navigate' || input.event.kind === 'tab') {
      cachedViewportMetrics.delete(nextTabId);
      const activeScreencast = activeScreencasts.get(nextTabId);
      if (activeScreencast) activeScreencast.latestData = undefined;
      const [latestTab, metrics, tabs] = await Promise.all([
        chrome.tabs.get(nextTabId).catch(() => tab),
        resolveViewportMetrics(nextTabId),
        listSessionTabs(sessionId),
      ]);
      return okReceipt('live_input', startedAt, {
        url: latestTab.url ?? '',
        title: latestTab.title ?? '',
        activeTabId: String(nextTabId),
        width: metrics.width,
        height: metrics.height,
        tabs,
      });
    }
    return okReceipt('live_input', startedAt, {
      url: tab.url ?? '',
      title: tab.title ?? '',
      activeTabId: String(nextTabId),
    });
  }

  if (input.action === 'live_viewport') {
    cachedViewportMetrics.delete(tabId);
    const activeScreencast = activeScreencasts.get(tabId);
    if (activeScreencast) activeScreencast.latestData = undefined;
    if (input.preset === 'mobile') {
      await cdp.sendCommand(tabId, 'Emulation.setDeviceMetricsOverride', {
        width: 390,
        height: 844,
        deviceScaleFactor: 2,
        mobile: true,
      });
      await cdp.sendCommand(tabId, 'Emulation.setTouchEmulationEnabled', { enabled: true }).catch(() => {});
      sessionViewportPresets.set(sessionId, 'mobile');
      return okReceipt('live_viewport', startedAt, {
        width: 390,
        height: 844,
        dpr: 2,
        preset: 'mobile',
        url: tab.url ?? '',
        title: tab.title ?? '',
        activeTabId: String(tabId),
      });
    }
    await cdp.sendCommand(tabId, 'Emulation.clearDeviceMetricsOverride', {}).catch(() => {});
    await cdp.sendCommand(tabId, 'Emulation.setTouchEmulationEnabled', { enabled: false }).catch(() => {});
    sessionViewportPresets.set(sessionId, 'desktop');
    const metrics = await resolveViewportMetrics(tabId);
    return okReceipt('live_viewport', startedAt, {
      width: metrics.width,
      height: metrics.height,
      dpr: metrics.dpr,
      preset: 'desktop',
      url: tab.url ?? '',
      title: tab.title ?? '',
      activeTabId: String(tabId),
    });
  }

  if (input.action === 'live_vault_fill') {
    let currentOrigin = '';
    try {
      currentOrigin = tab.url ? new URL(tab.url).origin : '';
    } catch {
      currentOrigin = '';
    }
    if (!currentOrigin || currentOrigin !== input.origin) {
      return failLive('BLOCKED_URL', `Refusing cross-origin vault fill: tab is on ${currentOrigin || 'unknown'}, expected ${input.origin}.`);
    }
    const evaluated = await cdp.evaluate(tabId, input.script) as {
      filledUsername?: boolean;
      filledPassword?: boolean;
      filled?: boolean;
    } | undefined;
    return okReceipt('live_vault_fill', startedAt, {
      url: tab.url ?? '',
      title: tab.title ?? '',
      activeTabId: String(tabId),
      ...(input.kind === 'credentials'
        ? {
            filledUsername: Boolean(evaluated?.filledUsername),
            filledPassword: Boolean(evaluated?.filledPassword),
          }
        : {
            filled: Boolean(evaluated?.filled),
          }),
    });
  }

  return failLive('INVALID_INPUT', 'Unsupported live browser action.');
}
