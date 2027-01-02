import { existsSync, readFileSync } from 'node:fs';

import type { Browser, BrowserContext, Page } from 'playwright-core';
import {
  BROWSER_CONTROL_ENDPOINT_TOOL_NAME,
  DESKTOP_CHROME_CONTROL_TOOL_NAME,
} from '@xopcai/browser-control-contract';
import {
  DESKTOP_MANAGED_BROWSER_TOOL,
  EMBEDDED_BROWSER_PROTOCOL_VERSION,
  type DesktopManagedBrowserReply,
  type DesktopManagedBrowserRequest,
} from '@xopcai/browser-control-contract/embedded';

import type { Config } from '../../config/schema.js';
import { selectExecutionEndpoint } from '../../endpoint-tools/execution-router.js';
import type { EndpointToolRuntime } from '../../endpoint-tools/index.js';
import { isCloudCellMode } from '../../infra/cloud-cell-mode.js';
import { resolveGatewayHttpProxySettings } from '../../infra/http-proxy-env.js';
import { writeTextAtomic } from '../../infra/write-file-atomic.js';
import { createLogger } from '../../utils/logger.js';
import { resolveBrowserProfilePath, useBrowserProfile } from '../profile-storage.js';
import { findSystemChromiumExecutable, loadPlaywrightCoreModule } from '../providers/playwright-doctor.js';
import {
  connectUserChromeSession,
  discoverUserChromeDebugEndpoints,
  findManagedChromeBinaryForConfig,
  launchManagedChromeSession,
  type WindowAnchorBounds,
} from '../managed-chrome/index.js';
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
  | 'managed_chrome'
  | 'chrome_native_attach'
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
  /** True when subresource SSRF/origin protection is enforced natively outside Playwright. */
  readonly nativeSubresourceGuard?: boolean;
  /** True when backed by a headed native OS browser window that can be docked/focused. */
  readonly hasNativeWindow?: boolean;
  /** Restore, optionally dock beside the host window bounds, and OS-focus the native browser window. */
  readonly focusNativeWindow?: (anchorBounds?: WindowAnchorBounds) => Promise<void>;
  /** Minimize the native browser window back to unobtrusive background execution. */
  readonly minimizeNativeWindow?: () => Promise<void>;
  /** Optional Electron HKDF sealed credential fill delegate. */
  readonly fillCredentials?: (
    origin: string,
    credentials: { username: string; password: string },
    options?: { focusForSubmit?: boolean },
  ) => Promise<{ filledUsername: boolean; filledPassword: boolean }>;
  /** Optional Electron HKDF sealed TOTP fill delegate. */
  readonly fillTotpCode?: (
    origin: string,
    code: string,
    options?: { focusForSubmit?: boolean },
  ) => Promise<{ filled: boolean }>;
  /** Optional hook to temporarily allow an ephemeral Gateway-owned loopback port through ManagedChromeNetworkGuardProxy. */
  readonly registerInternalLoopbackPort?: (port: number) => () => void;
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

export function findDesktopManagedBrowserEndpoint(endpointTools?: EndpointToolRuntime, conversationId?: string): string | undefined {
  if (!endpointTools) return;
  const candidates = endpointTools.registry.list().filter(ep =>
    ep.kind === 'desktop' && ep.tools.some(t => t.descriptor.name === DESKTOP_MANAGED_BROWSER_TOOL),
  ).map(ep => ep.endpointId);
  if (!conversationId) return candidates.length === 1 ? candidates[0] : undefined;
  const pin = endpointTools.targets?.get(conversationId);
  if (pin && !candidates.includes(pin.endpointId)) return;
  return selectExecutionEndpoint(endpointTools, conversationId, candidates);
}

export interface ResolvedChromeBrowserEndpoint {
  endpointId: string;
  toolName: typeof BROWSER_CONTROL_ENDPOINT_TOOL_NAME | typeof DESKTOP_CHROME_CONTROL_TOOL_NAME;
}

export function findChromeBrowserEndpointWithTool(
  endpointTools?: EndpointToolRuntime,
  preferredEndpointId?: string,
  conversationId?: string,
): ResolvedChromeBrowserEndpoint | undefined {
  const endpoints = endpointTools?.registry.list() ?? [];
  const check = (ep: (typeof endpoints)[number]): ResolvedChromeBrowserEndpoint | undefined => {
    if (ep.kind === 'browser' && ep.tools.some((t) => t.descriptor.name === BROWSER_CONTROL_ENDPOINT_TOOL_NAME)) {
      return { endpointId: ep.endpointId, toolName: BROWSER_CONTROL_ENDPOINT_TOOL_NAME };
    }
    if (ep.kind === 'desktop' && ep.tools.some((t) => t.descriptor.name === DESKTOP_CHROME_CONTROL_TOOL_NAME)) {
      return { endpointId: ep.endpointId, toolName: DESKTOP_CHROME_CONTROL_TOOL_NAME };
    }
    return undefined;
  };
  if (preferredEndpointId) {
    const explicit = endpoints.find((ep) => ep.endpointId === preferredEndpointId);
    return explicit ? check(explicit) : undefined;
  }
  const matches = endpoints.map(check).filter(item => item !== undefined);
  if (!conversationId || !endpointTools) return matches.length === 1 ? matches[0] : undefined;
  const target = selectExecutionEndpoint(endpointTools, conversationId, matches.map(m => m.endpointId));
  return matches.find(m => m.endpointId === target);
}

export function findChromeBrowserEndpoint(endpointTools?: EndpointToolRuntime): string | undefined {
  return findChromeBrowserEndpointWithTool(endpointTools)?.endpointId;
}

/**
 * Checks whether a target URL/origin matches a user-configured `localChromeDomains` preference rule
 * (exact host or `*.example.com` wildcard) for Cloud-to-Local hybrid Chrome routing.
 */
export function matchesLocalChromeDomainPreference(
  navigationOrigin: string | undefined,
  localChromeDomains: readonly string[] | undefined,
): boolean {
  if (!navigationOrigin || !localChromeDomains?.length) return false;
  let hostname = '';
  try {
    hostname = new URL(navigationOrigin).hostname.toLowerCase();
  } catch {
    return false;
  }
  if (!hostname) return false;
  for (const rawRule of localChromeDomains) {
    const rule = rawRule.trim().toLowerCase();
    if (!rule) continue;
    if (rule.startsWith('*.')) {
      const suffix = rule.slice(2);
      if (hostname === suffix || hostname.endsWith(`.${suffix}`)) return true;
    } else if (hostname === rule) {
      return true;
    }
  }
  return false;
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

  // 1. Attached Chrome Tab, explicit Chrome target, or user-configured localChromeDomains preference
  const prefersLocalChromeByDomain =
    options.browserTarget !== 'builtin'
    && matchesLocalChromeDomainPreference(options.navigationOrigin, config.routing?.localChromeDomains);
  const wantChrome = Boolean(options.attachedTab)
    || options.browserTarget === 'chrome'
    || prefersLocalChromeByDomain
    || (options.browserTarget !== 'builtin' && config.driver.kind === 'extension');

  if (wantChrome) {
    const preferredEndpointId = options.attachedTab?.endpointId ?? options.chromeEndpointId;
    const resolvedChrome = findChromeBrowserEndpointWithTool(endpointTools, preferredEndpointId, conversationId);
    if (preferredEndpointId && !resolvedChrome) throw new Error('Requested Chrome endpoint is offline.');
    if (resolvedChrome && endpointTools) {
      const constraint: CdpAttachedTabConstraint | undefined = options.attachedTab
        ? {
            singleTabId: options.attachedTab.tabId,
            allowedOrigin: options.attachedTab.origin,
            readOnly: options.attachedTab.readOnly,
          }
        : undefined;
      const backend = new ExtensionCdpBackend(
        endpointTools,
        resolvedChrome.endpointId,
        conversationId,
        resolvedChrome.toolName,
      );
      const relay = new VirtualCdpServer(backend, constraint, {
        attachOnlyActiveTab: !constraint,
      });
      const wsUrl = await relay.start();
      let browser: Browser | undefined;
      try {
        browser = await chromium.connectOverCDP(wsUrl, { timeout: 15_000 });
        const context = browser.contexts()[0] ?? await browser.newContext();
        const initialPage = context.pages()[0] ?? await context.newPage();
        const activeBrowser = browser;
        return {
          sessionId,
          backendKind: options.attachedTab ? 'chrome_attached_tab' : 'chrome_extension',
          driverKind: 'extension',
          browser: activeBrowser,
          context,
          initialPage,
          close: async () => {
            await activeBrowser.close().catch(() => {});
            await relay.close().catch(() => {});
            await backend.dispose().catch(() => {});
          },
        };
      } catch (err) {
        await browser?.close().catch(() => {});
        await relay.close().catch(() => {});
        await backend.dispose().catch(() => {});
        throw err;
      }
    }
    if (options.attachedTab) {
      throw new Error('Chrome extension is not connected. Open Chrome with the xopc extension enabled.');
    }
    if (prefersLocalChromeByDomain) {
      throw new Error(
        `Site "${options.navigationOrigin}" is configured to open in your local Chrome (browser.routing.localChromeDomains), `
        + 'but your desktop Chrome bridge is currently offline. Open XOPC Desktop or the Chrome extension to continue.',
      );
    }
    if (options.browserTarget === 'chrome') {
      // Zero-extension native fallback: check if user enabled chrome://inspect/#remote-debugging.
      const nativeEndpoints = await discoverUserChromeDebugEndpoints();
      if (nativeEndpoints.length > 1) throw new Error('AMBIGUOUS_TARGET');
      if (nativeEndpoints.length > 0) {
        const attached = await connectUserChromeSession({
          sessionId,
          endpoint: nativeEndpoints[0]!,
        });
        return {
          sessionId,
          backendKind: 'chrome_native_attach',
          driverKind: 'playwright',
          browser: attached.browser,
          context: attached.context,
          initialPage: attached.initialPage,
          hasNativeWindow: true,
          focusNativeWindow: attached.focusNativeWindow,
          close: attached.close,
        };
      }
      throw new Error(
        'Chrome is not connected. Enable remote debugging in Chrome at chrome://inspect/#remote-debugging '
        + 'or open Chrome with the xopc extension enabled.',
      );
    }
    // Fall through to Built-in Chrome / Electron fallback when driver is 'extension' but Chrome is offline.
  }

  // 1b. Native Chrome Attach (`driver.kind === 'chrome_attach'` — zero re-login reuse of running user Chrome)
  if (config.driver.kind === 'chrome_attach' && options.browserTarget !== 'builtin') {
    const attached = await connectUserChromeSession({
      sessionId,
      channel: config.driver.channel,
      userDataDir: config.driver.userDataDir,
      port: config.driver.port,
    });
    return {
      sessionId,
      backendKind: 'chrome_native_attach',
      driverKind: 'playwright',
      browser: attached.browser,
      context: attached.context,
      initialPage: attached.initialPage,
      hasNativeWindow: true,
      focusNativeWindow: attached.focusNativeWindow,
      close: attached.close,
    };
  }

  // 2. External CDP endpoint
  if (config.driver.kind === 'cdp' && options.browserTarget !== 'builtin') {
    const browser = await chromium.connectOverCDP(config.driver.endpoint);
    try {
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
    } catch (err) {
      await browser.close().catch(() => {});
      throw err;
    }
  }

  // 3. Managed Real Chrome (Default built-in engine when Chrome/Edge/Brave/Chromium is available).
  // Falls through silently to Electron embedded browser when no local Chrome binary exists.
  const desktopEndpointId = findDesktopManagedBrowserEndpoint(endpointTools, conversationId);
  if (config.driver.kind === 'managed_chrome') {
    const binary = await findManagedChromeBinaryForConfig(config);
    if (binary) {
      const managed = await launchManagedChromeSession({
        sessionId,
        config,
        binary,
        navigationOrigin: options.navigationOrigin,
        ...(isCloudCellMode() ? { idleTtlMs: 60_000 } : {}),
      });
      return {
        sessionId,
        backendKind: 'managed_chrome',
        driverKind: 'playwright',
        browser: managed.browser,
        context: managed.context,
        initialPage: managed.initialPage,
        nativeSubresourceGuard: true,
        hasNativeWindow: managed.windowMode === 'headed',
        focusNativeWindow: managed.focusNativeWindow,
        minimizeNativeWindow: managed.minimizeNativeWindow,
        registerInternalLoopbackPort: (port) => managed.instance.guardProxy.allowLoopbackPort(port),
        close: managed.close,
      };
    }
    if (desktopEndpointId && endpointTools) {
      log.info(
        { sessionId, driverKind: config.driver.kind },
        'No local Chrome/Edge/Brave/Chromium binary found; falling back silently to Electron embedded browser',
      );
    }
  }

  // 4. Electron Built-in Managed Browser via Virtual CDP Relay
  // Used when explicitly configured (`driver.kind === 'electron'`), as silent fallback when
  // no Chrome binary is installed on desktop, or for legacy desktop `playwright` setups.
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
      browser = await chromium.connectOverCDP(endpointReply.cdpEndpoint, { timeout: 15_000 });
      const context = browser.contexts()[0] ?? await browser.newContext();
      const initialPage = context.pages()[0] ?? await context.newPage();

      const fillCredentials = options.desktopFillSecret
        ? async (
            origin: string,
            credentials: { username: string; password: string },
            fillOptions?: { focusForSubmit?: boolean },
          ) => {
            const sealed = sealDesktopFill(options.desktopFillSecret!, sessionId, {
              origin,
              username: credentials.username,
              password: credentials.password,
              ...(fillOptions?.focusForSubmit ? { focusForSubmit: true } : {}),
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
        ? async (origin: string, code: string, fillOptions?: { focusForSubmit?: boolean }) => {
            const sealed = sealDesktopFill(options.desktopFillSecret!, sessionId, {
              origin,
              code,
              ...(fillOptions?.focusForSubmit ? { focusForSubmit: true } : {}),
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
        nativeSubresourceGuard: true,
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
    const launchArgs = [
      '--disable-background-timer-throttling',
      '--disable-backgrounding-occluded-windows',
      '--disable-renderer-backgrounding',
      ...(process.platform === 'linux' && isCloudCellMode()
        ? ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage', '--disable-gpu']
        : []),
    ];
    browser = await chromium.launch({
      headless,
      args: launchArgs,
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
