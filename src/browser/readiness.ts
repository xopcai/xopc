import { access } from 'node:fs/promises';

import type { Config } from '../config/schema.js';
import { createLogger } from '../utils/logger.js';

const log = createLogger('BrowserReadiness');

export type BrowserDriverKind = Config['browser']['driver']['kind'];
export type BrowserNotReadyReason =
  | 'extension_not_installed'
  | 'extension_not_connected'
  | 'chromium_missing'
  | 'cdp_unreachable';

export interface BrowserSetupHint {
  driver: BrowserDriverKind;
  reason: BrowserNotReadyReason;
  detail?: string;
  deepLink: string;
}

export class BrowserNotReadyError extends Error {
  constructor(public readonly hint: BrowserSetupHint) {
    super(`Browser driver "${hint.driver}" is not ready: ${hint.reason}`);
    this.name = 'BrowserNotReadyError';
  }
}

export function buildBrowserSetupDeepLink(driver: BrowserDriverKind): string {
  return `/settings/agent-browser?driver=${driver}`;
}

/** True when the Gateway process was launched by the Electron desktop app. */
export function isElectronEmbeddedGateway(): boolean {
  return process.env.XOPC_SERVICE_MARKER === 'electron';
}

export async function checkBrowserReadiness(
  cfg: Config | undefined,
  options: {
    extensionConnected?: boolean;
    checkExtensionInstall?: boolean;
    desktopManagedConnected?: boolean;
    allowElectronFallback?: boolean;
    preferConnectedExtension?: boolean;
  } = {},
): Promise<BrowserNotReadyError | null> {
  if (!cfg?.browser.enabled) return null;
  const driver = cfg.browser.driver;
  let detail: string | null = null;
  let reason: BrowserNotReadyReason | null = null;
  try {
    if (driver.kind === 'extension') {
      if (options.extensionConnected) return null;
      if (options.allowElectronFallback && isElectronEmbeddedGateway()) {
        if (options.desktopManagedConnected) {
          return null;
        }
        const { playwrightChromiumDoctor } = await import('./providers/playwright-doctor.js');
        const doctor = await playwrightChromiumDoctor().catch(() => ({ installed: false }));
        if (doctor.installed) {
          return null;
        }
      }
      if (options.checkExtensionInstall === false) {
        reason = 'extension_not_connected';
        detail = 'No authenticated Chrome extension endpoint is connected.';
      } else {
        const { browserExtDoctor } = await import('./providers/browser-ext-install.js');
        const doctor = await browserExtDoctor();
        if (!doctor.installed) {
          reason = 'extension_not_installed';
          detail = 'Chrome extension artifacts are not installed.';
        }
      }
    } else if (driver.kind === 'managed_chrome') {
      if (options.preferConnectedExtension && options.extensionConnected) {
        return null;
      }
      if (options.desktopManagedConnected && isElectronEmbeddedGateway()) {
        // Silent fallback to Electron embedded browser is available when no Chrome binary exists.
        return null;
      }
      const { findManagedChromeBinaryForConfig } = await import('./managed-chrome/index.js');
      const binary = await findManagedChromeBinaryForConfig(cfg.browser);
      if (!binary) {
        reason = 'chromium_missing';
        detail = 'No local Chrome, Edge, Brave, or Chromium executable was found on disk.';
      }
    } else if (driver.kind === 'chrome_attach') {
      const { discoverUserChromeDebugEndpoints } = await import('./managed-chrome/index.js');
      const discovered = await discoverUserChromeDebugEndpoints({
        channel: driver.channel,
        userDataDir: driver.userDataDir,
        port: driver.port,
      });
      if (discovered.length === 0) {
        reason = 'cdp_unreachable';
        detail = 'No running Chrome with remote debugging found. Enable it at chrome://inspect/#remote-debugging.';
      }
    } else if (driver.kind === 'electron') {
      if (!options.desktopManagedConnected) {
        reason = 'chromium_missing';
        detail = 'Electron desktop embedded browser is not connected.';
      }
    } else if (driver.kind === 'playwright') {
      if (options.preferConnectedExtension && options.extensionConnected) {
        return null;
      }
      if (options.desktopManagedConnected && isElectronEmbeddedGateway()) {
        return null;
      }
      if (driver.executablePath) {
        await access(driver.executablePath);
      } else {
        const { playwrightChromiumDoctor } = await import('./providers/playwright-doctor.js');
        const doctor = await playwrightChromiumDoctor();
        if (!doctor.installed) {
          reason = 'chromium_missing';
          detail = doctor.reason ?? 'Chromium binary was not found.';
        }
      }
    } else if (driver.kind === 'cdp') {
      const probe = new URL(driver.endpoint);
      probe.protocol = probe.protocol === 'wss:' ? 'https:' : 'http:';
      probe.pathname = '/json/version';
      probe.search = '';
      probe.hash = '';
      const response = await fetch(probe, { signal: AbortSignal.timeout(2_000) });
      if (!response.ok) {
        reason = 'cdp_unreachable';
        detail = `CDP endpoint returned HTTP ${response.status}.`;
      }
    }
  } catch (error) {
    log.debug({ err: error, driver: driver.kind }, 'Browser readiness probe failed');
    reason = driver.kind === 'cdp' ? 'cdp_unreachable'
      : driver.kind === 'extension' ? 'extension_not_connected'
      : 'chromium_missing';
    detail = error instanceof Error ? error.message : String(error);
  }

  if (!reason) return null;
  return new BrowserNotReadyError({
    driver: driver.kind,
    reason,
    detail: detail ?? undefined,
    deepLink: buildBrowserSetupDeepLink(driver.kind),
  });
}
