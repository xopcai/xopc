import type {
  BrowserActionInput,
  BrowserCdpRelayInput,
  BrowserControlResult,
  BrowserLiveFocusTabInput,
  BrowserLiveVaultFillInput,
  BrowserTabsInput,
} from '@xopcai/browser-control-contract';

import {
  assertTabControl,
  detach,
  ensureAttached,
  isDebuggableUrl,
  onTabCdpEvent,
  sendCommand,
  sendCommandIfAttached,
} from './cdp';

const MAX_BUFFERED_EVENTS = 500;
const VAULT_ISOLATED_WORLD_NAME = 'xopc-vault-fill';
const TAB_CLOSED_SYNTHETIC_METHOD = 'xopc.tabClosed';

export interface ExtensionCdpEvent {
  tabId: string;
  method: string;
  params: Record<string, unknown>;
}

const eventQueue: ExtensionCdpEvent[] = [];
/** Coalesced latest `Page.screencastFrame` per tab so screencast frames never evict control events. */
const pendingScreencastFrames = new Map<number, ExtensionCdpEvent>();
const subscribedTabs = new Map<number, () => void>();
/** Tabs created by XOPC CDP relay, automatically grouped into an isolated `XOPC` Chrome Tab Group. */
const managedRelayTabIds = new Set<number>();
let xopcTabGroupId: number | undefined;
const waiters = new Set<() => void>();
const registeredTabRemovedEvents = new WeakSet<object>();
const registeredDebuggerDetachEvents = new WeakSet<object>();

function notifyWaiters(): void {
  for (const wake of waiters) wake();
  waiters.clear();
}

function enqueueTabClosed(tabId: number, reason: string): void {
  managedRelayTabIds.delete(tabId);
  const unsub = subscribedTabs.get(tabId);
  if (!unsub) return;
  unsub();
  subscribedTabs.delete(tabId);
  pendingScreencastFrames.delete(tabId);
  eventQueue.push({
    tabId: String(tabId),
    method: TAB_CLOSED_SYNTHETIC_METHOD,
    params: { reason },
  });
  if (eventQueue.length > MAX_BUFFERED_EVENTS) {
    eventQueue.splice(0, eventQueue.length - MAX_BUFFERED_EVENTS);
  }
  notifyWaiters();
}

function ensureLifecycleListeners(): void {
  const onRemoved = chrome.tabs?.onRemoved;
  if (onRemoved && !registeredTabRemovedEvents.has(onRemoved)) {
    registeredTabRemovedEvents.add(onRemoved);
    onRemoved.addListener((tabId) => {
      enqueueTabClosed(tabId, 'tab_removed');
    });
  }
  const onDetach = chrome.debugger?.onDetach;
  if (onDetach && !registeredDebuggerDetachEvents.has(onDetach)) {
    registeredDebuggerDetachEvents.add(onDetach);
    onDetach.addListener((source, reason) => {
      if (typeof source.tabId === 'number') {
        enqueueTabClosed(source.tabId, reason || 'detached');
      }
    });
  }
}

function ensureTabEventSubscription(tabId: number): void {
  ensureLifecycleListeners();
  if (subscribedTabs.has(tabId)) return;
  const unsub = onTabCdpEvent(tabId, (method, params) => {
    const normalizedParams = (params && typeof params === 'object' ? params : {}) as Record<string, unknown>;
    if (method === 'Page.screencastFrame') {
      const previous = pendingScreencastFrames.get(tabId);
      const prevSessionId = previous?.params?.sessionId;
      if (typeof prevSessionId === 'number') {
        // Ack superseded frame without re-attaching so Chromium continues streaming newer frames.
        void sendCommandIfAttached(tabId, 'Page.screencastFrameAck', { sessionId: prevSessionId }).catch(() => {});
      }
      pendingScreencastFrames.set(tabId, {
        tabId: String(tabId),
        method,
        params: normalizedParams,
      });
      notifyWaiters();
      return;
    }
    eventQueue.push({
      tabId: String(tabId),
      method,
      params: normalizedParams,
    });
    if (eventQueue.length > MAX_BUFFERED_EVENTS) {
      eventQueue.splice(0, eventQueue.length - MAX_BUFFERED_EVENTS);
    }
    notifyWaiters();
  });
  subscribedTabs.set(tabId, unsub);
}

function drainEvents(): ExtensionCdpEvent[] {
  if (!eventQueue.length && pendingScreencastFrames.size === 0) return [];
  const drained = eventQueue.length ? eventQueue.splice(0, eventQueue.length) : [];
  if (pendingScreencastFrames.size > 0) {
    for (const frameEvent of pendingScreencastFrames.values()) {
      drained.push(frameEvent);
    }
    pendingScreencastFrames.clear();
  }
  return drained;
}

async function waitForEvents(waitMs: number, signal?: AbortSignal): Promise<ExtensionCdpEvent[]> {
  if (eventQueue.length > 0 || pendingScreencastFrames.size > 0 || waitMs <= 0) return drainEvents();
  await new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      waiters.delete(done);
      signal?.removeEventListener('abort', done);
      resolve();
    }, Math.min(waitMs, 2_000));
    const done = () => {
      clearTimeout(timer);
      waiters.delete(done);
      signal?.removeEventListener('abort', done);
      resolve();
    };
    waiters.add(done);
    signal?.addEventListener('abort', done, { once: true });
  });
  return drainEvents();
}

export async function detachAllRelayTabs(): Promise<void> {
  const tabIds = [...subscribedTabs.keys()];
  for (const [tabId, unsub] of subscribedTabs.entries()) {
    unsub();
    subscribedTabs.delete(tabId);
  }
  managedRelayTabIds.clear();
  xopcTabGroupId = undefined;
  eventQueue.length = 0;
  pendingScreencastFrames.clear();
  await Promise.all(tabIds.map((id) => detach(id).catch(() => {})));
}

async function placeTabInXopcGroup(tabId: number): Promise<void> {
  const groupFn = (chrome.tabs as unknown as { group?: (opts: { tabIds: number[]; groupId?: number }) => Promise<number> })?.group;
  if (typeof groupFn !== 'function') return;
  try {
    let groupId: number;
    if (typeof xopcTabGroupId === 'number') {
      try {
        groupId = await groupFn({ tabIds: [tabId], groupId: xopcTabGroupId });
      } catch {
        xopcTabGroupId = undefined;
        groupId = await groupFn({ tabIds: [tabId] });
      }
    } else {
      groupId = await groupFn({ tabIds: [tabId] });
    }
    xopcTabGroupId = groupId;
    const updateGroup = (chrome as unknown as {
      tabGroups?: { update?: (id: number, props: { title?: string; color?: string }) => Promise<unknown> };
    }).tabGroups?.update;
    if (typeof updateGroup === 'function') {
      await updateGroup(groupId, { title: 'XOPC', color: 'blue' }).catch(() => {});
    }
  } catch {
    // Tab groups may be unsupported in headless or non-Chrome Chromium shells.
  }
}

/**
 * Thin CDP Relay command handler for Chrome Extension.
 * Bridges Playwright (`VirtualCdpServer`) directly to `chrome.debugger` + `chrome.tabs.*`
 * while preserving user control pauses, live focus, and isolated-world Vault autofill.
 */
export async function executeExtensionRelayInput(
  input: BrowserActionInput,
  signal?: AbortSignal,
): Promise<{ ok: true; data: Record<string, unknown> } | { ok: false; code: string; message: string }> {
  try {
    if (input.action === 'cdp_relay') {
      return { ok: true, data: await handleCdpRelay(input, signal) };
    }
    if (input.action === 'live_focus_tab') {
      return { ok: true, data: await handleFocusTab(input) };
    }
    if (input.action === 'live_vault_fill') {
      return { ok: true, data: await handleLiveVaultFill(input) };
    }
    if (input.action === 'tabs') {
      return { ok: true, data: await handleTabs(input) };
    }
    return {
      ok: false,
      code: 'INVALID_INPUT',
      message: `Unsupported extension action "${input.action}". Use Playwright CDP relay.`,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const code = /BROWSER_CONTROL_REVOKED/i.test(message) ? 'POLICY_REQUIRES_USER' : 'DRIVER_UNAVAILABLE';
    return { ok: false, code, message };
  }
}

async function handleCdpRelay(
  input: BrowserCdpRelayInput,
  signal?: AbortSignal,
): Promise<Record<string, unknown>> {
  switch (input.op) {
    case 'list_tabs': {
      const tabs = await chrome.tabs.query({});
      const debuggable = tabs
        .filter((tab): tab is chrome.tabs.Tab & { id: number } => typeof tab.id === 'number' && isDebuggableUrl(tab.url))
        .map((tab) => ({
          tabId: String(tab.id),
          title: tab.title ?? '',
          url: tab.url ?? 'about:blank',
          active: Boolean(tab.active),
        }));
      return { tabs: debuggable, events: drainEvents() };
    }

    case 'create_tab': {
      const tab = await chrome.tabs.create({ url: input.url || 'about:blank', active: false });
      if (typeof tab.id !== 'number') throw new Error('Chrome failed to create tab.');
      managedRelayTabIds.add(tab.id);
      await placeTabInXopcGroup(tab.id);
      await ensureAttached(tab.id);
      ensureTabEventSubscription(tab.id);
      return {
        tab: {
          tabId: String(tab.id),
          title: tab.title ?? '',
          url: tab.url ?? input.url ?? 'about:blank',
          active: Boolean(tab.active),
        },
        events: drainEvents(),
      };
    }

    case 'activate_tab': {
      const tabId = Number(input.tabId);
      if (!Number.isInteger(tabId)) throw new Error('Invalid tabId.');
      await assertTabControl(tabId);
      const tab = await chrome.tabs.update(tabId, { active: true });
      if (typeof tab?.windowId === 'number') {
        await chrome.windows.update(tab.windowId, { focused: true }).catch(() => {});
      }
      return { activated: true, events: drainEvents() };
    }

    case 'close_tab': {
      const tabId = Number(input.tabId);
      if (!Number.isInteger(tabId)) throw new Error('Invalid tabId.');
      const unsub = subscribedTabs.get(tabId);
      if (unsub) {
        unsub();
        subscribedTabs.delete(tabId);
      }
      pendingScreencastFrames.delete(tabId);
      await detach(tabId).catch(() => {});
      await chrome.tabs.remove(tabId).catch(() => {});
      return { closed: true, events: drainEvents() };
    }

    case 'send_command': {
      const tabId = Number(input.tabId);
      if (!Number.isInteger(tabId)) throw new Error('Invalid tabId.');
      if (!input.method) throw new Error('CDP method is required.');
      ensureTabEventSubscription(tabId);
      const result = await sendCommand(tabId, input.method, input.params ?? {});
      return {
        result: (result && typeof result === 'object' ? result : {}) as Record<string, unknown>,
        events: drainEvents(),
      };
    }

    case 'poll_events': {
      const events = await waitForEvents(input.waitMs ?? 250, signal);
      return { events };
    }

    case 'detach_all': {
      await detachAllRelayTabs();
      return { detached: true, events: [] };
    }
  }
}

async function handleFocusTab(input: BrowserLiveFocusTabInput): Promise<Record<string, unknown>> {
  let tabId = input.tabId;
  if (typeof tabId !== 'number') {
    const [active] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    tabId = active?.id;
  }
  if (typeof tabId !== 'number') throw new Error('No Chrome tab available to focus.');
  const tab = await chrome.tabs.update(tabId, { active: true });
  if (typeof tab?.windowId === 'number') {
    await chrome.windows.update(tab.windowId, { focused: true }).catch(() => {});
  }
  return { focused: true, tabId };
}

async function handleLiveVaultFill(input: BrowserLiveVaultFillInput): Promise<Record<string, unknown>> {
  const [active] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  const tabId = active?.id;
  if (typeof tabId !== 'number') throw new Error('No active Chrome tab for Vault fill.');
  await ensureAttached(tabId);
  const tree = await sendCommand(tabId, 'Page.getFrameTree', {}) as {
    frameTree: { frame: { id: string } };
  };
  const world = await sendCommand(tabId, 'Page.createIsolatedWorld', {
    frameId: tree.frameTree.frame.id,
    worldName: VAULT_ISOLATED_WORLD_NAME,
    grantUniveralAccess: false,
  }) as { executionContextId: number };
  const evalRes = await sendCommand(tabId, 'Runtime.evaluate', {
    contextId: world.executionContextId,
    expression: input.script,
    returnByValue: true,
    awaitPromise: false,
  }) as { result?: { value?: Record<string, unknown> } };
  return { vault: evalRes.result?.value ?? {} };
}

async function handleTabs(input: BrowserTabsInput): Promise<Record<string, unknown>> {
  if (input.operation === 'list') {
    const tabs = await chrome.tabs.query({});
    return {
      tabs: tabs
        .filter((tab): tab is chrome.tabs.Tab & { id: number } => typeof tab.id === 'number')
        .map((tab) => ({
          id: String(tab.id),
          url: tab.url ?? 'about:blank',
          title: tab.title ?? '',
          active: Boolean(tab.active),
        })),
    };
  }
  if (input.operation === 'activate' && input.tabId) {
    const tabId = Number(input.tabId);
    const tab = await chrome.tabs.update(tabId, { active: true });
    if (typeof tab?.windowId === 'number') {
      await chrome.windows.update(tab.windowId, { focused: true }).catch(() => {});
    }
    return { activated: true };
  }
  if (input.operation === 'close' && input.tabId) {
    await chrome.tabs.remove(Number(input.tabId));
    return { closed: true };
  }
  if (input.operation === 'create') {
    const tab = await chrome.tabs.create({ url: input.url || 'about:blank', active: true });
    return { id: String(tab.id ?? '') };
  }
  return {};
}

/** Format relay outcome back into a standard `BrowserControlResult` envelope. */
export function wrapRelayResult(
  action: BrowserActionInput['action'],
  outcome: { ok: true; data: Record<string, unknown> } | { ok: false; code: string; message: string },
): BrowserControlResult {
  if (!outcome.ok) {
    return {
      ok: false,
      error: {
        code: outcome.code as never,
        message: outcome.message,
      },
    };
  }
  return {
    ok: true,
    receipt: {
      action,
      risk: 'read',
      durationMs: 0,
      verified: true,
      data: outcome.data,
    } as never,
  };
}
