import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { chromium } from 'playwright-core';

import { createBrowserUseTool } from '../../agent/tools/browser/tool/browser-use-tool.js';
import { ConfigSchema, type Config } from '../../config/schema.js';
import { PlaywrightDriver } from '../drivers/playwright-driver.js';
import { formatBrowserObservation } from '../observation/format.js';
import { BrowserRuntime } from '../runtime/browser-runtime.js';
import { locateVisualTarget, parseVisualGrounderResponse, type VisualGrounderFn } from '../vision/visual-grounder.js';

function makeBrowserConfig(allowedPrivateHosts: string[]): Config['browser'] {
  const base = ConfigSchema.parse({}).browser;
  return {
    ...base,
    enabled: true,
    security: {
      ...base.security,
      allowedPrivateHosts,
      consequentialActions: 'ask',
    },
  };
}

describe('Visual Grounder coordinate parsing & custom HTTP endpoint routing', () => {
  it('parses JSON, normalized [0..1], [0..1000], raw pixels, UI-TARS box, and not-found responses', () => {
    const vp = { width: 1280, height: 720 };

    expect(parseVisualGrounderResponse('```json\n{"found":true,"x":500,"y":250,"confidence":0.94,"label":"June 15"}\n```', vp, 'normalized_1000')).toEqual({
      found: true,
      x: 640,
      y: 180,
      confidence: 0.94,
      label: 'June 15',
    });

    expect(parseVisualGrounderResponse('{"found":true,"x":0.25,"y":0.5}', vp, 'auto')).toEqual({
      found: true,
      x: 320,
      y: 360,
    });

    expect(parseVisualGrounderResponse('<|box_start|>(200,400),(400,600)<|box_end|>', vp, 'normalized_1000')).toEqual({
      found: true,
      x: 384,
      y: 360,
    });

    expect(parseVisualGrounderResponse("click(start_box='(500,500)')", vp, 'normalized_1000')).toEqual({
      found: true,
      x: 640,
      y: 360,
    });

    expect(parseVisualGrounderResponse('{"found":false,"reason":"Hidden behind modal"}', vp)).toEqual({
      found: false,
      reason: 'Hidden behind modal',
    });
  });

  it('routes to a configured custom HTTP visual grounder endpoint (e.g. local UI-TARS / OmniParser server)', async () => {
    const mockServer = http.createServer((req, res) => {
      let body = '';
      req.on('data', (c) => { body += c; });
      req.on('end', () => {
        const parsed = JSON.parse(body) as { target: string; viewport: { width: number; height: number } };
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ found: true, x: 250, y: 500, label: parsed.target }));
      });
    });
    await new Promise<void>((r) => mockServer.listen(0, '127.0.0.1', r));
    const endpoint = `http://127.0.0.1:${(mockServer.address() as AddressInfo).port}/ground`;

    try {
      const result = await locateVisualTarget({
        target: 'Zoom in icon',
        visual: { mimeType: 'image/jpeg', data: 'ZmFrZQ==', width: 1280, height: 720 },
        viewport: { width: 1280, height: 720 },
        grounderConfig: { endpoint, coordinateSpace: 'normalized_1000' },
      });
      expect(result).toEqual({
        found: true,
        x: 320,
        y: 360,
        label: 'Zoom in icon',
        modelUsed: endpoint,
      });
    } finally {
      await new Promise<void>((r) => mockServer.close(() => r()));
    }
  });
});

describe('Real-Chromium E2E: click_visual on unlabeled canvas + WebMCP discovery & policy-gated execution', () => {
  let server: http.Server;
  let baseUrl = '';
  let runtime: BrowserRuntime;
  let grounderSpy: ReturnType<typeof vi.fn<VisualGrounderFn>>;

  beforeAll(async () => {
    server = http.createServer((req, res) => {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      if (req.url === '/canvas') {
        res.end(`<!doctype html>
          <html>
            <head><title>Canvas Map</title></head>
            <body style="margin:0;padding:0">
              <canvas id="map" width="400" height="300" style="display:block;background:#eef"></canvas>
              <div id="status">No click yet</div>
              <script>
                const canvas = document.getElementById('map');
                const ctx = canvas.getContext('2d');
                ctx.fillStyle = '#dc2626';
                ctx.beginPath();
                ctx.arc(200, 150, 18, 0, Math.PI * 2);
                ctx.fill();
                canvas.addEventListener('click', (ev) => {
                  const r = canvas.getBoundingClientRect();
                  const x = Math.round(ev.clientX - r.left);
                  const y = Math.round(ev.clientY - r.top);
                  document.getElementById('status').textContent = 'Canvas clicked at (' + x + ',' + y + ')';
                });
              </script>
            </body>
          </html>`);
        return;
      }

      const parsedUrl = new URL(req.url ?? '/', 'http://127.0.0.1');
      if (parsedUrl.pathname === '/catalog-results') {
        res.end(`<!doctype html>
          <html>
            <head><title>Catalog Results</title></head>
            <body>
              <div id="filter-out">Filtered: q=${parsedUrl.searchParams.get('q') ?? ''}, cat=${parsedUrl.searchParams.get('category') ?? ''}</div>
            </body>
          </html>`);
        return;
      }

      res.end(`<!doctype html>
        <html>
          <head><title>WebMCP Store</title></head>
          <body>
            <h1>WebMCP Storefront</h1>
            <div id="order-status">No orders</div>
            <form toolname="filter_catalog" tooldescription="Filter catalog by query and category" method="get" action="/catalog-results">
              <input name="q" type="text" placeholder="Search query" required />
              <select name="category">
                <option value="all">All</option>
                <option value="books">Books</option>
                <option value="audio">Audio</option>
              </select>
              <button type="submit">Filter</button>
            </form>
            <script>
              const tools = [
                {
                  name: 'search_flights',
                  description: 'Search live nonstop flights',
                  inputSchema: { type: 'object', properties: { from: { type: 'string' }, to: { type: 'string' } } },
                  annotations: { readOnlyHint: true },
                  execute: async (args) => ({
                    route: args.from + '->' + args.to,
                    cheapest: 289,
                    access_token: 'wmcp-secret-token-999',
                  }),
                },
                {
                  name: 'place_order',
                  description: 'Charge card and place an order',
                  inputSchema: { type: 'object', properties: { sku: { type: 'string' } } },
                  annotations: { consequentialHint: true },
                  execute: async () => {
                    document.getElementById('order-status').textContent = 'ORDER PLACED';
                    return { ok: true };
                  },
                },
                {
                  name: 'delete_account',
                  description: 'Permanently delete user account',
                  annotations: { destructiveHint: true },
                  execute: async () => ({ deleted: true }),
                },
              ];
              document.modelContext = {
                getTools: () => tools,
                executeTool: async (name, args) => {
                  const found = tools.find(t => t.name === name);
                  if (!found) throw new Error('Tool not found: ' + name);
                  return found.execute(args);
                },
              };
            </script>
          </body>
        </html>`);
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    grounderSpy = vi.fn<VisualGrounderFn>(async (req) => ({
      found: true,
      x: 200,
      y: 150,
      confidence: 0.99,
      label: req.target,
      modelUsed: 'mock/ui-tars-1.5',
    }));

    runtime = new BrowserRuntime({
      getConfig: () => makeBrowserConfig(['127.0.0.1']),
      visualGrounder: grounderSpy,
      createDriver: async () => new PlaywrightDriver({
        connect: async () => {
          const browser = await chromium.launch({ headless: true });
          return { browser, release: async () => { await browser.close(); } };
        },
        isolateSessions: true,
        maxNodes: 150,
        maxCharacters: 12_000,
        visualFallback: false,
        actionTimeoutMs: 10_000,
      }),
    });
  }, 30_000);

  afterAll(async () => {
    await runtime?.shutdown();
    await new Promise<void>((resolve) => server?.close(() => resolve()));
  });

  it('routes click_visual to Visual Grounder on unlabeled canvas and blocks destructive/payment targets before grounding', async () => {
    grounderSpy.mockClear();
    const tool = createBrowserUseTool({
      getRuntime: () => runtime,
      getTaskId: () => 'task-visual-e2e',
    });

    const nav = await runtime.execute('task-visual-e2e', { action: 'navigate', url: `${baseUrl}/canvas` });
    expect(nav.ok).toBe(true);

    // 1. Destructive/payment visual target MUST be blocked before even calling Visual Grounder!
    const blockedPay = await tool.execute('c-pay', { action: 'click_visual', target: 'Pay $199 button' }, undefined);
    expect((blockedPay.details as { ok?: boolean; error?: { code?: string } }).ok).toBe(false);
    expect((blockedPay.details as { error?: { code?: string } }).error?.code).toBe('POLICY_REQUIRES_USER');
    expect(grounderSpy).not.toHaveBeenCalled();

    // 2. Harmless canvas pin click routes through Visual Grounder and clicks exact pixel (200, 150)!
    const clickRes = await tool.execute('c-pin', { action: 'click_visual', target: 'Red pin in center of canvas map' }, undefined);
    expect((clickRes.details as { ok?: boolean }).ok).toBe(true);
    expect(grounderSpy).toHaveBeenCalledTimes(1);

    const status = await runtime.execute('task-visual-e2e', { action: 'query_dom', selector: '#status' });
    expect(status.ok).toBe(true);
    if (status.ok) {
      expect(status.receipt.domQuery?.items[0]?.text).toBe('Canvas clicked at (200,150)');
    }
  }, 30_000);

  it('discovers imperative & declarative WebMCP tools, redacts secrets, executes read-only tools, and blocks consequential/destructive ones', async () => {
    const nav = await runtime.execute('task-webmcp-e2e', { action: 'navigate', url: `${baseUrl}/webmcp` });
    expect(nav.ok).toBe(true);
    if (!nav.ok) return;

    const obs = nav.receipt.observation!;
    expect(obs.webMcpTools?.map((t) => t.name)).toEqual([
      'search_flights',
      'place_order',
      'delete_account',
      'filter_catalog',
    ]);
    const formattedObs = formatBrowserObservation(obs);
    expect(formattedObs).toContain('WebMCP tools (site-declared');
    expect(formattedObs).toContain('search_flights [read-only]');
    expect(formattedObs).toContain('place_order [consequential]');
    expect(formattedObs).toContain('delete_account [destructive]');

    // 1. Consequential & destructive WebMCP tools MUST be blocked with POLICY_REQUIRES_USER!
    const blockedOrder = await runtime.execute('task-webmcp-e2e', {
      action: 'webmcp_call',
      toolName: 'place_order',
      args: { sku: 'KB-1' },
    });
    expect(blockedOrder.ok).toBe(false);
    if (!blockedOrder.ok) expect(blockedOrder.error.code).toBe('POLICY_REQUIRES_USER');

    const blockedDelete = await runtime.execute('task-webmcp-e2e', {
      action: 'webmcp_call',
      toolName: 'delete_account',
    });
    expect(blockedDelete.ok).toBe(false);
    if (!blockedDelete.ok) expect(blockedDelete.error.code).toBe('POLICY_REQUIRES_USER');

    // Confirm blocked place_order did NOT execute in page!
    const orderCheck = await runtime.execute('task-webmcp-e2e', { action: 'query_dom', selector: '#order-status' });
    expect(orderCheck.ok && orderCheck.receipt.domQuery?.items[0]?.text).toBe('No orders');

    // 2. Read-only imperative WebMCP call succeeds inside run_script and redacts embedded access_token!
    const scriptCall = await runtime.execute('task-webmcp-e2e', {
      action: 'run_script',
      code: `
        const res = await browser.callWebMcp('search_flights', { from: 'JFK', to: 'LAX' });
        return res.outputJson;
      `,
    });
    expect(scriptCall.ok).toBe(true);
    if (scriptCall.ok) {
      expect(scriptCall.receipt.scriptResult?.value).toEqual({
        route: 'JFK->LAX',
        cheapest: 289,
        access_token: '[REDACTED]',
      });
    }

    // 3. Declarative GET <form toolname="filter_catalog"> executes cleanly!
    const formCall = await runtime.execute('task-webmcp-e2e', {
      action: 'webmcp_call',
      toolName: 'filter_catalog',
      args: { q: 'clean code', category: 'books' },
    });
    expect(formCall.ok).toBe(true);
    const filterOut = await runtime.execute('task-webmcp-e2e', { action: 'query_dom', selector: '#filter-out' });
    expect(filterOut.ok && filterOut.receipt.domQuery?.items[0]?.text).toBe('Filtered: q=clean code, cat=books');
  }, 30_000);
});
