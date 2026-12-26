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

      // 3. Password inputValue is redacted + sensitive upload blocked + consequential submit triggers approval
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
          let submitErr = '';
          try {
            await page.locator('#submit-btn').click();
          } catch (e) {
            submitErr = String(e.message || e);
          }
          return { readBack, uploadErr, submitErr };
        `,
      });
      if (!r.ok) throw new Error(r.text);
      expect(r.ok).toBe(true);
      expect(r.value).toMatchObject({
        readBack: '[REDACTED]',
      });
      expect((r.value as { uploadErr: string }).uploadErr).toMatch(/sensitive/i);
      expect((r.value as { submitErr: string }).submitErr).toMatch(/declined/i);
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
          const pwdReadBack = await page.getByLabel('Password').inputValue();
          return { list, filled, pwdReadBack };
        `,
      });
      if (!r.ok) throw new Error(r.text);
      expect(r.ok).toBe(true);
      expect(r.value).toMatchObject({
        filled: { filledUsername: true, filledPassword: true },
        pwdReadBack: '[REDACTED]',
      });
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
});
