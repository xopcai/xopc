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
