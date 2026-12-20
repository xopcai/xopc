import { buildAgentOverlayDockRectsScript } from '@xopcai/browser-control-contract';
import { describe, expect, it, vi } from 'vitest';

import { ElectronManagedBrowserExecutor, validateManagedNavigationUrl, type ManagedWebContentsTarget } from '../managed-executor.js';

function freshManagedTarget(initialUrl = '', loading = false) {
  let url = initialUrl;
  const steps: string[] = [];
  const target: ManagedWebContentsTarget = {
    tabId: 'tab',
    contents: {
      isDestroyed: () => false,
      isLoadingMainFrame: () => loading,
      getURL: () => url,
      loadURL: vi.fn(async (destination: string) => {
        steps.push(destination);
        if (destination !== 'about:blank') throw new Error('Fixture stopped the destination load.');
        url = destination;
      }),
      executeJavaScriptInIsolatedWorld: vi.fn(async (_world: number, [{ code }]: Array<{ code: string }>) => {
        if (!url) throw new Error('No committed document.');
        steps.push(code === buildAgentOverlayDockRectsScript() ? 'dock-rects' : 'pill');
      }),
      debugger: {
        isAttached: () => false,
        attach: vi.fn(),
        on: vi.fn(),
        sendCommand: vi.fn(async (method: string) => {
          if (method === 'Fetch.enable') steps.push('guard');
        }),
      },
    } as unknown as Electron.WebContents,
    documentGeneration: () => 1,
    markProgrammaticNavigation: vi.fn(),
    setActionLabel: vi.fn(),
  };
  return { steps, target };
}

describe('ElectronManagedBrowserExecutor URL & security policy', () => {
  it('blocks cloud metadata SSRF and loopback hosts unless explicitly allowlisted', () => {
    expect(validateManagedNavigationUrl('http://169.254.169.254/latest/meta-data/')).toMatchObject({
      code: 'BLOCKED_URL',
    });
    expect(validateManagedNavigationUrl('http://localhost:3100/zh')).toMatchObject({
      code: 'BLOCKED_URL',
    });
    expect(validateManagedNavigationUrl('http://localhost:3100/zh', {
      allowedPrivateHosts: ['localhost'],
    })).toBeNull();
  });

  it('enforces wildcard denylist, allowlist mode, and protected payment takeover gating', () => {
    const policy = {
      domainPolicy: {
        mode: 'open' as const,
        allowlist: [],
        denylist: ['*.evil.example'],
        protectedPaymentPatterns: true,
      },
    };
    expect(validateManagedNavigationUrl('https://tracker.evil.example/pixel', policy)).toMatchObject({
      code: 'BLOCKED_URL',
    });
    expect(validateManagedNavigationUrl('https://checkout.stripe.com/c/pay/cs_test_1', policy)).toMatchObject({
      code: 'POLICY_REQUIRES_USER',
    });
    expect(validateManagedNavigationUrl('https://developer.mozilla.org/zh-CN/', policy)).toBeNull();
  });
});

describe('Electron managed browser first document', () => {
  it('commits a blank document and installs the URL guard before loading the first destination', async () => {
    const { steps, target } = freshManagedTarget();
    const executor = new ElectronManagedBrowserExecutor();
    const url = 'https://example.com/';

    await executor.updateFloatingPill(target.contents, 'Waiting');
    expect(steps).toEqual([]);

    await executor.execute(target, 'session', { action: 'navigate', url });
    expect(steps).toEqual(['about:blank', 'guard', 'pill', 'dock-rects', url]);
  });

  it.each([
    ['a committed page', 'https://example.com/start', false],
    ['an in-flight first page', '', true],
  ])('does not replace %s with the blank document', async (_description, currentUrl, loading) => {
    const { steps, target } = freshManagedTarget(currentUrl, loading);
    const url = 'http://169.254.169.254/latest/meta-data/';

    const result = await new ElectronManagedBrowserExecutor().execute(target, 'session', { action: 'navigate', url });

    expect(result).toMatchObject({ ok: false, error: { code: 'BLOCKED_URL' } });
    expect(steps).toEqual(currentUrl ? ['guard', 'pill', 'dock-rects'] : ['guard']);
  });

  it('does not initialize a fresh document for a canceled operation', async () => {
    const { steps, target } = freshManagedTarget();
    const result = await new ElectronManagedBrowserExecutor().execute(
      target, 'session', { action: 'navigate', url: 'https://example.com/' }, undefined, AbortSignal.abort(),
    );

    expect(result).toMatchObject({ ok: false, error: { code: 'ABORTED' } });
    expect(steps).toEqual([]);
  });
});

describe('Electron managed browser text receipts', () => {
  const requestedUrl = 'https://example.com/start';
  const articleUrl = 'https://example.com/article?token=%5BREDACTED%5D';
  const nextUrl = 'https://example.com/next';
  const articleTitle = 'Managed article';

  function articleTarget(navigateDuringExtraction = false) {
    let url = requestedUrl;
    let generation = 1;
    const textOptions: unknown[] = [];
    const target: ManagedWebContentsTarget = {
      tabId: 'article-tab',
      contents: {
        isDestroyed: () => false,
        isLoading: () => false,
        getURL: () => url,
        loadURL: vi.fn(async () => { url = articleUrl; generation += 1; }),
        executeJavaScriptInIsolatedWorld: vi.fn(async (_world: number, [{ code }]: Array<{ code: string }>) => {
          if (code.includes('"op":"observe"')) {
            return { url, title: articleTitle, nodes: [], omittedNodeCount: 0 };
          }
          const options = code.match(/const opts = (.+);/);
          if (!options) return false;
          textOptions.push(JSON.parse(options[1]!));
          if (navigateDuringExtraction) { url = nextUrl; generation += 1; }
          return { text: 'Readable content', offset: 0, totalChars: 640, returnedChars: 16, hasMore: true, nextOffset: 16 };
        }),
      } as unknown as Electron.WebContents,
      documentGeneration: () => generation,
      markProgrammaticNavigation: vi.fn(),
      setActionLabel: vi.fn(),
    };
    return { target, textOptions };
  }

  it('returns the committed document identity in navigate(maxChars) and subsequent extract receipts', async () => {
    const { target, textOptions } = articleTarget();
    const executor = new ElectronManagedBrowserExecutor();
    const identity = { sessionId: 'session', tabId: target.tabId, url: articleUrl, title: articleTitle };

    const navigation = await executor.execute(target, 'session', { action: 'navigate', url: requestedUrl, maxChars: 600 });
    expect(navigation).toMatchObject({ ok: true, receipt: {
      observation: { ...identity, revision: 1 },
      extracted: { ...identity, revision: 1, text: 'Readable content', nextOffset: 16 },
    } });

    const extract = await executor.execute(target, 'session', { action: 'extract', offset: 16, query: 'article' });
    expect(extract).toMatchObject({ ok: true, receipt: {
      observation: { ...identity, revision: 2 },
      extracted: { ...identity, revision: 2 },
    } });
    expect(textOptions).toEqual([{ maxChars: 600 }, { offset: 16, query: 'article' }]);
  });

  it('reports a missed text condition with fresh evidence instead of claiming success', async () => {
    const { target } = articleTarget();
    const executor = new ElectronManagedBrowserExecutor();
    await executor.execute(target, 'session', { action: 'observe' });
    const result = await executor.execute(target, 'session', {
      action: 'wait', condition: 'text', value: 'Absent', revision: 1, timeoutMs: 100,
    });
    expect(result).toMatchObject({ ok: false, error: { code: 'TIMEOUT', observation: { revision: 2 } } });
  });

  it.each(['revision', 'generation'])('blocks a stale %s even when the other counter matches', async counter => {
    const { target } = articleTarget();
    const executor = new ElectronManagedBrowserExecutor();
    await executor.execute(target, 'session', { action: 'observe' });
    if (counter === 'generation') target.documentGeneration = () => 2;
    const result = await executor.execute(target, 'session', {
      action: 'click', ref: 'e1', revision: counter === 'revision' ? 2 : 1,
    });
    expect(result).toMatchObject({ ok: false, error: { code: 'STALE_OBSERVATION' } });
  });

  it('a mismatched navigation title fails verification', async () => {
    const { target } = articleTarget();
    const result = await new ElectronManagedBrowserExecutor().execute(target, 'session', {
      action: 'navigate', url: requestedUrl, expect: { titleIncludes: 'Missing title' },
    });
    expect(result).toMatchObject({ ok: false, error: { code: 'EXPECTATION_FAILED' } });
  });

  it('honors a heading boundary without a maxChars override', async () => {
    const { target, textOptions } = articleTarget();
    const result = await new ElectronManagedBrowserExecutor().execute(target, 'session', {
      action: 'navigate', url: requestedUrl, beforeHeading: 'Related articles',
    });

    expect(result).toMatchObject({ ok: true, receipt: { extracted: { url: articleUrl, title: articleTitle } } });
    expect(textOptions).toEqual([{ beforeHeading: 'Related articles' }]);
  });

  it('rejects text when the document changes between observation and extraction', async () => {
    const { target } = articleTarget(true);
    const result = await new ElectronManagedBrowserExecutor().execute(target, 'session', {
      action: 'navigate', url: requestedUrl, maxChars: 600,
    });

    expect(result).toMatchObject({ ok: false, error: { code: 'STALE_OBSERVATION', observation: { url: nextUrl } } });
  });
});

describe('ElectronManagedBrowserExecutor captureFrame fallback', () => {
  it('falls back to CDP Page.captureScreenshot when capturePage returns an empty image for a hidden WebContentsView', async () => {
    let attached = false;
    const attach = vi.fn(() => { attached = true; });
    const sendCommand = vi.fn(async (method: string) => {
      if (method === 'Page.captureScreenshot') {
        return { data: Buffer.from('cdp-jpeg-bytes').toString('base64') };
      }
      return {};
    });
    const wc = {
      isDestroyed: () => false,
      getURL: () => 'https://example.com/live',
      getTitle: () => 'Live Page',
      capturePage: vi.fn(async () => ({
        isEmpty: () => true,
        getSize: () => ({ width: 0, height: 0 }),
        toJPEG: () => Buffer.alloc(0),
      })),
      executeJavaScriptInIsolatedWorld: vi.fn(async () => ({ w: 1280, h: 720 })),
      debugger: {
        isAttached: () => attached,
        attach,
        sendCommand,
      },
    } as unknown as Electron.WebContents;

    const frame = await new ElectronManagedBrowserExecutor().captureFrame(wc);

    expect(attach).toHaveBeenCalledWith('1.3');
    expect(sendCommand).toHaveBeenCalledWith('Page.captureScreenshot', {
      format: 'jpeg',
      quality: 72,
      fromSurface: true,
    });
    expect(frame).toMatchObject({
      data: Buffer.from('cdp-jpeg-bytes').toString('base64'),
      mimeType: 'image/jpeg',
      width: 1280,
      height: 720,
      url: 'https://example.com/live',
      title: 'Live Page',
    });
  });

  it('switches mobile/desktop viewport presets via CDP emulation and dispatches touch events in mobile mode', async () => {
    let attached = false;
    const attach = vi.fn(() => { attached = true; });
    const sendCommand = vi.fn(async () => ({}));
    const sendInputEvent = vi.fn();
    const wc = {
      isDestroyed: () => false,
      focus: vi.fn(),
      getZoomFactor: () => 1,
      sendInputEvent,
      executeJavaScriptInIsolatedWorld: vi.fn(async () => ({ w: 390, h: 844 })),
      debugger: {
        isAttached: () => attached,
        attach,
        sendCommand,
      },
    } as unknown as Electron.WebContents;

    const executor = new ElectronManagedBrowserExecutor();
    const mobile = await executor.setViewportPreset(wc, 'mobile');
    expect(mobile).toEqual({ width: 390, height: 844, dpr: 2, preset: 'mobile' });
    expect(sendCommand).toHaveBeenCalledWith('Emulation.setDeviceMetricsOverride', expect.objectContaining({
      width: 390,
      height: 844,
      deviceScaleFactor: 2,
      mobile: true,
    }));
    expect(sendCommand).toHaveBeenCalledWith('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });

    await executor.dispatchInteractiveInput(wc, { kind: 'pointer', phase: 'click', x: 0.5, y: 0.5, inputMode: 'touch' });
    expect(sendCommand).toHaveBeenCalledWith('Input.dispatchTouchEvent', expect.objectContaining({ type: 'touchStart' }));
    expect(sendCommand).toHaveBeenCalledWith('Input.dispatchTouchEvent', expect.objectContaining({ type: 'touchEnd' }));
    expect(sendInputEvent).not.toHaveBeenCalled();

    const desktop = await executor.setViewportPreset(wc, 'desktop');
    expect(desktop.preset).toBe('desktop');
    expect(sendCommand).toHaveBeenCalledWith('Emulation.clearDeviceMetricsOverride');
    expect(sendCommand).toHaveBeenCalledWith('Emulation.setTouchEmulationEnabled', { enabled: false, maxTouchPoints: 0 });
  });

  it('populates viewport and visual dimensions on canvas fallback and supports cropped captureRegion', async () => {
    const capturePage = vi.fn(async (rect?: { x: number; y: number; width: number; height: number }) => ({
      isEmpty: () => false,
      toJPEG: () => Buffer.from(rect ? `crop:${rect.x},${rect.y},${rect.width}x${rect.height}` : 'full-frame'),
    }));
    const target: ManagedWebContentsTarget = {
      tabId: 'canvas-tab',
      contents: {
        isDestroyed: () => false,
        isLoading: () => false,
        getURL: () => 'https://charts.example/dashboard',
        getTitle: () => 'Dashboard',
        capturePage,
        executeJavaScript: vi.fn(async () => []),
        executeJavaScriptInIsolatedWorld: vi.fn(async (_world: number, [{ code }]: Array<{ code: string }>) => {
          if (code.includes('"op":"observe"')) {
            return {
              url: 'https://charts.example/dashboard',
              title: 'Dashboard',
              viewport: { width: 540, height: 820, scrollX: 0, scrollY: 0 },
              nodes: [{ ref: 'e1', role: 'button', name: 'Zoom', states: [], bounds: { x: 10, y: 20, width: 60, height: 30 } }],
              omittedNodeCount: 0,
            };
          }
          if (code.includes('canvas,embed')) return true;
          if (code.includes('window.innerWidth')) return { w: 540, h: 820 };
          return true;
        }),
      } as unknown as Electron.WebContents,
      documentGeneration: () => 1,
      markProgrammaticNavigation: vi.fn(),
      setActionLabel: vi.fn(),
    };

    const executor = new ElectronManagedBrowserExecutor();
    const res = await executor.execute(target, 'sess-canvas', { action: 'observe' });
    expect(res.ok).toBe(true);
    if (!res.ok || !res.receipt.observation) throw new Error('Expected observation');
    expect(res.receipt.observation.viewport).toEqual({
      width: 540,
      height: 820,
      scrollX: 0,
      scrollY: 0,
      scrollHeight: 820,
      scrollPercent: 100,
    });
    expect(res.receipt.observation.visual).toMatchObject({
      mimeType: 'image/jpeg',
      width: 540,
      height: 820,
    });

    const cropped = await executor.captureRegion(target.contents, { x: 100, y: 120, width: 220, height: 180 });
    expect(cropped.width).toBe(220);
    expect(cropped.height).toBe(180);
    expect(Buffer.from(cropped.data, 'base64').toString()).toBe('crop:100,120,220x180');
  });

  it('defers Network.getResponseBody until network action is requested and detaches CDP on detachSession', async () => {
    let attached = false;
    let messageHandler: ((event: unknown, method: string, params: unknown) => void) | undefined;
    const attach = vi.fn(() => { attached = true; });
    const detach = vi.fn(() => { attached = false; });
    const removeListener = vi.fn((event: string, fn: unknown) => {
      if (event === 'message' && fn === messageHandler) messageHandler = undefined;
    });
    const sendCommand = vi.fn(async (method: string, params?: Record<string, unknown>) => {
      if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'main' } } };
      if (method === 'Network.getResponseBody' && params?.requestId === 'req-1') {
        return { body: JSON.stringify({ ok: true, count: 3 }), base64Encoded: false };
      }
      return {};
    });
    const wc = {
      isDestroyed: () => false,
      isLoading: () => false,
      isLoadingMainFrame: () => false,
      getURL: () => 'https://example.com/app',
      getTitle: () => 'App',
      executeJavaScript: vi.fn(async () => []),
      executeJavaScriptInIsolatedWorld: vi.fn(async (_world: number, [{ code }]: Array<{ code: string }>) => {
        if (code.includes('"op":"observe"')) {
          return { url: 'https://example.com/app', title: 'App', nodes: [], omittedNodeCount: 0 };
        }
        return true;
      }),
      debugger: {
        isAttached: () => attached,
        attach,
        detach,
        on: vi.fn((event: string, fn: (e: unknown, m: string, p: unknown) => void) => {
          if (event === 'message') messageHandler = fn;
        }),
        once: vi.fn(),
        removeListener,
        sendCommand,
      },
    } as unknown as Electron.WebContents;
    const target: ManagedWebContentsTarget = {
      tabId: 'net-tab',
      contents: wc,
      documentGeneration: () => 1,
      markProgrammaticNavigation: vi.fn(),
      setActionLabel: vi.fn(),
    };

    const executor = new ElectronManagedBrowserExecutor();
    await executor.execute(target, 'sess-net', { action: 'observe', visual: 'never' });
    expect(messageHandler).toBeDefined();

    // Emit network events: loadingFinished must NOT eagerly call Network.getResponseBody.
    messageHandler?.({}, 'Network.requestWillBeSent', { requestId: 'req-1', request: { method: 'GET' } });
    messageHandler?.({}, 'Network.responseReceived', {
      requestId: 'req-1',
      type: 'Fetch',
      response: { url: 'https://example.com/api/items', status: 200, mimeType: 'application/json' },
    });
    messageHandler?.({}, 'Network.loadingFinished', { requestId: 'req-1' });

    expect(sendCommand).not.toHaveBeenCalledWith('Network.getResponseBody', expect.anything());

    // Calling network action lazily fetches and sanitizes the matched body.
    const netRes = await executor.execute(target, 'sess-net', { action: 'network', urlIncludes: '/api/items' });
    expect(netRes.ok).toBe(true);
    expect(sendCommand).toHaveBeenCalledWith('Network.getResponseBody', { requestId: 'req-1' });
    if (netRes.ok && netRes.receipt.network) {
      expect(netRes.receipt.network.entries[0]?.bodyJson).toEqual({ ok: true, count: 3 });
    }

    // Releasing the session disables CDP domains, removes listeners, and detaches debugger.
    await executor.detachSession(wc);
    expect(sendCommand).toHaveBeenCalledWith('Fetch.disable');
    expect(sendCommand).toHaveBeenCalledWith('Network.disable');
    expect(sendCommand).toHaveBeenCalledWith('Target.setAutoAttach', {
      autoAttach: false,
      waitForDebuggerOnStart: false,
    });
    expect(removeListener).toHaveBeenCalledWith('message', expect.any(Function));
    expect(detach).toHaveBeenCalledTimes(1);
    expect(attached).toBe(false);
  });

  it('coalesces concurrent captureFrame calls for the same WebContents', async () => {
    let resolveCapture!: (value: unknown) => void;
    const capturePage = vi.fn(() => new Promise((resolve) => { resolveCapture = resolve; }));
    const wc = {
      isDestroyed: () => false,
      getURL: () => 'https://example.com/live',
      getTitle: () => 'Live',
      capturePage,
      executeJavaScriptInIsolatedWorld: vi.fn(async () => ({ w: 800, h: 600 })),
    } as unknown as Electron.WebContents;

    const executor = new ElectronManagedBrowserExecutor();
    const p1 = executor.captureFrame(wc);
    const p2 = executor.captureFrame(wc);
    resolveCapture({
      isEmpty: () => false,
      getSize: () => ({ width: 800, height: 600 }),
      toJPEG: () => Buffer.from('frame-bytes'),
    });
    const [f1, f2] = await Promise.all([p1, p2]);
    expect(capturePage).toHaveBeenCalledTimes(1);
    expect(f1.data).toBe(f2.data);
  });

  it('does not toggle in-page overlay visibility during query_dom', async () => {
    const executedScripts: string[] = [];
    const wc = {
      isDestroyed: () => false,
      isLoadingMainFrame: () => false,
      getURL: () => 'https://example.com/list',
      getTitle: () => 'List',
      executeJavaScriptInIsolatedWorld: vi.fn(async (_worldId: number, scripts: Array<{ code: string }>) => {
        const code = scripts[0]?.code ?? '';
        executedScripts.push(code);
        if (code.includes('querySelectorAll')) {
          return { url: 'https://example.com/list', title: 'List', totalMatched: 1, items: [{ title: 'Row 1' }] };
        }
        return true;
      }),
    } as unknown as Electron.WebContents;

    const executor = new ElectronManagedBrowserExecutor();
    const res = await executor.executeAction(
      { tabId: 'tab-q', contents: wc, setActionLabel: vi.fn() },
      'sess-q',
      { action: 'query_dom', selector: 'li', fields: { title: '.' } },
    );
    expect(res.ok).toBe(true);
    // Must never hide/restore the overlay host (`style.display = 'none'`) during query_dom.
    expect(executedScripts.some((code) => code.includes("display = 'none'"))).toBe(false);
  });
});
