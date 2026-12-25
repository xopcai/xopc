import { existsSync, readFileSync } from 'node:fs';

import type { Browser, BrowserContext, Page } from 'playwright-core';
import {
  BROWSER_CONTROL_ENDPOINT_TOOL_NAME,
} from '@xopcai/browser-control-contract';
import {
  DESKTOP_MANAGED_BROWSER_TOOL,
  EMBEDDED_BROWSER_PROTOCOL_VERSION,
  type DesktopManagedBrowserReply,
  type DesktopManagedBrowserRequest,
} from '@xopcai/browser-control-contract/embedded';

import type { Config } from '../../config/schema.js';
import type { EndpointToolRuntime } from '../../endpoint-tools/index.js';
import { resolveGatewayHttpProxySettings } from '../../infra/http-proxy-env.js';
import { writeTextAtomic } from '../../infra/write-file-atomic.js';
import { createLogger } from '../../utils/logger.js';
import { resolveBrowserProfilePath, useBrowserProfile } from '../profile-storage.js';
import { findSystemChromiumExecutable, loadPlaywrightCoreModule } from '../providers/playwright-doctor.js';
import { sealDesktopFill } from '../vault/desktop-fill.js';
import { ExtensionCdpBackend } from './extension-cdp-backend.js';
import { VirtualCdpServer, type CdpAttachedTabConstraint } from './virtual-cdp-server.js';

const log = createLogger('BrowserSessionLauncher');

function loadReadableStorageStatePath(profilePath: string | undefined): string | undefined {
  if (!profilePath || !existsSync(profilePath)) return undefined;
  try {
    const parsed = JSON.parse(readFileSync(profilePath, 'utf-8')) as unknown;
    if (parsed && typeof parsed === 'object' && Array.isArray((parsed as { cookies?: unknown }).cookies)) {
      return profilePath;
    }
    log.warn({ path: profilePath }, 'Ignoring browser profile storageState with invalid structure');
    return undefined;
  } catch (err) {
    const errorMessage = err instanceof Error ? err.message : String(err);
    log.warn({ path: profilePath, errorMessage }, `Ignoring unreadable browser profile storageState: ${errorMessage}`);
    return undefined;
  }
}

export type UnifiedBrowserBackendKind =
  | 'playwright'
  | 'cdp'
  | 'electron_managed'
  | 'chrome_extension'
  | 'chrome_attached_tab';

export interface UnifiedPlaywrightSession {
  readonly sessionId: string;
  readonly backendKind: UnifiedBrowserBackendKind;
  readonly driverKind: 'playwright' | 'extension' | 'desktop';
  readonly browser: Browser;
  readonly context: BrowserContext;
  readonly initialPage: Page;
  /** Optional Electron HKDF sealed credential fill delegate. */
  readonly fillCredentials?: (
    origin: string,
    credentials: { username: string; password: string },
  ) => Promise<{ filledUsername: boolean; filledPassword: boolean }>;
  /** Optional Electron HKDF sealed TOTP fill delegate. */
  readonly fillTotpCode?: (origin: string, code: string) => Promise<{ filled: boolean }>;
  close(): Promise<void>;
}

export interface LaunchUnifiedSessionOptions {
  sessionId: string;
  conversationId: string;
  config: Config['browser'];
  endpointTools?: EndpointToolRuntime;
  browserTarget?: 'builtin' | 'chrome';
  attachedTab?: {
    endpointId: string;
    tabId: string;
    origin?: string;
    readOnly?: boolean;
  };
  chromeEndpointId?: string;
  desktopFillSecret?: string;
  navigationOrigin?: string;
}

export function findDesktopManagedBrowserEndpoint(endpointTools?: EndpointToolRuntime): string | undefined {
  return endpointTools?.registry.list().find((ep) =>
    ep.kind === 'desktop' && ep.tools.some((t) => t.descriptor.name === DESKTOP_MANAGED_BROWSER_TOOL),
  )?.endpointId;
}

export function findChromeBrowserEndpoint(endpointTools?: EndpointToolRuntime): string | undefined {
  return endpointTools?.registry.list().find((ep) =>
    ep.kind === 'browser' && ep.tools.some((t) => t.descriptor.name === BROWSER_CONTROL_ENDPOINT_TOOL_NAME),
  )?.endpointId;
}

async function invokeDesktopManaged(
  endpointTools: EndpointToolRuntime,
  endpointId: string,
  conversationId: string,
  request: DesktopManagedBrowserRequest,
): Promise<DesktopManagedBrowserReply> {
  const tool = endpointTools.registry.getTool(endpointId, DESKTOP_MANAGED_BROWSER_TOOL);
  if (!tool) throw new Error('Desktop managed browser endpoint is no longer connected.');
  const raw = await endpointTools.invocations.invoke({
    endpointId,
    toolCallId: `desktop-managed:${conversationId}:${Date.now()}`,
    toolName: DESKTOP_MANAGED_BROWSER_TOOL,
    descriptorRevision: tool.revision,
    arguments: request as unknown as Record<string, unknown>,
  });
  const first = raw.content?.[0];
  const reply = (first && first.type === 'json' ? first.value : undefined) as DesktopManagedBrowserReply | undefined;
  if (!reply || !reply.ok) {
    throw new Error(reply?.error?.message || `Desktop managed browser request "${request.op}" failed.`);
  }
  return reply;
}

/**
 * Unified Playwright session launcher covering ALL backends through one `Page`:
 * 1. Chrome Extension (`chrome_extension` / `chrome_attached_tab`) -> `VirtualCdpServer` + `ExtensionCdpBackend` -> `chromium.connectOverCDP`
 * 2. Electron Built-in Managed (`electron_managed`) -> Electron `getCdpEndpoint` -> `chromium.connectOverCDP`
 * 3. External CDP (`cdp`) -> `chromium.connectOverCDP(endpoint)`
 * 4. Local Chromium (`playwright`) -> `chromium.launch`
 */
export async function launchUnifiedPlaywrightSession(
  options: LaunchUnifiedSessionOptions,
): Promise<UnifiedPlaywrightSession> {
  const { sessionId, conversationId, config, endpointTools } = options;
  const { chromium } = await loadPlaywrightCoreModule();

  // 1. Attached Chrome Tab or explicit Chrome target
  const wantChrome = Boolean(options.attachedTab)
    || options.browserTarget === 'chrome'
    || (options.browserTarget !== 'builtin' && config.driver.kind === 'extension');

  if (wantChrome) {
    const endpointId = options.attachedTab?.endpointId ?? options.chromeEndpointId ?? findChromeBrowserEndpoint(endpointTools);
    if (endpointId && endpointTools) {
      const constraint: CdpAttachedTabConstraint | undefined = options.attachedTab
        ? {
            singleTabId: options.attachedTab.tabId,
            allowedOrigin: options.attachedTab.origin,
            readOnly: options.attachedTab.readOnly,
          }
        : undefined;
      const backend = new ExtensionCdpBackend(endpointTools, endpointId, conversationId);
      const relay = new VirtualCdpServer(backend, constraint);
      const wsUrl = await relay.start();
      try {
        const browser = await chromium.connectOverCDP(wsUrl);
        const context = browser.contexts()[0] ?? await browser.newContext();
        const initialPage = context.pages()[0] ?? await context.newPage();
        return {
          sessionId,
          backendKind: options.attachedTab ? 'chrome_attached_tab' : 'chrome_extension',
          driverKind: 'extension',
          browser,
          context,
          initialPage,
          close: async () => {
            await browser.close().catch(() => {});
            await relay.close().catch(() => {});
            await backend.dispose().catch(() => {});
          },
        };
      } catch (err) {
        await relay.close().catch(() => {});
        await backend.dispose().catch(() => {});
        throw err;
      }
    }
    if (options.attachedTab || options.browserTarget === 'chrome') {
      throw new Error('Chrome extension is not connected. Open Chrome with the xopc extension enabled.');
    }
    // Fall through to Built-in Electron / Playwright fallback when driver is 'extension' but Chrome is offline.
  }

  // 2. External CDP endpoint
  if (config.driver.kind === 'cdp' && options.browserTarget !== 'builtin') {
    const browser = await chromium.connectOverCDP(config.driver.endpoint);
    const context = browser.contexts()[0] ?? await browser.newContext();
    const initialPage = context.pages()[0] ?? await context.newPage();
    return {
      sessionId,
      backendKind: 'cdp',
      driverKind: 'playwright',
      browser,
      context,
      initialPage,
      close: async () => {
        await browser.close().catch(() => {});
      },
    };
  }

  // 3. Electron Built-in Managed Browser via Virtual CDP Relay
  const desktopEndpointId = findDesktopManagedBrowserEndpoint(endpointTools);
  if (desktopEndpointId && endpointTools) {
    await invokeDesktopManaged(endpointTools, desktopEndpointId, conversationId, {
      version: EMBEDDED_BROWSER_PROTOCOL_VERSION,
      op: 'createSession',
      sessionId,
      conversationId,
      policy: {
        allowedPrivateHosts: config.security.allowedPrivateHosts,
        ...(options.navigationOrigin ? { navigationOrigin: options.navigationOrigin } : {}),
      },
    });
    let browser: Browser | undefined;
    try {
      const endpointReply = await invokeDesktopManaged(endpointTools, desktopEndpointId, conversationId, {
        version: EMBEDDED_BROWSER_PROTOCOL_VERSION,
        op: 'getCdpEndpoint',
        sessionId,
      });
      if (!endpointReply.cdpEndpoint) {
        throw new Error('Electron managed browser did not return a CDP endpoint.');
      }
      browser = await chromium.connectOverCDP(endpointReply.cdpEndpoint);
      const context = browser.contexts()[0] ?? await browser.newContext();
      const initialPage = context.pages()[0] ?? await context.newPage();

      const fillCredentials = options.desktopFillSecret
        ? async (origin: string, credentials: { username: string; password: string }) => {
            const sealed = sealDesktopFill(options.desktopFillSecret!, sessionId, {
              origin,
              username: credentials.username,
              password: credentials.password,
            });
            const res = await invokeDesktopManaged(endpointTools, desktopEndpointId, conversationId, {
              version: EMBEDDED_BROWSER_PROTOCOL_VERSION,
              op: 'vaultFill',
              sessionId,
              sealed,
            });
            return (res.vault as { filledUsername: boolean; filledPassword: boolean }) ?? {
              filledUsername: false,
              filledPassword: false,
            };
          }
        : undefined;

      const fillTotpCode = options.desktopFillSecret
        ? async (origin: string, code: string) => {
            const sealed = sealDesktopFill(options.desktopFillSecret!, sessionId, {
              origin,
              code,
            });
            const res = await invokeDesktopManaged(endpointTools, desktopEndpointId, conversationId, {
              version: EMBEDDED_BROWSER_PROTOCOL_VERSION,
              op: 'vaultFill',
              sessionId,
              sealed,
            });
            return (res.vault as { filled: boolean }) ?? { filled: false };
          }
        : undefined;

      const activeBrowser = browser;
      return {
        sessionId,
        backendKind: 'electron_managed',
        driverKind: 'desktop',
        browser: activeBrowser,
        context,
        initialPage,
        fillCredentials,
        fillTotpCode,
        close: async () => {
          await activeBrowser.close().catch(() => {});
          await invokeDesktopManaged(endpointTools, desktopEndpointId, conversationId, {
            version: EMBEDDED_BROWSER_PROTOCOL_VERSION,
            op: 'closeSession',
            sessionId,
          }).catch(() => {});
        },
      };
    } catch (err) {
      await browser?.close().catch(() => {});
      await invokeDesktopManaged(endpointTools, desktopEndpointId, conversationId, {
        version: EMBEDDED_BROWSER_PROTOCOL_VERSION,
        op: 'closeSession',
        sessionId,
      }).catch(() => {});
      throw err;
    }
  }

  // 4. Local Playwright Chromium
  const configuredPath = config.driver.kind === 'playwright' ? config.driver.executablePath : undefined;
  const executablePath = configuredPath && existsSync(configuredPath)
    ? configuredPath
    : await findSystemChromiumExecutable();
  const headless = config.driver.kind === 'playwright' ? config.driver.headless : true;

  const profilePath = resolveBrowserProfilePath(config);
  const storageStatePath = loadReadableStorageStatePath(profilePath);
  const releaseProfile = profilePath ? useBrowserProfile(profilePath) : undefined;
  const proxySettings = resolveGatewayHttpProxySettings();
  const proxyServer = proxySettings ? (proxySettings.httpsProxy || proxySettings.httpProxy) : undefined;
  let browser: Browser | undefined;
  let context: BrowserContext | undefined;
  try {
    browser = await chromium.launch({
      headless,
      args: [
        '--disable-background-timer-throttling',
        '--disable-backgrounding-occluded-windows',
        '--disable-renderer-backgrounding',
      ],
      ...(proxyServer ? { proxy: { server: proxyServer, ...(proxySettings?.noProxy ? { bypass: proxySettings.noProxy } : {}) } } : {}),
      ...(executablePath ? { executablePath } : {}),
    });
    context = await browser.newContext({
      viewport: { width: 1280, height: 800 },
      ...(storageStatePath ? { storageState: storageStatePath } : {}),
      ...(config.environment.locale !== 'auto' ? { locale: config.environment.locale } : {}),
      ...(config.environment.timezoneId !== 'auto' ? { timezoneId: config.environment.timezoneId } : {}),
    });
    const initialPage = await context.newPage();
    const activeBrowser = browser;
    const activeContext = context;
    let released = false;
    const releaseOnce = () => {
      if (released) return;
      released = true;
      releaseProfile?.();
    };

    return {
      sessionId,
      backendKind: 'playwright',
      driverKind: 'playwright',
      browser: activeBrowser,
      context: activeContext,
      initialPage,
      close: async () => {
        try {
          if (profilePath) {
            const state = await activeContext.storageState().catch(() => undefined);
            if (state) {
              await writeTextAtomic(profilePath, JSON.stringify(state), { ensureDirMode: 0o700 }).catch(() => {});
            }
          }
          await activeContext.close().catch(() => {});
          await activeBrowser.close().catch(() => {});
        } finally {
          releaseOnce();
        }
      },
    };
  } catch (err) {
    await context?.close().catch(() => {});
    await browser?.close().catch(() => {});
    releaseProfile?.();
    throw err;
  }
}
