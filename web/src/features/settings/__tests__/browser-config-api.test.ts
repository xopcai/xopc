import { describe, expect, it } from 'vitest';

import {
  buildBrowserConfig,
  parseBrowserSettings,
  validateBrowserSettings,
} from '../config-api';

describe('browser config API', () => {
  it('defaults to Managed Real Chrome (headed + startMinimized) while keeping a usable CDP endpoint', () => {
    const state = parseBrowserSettings({});

    expect(state.driverKind).toBe('managed_chrome');
    expect(state.windowMode).toBe('headed');
    expect(state.startMinimized).toBe(true);
    expect(state.chromeChannel).toBe('auto');
    expect(state.cdpEndpoint).toBe('http://127.0.0.1:9222');
    expect(validateBrowserSettings(state)).toBeNull();
  });

  it('builds managed_chrome, chrome_attach, electron, and cdp configuration shapes cleanly', () => {
    const managed = parseBrowserSettings({
      browser: {
        enabled: true,
        driver: { kind: 'managed_chrome', windowMode: 'headless', startMinimized: false, channel: 'edge' },
        profile: { storage: 'named', name: 'work' },
      },
    });
    expect(buildBrowserConfig(managed)).toMatchObject({
      enabled: true,
      driver: { kind: 'managed_chrome', windowMode: 'headless', startMinimized: false, channel: 'edge' },
      profile: { storage: 'named', name: 'work' },
    });

    const attach = parseBrowserSettings({
      browser: {
        enabled: true,
        driver: { kind: 'chrome_attach', channel: 'chrome', port: 9222, userDataDir: '/tmp/chrome' },
      },
    });
    expect(buildBrowserConfig(attach)).toMatchObject({
      enabled: true,
      driver: { kind: 'chrome_attach', channel: 'chrome', port: 9222, userDataDir: '/tmp/chrome' },
    });

    const electron = parseBrowserSettings({
      browser: { enabled: true, driver: { kind: 'electron' } },
    });
    expect(buildBrowserConfig(electron)).toMatchObject({
      enabled: true,
      driver: { kind: 'electron' },
    });

    const cdp = parseBrowserSettings({
      browser: {
        enabled: true,
        driver: { kind: 'cdp', endpoint: 'http://127.0.0.1:9333' },
        observation: { maxNodes: 240, maxCharacters: 16_000, visualFallback: false },
        limits: { actionTimeoutMs: 20_000, sessionTimeoutMs: 600_000 },
        security: {
          allowedPrivateHosts: ['localhost'],
          crossDomainNavigation: 'ask',
          uploads: 'deny',
          consequentialActions: 'allow',
        },
      },
    });

    expect(buildBrowserConfig(cdp)).toEqual({
      enabled: true,
      driver: { kind: 'cdp', endpoint: 'http://127.0.0.1:9333' },
      observation: { maxNodes: 240, maxCharacters: 16_000, visualFallback: false },
      limits: { actionTimeoutMs: 20_000, sessionTimeoutMs: 600_000 },
      routing: {
        localChromeDomains: [],
      },
      security: {
        privateNetworks: 'deny',
        allowedPrivateHosts: ['localhost'],
        domainPolicy: {
          mode: 'open',
          allowlist: [],
          denylist: [],
          protectedPaymentPatterns: true,
        },
        crossDomainNavigation: 'ask',
        uploads: 'deny',
        consequentialActions: 'allow',
      },
    });
  });

  it('rejects invalid URLs, invalid attach ports, and out-of-range observation limits before autosave', () => {
    const state = parseBrowserSettings({});
    expect(validateBrowserSettings({ ...state, driverKind: 'cdp', cdpEndpoint: 'not a URL' })).toMatch(/valid CDP/i);
    expect(validateBrowserSettings({ ...state, driverKind: 'chrome_attach', attachPort: '99999' })).toMatch(/Attach port/i);
    expect(validateBrowserSettings({ ...state, maxNodes: 501 })).toMatch(/Max nodes/i);
    expect(validateBrowserSettings({ ...state, domainDenylist: 'https://evil.com/path' })).toMatch(/Invalid denylist domain/i);
    expect(validateBrowserSettings({ ...state, allowedPrivateHosts: '*.internal' })).toMatch(/Invalid private host/i);
    expect(validateBrowserSettings({ ...state, actionTimeoutMs: 500 }, true)).toContain('单步操作超时');
    expect(validateBrowserSettings({ ...state, sessionTimeoutMs: 30_000 }, true)).toContain('会话空闲超时');
    expect(validateBrowserSettings({
      ...state,
      domainPolicyMode: 'allowlist',
      domainAllowlist: 'example.com\n*.corp.example',
      localChromeDomains: '*.intranet.local',
    })).toBeNull();
  });
});
