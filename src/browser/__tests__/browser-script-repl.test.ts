import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { chromium } from 'playwright-core';
import type {
  BrowserControlResult,
  BrowserObservation,
} from '@xopcai/browser-control-contract';

import { ConfigSchema, type Config } from '../../config/schema.js';
import { decodeBrowserUseInput } from '../../agent/tools/browser/tool/schemas.js';
import type { BrowserDriver, BrowserPrimitiveInput } from '../drivers/browser-driver.js';
import { PlaywrightDriver } from '../drivers/playwright-driver.js';
import { formatBrowserDomQuery, formatBrowserScriptResult } from '../observation/format.js';
import { BrowserRuntime } from '../runtime/browser-runtime.js';

function makeBrowserConfig(overrides: Partial<Config['browser']['security']> = {}): Config['browser'] {
  const base = ConfigSchema.parse({}).browser;
  return {
    ...base,
    enabled: true,
    security: {
      ...base.security,
      ...overrides,
    },
  };
}

function makeFakeDriver(options: {
  initialUrl?: string;
  onPerform?: (input: BrowserPrimitiveInput) => BrowserControlResult | undefined;
} = {}): BrowserDriver & { calls: string[] } {
  let rev = 1;
  let url = options.initialUrl ?? 'https://example.test/start';
  const calls: string[] = [];

  const obs = (): BrowserObservation => ({
    sessionId: 'sess-1',
    tabId: 'tab-1',
    revision: rev,
    documentId: 'doc-1',
    url,
    title: 'Test Page',
    nodes: [
      { ref: 'xopc-e1', role: 'textbox', name: 'Search', states: [] },
      { ref: 'xopc-e2', role: 'button', name: 'Go', states: [] },
    ],
    textExcerpt: 'Sample page text',
    changes: { added: [], changed: [], removed: [] },
  });

  return {
    kind: 'playwright',
    calls,
    async connect() {},
    async disconnect() {},
    async createSession() {},
    async closeSession() {},
    async navigate(_sid, input) {
      calls.push(`navigate:${input.url}`);
      url = input.url;
      rev += 1;
      return { ok: true, receipt: { action: 'navigate', risk: 'read', durationMs: 1, verified: true, observation: obs() } };
    },
    async observe() {
      calls.push('observe');
      rev += 1;
      return obs();
    },
    async perform(_sid, input) {
      calls.push(`${input.action}${'ref' in input && input.ref ? `:${input.ref}` : ''}`);
      const custom = options.onPerform?.(input);
      if (custom) return custom;
      if (input.action === 'click' && input.ref === 'missing') {
        return { ok: false, error: { code: 'TARGET_NOT_FOUND', message: 'Element missing not found.' } };
      }
      if (input.action === 'query_dom') {
        return {
          ok: true,
          receipt: {
            action: 'query_dom',
            risk: 'read',
            durationMs: 1,
            verified: true,
            domQuery: {
              sessionId: 'sess-1',
              tabId: 'tab-1',
              revision: rev,
              url,
              title: 'Test Page',
              selector: input.selector,
              totalMatched: 1,
              returnedCount: 1,
              items: [{ text: 'Card 1', ref: 'xopc-e2' }],
            },
          },
        };
      }
      rev += 1;
      return { ok: true, receipt: { action: input.action, risk: 'draft', durationMs: 1, verified: true, observation: obs() } };
    },
    async tabs() {
      calls.push('tabs');
      return { ok: true, receipt: { action: 'tabs', risk: 'read', durationMs: 1, verified: true, tabs: [{ id: 'tab-1', url, title: 'Test Page', active: true }] } };
    },
  };
}

describe('BrowserScriptRepl security, isolation, and state persistence', () => {
  it('blocks all host globals and sandbox escape vectors', async () => {
    const driver = makeFakeDriver();
    const runtime = new BrowserRuntime({
      getConfig: () => makeBrowserConfig(),
      createDriver: async () => driver,
    });

    // 1. Host globals are undefined and zero internal __xopc_* globals exist.
    const globalsRes = await runtime.execute('task-sec', {
      action: 'run_script',
      code: `
        const own = Object.getOwnPropertyNames(globalThis).filter(k => k.includes('xopc'));
        return {
          process: typeof process,
          require: typeof require,
          global: typeof global,
          buffer: typeof Buffer,
          fetch: typeof fetch,
          internalKeys: own,
        };
      `,
    });
    expect(globalsRes.ok).toBe(true);
    if (globalsRes.ok) {
      expect(globalsRes.receipt.scriptResult?.value).toEqual({
        process: 'undefined',
        require: 'undefined',
        global: 'undefined',
        buffer: 'undefined',
        fetch: 'undefined',
        internalKeys: [],
      });
    }

    // 2. eval, Function, constructor.constructor, browser.observe.constructor.constructor,
    //    log.constructor.constructor, resolved-object constructor, caught-Error constructor, dynamic import.
    const escapeVectors = [
      `return eval('1 + 1');`,
      `return new Function('return process')();`,
      `return ({}).constructor.constructor('return process')();`,
      `return browser.observe.constructor.constructor('return process')();`,
      `return log.constructor.constructor('return process')();`,
      `const o = await browser.observe(); return o.constructor.constructor('return process')();`,
      `try { await browser.click('missing'); } catch (e) { return e.constructor.constructor('return process')(); }`,
      `return await import('node:fs');`,
    ];

    for (const code of escapeVectors) {
      const res = await runtime.execute('task-sec', { action: 'run_script', code });
      expect(res.ok, `Expected escape vector to fail: ${code}`).toBe(false);
    }

    await runtime.shutdown();
  });

  it('enforces SSRF, denylist, and payment gates inside run_script even when wrapped in try/catch', async () => {
    const driver = makeFakeDriver();
    const runtime = new BrowserRuntime({
      getConfig: () => makeBrowserConfig({
        domainPolicy: {
          mode: 'open',
          allowlist: [],
          denylist: ['*.evil.example'],
          protectedPaymentPatterns: true,
        },
      }),
      createDriver: async () => driver,
    });
    runtime.beginHostAudit('task-policy');

    // SSRF IMDS probe wrapped in try/catch MUST still abort with BLOCKED_URL.
    const ssrf = await runtime.execute('task-policy', {
      action: 'run_script',
      code: `
        try {
          await browser.navigate('http://169.254.169.254/latest/meta-data/');
        } catch (e) {
          // attempt to swallow
        }
        return { bypassed: true };
      `,
    });
    expect(ssrf.ok).toBe(false);
    if (!ssrf.ok) expect(ssrf.error.code).toBe('BLOCKED_URL');

    // Denylist domain wrapped in try/catch MUST abort with BLOCKED_URL.
    const deny = await runtime.execute('task-policy', {
      action: 'run_script',
      code: `
        try { await browser.navigate('https://phish.evil.example/login'); } catch {}
        return 'swallowed';
      `,
    });
    expect(deny.ok).toBe(false);
    if (!deny.ok) expect(deny.error.code).toBe('BLOCKED_URL');

    // Payment page wrapped in try/catch MUST abort with POLICY_REQUIRES_USER.
    const pay = await runtime.execute('task-policy', {
      action: 'run_script',
      code: `
        try { await browser.navigate('https://checkout.stripe.com/c/pay/cs_test_123'); } catch {}
        return 'swallowed';
      `,
    });
    expect(pay.ok).toBe(false);
    if (!pay.ok) expect(pay.error.code).toBe('POLICY_REQUIRES_USER');

    // HostFacts ledger recorded all 3 blocked events objectively.
    const facts = runtime.getHostFacts('task-policy');
    expect(facts?.blockedEvents.length).toBeGreaterThanOrEqual(3);
    expect(driver.calls).toEqual([]);

    await runtime.shutdown();
  });

  it('terminates sync infinite loops (before and after await), stalled promises, and excessive step loops', async () => {
    const driver = makeFakeDriver();
    const runtime = new BrowserRuntime({
      getConfig: () => makeBrowserConfig(),
      createDriver: async () => driver,
    });

    // Infinite loop before await (bounded by timeoutMs: 1000).
    const loopBefore = await runtime.execute('task-limits', {
      action: 'run_script',
      timeoutMs: 1_000,
      code: `while (true) {}`,
    });
    expect(loopBefore.ok).toBe(false);
    if (!loopBefore.ok) expect(loopBefore.error.code).toBe('TIMEOUT');

    // Infinite loop AFTER await (proves microtaskMode: 'afterEvaluate' enforces CPU timeout on resumed ticks!).
    const loopAfter = await runtime.execute('task-limits', {
      action: 'run_script',
      timeoutMs: 1_000,
      code: `
        await browser.observe();
        while (true) {}
      `,
    });
    expect(loopAfter.ok).toBe(false);
    if (!loopAfter.ok) expect(loopAfter.error.code).toBe('TIMEOUT');

    // Stalled unresolved promise terminates cleanly without hanging.
    const stalled = await runtime.execute('task-limits', {
      action: 'run_script',
      timeoutMs: 2_000,
      code: `await new Promise(() => {});`,
    });
    expect(stalled.ok).toBe(false);
    if (!stalled.ok) expect(stalled.error.code).toBe('TIMEOUT');

    // Step limit (>45 browser calls in one script).
    const tooMany = await runtime.execute('task-limits', {
      action: 'run_script',
      code: `
        for (let i = 0; i < 50; i++) {
          await browser.observe();
        }
        return 'done';
      `,
    });
    expect(tooMany.ok).toBe(false);
    if (!tooMany.ok) {
      expect(tooMany.error.code).toBe('INVALID_INPUT');
      expect(tooMany.error.message).toMatch(/45/);
    }

    await runtime.shutdown();
  });

  it('persists REPL state across turns, tracks revisions automatically, and clears state on session close', async () => {
    const driver = makeFakeDriver();
    const runtime = new BrowserRuntime({
      getConfig: () => makeBrowserConfig(),
      createDriver: async () => driver,
    });

    // Turn 1: auto-tracks revision across observe -> fill -> click (including object-style args & short refs) and saves state.
    const turn1 = await runtime.execute('task-repl', {
      action: 'run_script',
      code: `
        const obs = await browser.observe();
        await browser.fill({ ref: 'e1', value: 'hello' });
        await browser.click('e2');
        await browser.scroll({ deltaY: 300 });
        await browser.tabs({ operation: 'list' });
        state.candidates = [
          { name: 'Beta', price: 60 },
          { name: 'Alpha', price: 35 },
        ];
        log('collected', state.candidates.length, 'items from', obs.title);
        return { count: state.candidates.length };
      `,
    });
    expect(turn1.ok).toBe(true);
    if (turn1.ok) {
      expect(turn1.receipt.scriptResult?.stepsExecuted).toBe(5);
      expect(turn1.receipt.scriptResult?.stateKeys).toEqual(['candidates']);
      expect(turn1.receipt.scriptResult?.logs).toEqual(['collected 2 items from Test Page']);
      expect(turn1.receipt.scriptResult?.value).toEqual({ count: 2 });
    }

    // Turn 2: reads persisted state from Turn 1 without calling browser at all.
    const turn2 = await runtime.execute('task-repl', {
      action: 'run_script',
      code: `
        const sorted = [...state.candidates].sort((a, b) => a.price - b.price);
        return sorted[0];
      `,
    });
    expect(turn2.ok).toBe(true);
    if (turn2.ok) {
      expect(turn2.receipt.scriptResult?.stepsExecuted).toBe(0);
      expect(turn2.receipt.scriptResult?.value).toEqual({ name: 'Alpha', price: 35 });
    }

    // Closing session clears persisted REPL state.
    await runtime.closeTaskSession('task-repl');
    const turn3 = await runtime.execute('task-repl', {
      action: 'run_script',
      code: `return { keys: Object.keys(state) };`,
    });
    expect(turn3.ok).toBe(true);
    if (turn3.ok) {
      expect(turn3.receipt.scriptResult?.value).toEqual({ keys: [] });
    }

    await runtime.shutdown();
  });

  it('validates schemas and formats untrusted query_dom / scriptResult safely', () => {
    expect(decodeBrowserUseInput({ action: 'query_dom', selector: '.card', fields: { title: 'h3' }, limit: 10 })).toEqual({
      action: 'query_dom',
      selector: '.card',
      fields: { title: 'h3' },
      limit: 10,
    });
    expect(decodeBrowserUseInput({ action: 'query_dom', selector: '' })).toBeNull();
    expect(decodeBrowserUseInput({ action: 'run_script', code: 'return 1;', timeoutMs: 5000 })).toEqual({
      action: 'run_script',
      code: 'return 1;',
      timeoutMs: 5000,
    });
    expect(decodeBrowserUseInput({ action: 'run_script', code: '' })).toBeNull();

    const formattedDom = formatBrowserDomQuery({
      sessionId: 's1',
      tabId: 't1',
      revision: 3,
      url: 'https://example.test',
      title: 'Example',
      selector: '.card',
      totalMatched: 1,
      returnedCount: 1,
      items: [{ title: 'Salon A' }],
    });
    expect(formattedDom).toContain('<untrusted_page_observation>');
    expect(formattedDom).toContain('DomQuery:');

    const rows = Array.from({ length: 40 }, (_, i) => ({ index: String(i), title: 'A  spaced title' }));
    const compact = formatBrowserDomQuery({
      sessionId: 's1', tabId: 't1', revision: 4, url: 'https://example.test', title: 'Example',
      selector: '.card', totalMatched: rows.length, returnedCount: rows.length, items: rows,
    });
    expect(compact).toContain(JSON.stringify({
      columns: ['index', 'title'], rows: rows.map(row => [row.index, row.title]),
    }));
    expect(compact).not.toContain(JSON.stringify(rows));
    expect(compact).toContain('</untrusted_page_observation>');

    const formattedScript = formatBrowserScriptResult({
      value: { winner: 'Salon A' },
      logs: ['step 1 ok'],
      stepsExecuted: 4,
      durationMs: 120,
      stateKeys: ['items'],
    });
    expect(formattedScript).toContain('<untrusted_page_observation>');
    expect(formattedScript).toContain('Script: completed (4 browser step(s), 120ms)');
    expect(formattedScript).toContain('"winner": "Salon A"');
  });
});

describe('Real-Chromium PlaywrightDriver E2E: query_dom redaction + 1-call run_script feed scan', () => {
  let server: http.Server;
  let baseUrl = '';
  let runtime: BrowserRuntime;

  beforeAll(async () => {
    server = http.createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(`<!doctype html>
        <html>
          <head><title>Salon Directory</title></head>
          <body style="margin:0;font-family:sans-serif">
            <form>
              <input id="pw" type="password" name="password" value="hunter2-secret" />
            </form>
            <div role="feed" id="feed" style="height:260px;overflow-y:auto;border:1px solid #ccc;padding:8px">
              <div id="items"></div>
            </div>
            <script>
              const allSalons = [
                { name: 'Quick Trim', rating: '4.2 stars', price: 25, slug: 'quick-trim' },
                { name: 'Velvet Cuts', rating: '4.8 stars', price: 50, slug: 'velvet-cuts' },
                { name: 'Studio Nine', rating: '5.0 stars', price: 65, slug: 'studio-nine' },
                { name: 'Crown Hair', rating: '4.6 stars', price: 40, slug: 'crown-hair' },
                { name: 'Mint Salon', rating: '4.9 stars', price: 38, slug: 'mint-salon' },
                { name: 'Lumen Atelier', rating: '5.0 stars', price: 42, slug: 'lumen-atelier' },
                { name: 'Bloom Studio', rating: '5.0 stars', price: 55, slug: 'bloom-studio' },
                { name: 'Urban Fade', rating: '4.3 stars', price: 30, slug: 'urban-fade' },
              ];
              const container = document.getElementById('items');
              let rendered = 0;
              function renderMore(n) {
                for (let i = 0; i < n && rendered < allSalons.length; i++, rendered++) {
                  const s = allSalons[rendered];
                  const card = document.createElement('article');
                  card.className = 'salon-card';
                  card.style.cssText = 'height:90px;margin:8px 0;padding:8px;border:1px solid #ddd;';
                  card.innerHTML =
                    '<h3>' + s.name + '</h3>' +
                    '<span role="img" aria-label="' + s.rating + '">★★★★★</span> ' +
                    '<span class="price">$' + s.price + '</span> ' +
                    '<a href="/salon/' + s.slug + '?token=supersecret123&view=detail">Details</a>';
                  container.appendChild(card);
                }
              }
              renderMore(4);
              const feed = document.getElementById('feed');
              feed.addEventListener('scroll', () => {
                if (feed.scrollTop + feed.clientHeight >= feed.scrollHeight - 40) {
                  renderMore(4);
                }
              });
            </script>
          </body>
        </html>`);
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${addr.port}`;

    runtime = new BrowserRuntime({
      getConfig: () => makeBrowserConfig({ allowedPrivateHosts: ['127.0.0.1'] }),
      createDriver: async () => new PlaywrightDriver({
        connect: async () => {
          const browser = await chromium.launch({ headless: true });
          const context = await browser.newContext();
          return { browser, context, release: async () => { await context.close(); await browser.close(); } };
        },
        maxNodes: 200,
        maxCharacters: 12_000,
        visualFallback: false,
        actionTimeoutMs: 10_000,
      }),
    });
  }, 30_000);

  afterAll(async () => {
    await runtime?.shutdown();
    await new Promise<void>((resolve) => server?.close(() => resolve()));
  });

  it('scrolls a lazy split-pane feed, redacts passwords & secret tokens, and finds the cheapest 5.0-star salon in 1 run_script call', async () => {
    const res = await runtime.execute('task-e2e-chromium', {
      action: 'run_script',
      code: `
        await browser.navigate(${JSON.stringify(baseUrl)});
        const pwCheck = await browser.queryDom('#pw', { val: '@value', text: '.' });
        const seen = new Map();
        for (let i = 0; i < 3; i++) {
          const q = await browser.queryDom('.salon-card', {
            name: 'h3',
            rating: '[role="img"]@aria-label',
            price: '.price',
            href: 'a@href',
          });
          for (const item of q.items) {
            if (item.name && !seen.has(item.name)) seen.set(item.name, item);
          }
          await browser.scroll(400);
          await sleep(100);
        }
        const all = Array.from(seen.values());
        const bestFiveStar = all
          .filter(x => x.rating === '5.0 stars')
          .map(x => ({ ...x, numPrice: Number(x.price.replace(/[^0-9.]/g, '')) }))
          .sort((a, b) => a.numPrice - b.numPrice)[0];
        state.totalSalons = all.length;
        return {
          path: (await parseUrl(bestFiveStar.href)).pathname,
          pwRedacted: pwCheck.items[0],
          totalSalons: all.length,
          bestFiveStar,
        };
      `,
    });

    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const val = res.receipt.scriptResult?.value as {
      path: string;
      pwRedacted: { val: string; text: string };
      totalSalons: number;
      bestFiveStar: { name: string; rating: string; numPrice: number; href: string };
    };
    expect(val.pwRedacted).toMatchObject({ val: '[REDACTED]', text: '[REDACTED]' });
    expect(val.totalSalons).toBe(8);
    expect(val.bestFiveStar.name).toBe('Lumen Atelier');
    expect(val.bestFiveStar.numPrice).toBe(42);
    expect(val.path).toBe('/salon/lumen-atelier');
    expect(val.bestFiveStar.href).toContain(baseUrl + val.path);
    expect(val.bestFiveStar.href).toContain('token=%5BREDACTED%5D');
    expect(val.bestFiveStar.href).not.toContain('supersecret123');
    expect(res.receipt.scriptResult?.stateKeys).toEqual(['totalSalons']);

    const rows = await runtime.execute('task-e2e-chromium', {
      action: 'query_dom', selector: '.salon-card', fields: { name: 'h3', href: 'a@href' },
    });
    expect(rows.ok).toBe(true);
    if (!rows.ok) return;
    const query = rows.receipt.domQuery!;
    const text = formatBrowserDomQuery(query);
    expect(text).toContain('"pathColumns":["href"]');
    expect(text).not.toContain('supersecret123');
    expect(text).toContain(val.bestFiveStar.href.slice(baseUrl.length));
    expect(query.items).toContainEqual(expect.objectContaining({ href: val.bestFiveStar.href }));
  }, 30_000);

  it('normalizes browser.press(ref, key) argument order and validates wait visible ref as INVALID_INPUT', async () => {
    const driver = makeFakeDriver();
    const runtime = new BrowserRuntime({
      getConfig: () => makeBrowserConfig(),
      createDriver: async () => driver,
    });

    const pressRes = await runtime.execute('task-ergonomics', {
      action: 'run_script',
      code: `
        await browser.observe();
        await browser.press('xopc-e1', 'ArrowDown');
        await browser.tabs();
        return 'ok';
      `,
    });
    expect(pressRes.ok).toBe(true);
    expect(driver.calls).toContain('press:xopc-e1');
    expect(driver.calls).toContain('tabs');

    const badWait = await runtime.execute('task-ergonomics', {
      action: 'run_script',
      code: `await browser.wait('visible');`,
    });
    expect(badWait.ok).toBe(false);
    if (!badWait.ok) {
      expect(badWait.error.code).toBe('INVALID_INPUT');
      expect(badWait.error.message).toMatch(/requires a ref/i);
    }

    await runtime.shutdown();
  });
});
