import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, type Browser } from 'playwright-core';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import { BrowserConfigSchema } from '../../../config/schema/browser.js';
import { BrowserCodeEngine } from '../../engine/browser-engine.js';
import { GuardedPageController } from '../../engine/guarded-page.js';
import { PlaywrightLiveHandle } from '../../engine/playwright-live-handle.js';
import { isPlaybookDrifted, SitePlaybookStore } from '../playbook-store.js';

describe('SitePlaybookStore (procedural site memory, secret guard, drift self-healing)', () => {
  const dirs: string[] = [];

  afterEach(() => {
    for (const d of dirs.splice(0)) {
      rmSync(d, { recursive: true, force: true });
    }
  });

  function makeStore() {
    const dir = mkdtempSync(join(tmpdir(), 'xopc-playbooks-'));
    dirs.push(dir);
    return new SitePlaybookStore(dir);
  }

  it('persists origin-scoped playbooks, tracks drift across consecutive failures, and self-heals on save()', () => {
    const store = makeStore();
    const v1 = store.save({
      origin: 'https://kyfw.12306.cn',
      name: '12306 查票',
      description: 'Search train tickets by origin, destination, and date',
      entryUrl: 'https://kyfw.12306.cn/otn/leftTicket/init?token=secret_query',
      hints: ['Requires QR login via user.takeover', 'Click outside date picker before pressing search'],
      recipe: 'await page.observe();',
    });

    expect(v1.version).toBe(1);
    expect(v1.entryUrl).not.toContain('secret_query');
    expect(isPlaybookDrifted(v1)).toBe(false);

    // 1 success, then 2 consecutive failures -> marked DRIFTED.
    const afterOk = store.reportOutcome(v1.id, { ok: true })!;
    expect(afterOk.stats.successCount).toBe(1);
    expect(isPlaybookDrifted(afterOk)).toBe(false);

    const fail1 = store.reportOutcome(v1.id, { ok: false, error: 'Selector #search timed out' })!;
    expect(fail1.stats.consecutiveFailures).toBe(1);
    expect(isPlaybookDrifted(fail1)).toBe(false);

    const fail2 = store.reportOutcome(v1.id, { ok: false, error: 'Selector #search timed out' })!;
    expect(fail2.stats.consecutiveFailures).toBe(2);
    expect(fail2.stats.lastStatus).toBe('drifted');
    expect(isPlaybookDrifted(fail2)).toBe(true);

    // Self-healing update bumps version and resets drift state.
    const healed = store.save({
      id: v1.id,
      origin: 'https://kyfw.12306.cn',
      name: '12306 查票',
      description: 'Updated after 12306 UI refresh',
      hints: ['Use page.ref() on Query button'],
      recipe: 'const obs = await page.observe();',
    });
    expect(healed.version).toBe(2);
    expect(healed.stats.consecutiveFailures).toBe(0);
    expect(healed.stats.lastStatus).toBe('ok');
    expect(isPlaybookDrifted(healed)).toBe(false);

    expect(store.list('https://kyfw.12306.cn')).toHaveLength(1);
    expect(store.delete(v1.id)).toBe(true);
    expect(store.list('https://kyfw.12306.cn')).toHaveLength(0);
  });

  it('refuses to store hardcoded passwords, API keys, or JWTs in playbooks', () => {
    const store = makeStore();
    expect(() =>
      store.save({
        origin: 'https://example.com',
        name: 'Bad Recipe 1',
        recipe: `await page.locator('#password').fill('MySecretPass123');`,
      }),
    ).toThrow(/hardcoded secret|password/i);

    expect(() =>
      store.save({
        origin: 'https://example.com',
        name: 'Bad Recipe 2',
        hints: ['Use api_key="sk-ant-123456789012345678901234567890"'],
      }),
    ).toThrow(/hardcoded secret|password/i);
  });

  describe('QuickJS-WASM sandbox integration + automatic [Delta: Playbooks: ...] recall', () => {
    let server: Server;
    let baseUrl = '';
    let browser: Browser;
    let pbDir = '';

    beforeAll(async () => {
      pbDir = mkdtempSync(join(tmpdir(), 'xopc-playbooks-sandbox-'));
      server = createServer((_req, res) => {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end('<!doctype html><html><head><title>Portal</title></head><body><button id="go">Export</button></body></html>');
      });
      await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
      baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      browser = await chromium.launch({ headless: true });
    }, 30_000);

    afterAll(async () => {
      await browser?.close();
      await new Promise<void>((r) => server?.close(() => r()));
      rmSync(pbDir, { recursive: true, force: true });
    });

    it('exposes playbooks.* in sandbox and surfaces saved playbooks automatically in [Delta] upon navigation', async () => {
      const store = new SitePlaybookStore(pbDir);
      const context = await browser.newContext();
      const page = await context.newPage();
      const config = BrowserConfigSchema.parse({
        enabled: true,
        security: { allowedPrivateHosts: ['127.0.0.1'] },
      });
      const liveHandle = new PlaywrightLiveHandle('sess-pb', {
        getPage: () => page,
        getTabs: () => controller.getTabsSummary(),
        getActiveTabId: () => controller.getActiveTabId(),
      });
      const controller = new GuardedPageController({
        taskKey: 'conv-pb',
        sessionId: 'sess-pb',
        driverKind: 'playwright',
        context,
        initialPage: page,
        config,
        liveHandle,
        playbooks: store,
      });
      await controller.installRouteGuard();
      const engine = new BrowserCodeEngine();

      try {
        // Turn 1: agent learns and saves a playbook for this origin.
        const r1 = await engine.run(controller, {
          code: `
            await page.goto(${JSON.stringify(baseUrl)}, { waitUntil: 'load' });
            const saved = await playbooks.save({
              id: 'portal-export',
              name: 'Portal Export',
              description: 'Click Export button',
              hints: ['Use page.ref on Export button'],
              recipe: 'const obs = await page.observe();',
            });
            await playbooks.report(saved.id, { ok: true });
            return await playbooks.get(saved.id);
          `,
        });
        if (!r1.ok) throw new Error(r1.text);
        expect((r1.value as { id: string; stats: { successCount: number } }).id).toBe('portal-export');
        expect((r1.value as { stats: { successCount: number } }).stats.successCount).toBe(1);

        // Turn 2: navigating back from about:blank automatically surfaces the saved playbook in [Delta: ...]!
        await page.goto('about:blank');
        const r2 = await engine.run(controller, {
          code: `
            await page.goto(${JSON.stringify(baseUrl)}, { waitUntil: 'load' });
            return await playbooks.list();
          `,
        });
        if (!r2.ok) throw new Error(r2.text);
        expect(r2.factsHeader).toContain('Playbooks: "Portal Export" (id=portal-export, v1, ok=1)');
        expect((r2.value as Array<{ id: string }>).map((p) => p.id)).toEqual(['portal-export']);
      } finally {
        controller.markClosed();
        await liveHandle.dispose();
        await context.close();
      }
    }, 20_000);
  });
});
