import { randomBytes, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { createRequire } from 'node:module';

import type { WebSocket, WebSocketServer as WsServer } from 'ws';

const { WebSocketServer } = createRequire(import.meta.url)('ws') as typeof import('ws');

export interface CdpRelayTabInfo {
  tabId: string;
  title: string;
  url: string;
  active?: boolean;
}

export interface CdpRelayEvent {
  tabId: string;
  method: string;
  params?: Record<string, unknown>;
}

export interface CdpAttachedTabConstraint {
  singleTabId: string;
  allowedOrigin?: string;
  readOnly?: boolean;
}

/**
 * Minimal 6-method tab-scoped CDP adapter implemented by Electron
 * (`webContents.debugger`) and Chrome Extension (`chrome.debugger`).
 */
export interface CdpTabBackend {
  listTabs(): Promise<CdpRelayTabInfo[]>;
  createTab(url?: string): Promise<CdpRelayTabInfo>;
  activateTab(tabId: string): Promise<void>;
  closeTab(tabId: string): Promise<void>;
  sendCommand(
    tabId: string,
    method: string,
    params?: Record<string, unknown>,
  ): Promise<Record<string, unknown>>;
  onEvent(listener: (event: CdpRelayEvent) => void): () => void;
  onTabClosed?(listener: (tabId: string) => void): () => void;
  getVersion?(): Promise<{ product?: string; userAgent?: string; revision?: string }>;
}

interface CdpRpcMessage {
  id?: number;
  method?: string;
  params?: Record<string, unknown>;
  sessionId?: string;
}

const READ_ONLY_BLOCKED_PREFIXES = [
  'Input.',
  'DOM.set',
  'DOM.remove',
  'DOM.moveTo',
  'DOM.copyTo',
  'DOM.focus',
  'Network.setCookie',
  'Network.setCookies',
  'Network.deleteCookies',
  'Network.clearBrowserCookies',
  'Network.getAllCookies',
  'Network.getCookies',
  'Storage.setCookies',
  'Storage.clearCookies',
  'Storage.getCookies',
  'Storage.clearDataForOrigin',
  'DOMStorage.setDOMStorageItem',
  'DOMStorage.removeDOMStorageItem',
  'DOMStorage.clear',
  'Fetch.',
  'Page.addScriptToEvaluateOnNewDocument',
  'Page.setDocumentContent',
  'Page.navigateToHistoryEntry',
  'Page.reload',
  'Browser.setDownloadBehavior',
];

/** High-frequency CDP events that Playwright ignores; drop before WebSocket JSON serialization. */
const IGNORED_RELAY_EVENTS = new Set([
  'Network.dataReceived',
  'Network.resourceChangedPriority',
  'Network.policyUpdated',
  'Network.trustTokenOperationDone',
  'Network.reportingApiReportAdded',
  'Network.reportingApiEndpointsChangedForOrigin',
]);

function safeOrigin(rawUrl: string): string | undefined {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') return parsed.origin;
  } catch {
    // Ignore non-HTTP URLs.
  }
  return undefined;
}

function tokensEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  return bufA.length === bufB.length && timingSafeEqual(bufA, bufB);
}

export interface VirtualCdpServerOptions {
  /**
   * When true (unconstrained Chrome Extension sessions), only auto-attach the
   * single active debuggable tab (or first tab) instead of every open tab in
   * the user's Chrome window. Tabs created later via `Target.createTarget` are
   * still attached automatically.
   */
  attachOnlyActiveTab?: boolean;
}

/**
 * Authenticated loopback-only Virtual CDP Server that presents any tab-scoped
 * debugger backend (`webContents.debugger` or `chrome.debugger`) as a standard
 * browser-level CDP WebSocket endpoint consumable by `chromium.connectOverCDP`.
 */
export class VirtualCdpServer {
  private wss: WsServer | null = null;
  private readonly token = randomBytes(24).toString('hex');
  private readonly clients = new Set<WebSocket>();
  private readonly sessionToTab = new Map<string, string>();
  private readonly tabToSessions = new Map<string, Set<string>>();
  private readonly primarySessionByTab = new Map<string, string>();
  private readonly screencastSessionsByTab = new Map<string, Set<string>>();
  private readonly fetchSessionsByTab = new Map<string, Set<string>>();
  private readonly secondaryDomainsBySession = new Map<string, Set<string>>();
  private readonly browserSessions = new Set<string>();
  private readonly tabToTarget = new Map<string, string>();
  private readonly targetToTab = new Map<string, string>();
  private readonly tabInfoCache = new Map<string, CdpRelayTabInfo>();
  private nextSessionSeq = 1;
  private unsubscribeEvents?: () => void;
  private unsubscribeTabClosed?: () => void;
  private port = 0;

  constructor(
    private readonly backend: CdpTabBackend,
    private readonly constraint?: CdpAttachedTabConstraint,
    private readonly options?: VirtualCdpServerOptions,
  ) {}

  get wsEndpoint(): string {
    if (!this.port) throw new Error('VirtualCdpServer has not been started.');
    return `ws://127.0.0.1:${this.port}/cdp?token=${this.token}`;
  }

  async start(): Promise<string> {
    if (this.wss) return this.wsEndpoint;

    this.wss = new WebSocketServer({ host: '127.0.0.1', port: 0 });
    await new Promise<void>((resolve, reject) => {
      this.wss!.once('listening', () => resolve());
      this.wss!.once('error', reject);
    });
    const addr = this.wss.address();
    if (!addr || typeof addr === 'string') {
      throw new Error('Failed to bind VirtualCdpServer loopback port.');
    }
    this.port = addr.port;

    this.unsubscribeEvents = this.backend.onEvent((event) => {
      if (this.clients.size === 0) return;
      if (IGNORED_RELAY_EVENTS.has(event.method)) return;
      if (this.constraint && event.tabId !== this.constraint.singleTabId) return;
      const sessionIds = this.tabToSessions.get(event.tabId);
      if (!sessionIds || sessionIds.size === 0) return;
      if (event.method === 'Page.frameNavigated') {
        const frame = (event.params as { frame?: { parentId?: string; url?: string } } | undefined)?.frame;
        if (frame && !frame.parentId && frame.url) {
          const cached = this.tabInfoCache.get(event.tabId);
          if (cached) cached.url = frame.url;
        }
      }
      const targets = this.resolveEventTargetSessions(event.tabId, event.method, sessionIds);
      for (const sessionId of targets) {
        this.broadcast({
          sessionId,
          method: event.method,
          params: event.params ?? {},
        });
      }
    });

    this.unsubscribeTabClosed = this.backend.onTabClosed?.((tabId) => {
      if (this.constraint && tabId !== this.constraint.singleTabId) return;
      this.notifyTabClosed(tabId);
    });

    this.wss.on('connection', (ws: WebSocket, req: IncomingMessage) => {
      if (!this.isAuthorized(req)) {
        ws.close(1008, 'Unauthorized');
        return;
      }
      this.clients.add(ws);
      ws.on('message', (raw) => {
        void this.handleClientMessage(ws, String(raw));
      });
      ws.on('close', () => {
        this.clients.delete(ws);
        if (this.clients.size === 0) {
          void this.disableDanglingTabFeatures();
        }
      });
    });

    return this.wsEndpoint;
  }

  async close(): Promise<void> {
    this.unsubscribeEvents?.();
    this.unsubscribeEvents = undefined;
    this.unsubscribeTabClosed?.();
    this.unsubscribeTabClosed = undefined;
    for (const ws of this.clients) {
      ws.close();
    }
    this.clients.clear();
    await this.disableDanglingTabFeatures();
    if (this.wss) {
      const server = this.wss;
      this.wss = null;
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
    this.port = 0;
  }

  /** Notify connected Playwright clients when a tab closes out-of-band. */
  notifyTabClosed(tabId: string): void {
    const sessionIds = this.tabToSessions.get(tabId);
    const targetId = this.tabToTarget.get(tabId);
    this.tabToSessions.delete(tabId);
    this.primarySessionByTab.delete(tabId);
    this.screencastSessionsByTab.delete(tabId);
    this.fetchSessionsByTab.delete(tabId);
    this.tabToTarget.delete(tabId);
    if (targetId) this.targetToTab.delete(targetId);
    this.tabInfoCache.delete(tabId);
    if (!sessionIds || sessionIds.size === 0) return;
    const resolvedTargetId = targetId ?? `page-${tabId}`;
    for (const sessionId of sessionIds) {
      this.sessionToTab.delete(sessionId);
      this.secondaryDomainsBySession.delete(sessionId);
      this.broadcast({
        method: 'Target.detachedFromTarget',
        params: { sessionId, targetId: resolvedTargetId },
      });
    }
    this.broadcast({
      method: 'Target.targetDestroyed',
      params: { targetId: resolvedTargetId },
    });
  }

  private isAuthorized(req: IncomingMessage): boolean {
    try {
      const parsed = new URL(req.url ?? '/', 'http://127.0.0.1');
      if (parsed.pathname !== '/cdp') return false;
      const provided = parsed.searchParams.get('token') ?? '';
      return provided.length > 0 && tokensEqual(provided, this.token);
    } catch {
      return false;
    }
  }

  private async handleClientMessage(ws: WebSocket, raw: string): Promise<void> {
    let msg: CdpRpcMessage;
    try {
      msg = JSON.parse(raw) as CdpRpcMessage;
    } catch {
      return;
    }
    const { id, method, params = {}, sessionId } = msg;
    if (typeof id !== 'number' || !method) return;

    try {
      const result = sessionId && !this.browserSessions.has(sessionId)
        ? await this.handleSessionCommand(sessionId, method, params)
        : await this.handleBrowserCommand(ws, method, params);
      this.send(ws, { id, ...(sessionId ? { sessionId } : {}), result });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.send(ws, {
        id,
        ...(sessionId ? { sessionId } : {}),
        error: { code: -32000, message },
      });
    }
  }

  private async handleBrowserCommand(
    ws: WebSocket,
    method: string,
    params: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    switch (method) {
      case 'Browser.getVersion': {
        const ver = await this.backend.getVersion?.().catch(() => undefined);
        return {
          protocolVersion: '1.3',
          product: ver?.product || 'Chrome/130.0.0.0',
          revision: ver?.revision || 'xopc-cdp-relay',
          userAgent: ver?.userAgent || 'Mozilla/5.0 Chrome/130.0.0.0',
          jsVersion: '',
        };
      }

      case 'Browser.getWindowForTarget':
        return { windowId: 1, bounds: { left: 0, top: 0, width: 1280, height: 800, windowState: 'normal' } };

      case 'Target.getBrowserContexts':
        return { browserContextIds: [] };

      case 'Target.setDiscoverTargets':
        return {};

      case 'Target.setAutoAttach': {
        const tabs = await this.listAutoAttachTabs();
        for (const tab of tabs) {
          await this.ensureSessionAndAttach(ws, tab);
        }
        return {};
      }

      case 'Target.getTargets': {
        const tabs = await this.listAutoAttachTabs();
        const infos = await Promise.all(tabs.map((tab) => this.buildTargetInfo(tab)));
        return { targetInfos: infos };
      }

      case 'Target.getTargetInfo': {
        const targetId = typeof params.targetId === 'string' ? params.targetId : undefined;
        const tabs = await this.listAllowedTabs();
        const resolvedTabId = targetId ? this.targetToTab.get(targetId) : undefined;
        const match = resolvedTabId
          ? tabs.find((tab) => tab.tabId === resolvedTabId)
          : tabs[0];
        if (!match) {
          return {
            targetInfo: {
              targetId: 'browser',
              type: 'browser',
              title: '',
              url: '',
              attached: true,
              canAccessOpener: false,
            },
          };
        }
        return { targetInfo: await this.buildTargetInfo(match) };
      }

      case 'Target.attachToBrowserTarget': {
        const sessionId = `browser-sess-${this.nextSessionSeq++}`;
        this.browserSessions.add(sessionId);
        return { sessionId };
      }

      case 'Target.attachToTarget': {
        const targetId = String(params.targetId ?? '');
        const tabs = await this.listAllowedTabs();
        const resolvedTabId = this.targetToTab.get(targetId);
        const match = tabs.find((tab) => tab.tabId === resolvedTabId || this.tabToTarget.get(tab.tabId) === targetId);
        if (!match) throw new Error(`Target not found: ${targetId}`);
        // Allocate a distinct secondary sessionId without emitting Target.attachedToTarget
        // (Playwright's CRBrowser._onAttachedToTarget asserts no duplicate page targetId).
        const sessionId = this.attachSecondarySession(match);
        return { sessionId };
      }

      case 'Target.createTarget': {
        if (this.constraint) {
          throw new Error('Cannot create new tabs while attached to a single user tab.');
        }
        const url = typeof params.url === 'string' ? params.url : undefined;
        const tab = await this.backend.createTab(url);
        await this.ensureSessionAndAttach(ws, tab);
        return { targetId: await this.resolveTargetId(tab.tabId) };
      }

      case 'Target.activateTarget': {
        const targetId = String(params.targetId ?? '');
        const tabId = this.targetToTab.get(targetId) ?? tabIdFromTarget(targetId);
        if (this.constraint && tabId !== this.constraint.singleTabId) {
          throw new Error('Cannot switch tabs outside attached tab.');
        }
        await this.backend.activateTab(tabId);
        return {};
      }

      case 'Target.closeTarget': {
        if (this.constraint) {
          throw new Error('Cannot close an attached user tab.');
        }
        const targetId = String(params.targetId ?? '');
        const tabId = this.targetToTab.get(targetId) ?? tabIdFromTarget(targetId);
        await this.backend.closeTab(tabId);
        this.notifyTabClosed(tabId);
        return { success: true };
      }

      case 'Target.detachFromTarget': {
        const targetSessionId = typeof params.sessionId === 'string' ? params.sessionId : undefined;
        if (targetSessionId) {
          if (this.browserSessions.delete(targetSessionId)) {
            return {};
          }
          const tabId = this.sessionToTab.get(targetSessionId);
          this.sessionToTab.delete(targetSessionId);
          this.secondaryDomainsBySession.delete(targetSessionId);
          if (tabId) {
            const screencastSet = this.screencastSessionsByTab.get(tabId);
            if (screencastSet?.delete(targetSessionId) && screencastSet.size === 0) {
              this.screencastSessionsByTab.delete(tabId);
              void this.backend.sendCommand(tabId, 'Page.stopScreencast', {}).catch(() => {});
            }
            const fetchSet = this.fetchSessionsByTab.get(tabId);
            if (fetchSet?.delete(targetSessionId) && fetchSet.size === 0) {
              this.fetchSessionsByTab.delete(tabId);
              void this.backend.sendCommand(tabId, 'Fetch.disable', {}).catch(() => {});
            }
            const sessions = this.tabToSessions.get(tabId);
            sessions?.delete(targetSessionId);
            if (sessions && sessions.size === 0) {
              this.tabToSessions.delete(tabId);
            }
            if (this.primarySessionByTab.get(tabId) === targetSessionId) {
              this.primarySessionByTab.delete(tabId);
              const targetId = this.tabToTarget.get(tabId) ?? `page-${tabId}`;
              this.send(ws, {
                method: 'Target.detachedFromTarget',
                params: { sessionId: targetSessionId, targetId },
              });
            }
          }
        }
        return {};
      }
      case 'Browser.setDownloadBehavior':
      case 'Emulation.setFocusEmulationEnabled':
        return {};

      default:
        return {};
    }
  }

  private async handleSessionCommand(
    sessionId: string,
    method: string,
    params: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    const tabId = this.sessionToTab.get(sessionId);
    if (!tabId) throw new Error(`Unknown CDP sessionId: ${sessionId}`);

    if (this.constraint) {
      if (this.constraint.readOnly && READ_ONLY_BLOCKED_PREFIXES.some((prefix) => method.startsWith(prefix))) {
        throw new Error(`CDP command "${method}" is blocked on read-only attached tab.`);
      }
      if (method === 'Page.navigate' && this.constraint.allowedOrigin) {
        const navUrl = typeof params.url === 'string' ? params.url : '';
        if (navUrl && safeOrigin(navUrl) !== this.constraint.allowedOrigin) {
          throw new Error(`Navigation to "${navUrl}" is outside attached tab origin ${this.constraint.allowedOrigin}.`);
        }
      }
      if (method === 'Page.navigateToHistoryEntry' && this.constraint.allowedOrigin) {
        throw new Error(`History navigation is blocked on origin-pinned attached tab (${this.constraint.allowedOrigin}).`);
      }
    }

    // Browser-domain methods sent by Playwright on a page sessionId are unsupported by
    // tab-scoped debuggers (webContents.debugger / chrome.debugger); answer them directly.
    if (method === 'Browser.getWindowForTarget') {
      return { windowId: 1, bounds: { left: 0, top: 0, width: 1280, height: 800, windowState: 'normal' } };
    }
    if (method === 'Browser.setDownloadBehavior') {
      return {};
    }

    // Never forward page-level Target.setAutoAttach (which Playwright sends with
    // waitForDebuggerOnStart: true) to a tab-scoped debugger that does not multiplex
    // child CDP sessionIds; doing so freezes every Web Worker, Service Worker, and
    // cross-origin iframe waiting for Runtime.runIfWaitingForDebugger.
    if (method === 'Target.setAutoAttach') {
      return {};
    }

    this.trackSessionSubscription(tabId, sessionId, method);
    return this.backend.sendCommand(tabId, method, params);
  }

  private trackSessionSubscription(tabId: string, sessionId: string, method: string): void {
    if (method === 'Page.startScreencast') {
      let set = this.screencastSessionsByTab.get(tabId);
      if (!set) {
        set = new Set<string>();
        this.screencastSessionsByTab.set(tabId, set);
      }
      set.add(sessionId);
    } else if (method === 'Page.stopScreencast') {
      const set = this.screencastSessionsByTab.get(tabId);
      if (set) {
        set.delete(sessionId);
        if (set.size === 0) this.screencastSessionsByTab.delete(tabId);
      }
    } else if (method === 'Fetch.enable') {
      let set = this.fetchSessionsByTab.get(tabId);
      if (!set) {
        set = new Set<string>();
        this.fetchSessionsByTab.set(tabId, set);
      }
      set.add(sessionId);
    } else if (method === 'Fetch.disable') {
      const set = this.fetchSessionsByTab.get(tabId);
      if (set) {
        set.delete(sessionId);
        if (set.size === 0) this.fetchSessionsByTab.delete(tabId);
      }
    }

    if (this.primarySessionByTab.get(tabId) !== sessionId) {
      const dot = method.indexOf('.');
      if (dot > 0) {
        const domain = method.slice(0, dot);
        const op = method.slice(dot + 1);
        if (op === 'enable') {
          let domains = this.secondaryDomainsBySession.get(sessionId);
          if (!domains) {
            domains = new Set<string>();
            this.secondaryDomainsBySession.set(sessionId, domains);
          }
          domains.add(domain);
        } else if (op === 'disable') {
          this.secondaryDomainsBySession.get(sessionId)?.delete(domain);
        }
      }
    }
  }

  private resolveEventTargetSessions(tabId: string, method: string, allSessions: Set<string>): Iterable<string> {
    if (method === 'Page.screencastFrame') {
      const screencastSessions = this.screencastSessionsByTab.get(tabId);
      return screencastSessions && screencastSessions.size > 0 ? screencastSessions : allSessions;
    }
    if (method === 'Fetch.requestPaused' || method === 'Fetch.authRequired') {
      const fetchSessions = this.fetchSessionsByTab.get(tabId);
      if (fetchSessions && fetchSessions.size > 0) return fetchSessions;
      const primary = this.primarySessionByTab.get(tabId);
      return primary ? [primary] : allSessions;
    }
    if (allSessions.size === 1) return allSessions;
    const primary = this.primarySessionByTab.get(tabId);
    const dot = method.indexOf('.');
    const domain = dot > 0 ? method.slice(0, dot) : '';
    const targets: string[] = [];
    for (const sid of allSessions) {
      if (sid === primary) {
        targets.push(sid);
      } else if (domain && this.secondaryDomainsBySession.get(sid)?.has(domain)) {
        targets.push(sid);
      }
    }
    return targets;
  }

  private async disableDanglingTabFeatures(): Promise<void> {
    const fetchTabs = [...this.fetchSessionsByTab.keys()];
    this.fetchSessionsByTab.clear();
    const screencastTabs = [...this.screencastSessionsByTab.keys()];
    this.screencastSessionsByTab.clear();
    await Promise.all([
      ...fetchTabs.map((tabId) => this.backend.sendCommand(tabId, 'Fetch.disable', {}).catch(() => {})),
      ...screencastTabs.map((tabId) => this.backend.sendCommand(tabId, 'Page.stopScreencast', {}).catch(() => {})),
    ]);
  }

  private async listAllowedTabs(): Promise<CdpRelayTabInfo[]> {
    const tabs = await this.backend.listTabs();
    const filtered = this.constraint
      ? tabs.filter((tab) => tab.tabId === this.constraint!.singleTabId)
      : tabs;
    for (const tab of filtered) {
      this.tabInfoCache.set(tab.tabId, tab);
    }
    return filtered;
  }

  private async listAutoAttachTabs(): Promise<CdpRelayTabInfo[]> {
    const tabs = await this.listAllowedTabs();
    if (!this.options?.attachOnlyActiveTab || this.constraint || tabs.length <= 1) {
      return tabs;
    }
    const alreadyAttached = tabs.filter((tab) => this.tabToSessions.has(tab.tabId));
    if (alreadyAttached.length > 0) {
      return alreadyAttached;
    }
    const preferred = tabs.find((tab) => tab.active) ?? tabs[0];
    return preferred ? [preferred] : [];
  }

  private async resolveTargetId(tabId: string): Promise<string> {
    const existing = this.tabToTarget.get(tabId);
    if (existing) return existing;
    try {
      const tree = await this.backend.sendCommand(tabId, 'Page.getFrameTree', {}) as {
        frameTree?: { frame?: { id?: string } };
      };
      const frameId = tree?.frameTree?.frame?.id;
      if (frameId) {
        this.tabToTarget.set(tabId, frameId);
        this.targetToTab.set(frameId, tabId);
        return frameId;
      }
    } catch {
      // Fallback to synthetic target id if Page.getFrameTree is temporarily unavailable.
    }
    const fallback = `page-${tabId}`;
    this.tabToTarget.set(tabId, fallback);
    this.targetToTab.set(fallback, tabId);
    return fallback;
  }

  private attachSecondarySession(tab: CdpRelayTabInfo): string {
    this.tabInfoCache.set(tab.tabId, tab);
    let sessions = this.tabToSessions.get(tab.tabId);
    if (!sessions) {
      sessions = new Set<string>();
      this.tabToSessions.set(tab.tabId, sessions);
    }
    const sessionId = `sess-${tab.tabId}-${this.nextSessionSeq++}`;
    sessions.add(sessionId);
    this.sessionToTab.set(sessionId, tab.tabId);
    return sessionId;
  }

  private async ensureSessionAndAttach(ws: WebSocket, tab: CdpRelayTabInfo): Promise<string> {
    this.tabInfoCache.set(tab.tabId, tab);
    // Resolve target info (which may trigger debugger attach/CDP events) BEFORE registering
    // the sessionId in tabToSessions so no session-scoped events broadcast prior to Target.attachedToTarget.
    const targetInfo = await this.buildTargetInfo(tab);
    let sessions = this.tabToSessions.get(tab.tabId);
    if (!sessions) {
      sessions = new Set<string>();
      this.tabToSessions.set(tab.tabId, sessions);
    }
    let sessionId = this.primarySessionByTab.get(tab.tabId);
    if (!sessionId) {
      sessionId = `sess-${tab.tabId}-${this.nextSessionSeq++}`;
      this.primarySessionByTab.set(tab.tabId, sessionId);
      sessions.add(sessionId);
      this.sessionToTab.set(sessionId, tab.tabId);
    }
    this.send(ws, {
      method: 'Target.attachedToTarget',
      params: {
        sessionId,
        targetInfo,
        waitingForDebugger: false,
      },
    });
    return sessionId;
  }

  private async buildTargetInfo(tab: CdpRelayTabInfo): Promise<Record<string, unknown>> {
    const targetId = await this.resolveTargetId(tab.tabId);
    return {
      targetId,
      type: 'page',
      title: tab.title,
      url: tab.url,
      attached: true,
      canAccessOpener: false,
      browserContextId: 'default',
    };
  }

  private send(ws: WebSocket, payload: Record<string, unknown>): void {
    if (ws.readyState === ws.OPEN) {
      ws.send(JSON.stringify(payload));
    }
  }

  private broadcast(payload: Record<string, unknown>): void {
    const serialized = JSON.stringify(payload);
    for (const ws of this.clients) {
      if (ws.readyState === ws.OPEN) {
        ws.send(serialized);
      }
    }
  }
}

function tabIdFromTarget(targetId: string): string {
  return targetId.startsWith('page-') ? targetId.slice(5) : targetId;
}
