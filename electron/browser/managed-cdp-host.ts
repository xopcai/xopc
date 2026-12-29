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

const SCREENSHOT_PROBE_OFFSETS_MS = [250, 750, 1750, 3750] as const;
const SCREENSHOT_TIMEOUT_MS = 8_000;
const SCREENSHOT_FRAME_PROBE_PARAMS = { format: 'jpeg', quality: 1 };

export interface ElectronScreenshotCaptureOptions {
  probeOffsetsMs?: readonly number[];
  timeoutMs?: number;
}

/**
 * Guard Electron `Page.captureScreenshot` against indefinite hangs on hidden or
 * un-drawn `WebContents` by scheduling low-quality frame probes + `invalidate()`
 * wake-ups, with an optional `contents.capturePage()` fallback for unclipped captures.
 */
export async function captureElectronScreenshotWithProbes(
  contents: WebContents,
  params: Record<string, unknown>,
  options: ElectronScreenshotCaptureOptions = {},
): Promise<Record<string, unknown>> {
  const probeOffsetsMs = options.probeOffsetsMs ?? SCREENSHOT_PROBE_OFFSETS_MS;
  const timeoutMs = options.timeoutMs ?? SCREENSHOT_TIMEOUT_MS;
  const clipped = Boolean(params.clip || params.captureBeyondViewport);

  const primary = await new Promise<Record<string, unknown> | null>((resolve, reject) => {
    let settled = false;
    const probeTimers: ReturnType<typeof setTimeout>[] = [];
    const finish = (cb: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(deadline);
      for (const timer of probeTimers) clearTimeout(timer);
      probeTimers.length = 0;
      cb();
    };

    const deadline = setTimeout(() => finish(() => resolve(null)), timeoutMs);

    const canAccess = () => !contents.isDestroyed() && contents.debugger.isAttached();
    const invalidate = () => {
      try {
        (contents as unknown as { invalidate?: () => void }).invalidate?.();
      } catch {
        // Ignore invalidate errors on closing/destroyed WebContents.
      }
    };

    if (!clipped) {
      invalidate();
    }

    for (const offsetMs of probeOffsetsMs) {
      if (offsetMs >= timeoutMs) continue;
      probeTimers.push(setTimeout(() => {
        if (settled || !canAccess()) return;
        invalidate();
        if (!clipped) {
          void contents.debugger
            .sendCommand('Page.captureScreenshot', SCREENSHOT_FRAME_PROBE_PARAMS)
            .catch(() => {});
        }
      }, offsetMs));
    }

    contents.debugger.sendCommand('Page.captureScreenshot', params).then(
      (result) => {
        const record = result && typeof result === 'object' ? (result as Record<string, unknown>) : null;
        finish(() => resolve(record && typeof record.data === 'string' ? record : null));
      },
      (err) => {
        finish(() => reject(err instanceof Error ? err : new Error(String(err))));
      },
    );
  });

  if (primary) {
    return primary;
  }

  // Fallback to native Electron `capturePage()` for unclipped viewport captures if CDP stalled.
  if (!clipped && !contents.isDestroyed() && typeof contents.capturePage === 'function') {
    const img = await contents.capturePage().catch(() => null);
    if (img) {
      const format = params.format === 'jpeg' ? 'jpeg' : 'png';
      const quality = typeof params.quality === 'number' && Number.isFinite(params.quality)
        ? Math.max(1, Math.min(100, Math.round(params.quality)))
        : 80;
      const buf = format === 'jpeg' ? img.toJPEG(quality) : img.toPNG();
      if (buf && buf.byteLength > 0) {
        return { data: buf.toString('base64') };
      }
    }
  }

  throw new Error('Screenshot timed out — the Electron page did not draw a frame.');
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
      if (attachedByBridge) {
        // Keep hidden/background Electron tabs focused from the DOM perspective so popovers/menus work reliably.
        void tab.contents.debugger.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: true }).catch(() => {});
      }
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
        if (method === 'Page.getFrameTree' && !tab.contents.isDestroyed() && !tab.contents.getURL() && typeof tab.contents.loadURL === 'function') {
          await tab.contents.loadURL('about:blank').catch(() => {});
        }
        const state = ensureDebuggerAttached(tab);

        let effectiveParams = params ?? {};
        if (method === 'Fetch.enable') {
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

        if (method === 'Page.captureScreenshot') {
          return captureElectronScreenshotWithProbes(tab.contents, effectiveParams);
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
