import { createServer, type Server } from 'node:http';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { chromium, type Browser, type BrowserContext, type Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { BrowserConfigSchema } from '../../../config/schema/browser.js';
import { BrowserVaultService } from '../../vault/browser-vault.js';
import { BrowserCodeEngine } from '../browser-engine.js';
import { GuardedPageController } from '../guarded-page.js';
import { PlaywrightLiveHandle } from '../playwright-live-handle.js';

let server: Server;
let baseUrl = '';
let browser: Browser | null = null;
let tempDir = '';

beforeAll(async () => {
  tempDir = mkdtempSync(join(tmpdir(), 'xopc-browser-engine-test-'));
  server = createServer((req, res) => {
    const url = req.url ?? '/';
    if (url === '/login') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(`<!doctype html><html><head><title>Login Fixture</title></head><body>
        <h1>Sign in</h1>
        <form id="login-form">
          <label for="user">Username</label>
          <input id="user" name="username" type="text" autocomplete="username" />
          <label for="pass">Password</label>
          <input id="pass" name="password" type="password" autocomplete="current-password" />
          <input id="file" type="file" />
          <button type="button" id="check-btn">Inspect</button>
          <button type="submit" id="submit-btn">Submit Order</button>
        </form>
        <div id="status">idle</div>
        <ul id="items"><li>Alpha</li><li>Beta</li></ul>
        <script>
          document.getElementById('check-btn').addEventListener('click', () => {
            document.getElementById('status').textContent = 'inspected:' + document.getElementById('user').value;
          });
        </script>
      </body></html>`);
      return;
    }
    if (url === '/csp') {
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Security-Policy': "default-src 'self'; script-src 'none'",
      });
      res.end('<!doctype html><html><head><title>Strict CSP Page</title></head><body><button id="hit" style="position:fixed;left:600px;top:360px;width:80px;height:80px">Hit</button></body></html>');
      return;
    }
    if (url === '/api/probe') {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ fareCode: 'G101', accessToken: 'secret_tok_999' }));
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end('<!doctype html><html><head><title>Home</title></head><body><main>Hello</main></body></html>');
  });

  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const addr = server.address();
  if (!addr || typeof addr === 'string') throw new Error('Failed to bind test HTTP server');
  baseUrl = `http://127.0.0.1:${addr.port}`;

  browser = await chromium.launch({ headless: true });
}, 30_000);

afterAll(async () => {
  await browser?.close().catch(() => {});
  await new Promise<void>((resolve) => server?.close(() => resolve()));
  if (tempDir) rmSync(tempDir, { recursive: true, force: true });
});

async function createTestSession(overrides?: {
  allowedPrivateHosts?: string[];
  consequentialActions?: 'allow' | 'ask' | 'deny';
  crossDomainNavigation?: 'allow' | 'ask' | 'deny';
  uploads?: 'allow' | 'ask' | 'deny';
  maxCharacters?: number;
  attachedTabConstraint?: { readOnly?: boolean; allowedOrigin?: string };
  requestApproval?: (approval: unknown) => Promise<boolean>;
  getControlEpoch?: () => number;
  vault?: BrowserVaultService;
}) {
  if (!browser) throw new Error('Chromium did not launch');
  const context: BrowserContext = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page: Page = await context.newPage();
  const config = BrowserConfigSchema.parse({
    enabled: true,
    ...(overrides?.maxCharacters !== undefined ? { observation: { maxCharacters: overrides.maxCharacters } } : {}),
    security: {
      allowedPrivateHosts: overrides?.allowedPrivateHosts ?? ['127.0.0.1'],
      consequentialActions: overrides?.consequentialActions ?? 'ask',
      crossDomainNavigation: overrides?.crossDomainNavigation ?? 'allow',
      uploads: overrides?.uploads ?? 'ask',
    },
  });
  let controller!: GuardedPageController;
  const liveHandle = new PlaywrightLiveHandle('sess-test', {
    getPage: () => controller.page,
    getTabs: () => controller.getTabsSummary(),
    getActiveTabId: () => controller.getActiveTabId(),
  });
  controller = new GuardedPageController({
    taskKey: 'task-test',
    sessionId: 'sess-test',
    driverKind: 'playwright',
    context,
    initialPage: page,
    config,
    liveHandle,
    vault: overrides?.vault,
    attachedTabConstraint: overrides?.attachedTabConstraint,
    requestApproval: overrides?.requestApproval as never,
    getControlEpoch: overrides?.getControlEpoch,
  });
  await controller.installRouteGuard();
  return {
    context,
    page,
    controller,
    liveHandle,
    engine: new BrowserCodeEngine(),
    cleanup: async () => {
      await liveHandle.dispose();
      await context.close();
    },
  };
}

describe('BrowserCodeEngine (QuickJS-WASM + Guarded Playwright)', () => {
  it('runs multi-step Playwright scripts, ariaSnapshot, screenshots, and persists state across turns', async () => {
    const sess = await createTestSession();
    try {
      const r1 = await sess.engine.run(sess.controller, {
        driverLabel: 'playwright',
        code: `
          await page.goto(${JSON.stringify(`${baseUrl}/login`)});
          const snap = await page.ariaSnapshot();
          await page.getByLabel('Username').fill('alice');
          await page.getByRole('button', { name: /Inspect/i }).click();
          const status = await page.locator('#status').innerText();
          const items = await page.locator('#items li').allInnerTexts();
          await page.screenshot();
          state.set('savedItems', items);
          return { status, items, hasHeading: snap.includes('Sign in'), url: page.url() };
        `,
      });

      if (!r1.ok) throw new Error(r1.text);
      expect(r1.ok).toBe(true);
      expect(r1.value).toMatchObject({
        status: 'inspected:alice',
        items: ['Alpha', 'Beta'],
        hasHeading: true,
      });
      expect(r1.images).toHaveLength(1);
      expect(r1.images[0]?.mimeType).toBe('image/jpeg');
      expect(r1.factsHeader).toContain('Login Fixture');

      const r2 = await sess.engine.run(sess.controller, {
        code: `return { fromState: state.get('savedItems'), url: page.url() };`,
      });
      expect(r2.ok).toBe(true);
      expect(r2.value).toMatchObject({ fromState: ['Alpha', 'Beta'] });
    } finally {
      await sess.cleanup();
    }
  }, 30_000);

  it('physically isolates QuickJS-WASM from Node host and enforces timeout on infinite loops', async () => {
    const sess = await createTestSession();
    try {
      const r1 = await sess.engine.run(sess.controller, {
        code: `
          return {
            hasProcess: typeof process !== 'undefined',
            hasRequire: typeof require !== 'undefined',
            hasGlobalThisProcess: typeof globalThis.process !== 'undefined',
          };
        `,
      });
      if (!r1.ok) throw new Error(r1.text);
      expect(r1.ok).toBe(true);
      expect(r1.value).toEqual({
        hasProcess: false,
        hasRequire: false,
        hasGlobalThisProcess: false,
      });

      const r2 = await sess.engine.run(sess.controller, {
        timeoutMs: 1_000,
        code: `while (true) {}`,
      });
      expect(r2.ok).toBe(false);
      expect(r2.error?.code).toBe('TIMEOUT');
    } finally {
      await sess.cleanup();
    }
  }, 20_000);

  it('terminates uncatchably on user.takeover even inside try/catch', async () => {
    const sess = await createTestSession();
    try {
      let ranAfterCatch = false;
      const r = await sess.engine.run(sess.controller, {
        code: `
          await page.goto(${JSON.stringify(`${baseUrl}/login`)});
          try {
            await user.takeover({ category: 'login', reason: 'Please scan QR code' });
          } catch (e) {
            // Attempting to swallow takeover must still terminate fatally.
            await page.getByLabel('Username').fill('should-never-run');
          }
          return 'escaped';
        `,
      });
      expect(r.ok).toBe(false);
      expect(r.takeover).toMatchObject({
        category: 'login',
        reason: 'Please scan QR code',
      });
      const userVal = await sess.page.locator('#user').inputValue();
      expect(userVal).toBe('');
      expect(ranAfterCatch).toBe(false);
    } finally {
      await sess.cleanup();
    }
  }, 20_000);

  it('enforces SSRF/payment URL guards, password redaction, sensitive upload block, and approval gate', async () => {
    const approval = vi.fn(async () => false);
    const sess = await createTestSession({
      consequentialActions: 'ask',
      uploads: 'allow',
      requestApproval: approval,
    });
    try {
      // 1. SSRF / IMDS blocked
      const ssrf = await sess.engine.run(sess.controller, {
        code: `await page.goto('http://169.254.169.254/latest/meta-data/');`,
      });
      expect(ssrf.ok).toBe(false);
      expect(ssrf.text).toMatch(/BLOCKED_URL|metadata/i);

      // 2. Payment checkout domain forces takeover
      const payment = await sess.engine.run(sess.controller, {
        code: `await page.goto('https://checkout.stripe.com/c/pay/cs_test_123');`,
      });
      expect(payment.ok).toBe(false);
      expect(payment.takeover?.category).toBe('payment');

      // 3. Password inputValue is redacted + sensitive upload blocked
      const safeFile = join(tempDir, 'report.txt');
      writeFileSync(safeFile, 'ok');
      const r = await sess.engine.run(sess.controller, {
        code: `
          await page.goto(${JSON.stringify(`${baseUrl}/login`)});
          await page.getByLabel('Password').fill('TopSecret!123');
          const readBack = await page.getByLabel('Password').inputValue();
          let uploadErr = '';
          try {
            await page.locator('#file').setInputFiles('/tmp/.ssh/id_rsa');
          } catch (e) {
            uploadErr = String(e.message || e);
          }
          return { readBack, uploadErr };
        `,
      });
      if (!r.ok) throw new Error(r.text);
      expect(r.ok).toBe(true);
      expect(r.value).toMatchObject({
        readBack: '[REDACTED]',
      });
      expect((r.value as { uploadErr: string }).uploadErr).toMatch(/sensitive/i);

      // 4. Consequential submit triggers approval and terminates uncatchably when declined
      const submitRes = await sess.engine.run(sess.controller, {
        code: `
          try {
            await page.locator('#submit-btn').click();
          } catch (e) {
            await page.locator('#user').fill('swallowed');
          }
        `,
      });
      expect(submitRes.ok).toBe(false);
      expect(submitRes.error?.code).toBe('WRITE_GUARD_BLOCKED');
      expect(submitRes.text).toMatch(/declined/i);
      const userValAfterDecline = await sess.page.locator('#user').inputValue();
      expect(userValAfterDecline).toBe('');
      expect(approval).toHaveBeenCalledTimes(1);
    } finally {
      await sess.cleanup();
    }
  }, 30_000);

  it('fills Browser Vault credentials in isolated world without exposing password to QuickJS and aborts on controlEpoch change', async () => {
    const vault = new BrowserVaultService({
      credentialsDir: join(tempDir, 'vault-creds'),
      keyBackend: (() => {
        let key: Buffer | undefined;
        return {
          mode: 'file' as const,
          readKey: () => key,
          writeKey: (next: Buffer) => { key = Buffer.from(next); },
        };
      })(),
    });
    const entry = vault.create({
      origin: baseUrl,
      label: 'Fixture Account',
      username: 'vault-alice@example.com',
      password: 'VaultOnlyPassword#99',
      policy: 'auto',
    });

    let epoch = 1;
    const sess = await createTestSession({
      vault,
      getControlEpoch: () => epoch,
    });
    try {
      const r = await sess.engine.run(sess.controller, {
        code: `
          await page.goto(${JSON.stringify(`${baseUrl}/login`)});
          const list = await vault.list();
          const filled = await vault.fill(list[0].id);
          let pwdReadBackError = '';
          try {
            await page.getByLabel('Password').inputValue();
          } catch (err) {
            pwdReadBackError = String(err && err.message ? err.message : err);
          }
          return { list, filled, pwdReadBackError };
        `,
      });
      if (!r.ok) throw new Error(r.text);
      expect(r.ok).toBe(true);
      expect(r.value).toMatchObject({
        filled: { filledUsername: true, filledPassword: true },
      });
      expect((r.value as { pwdReadBackError: string }).pwdReadBackError).toContain('FORM_PROTECTED');
      expect(JSON.stringify(r.value)).not.toContain('VaultOnlyPassword#99');
      expect(await sess.page.locator('#user').inputValue()).toBe('vault-alice@example.com');
      expect(await sess.page.locator('#pass').inputValue()).toBe('VaultOnlyPassword#99');
      expect(entry.id).toBeTruthy();

      // Simulate user takeover bumping controlEpoch mid-execution.
      const rEpoch = await sess.engine.run(sess.controller, {
        code: `
          await page.waitForTimeout(50);
          return await page.title();
        `,
      });
      expect(rEpoch.ok).toBe(true);

      const pending = sess.engine.run(sess.controller, {
        code: `
          await page.waitForTimeout(300);
          await page.getByLabel('Username').fill('after-takeover');
          return 'should-abort';
        `,
      });
      setTimeout(() => { epoch += 1; }, 80);
      const aborted = await pending;
      expect(aborted.ok).toBe(false);
      expect(aborted.error?.code).toBe('ABORTED');
    } finally {
      await sess.cleanup();
    }
  }, 30_000);

  it('blocks page.evaluate on read-only attached tabs and blocks JS-initiated cross-domain navigation when denied', async () => {
    const readOnlySess = await createTestSession({
      attachedTabConstraint: { readOnly: true, allowedOrigin: baseUrl },
    });
    try {
      await readOnlySess.page.goto(`${baseUrl}/login`, { waitUntil: 'domcontentloaded' });
      const evalRes = await readOnlySess.engine.run(readOnlySess.controller, {
        code: `return await page.evaluate(() => document.title);`,
      });
      expect(evalRes.ok).toBe(false);
      expect(evalRes.text).toMatch(/read-only/i);

      const snapRes = await readOnlySess.engine.run(readOnlySess.controller, {
        code: `return await page.ariaSnapshot();`,
      });
      expect(snapRes.ok).toBe(true);
      expect(String(snapRes.value)).toContain('Sign in');
    } finally {
      await readOnlySess.cleanup();
    }

    const crossDomainSess = await createTestSession({
      allowedPrivateHosts: ['127.0.0.1', 'localhost'],
      crossDomainNavigation: 'deny',
    });
    try {
      const port = new URL(baseUrl).port;
      const r = await crossDomainSess.engine.run(crossDomainSess.controller, {
        code: `
          await page.goto(${JSON.stringify(`${baseUrl}/login`)});
          await page.evaluate((target) => { window.location.href = target; }, ${JSON.stringify(`http://localhost:${port}/`)});
          await page.waitForTimeout(150);
          return page.url();
        `,
      });
      // Main-frame route guard aborts cross-domain navigation initiated via JS.
      expect(String(r.ok ? r.value : r.factsHeader)).not.toContain(`http://localhost:${port}`);

      // Opening a new tab must NOT bypass crossDomainNavigation: 'deny'.
      const newTabRes = await crossDomainSess.engine.run(crossDomainSess.controller, {
        code: `
          await page.newTab(${JSON.stringify(`http://localhost:${port}/`)});
          return page.url();
        `,
      });
      expect(newTabRes.ok).toBe(false);
      expect(newTabRes.text).toMatch(/cross-domain/i);
    } finally {
      await crossDomainSess.cleanup();
    }
  }, 30_000);

  it('lazily buffers and redacts JSON response bodies on demand in page.networkLog()', async () => {
    const sess = await createTestSession();
    try {
      const r = await sess.engine.run(sess.controller, {
        code: `
          await page.goto(${JSON.stringify(`${baseUrl}/login`)});
          await page.evaluate(async () => {
            await fetch('/api/probe');
          });
          const withoutBody = await page.networkLog({ urlIncludes: '/api/probe', includeBody: false });
          const withBody = await page.networkLog({ urlIncludes: '/api/probe', includeBody: true });
          return { withoutBody, withBody };
        `,
      });
      if (!r.ok) throw new Error(r.text);
      const val = r.value as {
        withoutBody: Array<{ url: string; bodyPreview?: string }>;
        withBody: Array<{ url: string; bodyPreview?: string }>;
      };
      expect(val.withoutBody.length).toBeGreaterThan(0);
      expect(val.withoutBody[0]?.bodyPreview).toBeUndefined();
      expect(val.withBody.length).toBeGreaterThan(0);
      expect(val.withBody[0]?.bodyPreview).toContain('G101');
      expect(val.withBody[0]?.bodyPreview).not.toContain('secret_tok_999');
      expect(val.withBody[0]?.bodyPreview).toContain('[REDACTED]');
    } finally {
      await sess.cleanup();
    }
  }, 20_000);

  it('uses Document-only CDP Fetch guard instead of context.route for desktop sessions so subresources keep HTTP cache and networkLog intact', async () => {
    const context = await browser.newContext();
    const page = await context.newPage();
    const routeSpy = vi.spyOn(context, 'route');
    const cdpSpy = vi.spyOn(context, 'newCDPSession');
    const config = BrowserConfigSchema.parse({
      enabled: true,
      security: {
        allowedPrivateHosts: ['127.0.0.1'],
        domainPolicy: {
          mode: 'open',
          protectedPaymentPatterns: true,
        },
      },
    });
    const liveHandle = new PlaywrightLiveHandle('sess-desktop-guard', {
      getPage: () => page,
      getTabs: () => [],
      getActiveTabId: () => 'tab-1',
    });
    const controller = new GuardedPageController({
      taskKey: 'task-desktop-guard',
      sessionId: 'sess-desktop-guard',
      driverKind: 'desktop',
      context,
      initialPage: page,
      config,
      liveHandle,
    });
    const engine = new BrowserCodeEngine();
    try {
      await controller.installRouteGuard();
      expect(cdpSpy).toHaveBeenCalledTimes(1);
      expect(routeSpy).not.toHaveBeenCalled();

      const r = await engine.run(controller, {
        code: `
          await page.goto(${JSON.stringify(`${baseUrl}/login`)});
          await page.evaluate(async () => { await fetch('/api/probe'); });
          return await page.networkLog({ urlIncludes: '/api/probe', includeBody: true });
        `,
      });
      if (!r.ok) throw new Error(r.text);
      const entries = r.value as Array<{ bodyPreview?: string }>;
      expect(entries.length).toBeGreaterThan(0);
      expect(entries[0]?.bodyPreview).toContain('G101');
      expect(entries[0]?.bodyPreview).not.toContain('secret_tok_999');
    } finally {
      controller.markClosed();
      await context.close();
    }
  }, 20_000);

  it('evaluates under strict CSP (no unsafe-eval), keeps Protected State per tab, and scales normalized live pointer coords', async () => {
    const vault = new BrowserVaultService({ credentialsDir: join(tempDir, 'vault-p0') });
    const entry = vault.create({
      origin: baseUrl,
      label: 'P0 Test',
      username: 'alice@example.com',
      password: 'UltraSecretP0Password!',
      policy: 'auto',
    });
    const { context, controller, engine, liveHandle } = await createTestSession({ vault });
    try {
      // 1. Strict CSP page (`script-src 'none'`) still allows page.evaluate() with trailing comment + non-JSON args (RegExp/Date).
      const cspRes = await engine.run(controller, {
        code: `
          await page.goto(${JSON.stringify(`${baseUrl}/csp`)});
          const title = await page.evaluate((suffix) => document.title + suffix // trailing comment
          , '!');
          const rich = await page.evaluate(([re, dt]) => ({
            matched: re instanceof RegExp && re.test(document.title),
            iso: dt instanceof Date ? dt.toISOString() : null,
          }), [/Strict CSP/i, new Date('2026-01-02T03:04:05.000Z')]);
          return { title, rich };
        `,
      });
      if (!cspRes.ok) throw new Error(cspRes.text);
      expect(cspRes.value).toEqual({
        title: 'Strict CSP Page!',
        rich: { matched: true, iso: '2026-01-02T03:04:05.000Z' },
      });

      // 2. PlaywrightLiveHandle scales normalized [0, 1] pointer coordinates to viewport CSS pixels (1280x800).
      await controller.page.evaluate(() => {
        const w = window as unknown as { __clicks?: Array<{ x: number; y: number; shift: boolean }> };
        w.__clicks = [];
        document.addEventListener('click', (e) => {
          w.__clicks!.push({ x: Math.round(e.clientX), y: Math.round(e.clientY), shift: e.shiftKey });
        });
      });
      await liveHandle.dispatchInput({
        kind: 'pointer',
        phase: 'click',
        x: 0.5,
        y: 0.5,
        button: 'left',
        modifiers: ['Shift'],
      });
      const clicks = await controller.page.evaluate(() => (window as unknown as { __clicks: Array<{ x: number; y: number; shift: boolean }> }).__clicks);
      expect(clicks).toEqual([{ x: 640, y: 400, shift: true }]);

      // 3. Per-tab Protected State cannot be wiped by opening & switching tabs, and blocks page.waitForSelector attribute probes.
      const protRes = await engine.run(controller, {
        code: `
          await page.goto(${JSON.stringify(`${baseUrl}/login`)});
          await vault.fill(${JSON.stringify(entry.id)});
          await page.newTab();
          await page.switchTab(0);
          let waitBlocked = false;
          try {
            await page.waitForSelector('input[value^="U"]', { timeout: 50 });
          } catch (e) {
            waitBlocked = String(e).includes('FORM_PROTECTED');
          }
          let evalBlocked = false;
          try {
            await page.evaluate(() => document.getElementById('pass')?.value);
          } catch (e) {
            evalBlocked = String(e).includes('FORM_PROTECTED');
          }
          return { waitBlocked, evalBlocked };
        `,
      });
      if (!protRes.ok) throw new Error(protRes.text);
      expect(protRes.value).toEqual({ waitBlocked: true, evalBlocked: true });
    } finally {
      controller.markClosed();
      await context.close();
    }
  }, 20_000);
});
