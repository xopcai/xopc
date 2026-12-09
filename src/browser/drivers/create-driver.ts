import { join } from 'node:path';
import { BROWSER_CONTROL_ENDPOINT_TOOL_NAME } from '@xopcai/browser-control-contract';

import { resolveStateDir } from '../../config/paths.js';
import type { Config } from '../../config/schema.js';
import type { EndpointToolRuntime } from '../../endpoint-tools/index.js';
import { createLogger } from '../../utils/logger.js';
import { BrowserbaseProvider } from '../providers/browserbase.js';
import { BrowserUseProvider } from '../providers/browser-use.js';
import { RealtimeExtensionBrowserProvider } from '../providers/realtime-extension.js';
import { loadPlaywrightCoreModule, playwrightChromiumDoctor } from '../providers/playwright-doctor.js';
import { assertBrowserUrlAllowed, evaluateDomainPolicy } from '../url-policy.js';
import { isElectronEmbeddedGateway } from '../readiness.js';
import { DesktopManagedBrowserDriver, findDesktopManagedBrowserEndpoint } from './desktop-managed-driver.js';
import { ExtensionDriver } from './extension-driver.js';
import type { BrowserDriver } from './browser-driver.js';
import { PlaywrightDriver, type PlaywrightConnection } from './playwright-driver.js';

const log = createLogger('BrowserDriverFactory');

function resolveNamedProfileStoragePath(config: Config['browser'], explicitPath?: string): string | undefined {
  if (explicitPath) return explicitPath;
  const rawName = (process.env.XOPC_BROWSER_PROFILE ?? config.profile?.name ?? 'ephemeral').trim();
  if (!rawName || rawName === 'ephemeral' || !/^[a-z0-9][a-z0-9._-]{0,47}$/i.test(rawName)) {
    return undefined;
  }
  const baseDir = config.profile?.dir?.trim() || join(resolveStateDir(), 'browser-profiles');
  return join(baseDir, `${rawName}.storage-state.json`);
}

function hasConnectedExtensionEndpoint(endpointTools: EndpointToolRuntime | undefined): boolean {
  return endpointTools?.registry.list().some((endpoint) => endpoint.kind === 'browser'
    && endpoint.tools.some((tool) => tool.descriptor.name === BROWSER_CONTROL_ENDPOINT_TOOL_NAME)) ?? false;
}

export async function createBrowserDriver(
  config: Config['browser'],
  endpointTools: EndpointToolRuntime,
  options?: {
    downloadsDir?: string;
    storageStatePath?: string;
    navigationOrigin?: string;
    preferDesktopNative?: boolean;
    allowElectronFallback?: boolean;
    extensionConnected?: boolean;
    getConversationId?: (sessionId: string) => string | undefined;
  },
): Promise<BrowserDriver> {
  const limits = config.limits;
  let driver = config.driver;

  if (driver.kind === 'extension' && options?.allowElectronFallback && isElectronEmbeddedGateway()) {
    // Agent-initiated browsing in the desktop app runs in the built-in WebContentsView so the desktop pane and
    // paired phones can watch and take over. The user's own Chrome is used only through an explicit tab/endpoint
    // binding, which routes through the dedicated attached-extension runtime instead of this fallback path.
    if (options.preferDesktopNative !== false) {
      const desktopEndpointId = findDesktopManagedBrowserEndpoint(endpointTools);
      if (desktopEndpointId) {
        log.info({ endpointId: desktopEndpointId }, 'Using Electron native WebContentsView built-in browser driver');
        return new DesktopManagedBrowserDriver({
          endpointTools,
          endpointId: desktopEndpointId,
          getConfig: () => config,
          getConversationId: options.getConversationId,
        });
      }
    }
    const extensionConnected = options.extensionConnected ?? hasConnectedExtensionEndpoint(endpointTools);
    if (!extensionConnected) {
      const doctor = await playwrightChromiumDoctor().catch(() => ({
        installed: false as const,
        source: undefined as 'playwright' | 'system' | undefined,
        executablePath: undefined as string | undefined,
      }));
      if (doctor.installed) {
        log.info(
          { source: doctor.source ?? 'playwright' },
          'Chrome extension is not connected; falling back to Electron built-in managed Chromium driver',
        );
        driver = {
          kind: 'playwright',
          headless: true,
          ...(doctor.source === 'system' && doctor.executablePath ? { executablePath: doctor.executablePath } : {}),
        };
      }
    }
  }

  if (driver.kind === 'extension') {
    const provider = new RealtimeExtensionBrowserProvider(endpointTools, {
      connectionTimeout: limits.actionTimeoutMs,
      commandTimeout: limits.actionTimeoutMs,
    });
    return new ExtensionDriver(provider, limits.actionTimeoutMs, config.observation.visualFallback, () => provider.shutdown());
  }

  if (driver.kind === 'playwright' && options?.preferDesktopNative !== false && isElectronEmbeddedGateway()) {
    const desktopEndpointId = findDesktopManagedBrowserEndpoint(endpointTools);
    if (desktopEndpointId) {
      log.info({ endpointId: desktopEndpointId }, 'Using Electron native WebContentsView built-in browser driver');
      return new DesktopManagedBrowserDriver({
        endpointTools,
        endpointId: desktopEndpointId,
        getConfig: () => config,
        getConversationId: options?.getConversationId,
      });
    }
  }

  return new PlaywrightDriver({
    connect: () => connectPlaywright(driver),
    activityDriver: driver.kind === 'playwright' ? undefined : driver.kind,
    isolateSessions: driver.kind === 'playwright',
    maxNodes: config.observation.maxNodes,
    maxCharacters: config.observation.maxCharacters,
    visualFallback: config.observation.visualFallback,
    actionTimeoutMs: limits.actionTimeoutMs,
    downloadsDir: options?.downloadsDir,
    storageStatePath: driver.kind === 'playwright' ? resolveNamedProfileStoragePath(config, options?.storageStatePath) : undefined,
    environment: config.environment,
    validateNavigationUrl: (url) => {
      try {
        const target = new URL(url);
        if (options?.navigationOrigin && target.origin !== options.navigationOrigin) {
          return { code: 'BLOCKED_URL', reason: 'Navigation is outside the benchmark fixture.' };
        }
        const host = target.hostname.toLowerCase();
        const privateAllowed = config.security.allowedPrivateHosts.some((candidate) => candidate.toLowerCase() === host);
        assertBrowserUrlAllowed(url, { privateHostAllowed: privateAllowed });
        const domainDecision = evaluateDomainPolicy(url, config.security.domainPolicy);
        if (domainDecision.decision === 'deny') {
          return { code: domainDecision.code, reason: domainDecision.reason };
        }
        return null;
      } catch (error) {
        return { code: 'BLOCKED_URL', reason: error instanceof Error ? error.message : String(error) };
      }
    },
  });
}

async function connectPlaywright(
  driver: Exclude<Config['browser']['driver'], { kind: 'extension' }>,
): Promise<PlaywrightConnection> {
  if (driver.kind === 'remote') {
    const provider = driver.provider === 'browserbase'
      ? new BrowserbaseProvider({ type: driver.provider, apiKey: driver.apiKey, projectId: driver.projectId, region: driver.region })
      : new BrowserUseProvider({ type: driver.provider, apiKey: driver.apiKey, projectId: driver.projectId, region: driver.region });
    const connection = await provider.connect();
    return { ...connection, release: () => provider.disconnect() };
  }

  const playwright = await loadPlaywrightCoreModule();
  const chromium = playwright.chromium ?? (playwright as { default?: typeof playwright }).default?.chromium;
  if (!chromium) throw new Error('playwright-core did not expose Chromium');

  if (driver.kind === 'cdp') {
    const browser = await chromium.connectOverCDP(driver.endpoint);
    const context = browser.contexts()[0] ?? await browser.newContext();
    log.info({ kind: driver.kind }, 'Browser driver connected');
    return { browser, context };
  }

  let executablePath = driver.executablePath;
  if (!executablePath) {
    const doctor = await playwrightChromiumDoctor().catch(() => ({ installed: false, source: undefined, executablePath: undefined }));
    if (doctor.installed && doctor.source === 'system' && doctor.executablePath) {
      executablePath = doctor.executablePath;
    }
  }
  const browser = await chromium.launch({
    headless: driver.headless,
    executablePath,
    args: [
      '--no-sandbox',
      '--disable-setuid-sandbox',
      '--disable-blink-features=AutomationControlled',
      '--disable-features=WebRtcHideLocalIpsWithMdns',
    ],
  });
  log.info({ kind: driver.kind, headless: driver.headless, systemBrowser: Boolean(!driver.executablePath && executablePath) }, 'Browser driver connected');
  return { browser };
}
