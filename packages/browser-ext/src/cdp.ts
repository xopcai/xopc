/**
 * CDP execution via chrome.debugger API.
 *
 * Wraps chrome.debugger to provide reliable JS evaluation, screenshots,
 * input dispatching, and file input setting.
 */

import {
  AGENT_OVERLAY_STOP_BINDING,
  buildAgentOverlayScript,
} from '@xopcai/browser-control-contract';

import { createLogger } from './logger';

const log = createLogger('CDP');
const attached = new Set<number>();
const pendingAttaches = new Map<number, Promise<void>>();
const preEnabledRuntimeTabs = new Set<number>();
const focusEmulatedTabs = new Set<number>();
const eventListeners = new Map<number, Set<(method: string, params: unknown, sessionId?: string) => void>>();
const idleDetachTimers = new Map<number, ReturnType<typeof setTimeout>>();
const DEFAULT_IDLE_DETACH_MS = 25_000;
export const CONTROL_PAUSED_KEY = 'xopc.browser.control-paused';
let controlPaused = false;
let pausePersistence: Promise<void> = Promise.resolve();
const pausedTabs = new Set<number>();
const tabPauseKey = (tabId: number) => `xopc.browser.tab-paused.${tabId}`;

export async function isTabControlPaused(tabId: number): Promise<boolean> {
  if (pausedTabs.has(tabId)) return true;
  const key = tabPauseKey(tabId);
  const stored = await chrome.storage.session.get(key);
  return pausedTabs.has(tabId) || stored[key] === true;
}

export async function pauseTabControl(tabId: number): Promise<void> {
  cancelIdleDetach(tabId);
  pausedTabs.add(tabId);
  if (attached.has(tabId)) {
    await chrome.debugger.sendCommand({ tabId }, 'Runtime.evaluate', {
      expression: buildAgentOverlayScript({ phase: 'idle' }),
      returnByValue: true,
    }).catch(() => {});
  }
  await Promise.all([chrome.storage.session.set({ [tabPauseKey(tabId)]: true }), detach(tabId)]);
}

/** Only the local extension UI may return control to this tab. */
export async function resumeTabControl(tabId: number): Promise<void> {
  await chrome.storage.session.remove(tabPauseKey(tabId));
  pausedTabs.delete(tabId);
}

export async function isControlPaused(): Promise<boolean> {
  await pausePersistence;
  const stored = await chrome.storage.local.get(CONTROL_PAUSED_KEY);
  return controlPaused || stored[CONTROL_PAUSED_KEY] === true;
}

export async function assertTabControl(tabId: number): Promise<void> {
  if (await isControlPaused() || await isTabControlPaused(tabId) || controlPaused || pausedTabs.has(tabId)) {
    throw new Error('BROWSER_CONTROL_REVOKED: Resume control in the xopc Chrome side panel before retrying.');
  }
}

export async function pauseControl(): Promise<void> {
  controlPaused = true;
  pausePersistence = pausePersistence.catch(() => {}).then(() => chrome.storage.local.set({ [CONTROL_PAUSED_KEY]: true }));
  await Promise.all([pausePersistence, ...[...attached].map(detach)]);
}

/** Called only by the extension's explicit user control. */
export async function resumeControl(): Promise<void> {
  await pausePersistence;
  await chrome.storage.local.remove(CONTROL_PAUSED_KEY);
  controlPaused = false;
}

/** Check if a URL can be attached via CDP. */
export function isDebuggableUrl(url?: string): boolean {
  if (!url) return true;
  return (
    url.startsWith('http://') ||
    url.startsWith('https://') ||
    url === 'about:blank' ||
    url.startsWith('data:')
  );
}

/** Ensure chrome.debugger is attached to the given tab (deduplicated across concurrent callers). */
export async function ensureAttached(tabId: number): Promise<void> {
  const inflight = pendingAttaches.get(tabId);
  if (inflight) return inflight;
  const task = ensureAttachedInner(tabId).finally(() => {
    if (pendingAttaches.get(tabId) === task) {
      pendingAttaches.delete(tabId);
    }
  });
  pendingAttaches.set(tabId, task);
  return task;
}

async function ensureAttachedInner(tabId: number): Promise<void> {
  await assertTabControl(tabId);
  try {
    const tab = await chrome.tabs.get(tabId);
    if (!isDebuggableUrl(tab.url)) {
      attached.delete(tabId);
      throw new Error(`Cannot debug tab ${tabId}: URL is ${tab.url ?? 'unknown'}`);
    }
  } catch (e) {
    if (e instanceof Error && e.message.startsWith('Cannot debug tab')) throw e;
    attached.delete(tabId);
    throw new Error(`Tab ${tabId} no longer exists`);
  }

  if (attached.has(tabId)) {
    try {
      await chrome.debugger.sendCommand({ tabId }, 'Runtime.evaluate', {
        expression: '1',
        returnByValue: true,
      });
      return;
    } catch {
      attached.delete(tabId);
    }
  }

  const MAX_RETRIES = 3;
  const RETRY_DELAY = 500;
  let lastError = '';

  for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
    let attachedOnThisAttempt = false;
    try {
      await assertTabControl(tabId);
      await chrome.debugger.attach({ tabId }, '1.3');
      attached.add(tabId);
      attachedOnThisAttempt = true;
      try {
        await assertTabControl(tabId);
      } catch (error) {
        await detach(tabId);
        throw error;
      }

      await chrome.debugger.sendCommand({ tabId }, 'Runtime.enable', {});
      preEnabledRuntimeTabs.add(tabId);
      await chrome.debugger.sendCommand({ tabId }, 'Page.enable', {});
      await chrome.debugger.sendCommand({ tabId }, 'Runtime.addBinding', { name: AGENT_OVERLAY_STOP_BINDING }).catch(() => {});

      log.debug('Attached to tab', { tabId, attempt });
      return;
    } catch (e) {
      if (attachedOnThisAttempt) {
        await detach(tabId).catch(() => {});
      }
      await assertTabControl(tabId);
      lastError = e instanceof Error ? e.message : String(e);
      if (attempt < MAX_RETRIES) {
        await new Promise(r => setTimeout(r, RETRY_DELAY));
      }
    }
  }

  throw new Error(`Failed to attach debugger to tab ${tabId}: ${lastError}`);
}

/**
 * When Playwright sends `Runtime.enable` to a tab where `ensureAttached` already
 * enabled Runtime (for Stop overlay bindings), Chromium skips re-emitting
 * `Runtime.executionContextCreated`. Cycle Runtime once and restore the binding.
 */
export async function refreshPreEnabledRuntime(tabId: number): Promise<boolean> {
  if (!preEnabledRuntimeTabs.delete(tabId)) return false;
  await sendCommand(tabId, 'Runtime.disable', {}).catch(() => {});
  await sendCommand(tabId, 'Runtime.enable', {});
  await sendCommand(tabId, 'Runtime.addBinding', { name: AGENT_OVERLAY_STOP_BINDING }).catch(() => {});
  return true;
}

export function clearPreEnabledRuntime(tabId: number): void {
  preEnabledRuntimeTabs.delete(tabId);
}

/** Cancel any pending idle auto-detach timer for a tab. */
export function cancelIdleDetach(tabId: number): void {
  const timer = idleDetachTimers.get(tabId);
  if (timer) {
    clearTimeout(timer);
    idleDetachTimers.delete(tabId);
  }
}

/**
 * Schedule automatic debugger detach after a period of inactivity so Chrome's
 * yellow "started debugging this browser" bar disappears when the agent is idle.
 */
export function scheduleIdleDetach(tabId: number, delayMs = DEFAULT_IDLE_DETACH_MS): void {
  cancelIdleDetach(tabId);
  if (!attached.has(tabId)) return;
  const timer = setTimeout(() => {
    idleDetachTimers.delete(tabId);
    void detach(tabId);
  }, delayMs);
  idleDetachTimers.set(tabId, timer);
}

/** Detach from a tab. */
export async function detach(tabId: number): Promise<void> {
  cancelIdleDetach(tabId);
  focusEmulatedTabs.delete(tabId);
  preEnabledRuntimeTabs.delete(tabId);
  if (!attached.has(tabId)) return;
  try {
    await chrome.debugger.detach({ tabId });
  } catch { /* already detached */ }
  attached.delete(tabId);
}

/**
 * Enable Blink focus emulation so Input.insertText and Input.dispatchKeyEvent
 * work reliably even when the Chrome window is unfocused in the background.
 */
export async function ensureFocusEmulation(tabId: number): Promise<void> {
  if (focusEmulatedTabs.has(tabId)) return;
  focusEmulatedTabs.add(tabId);
  try {
    await sendCommand(tabId, 'Emulation.setFocusEmulationEnabled', { enabled: true });
  } catch {
    focusEmulatedTabs.delete(tabId);
  }
}

/** Disable Blink focus emulation when handing direct focus back to the real Chrome window. */
export async function clearFocusEmulation(tabId: number): Promise<void> {
  if (!focusEmulatedTabs.has(tabId)) return;
  focusEmulatedTabs.delete(tabId);
  if (!attached.has(tabId)) return;
  try {
    await chrome.debugger.sendCommand({ tabId }, 'Emulation.setFocusEmulationEnabled', { enabled: false });
  } catch {
    /* ignore */
  }
}

/** Send a CDP command to a tab. */
export async function sendCommand(
  tabId: number,
  method: string,
  params?: Record<string, unknown>,
): Promise<unknown> {
  cancelIdleDetach(tabId);
  if (attached.has(tabId)) {
    await assertTabControl(tabId);
    try {
      return await chrome.debugger.sendCommand({ tabId }, method, params ?? {});
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      if (!/not attached|detached|no tab|target closed/i.test(msg)) {
        throw error;
      }
      attached.delete(tabId);
      focusEmulatedTabs.delete(tabId);
    }
  }
  await ensureAttached(tabId);
  await assertTabControl(tabId);
  return chrome.debugger.sendCommand({ tabId }, method, params ?? {});
}

/** Send a CDP command to a tab only when already attached and not paused (never triggers re-attach). */
export async function sendCommandIfAttached(
  tabId: number,
  method: string,
  params?: Record<string, unknown>,
): Promise<unknown> {
  if (!attached.has(tabId)) return undefined;
  if (controlPaused || pausedTabs.has(tabId)) return undefined;
  try {
    return await chrome.debugger.sendCommand({ tabId }, method, params ?? {});
  } catch {
    return undefined;
  }
}

/** Subscribe to raw CDP events for a specific tab. */
export function onTabCdpEvent(
  tabId: number,
  handler: (method: string, params: unknown, sessionId?: string) => void,
): () => void {
  let set = eventListeners.get(tabId);
  if (!set) {
    set = new Set();
    eventListeners.set(tabId, set);
  }
  set.add(handler);
  return () => {
    const current = eventListeners.get(tabId);
    if (!current) return;
    current.delete(handler);
    if (current.size === 0) eventListeners.delete(tabId);
  };
}

/** Evaluate JS expression in the tab page context. */
export async function evaluate(tabId: number, expression: string): Promise<unknown> {
  const result = await sendCommand(tabId, 'Runtime.evaluate', {
    expression,
    returnByValue: true,
    awaitPromise: true,
    userGesture: true,
  }) as { result?: { value?: unknown }; exceptionDetails?: { text?: string } };

  if (result.exceptionDetails) {
    throw new Error(`JS evaluation failed: ${result.exceptionDetails.text ?? 'unknown error'}`);
  }

  return result.result?.value;
}

/** Take a screenshot via CDP. */
export async function captureScreenshot(
  tabId: number,
  options?: {
    format?: 'png' | 'jpeg';
    quality?: number;
    fullPage?: boolean;
    clip?: { x: number; y: number; width: number; height: number; scale?: number };
    fromSurface?: boolean;
  },
): Promise<string> {
  if (options?.fullPage) {
    const metrics = await sendCommand(tabId, 'Page.getLayoutMetrics', {}) as {
      contentSize?: { width: number; height: number };
    };
    if (metrics.contentSize) {
      await sendCommand(tabId, 'Emulation.setDeviceMetricsOverride', {
        width: Math.ceil(metrics.contentSize.width),
        height: Math.ceil(metrics.contentSize.height),
        deviceScaleFactor: 1,
        mobile: false,
      });
    }
  }

  const result = await sendCommand(tabId, 'Page.captureScreenshot', {
    format: options?.format ?? 'png',
    ...(options?.quality !== undefined ? { quality: options.quality } : {}),
    ...(options?.clip ? { clip: options.clip } : {}),
    ...(options?.fromSurface !== undefined ? { fromSurface: options.fromSurface } : {}),
  }) as { data: string };

  if (options?.fullPage) {
    await sendCommand(tabId, 'Emulation.clearDeviceMetricsOverride', {});
  }

  return result.data;
}

/** Dispatch input event via CDP. */
export async function dispatchInput(
  tabId: number,
  type: string,
  params: Record<string, unknown>,
): Promise<void> {
  await sendCommand(tabId, `Input.${type}`, params);
}

/** Listen for CDP events (in-page Stop binding + engine subscribers). */
chrome.debugger?.onEvent?.addListener((source, method, params) => {
  const tabId = source.tabId;
  if (tabId === undefined) return;
  if (method === 'Runtime.bindingCalled') {
    const payload = params as { name?: string } | undefined;
    if (payload?.name === AGENT_OVERLAY_STOP_BINDING) {
      log.info('User clicked in-page Stop button; pausing Chrome tab control', { tabId });
      void pauseTabControl(tabId).catch((error) => {
        log.warn('Failed to pause Chrome tab control from overlay Stop', { error: String(error) });
      });
      return;
    }
  }
  const listeners = eventListeners.get(tabId);
  if (listeners) {
    for (const listener of [...listeners]) {
      try { listener(method, params); } catch { /* isolate listener failures */ }
    }
  }
});

/** Listen for detach events. */
chrome.debugger.onDetach.addListener((source, reason) => {
  if (source.tabId === undefined) return;
  cancelIdleDetach(source.tabId);
  attached.delete(source.tabId);
  focusEmulatedTabs.delete(source.tabId);
  preEnabledRuntimeTabs.delete(source.tabId);
  if (reason === 'canceled_by_user') void pauseTabControl(source.tabId)
    .catch(error => { log.warn('Could not persist Chrome tab pause', { error: String(error) }); });
});

chrome.tabs?.onRemoved?.addListener(tabId => {
  cancelIdleDetach(tabId);
  attached.delete(tabId);
  focusEmulatedTabs.delete(tabId);
  preEnabledRuntimeTabs.delete(tabId);
  eventListeners.delete(tabId);
  void resumeTabControl(tabId).catch(() => {});
});
