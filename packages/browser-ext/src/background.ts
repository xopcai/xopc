import {
  BROWSER_CONTROL_ENDPOINT_DESCRIPTOR,
  BROWSER_EXTENSION_PROTOCOL_VERSION,
  type BrowserActionInput,
} from '@xopcai/browser-control-contract';
import {
  EndpointContextPublisher,
  EndpointToolHostController,
  EndpointToolRegistry,
} from '@xopcai/endpoint-tools-client';
import type { EndpointToolDescriptor } from '@xopcai/endpoint-tools-protocol';
import { RealtimeClient, type RealtimeWebSocket } from '@xopcai/realtime-client';
import { REALTIME_PROTOCOL_VERSION } from '@xopcai/realtime-protocol';

import { installBrowserPreview } from './browser-preview';
import { isControlPaused, isTabControlPaused, pauseControl, pauseTabControl, resumeControl, resumeTabControl } from './cdp';
import { executeBrowserCommand } from './controller';
import { t } from './i18n';
import { createLogger } from './logger';
import { fitBrowserControlResultToFrame } from './result-budget';
import {
  autoConnectLocalGateway,
  createBrowserEndpointHello,
  createBrowserRequestProof,
  gatewayFetch,
  getAccessProfile,
  isAutoConnectEnabled,
  readProfile,
  registerBrowserEndpoint,
} from './sidepanel/auth';
import {
  captureContextMenuSelection,
  captureTabWithPermission,
  PENDING_ACTION_KEY,
  PENDING_CONTEXT_KEY,
} from './sidepanel/page-context';

const log = createLogger('Background');
const BACKGROUND_CLIENT_ID_KEY = 'xopc.browser.background-client-id';
const RECONNECT_ALARM = 'xopc.browser.reconnect';
const RECONNECT_DELAY_MINUTES = 0.5;
const STARTUP_RETRY_MIN_MS = 500;
const STARTUP_RETRY_MAX_MS = 8000;
let realtime: RealtimeClient | undefined;
let endpointClaim: { endpointId: string; token: string } | undefined;
let lastConnectionError: string | undefined;
let connectTask: Promise<void> | undefined;
let connectionGeneration = 0;
let startupRetry: ReturnType<typeof setTimeout> | undefined;
let startupRetryDelay = STARTUP_RETRY_MIN_MS;
const contextViewers = new Map<string, number>();
const contextPublisher = new EndpointContextPublisher({
  request: async (path, body, signal) => {
    const response = await gatewayFetch(path, { method: body === undefined ? 'GET' : 'POST',
      headers: { 'Content-Type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.any([signal ?? new AbortController().signal, AbortSignal.timeout(10_000)]) });
    return response.ok ? response.json() : { ok: false };
  },
  capture: () => ({ 'environment.timezone': Intl.DateTimeFormat().resolvedOptions().timeZone, 'environment.locale': navigator.language }),
  isForeground: () => {
    for (const [id, until] of contextViewers) if (until <= Date.now()) contextViewers.delete(id);
    return contextViewers.size > 0;
  },
  createId: () => crypto.randomUUID(),
});

function clearReconnectAlarm(): void {
  void chrome.alarms.clear(RECONNECT_ALARM);
}

function scheduleReconnectAlarm(): void {
  // Keep a persistent watchdog even while connected: MV3 can terminate the
  // worker without running socket disconnect callbacks.
  void chrome.alarms.get(RECONNECT_ALARM).then((alarm) => {
    if (alarm?.periodInMinutes === RECONNECT_DELAY_MINUTES) return;
    return chrome.alarms.create(RECONNECT_ALARM, {
      delayInMinutes: RECONNECT_DELAY_MINUTES,
      periodInMinutes: RECONNECT_DELAY_MINUTES,
    });
  }).catch((error) => log.warn('Could not schedule browser reconnect', { error: String(error) }));
}

const preview = installBrowserPreview(message => realtime?.sendBrowserPreview(message));

const browserToolRegistry = new EndpointToolRegistry([{
  descriptor: BROWSER_CONTROL_ENDPOINT_DESCRIPTOR as unknown as EndpointToolDescriptor,
  execute: async (args, context) => {
    const input = args.input;
    if (!input || typeof input !== 'object') throw new TypeError('Browser control input is required');
    const action = input as BrowserActionInput;
    const result = await executeBrowserCommand({
      id: crypto.randomUUID(),
      protocolVersion: BROWSER_EXTENSION_PROTOCOL_VERSION,
      connectionId: 'gateway-realtime',
      input: action,
      timeoutMs: typeof args.timeoutMs === 'number' ? args.timeoutMs : 30_000,
      visualFallback: args.visualFallback !== false,
    }, context.signal);
    return { content: [{ type: 'json', value: fitBrowserControlResultToFrame(result.result) }] };
  },
}]);

const endpointHost = new EndpointToolHostController({
  registry: browserToolRegistry,
  getAvailability: () => 'background',
  confirm: async () => false,
  uploadFile: async () => { throw new Error('Browser control does not upload endpoint files'); },
  createMessageId: () => crypto.randomUUID(),
});

async function backgroundClientId(): Promise<string> {
  const stored = await chrome.storage.local.get(BACKGROUND_CLIENT_ID_KEY);
  if (typeof stored[BACKGROUND_CLIENT_ID_KEY] === 'string') return stored[BACKGROUND_CLIENT_ID_KEY];
  const value = crypto.randomUUID();
  await chrome.storage.local.set({ [BACKGROUND_CLIENT_ID_KEY]: value });
  return value;
}

async function connect(generation: number): Promise<void> {
  if (realtime) return;
  // Arm the watchdog before discovery/network work so suspension cannot strand
  // an extension that started before the local Gateway.
  const stored = await readProfile();
  const shouldConnect = stored || await isAutoConnectEnabled();
  if (generation !== connectionGeneration) return;
  if (!shouldConnect) { clearReconnectAlarm(); return; }
  scheduleReconnectAlarm();
  if (!stored && !await autoConnectLocalGateway()) {
    retryStartup(generation);
    return;
  }
  if (generation !== connectionGeneration) return;
  const [profile, id] = await Promise.all([getAccessProfile(), backgroundClientId()]);
  let registration: Promise<void> | undefined;
  const client = new RealtimeClient({
    clientId: id,
    clientKind: 'browser_extension',
    getWebSocketUrl: () => {
      const url = new URL(profile.gatewayUrl);
      url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
      url.pathname = '/api/realtime/v1/ws';
      url.search = '';
      url.hash = '';
      return url.toString();
    },
    issueTicket: async (signal) => {
      const response = await gatewayFetch('/api/realtime/tickets', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ clientId: id, clientKind: 'browser_extension', protocolVersion: REALTIME_PROTOCOL_VERSION }),
        signal,
      }, profile);
      const body = await response.json() as { payload?: { ticket?: string; realtime?: { minVersion: number; maxVersion: number; capabilities: string[] } } };
      if (!response.ok || !body.payload?.ticket || !body.payload.realtime) throw new Error(`Realtime ticket failed (${response.status})`);
      return { ticket: body.payload.ticket, realtime: body.payload.realtime,
        connectionProof: await createBrowserRequestProof(profile, new Request(`${profile.gatewayUrl}/api/realtime/v1/ws`), body.payload.ticket, 'CONNECT') };
    },
    onBrowserPreview: message => {
      if (message.type !== 'requested') {
        preview?.receive(message);
        return;
      }
      void Promise.all([isControlPaused(), isTabControlPaused(message.tabId)]).then(([paused, tabPaused]) => {
        if (paused || tabPaused) realtime?.sendBrowserPreview({ type: 'close', requestId: message.requestId });
        else preview?.receive(message);
      }).catch(() => realtime?.sendBrowserPreview({ type: 'close', requestId: message.requestId }));
    },
    createWebSocket: (url) => new WebSocket(url) as unknown as RealtimeWebSocket,
    onStateChange: (state, error) => {
      lastConnectionError = error;
      if (state === 'connected') {
        lastConnectionError = undefined;
      } else {
        scheduleReconnectAlarm();
      }
      if (error) log.warn('Browser Realtime connection changed', { state, error });
    },
  });
  client.setEndpoint({
    createHello: async () => {
      // The realtime client opens the ticket request in parallel with this registration.
      registration ??= registerBrowserEndpoint(profile).catch(error => {
        registration = undefined;
        throw error;
      });
      await registration;
      return createBrowserEndpointHello(browserToolRegistry.descriptors());
    },
    onReady: ({ endpointId, turnToken }) => {
      const claim = { endpointId, token: turnToken };
      endpointClaim = claim;
      lastConnectionError = undefined;
      endpointHost.connect((message) => client.sendEndpointMessage(message));
      void chrome.runtime.sendMessage({ type: 'browser/endpoint-ready', claim }).catch(() => undefined);
      void gatewayFetch('/api/endpoint-tools/compatibility', { signal: AbortSignal.timeout(3000) }, profile)
        .then(response => response.ok ? response.json() : undefined)
        .then(compatibility => {
          if (endpointClaim === claim && compatibility?.payload?.endpointEnvironmentV1 === true) contextPublisher.start(claim);
        }).catch(() => undefined);
      log.info('Browser control connected through Gateway Realtime', { endpointId });
    },
    onMessage: (message) => { void endpointHost.handleMessage(message); },
    onDisconnected: () => {
      contextPublisher.stop();
      preview?.clear();
      endpointClaim = undefined;
      endpointHost.disconnect();
      scheduleReconnectAlarm();
    },
  });
  if (generation !== connectionGeneration || realtime) return;
  realtime = client;
  startupRetryDelay = STARTUP_RETRY_MIN_MS;
  client.connect();
}

function retryStartup(generation: number): void {
  if (generation !== connectionGeneration || realtime || startupRetry !== undefined) return;
  startupRetry = setTimeout(() => {
    startupRetry = undefined;
    connectWithLogging();
  }, startupRetryDelay);
  startupRetryDelay = Math.min(startupRetryDelay * 2, STARTUP_RETRY_MAX_MS);
}

function disconnect(): void {
  contextPublisher.stop();
  preview?.clear();
  clearTimeout(startupRetry);
  startupRetry = undefined;
  startupRetryDelay = STARTUP_RETRY_MIN_MS;
  connectionGeneration += 1;
  realtime?.disconnect();
  realtime = undefined;
  endpointClaim = undefined;
  endpointHost.disconnect();
}

function connectWithLogging(): void {
  if (connectTask || realtime) return;
  clearTimeout(startupRetry);
  startupRetry = undefined;
  const generation = connectionGeneration;
  connectTask = connect(generation)
    .catch((error) => {
      if (generation !== connectionGeneration) return;
      lastConnectionError = error instanceof Error ? error.message : String(error);
      scheduleReconnectAlarm();
      retryStartup(generation);
      log.warn('Could not connect browser Realtime transport', { error: lastConnectionError });
    })
    .finally(() => {
      connectTask = undefined;
      if (generation !== connectionGeneration && !realtime) connectWithLogging();
    });
}

type BrowserRuntimeMessage = {
  type: string;
  operation?: string;
  tabId?: number;
  foreground?: boolean;
  requestId?: string;
};

chrome.runtime.onMessage.addListener((message: BrowserRuntimeMessage, sender, sendResponse) => {
  if (message.type === 'browser/context-activity') {
    if (!sender.url?.startsWith(`chrome-extension://${chrome.runtime.id}/`) || sender.tab) {
      sendResponse({ ok: false }); return true;
    }
    const id = sender.documentId ?? sender.url;
    if (message.foreground === true) contextViewers.set(id, Date.now() + 30_000);
    else contextViewers.delete(id);
    void contextPublisher.tick();
    sendResponse({ ok: true });
  } else if (message.type === 'browser/get-status') {
    void Promise.all([isControlPaused(), typeof message.tabId === 'number' ? isTabControlPaused(message.tabId) : false])
      .then(([controlPaused, tabControlPaused]) => sendResponse({ connected: Boolean(endpointClaim), transport: 'gateway-realtime', error: lastConnectionError, controlPaused, tabControlPaused, preview: preview?.status() }))
      .catch(() => sendResponse({ ok: false }));
  } else if (message.type === 'browser/get-endpoint-claim') {
    sendResponse({ claim: endpointClaim, error: lastConnectionError });
  } else if (message.type === 'browser/preview-stop') {
    if (sender.url?.split('?')[0] !== chrome.runtime.getURL('dist/sidepanel.html')) {
      sendResponse({ ok: false });
    } else {
      preview?.stop(typeof message.requestId === 'string' ? message.requestId : undefined);
      sendResponse({ ok: true });
    }
  } else if (message.type === 'browser/pause-control' || message.type === 'browser/resume-control') {
    if (sender.url?.split('?')[0] !== chrome.runtime.getURL('dist/sidepanel.html')) { sendResponse({ ok: false, error: 'Use the extension control to resume.' }); return true; }
    const pause = message.type === 'browser/pause-control';
    if (pause) preview?.stop();
    void (pause ? pauseControl() : resumeControl()).then(() => sendResponse({ ok: true }))
      .catch(() => sendResponse({ ok: false, error: 'Could not update Chrome control.' }));
  } else if (message.type === 'browser/pause-tab' || message.type === 'browser/resume-tab') {
    const tabId = message.tabId;
    if (sender.url?.split('?')[0] !== chrome.runtime.getURL('dist/sidepanel.html') || !Number.isInteger(tabId) || tabId! < 0) {
      sendResponse({ ok: false }); return true;
    }
    const pause = message.type === 'browser/pause-tab';
    void chrome.tabs.get(tabId!).then(async () => {
      if (pause) {
        const update = pauseTabControl(tabId!);
        preview?.stopTab(tabId!);
        await update;
      } else {
        await resumeTabControl(tabId!);
      }
      sendResponse({ ok: true });
    }).catch(() => sendResponse({ ok: false, error: 'Could not update this tab.' }));
  } else if (message.type === 'browser/ensure-connected') {
    connectWithLogging();
    sendResponse({ ok: true });
  } else if (message.type === 'browser/reconnect') {
    if (realtime) realtime.reconnect();
    else connectWithLogging();
    sendResponse({ ok: true });
  } else {
    sendResponse({ ok: false, error: `Unknown message: ${message.type}` });
  }
  return true;
});

chrome.debugger?.onDetach?.addListener((source, reason) => {
  if (reason === 'canceled_by_user' && source.tabId !== undefined) preview?.stopTab(source.tabId);
});

async function fetchContextMenuImageAttachment(srcUrl: string): Promise<{
  type: 'image';
  mimeType: string;
  data: string;
  name: string;
  size: number;
} | undefined> {
  let url: URL;
  try {
    url = new URL(srcUrl);
  } catch {
    return undefined;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return undefined;
  const response = await fetch(url.toString(), { signal: AbortSignal.timeout(10_000) });
  if (!response.ok) return undefined;
  const mimeType = response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() ?? '';
  if (!mimeType.startsWith('image/')) return undefined;
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes.byteLength === 0 || bytes.byteLength > 10 * 1024 * 1024) return undefined;
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += 32 * 1024) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 32 * 1024));
  }
  const extension = mimeType.split('/')[1]?.replace(/[^a-z0-9]/g, '') || 'png';
  const rawName = decodeURIComponent(url.pathname.split('/').pop() || '').trim();
  const name = rawName && rawName.includes('.') ? rawName.slice(0, 120) : `image.${extension}`;
  return {
    type: 'image',
    mimeType,
    data: btoa(binary),
    name,
    size: bytes.byteLength,
  };
}

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (!tab?.id) return;
  const tabId = tab.id;
  if (info.menuItemId === 'xopc-ask-selection') {
    void chrome.sidePanel.open({ tabId }).catch((error) => log.warn('Could not open the side panel', {
      error: error instanceof Error ? error.message : String(error),
    }));
    void captureContextMenuSelection(tabId, info.selectionText ?? '', info.pageUrl).then(async (context) => {
      await chrome.storage.session.set({
        [PENDING_CONTEXT_KEY]: { context, tabId, source: 'current_selection' },
      });
    }).catch((error) => log.warn('Could not attach selected page text', {
      error: error instanceof Error ? error.message : String(error),
    }));
    return;
  }
  if (info.menuItemId === 'xopc-summarize-page' || info.menuItemId === 'xopc-ask-page') {
    void chrome.sidePanel.open({ tabId }).catch((error) => log.warn('Could not open the side panel', {
      error: error instanceof Error ? error.message : String(error),
    }));
    const prompt = info.menuItemId === 'xopc-summarize-page' ? t('promptSummarizePage') : undefined;
    void captureTabWithPermission(tabId, 'page').then(async (context) => {
      await chrome.storage.session.set({
        [PENDING_CONTEXT_KEY]: { context, tabId, source: 'current_page' },
        ...(prompt ? { [PENDING_ACTION_KEY]: { id: crypto.randomUUID(), prompt } } : {}),
      });
    }).catch((error) => log.warn('Could not attach current page', {
      error: error instanceof Error ? error.message : String(error),
    }));
    return;
  }
  if (info.menuItemId === 'xopc-ask-image' && typeof info.srcUrl === 'string' && info.srcUrl) {
    const srcUrl = info.srcUrl;
    void chrome.sidePanel.open({ tabId }).catch((error) => log.warn('Could not open the side panel', {
      error: error instanceof Error ? error.message : String(error),
    }));
    void fetchContextMenuImageAttachment(srcUrl).then(async (attachment) => {
      await chrome.storage.session.set({
        [PENDING_ACTION_KEY]: attachment
          ? { id: crypto.randomUUID(), prompt: t('promptDescribeImage'), attachment }
          : { id: crypto.randomUUID(), prompt: `${t('promptDescribeImage')}\n${srcUrl}` },
      });
    }).catch((error) => log.warn('Could not attach context menu image', {
      error: error instanceof Error ? error.message : String(error),
    }));
  }
});

chrome.runtime.onInstalled.addListener(() => {
  void chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: 'xopc-ask-selection',
      title: t('contextMenuAskSelection'),
      contexts: ['selection'],
    });
    chrome.contextMenus.create({
      id: 'xopc-summarize-page',
      title: t('contextMenuSummarizePage'),
      contexts: ['page'],
    });
    chrome.contextMenus.create({
      id: 'xopc-ask-page',
      title: t('contextMenuAskPage'),
      contexts: ['page'],
    });
    chrome.contextMenus.create({
      id: 'xopc-ask-image',
      title: t('contextMenuAskImage'),
      contexts: ['image'],
    });
  });
  connectWithLogging();
});
chrome.runtime.onStartup.addListener(connectWithLogging);
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name !== RECONNECT_ALARM) return;
  if (endpointClaim || connectTask) return;
  if (!realtime) {
    connectWithLogging();
  } else {
    const transport = realtime.getTransportState();
    if (transport.phase === 'backoff' && transport.retryAt !== null && transport.retryAt <= Date.now()) realtime.retryNow();
  }
});
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes['xopc.browser.profile']) {
    const { oldValue, newValue } = changes['xopc.browser.profile'];
    // Token rotation does not change the endpoint identity or socket route.
    if (oldValue && newValue && oldValue.gatewayId === newValue.gatewayId
      && oldValue.deviceId === newValue.deviceId && oldValue.gatewayPublicKey === newValue.gatewayPublicKey
      && oldValue.gatewayUrl === newValue.gatewayUrl) return;
    if (oldValue || realtime || !newValue) disconnect();
    if (newValue) connectWithLogging();
    else clearReconnectAlarm();
  }
  if (area === 'local' && changes['xopc.browser.auto-connect']) connectWithLogging();
});
void chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
connectWithLogging();
