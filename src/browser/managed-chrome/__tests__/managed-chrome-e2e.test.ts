import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { BrowserConfigSchema } from '../../../config/schema/browser.js';
import { BrowserCodeEngine } from '../../engine/browser-engine.js';
import { GuardedPageController } from '../../engine/guarded-page.js';
import { PlaywrightLiveHandle } from '../../engine/playwright-live-handle.js';
import {
  findManagedChromeBinaryForConfig,
  launchManagedChromeSession,
  resolveManagedChromeProfile,
  shutdownAllManagedChrome,
} from '../index.js';

describe('Managed Real Chrome E2E (native CDP + NetworkGuardProxy + Document CDP Guard)', () => {
  let mainServer: Server;
  let oopifServer: Server;
  let mainBaseUrl = '';
  let oopifBaseUrl = '';
  let assetHits = 0;
  let tempDir = '';

  beforeAll(async () => {
    tempDir = mkdtempSync(join(tmpdir(), 'xopc-managed-chrome-e2e-'));

    oopifServer = createServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end('<!doctype html><html><body><p id="oopif-msg">Cross-Origin Frame OK</p></body></html>');
    });
    await new Promise<void>((r) => oopifServer.listen(0, '127.0.0.1', () => r()));
    oopifBaseUrl = `http://127.0.0.1:${(oopifServer.address() as AddressInfo).port}`;

    mainServer = createServer((req, res) => {
      const url = req.url ?? '/';
      if (url === '/asset.js') {
        assetHits += 1;
        res.writeHead(200, {
          'Content-Type': 'application/javascript',
          'Cache-Control': 'public, max-age=3600',
        });
        res.end('window.__cachedAsset = true;');
        return;
      }
      if (url === '/worker.js') {
        res.writeHead(200, { 'Content-Type': 'application/javascript' });
        res.end('self.onmessage = (e) => self.postMessage("pong:" + e.data);');
        return;
      }
      if (url === '/api/fare') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ train: 'G101', accessToken: 'real_chrome_secret_xyz' }));
        return;
      }
      if (url === '/popup') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end('<!doctype html><html><head><title>Popup Tab</title></head><body><h1>Popup Loaded</h1></body></html>');
        return;
      }
      if (url === '/redirect-payment') {
        res.writeHead(302, { Location: 'https://checkout.stripe.com/c/pay/test' });
        res.end();
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(`<!doctype html><html><head><title>Managed Chrome E2E</title><script src="/asset.js"></script></head><body>
        <h1>Real Chrome Fixture</h1>
        <a id="open-popup" href="/popup" target="_blank">Open Popup</a>
        <button id="fetch-btn" type="button" onclick="fetch('/api/fare').then(r=>r.json()).then(d=>{document.getElementById('api-out').textContent=d.train;})">Fetch</button>
        <div id="worker-out">pending</div>
        <div id="api-out">idle</div>
        <iframe id="oopif" src="${oopifBaseUrl}/"></iframe>
        <script>
          const w = new Worker('/worker.js');
          w.onmessage = (e) => { document.getElementById('worker-out').textContent = e.data; };
          w.postMessage('ping');
        </script>
      </body></html>`);
    });
    await new Promise<void>((r) => mainServer.listen(0, '127.0.0.1', () => r()));
    mainBaseUrl = `http://127.0.0.1:${(mainServer.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    await shutdownAllManagedChrome();
    await new Promise<void>((r) => mainServer.close(() => r()));
    await new Promise<void>((r) => oopifServer.close(() => r()));
    rmSync(tempDir, { recursive: true, force: true });
  });

  it.skipIf(process.platform === 'win32')('ignores the previous DevTools endpoint when a persistent profile starts slowly', async () => {
    const config = BrowserConfigSchema.parse({
      enabled: true,
      driver: { kind: 'managed_chrome', windowMode: 'headless' },
      profile: { storage: 'named', name: 'stale-devtools' },
    });
    const binary = await findManagedChromeBinaryForConfig(config);
    if (!binary) return;

    const sessionId = 'stale-devtools-regression';
    const profile = resolveManagedChromeProfile(config, sessionId, tempDir);
    mkdirSync(profile.userDataDir, { recursive: true });
    writeFileSync(join(profile.userDataDir, 'DevToolsActivePort'), '1\n/devtools/browser/old\n');
    const delayedChrome = join(tempDir, 'delayed-chrome');
    const executable = binary.executablePath.replaceAll("'", "'\\''");
    writeFileSync(delayedChrome, `#!/bin/sh\nsleep 0.3\nexec '${executable}' "$@"\n`, { mode: 0o700 });

    const managed = await launchManagedChromeSession({
      sessionId,
      config,
      binary: { ...binary, executablePath: delayedChrome },
      profileBaseDir: tempDir,
      idleTtlMs: 0,
    });
    try {
      expect(await managed.browser.version()).toMatch(/\d+\.\d+/);
      expect(managed.instance.wsEndpoint).not.toContain('/devtools/browser/old');
    } finally {
      await managed.close();
    }
  }, 30_000);

  it('connects to real Chrome over native CDP with full HTTP cache, Worker, iframe, target=_blank, SSRF 403, and payment takeover', async () => {
    const config = BrowserConfigSchema.parse({
      enabled: true,
      driver: {
        kind: 'managed_chrome',
        windowMode: 'headless',
        startMinimized: true,
        channel: 'auto',
      },
      profile: { storage: 'temporary' },
      security: {
        allowedPrivateHosts: ['127.0.0.1'],
        domainPolicy: { mode: 'open', protectedPaymentPatterns: true },
      },
    });

    const binary = await findManagedChromeBinaryForConfig(config);
    if (!binary) {
      // Skip only on environments with no Chrome/Edge/Brave/Chromium installed.
      return;
    }

    assetHits = 0;
    const managed = await launchManagedChromeSession({
      sessionId: 'e2e-real-chrome-1',
      config,
      binary,
      windowMode: 'headless',
      profileBaseDir: tempDir,
      idleTtlMs: 0,
    });

    const liveHandle = new PlaywrightLiveHandle(managed.sessionId, {
      getPage: () => controller.page,
      getTabs: () => controller.getTabsSummary(),
      getActiveTabId: () => controller.getActiveTabId(),
    });
    const controller = new GuardedPageController({
      taskKey: 'conv-e2e-chrome',
      sessionId: managed.sessionId,
      driverKind: 'playwright',
      nativeSubresourceGuard: true,
      context: managed.context,
      initialPage: managed.initialPage,
      config,
      liveHandle,
    });
    await controller.installRouteGuard();
    const engine = new BrowserCodeEngine();

    try {
      const firstRun = await engine.run(controller, {
        code: `
          await page.goto(${JSON.stringify(mainBaseUrl)}, { waitUntil: 'load' });
          await page.waitForSelector('#worker-out');
          const obs = await page.observe({ som: true });
          const fetchRef = obs.elements.find(e => e.name === 'Fetch')?.ref;
          const popupRef = obs.elements.find(e => e.name === 'Open Popup')?.ref;
          const webdriver = await page.evaluate(() => navigator.webdriver);
          const workerText = await page.locator('#worker-out').textContent();
          const frameText = await page.frameLocator('#oopif').locator('#oopif-msg').textContent();
          await page.ref(fetchRef).click();
          await page.waitForSettled({ quietMs: 120, timeoutMs: 3000 });
          const apiOut = await page.locator('#api-out').textContent();
          const netLog = await page.networkLog({ urlIncludes: '/api/fare', includeBody: true });
          const ssrfBlocked = await page.evaluate(async () => {
            try {
              const res = await fetch('http://169.254.169.254/latest/meta-data/');
              return res.status === 403;
            } catch {
              return true;
            }
          });
          await page.ref(popupRef).click();
          await page.waitForTimeout(200);
          const tabs = await page.tabs();
          return { webdriver, workerText, frameText, apiOut, netLog, ssrfBlocked, tabCount: tabs.length };
        `,
      });
      if (!firstRun.ok) throw new Error(firstRun.text);
      expect(firstRun.images.length).toBe(1);
      expect(firstRun.factsHeader).toContain('[Delta:');
      const val = firstRun.value as {
        webdriver: boolean;
        workerText: string;
        frameText: string;
        apiOut: string;
        netLog: Array<{ bodyPreview?: string }>;
        ssrfBlocked: boolean;
        tabCount: number;
      };

      expect(val.webdriver).toBe(false);
      expect(val.workerText).toBe('pong:ping');
      expect(val.frameText).toBe('Cross-Origin Frame OK');
      expect(val.apiOut).toBe('G101');
      expect(val.netLog[0]?.bodyPreview).toContain('G101');
      expect(val.netLog[0]?.bodyPreview).not.toContain('real_chrome_secret_xyz');
      expect(val.netLog[0]?.bodyPreview).toContain('[REDACTED]');
      expect(val.ssrfBlocked).toBe(true);
      expect(val.tabCount).toBe(2);
      expect(assetHits).toBe(1);

      // Reload must hit real Chrome's HTTP cache (assetHits stays 1).
      const secondRun = await engine.run(controller, {
        code: `
          await page.goto(${JSON.stringify(mainBaseUrl)}, { waitUntil: 'load' });
          return await page.evaluate(() => Boolean(window.__cachedAsset));
        `,
      });
      expect(secondRun.ok).toBe(true);
      expect(secondRun.value).toBe(true);
      expect(assetHits).toBe(1);

      // 302 redirect to hosted Stripe payment must be blocked and trigger payment takeover.
      const paymentRun = await engine.run(controller, {
        code: `await page.goto(${JSON.stringify(`${mainBaseUrl}/redirect-payment`)}, { waitUntil: 'load' });`,
      });
      expect(paymentRun.ok).toBe(false);
      expect(paymentRun.takeover?.category).toBe('payment');
    } finally {
      controller.markClosed();
      await liveHandle.dispose();
      await managed.close();
    }
  }, 30_000);
});
