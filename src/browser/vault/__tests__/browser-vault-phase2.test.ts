import { createServer, type Server } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, type Browser } from 'playwright-core';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { ConfigSchema } from '../../../config/schema.js';
import { BrowserCodeEngine } from '../../engine/browser-engine.js';
import { GuardedPageController, type ApprovalRequest } from '../../engine/guarded-page.js';
import { PlaywrightLiveHandle } from '../../engine/playwright-live-handle.js';
import { BrowserVaultService } from '../browser-vault.js';

const tempDirs: string[] = [];
let browser: Browser;
let server: Server;
let baseUrl = '';

beforeAll(async () => {
  server = createServer((req, res) => {
    res.setHeader('content-type', 'text/html; charset=utf-8');
    if (req.url === '/other') {
      res.end('<!doctype html><html><head><title>Other</title></head><body><h1>Other</h1></body></html>');
      return;
    }
    res.end(`<!doctype html><html><head><title>Login</title></head><body>
      <form id="login">
        <label for="user">Username</label><input id="user" name="username" type="text" autocomplete="username" />
        <label for="pass">Password</label><input id="pass" name="password" type="password" autocomplete="current-password" />
        <button type="submit">Sign In</button>
      </form>
    </body></html>`);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address() as { port: number };
  baseUrl = `http://127.0.0.1:${addr.port}`;
  browser = await chromium.launch({ headless: true });
}, 30_000);

afterAll(async () => {
  await browser?.close().catch(() => {});
  await new Promise<void>((resolve) => server?.close(() => resolve()));
});

afterEach(() => {
  while (tempDirs.length) rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

async function createVaultEngine(requestApproval?: (req: ApprovalRequest) => Promise<boolean | 'approved' | 'waiting' | 'denied'>) {
  const dir = mkdtempSync(join(tmpdir(), 'xopc-vault-p2-'));
  tempDirs.push(dir);
  const vault = new BrowserVaultService({ credentialsDir: dir });
  const context = await browser.newContext();
  const page = await context.newPage();
  const liveHandle = new PlaywrightLiveHandle('sess-vault', {
    getPage: () => page,
    getTabs: () => [],
    getActiveTabId: () => undefined,
  });
  const cfg = ConfigSchema.parse({
    browser: {
      enabled: true,
      security: { allowedPrivateHosts: ['127.0.0.1'], consequentialActions: 'allow' },
    },
  }).browser;
  const controller = new GuardedPageController({
    taskKey: 'conv-vault-p2',
    sessionId: 'sess-vault',
    driverKind: 'playwright',
    context,
    initialPage: page,
    liveHandle,
    config: cfg,
    vault,
    requestApproval,
  });
  await controller.installRouteGuard();
  const engine = new BrowserCodeEngine();
  return {
    vault,
    context,
    page,
    run: (code: string) => engine.run(controller, { code }),
    close: () => context.close(),
  };
}

describe('Browser Vault Phase 2 — Agent-blind autofill & Sentinel approval', () => {
  it('blocks TOCTOU credential mutation during approval, enforces manual_only/ask/auto policies, and never leaks passwords', async () => {
    const origin = new URL(baseUrl).origin;
    const secret = 'UltraSecret12306Pass!';
    const autoSecret = 'AutoFillSecretPassword!';

    let approvalHandler: (req: ApprovalRequest) => Promise<boolean | 'approved' | 'waiting' | 'denied'> = async () => false;
    const requestApproval = vi.fn((req: ApprovalRequest) => approvalHandler(req));
    const f = await createVaultEngine(requestApproval);

    try {
      const askEntry = f.vault.create({
        origin,
        label: 'Main Login',
        username: '13812348888',
        password: secret,
        policy: 'ask',
      });
      const manualEntry = f.vault.create({
        origin,
        label: 'Manual Login',
        username: '13900001111',
        password: 'ManualOnlyPassword!',
        policy: 'manual_only',
      });
      const autoEntry = f.vault.create({
        origin,
        label: 'Auto Login',
        username: '13799998888',
        password: autoSecret,
        policy: 'auto',
      });

      // 1. Navigate & vault.list() returns masked metadata only — zero passwords.
      const listRes = await f.run(`
        await page.goto(${JSON.stringify(baseUrl + '/login')});
        return await vault.list();
      `);
      expect(listRes.ok).toBe(true);
      expect(listRes.text).toContain(askEntry.id);
      expect(listRes.text).not.toContain(secret);
      expect(listRes.text).not.toContain(autoSecret);
      expect(listRes.text).not.toContain('ManualOnlyPassword!');

      // 2. manual_only triggers uncatchable takeover interrupt and never fills.
      const manualRes = await f.run(`
        try {
          await vault.fill(${JSON.stringify(manualEntry.id)});
        } catch {
          return 'swallowed';
        }
      `);
      expect(manualRes.ok).toBe(false);
      expect(manualRes.takeover?.category).toBe('login');
      expect(await f.page.locator('#pass').inputValue()).toBe('');

      // 3a. ask entry returning 'waiting' suspends cleanly with APPROVAL_WAITING (not a bogus decline).
      approvalHandler = async () => 'waiting';
      const waitingRes = await f.run(`return await vault.fill(${JSON.stringify(askEntry.id)});`);
      expect(waitingRes.ok).toBe(false);
      expect(waitingRes.error?.code).toBe('APPROVAL_WAITING');
      expect(waitingRes.takeover).toBeUndefined();
      expect(await f.page.locator('#pass').inputValue()).toBe('');

      // 3b. ask entry: denied transitions into TAKEOVER_REQUIRED and records denied audit.
      approvalHandler = async () => 'denied';
      const deniedRes = await f.run(`return await vault.fill(${JSON.stringify(askEntry.id)});`);
      expect(deniedRes.ok).toBe(false);
      expect(deniedRes.error?.code).toBe('TAKEOVER_REQUIRED');
      expect(deniedRes.takeover?.category).toBe('login');
      expect(deniedRes.text).toContain('declined');
      expect(await f.page.locator('#pass').inputValue()).toBe('');
      expect(f.vault.listAudit(10).some((e) => e.action === 'denied' && e.credentialId === askEntry.id)).toBe(true);

      // 4. ask entry: TOCTOU mutation during approval aborts fill.
      approvalHandler = async () => {
        f.vault.update(askEntry.id, { username: 'mutated', policy: 'manual_only' });
        return true;
      };
      const toctouRes = await f.run(`return await vault.fill(${JSON.stringify(askEntry.id)});`);
      expect(toctouRes.ok).toBe(false);
      expect(toctouRes.text).toContain('changed while waiting for approval');
      expect(await f.page.locator('#pass').inputValue()).toBe('');

      // 5. ask entry (fresh): approved fills username+password and never leaks secret.
      const freshAsk = f.vault.create({
        origin,
        label: 'Fresh Ask',
        username: 'alice@example.com',
        password: secret,
        policy: 'ask',
      });
      approvalHandler = async () => true;
      const approvedRes = await f.run(`return await vault.fill(${JSON.stringify(freshAsk.id)});`);
      expect(approvedRes.ok).toBe(true);
      expect(JSON.stringify(approvedRes)).not.toContain(secret);
      expect(await f.page.locator('#user').inputValue()).toBe('alice@example.com');
      expect(await f.page.locator('#pass').inputValue()).toBe(secret);

      // 6. auto entry fills directly without invoking requestApproval.
      requestApproval.mockClear();
      const autoRes = await f.run(`return await vault.fill(${JSON.stringify(autoEntry.id)});`);
      expect(autoRes.ok).toBe(true);
      expect(requestApproval).not.toHaveBeenCalled();
      expect(JSON.stringify(autoRes)).not.toContain(autoSecret);
      expect(await f.page.locator('#user').inputValue()).toBe('13799998888');
      expect(await f.page.locator('#pass').inputValue()).toBe(autoSecret);

      // 7. Cross-origin credential is refused.
      const otherOriginEntry = f.vault.create({
        origin: 'https://other.example.com',
        label: 'Other Site',
        username: 'bob',
        password: 'OtherSecretPassword!',
        policy: 'auto',
      });
      const crossRes = await f.run(`return await vault.fill(${JSON.stringify(otherOriginEntry.id)});`);
      expect(crossRes.ok).toBe(false);
      expect(JSON.stringify(crossRes)).not.toContain('OtherSecretPassword!');
    } finally {
      await f.close();
    }
  }, 30_000);
});
