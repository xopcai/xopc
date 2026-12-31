import type { Browser, BrowserContext, Page } from 'playwright-core';

import type { Config } from '../../config/schema.js';
import { isCloudCellMode } from '../../infra/cloud-cell-mode.js';
import { createLogger } from '../../utils/logger.js';
import { loadPlaywrightCoreModule } from '../providers/playwright-doctor.js';
import {
  hasGraphicalDisplay,
  resolveManagedChromeBinary,
  type ManagedChromeChannel,
  type ResolvedChromeBinary,
} from './chrome-binary.js';
import {
  focusChromeWindowForPage,
  managedChromePool,
  minimizeChromeWindowForPage,
  shutdownAllManagedChrome,
  type ManagedChromeInstance,
  type WindowAnchorBounds,
} from './chrome-process.js';
import { resolveManagedChromeProfile } from './chrome-profile-manager.js';

const log = createLogger('ManagedChrome');

export interface LaunchManagedChromeOptions {
  sessionId: string;
  config: Config['browser'];
  navigationOrigin?: string;
  /** Optional explicit window mode override (defaults to config or GUI auto-detection). */
  windowMode?: 'headed' | 'headless';
  /** Optional explicit startMinimized override (defaults to config or true). */
  startMinimized?: boolean;
  /** Optional pre-resolved binary so caller can check availability before deciding fallback. */
  binary?: ResolvedChromeBinary;
  /** Optional profile root directory override (primarily for tests). */
  profileBaseDir?: string;
  /** Optional warm idle retention TTL override (0 shuts down Chrome immediately on close). */
  idleTtlMs?: number;
}

export interface ManagedChromeSessionResult {
  readonly sessionId: string;
  readonly browser: Browser;
  readonly context: BrowserContext;
  readonly initialPage: Page;
  readonly windowMode: 'headed' | 'headless';
  readonly binary: ResolvedChromeBinary;
  readonly instance: ManagedChromeInstance;
  focusNativeWindow(anchorBounds?: WindowAnchorBounds): Promise<void>;
  minimizeNativeWindow(): Promise<void>;
  close(): Promise<void>;
}

/** Resolve effective window mode (`headed` on desktop GUI, `headless` on CI/server). */
export function resolveManagedChromeWindowMode(
  config: Config['browser'],
  override?: 'headed' | 'headless',
): 'headed' | 'headless' {
  if (override) return override;
  if (config.driver.kind === 'managed_chrome') {
    if (config.driver.windowMode === 'headless') return 'headless';
    return hasGraphicalDisplay() ? 'headed' : 'headless';
  }
  if (config.driver.kind === 'playwright') {
    if (config.driver.headless) return 'headless';
    return hasGraphicalDisplay() ? 'headed' : 'headless';
  }
  return hasGraphicalDisplay() ? 'headed' : 'headless';
}

export function resolveManagedChromeStartMinimized(
  config: Config['browser'],
  override?: boolean,
): boolean {
  if (typeof override === 'boolean') return override;
  if (config.driver.kind === 'managed_chrome') {
    return config.driver.startMinimized;
  }
  return true;
}

export async function findManagedChromeBinaryForConfig(
  config: Config['browser'],
): Promise<ResolvedChromeBinary | undefined> {
  const executablePath = config.driver.kind === 'managed_chrome' || config.driver.kind === 'playwright'
    ? config.driver.executablePath
    : undefined;
  const channel: ManagedChromeChannel = config.driver.kind === 'managed_chrome'
    ? config.driver.channel
    : 'auto';
  return resolveManagedChromeBinary({ executablePath, channel });
}

/**
 * Launch or attach to a pooled Managed Real Chrome process over native
 * browser-level CDP (`chromium.connectOverCDP`), backed by `NetworkGuardProxy`.
 */
export async function launchManagedChromeSession(
  options: LaunchManagedChromeOptions,
): Promise<ManagedChromeSessionResult> {
  const binary = options.binary ?? await findManagedChromeBinaryForConfig(options.config);
  if (!binary) {
    throw new Error('No local Chrome, Edge, Brave, or Chromium binary was found on this machine.');
  }

  const windowMode = resolveManagedChromeWindowMode(options.config, options.windowMode);
  const startMinimized = resolveManagedChromeStartMinimized(options.config, options.startMinimized);
  const profile = resolveManagedChromeProfile(options.config, options.sessionId, options.profileBaseDir);

  const instance = await managedChromePool.acquire({
    sessionId: options.sessionId,
    binary,
    profile,
    windowMode,
    policy: {
      allowedPrivateHosts: options.config.security.allowedPrivateHosts,
      domainPolicy: options.config.security.domainPolicy,
      ...(options.navigationOrigin ? { navigationOrigin: options.navigationOrigin } : {}),
    },
    locale: options.config.environment.locale,
    timezoneId: options.config.environment.timezoneId,
    idleTtlMs: options.idleTtlMs,
    ...(isCloudCellMode() ? { readyTimeoutMs: 30_000 } : {}),
  });

  const { chromium } = await loadPlaywrightCoreModule();
  let browser: Browser | undefined;
  let initialPage: Page | undefined;
  const sessionPages = new Set<Page>();

  try {
    browser = await chromium.connectOverCDP(instance.wsEndpoint, { timeout: 15_000 });
    const context = browser.contexts()[0] ?? await browser.newContext();
    const existingPages = context.pages();
    // If the pooled Chrome already has tabs from another active session, allocate a fresh tab.
    // On a freshly launched Chrome (single about:blank tab), reuse it to avoid an extra tab.
    const reusableBlank = existingPages.length === 1
      && (existingPages[0]!.url() === 'about:blank' || existingPages[0]!.url() === 'chrome://newtab/');
    initialPage = reusableBlank ? existingPages[0]! : await context.newPage();
    sessionPages.add(initialPage);

    context.on('page', (page) => {
      sessionPages.add(page);
      page.once('close', () => {
        sessionPages.delete(page);
      });
    });

    const actualWindowMode = instance.windowMode;
    if (actualWindowMode === 'headed' && startMinimized) {
      await minimizeChromeWindowForPage(context, initialPage);
    }

    const activeBrowser = browser;
    const activePage = initialPage;
    let activeTargetPage: Page = activePage;

    return {
      sessionId: options.sessionId,
      browser: activeBrowser,
      context,
      initialPage: activePage,
      windowMode: actualWindowMode,
      binary,
      instance,
      focusNativeWindow: async (anchorBounds?: WindowAnchorBounds) => {
        if (actualWindowMode !== 'headed') return;
        const target = !activeTargetPage.isClosed()
          ? activeTargetPage
          : [...sessionPages].find((p) => !p.isClosed()) ?? context.pages()[0];
        if (!target) return;
        activeTargetPage = target;
        await focusChromeWindowForPage(context, target, instance.pid, anchorBounds);
      },
      minimizeNativeWindow: async () => {
        if (actualWindowMode !== 'headed') return;
        const target = !activeTargetPage.isClosed()
          ? activeTargetPage
          : [...sessionPages].find((p) => !p.isClosed()) ?? context.pages()[0];
        if (!target) return;
        await minimizeChromeWindowForPage(context, target);
      },
      close: async () => {
        try {
          // Close pages created by this session if the browser remains pooled;
          // leave at least one blank tab when warm-retained so Chrome stays alive cleanly.
          if (instance.isAlive()) {
            const openPages = [...sessionPages].filter((p) => !p.isClosed());
            if (openPages.length > 1) {
              await Promise.all(openPages.slice(1).map((p) => p.close().catch(() => {})));
            }
          }
          // Disconnect Playwright CDP client (does not kill the pooled Chrome process).
          await activeBrowser.close().catch(() => {});
        } finally {
          await instance.release(options.sessionId).catch(() => {});
        }
      },
    };
  } catch (err) {
    log.warn(
      { err, sessionId: options.sessionId, wsEndpoint: instance.wsEndpoint },
      `Failed to connect Playwright over CDP to managed Chrome: ${err instanceof Error ? err.message : String(err)}`,
    );
    await browser?.close().catch(() => {});
    await instance.release(options.sessionId).catch(() => {});
    throw err;
  }
}

export {
  hasGraphicalDisplay,
  resolveManagedChromeBinary,
  shutdownAllManagedChrome,
  type ManagedChromeChannel,
  type ManagedChromeInstance,
  type ResolvedChromeBinary,
  type WindowAnchorBounds,
};
export {
  ManagedChromeNetworkGuardProxy,
  type ManagedNetworkGuardPolicy,
} from './network-guard-proxy.js';
export {
  resolveManagedChromeProfile,
  prepareManagedChromeProfileDir,
  type ResolvedManagedChromeProfile,
} from './chrome-profile-manager.js';
export { buildManagedChromeLaunchArgs } from './stealth-args.js';
export {
  connectUserChromeSession,
  discoverUserChromeDebugEndpoints,
  getDefaultUserChromeDataDirs,
  openBrowserInternalPage,
  openChromeRemoteDebuggingPage,
  parseDevToolsActivePort,
  type ConnectedUserChromeSession,
  type ConnectUserChromeOptions,
  type DiscoveredUserChromeEndpoint,
  type DiscoverUserChromeOptions,
  type NativeChromeAttachChannel,
  type OpenBrowserInternalPageOptions,
  type OpenChromeRemoteDebuggingOptions,
  type OpenChromeRemoteDebuggingResult,
} from './native-chrome-attach.js';
