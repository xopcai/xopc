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
}

/**
 * Exposes an Electron managed browser session's `WebContents` tabs as an
 * authenticated loopback CDP endpoint (`VirtualCdpServer`) so Gateway's unified
 * Playwright engine can connect via `chromium.connectOverCDP`.
 */
export class ElectronManagedCdpBridge {
  private readonly servers = new Map<string, { server: VirtualCdpServer; cleanup: () => void }>();

  async getOrCreateEndpoint(
    sessionId: string,
    delegate: ElectronManagedCdpSessionDelegate,
  ): Promise<string> {
    const existing = this.servers.get(sessionId);
    if (existing) return existing.server.wsEndpoint;

    const listeners = new Set<(event: CdpRelayEvent) => void>();
    const tabClosedListeners = new Set<(tabId: string) => void>();
    const attachedContents = new Map<string, {
      contents: WebContents;
      handler: (_e: unknown, method: string, params: Record<string, unknown>) => void;
      onDestroyed: () => void;
    }>();

    const ensureDebuggerAttached = (tab: ElectronManagedCdpTab) => {
      if (tab.contents.isDestroyed()) {
        throw new Error(`Electron tab ${tab.tabId} has been destroyed.`);
      }
      if (!tab.contents.debugger.isAttached()) {
        tab.contents.debugger.attach('1.3');
      }
      if (!attachedContents.has(tab.tabId)) {
        const handler = (_event: unknown, method: string, params: Record<string, unknown>) => {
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
        attachedContents.set(tab.tabId, { contents: tab.contents, handler, onDestroyed });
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
          if (!entry.contents.isDestroyed()) {
            entry.contents.debugger.removeListener('message', entry.handler);
            entry.contents.removeListener('destroyed', entry.onDestroyed);
          }
          attachedContents.delete(tabId);
        }
        await delegate.closeTab(tabId);
      },
      async sendCommand(tabId: string, method: string, params?: Record<string, unknown>): Promise<Record<string, unknown>> {
        const tab = delegate.listTabs().find((item) => item.tabId === tabId);
        if (!tab) throw new Error(`Electron managed tab not found: ${tabId}`);
        ensureDebuggerAttached(tab);
        const result = await tab.contents.debugger.sendCommand(method, params ?? {});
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

    const cleanup = () => {
      for (const { contents, handler, onDestroyed } of attachedContents.values()) {
        if (!contents.isDestroyed()) {
          contents.debugger.removeListener('message', handler);
          contents.removeListener('destroyed', onDestroyed);
        }
      }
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
    entry.cleanup();
    await entry.server.close().catch(() => {});
  }

  async closeAll(): Promise<void> {
    await Promise.all([...this.servers.keys()].map((id) => this.closeSession(id)));
  }
}
