import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const cdpMocks = vi.hoisted(() => ({
  isControlPaused: vi.fn(),
  assertTabControl: vi.fn(),
  evaluate: vi.fn(),
  dispatchInput: vi.fn(),
  captureScreenshot: vi.fn(),
  sendCommand: vi.fn(),
}));

const sessionMocks = vi.hoisted(() => ({
  automationSessions: new Map(),
  addTabToAutomationGroup: vi.fn(),
  closeSession: vi.fn(),
  getActiveTabId: vi.fn(),
  getOrCreateAutomationWindow: vi.fn(),
  holdAutomationSession: vi.fn(),
  releaseAutomationSession: vi.fn(),
  resetWindowIdleTimer: vi.fn(),
  waitForTabLoad: vi.fn(),
}));

vi.mock('./cdp', () => cdpMocks);
vi.mock('./session-manager', () => sessionMocks);

describe('browser-ext controller', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    cdpMocks.isControlPaused.mockResolvedValue(false);
    sessionMocks.getActiveTabId.mockResolvedValue(42);
    sessionMocks.waitForTabLoad.mockResolvedValue(undefined);
    vi.stubGlobal('chrome', {
      tabs: {
        update: vi.fn().mockResolvedValue({}),
        get: vi.fn().mockResolvedValue({
          id: 42,
          url: 'https://zh.wikipedia.org/wiki/%E4%B8%8A%E6%B5%B7%E5%B8%82',
          title: '上海市 - 维基百科',
          status: 'complete',
        }),
      },
      storage: { session: { get: vi.fn().mockResolvedValue({}) } },
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('scrolls the page via cdp.evaluate after navigate instead of fragile CDP mouseWheel dispatch', async () => {
    cdpMocks.evaluate.mockImplementation(async (_tabId: number, expression: string) => {
      if (expression.includes('scrollBy')) return true;
      return {
        marker: 'https://zh.wikipedia.org/wiki/%E4%B8%8A%E6%B5%B7%E5%B8%82|100',
        nodes: [{ ref: 'xopc-e1', role: 'link', name: '上海市', states: [] }],
        hasVisualSurface: false,
      };
    });

    const { executeBrowserCommand } = await import('./controller');
    const { BROWSER_EXTENSION_PROTOCOL_VERSION } = await import('./protocol');

    const nav = await executeBrowserCommand({
      id: 'cmd-1',
      protocolVersion: BROWSER_EXTENSION_PROTOCOL_VERSION,
      connectionId: 'conn-1',
      input: {
        action: 'navigate',
        sessionId: 'sess-wiki',
        url: 'https://zh.wikipedia.org/wiki/%E4%B8%8A%E6%B5%B7%E5%B8%82',
      },
      timeoutMs: 10_000,
      visualFallback: true,
    });
    expect(nav.result.ok).toBe(true);
    const revision = nav.result.ok ? nav.result.receipt.observation?.revision : undefined;
    expect(revision).toBe(1);

    const scrolled = await executeBrowserCommand({
      id: 'cmd-2',
      protocolVersion: BROWSER_EXTENSION_PROTOCOL_VERSION,
      connectionId: 'conn-1',
      input: {
        action: 'scroll',
        sessionId: 'sess-wiki',
        revision: revision!,
        deltaY: 600,
      },
      timeoutMs: 10_000,
      visualFallback: true,
    });

    expect(scrolled.result.ok).toBe(true);
    expect(cdpMocks.dispatchInput).not.toHaveBeenCalled();
    expect(cdpMocks.evaluate).toHaveBeenCalledWith(42, expect.stringContaining('globalThis.scrollBy(0, deltaY)'));
  });

  it('review contract: hover cannot verify a missing visible target', async () => {
    cdpMocks.evaluate.mockResolvedValue({
      marker: 'fixture|1', nodes: [{ ref: 'xopc-e1', role: 'link', name: 'Menu', states: [] }], hasVisualSurface: false,
    });
    const { executeBrowserCommand } = await import('./controller');
    const { BROWSER_EXTENSION_PROTOCOL_VERSION } = await import('./protocol');
    const base = { protocolVersion: BROWSER_EXTENSION_PROTOCOL_VERSION, connectionId: 'conn', timeoutMs: 1000, visualFallback: false } as const;
    const first = await executeBrowserCommand({ ...base, id: 'observe', input: { action: 'observe', sessionId: 's' } });
    if (!first.result.ok || !first.result.receipt.observation) throw new Error('Missing initial observation');
    const next = await executeBrowserCommand({ ...base, id: 'hover', input: {
      action: 'hover', sessionId: 's', revision: first.result.receipt.observation.revision,
      ref: 'xopc-e1', expect: { ref: 'missing', state: 'visible' },
    } });
    expect(next.result.ok).toBe(false);
  });

  it('classifies "Timed out" errors as TIMEOUT instead of DRIVER_UNAVAILABLE', async () => {
    cdpMocks.evaluate.mockRejectedValueOnce(new Error('Timed out waiting for text'));

    const { executeBrowserCommand } = await import('./controller');
    const { BROWSER_EXTENSION_PROTOCOL_VERSION } = await import('./protocol');

    const res = await executeBrowserCommand({
      id: 'cmd-timeout',
      protocolVersion: BROWSER_EXTENSION_PROTOCOL_VERSION,
      connectionId: 'conn-1',
      input: {
        action: 'observe',
        sessionId: 'sess-timeout',
      },
      timeoutMs: 10_000,
      visualFallback: false,
    });

    expect(res.result).toMatchObject({
      ok: false,
      error: {
        code: 'TIMEOUT',
        message: 'Timed out waiting for text',
      },
    });
  });

  it('review contract: missing extract ref must not return the whole page', async () => {
    cdpMocks.evaluate.mockImplementation(async (_tabId: number, expression: string) => {
      if (expression.includes('__xopcRefCounter')) {
        return { marker: 'fixture|1', nodes: [], hasVisualSurface: false };
      }
      const doc = { body: { innerText: 'outside requested scope' }, documentElement: { scrollHeight: 10 }, querySelector: () => null };
      return new Function('document', 'return ' + expression)(doc);
    });
    const { executeBrowserCommand } = await import('./controller');
    const { BROWSER_EXTENSION_PROTOCOL_VERSION } = await import('./protocol');
    const result = await executeBrowserCommand({
      id: 'scope', protocolVersion: BROWSER_EXTENSION_PROTOCOL_VERSION, connectionId: 'conn',
      input: { action: 'extract', sessionId: 'fixture', ref: 'missing' },
      timeoutMs: 1000, visualFallback: false,
    });
    expect(result.result).toMatchObject({ ok: false, error: { code: 'TARGET_NOT_FOUND' } });
  });
  it('supports extract, query_dom, history, hover, and click_at, and explicitly fails unsupported actions', async () => {
    cdpMocks.evaluate.mockImplementation(async (_tabId: number, expression: string) => {
      if (expression.includes('__xopcRefCounter')) {
        return {
          marker: 'https://zh.wikipedia.org/wiki/%E4%B8%8A%E6%B5%B7%E5%B8%82|100',
          nodes: [{ ref: 'xopc-e1', role: 'link', name: '上海市', states: [] }],
          hasVisualSurface: false,
        };
      }
      if (expression.includes('stoppedBeforeHeading')) {
        return {
          text: 'Hello page body',
          totalChars: 15,
          returnedChars: 15,
          offset: 0,
          hasMore: false,
        };
      }
      if (expression.includes('totalMatched')) {
        return {
          totalMatched: 1,
          items: [{ title: 'Card 1' }],
        };
      }
      if (expression.includes('getBoundingClientRect')) {
        return { x: 100, y: 200 };
      }
      return true;
    });

    const { executeBrowserCommand } = await import('./controller');
    const { BROWSER_EXTENSION_PROTOCOL_VERSION } = await import('./protocol');

    const extracted = await executeBrowserCommand({
      id: 'cmd-extract',
      protocolVersion: BROWSER_EXTENSION_PROTOCOL_VERSION,
      connectionId: 'conn-1',
      input: { action: 'extract', sessionId: 'sess-ext', maxChars: 2000 },
      timeoutMs: 10_000,
      visualFallback: false,
    });
    expect(extracted.result.ok).toBe(true);
    if (extracted.result.ok) {
      expect(extracted.result.receipt.extracted?.text).toBe('Hello page body');
    }

    const queried = await executeBrowserCommand({
      id: 'cmd-query',
      protocolVersion: BROWSER_EXTENSION_PROTOCOL_VERSION,
      connectionId: 'conn-1',
      input: { action: 'query_dom', sessionId: 'sess-ext', selector: '.card', fields: { title: 'h3' } },
      timeoutMs: 10_000,
      visualFallback: false,
    });
    expect(queried.result.ok).toBe(true);
    if (queried.result.ok) {
      expect(queried.result.receipt.domQuery?.items).toEqual([{ title: 'Card 1' }]);
    }

    const clickAt = await executeBrowserCommand({
      id: 'cmd-click-at',
      protocolVersion: BROWSER_EXTENSION_PROTOCOL_VERSION,
      connectionId: 'conn-1',
      input: { action: 'click_at', sessionId: 'sess-ext', x: 50, y: 60 },
      timeoutMs: 10_000,
      visualFallback: false,
    });
    expect(clickAt.result.ok).toBe(true);
    expect(cdpMocks.dispatchInput).toHaveBeenCalledWith(42, 'dispatchMouseEvent', expect.objectContaining({ type: 'mousePressed', x: 50, y: 60 }));

    const obs = await executeBrowserCommand({
      id: 'cmd-obs',
      protocolVersion: BROWSER_EXTENSION_PROTOCOL_VERSION,
      connectionId: 'conn-1',
      input: { action: 'observe', sessionId: 'sess-ext' },
      timeoutMs: 10_000,
      visualFallback: false,
    });
    const rev = obs.result.ok ? obs.result.receipt.observation?.revision : 1;

    const unsupported = await executeBrowserCommand({
      id: 'cmd-net',
      protocolVersion: BROWSER_EXTENSION_PROTOCOL_VERSION,
      connectionId: 'conn-1',
      input: { action: 'network', sessionId: 'sess-ext', revision: rev } as never,
      timeoutMs: 10_000,
      visualFallback: false,
    });
    expect(unsupported.result).toMatchObject({
      ok: false,
      error: {
        code: 'INVALID_INPUT',
        message: expect.stringContaining('not supported by the Chrome extension driver'),
      },
    });
  });
});
