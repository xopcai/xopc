import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Hono } from 'hono';
import { chromium, type Browser } from 'playwright-core';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { createBrowserRequestInputTool } from '../../agent/tools/browser/tool/browser-request-input-tool.js';
import { createBrowserTakeoverTool } from '../../agent/tools/browser/tool/browser-takeover-tool.js';
import { ConfigSchema } from '../../config/schema.js';
import { registerBrowserInteractionRoutes } from '../../gateway/hono/routes/browser-interactions.js';
import { setGatewayPrincipal } from '../../gateway/security/gateway-principal.js';
import { closeXopcDatabase, openXopcDatabase } from '../../storage/sqlite/connection.js';
import { createConversation } from '../../storage/sqlite/conversation-repository.js';
import { BrowserCodeEngine } from '../engine/browser-engine.js';
import { GuardedPageController } from '../engine/guarded-page.js';
import { PlaywrightLiveHandle } from '../engine/playwright-live-handle.js';
import { BrowserVaultService } from '../vault/browser-vault.js';

const MAC_CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

async function launchTestBrowser(): Promise<Browser> {
  try {
    return await chromium.launch({ headless: true });
  } catch {
    if (existsSync(MAC_CHROME)) {
      return await chromium.launch({ headless: true, executablePath: MAC_CHROME });
    }
    return await chromium.launch({ headless: true, channel: 'chrome' });
  }
}

const tempDirs: string[] = [];
let browser: Browser;
let server: Server;
let baseUrl = '';
let lastSubmission: Record<string, string> = {};

beforeAll(async () => {
  server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    res.setHeader('content-type', 'text/html; charset=utf-8');

    if (url.pathname === '/submitted') {
      lastSubmission = Object.fromEntries(url.searchParams.entries());
      res.end('<!doctype html><html><head><title>Submitted</title></head><body><h1>Welcome</h1></body></html>');
      return;
    }

    if (url.pathname === '/personal') {
      res.end(`<!doctype html><html><head><title>Checkout Info</title></head><body>
        <form id="personal-form" action="/submitted" method="GET">
          <label for="full-name">Full Name</label>
          <input id="full-name" name="name" type="text" />
          <label for="phone-num">Phone Number</label>
          <input id="phone-num" name="phone" type="tel" />
          <button id="save-btn" type="submit">Continue</button>
        </form>
      </body></html>`);
      return;
    }

    if (url.pathname === '/payment') {
      res.end(`<!doctype html><html><head><title>Payment</title></head><body>
        <form id="pay-form">
          <label for="email">Email</label>
          <input id="email" name="email" type="email" />
          <button id="pay-now" type="submit">立即支付 ¥128.00</button>
        </form>
      </body></html>`);
      return;
    }

    res.end(`<!doctype html><html><head><title>Login</title></head><body>
      <form id="login-form" action="/submitted" method="GET">
        <label for="user">Username</label>
        <input id="user" name="username" type="text" autocomplete="username" />
        <label for="pass">Password</label>
        <input id="pass" name="password" type="password" autocomplete="current-password" />
        <button id="submit-login" type="submit">Sign In</button>
      </form>
    </body></html>`);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address() as { port: number };
  baseUrl = `http://127.0.0.1:${addr.port}`;
  browser = await launchTestBrowser();
}, 30_000);

afterAll(async () => {
  await browser?.close().catch(() => {});
  await new Promise<void>((resolve) => server?.close(() => resolve()));
});

afterEach(() => {
  closeXopcDatabase();
  while (tempDirs.length) rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

async function createE2EHarness() {
  const dir = mkdtempSync(join(tmpdir(), 'xopc-browser-e2e-'));
  tempDirs.push(dir);
  openXopcDatabase(join(dir, 'xopc.sqlite'));
  const conv = createConversation({ agentId: 'main', title: 'Browser E2E', sourceChannel: 'webchat' });
  const vault = new BrowserVaultService({ credentialsDir: join(dir, 'vault') });
  const context = await browser.newContext();
  const page = await context.newPage();
  const liveHandle = new PlaywrightLiveHandle('bsess-e2e', {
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
    taskKey: conv.key,
    sessionId: 'bsess-e2e',
    driverKind: 'playwright',
    context,
    initialPage: page,
    liveHandle,
    config: cfg,
    vault,
  });
  await controller.installRouteGuard();
  const engine = new BrowserCodeEngine();

  const recentAutoFills = new Map<string, number>();
  const sessionManager = {
    getActiveSessionSnapshot: async () => ({
      sessionId: 'bsess-e2e',
      url: page.url(),
      title: await page.title().catch(() => ''),
      driver: 'playwright' as const,
      targetGroup: 'managed' as const,
    }),
    hasRecentAutoFill: (taskId: string, origin: string, windowMs = 120_000) => {
      const ts = recentAutoFills.get(`${taskId}:${origin}`);
      return ts !== undefined && Date.now() - ts < windowMs;
    },
    recordAutoFill: (taskId: string, origin: string) => {
      recentAutoFills.set(`${taskId}:${origin}`, Date.now());
    },
    recordTakeover: vi.fn(),
    inspectSecureForm: (_taskId: string, opts: { refs: string[]; submitRef?: string }) => controller.inspectSecureForm(opts),
    verifySecureForm: (_taskId: string, opts: { fillToken: string; handles: string[]; submitHandle?: string }) => controller.verifySecureForm(opts),
    fillSecureForm: (_taskId: string, opts: { fillToken: string; operationId: string; fields: Array<{ handle: string; value: string }>; submitHandle?: string }) => controller.fillSecureForm(opts),
  };

  const kickBrowserInputResume = vi.fn();
  const resumeBrowserAssistance = vi.fn();
  const publishBrowserInteractionEvent = vi.fn();

  const app = new Hono();
  app.use('*', async (c, next) => {
    setGatewayPrincipal(c, {
      principalId: 'owner-e2e',
      label: 'Owner',
      authMethod: 'token',
      role: 'owner',
      scopes: ['sessions.read', 'agents.run', 'gateway.admin'],
    });
    await next();
  });
  registerBrowserInteractionRoutes(app, {
    service: {
      browserVault: vault,
      getBrowserSessionManager: () => sessionManager,
      kickBrowserInputResume,
      resumeBrowserAssistance,
      publishBrowserInteractionEvent,
      managedBrowserLive: {
        takeover: vi.fn().mockResolvedValue({ ownControl: true, controlEpoch: 1 }),
        release: vi.fn().mockReturnValue({ ownControl: false }),
        handback: vi.fn().mockReturnValue({ ownControl: false }),
        status: vi.fn().mockReturnValue({ available: true, browserSessionId: 'bsess-e2e', url: page.url() }),
      },
    } as never,
    strictRateLimitMiddleware: async (_c, next) => {
      await next();
    },
  } as never);

  const requestInputTool = createBrowserRequestInputTool({
    sessionManager: sessionManager as never,
    getTaskId: () => conv.key,
    getVault: () => vault,
    emitFormEvent: (view) => publishBrowserInteractionEvent(conv.key, 'browser_input_form', view),
  });
  const takeoverTool = createBrowserTakeoverTool({
    sessionManager: sessionManager as never,
    getTaskId: () => conv.key,
    emitTakeoverEvent: (view) => publishBrowserInteractionEvent(conv.key, 'browser_takeover', view),
  });

  const observe = async () => {
    const res = await engine.run(controller, { code: 'return await page.observe();' });
    expect(res.ok, res.error?.message).toBe(true);
    return res.value as { elements: Array<{ ref: string; name: string }> };
  };

  return {
    conv,
    vault,
    page,
    controller,
    engine,
    observe,
    app,
    requestInputTool,
    takeoverTool,
    kickBrowserInputResume,
    resumeBrowserAssistance,
    close: () => context.close(),
  };
}

describe('M4 Real-Browser E2E — browser_request_input, browser_takeover & Protected State', () => {
  it('fills a real login page via direct_form, enforces Protected State & autocomplete=off, and replays idempotently', async () => {
    const h = await createE2EHarness();
    try {
      await h.page.goto(`${baseUrl}/`);
      const observed = await h.observe();
      const userRef = observed.elements.find((e) => e.name.includes('Username'))?.ref;
      const passRef = observed.elements.find((e) => e.name.includes('Password'))?.ref;
      expect(userRef).toMatch(/^s1:e\d+$/);
      expect(passRef).toMatch(/^s1:e\d+$/);

      const toolRes = await h.requestInputTool.execute('tc-1', {
        title: '登录本地测试站',
        fields: [
          { ref: userRef, purpose: 'account', label: '用户名', required: true },
          { ref: passRef, purpose: 'password', label: '密码', required: true },
        ],
      });
      const details = toolRes.details as { ok: boolean; status: string; formId: string; mode: string };
      expect(details.ok).toBe(true);
      expect(details.status).toBe('waiting');
      expect(details.mode).toBe('form');

      const startRes = await h.app.request(`/api/browser/input-forms/${details.formId}/start`, { method: 'POST' });
      expect(startRes.status).toBe(200);
      const startJson = (await startRes.json()) as { payload: { fields: Array<{ key: string; purpose: string }> } };
      const accountKey = startJson.payload.fields.find((f) => f.purpose === 'account')!.key;
      const passwordKey = startJson.payload.fields.find((f) => f.purpose === 'password')!.key;

      const idemKey = randomUUID();
      const submitRes = await h.app.request(`/api/browser/input-forms/${details.formId}/submit`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Idempotency-Key': idemKey },
        body: JSON.stringify({
          mode: 'direct',
          values: { [accountKey]: 'joyce@example.com', [passwordKey]: 'S3cr3t-Pass!' },
          saveToVault: true,
        }),
      });
      expect(submitRes.status).toBe(200);
      const submitJson = (await submitRes.json()) as { ok: boolean; payload: { state: string } };
      expect(submitJson.payload.state).toBe('submitted');
      expect(h.kickBrowserInputResume).toHaveBeenCalledTimes(1);

      // Verify real DOM received values and autocomplete="off".
      expect(await h.page.locator('#user').inputValue()).toBe('joyce@example.com');
      expect(await h.page.locator('#pass').inputValue()).toBe('S3cr3t-Pass!');
      expect(await h.page.locator('#pass').getAttribute('autocomplete')).toBe('off');

      // Protected State must block agent script from reading back the filled password!
      const blockedEval = await h.engine.run(h.controller, {
        code: 'return await page.locator("#pass").inputValue();',
      });
      expect(blockedEval.ok).toBe(false);
      expect(blockedEval.error?.message).toMatch(/FORM_PROTECTED|protected/i);

      // Idempotent replay with same Idempotency-Key succeeds without re-filling.
      const replayRes = await h.app.request(`/api/browser/input-forms/${details.formId}/submit`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Idempotency-Key': idemKey },
        body: JSON.stringify({
          mode: 'direct',
          values: { [accountKey]: 'joyce@example.com', [passwordKey]: 'S3cr3t-Pass!' },
        }),
      });
      expect(replayRes.status).toBe(200);
    } finally {
      await h.close();
    }
  }, 20_000);

  it('enforces STALE_REF, SCRIPT_EXECUTED_ON_PAGE, and HIGH_RISK_SUBMIT_BLOCKED on real pages', async () => {
    const h = await createE2EHarness();
    try {
      await h.page.goto(`${baseUrl}/`);
      const firstObs = await h.observe();
      const staleUserRef = firstObs.elements.find((e) => e.name.includes('Username'))!.ref;
      // Second observe increments epoch, invalidating s1:* refs.
      await h.observe();
      const staleRes = await h.requestInputTool.execute('tc-stale', {
        title: 'Stale test',
        fields: [{ ref: staleUserRef, purpose: 'account', label: 'User', required: true }],
      });
      expect((staleRes.details as { error: string }).error).toBe('STALE_REF');

      // Running page.evaluate taints the document for secure forms.
      await h.engine.run(h.controller, { code: 'await page.evaluate(() => document.title);' });
      const freshObs = await h.observe();
      const freshUserRef = freshObs.elements.find((e) => e.name.includes('Username'))!.ref;
      const taintedRes = await h.requestInputTool.execute('tc-taint', {
        title: 'Tainted test',
        fields: [{ ref: freshUserRef, purpose: 'account', label: 'User', required: true }],
      });
      expect((taintedRes.details as { error: string }).error).toBe('SCRIPT_EXECUTED_ON_PAGE');

      // High-risk payment button as submitRef is blocked.
      await h.page.goto(`${baseUrl}/payment`);
      const payObs = await h.observe();
      const emailRef = payObs.elements.find((e) => e.name.includes('Email'))!.ref;
      const payBtnRef = payObs.elements.find((e) => e.name.includes('立即支付'))!.ref;
      const highRiskRes = await h.requestInputTool.execute('tc-pay', {
        title: 'Payment test',
        fields: [{ ref: emailRef, purpose: 'email', label: 'Email', required: true }],
        submitRef: payBtnRef,
      });
      expect((highRiskRes.details as { error: string }).error).toBe('HIGH_RISK_SUBMIT');
    } finally {
      await h.close();
    }
  }, 20_000);

  it('auto-fills unique low-risk auto-policy Vault login and downgrades repeat call within 120s to selection', async () => {
    const h = await createE2EHarness();
    try {
      const origin = new URL(baseUrl).origin;
      h.vault.create({
        origin,
        label: 'Auto Demo',
        username: 'auto-user@example.com',
        password: 'auto-password-99',
        policy: 'auto',
      });

      await h.page.goto(`${baseUrl}/`);
      const obs1 = await h.observe();
      const userRef = obs1.elements.find((e) => e.name.includes('Username'))!.ref;
      const passRef = obs1.elements.find((e) => e.name.includes('Password'))!.ref;

      const autoRes = await h.requestInputTool.execute('tc-auto-1', {
        title: 'Auto login',
        fields: [
          { ref: userRef, purpose: 'account', label: '用户名', required: true },
          { ref: passRef, purpose: 'password', label: '密码', required: true },
        ],
      });
      expect((autoRes.details as { status: string }).status).toBe('auto_filled');
      expect(await h.page.locator('#user').inputValue()).toBe('auto-user@example.com');
      expect(await h.page.locator('#pass').inputValue()).toBe('auto-password-99');

      // Navigating fresh and retrying within 120s downgrades to waiting selection card (anti-loop).
      await h.page.goto(`${baseUrl}/`);
      const obs2 = await h.observe();
      const userRef2 = obs2.elements.find((e) => e.name.includes('Username'))!.ref;
      const passRef2 = obs2.elements.find((e) => e.name.includes('Password'))!.ref;
      const repeatRes = await h.requestInputTool.execute('tc-auto-2', {
        title: 'Repeat login',
        fields: [
          { ref: userRef2, purpose: 'account', label: '用户名', required: true },
          { ref: passRef2, purpose: 'password', label: '密码', required: true },
        ],
      });
      expect((repeatRes.details as { status: string; mode: string }).status).toBe('waiting');
      expect((repeatRes.details as { mode: string }).mode).toBe('selection');
    } finally {
      await h.close();
    }
  }, 20_000);

  it('fills multi-page personal_info via Vault selection + staged page and completes browser_takeover lifecycle', async () => {
    const h = await createE2EHarness();
    try {
      h.vault.createPersonalInfo({ detailKind: 'name', value: '张三', owner: '本人' });
      h.vault.createPersonalInfo({ detailKind: 'phone', value: '13800138000', owner: '本人' });

      await h.page.goto(`${baseUrl}/personal`);
      const obs = await h.observe();
      const nameRef = obs.elements.find((e) => e.name.includes('Full Name'))!.ref;
      const phoneRef = obs.elements.find((e) => e.name.includes('Phone Number'))!.ref;

      const formRes = await h.requestInputTool.execute('tc-pi', {
        title: '填写联系方式',
        fields: [
          { ref: nameRef, purpose: 'name', label: '姓名', required: true },
          { ref: phoneRef, purpose: 'phone', label: '手机号', required: true },
        ],
      });
      const formDetails = formRes.details as { formId: string; mode: string };
      expect(formDetails.mode).toBe('selection');

      const peekRes = await h.app.request(`/api/browser/input-forms/${formDetails.formId}/peek`, { method: 'POST' });
      expect(peekRes.status).toBe(200);
      const peekJson = (await peekRes.json()) as {
        payload: {
          fields: Array<{ key: string; purpose: string }>;
          selectionPages: Array<{ pageId: string; purpose: string; options: Array<{ optionId: string }> }>;
        };
      };
      expect(peekJson.payload.selectionPages).toHaveLength(2);
      const namePage = peekJson.payload.selectionPages.find((p) => p.purpose === 'name')!;
      const phonePage = peekJson.payload.selectionPages.find((p) => p.purpose === 'phone')!;
      const phoneKey = peekJson.payload.fields.find((f) => f.purpose === 'phone')!.key;

      // Stage a custom phone value on page 2.
      const stageRes = await h.app.request(`/api/browser/input-forms/${formDetails.formId}/stage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          pageId: phonePage.pageId,
          values: { [phoneKey]: '13911112222' },
          saveToVault: false,
        }),
      });
      expect(stageRes.status).toBe(200);
      const stageJson = (await stageRes.json()) as { payload: { optionId: string } };

      const submitRes = await h.app.request(`/api/browser/input-forms/${formDetails.formId}/submit`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Idempotency-Key': randomUUID() },
        body: JSON.stringify({
          mode: 'selections',
          selections: [
            { pageId: namePage.pageId, optionId: namePage.options[0]!.optionId },
            { pageId: phonePage.pageId, optionId: stageJson.payload.optionId },
          ],
        }),
      });
      expect(submitRes.status).toBe(200);
      expect(await h.page.locator('#full-name').inputValue()).toBe('张三');
      expect(await h.page.locator('#phone-num').inputValue()).toBe('13911112222');

      // Now test browser_takeover full lifecycle: pending -> controlling -> in_progress -> completed.
      await h.page.goto(`${baseUrl}/payment`);
      const tkRes = await h.takeoverTool.execute('tc-tk', {
        kind: 'payment',
        title: '确认支付',
        message: '请在浏览器中核对金额并完成支付',
        amountText: '¥128.00',
      });
      const tkDetails = tkRes.details as { ok: boolean; assistanceId: string };
      expect(tkDetails.ok).toBe(true);

      const openRes = await h.app.request(`/api/browser/takeover/${tkDetails.assistanceId}/open`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ conversationId: h.conv.key, clientId: 'c1', autoAcquireControl: true }),
      });
      expect(openRes.status).toBe(200);
      expect(((await openRes.json()) as { payload: { takeover: { phase: string } } }).payload.takeover.phase).toBe('controlling');

      const dismissRes = await h.app.request(`/api/browser/takeover/${tkDetails.assistanceId}/dismiss`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ conversationId: h.conv.key, clientId: 'c1' }),
      });
      expect(dismissRes.status).toBe(200);
      expect(((await dismissRes.json()) as { payload: { takeover: { phase: string } } }).payload.takeover.phase).toBe('in_progress');

      const completeRes = await h.app.request(`/api/browser/takeover/${tkDetails.assistanceId}/complete`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ conversationId: h.conv.key, clientId: 'c1' }),
      });
      expect(completeRes.status).toBe(200);
      expect(((await completeRes.json()) as { payload: { takeover: { phase: string } } }).payload.takeover.phase).toBe('completed');
      expect(h.resumeBrowserAssistance).toHaveBeenCalledTimes(1);
    } finally {
      await h.close();
    }
  }, 20_000);
});
