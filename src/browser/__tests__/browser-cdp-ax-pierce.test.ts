import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { chromium } from 'playwright-core';
import {
  extractPiercedAxNodes,
  indexCdpDomTree,
  isPiercableIframeUrl,
  quadToBounds,
  type CdpAxNode,
  type CdpDomNode,
} from '@xopcai/browser-control-contract';

import { ConfigSchema, type Config } from '../../config/schema.js';
import { PlaywrightDriver } from '../drivers/playwright-driver.js';
import { BrowserRuntime } from '../runtime/browser-runtime.js';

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

describe('CDP AXTree & DOM piercing contract helpers', () => {
  it('filters tracker/blank iframe URLs and computes quad bounds with iframe offsets', () => {
    expect(isPiercableIframeUrl('https://widget.partner.com/form')).toBe(true);
    expect(isPiercableIframeUrl('https://tpc.googlesyndication.com/ad')).toBe(false);
    expect(isPiercableIframeUrl('https://bid.doubleclick.net/frame')).toBe(false);
    expect(isPiercableIframeUrl('about:blank')).toBe(false);
    expect(isPiercableIframeUrl('javascript:void(0)')).toBe(false);

    expect(quadToBounds([10, 20, 110, 20, 110, 60, 10, 60], { x: 100, y: 200 })).toEqual({
      x: 110,
      y: 220,
      width: 100,
      height: 40,
      cx: 160,
      cy: 240,
    });
  });

  it('indexes closed Shadow DOM subtrees, skips stamped DOM refs, and redacts sensitive fields', () => {
    const domRoot: CdpDomNode = {
      backendNodeId: 1,
      localName: 'html',
      children: [
        {
          backendNodeId: 10,
          localName: 'button',
          attributes: ['data-xopc-ref', 'xopc-e1'],
        },
        {
          backendNodeId: 20,
          localName: 'x-widget',
          shadowRoots: [
            {
              backendNodeId: 21,
              shadowRootType: 'closed',
              children: [
                { backendNodeId: 22, localName: 'button' },
                { backendNodeId: 23, localName: 'input', attributes: ['type', 'password'] },
                { backendNodeId: 24, localName: 'a', attributes: ['href', '/docs?token=secret123'] },
              ],
            },
          ],
        },
      ],
    };

    const domIndex = indexCdpDomTree(domRoot, 'https://app.example.com/home');
    expect(domIndex.stampedBackendIds.has(10)).toBe(true);
    expect(domIndex.closedShadowBackendIds.has(22)).toBe(true);
    expect(domIndex.closedShadowBackendIds.has(23)).toBe(true);
    expect(domIndex.inputTypeByBackendId.get(23)).toBe('password');
    expect(domIndex.hrefByBackendId.get(24)).toContain('token=%5BREDACTED%5D');

    const axNodes: CdpAxNode[] = [
      { nodeId: '1', backendDOMNodeId: 10, role: { value: 'button' }, name: { value: 'Already Observed' } },
      { nodeId: '2', backendDOMNodeId: 22, role: { value: 'button' }, name: { value: 'Closed Action' } },
      { nodeId: '3', backendDOMNodeId: 23, role: { value: 'textbox' }, name: { value: 'Vault Secret' }, value: { value: 'hunter2' } },
      { nodeId: '4', backendDOMNodeId: 24, role: { value: 'link' }, name: { value: 'Open Docs' } },
    ];

    const pierced = extractPiercedAxNodes({
      axNodes,
      domIndex,
      onlyUnstamped: true,
      onlyClosedShadow: true,
      startRefIndex: 1,
      maxNodes: 20,
    });

    expect(pierced.map((p) => p.node.name)).toEqual(['Closed Action', 'Vault Secret', 'Open Docs']);
    expect(pierced[0]?.node.ref).toBe('xopc-ax1');
    expect(pierced[0]?.node.states).toContain('shadow');
    expect(pierced[1]?.node.states).toContain('sensitive');
    expect(pierced[1]?.node.value).toBe('[REDACTED]');
    expect(pierced[2]?.node.href).not.toContain('secret123');
  });

  it('extracts cross-origin status/alert live regions using descendant StaticText childIds', () => {
    const domIndex = indexCdpDomTree({ backendNodeId: 1, localName: 'html', children: [] }, 'http://127.0.0.1:9999/frame');
    const axNodes: CdpAxNode[] = [
      { nodeId: '10', backendDOMNodeId: 100, role: { value: 'status' }, childIds: ['11'] },
      { nodeId: '11', role: { value: 'StaticText' }, name: { value: 'Confirmed: PARTNER-2026 (REGISTERED)' } },
    ];
    const pierced = extractPiercedAxNodes({
      axNodes,
      domIndex,
      onlyUnstamped: false,
      frameTag: 'iframe',
      startRefIndex: 1,
      maxNodes: 20,
    });
    expect(pierced).toHaveLength(1);
    expect(pierced[0]?.node.role).toBe('status');
    expect(pierced[0]?.node.name).toBe('Confirmed: PARTNER-2026 (REGISTERED)');
    expect(pierced[0]?.node.states).toContain('iframe');
  });
});

describe('Real-Chromium E2E: CDP AXTree piercing for Closed Shadow DOM & Cross-Origin OOPIFs', () => {
  let hostServer: http.Server;
  let allowedIframeServer: http.Server;
  let blockedIframeServer: http.Server;
  let hostUrl = '';
  let allowedIframeUrl = '';
  let blockedIframeUrl = '';
  let runtime: BrowserRuntime;

  beforeAll(async () => {
    allowedIframeServer = http.createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(`<!doctype html>
        <html>
          <body style="margin:8px;font-family:sans-serif">
            <label>Iframe Note <input id="note" aria-label="Iframe Note" type="text" /></label>
            <button id="submit-iframe" type="button">Done Iframe</button>
            <div id="iframe-status">Idle</div>
            <script>
              document.getElementById('submit-iframe').addEventListener('click', () => {
                const v = document.getElementById('note').value;
                document.getElementById('iframe-status').textContent = 'Iframe submitted: ' + v;
                window.parent.postMessage({ kind: 'iframe-done', value: v }, '*');
              });
            </script>
          </body>
        </html>`);
    });

    blockedIframeServer = http.createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(`<!doctype html>
        <html><body><button>Forbidden Secret Button</button></body></html>`);
    });

    await new Promise<void>((resolve) => allowedIframeServer.listen(0, '127.0.0.1', resolve));
    await new Promise<void>((resolve) => blockedIframeServer.listen(0, '127.0.0.1', resolve));
    // Use `localhost` for allowedIframeUrl so it is strictly cross-origin vs `127.0.0.1` hostUrl (forces OOPIF!).
    allowedIframeUrl = `http://localhost:${(allowedIframeServer.address() as AddressInfo).port}/widget`;
    blockedIframeUrl = `http://localhost:${(blockedIframeServer.address() as AddressInfo).port}/forbidden`;

    hostServer = http.createServer((req, res) => {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      if (req.url === '/closed-shadow') {
        res.end(`<!doctype html>
          <html>
            <head><title>Closed Shadow Lab</title></head>
            <body style="margin:16px;font-family:sans-serif">
              <h1>Closed Shadow Widget</h1>
              <closed-widget id="w"></closed-widget>
              <div id="result">Pending</div>
              <script>
                class ClosedWidget extends HTMLElement {
                  constructor() {
                    super();
                    const root = this.attachShadow({ mode: 'closed' });
                    root.innerHTML = \`
                      <div style="display:flex;flex-direction:column;gap:8px;max-width:320px">
                        <input id="coupon" type="text" aria-label="Coupon Code" />
                        <select id="tier" aria-label="Plan Tier">
                          <option value="basic">Basic</option>
                          <option value="pro">Pro</option>
                        </select>
                        <label><input id="prio" type="checkbox" aria-label="Enable Priority" /> Enable Priority</label>
                        <input id="vault" type="password" aria-label="Vault Password" value="top-secret-pw" />
                        <button id="apply" type="button">Update Closed Widget</button>
                        <button id="del" type="button">Delete Account</button>
                      </div>
                    \`;
                    root.getElementById('apply').addEventListener('click', () => {
                      const code = root.getElementById('coupon').value;
                      const tier = root.getElementById('tier').value;
                      const prio = root.getElementById('prio').checked;
                      document.getElementById('result').textContent =
                        'Applied: ' + code + ' | ' + tier + ' | priority=' + prio;
                    });
                  }
                }
                customElements.define('closed-widget', ClosedWidget);
              </script>
            </body>
          </html>`);
        return;
      }

      res.end(`<!doctype html>
        <html>
          <head><title>Cross-Origin OOPIF Lab</title></head>
          <body style="margin:16px;font-family:sans-serif">
            <h1>Host Page</h1>
            <div id="parent-log">Waiting</div>
            <iframe src="${allowedIframeUrl}" width="420" height="120" style="border:1px solid #ccc"></iframe>
            <iframe src="${blockedIframeUrl}" width="420" height="80" style="border:1px solid #f00"></iframe>
            <script>
              window.addEventListener('message', (ev) => {
                if (ev.data && ev.data.kind === 'iframe-done') {
                  document.getElementById('parent-log').textContent = 'Parent received: ' + ev.data.value;
                }
              });
            </script>
          </body>
        </html>`);
    });

    await new Promise<void>((resolve) => hostServer.listen(0, '127.0.0.1', resolve));
    hostUrl = `http://127.0.0.1:${(hostServer.address() as AddressInfo).port}`;

    runtime = new BrowserRuntime({
      getConfig: () => makeBrowserConfig(['127.0.0.1', 'localhost']),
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
        validateNavigationUrl: (url) => {
          if (url.startsWith(blockedIframeUrl)) {
            return { code: 'BLOCKED_URL', reason: 'Blocked test iframe origin.' };
          }
          return null;
        },
      }),
    });
  }, 30_000);

  afterAll(async () => {
    await runtime?.shutdown();
    await new Promise<void>((resolve) => hostServer?.close(() => resolve()));
    await new Promise<void>((resolve) => allowedIframeServer?.close(() => resolve()));
    await new Promise<void>((resolve) => blockedIframeServer?.close(() => resolve()));
  });

  it('pierces Closed Shadow DOM for observe/fill/select/check/click, redacts passwords, and enforces destructive action policy', async () => {
    const nav = await runtime.execute('task-closed-shadow', {
      action: 'navigate',
      url: `${hostUrl}/closed-shadow`,
    });
    expect(nav.ok).toBe(true);
    if (!nav.ok) return;
    const obs = nav.receipt.observation!;

    const coupon = obs.nodes.find((n) => n.name === 'Coupon Code');
    const tier = obs.nodes.find((n) => n.name === 'Plan Tier');
    const prio = obs.nodes.find((n) => n.name === 'Enable Priority');
    const vault = obs.nodes.find((n) => n.name === 'Vault Password');
    const apply = obs.nodes.find((n) => n.name === 'Update Closed Widget');
    const delBtn = obs.nodes.find((n) => n.name === 'Delete Account');

    expect(coupon?.ref).toMatch(/^xopc-ax\d+$/);
    expect(coupon?.states).toContain('shadow');
    expect(tier?.ref).toMatch(/^xopc-ax\d+$/);
    expect(prio?.ref).toMatch(/^xopc-ax\d+$/);
    expect(apply?.ref).toMatch(/^xopc-ax\d+$/);
    // Password inside closed shadow DOM must be flagged sensitive and redacted.
    expect(vault?.states).toContain('sensitive');
    expect(vault?.value).not.toContain('top-secret-pw');

    // Clicking destructive button inside closed shadow DOM MUST still trigger POLICY_REQUIRES_USER!
    const blockedDel = await runtime.execute('task-closed-shadow', {
      action: 'click',
      ref: delBtn!.ref,
      revision: obs.revision,
    });
    expect(blockedDel.ok).toBe(false);
    if (!blockedDel.ok) expect(blockedDel.error.code).toBe('POLICY_REQUIRES_USER');

    // Fill, select, check, and click inside closed Shadow DOM via run_script!
    const scriptRes = await runtime.execute('task-closed-shadow', {
      action: 'run_script',
      code: `
        await browser.fill(${JSON.stringify(coupon!.ref)}, 'SAVE50');
        await browser.select(${JSON.stringify(tier!.ref)}, 'Pro');
        await browser.check(${JSON.stringify(prio!.ref)}, true);
        await browser.click(${JSON.stringify(apply!.ref)});
        const res = await browser.queryDom('#result', { text: '.' });
        return res.items[0]?.text;
      `,
    });
    expect(scriptRes.ok).toBe(true);
    if (scriptRes.ok) {
      expect(scriptRes.receipt.scriptResult?.value).toBe('Applied: SAVE50 | pro | priority=true');
    }
  }, 30_000);

  it('pierces allowed Cross-Origin OOPIFs for observe/fill/click while excluding policy-blocked iframes', async () => {
    const nav = await runtime.execute('task-oopif', {
      action: 'navigate',
      url: `${hostUrl}/oopif`,
    });
    expect(nav.ok).toBe(true);
    if (!nav.ok) return;
    // Wait briefly for child cross-origin iframe subdocuments to finish loading.
    const settled = await runtime.execute('task-oopif', {
      action: 'wait',
      condition: 'page_idle',
      revision: nav.receipt.observation!.revision,
      timeoutMs: 3_000,
    });
    expect(settled.ok).toBe(true);
    if (!settled.ok) return;
    const obs = settled.receipt.observation!;

    // Allowed cross-origin iframe controls are pierced and tagged with [iframe:localhost] + viewport bounds.
    const note = obs.nodes.find((n) => n.name === 'Iframe Note');
    const submit = obs.nodes.find((n) => n.name === 'Done Iframe');
    expect(note?.ref).toMatch(/^xopc-ax\d+$/);
    expect(note?.states).toContain('iframe');
    expect(note?.description).toContain('[iframe:localhost]');
    expect(submit?.ref).toMatch(/^xopc-ax\d+$/);
    expect(submit?.bounds?.width).toBeGreaterThan(0);

    // Blocked iframe's button must NEVER be pierced or exposed.
    expect(obs.nodes.find((n) => n.name === 'Forbidden Secret Button')).toBeUndefined();

    // Fill + click inside the cross-origin OOPIF and verify parent receives postMessage!
    const fillRes = await runtime.execute('task-oopif', {
      action: 'fill',
      ref: note!.ref,
      revision: obs.revision,
      value: 'hello-oopif',
    });
    expect(fillRes.ok).toBe(true);
    if (!fillRes.ok) return;

    const refreshedSubmit = fillRes.receipt.observation!.nodes.find((n) => n.name === 'Done Iframe');
    expect(refreshedSubmit).toBeDefined();

    const clickRes = await runtime.execute('task-oopif', {
      action: 'click',
      ref: refreshedSubmit!.ref,
      revision: fillRes.receipt.observation!.revision,
    });
    expect(clickRes.ok).toBe(true);
    if (!clickRes.ok) return;

    const checkParent = await runtime.execute('task-oopif', {
      action: 'query_dom',
      selector: '#parent-log',
    });
    expect(checkParent.ok).toBe(true);
    if (checkParent.ok) {
      expect(checkParent.receipt.domQuery?.items[0]?.text).toBe('Parent received: hello-oopif');
    }
  }, 30_000);
});
