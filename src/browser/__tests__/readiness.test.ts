import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Config } from '../../config/schema.js';
import { buildBrowserSetupDeepLink, checkBrowserReadiness } from '../readiness.js';

vi.mock('../providers/playwright-doctor.js', () => ({ playwrightChromiumDoctor: vi.fn() }));
vi.mock('../providers/browser-ext-install.js', () => ({ browserExtDoctor: vi.fn() }));

import { browserExtDoctor } from '../providers/browser-ext-install.js';
import { playwrightChromiumDoctor } from '../providers/playwright-doctor.js';

const playwrightDoctor = vi.mocked(playwrightChromiumDoctor);
const extensionDoctor = vi.mocked(browserExtDoctor);

function cfg(driver: Config['browser']['driver']): Config {
  return { browser: { enabled: true, driver } } as Config;
}

describe('browser readiness', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    delete process.env.BROWSERBASE_API_KEY;
    delete process.env.BROWSER_USE_API_KEY;
    delete process.env.XOPC_SERVICE_MARKER;
  });

  afterEach(() => vi.unstubAllGlobals());

  it.each(['extension', 'playwright', 'cdp', 'remote'] as const)('links directly to the %s driver', (driver) => {
    expect(buildBrowserSetupDeepLink(driver)).toBe(`/settings/agent-browser?driver=${driver}`);
  });

  it('reports a missing Playwright Chromium', async () => {
    playwrightDoctor.mockResolvedValue({ installed: false, reason: 'missing' });
    const error = await checkBrowserReadiness(cfg({ kind: 'playwright', headless: true }));
    expect(error?.hint).toMatchObject({ driver: 'playwright', reason: 'chromium_missing' });
  });

  it('accepts installed extension artifacts', async () => {
    extensionDoctor.mockResolvedValue({ installed: true } as never);
    expect(await checkBrowserReadiness(cfg({ kind: 'extension' }))).toBeNull();
  });

  it('accepts a connected remote Chrome endpoint without server-side extension files', async () => {
    extensionDoctor.mockResolvedValue({ installed: false } as never);

    expect(await checkBrowserReadiness(cfg({ kind: 'extension' }), {
      extensionConnected: true,
      checkExtensionInstall: false,
    })).toBeNull();
    expect(extensionDoctor).not.toHaveBeenCalled();
  });

  it('reports a missing remote endpoint without scanning server-side extension files', async () => {
    const error = await checkBrowserReadiness(cfg({ kind: 'extension' }), {
      extensionConnected: false,
      checkExtensionInstall: false,
    });

    expect(error?.hint).toMatchObject({ driver: 'extension', reason: 'extension_not_connected' });
    expect(extensionDoctor).not.toHaveBeenCalled();
  });

  it('reports unreachable CDP endpoints', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));
    const error = await checkBrowserReadiness(cfg({ kind: 'cdp', endpoint: 'ws://127.0.0.1:9222/devtools/browser/x' }));
    expect(error?.hint).toMatchObject({ driver: 'cdp', reason: 'cdp_unreachable' });
  });

  it('keeps explicit extension driver honest inside Electron instead of silently falling back', async () => {
    process.env.XOPC_SERVICE_MARKER = 'electron';
    playwrightDoctor.mockResolvedValue({ installed: true, executablePath: '/usr/bin/chromium', source: 'system' });
    const error = await checkBrowserReadiness(cfg({ kind: 'extension' }), {
      extensionConnected: false,
      checkExtensionInstall: false,
    });
    expect(error?.hint).toMatchObject({ driver: 'extension', reason: 'extension_not_connected' });
    expect(playwrightDoctor).not.toHaveBeenCalled();
  });

  it('allows Electron native desktop browser fallback for disconnected extension when allowElectronFallback is enabled', async () => {
    process.env.XOPC_SERVICE_MARKER = 'electron';
    const error = await checkBrowserReadiness(cfg({ kind: 'extension' }), {
      extensionConnected: false,
      checkExtensionInstall: false,
      desktopManagedConnected: true,
      allowElectronFallback: true,
    });
    expect(error).toBeNull();
    expect(playwrightDoctor).not.toHaveBeenCalled();
  });

  it('allows Electron Chromium fallback for disconnected extension when desktop endpoint is absent', async () => {
    process.env.XOPC_SERVICE_MARKER = 'electron';
    playwrightDoctor.mockResolvedValue({ installed: true, executablePath: '/usr/bin/chromium', source: 'system' });
    const error = await checkBrowserReadiness(cfg({ kind: 'extension' }), {
      extensionConnected: false,
      checkExtensionInstall: false,
      desktopManagedConnected: false,
      allowElectronFallback: true,
    });
    expect(error).toBeNull();
    expect(playwrightDoctor).toHaveBeenCalledOnce();
  });

  it('still reports extension_not_connected when allowElectronFallback is enabled but neither desktop nor Chromium is available', async () => {
    process.env.XOPC_SERVICE_MARKER = 'electron';
    playwrightDoctor.mockResolvedValue({ installed: false, reason: 'missing' });
    const error = await checkBrowserReadiness(cfg({ kind: 'extension' }), {
      extensionConnected: false,
      checkExtensionInstall: false,
      desktopManagedConnected: false,
      allowElectronFallback: true,
    });
    expect(error?.hint).toMatchObject({ driver: 'extension', reason: 'extension_not_connected' });
  });

  it('accepts system Chromium for built-in playwright driver with zero extra install', async () => {
    playwrightDoctor.mockResolvedValue({ installed: true, executablePath: '/usr/bin/chromium', source: 'system' });
    expect(await checkBrowserReadiness(cfg({ kind: 'playwright', headless: true }))).toBeNull();
    expect(playwrightDoctor).toHaveBeenCalledOnce();
  });

  it('treats playwright driver as ready when a connected Chrome extension is preferred', async () => {
    playwrightDoctor.mockResolvedValue({ installed: false, reason: 'missing' });
    expect(await checkBrowserReadiness(cfg({ kind: 'playwright', headless: true }), {
      extensionConnected: true,
      preferConnectedExtension: true,
    })).toBeNull();
    expect(playwrightDoctor).not.toHaveBeenCalled();
  });

  it('requires remote provider credentials', async () => {
    const error = await checkBrowserReadiness(cfg({ kind: 'remote', provider: 'browserbase' }));
    expect(error?.hint).toMatchObject({ driver: 'remote', reason: 'remote_api_key_missing' });
  });
});
