import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { chromium, type Browser } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { BrowserConfigSchema } from '../../../config/schema/browser.js';
import { BrowserCodeEngine } from '../browser-engine.js';
import { GuardedPageController } from '../guarded-page.js';
import { PlaywrightLiveHandle } from '../playwright-live-handle.js';

describe('Phase 2: page.observe (@eN refs + SoM), page.ref, waitForSettled, and Action Delta receipts', () => {
  let server: Server;
  let baseUrl = '';
  let browser: Browser;

  beforeAll(async () => {
    server = createServer((req, res) => {
      const url = req.url ?? '/';
      if (url === '/api/slow') {
        setTimeout(() => {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ status: 'loaded-async' }));
        }, 120);
        return;
      }
      if (url === '/api/fail-403') {
        res.writeHead(403, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'forbidden' }));
        return;
      }
      if (url === '/frame') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end('<!doctype html><html><body><p>Child Frame</p></body></html>');
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(`<!doctype html>
        <html>
          <head><title>Phase 2 Fixture</title></head>
          <body>
            <h1>Interactive Fixture</h1>
            <div role="dialog" aria-label="Auth Modal">Sign in modal</div>
            <div role="alert">Please check your input</div>
            <label for="acct">Account</label>
            <input id="acct" type="text" placeholder="Username" />
            <label for="pwd">Password</label>
            <input id="pwd" type="password" value="SuperSecret#42" />
            <button id="async-btn" type="button">Load Async</button>
            <button id="pay-btn" type="button">Pay Now</button>
            <button id="alert-btn" type="button">Trigger Alert & 403</button>
            <button id="remove-btn" type="button">Remove Me</button>
            <div id="shadow-host"></div>
            <div id="async-out">idle</div>
            <iframe id="sub" title="Login Frame" src="/frame" width="200" height="80"></iframe>
            <script>
              const host = document.getElementById('shadow-host');
              const sr = host.attachShadow({ mode: 'open' });
              const sBtn = document.createElement('button');
              sBtn.id = 'shadow-action';
              sBtn.textContent = 'Shadow Click';
              sBtn.onclick = () => { document.getElementById('async-out').textContent = 'shadow-clicked'; };
              sr.appendChild(sBtn);

              document.getElementById('async-btn').onclick = async () => {
                const r = await fetch('/api/slow');
                const d = await r.json();
                setTimeout(() => {
                  document.getElementById('async-out').textContent = d.status;
                }, 40);
              };

              document.getElementById('alert-btn').onclick = () => {
                fetch('/api/fail-403');
                window.alert('验证码错误');
              };

              document.getElementById('remove-btn').onclick = (e) => {
                e.currentTarget.remove();
              };
            </script>
          </body>
        </html>`);
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    browser = await chromium.launch({ headless: true });
  }, 30_000);

  afterAll(async () => {
    await browser?.close();
    await new Promise<void>((r) => server?.close(() => r()));
  });

  async function createSession() {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();
    const config = BrowserConfigSchema.parse({
      enabled: true,
      security: {
        allowedPrivateHosts: ['127.0.0.1'],
        domainPolicy: { mode: 'open', protectedPaymentPatterns: true },
        consequentialActions: 'allow',
      },
    });
    const liveHandle = new PlaywrightLiveHandle('sess-p2', {
      getPage: () => page,
      getTabs: () => controller.getTabsSummary(),
      getActiveTabId: () => controller.getActiveTabId(),
    });
    const controller = new GuardedPageController({
      taskKey: 'conv-p2',
      sessionId: 'sess-p2',
      driverKind: 'playwright',
      context,
      initialPage: page,
      config,
      liveHandle,
    });
    await controller.installRouteGuard();
    const engine = new BrowserCodeEngine();
    return {
      context,
      page,
      controller,
      engine,
      cleanup: async () => {
        controller.markClosed();
        await liveHandle.dispose();
        await context.close();
      },
    };
  }

  it('observes main DOM + open Shadow DOM with @eN refs, redacts passwords, interacts via page.ref(), and captures clean SoM screenshots', async () => {
    const sess = await createSession();
    try {
      const r = await sess.engine.run(sess.controller, {
        code: `
          await page.goto(${JSON.stringify(baseUrl)}, { waitUntil: 'load' });
          const obs = await page.observe({ som: true });
          const overlayStillPresent = await page.evaluate(() => Boolean(document.getElementById('__xopc_som_overlay__')));
          const acct = obs.elements.find(e => e.name === 'Account');
          const pwd = obs.elements.find(e => e.name === 'Password');
          const shadowBtn = obs.elements.find(e => e.name === 'Shadow Click');
          const removeBtn = obs.elements.find(e => e.name === 'Remove Me');

          await page.ref(acct.ref).fill('micjoyce');
          const acctVal = await page.ref('@' + acct.ref).inputValue();
          const pwdVal = await page.ref(pwd.ref).inputValue();

          await page.ref(shadowBtn.ref).click();
          const shadowResult = await page.locator('#async-out').textContent();

          // Removing an element makes its ref stale with an actionable error.
          await page.ref(removeBtn.ref).click();
          let staleErr = '';
          try {
            await page.ref(removeBtn.ref).click();
          } catch (e) {
            staleErr = String(e.message || e);
          }

          return {
            summary: obs.summary,
            dialogs: obs.dialogs,
            alerts: obs.alerts,
            iframesCount: obs.iframes.length,
            pwdObservedValue: pwd.value,
            overlayStillPresent,
            acctVal,
            pwdVal,
            shadowResult,
            staleErr,
          };
        `,
      });
      if (!r.ok) throw new Error(r.text);
      const val = r.value as {
        summary: string;
        dialogs: string[];
        alerts: string[];
        iframesCount: number;
        pwdObservedValue: string;
        overlayStillPresent: boolean;
        acctVal: string;
        pwdVal: string;
        shadowResult: string;
        staleErr: string;
      };

      expect(r.images.length).toBe(1);
      expect(r.images[0]?.mimeType).toBe('image/jpeg');
      expect(val.overlayStillPresent).toBe(false);
      expect(val.dialogs).toContain('Auth Modal');
      expect(val.alerts).toContain('Please check your input');
      expect(val.iframesCount).toBe(1);
      expect(val.pwdObservedValue).toBe('[REDACTED]');
      expect(val.pwdVal).toBe('[REDACTED]');
      expect(val.acctVal).toBe('micjoyce');
      expect(val.shadowResult).toBe('shadow-clicked');
      expect(val.staleErr).toMatch(/stale|no longer attached/i);
      expect(val.summary).toContain('Interactive elements');
      expect(val.summary).toContain('Shadow Click');
      // Navigation delta should appear automatically in factsHeader.
      expect(r.factsHeader).toContain('[Delta: Navigated:');
    } finally {
      await sess.cleanup();
    }
  }, 20_000);

  it('enforces payment takeover guard when clicking via page.ref()', async () => {
    const sess = await createSession();
    try {
      const r = await sess.engine.run(sess.controller, {
        code: `
          await page.goto(${JSON.stringify(baseUrl)}, { waitUntil: 'load' });
          const obs = await page.observe();
          const payBtn = obs.elements.find(e => e.name === 'Pay Now');
          await page.ref(payBtn.ref).click();
        `,
      });
      expect(r.ok).toBe(false);
      expect(r.takeover?.category).toBe('payment');
      expect(r.error?.code).toBe('POLICY_REQUIRES_USER');
    } finally {
      await sess.cleanup();
    }
  }, 20_000);

  it('waits for async fetch + DOM update via waitForSettled() and reports auto-dismissed dialogs & failed requests in [Delta]', async () => {
    const sess = await createSession();
    try {
      const r1 = await sess.engine.run(sess.controller, {
        code: `
          await page.goto(${JSON.stringify(baseUrl)}, { waitUntil: 'load' });
          const obs = await page.observe();
          const asyncBtn = obs.elements.find(e => e.name === 'Load Async');
          await page.ref(asyncBtn.ref).click();
          const settled = await page.waitForSettled({ quietMs: 150, timeoutMs: 3000 });
          const out = await page.locator('#async-out').textContent();
          return { settled, out };
        `,
      });
      if (!r1.ok) throw new Error(r1.text);
      const v1 = r1.value as { settled: { settled: boolean }; out: string };
      expect(v1.settled.settled).toBe(true);
      expect(v1.out).toBe('loaded-async');

      // Triggering an unexpected JS alert + 403 XHR must NOT hang and must surface in [Delta: ...].
      const r2 = await sess.engine.run(sess.controller, {
        code: `
          const obs = await page.observe();
          const alertBtn = obs.elements.find(e => e.name === 'Trigger Alert & 403');
          await page.ref(alertBtn.ref).click();
          await page.waitForSettled({ quietMs: 120, timeoutMs: 2000 });
          return 'ok';
        `,
      });
      if (!r2.ok) throw new Error(r2.text);
      expect(r2.factsHeader).toContain('Dialogs: alert("验证码错误")');
      expect(r2.factsHeader).toContain('/api/fail-403 (403)');
    } finally {
      await sess.cleanup();
    }
  }, 20_000);
});
