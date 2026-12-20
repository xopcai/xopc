import { buildAgentOverlayDockRectsScript } from '@xopcai/browser-control-contract';
import { describe, expect, it, vi } from 'vitest';

import { ElectronManagedBrowserExecutor, validateManagedNavigationUrl } from '../managed-executor.js';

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

describe('ElectronManagedBrowserExecutor overlay & LiveView helpers', () => {
  it('skips overlay injection on empty URL and caches dock rects on committed pages', async () => {
    let url = '';
    const calls: string[] = [];
    const wc = {
      isDestroyed: () => false,
      getURL: () => url,
      executeJavaScriptInIsolatedWorld: vi.fn(async (_world: number, [{ code }]: Array<{ code: string }>) => {
        if (code === buildAgentOverlayDockRectsScript()) {
          calls.push('dock-rects');
          return { takeover: { x: 10, y: 10, width: 80, height: 28 } };
        }
        calls.push('overlay');
        return undefined;
      }),
      debugger: { isAttached: () => false },
    } as unknown as Electron.WebContents;

    const executor = new ElectronManagedBrowserExecutor();
    await executor.updateFloatingPill(wc, 'Running');
    expect(calls).toEqual([]);

    url = 'https://example.com/';
    await executor.updateFloatingPill(wc, 'Running');
    expect(calls).toEqual(['overlay', 'dock-rects']);
    expect(executor.getOverlayDockRects(wc)?.takeover).toMatchObject({ x: 10, y: 10 });

    await executor.updateFloatingPill(wc, null);
    expect(executor.getOverlayDockRects(wc)).toBeUndefined();
  });

  it('switches mobile/desktop viewport presets via CDP emulation', async () => {
    const sent: Array<{ method: string; params?: unknown }> = [];
    const wc = {
      isDestroyed: () => false,
      getURL: () => 'https://example.com/',
      executeJavaScriptInIsolatedWorld: vi.fn(async () => ({ w: 1280, h: 720 })),
      debugger: {
        isAttached: () => true,
        attach: vi.fn(),
        sendCommand: vi.fn(async (method: string, params?: unknown) => {
          sent.push({ method, params });
        }),
      },
    } as unknown as Electron.WebContents;

    const executor = new ElectronManagedBrowserExecutor();
    const mobile = await executor.setViewportPreset(wc, 'mobile');
    expect(mobile).toEqual({ width: 390, height: 844, dpr: 2, preset: 'mobile' });
    expect(sent.some((s) => s.method === 'Emulation.setDeviceMetricsOverride')).toBe(true);

    const desktop = await executor.setViewportPreset(wc, 'desktop');
    expect(desktop).toEqual({ width: 1280, height: 720, dpr: 1, preset: 'desktop' });
    expect(sent.some((s) => s.method === 'Emulation.clearDeviceMetricsOverride')).toBe(true);
  });
});
