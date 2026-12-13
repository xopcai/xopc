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
      executeJavaScriptInIsolatedWorld: vi.fn(async () => {
        if (!url) throw new Error('No committed document.');
        steps.push('pill');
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
    expect(steps).toEqual(['about:blank', 'pill', 'guard', url]);
  });

  it.each([
    ['a committed page', 'https://example.com/start', false],
    ['an in-flight first page', '', true],
  ])('does not replace %s with the blank document', async (_description, currentUrl, loading) => {
    const { steps, target } = freshManagedTarget(currentUrl, loading);
    const url = 'http://169.254.169.254/latest/meta-data/';

    const result = await new ElectronManagedBrowserExecutor().execute(target, 'session', { action: 'navigate', url });

    expect(result).toMatchObject({ ok: false, error: { code: 'BLOCKED_URL' } });
    expect(steps).toEqual(currentUrl ? ['pill', 'guard'] : ['guard']);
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

  it('review contract: a mismatched navigation title fails verification', async () => {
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
