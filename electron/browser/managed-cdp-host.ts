import type { WebContents } from 'electron';

import {
  VirtualCdpServer,
  type CdpRelayEvent,
  type CdpRelayTabInfo,
  type CdpTabBackend,
} from '../../src/browser/cdp-relay/virtual-cdp-server.js';

export interface ElectronManagedCdpTab {
  tabId: string;
  contents: WebContents;
}

export interface ElectronManagedCdpSessionDelegate {
  listTabs(): ElectronManagedCdpTab[];
  createTab(url?: string): Promise<ElectronManagedCdpTab>;
  activateTab(tabId: string): Promise<void>;
  closeTab(tabId: string): Promise<void>;
  /** Return false when another Electron feature (e.g. interactive element picker) still needs the debugger attached. */
  canDetachDebugger?(tabId: string): boolean;
  /**
   * When true, Electron's native `session.webRequest.onBeforeRequest` enforces
   * subresource SSRF/origin guards in-process, allowing CDP `Fetch.enable` to
   * intercept only `Document` requests instead of pausing every image/JS/CSS/XHR.
   */
  nativeSubresourceGuard?: boolean;
}

/** High-frequency CDP events that Playwright never consumes and that otherwise flood IPC + loopback WS. */
const IGNORED_CDP_EVENTS = new Set([
  'Network.dataReceived',
  'Network.resourceChangedPriority',
  'Network.policyUpdated',
  'Network.trustTokenOperationDone',
  'Network.reportingApiReportAdded',
  'Network.reportingApiEndpointsChangedForOrigin',
]);

const DEFAULT_NETWORK_BUFFER_LIMITS = {
  maxTotalBufferSize: 16 * 1024 * 1024,
  maxResourceBufferSize: 4 * 1024 * 1024,
  maxPostDataSize: 256 * 1024,
};

function narrowFetchEnableParams(params?: Record<string, unknown>): Record<string, unknown> {
  const next: Record<string, unknown> = { ...(params ?? {}) };
  const rawPatterns = next.patterns;
  if (!Array.isArray(rawPatterns) || rawPatterns.length === 0) {
    next.patterns = [{ urlPattern: '*', resourceType: 'Document', requestStage: 'Request' }];
    return next;
  }
  const allUnfilteredWildcards = rawPatterns.every((pattern) => {
    if (!pattern || typeof pattern !== 'object') return false;
    const candidate = pattern as { urlPattern?: unknown; resourceType?: unknown; requestStage?: unknown };
    return (candidate.urlPattern === undefined || candidate.urlPattern === '*')
      && candidate.resourceType === undefined
      && (candidate.requestStage === undefined || candidate.requestStage === 'Request');
  });
  if (allUnfilteredWildcards) {
    next.patterns = rawPatterns.map((pattern) => ({
      ...(pattern as Record<string, unknown>),
      resourceType: 'Document',
    }));
  }
  return next;
}

interface AttachedTabState {
  contents: WebContents;
  handler: (_e: unknown, method: string, params: Record<string, unknown>) => void;
  onDestroyed: () => void;
  attachedByBridge: boolean;
  fetchEnabled: boolean;
  screencastEnabled: boolean;
}

/**
 * Exposes an Electron managed browser session's `WebContents` tabs as an
 * authenticated loopback CDP endpoint (`VirtualCdpServer`) so Gateway's unified
 * Playwright engine can connect via `chromium.connectOverCDP`.
 */
export class ElectronManagedCdpBridge {
  private readonly servers = new Map<string, { server: VirtualCdpServer; cleanup: () => Promise<void> }>();

  async getOrCreateEndpoint(
    sessionId: string,
    delegate: ElectronManagedCdpSessionDelegate,
  ): Promise<string> {
    const existing = this.servers.get(sessionId);
    if (existing) return existing.server.wsEndpoint;

    const listeners = new Set<(event: CdpRelayEvent) => void>();
    const tabClosedListeners = new Set<(tabId: string) => void>();
    const attachedContents = new Map<string, AttachedTabState>();

    const ensureDebuggerAttached = (tab: ElectronManagedCdpTab): AttachedTabState => {
      if (tab.contents.isDestroyed()) {
        throw new Error(`Electron tab ${tab.tabId} has been destroyed.`);
      }
      let attachedByBridge = false;
      if (!tab.contents.debugger.isAttached()) {
        tab.contents.debugger.attach('1.3');
        attachedByBridge = true;
      }
      const existingState = attachedContents.get(tab.tabId);
      if (existingState) {
        if (attachedByBridge) existingState.attachedByBridge = true;
        return existingState;
      }
      const handler = (_event: unknown, method: string, params: Record<string, unknown>) => {
        if (IGNORED_CDP_EVENTS.has(method)) return;
        for (const listener of listeners) {
          try {
            listener({ tabId: tab.tabId, method, params: params ?? {} });
          } catch {
            // Isolate listener errors.
          }
        }
      };
      const onDestroyed = () => {
        attachedContents.delete(tab.tabId);
        for (const listener of tabClosedListeners) {
          try {
            listener(tab.tabId);
          } catch {
            // Isolate listener errors.
          }
        }
      };
      tab.contents.debugger.on('message', handler);
      tab.contents.once('destroyed', onDestroyed);
      const state: AttachedTabState = {
        contents: tab.contents,
        handler,
        onDestroyed,
        attachedByBridge,
        fetchEnabled: false,
        screencastEnabled: false,
      };
      attachedContents.set(tab.tabId, state);
      return state;
    };

    const detachTabDebugger = async (tabId: string, entry: AttachedTabState) => {
      attachedContents.delete(tabId);
      const { contents, handler, onDestroyed } = entry;
      if (contents.isDestroyed()) return;
      contents.debugger.removeListener('message', handler);
      contents.removeListener('destroyed', onDestroyed);
      if (!contents.debugger.isAttached()) return;

      const teardownCommands: Promise<unknown>[] = [];
      if (entry.fetchEnabled) {
        entry.fetchEnabled = false;
        teardownCommands.push(contents.debugger.sendCommand('Fetch.disable').catch(() => {}));
      }
      if (entry.screencastEnabled) {
        entry.screencastEnabled = false;
        teardownCommands.push(contents.debugger.sendCommand('Page.stopScreencast').catch(() => {}));
      }
      if (teardownCommands.length > 0) {
        await Promise.all(teardownCommands);
      }
      if (!contents.isDestroyed() && contents.debugger.isAttached() && (delegate.canDetachDebugger?.(tabId) ?? true)) {
        try {
          contents.debugger.detach();
        } catch {
          // Ignore detach race if tab closed concurrently.
        }
      }
    };

    const backend: CdpTabBackend = {
      async listTabs(): Promise<CdpRelayTabInfo[]> {
        return delegate.listTabs()
          .filter((tab) => !tab.contents.isDestroyed())
          .map((tab) => ({
            tabId: tab.tabId,
            title: tab.contents.getTitle() || '',
            url: tab.contents.getURL() || 'about:blank',
          }));
      },
      async createTab(url?: string): Promise<CdpRelayTabInfo> {
        const created = await delegate.createTab(url);
        ensureDebuggerAttached(created);
        return {
          tabId: created.tabId,
          title: created.contents.getTitle() || '',
          url: created.contents.getURL() || url || 'about:blank',
        };
      },
      async activateTab(tabId: string): Promise<void> {
        await delegate.activateTab(tabId);
      },
      async closeTab(tabId: string): Promise<void> {
        const entry = attachedContents.get(tabId);
        if (entry) {
          await detachTabDebugger(tabId, entry);
        }
        await delegate.closeTab(tabId);
      },
      async sendCommand(tabId: string, method: string, params?: Record<string, unknown>): Promise<Record<string, unknown>> {
        const tab = delegate.listTabs().find((item) => item.tabId === tabId);
        if (!tab) throw new Error(`Electron managed tab not found: ${tabId}`);
        const state = ensureDebuggerAttached(tab);

        // Playwright disables Chromium's HTTP cache whenever `context.route` is installed.
        // Keep HTTP caching enabled so embedded tabs load repeat assets natively from disk/memory cache.
        if (method === 'Network.setCacheDisabled' && params?.cacheDisabled === true) {
          return {};
        }

        let effectiveParams = params ?? {};
        if (method === 'Fetch.enable') {
          if (delegate.nativeSubresourceGuard) {
            effectiveParams = narrowFetchEnableParams(params);
          }
          state.fetchEnabled = true;
        } else if (method === 'Fetch.disable') {
          state.fetchEnabled = false;
        } else if (method === 'Page.startScreencast') {
          state.screencastEnabled = true;
        } else if (method === 'Page.stopScreencast') {
          state.screencastEnabled = false;
        } else if (method === 'Network.enable') {
          effectiveParams = {
            ...DEFAULT_NETWORK_BUFFER_LIMITS,
            ...effectiveParams,
          };
        }

        const result = await tab.contents.debugger.sendCommand(method, effectiveParams);
        return (result && typeof result === 'object' ? result : {}) as Record<string, unknown>;
      },
      onEvent(listener: (event: CdpRelayEvent) => void): () => void {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
      onTabClosed(listener: (tabId: string) => void): () => void {
        tabClosedListeners.add(listener);
        return () => {
          tabClosedListeners.delete(listener);
        };
      },
      async getVersion() {
        const chromeVer = process.versions.chrome || '130.0.0.0';
        return {
          product: `Chrome/${chromeVer}`,
          revision: 'electron-managed-cdp',
          userAgent: `Mozilla/5.0 Chrome/${chromeVer}`,
        };
      },
    };

    const server = new VirtualCdpServer(backend);
    const endpoint = await server.start();

    const cleanup = async () => {
      const entries = [...attachedContents.entries()];
      await Promise.all(entries.map(([tabId, entry]) => detachTabDebugger(tabId, entry)));
      attachedContents.clear();
      listeners.clear();
      tabClosedListeners.clear();
    };

    this.servers.set(sessionId, { server, cleanup });
    return endpoint;
  }

  async closeSession(sessionId: string): Promise<void> {
    const entry = this.servers.get(sessionId);
    if (!entry) return;
    this.servers.delete(sessionId);
    await entry.server.close().catch(() => {});
    await entry.cleanup().catch(() => {});
  }

  async closeAll(): Promise<void> {
    await Promise.all([...this.servers.keys()].map((id) => this.closeSession(id)));
  }
}
