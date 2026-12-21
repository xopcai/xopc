import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { build } from 'esbuild';
import type { BrowserContext } from 'playwright-core';

const { chromium } = createRequire(import.meta.url)('playwright-core') as typeof import('playwright-core');
const root = await mkdtemp(join(tmpdir(), 'xopc-chrome-isolation-'));
const extension = join(root, 'extension');
await mkdir(extension);
await writeFile(join(extension, 'manifest.json'), JSON.stringify({
  manifest_version: 3, name: 'xopc isolated browser fixture', version: '1.0.0',
  permissions: ['debugger', 'tabs', 'storage', 'scripting', 'sidePanel'],
  host_permissions: ['http://127.0.0.1/*'],
  action: {},
  background: { service_worker: 'background.js' },
}));
await build({
  stdin: {
    contents: `import * as cdp from './packages/browser-ext/src/cdp.ts';
      globalThis.fixtureCdp = cdp;`,
    resolveDir: resolve('.'), loader: 'ts',
  },
  bundle: true,
  outfile: join(extension, 'background.js'),
});

const site = createServer((request, response) => {
  const name = request.url === '/a' ? 'A' : 'B';
  response.writeHead(200, { 'Content-Type': 'text/html', 'Set-Cookie': 'xopc_profile_fixture=shared; Path=/' })
    .end(`<!doctype html><title>Window ${name}</title><button onclick="this.textContent='Done ${name}'">Action ${name}</button>`);
});
site.listen(0, '127.0.0.1');
await once(site, 'listening');
const address = site.address();
assert(address && typeof address !== 'string');
let context: BrowserContext | undefined;
try {
  context = await chromium.launchPersistentContext(join(root, 'profile'), {
    channel: 'chromium', headless: true,
    args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`,
      '--disable-features=WebRtcHideLocalIpsWithMdns'],
  });
  const origin = `http://127.0.0.1:${address.port}`;
  const worker = context.serviceWorkers().find(item => item.url().endsWith('/background.js'))
    ?? await context.waitForEvent('serviceworker', { predicate: item => item.url().endsWith('/background.js'), timeout: 15_000 });
  const deadline = setTimeout(() => void context?.close(), 35_000);
  const result = await worker.evaluate(async origin => {
    const cdp = (globalThis as unknown as { fixtureCdp: {
      ensureAttached(tabId: number): Promise<void>;
      isControlPaused(): Promise<boolean>;
      pauseControl(): Promise<void>;
      resumeControl(): Promise<void>;
      pauseTabControl(tabId: number): Promise<void>;
      resumeTabControl(tabId: number): Promise<void>;
      evaluate(tabId: number, expression: string): Promise<unknown>;
    } }).fixtureCdp;
    const ids: Array<{ windowId: number; tabId: number }> = [];
    for (const path of ['/a', '/b']) {
      const created = await chrome.windows.create({ url: origin + path, focused: false });
      const tabId = created?.tabs?.[0]?.id;
      if (tabId == null || created?.id == null) throw new Error('Fixture window did not open');
      for (let attempt = 0; ; attempt++) {
        if ((await chrome.tabs.get(tabId)).status === 'complete') break;
        if (attempt === 49) throw new Error('Fixture page did not finish loading');
        await new Promise(resolve => setTimeout(resolve, 50));
      }
      ids.push({ windowId: created.id, tabId });
    }
    const [a, b] = ids;
    if (!a || !b || a.windowId === b.windowId) throw new Error('Expected separate browser windows');
    const aTab = a.tabId;
    const bTab = b.tabId;
    await cdp.ensureAttached(aTab);
    await cdp.ensureAttached(bTab);
    const aTitle = await cdp.evaluate(aTab, 'document.title');
    const bTitle = await cdp.evaluate(bTab, 'document.title');
    const sharedCookie = await cdp.evaluate(bTab, 'document.cookie');
    await cdp.pauseTabControl(aTab);
    const blockedTab = await cdp.evaluate(aTab, 'document.title').then(() => false, (error: Error) => error.message.includes('BROWSER_CONTROL_REVOKED'));
    const otherTab = await cdp.evaluate(bTab, 'document.title');
    await cdp.resumeTabControl(aTab);
    const resumedTab = await cdp.evaluate(aTab, 'document.title');
    await chrome.windows.remove(a.windowId);
    const afterClose = await cdp.evaluate(bTab, 'document.querySelector("button").click(); document.querySelector("button").textContent');
    const pausedAfterClose = await cdp.isControlPaused();
    await Promise.race([cdp.pauseControl(), new Promise((_, reject) => setTimeout(() => reject(new Error('Chrome fixture stalled during pause')), 8000))]);
    const blockedByPause = await cdp.evaluate(bTab, 'document.title').then(() => false, (error: Error) => error.message.includes('BROWSER_CONTROL_REVOKED'));
    await Promise.race([cdp.resumeControl(), new Promise((_, reject) => setTimeout(() => reject(new Error('Chrome fixture stalled during resume')), 8000))]);
    const afterResume = await Promise.race([cdp.evaluate(bTab, 'document.title'), new Promise((_, reject) => setTimeout(() => reject(new Error('Chrome fixture stalled during reattach')), 8000))]);
    return { aTitle, bTitle, sharedCookie, blockedTab, otherTab, resumedTab, afterClose, pausedAfterClose, blockedByPause, afterResume };
  }, origin).finally(() => clearTimeout(deadline));
  assert.deepEqual(result, {
    aTitle: 'Window A', bTitle: 'Window B', sharedCookie: 'xopc_profile_fixture=shared', afterClose: 'Done B',
    blockedTab: true, otherTab: 'Window B', resumedTab: 'Window A',
    pausedAfterClose: false, blockedByPause: true, afterResume: 'Window B',
  });
  console.log(JSON.stringify({ passed: true, checks: [
    'distinct windows using the same profile', 'closing A preserves actual CDP control of B',
    'explicit Chrome pause blocks dispatch and resume restores control',
    'pausing one tab leaves the other tab controllable and restores the original tab on resume',
  ] }));
} finally {
  await context?.close();
  site.closeAllConnections();
  await new Promise<void>(resolve => site.close(() => resolve()));
  await rm(root, { recursive: true, force: true });
}
