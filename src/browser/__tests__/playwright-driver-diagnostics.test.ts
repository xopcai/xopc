import { describe, expect, it, vi } from 'vitest';
import type { Browser, BrowserContext, Page } from 'playwright-core';

import { PlaywrightDriver } from '../drivers/playwright-driver.js';

function createMockPage(initialUrl = 'https://app.example.com/page?token=abc123') {
  const listeners = new Map<string, Array<(...args: any[]) => void>>();
  let currentUrl = initialUrl;
  let currentMarker = `${initialUrl}|1000`;

  const page = {
    url: () => currentUrl,
    title: async () => 'Mock Page',
    viewportSize: () => ({ width: 1280, height: 720 }),
    on: (event: string, handler: (...args: any[]) => void) => {
      const list = listeners.get(event) ?? [];
      list.push(handler);
      listeners.set(event, list);
    },
    evaluate: vi.fn(async (expr: unknown) => {
      if (typeof expr === 'string' && expr.includes('maxNodes')) {
        return {
          nodes: [
            { ref: 'xopc-e1', role: 'heading', name: 'Dashboard', states: [] },
            { ref: 'xopc-e2', role: 'button', name: 'Save', states: [] },
          ],
          interactiveCount: 1,
        };
      }
      return currentMarker;
    }),
    locator: vi.fn(() => ({
      count: async () => 0,
      first: () => ({ elementHandle: async () => null }),
    })),
    close: vi.fn(async () => {}),
  } as unknown as Page;

  return {
    page,
    emit: (event: string, payload: unknown) => {
      for (const handler of listeners.get(event) ?? []) handler(payload);
    },
    navigateTo: (nextUrl: string, timeOrigin = 2000) => {
      currentUrl = nextUrl;
      currentMarker = `${nextUrl}|${timeOrigin}`;
    },
  };
}

describe('PlaywrightDriver unified observation & diagnostics', () => {
  it('does not dispatch another click after a timeout or rerun a WebMCP write during navigation', async () => {
    const { page, emit } = createMockPage();
    const context = { newPage: async () => page, close: vi.fn() } as unknown as BrowserContext;
    const browser = { isConnected: () => true, newContext: async () => context } as unknown as Browser;
    const driver = new PlaywrightDriver({
      connect: async () => ({ browser }), isolateSessions: true,
      maxNodes: 180, maxCharacters: 12_000, visualFallback: false, actionTimeoutMs: 5_000,
    });
    await driver.createSession('session');
    const { revision } = await driver.observe('session', { action: 'observe', visual: 'never' });
    const click = vi.fn().mockRejectedValue(new Error('Timeout waiting for navigation after click'));
    vi.mocked(page.locator).mockReturnValue({
      count: async () => 1,
      first: () => ({ elementHandle: async () => ({ click, evaluate: async () => false }) }),
    } as unknown as ReturnType<Page['locator']>);
    expect(await driver.perform('session', { action: 'click', ref: 'xopc-e2', revision }))
      .toMatchObject({ ok: false, error: { code: 'TIMEOUT' } });
    expect(click).toHaveBeenCalledTimes(1);

    emit('framenavigated', { url: page.url });
    expect(await driver.perform('session', { action: 'click', ref: 'xopc-e2', revision }))
      .toMatchObject({ ok: false, error: { code: 'STALE_OBSERVATION' } });
    expect(click).toHaveBeenCalledTimes(1);

    vi.mocked(page.evaluate).mockClear().mockRejectedValue(new Error('Execution context was destroyed'));
    expect(await driver.perform('session', { action: 'webmcp_call', toolName: 'save' }))
      .toMatchObject({ ok: false });
    expect(page.evaluate).toHaveBeenCalledTimes(1);
  });

  it('captures console errors, pageerrors, and HTTP >= 400 responses with URL redaction and resets on navigation', async () => {
    const mock = createMockPage();
    const context = {
      newPage: vi.fn(async () => mock.page),
      close: vi.fn(async () => {}),
    } as unknown as BrowserContext;
    const browser = {
      isConnected: () => true,
      newContext: vi.fn(async () => context),
      close: vi.fn(async () => {}),
    } as unknown as Browser;

    const driver = new PlaywrightDriver({
      connect: async () => ({ browser }),
      isolateSessions: true,
      maxNodes: 180,
      maxCharacters: 12_000,
      visualFallback: false,
      actionTimeoutMs: 5_000,
    });

    await driver.createSession('sess-1');

    // Clean page has no diagnostics field and redacts token in URL.
    const clean = await driver.observe('sess-1', { action: 'observe', visual: 'never' });
    expect(clean.diagnostics).toBeUndefined();
    expect(clean.url).toContain('token=%5BREDACTED%5D');
    expect(clean.url).not.toContain('abc123');
    expect(clean.nodes.map((n) => n.role)).toEqual(['heading', 'button']);

    // Emit console warning (ignored), console error, uncaught pageerror, 200 response (ignored), and 500 response.
    mock.emit('console', { type: () => 'warning', text: () => 'minor deprecation' });
    mock.emit('console', { type: () => 'error', text: () => 'Failed to load widget' });
    mock.emit('pageerror', new Error('ReferenceError: foo is not defined'));
    mock.emit('response', {
      status: () => 200,
      url: () => 'https://app.example.com/ok',
      request: () => ({ method: () => 'GET' }),
    });
    mock.emit('response', {
      status: () => 500,
      url: () => 'https://app.example.com/api/save?api_key=supersecret',
      request: () => ({ method: () => 'POST' }),
    });

    const withErrors = await driver.observe('sess-1', { action: 'observe', visual: 'never' });
    expect(withErrors.diagnostics).toEqual({
      consoleErrors: [
        'error: Failed to load widget',
        'pageerror: ReferenceError: foo is not defined',
      ],
      failedRequests: [
        '500 POST https://app.example.com/api/save?api_key=%5BREDACTED%5D',
      ],
    });
    expect(withErrors.diagnostics?.failedRequests[0]).not.toContain('supersecret');

    // Document change resets diagnostics.
    mock.navigateTo('https://app.example.com/next', 3000);
    const afterNav = await driver.observe('sess-1', { action: 'observe', visual: 'never' });
    expect(afterNav.diagnostics).toBeUndefined();
    expect(afterNav.revision).toBeGreaterThan(withErrors.revision);
  });
});
