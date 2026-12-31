import { createServer, type Server } from 'node:http';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { chromium, type Browser, type BrowserContext, type Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { BrowserConfigSchema } from '../../../config/schema/browser.js';
import {
  browserScreenshotReferencesMediaUri,
  clearConversationBrowserScreenshotUris,
} from '../../../media/session-references.js';
import { BrowserCodeEngine } from '../browser-engine.js';
import { GuardedPageController } from '../guarded-page.js';
import { PlaywrightLiveHandle } from '../playwright-live-handle.js';
import { checkSensitiveScreenshotUrl } from '../screenshot-guard.js';

let server: Server;
let baseUrl = '';
let browser: Browser | null = null;
let tempDir = '';
let prevStateDir: string | undefined;

beforeAll(async () => {
  prevStateDir = process.env.XOPC_STATE_DIR;
  tempDir = mkdtempSync(join(tmpdir(), 'xopc-screenshot-guard-test-'));
  process.env.XOPC_STATE_DIR = tempDir;

  server = createServer((req, res) => {
    const rawUrl = req.url ?? '/';
    const pathname = rawUrl.split('?')[0];

    if (pathname === '/summary') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(`<!doctype html><html><head><title>Order #1024</title></head><body>
        <h1>Order Confirmed</h1>
        <p>Total: $42.00</p>
        <input id="unused-pass" type="password" value="" />
      </body></html>`);
      return;
    }

    if (pathname === '/filled-password') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(`<!doctype html><html><head><title>Account</title></head><body>
        <input id="pw" type="password" value="hunter2" />
      </body></html>`);
      return;
    }

    if (pathname === '/card-form') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(`<!doctype html><html><head><title>Billing</title></head><body>
        <input id="cc" type="text" autocomplete="cc-number" value="4111111111111111" />
      </body></html>`);
      return;
    }

    if (pathname === '/otp-form') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(`<!doctype html><html><head><title>Verify</title></head><body>
        <input id="code" type="text" autocomplete="one-time-code" value="123456" />
      </body></html>`);
      return;
    }

    if (pathname === '/oauth/callback') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end('<!doctype html><html><head><title>OAuth</title></head><body>Done</body></html>');
      return;
    }

    if (pathname === '/strict-csp') {
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Security-Policy': "default-src 'self'; script-src 'none'; style-src 'none'",
      });
      res.end('<!doctype html><html><head><title>Strict CSP</title></head><body><main>Report OK</main></body></html>');
      return;
    }

    if (pathname === '/shadow-password') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(`<!doctype html><html><head><title>Shadow Login</title></head><body>
        <div id="host"></div>
        <script>
          const root = document.getElementById('host').attachShadow({ mode: 'open' });
          root.innerHTML = '<input id="spw" type="password" value="topsecret" />';
        </script>
      </body></html>`);
      return;
    }

    if (pathname === '/iframe-card-host') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(`<!doctype html><html><head><title>Checkout Host</title></head><body>
        <h1>Payment</h1>
        <iframe src="/card-form" width="400" height="200"></iframe>
      </body></html>`);
      return;
    }

    if (pathname === '/tall-page') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end('<!doctype html><html><head><title>Tall Report</title></head><body><div style="height:10500px;background:linear-gradient(#fff,#ccc)">Tall Content</div></body></html>');
      return;
    }

    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end('<!doctype html><html><head><title>Home</title></head><body>Hello</body></html>');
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
  clearConversationBrowserScreenshotUris();
  await browser?.close().catch(() => {});
  await new Promise<void>((resolve) => server?.close(() => resolve()));
  if (prevStateDir === undefined) delete process.env.XOPC_STATE_DIR;
  else process.env.XOPC_STATE_DIR = prevStateDir;
  if (tempDir) rmSync(tempDir, { recursive: true, force: true });
});

async function createSession(taskKey = 'conv-shot-1') {
  if (!browser) throw new Error('Chromium did not launch');
  const context: BrowserContext = await browser.newContext({ viewport: { width: 1024, height: 640 } });
  const page: Page = await context.newPage();
  const config = BrowserConfigSchema.parse({
    enabled: true,
    security: {
      allowedPrivateHosts: ['127.0.0.1'],
      consequentialActions: 'allow',
      crossDomainNavigation: 'allow',
    },
  });
  const liveHandle = new PlaywrightLiveHandle(`sess-${taskKey}`, page);
  const controller = new GuardedPageController({
    taskKey,
    sessionId: `sess-${taskKey}`,
    driverKind: 'playwright',
    context,
    initialPage: page,
    config,
    liveHandle,
  });
  const engine = new BrowserCodeEngine();
  return { context, page, controller, engine };
}

describe('browser key-page screenshot guardrails', () => {
  it('flags payment, oauth, MFA, and internal URLs as sensitive', () => {
    expect(checkSensitiveScreenshotUrl('https://checkout.stripe.com/c/pay/cs_test')).toMatchObject({ allowed: false });
    expect(checkSensitiveScreenshotUrl('https://auth.example.com/oauth2/callback?code=abc')).toMatchObject({ allowed: false });
    expect(checkSensitiveScreenshotUrl('https://app.example.com/settings/2fa')).toMatchObject({ allowed: false });
    expect(checkSensitiveScreenshotUrl('chrome://settings')).toMatchObject({ allowed: false });
    expect(checkSensitiveScreenshotUrl('https://shop.example.com/orders/1024')).toEqual({ allowed: true });
  });

  it('persists key-page screenshots to media://outbound, redacts URL tokens, and cleans up mask style', async () => {
    const { context, controller, engine, page } = await createSession('conv-save-ok');
    try {
      const outcome = await engine.run(controller, {
        code: `
          await page.goto(${JSON.stringify(`${baseUrl}/summary?token=supersecret123`)});
          return await page.screenshot({ save: true, label: 'Order confirmation' });
        `,
      });

      expect(outcome.ok).toBe(true);
      expect(outcome.savedScreenshots).toHaveLength(1);
      const saved = outcome.savedScreenshots![0]!;
      expect(saved.uri).toMatch(/^media:\/\/outbound\/browser-shot-Order-confirmation---.+\.jpg$/);
      expect(saved.label).toBe('Order confirmation');
      expect(saved.url).not.toContain('supersecret123');
      expect(existsSync(saved.path)).toBe(true);
      expect(browserScreenshotReferencesMediaUri('conv-save-ok', saved.uri)).toBe(true);
      expect(browserScreenshotReferencesMediaUri('other-conversation', saved.uri)).toBe(false);

      // Temporary CSS redaction mask must be cleaned up after capture.
      const maskRemaining = await page.evaluate(`Boolean(globalThis.document.getElementById('__xopc_screenshot_redact_mask__'))`);
      expect(maskRemaining).toBe(false);
    } finally {
      await context.close();
    }
  });

  it('rejects arbitrary file paths passed to page.screenshot()', async () => {
    const { context, controller, engine } = await createSession('conv-path-block');
    try {
      const outcome = await engine.run(controller, {
        code: `
          await page.goto(${JSON.stringify(`${baseUrl}/summary`)});
          return await page.screenshot({ path: '/tmp/escape.jpg' });
        `,
      });

      expect(outcome.ok).toBe(false);
      expect(outcome.text).toMatch(/does not accept a file path/i);
      expect(outcome.savedScreenshots).toBeUndefined();
    } finally {
      await context.close();
    }
  });

  it('blocks saving screenshots on sensitive auth URLs and pages with filled password/card/OTP inputs', async () => {
    const { context, controller, engine } = await createSession('conv-sensitive-block');
    try {
      for (const [pathname, expectedCode] of [
        ['/oauth/callback', 'SENSITIVE_AUTH_PATH_BLOCKED'],
        ['/filled-password', 'PASSWORD_INPUT_ACTIVE'],
        ['/shadow-password', 'PASSWORD_INPUT_ACTIVE'],
        ['/card-form', 'PAYMENT_CARD_INPUT_ACTIVE'],
        ['/iframe-card-host', 'PAYMENT_CARD_INPUT_ACTIVE'],
        ['/otp-form', 'OTP_INPUT_ACTIVE'],
      ] as const) {
        const outcome = await engine.run(controller, {
          code: `
            await page.goto(${JSON.stringify(`${baseUrl}${pathname}`)});
            return await page.screenshot({ save: true, label: 'Should block' });
          `,
        });

        expect(outcome.ok).toBe(true);
        expect(outcome.value).toMatchObject({
          ok: false,
          saved: false,
          blocked: true,
          code: expectedCode,
        });
        expect(outcome.savedScreenshots).toBeUndefined();
      }
    } finally {
      await context.close();
    }
  });

  it('enforces per-script and per-run saved screenshot quotas and works on strict CSP pages', async () => {
    const { context, controller, engine } = await createSession('conv-quota');
    try {
      const outcome = await engine.run(controller, {
        code: `
          await page.goto(${JSON.stringify(`${baseUrl}/strict-csp`)});
          const s1 = await page.screenshot({ save: true, label: 'Shot 1' });
          const s2 = await page.screenshot({ save: true, label: 'Shot 2' });
          const s3 = await page.screenshot({ save: true, label: 'Shot 3' });
          return { s1, s2, s3 };
        `,
      });

      expect(outcome.ok, outcome.error?.message).toBe(true);
      expect(outcome.savedScreenshots).toHaveLength(2);
      const val = outcome.value as {
        s1: { saved: boolean };
        s2: { saved: boolean };
        s3: { saved: boolean; blocked: boolean; code: string };
      };
      expect(val.s1.saved).toBe(true);
      expect(val.s2.saved).toBe(true);
      expect(val.s3).toMatchObject({ saved: false, blocked: true, code: 'SCREENSHOT_SCRIPT_QUOTA_EXCEEDED' });

      // Resetting quota allows fresh captures in the next turn.
      controller.resetSavedScreenshotQuota();
      const next = await engine.run(controller, {
        code: `
          await page.goto(${JSON.stringify(`${baseUrl}/tall-page`)});
          return await page.screenshot({ save: true, fullPage: true, label: '订单确认页' });
        `,
      });
      expect(next.ok).toBe(true);
      expect(next.savedScreenshots).toHaveLength(1);
      expect(next.savedScreenshots![0]!.label).toBe('订单确认页');
      // 10,500px page exceeds MAX_FULLPAGE_HEIGHT_PX so it clips instead of unbounded fullPage.
      expect(next.savedScreenshots![0]!.fullPage).toBe(false);
    } finally {
      await context.close();
    }
  });
});
