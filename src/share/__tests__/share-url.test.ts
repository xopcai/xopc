import { beforeEach, describe, expect, it, vi } from 'vitest';

const { mockedGetTailscaleState } = vi.hoisted(() => ({
  mockedGetTailscaleState: vi.fn(() => ({
    mode: 'off' as 'off' | 'serve' | 'funnel',
    active: false,
    hostname: null as string | null,
    resetOnExit: true,
  })),
}));
vi.mock('../../gateway/tailscale-lifecycle.js', () => ({
  getTailscaleExposureState: mockedGetTailscaleState,
}));

import {
  resolveReachabilityForList,
  resolveShareUrl,
  resolveSiteShareUrl,
} from '../share-url.js';

describe('resolveShareUrl', () => {
  beforeEach(() => {
    mockedGetTailscaleState.mockReturnValue({
      mode: 'off',
      active: false,
      hostname: null,
      resetOnExit: true,
    });
  });

  it('returns lan reachability for non-loopback gateway without reverse proxy or Tailscale', () => {
    const resolved = resolveShareUrl('token123', { gatewayHost: '192.168.1.10', gatewayPort: 18790 });

    expect(resolved.reachability).toBe('lan');
    expect(resolved.shareUrl).toBe('http://192.168.1.10:18790/s/token123');
    expect(resolved.lanUrl).toBeNull();
  });

  it('returns local-only for loopback gateway without reverse proxy or Tailscale', () => {
    const resolved = resolveShareUrl('token123', { gatewayHost: '127.0.0.1', gatewayPort: 18790 });

    expect(resolved.reachability).toBe('local-only');
    expect(resolved.shareUrl).toBe('http://localhost:18790/s/token123');
    expect(resolved.lanUrl).toBeNull();
    expect(resolved.reachabilityHint).toContain('托管分享服务');
  });

  it('reports public via the user-configured reverse-proxy URL', () => {
    const resolved = resolveShareUrl('token123', {
      gatewayHost: '127.0.0.1',
      gatewayPort: 18790,
      reverseProxyPublicUrl: 'https://gateway.example.com',
    });

    expect(resolved.reachability).toBe('public');
    expect(resolved.shareUrl).toBe('https://gateway.example.com/s/token123');
    expect(resolved.reachabilityHint).toBeNull();
  });

  it('strips a trailing slash on the reverse-proxy URL before joining the share path', () => {
    const resolved = resolveShareUrl('token123', {
      gatewayHost: '127.0.0.1',
      gatewayPort: 18790,
      reverseProxyPublicUrl: 'https://gateway.example.com/',
    });

    expect(resolved.shareUrl).toBe('https://gateway.example.com/s/token123');
  });

  it('reports tailnet reachability when Tailscale Serve is active', () => {
    mockedGetTailscaleState.mockReturnValue({
      mode: 'serve',
      active: true,
      hostname: 'my-mac.tail123.ts.net.',
      resetOnExit: true,
    });

    const resolved = resolveShareUrl('token123', { gatewayHost: '127.0.0.1', gatewayPort: 18790 });

    expect(resolved.reachability).toBe('tailnet');
    expect(resolved.shareUrl).toBe('https://my-mac.tail123.ts.net/s/token123');
    expect(resolved.reachabilityHint).toContain('Tailnet');
  });

  it('reports public reachability when Tailscale Funnel is active', () => {
    mockedGetTailscaleState.mockReturnValue({
      mode: 'funnel',
      active: true,
      hostname: 'my-mac.tail123.ts.net',
      resetOnExit: true,
    });

    const resolved = resolveShareUrl('token123', { gatewayHost: '127.0.0.1', gatewayPort: 18790 });

    expect(resolved.reachability).toBe('public');
    expect(resolved.shareUrl).toBe('https://my-mac.tail123.ts.net/s/token123');
    expect(resolved.reachabilityHint).toBeNull();
  });

  it('prefers reverse-proxy URL over Tailscale when both are configured', () => {
    mockedGetTailscaleState.mockReturnValue({
      mode: 'serve',
      active: true,
      hostname: 'my-mac.tail123.ts.net',
      resetOnExit: true,
    });

    const resolved = resolveShareUrl('token123', {
      gatewayHost: '127.0.0.1',
      gatewayPort: 18790,
      reverseProxyPublicUrl: 'https://gateway.example.com',
    });

    expect(resolved.reachability).toBe('public');
    expect(resolved.shareUrl).toBe('https://gateway.example.com/s/token123');
  });
});

describe('resolveReachabilityForList', () => {
  beforeEach(() => {
    mockedGetTailscaleState.mockReturnValue({
      mode: 'off',
      active: false,
      hostname: null,
      resetOnExit: true,
    });
  });

  it('reports public when reverse-proxy URL is configured', () => {
    const reachability = resolveReachabilityForList({
      gatewayHost: '127.0.0.1',
      gatewayPort: 18790,
      reverseProxyPublicUrl: 'https://gateway.example.com',
    });
    expect(reachability).toBe('public');
  });

  it('reports tailnet when Tailscale Serve is active', () => {
    mockedGetTailscaleState.mockReturnValue({
      mode: 'serve',
      active: true,
      hostname: 'my-mac.tail123.ts.net',
      resetOnExit: true,
    });
    expect(resolveReachabilityForList({ gatewayHost: '127.0.0.1', gatewayPort: 18790 })).toBe('tailnet');
  });

  it('falls through to lan / local-only when reverse-proxy URL is empty', () => {
    expect(
      resolveReachabilityForList({
        gatewayHost: '192.168.1.10',
        gatewayPort: 18790,
        reverseProxyPublicUrl: '',
      }),
    ).toBe('lan');

    expect(
      resolveReachabilityForList({
        gatewayHost: '127.0.0.1',
        gatewayPort: 18790,
        reverseProxyPublicUrl: null,
      }),
    ).toBe('local-only');
  });
});

describe('resolveSiteShareUrl', () => {
  const baseCtx = {
    gatewayHost: '127.0.0.1',
    gatewayPort: 18790,
    token: 'sitetok',
    subdomainLabel: 'sitelabel',
    publicHostSuffix: '',
  };

  beforeEach(() => {
    mockedGetTailscaleState.mockReturnValue({
      mode: 'off',
      active: false,
      hostname: null,
      resetOnExit: true,
    });
  });

  it('uses the reverse-proxy subpath when reverseProxyPublicUrl is configured', () => {
    const resolved = resolveSiteShareUrl({
      ...baseCtx,
      reverseProxyPublicUrl: 'https://gateway.example.com',
    });

    expect(resolved.reachability).toBe('public');
    expect(resolved.shareUrl).toBe('https://gateway.example.com/site/sitetok/');
    expect(resolved.thumbnailUrl).toBe('https://gateway.example.com/site/sitetok/thumbnail');
  });

  it('uses Tailscale Serve HTTPS URL with tailnet reachability', () => {
    mockedGetTailscaleState.mockReturnValue({
      mode: 'serve',
      active: true,
      hostname: 'my-mac.tail123.ts.net',
      resetOnExit: true,
    });

    const resolved = resolveSiteShareUrl(baseCtx);

    expect(resolved.reachability).toBe('tailnet');
    expect(resolved.shareUrl).toBe('https://my-mac.tail123.ts.net/site/sitetok/');
    expect(resolved.thumbnailUrl).toBe('https://my-mac.tail123.ts.net/site/sitetok/thumbnail');
  });

  it('falls back to the bind host with local-only / lan when nothing public is configured', () => {
    const local = resolveSiteShareUrl(baseCtx);
    expect(local.reachability).toBe('local-only');
    expect(local.shareUrl).toBe('http://127.0.0.1:18790/site/sitetok/');
    expect(local.thumbnailUrl).toBe('http://127.0.0.1:18790/site/sitetok/thumbnail');

    const lan = resolveSiteShareUrl({ ...baseCtx, gatewayHost: '192.168.1.10' });
    expect(lan.reachability).toBe('lan');
    expect(lan.shareUrl).toBe('http://192.168.1.10:18790/site/sitetok/');
  });
});
