import { createServer, type Server } from 'node:http';
import { chromium, type Browser, type CDPSession, type Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { VirtualCdpServer, type CdpRelayEvent, type CdpTabBackend } from '../virtual-cdp-server.js';

let httpServer: Server;
let baseUrl = '';
let hostBrowser: Browser | null = null;

beforeAll(async () => {
  httpServer = createServer((req, res) => {
    if (req.url === '/other') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end('<!doctype html><html><head><title>Other Page</title></head><body><h1>Other</h1></body></html>');
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(`<!doctype html><html><head><title>Relay Fixture</title></head><body>
      <h1>Relay Ready</h1>
      <label for="msg">Message</label>
      <input id="msg" type="text" />
      <button id="go" type="button">Apply</button>
      <div id="out">none</div>
      <script>
        document.getElementById('go').addEventListener('click', () => {
          document.getElementById('out').textContent = 'applied:' + document.getElementById('msg').value;
        });
      </script>
    </body></html>`);
  });
  await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', () => resolve()));
  const addr = httpServer.address();
  if (!addr || typeof addr === 'string') throw new Error('Failed to start fixture HTTP server');
  baseUrl = `http://127.0.0.1:${addr.port}`;

  hostBrowser = await chromium.launch({ headless: true });
}, 30_000);

afterAll(async () => {
  await hostBrowser?.close().catch(() => {});
  await new Promise<void>((resolve) => httpServer?.close(() => resolve()));
});

/**
 * Simulates Electron `webContents.debugger` or Chrome Extension `chrome.debugger`
 * using a real Chromium page's tab-scoped CDP session.
 */
async function createTabScopedBackend() {
  if (!hostBrowser) throw new Error('Host browser missing');
  const hostContext = await hostBrowser.newContext({ viewport: { width: 1280, height: 800 } });
  const tabs = new Map<string, { page: Page; cdp: CDPSession }>();
  const listeners = new Set<(event: CdpRelayEvent) => void>();
  const tabClosedListeners = new Set<(tabId: string) => void>();
  let nextId = 1;

  const attachTab = async (url?: string): Promise<string> => {
    const tabId = String(nextId++);
    const page = await hostContext.newPage();
    const cdp = await hostContext.newCDPSession(page);
    // Playwright client CDPSession emits all raw CDP events on `_channel`'s `'event'` stream.
    (cdp as unknown as { _channel: { on: (ev: string, fn: (e: { method: string; params?: Record<string, unknown> }) => void) => void } })
      ._channel.on('event', ({ method, params }) => {
        for (const listener of listeners) {
          listener({ tabId, method, params: params ?? {} });
        }
      });
    if (url) await page.goto(url, { waitUntil: 'domcontentloaded' });
    tabs.set(tabId, { page, cdp });
    return tabId;
  };

  const firstTabId = await attachTab(`${baseUrl}/`);

  const backend: CdpTabBackend = {
    async listTabs() {
      const out = [];
      for (const [tabId, { page }] of tabs.entries()) {
        if (page.isClosed()) continue;
        out.push({ tabId, url: page.url(), title: await page.title().catch(() => '') });
      }
      return out;
    },
    async createTab(url) {
      const tabId = await attachTab(url && url !== 'about:blank' ? url : undefined);
      const { page } = tabs.get(tabId)!;
      return { tabId, url: page.url(), title: await page.title().catch(() => '') };
    },
    async activateTab(tabId) {
      const entry = tabs.get(tabId);
      if (entry) await entry.page.bringToFront();
    },
    async closeTab(tabId) {
      const entry = tabs.get(tabId);
      if (entry) {
        await entry.page.close();
        tabs.delete(tabId);
      }
    },
    async sendCommand(tabId, method, params) {
      const entry = tabs.get(tabId);
      if (!entry) throw new Error(`Tab not found: ${tabId}`);
      const res = await entry.cdp.send(method as never, params as never);
      return (res as Record<string, unknown>) ?? {};
    },
    onEvent(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    onTabClosed(listener) {
      tabClosedListeners.add(listener);
      return () => { tabClosedListeners.delete(listener); };
    },
  };

  return {
    firstTabId,
    backend,
    emitTabClosed: (tabId: string) => {
      for (const listener of tabClosedListeners) listener(tabId);
    },
    cleanup: async () => {
      for (const { cdp } of tabs.values()) {
        await cdp.detach().catch(() => {});
      }
      await hostContext.close();
    },
  };
}

describe('VirtualCdpServer (Playwright connectOverCDP over tab-scoped CDP)', () => {
  it('connects playwright-core connectOverCDP to a tab-scoped backend and runs full Playwright commands', async () => {
    const fixture = await createTabScopedBackend();
    const relay = new VirtualCdpServer(fixture.backend);
    let clientBrowser: Browser | null = null;
    try {
      const wsUrl = await relay.start();
      clientBrowser = await chromium.connectOverCDP(wsUrl);
      const context = clientBrowser.contexts()[0];
      expect(context).toBeTruthy();
      const page = context!.pages()[0];
      expect(page).toBeTruthy();

      expect(await page!.title()).toBe('Relay Fixture');
      const snap = await page!.locator('body').ariaSnapshot();
      expect(snap).toContain('Relay Ready');

      await page!.getByLabel('Message').fill('hello-relay');
      await page!.getByRole('button', { name: 'Apply' }).click();
      expect(await page!.locator('#out').innerText()).toBe('applied:hello-relay');

      // Navigate to another route over the relay.
      await page!.goto(`${baseUrl}/other`, { waitUntil: 'domcontentloaded' });
      expect(await page!.title()).toBe('Other Page');
    } finally {
      await clientBrowser?.close().catch(() => {});
      await relay.close();
      await fixture.cleanup();
    }
  }, 30_000);

  it('enforces single-tab origin and read-only constraints in the CDP relay', async () => {
    const fixture = await createTabScopedBackend();
    const relay = new VirtualCdpServer(fixture.backend, {
      singleTabId: fixture.firstTabId,
      allowedOrigin: baseUrl,
      readOnly: true,
    });
    let clientBrowser: Browser | null = null;
    try {
      const wsUrl = await relay.start();
      clientBrowser = await chromium.connectOverCDP(wsUrl);
      const context = clientBrowser.contexts()[0]!;
      const page = context.pages()[0]!;

      // Reading works cleanly.
      expect(await page.locator('h1').innerText()).toBe('Relay Ready');

      // Creating a new tab is blocked by the relay.
      await expect(context.newPage()).rejects.toThrow(/single user tab/i);

      // Cross-origin navigation is blocked by the relay.
      await expect(page.goto('https://example.com')).rejects.toThrow(/outside attached tab origin/i);

      // Clicking (Input.*) is blocked on read-only attached tab.
      await expect(page.mouse.click(10, 10)).rejects.toThrow(/read-only/i);
      expect(await page.locator('#out').innerText()).toBe('none');
    } finally {
      await clientBrowser?.close().catch(() => {});
      await relay.close();
      await fixture.cleanup();
    }
  }, 30_000);

  it('propagates backend onTabClosed notifications to Playwright page close events', async () => {
    const fixture = await createTabScopedBackend();
    const relay = new VirtualCdpServer(fixture.backend);
    let clientBrowser: Browser | null = null;
    try {
      const wsUrl = await relay.start();
      clientBrowser = await chromium.connectOverCDP(wsUrl);
      const page = clientBrowser.contexts()[0]!.pages()[0]!;
      const closedPromise = new Promise<void>((resolve) => page.once('close', () => resolve()));

      fixture.emitTabClosed(fixture.firstTabId);
      await closedPromise;
      expect(page.isClosed()).toBe(true);
    } finally {
      await clientBrowser?.close().catch(() => {});
      await relay.close();
      await fixture.cleanup();
    }
  }, 30_000);

  it('isolates screencast frames to the subscribing secondary session and disables Fetch on abrupt disconnect', async () => {
    const WebSocket = (await import('ws')).default;
    const listeners = new Set<(event: CdpRelayEvent) => void>();
    const sentCommands: Array<{ tabId: string; method: string }> = [];
    const mockBackend: CdpTabBackend = {
      async listTabs() {
        return [{ tabId: 't1', title: 'Test', url: 'https://example.com/' }];
      },
      async createTab() {
        return { tabId: 't2', title: '', url: 'about:blank' };
      },
      async activateTab() {},
      async closeTab() {},
      async sendCommand(tabId, method) {
        sentCommands.push({ tabId, method });
        if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'f1' } } };
        return {};
      },
      onEvent(listener) {
        listeners.add(listener);
        return () => { listeners.delete(listener); };
      },
    };
    const relay = new VirtualCdpServer(mockBackend);
    const wsUrl = await relay.start();
    const ws = new WebSocket(wsUrl);
    await new Promise<void>((resolve, reject) => {
      ws.once('open', () => resolve());
      ws.once('error', reject);
    });
    const events: Array<{ sessionId?: string; method?: string; id?: number; result?: Record<string, unknown> }> = [];
    const sendRpc = (payload: Record<string, unknown>) => new Promise<Record<string, unknown>>((resolve) => {
      const id = payload.id as number;
      const onMsg = (raw: Buffer) => {
        const parsed = JSON.parse(String(raw)) as Record<string, unknown>;
        if (parsed.id === id) {
          ws.off('message', onMsg);
          resolve(parsed);
        }
      };
      ws.on('message', onMsg);
      ws.send(JSON.stringify(payload));
    });
    ws.on('message', (raw) => {
      const parsed = JSON.parse(String(raw)) as { sessionId?: string; method?: string };
      if (parsed.method) events.push(parsed);
    });

    try {
      await sendRpc({ id: 1, method: 'Target.setAutoAttach', params: { autoAttach: true } });
      const attached = events.find((e) => e.method === 'Target.attachedToTarget') as
        | { params?: { sessionId?: string; targetInfo?: { targetId?: string } } }
        | undefined;
      const primaryId = attached!.params!.sessionId!;
      const targetId = attached!.params!.targetInfo!.targetId!;

      const secReply = await sendRpc({ id: 2, method: 'Target.attachToTarget', params: { targetId, flatten: true } });
      const secondaryId = (secReply.result as { sessionId: string }).sessionId;

      await sendRpc({ id: 3, sessionId: primaryId, method: 'Fetch.enable', params: {} });
      await sendRpc({ id: 4, sessionId: secondaryId, method: 'Page.startScreencast', params: { format: 'jpeg' } });

      const before = events.length;
      for (const l of listeners) {
        l({ tabId: 't1', method: 'Page.screencastFrame', params: { data: 'abc', sessionId: 1 } });
        l({ tabId: 't1', method: 'Network.dataReceived', params: { requestId: 'r1' } });
        l({ tabId: 't1', method: 'Network.responseReceived', params: { requestId: 'r1' } });
      }
      await new Promise((r) => setTimeout(r, 30));

      const emitted = events.slice(before);
      expect(emitted.filter((e) => e.method === 'Page.screencastFrame').map((e) => e.sessionId)).toEqual([secondaryId]);
      expect(emitted.filter((e) => e.method === 'Network.dataReceived')).toHaveLength(0);
      expect(emitted.filter((e) => e.method === 'Network.responseReceived').map((e) => e.sessionId)).toEqual([primaryId]);

      ws.close();
      await new Promise((r) => setTimeout(r, 40));
      expect(sentCommands.some((c) => c.tabId === 't1' && c.method === 'Fetch.disable')).toBe(true);
      expect(sentCommands.some((c) => c.tabId === 't1' && c.method === 'Page.stopScreencast')).toBe(true);
    } finally {
      await relay.close();
    }
  });
});
