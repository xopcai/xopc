import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { chromium } from 'playwright-core';
import {
  buildAcceptLanguageHeader,
  filterNetworkEntries,
  isCapturableNetworkResponse,
  resolveBrowserEnvironment,
  sanitizeNetworkBody,
  type BrowserNetworkEntry,
} from '@xopcai/browser-control-contract';

import { ConfigSchema, type Config } from '../../config/schema.js';
import { decodeBrowserUseInput } from '../../agent/tools/browser/tool/schemas.js';
import { PlaywrightDriver } from '../drivers/playwright-driver.js';
import { formatBrowserNetwork } from '../observation/format.js';
import { BrowserRuntime } from '../runtime/browser-runtime.js';

function makeBrowserConfig(overrides: {
  allowedPrivateHosts?: string[];
  environment?: Config['browser']['environment'];
} = {}): Config['browser'] {
  const base = ConfigSchema.parse({}).browser;
  return {
    ...base,
    enabled: true,
    ...(overrides.environment ? { environment: overrides.environment } : {}),
    security: {
      ...base.security,
      allowedPrivateHosts: overrides.allowedPrivateHosts ?? [],
    },
  };
}

describe('Browser passive network capture helpers & locale/timezone resolution', () => {
  it('filters capturable responses and excludes binary/static/non-http traffic', () => {
    expect(isCapturableNetworkResponse('https://api.example.com/v1/flights', 'fetch', 'application/json; charset=utf-8')).toBe(true);
    expect(isCapturableNetworkResponse('https://api.example.com/graphql', 'xhr', 'application/vnd.api+json')).toBe(true);
    expect(isCapturableNetworkResponse('https://api.example.com/data', 'xhr', 'text/plain')).toBe(true);
    expect(isCapturableNetworkResponse('https://cdn.example.com/app.js', 'script', 'application/javascript')).toBe(false);
    expect(isCapturableNetworkResponse('https://cdn.example.com/logo.png', 'image', 'image/png')).toBe(false);
    expect(isCapturableNetworkResponse('https://example.com/page', 'xhr', 'text/html')).toBe(false);
    expect(isCapturableNetworkResponse('file:///etc/passwd', 'fetch', 'application/json')).toBe(false);
  });

  it('recursively redacts secrets, tokens, JWTs, and sensitive URLs from JSON and text bodies', () => {
    const jwt = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c';
    const raw = JSON.stringify({
      flights: [{ id: 'FL-1', price: 299 }],
      auth: { nested: 'entire-auth-object-redacted' },
      meta: {
        access_token: 'tok_secret_value_123',
        password: 'my-password',
        header: `Bearer ${jwt}`,
        stripeKey: 'sk_live_1234567890abcdef123456',
      },
      nextUrl: 'https://api.example.com/next?api_key=supersecret&page=2',
    });

    const sanitized = sanitizeNetworkBody(raw, 'application/json');
    expect(sanitized.bodyJson).toBeDefined();
    const obj = sanitized.bodyJson as {
      flights: Array<{ id: string; price: number }>;
      auth: string;
      meta: Record<string, string>;
      nextUrl: string;
    };
    expect(obj.flights).toEqual([{ id: 'FL-1', price: 299 }]);
    expect(obj.auth).toBe('[REDACTED]');
    expect(obj.meta.access_token).toBe('[REDACTED]');
    expect(obj.meta.password).toBe('[REDACTED]');
    expect(obj.meta.header).toBe('[REDACTED]');
    expect(obj.meta.stripeKey).toBe('[REDACTED]');
    expect(obj.nextUrl).toContain('api_key=%5BREDACTED%5D');
    expect(obj.nextUrl).not.toContain('supersecret');

    const textSanitized = sanitizeNetworkBody(`{"token":"abc123456"} Bearer ${jwt}`, 'text/plain');
    expect(textSanitized.bodyPreview).toContain('[REDACTED]');
    expect(textSanitized.bodyPreview).not.toContain('abc123456');
    expect(textSanitized.bodyPreview).not.toContain(jwt);
  });

  it('filters buffered entries newest-first with URL/method/status filters and body caps', () => {
    const entries: BrowserNetworkEntry[] = [
      { url: 'https://shop.test/api/items?p=1', method: 'GET', status: 200, timestamp: 1, bodyJson: { n: 1 } },
      { url: 'https://shop.test/api/cart', method: 'POST', status: 201, timestamp: 2, bodyJson: { ok: true } },
      { url: 'https://shop.test/api/items?p=2', method: 'GET', status: 500, timestamp: 3, bodyJson: { err: 'boom' } },
    ];

    const items = filterNetworkEntries(entries, { urlIncludes: '/api/items', method: 'get' });
    expect(items.map((e) => e.status)).toEqual([500, 200]);

    const onlyOk = filterNetworkEntries(entries, { statusMin: 200, statusMax: 299, includeBody: false });
    expect(onlyOk.map((e) => e.method)).toEqual(['POST', 'GET']);
    expect(onlyOk[0]?.bodyJson).toBeUndefined();
  });

  it('resolves browser environment locale, timezoneId, and Accept-Language with env > config > auto precedence', () => {
    expect(buildAcceptLanguageHeader('en-US')).toBe('en-US,en;q=0.9');
    expect(buildAcceptLanguageHeader('zh-CN')).toBe('zh-CN,zh;q=0.9,en;q=0.8');

    const fromConfig = resolveBrowserEnvironment(
      { locale: 'ja-JP', timezoneId: 'Asia/Tokyo' },
      {},
    );
    expect(fromConfig).toEqual({
      locale: 'ja-JP',
      timezoneId: 'Asia/Tokyo',
      acceptLanguage: 'ja-JP,ja;q=0.9,en;q=0.8',
    });

    const fromEnv = resolveBrowserEnvironment(
      { locale: 'ja-JP', timezoneId: 'Asia/Tokyo' },
      {
        XOPC_BROWSER_LOCALE: 'en-US',
        XOPC_BROWSER_TIMEZONE: 'America/New_York',
        XOPC_BROWSER_ACCEPT_LANGUAGE: 'en-US,en;q=0.95',
      },
    );
    expect(fromEnv).toEqual({
      locale: 'en-US',
      timezoneId: 'America/New_York',
      acceptLanguage: 'en-US,en;q=0.95',
    });

    // Invalid timezone falls back gracefully without throwing.
    const fallback = resolveBrowserEnvironment({ locale: 'auto', timezoneId: 'Mars/Olympus_Mons' }, {});
    expect(fallback.locale.length).toBeGreaterThanOrEqual(2);
    expect(fallback.timezoneId).not.toBe('Mars/Olympus_Mons');
  });

  it('validates schema decoding and safe untrusted formatting for action="network"', () => {
    expect(decodeBrowserUseInput({ action: 'network', urlIncludes: '/api/flights', method: 'GET', limit: 5 })).toEqual({
      action: 'network',
      urlIncludes: '/api/flights',
      method: 'GET',
      limit: 5,
    });
    expect(decodeBrowserUseInput({ action: 'network', limit: 999 })).toBeNull();

    const formatted = formatBrowserNetwork({
      sessionId: 's1',
      tabId: 't1',
      revision: 2,
      url: 'https://flights.test',
      title: 'Flights',
      totalBuffered: 4,
      returnedCount: 1,
      entries: [{ url: 'https://flights.test/api/search', method: 'GET', status: 200, timestamp: 1, bodyJson: { price: 199 } }],
    });
    expect(formatted).toContain('<untrusted_page_observation>');
    expect(formatted).toContain('Network: buffered=4 returned=1');
    expect(formatted).toContain('"price": 199');
  });
});

describe('Real-Chromium E2E: passive XHR/JSON capture + locale/timezone fidelity + cross-origin buffer isolation', () => {
  let serverA: http.Server;
  let serverB: http.Server;
  let urlA = '';
  let urlB = '';
  let lastAcceptLanguage = '';
  let runtime: BrowserRuntime;

  beforeAll(async () => {
    serverA = http.createServer((req, res) => {
      if (req.url?.startsWith('/api/flights')) {
        lastAcceptLanguage = String(req.headers['accept-language'] ?? '');
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({
          currency: 'USD',
          access_token: 'live-secret-token-xyz',
          flights: [
            { code: 'AA101', stops: 1, price: 420 },
            { code: 'DL202', stops: 0, price: 380 },
            { code: 'UA303', stops: 0, price: 295 },
            { code: 'B6404', stops: 1, price: 260 },
          ],
        }));
        return;
      }
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(`<!doctype html>
        <html>
          <head><title>Flight SPA</title></head>
          <body>
            <h1>Flight Search</h1>
            <div id="env"></div>
            <div id="dom-only">Only showing featured route: AA101 ($420)</div>
            <script>
              document.getElementById('env').textContent =
                navigator.language + '|' + Intl.DateTimeFormat().resolvedOptions().timeZone;
              fetch('/api/flights?token=secretquery999&from=JFK&to=LAX');
            </script>
          </body>
        </html>`);
    });

    serverB = http.createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end('<!doctype html><html><head><title>Site B</title></head><body><h1>Other Origin</h1></body></html>');
    });

    await new Promise<void>((resolve) => serverA.listen(0, '127.0.0.1', resolve));
    await new Promise<void>((resolve) => serverB.listen(0, '127.0.0.1', resolve));
    urlA = `http://127.0.0.1:${(serverA.address() as AddressInfo).port}`;
    urlB = `http://127.0.0.1:${(serverB.address() as AddressInfo).port}`;

    runtime = new BrowserRuntime({
      getConfig: () => makeBrowserConfig({
        allowedPrivateHosts: ['127.0.0.1'],
        environment: { locale: 'en-US', timezoneId: 'America/New_York' },
      }),
      createDriver: async () => new PlaywrightDriver({
        connect: async () => {
          const browser = await chromium.launch({ headless: true });
          return { browser, release: async () => { await browser.close(); } };
        },
        isolateSessions: true,
        environment: { locale: 'en-US', timezoneId: 'America/New_York' },
        maxNodes: 150,
        maxCharacters: 12_000,
        visualFallback: false,
        actionTimeoutMs: 10_000,
      }),
    });
  }, 30_000);

  afterAll(async () => {
    await runtime?.shutdown();
    await new Promise<void>((resolve) => serverA?.close(() => resolve()));
    await new Promise<void>((resolve) => serverB?.close(() => resolve()));
  });

  it('captures redacted JSON API payloads via browser.network(), enforces locale/timezone, and clears buffer on cross-origin navigation', async () => {
    const res = await runtime.execute('task-net-e2e', {
      action: 'run_script',
      code: `
        await browser.navigate(${JSON.stringify(urlA)});
        await sleep(300);
        const envQ = await browser.queryDom('#env', { text: '.' });
        const net = await browser.network('/api/flights');
        const entry = net.entries[0];
        const flights = entry?.bodyJson?.flights ?? [];
        const cheapestNonstop = flights
          .filter(f => f.stops === 0)
          .sort((a, b) => a.price - b.price)[0];
        // Navigate to a different origin (serverB has a different port -> different origin).
        await browser.navigate(${JSON.stringify(urlB)});
        const afterCrossOrigin = await browser.network();
        return {
          browserEnv: envQ.items[0]?.text,
          capturedUrl: entry?.url,
          redactedToken: entry?.bodyJson?.access_token,
          cheapestNonstop,
          afterCrossOriginCount: afterCrossOrigin.totalBuffered,
        };
      `,
    });

    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const val = res.receipt.scriptResult?.value as {
      browserEnv: string;
      capturedUrl: string;
      redactedToken: string;
      cheapestNonstop: { code: string; stops: number; price: number };
      afterCrossOriginCount: number;
    };

    expect(val.browserEnv).toBe('en-US|America/New_York');
    expect(lastAcceptLanguage).toContain('en-US');
    expect(val.capturedUrl).toContain('token=%5BREDACTED%5D');
    expect(val.capturedUrl).not.toContain('secretquery999');
    expect(val.redactedToken).toBe('[REDACTED]');
    expect(val.cheapestNonstop).toEqual({ code: 'UA303', stops: 0, price: 295 });
    expect(val.afterCrossOriginCount).toBe(0);
  }, 30_000);
});
