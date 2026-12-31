import { readFile } from 'node:fs/promises';
import { createConnection } from 'node:net';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { Browser, BrowserContext, Page } from 'playwright-core';

import { runProcess, spawnProcessWithoutStdio } from '../../process/run-process.js';
import { createLogger } from '../../utils/logger.js';
import { loadPlaywrightCoreModule } from '../providers/playwright-doctor.js';
import {
  resolveManagedChromeBinary,
  type ManagedChromeBrand,
  type ResolvedChromeBinary,
} from './chrome-binary.js';
import { focusChromeWindowForPage, type WindowAnchorBounds } from './chrome-process.js';

const log = createLogger('NativeChromeAttach');

export type NativeChromeAttachChannel = 'auto' | 'chrome' | 'edge' | 'brave' | 'chromium';

export interface DiscoveredUserChromeEndpoint {
  brand: ManagedChromeBrand;
  wsEndpoint: string;
  port: number;
  userDataDir?: string;
  source: 'devtools_active_port' | 'http_json_version';
}

interface ProfileCandidate {
  brand: ManagedChromeBrand;
  userDataDir: string;
}

export function getDefaultUserChromeDataDirs(
  platform: NodeJS.Platform = process.platform,
  home: string = homedir(),
  env: NodeJS.ProcessEnv = process.env,
): ProfileCandidate[] {
  if (platform === 'darwin') {
    const appSupport = join(home, 'Library', 'Application Support');
    return [
      { brand: 'chrome', userDataDir: join(appSupport, 'Google', 'Chrome') },
      { brand: 'edge', userDataDir: join(appSupport, 'Microsoft Edge') },
      { brand: 'brave', userDataDir: join(appSupport, 'BraveSoftware', 'Brave-Browser') },
      { brand: 'chromium', userDataDir: join(appSupport, 'Chromium') },
    ];
  }

  if (platform === 'win32') {
    const localAppData = env.LOCALAPPDATA ?? join(home, 'AppData', 'Local');
    return [
      { brand: 'chrome', userDataDir: join(localAppData, 'Google', 'Chrome', 'User Data') },
      { brand: 'edge', userDataDir: join(localAppData, 'Microsoft', 'Edge', 'User Data') },
      { brand: 'brave', userDataDir: join(localAppData, 'BraveSoftware', 'Brave-Browser', 'User Data') },
      { brand: 'chromium', userDataDir: join(localAppData, 'Chromium', 'User Data') },
    ];
  }

  const configHome = env.XDG_CONFIG_HOME ?? join(home, '.config');
  return [
    { brand: 'chrome', userDataDir: join(configHome, 'google-chrome') },
    { brand: 'edge', userDataDir: join(configHome, 'microsoft-edge') },
    { brand: 'brave', userDataDir: join(configHome, 'BraveSoftware', 'Brave-Browser') },
    { brand: 'chromium', userDataDir: join(configHome, 'chromium') },
  ];
}

/** Parse a Chrome `DevToolsActivePort` file into a validated loopback-only WS URL. */
export function parseDevToolsActivePort(raw: string): { port: number; wsEndpoint: string } | undefined {
  const lines = raw.trim().split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const port = Number.parseInt(lines[0] ?? '', 10);
  const wsPath = lines[1];
  if (!Number.isInteger(port) || port <= 0 || port > 65535) return undefined;
  if (!wsPath || !wsPath.startsWith('/devtools/browser/')) return undefined;
  return {
    port,
    wsEndpoint: `ws://127.0.0.1:${port}${wsPath}`,
  };
}

async function isLoopbackPortReachable(port: number, timeoutMs = 400): Promise<boolean> {
  return await new Promise<boolean>((resolve) => {
    const socket = createConnection({ host: '127.0.0.1', port });
    let done = false;
    const finish = (ok: boolean) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      socket.destroy();
      resolve(ok);
    };
    const timer = setTimeout(() => finish(false), timeoutMs);
    socket.once('connect', () => finish(true));
    socket.once('error', () => finish(false));
  });
}

async function probeHttpJsonVersion(port: number, timeoutMs = 800): Promise<string | undefined> {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/json/version`, {
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return undefined;
    const json = await res.json() as { webSocketDebuggerUrl?: unknown };
    const wsUrl = typeof json.webSocketDebuggerUrl === 'string' ? json.webSocketDebuggerUrl.trim() : '';
    if (!wsUrl) return undefined;
    const parsed = new URL(wsUrl);
    if ((parsed.protocol !== 'ws:' && parsed.protocol !== 'wss:') || (parsed.hostname !== '127.0.0.1' && parsed.hostname !== 'localhost')) {
      return undefined;
    }
    return wsUrl;
  } catch {
    return undefined;
  }
}

export interface DiscoverUserChromeOptions {
  channel?: NativeChromeAttachChannel;
  userDataDir?: string;
  port?: number;
  platform?: NodeJS.Platform;
  homeDir?: string;
  env?: NodeJS.ProcessEnv;
  /** Injectable file reader for deterministic unit tests. */
  readTextFile?: (path: string) => Promise<string>;
  /** Injectable loopback reachability checker for deterministic unit tests. */
  checkPort?: (port: number) => Promise<boolean>;
  /** Injectable HTTP /json/version probe for deterministic unit tests. */
  probePortVersion?: (port: number) => Promise<string | undefined>;
}

/**
 * Discover a running user Chrome/Edge/Brave/Chromium instance that has enabled
 * native remote debugging (e.g. Chrome 136+ `chrome://inspect/#remote-debugging`
 * or `--remote-debugging-port`) via its loopback `DevToolsActivePort` file.
 *
 * Strictly loopback-only (`127.0.0.1`); never scrapes or copies user credentials.
 */
export async function discoverUserChromeDebugEndpoints(
  options: DiscoverUserChromeOptions = {},
): Promise<DiscoveredUserChromeEndpoint[]> {
  const readText = options.readTextFile ?? ((p: string) => readFile(p, 'utf8'));
  const checkPort = options.checkPort ?? isLoopbackPortReachable;
  const probeVersion = options.probePortVersion ?? probeHttpJsonVersion;
  const results: DiscoveredUserChromeEndpoint[] = [];
  const seenEndpoints = new Set<string>();

  const candidates: ProfileCandidate[] = options.userDataDir?.trim()
    ? [{ brand: 'custom', userDataDir: options.userDataDir.trim() }]
    : getDefaultUserChromeDataDirs(options.platform, options.homeDir, options.env).filter(
        (entry) => !options.channel || options.channel === 'auto' || entry.brand === options.channel,
      );

  for (const candidate of candidates) {
    try {
      const raw = await readText(join(candidate.userDataDir, 'DevToolsActivePort'));
      const parsed = parseDevToolsActivePort(raw);
      if (!parsed || seenEndpoints.has(parsed.wsEndpoint)) continue;
      if (await checkPort(parsed.port)) {
        seenEndpoints.add(parsed.wsEndpoint);
        results.push({
          brand: candidate.brand,
          wsEndpoint: parsed.wsEndpoint,
          port: parsed.port,
          userDataDir: candidate.userDataDir,
          source: 'devtools_active_port',
        });
      }
    } catch {
      // DevToolsActivePort not present or unreadable for this browser profile.
    }
  }

  if (options.port && Number.isInteger(options.port) && options.port > 0) {
    const wsUrl = await probeVersion(options.port);
    if (wsUrl && !seenEndpoints.has(wsUrl)) {
      seenEndpoints.add(wsUrl);
      results.push({
        brand: options.channel && options.channel !== 'auto' ? options.channel : 'chrome',
        wsEndpoint: wsUrl,
        port: options.port,
        source: 'http_json_version',
      });
    }
  }

  return results;
}

export interface ConnectUserChromeOptions {
  sessionId: string;
  endpoint?: DiscoveredUserChromeEndpoint;
  channel?: NativeChromeAttachChannel;
  userDataDir?: string;
  port?: number;
  timeoutMs?: number;
}

export interface ConnectedUserChromeSession {
  readonly sessionId: string;
  readonly browser: Browser;
  readonly context: BrowserContext;
  readonly initialPage: Page;
  readonly endpoint: DiscoveredUserChromeEndpoint;
  focusNativeWindow(anchorBounds?: WindowAnchorBounds): Promise<void>;
  close(): Promise<void>;
}

/**
 * Attach non-destructively to the user's running Chrome instance (zero re-login).
 *
 * Opens a dedicated tab for this xopc session without disturbing any of the user's
 * existing tabs, and on `close()` closes only xopc-created tabs and disconnects
 * Playwright CDP without terminating the user's Chrome browser.
 */
export async function connectUserChromeSession(
  options: ConnectUserChromeOptions,
): Promise<ConnectedUserChromeSession> {
  const endpoint = options.endpoint
    ?? (await discoverUserChromeDebugEndpoints({
      channel: options.channel,
      userDataDir: options.userDataDir,
      port: options.port,
    }))[0];

  if (!endpoint) {
    throw new Error(
      'No running Chrome instance with remote debugging enabled was found. '
      + 'Open chrome://inspect/#remote-debugging in Chrome and enable "Allow remote debugging for this browser", '
      + 'or connect the xopc Chrome extension.',
    );
  }

  const { chromium } = await loadPlaywrightCoreModule();
  const browser = await chromium.connectOverCDP(endpoint.wsEndpoint, {
    timeout: options.timeoutMs ?? 15_000,
  });

  try {
    const context = browser.contexts()[0] ?? await browser.newContext();
    // Always open a dedicated tab so we never hijack or overwrite the user's active tab.
    const initialPage = await context.newPage();
    const ownedPages = new Set<Page>([initialPage]);
    context.on('page', (page) => {
      // Track popups spawned by our session pages.
      ownedPages.add(page);
      page.once('close', () => {
        ownedPages.delete(page);
      });
    });

    log.info(
      { sessionId: options.sessionId, brand: endpoint.brand, port: endpoint.port, source: endpoint.source },
      `Attached natively to running user Chrome (${endpoint.brand}, port=${endpoint.port})`,
    );

    return {
      sessionId: options.sessionId,
      browser,
      context,
      initialPage,
      endpoint,
      focusNativeWindow: async (anchorBounds?: WindowAnchorBounds) => {
        const target = !initialPage.isClosed()
          ? initialPage
          : [...ownedPages].find((p) => !p.isClosed()) ?? context.pages()[0];
        if (!target) return;
        await focusChromeWindowForPage(context, target, 0, anchorBounds);
      },
      close: async () => {
        // Close only xopc-owned tabs when multiple tabs exist in the user's browser,
        // and disconnect CDP cleanly without closing the user's Chrome process.
        try {
          for (const page of [...ownedPages]) {
            if (!page.isClosed() && context.pages().length > 1) {
              await page.close().catch(() => {});
            }
          }
        } finally {
          await browser.close().catch(() => {});
        }
      },
    };
  } catch (err) {
    await browser.close().catch(() => {});
    throw err;
  }
}

export interface OpenBrowserInternalPageOptions {
  /** Internal page path after `<scheme>://`, e.g. `inspect/#remote-debugging` or `extensions/`. */
  pagePath: 'inspect/#remote-debugging' | 'extensions/';
  channel?: NativeChromeAttachChannel;
  platform?: NodeJS.Platform;
  /** Injectable binary resolver for deterministic unit tests. */
  resolveBinary?: (channel: NativeChromeAttachChannel) => Promise<ResolvedChromeBinary | undefined>;
  /** Injectable AppleScript runner for deterministic unit tests (macOS). */
  runAppleScript?: (script: string) => Promise<{ ok: boolean; error?: string }>;
  /** Injectable detached process launcher for deterministic unit tests. */
  launchDetached?: (command: string, args: readonly string[]) => void;
}

export type OpenChromeRemoteDebuggingOptions = Omit<OpenBrowserInternalPageOptions, 'pagePath'>;

export interface OpenChromeRemoteDebuggingResult {
  brand: ManagedChromeBrand;
  url: string;
  /**
   * True when the browser navigated directly to the internal page
   * (macOS AppleScript tab creation). False when Chromium's CLI scheme filter prevents
   * direct `chrome://` launch and the browser was instead focused for paste-and-go.
   */
  openedDirectly: boolean;
  method: 'applescript' | 'launch_browser';
}

interface ChromeAttachTargetSpec {
  appName: string;
  scheme: 'chrome' | 'edge';
}

const CHROME_ATTACH_TARGET_SPECS: Record<'chrome' | 'edge' | 'brave' | 'chromium', ChromeAttachTargetSpec> = {
  chrome: {
    appName: 'Google Chrome',
    scheme: 'chrome',
  },
  edge: {
    appName: 'Microsoft Edge',
    scheme: 'edge',
  },
  brave: {
    appName: 'Brave Browser',
    scheme: 'chrome',
  },
  chromium: {
    appName: 'Chromium',
    scheme: 'chrome',
  },
};

function spawnDetached(command: string, args: readonly string[]): void {
  const child = spawnProcessWithoutStdio(command, args, { detached: true });
  child.on('error', (err) => {
    log.error(
      { err, command, phase: 'open_chrome_internal_page' },
      `Failed to launch browser for internal page: ${err.message}`,
    );
  });
  child.unref();
}

async function runOsascript(script: string): Promise<{ ok: boolean; error?: string }> {
  const result = await runProcess({
    program: 'osascript',
    args: ['-e', script],
    timeoutMs: 5_000,
  });
  if (result.exitCode === 0 && !result.timedOut && !result.aborted) {
    return { ok: true };
  }
  const detail = result.stderr.trim() || (result.timedOut ? 'osascript timed out' : `osascript exited with code ${result.exitCode ?? 'null'}`);
  return { ok: false, error: detail };
}

function buildMacOpenTabAppleScript(appName: string, url: string): string {
  return [
    `tell application "${appName}"`,
    '  activate',
    '  if (count of windows) is 0 then',
    '    make new window',
    `    set URL of active tab of front window to "${url}"`,
    '  else',
    `    make new tab at end of tabs of front window with properties {URL:"${url}"}`,
    '  end if',
    'end tell',
  ].join('\n');
}

/**
 * Open a Chromium internal page (`chrome://inspect/#remote-debugging` or `chrome://extensions/`).
 *
 * Chromium blocks `chrome://` URLs passed on the command line for security reasons, so on macOS
 * we first attempt AppleScript tab creation (which navigates directly to the internal page),
 * falling back to bringing the browser to front on permission failure or non-macOS platforms.
 */
export async function openBrowserInternalPage(
  options: OpenBrowserInternalPageOptions,
): Promise<OpenChromeRemoteDebuggingResult> {
  const channel = options.channel ?? 'auto';
  const platform = options.platform ?? process.platform;
  const resolveBinary = options.resolveBinary
    ?? ((ch: NativeChromeAttachChannel) => resolveManagedChromeBinary({
      channel: ch,
      platform,
      // Never fall back to Playwright's bundled testing browser when attaching to the user's daily browser.
      resolvePlaywrightBinary: async () => undefined,
    }));
  const binary = await resolveBinary(channel);
  if (!binary || binary.source === 'playwright') {
    throw new Error(
      'No installed Chrome, Edge, Brave, or Chromium browser was found on this computer.',
    );
  }

  const normalizedBrand: 'chrome' | 'edge' | 'brave' | 'chromium' =
    binary.brand === 'edge' || binary.brand === 'brave' || binary.brand === 'chromium'
      ? binary.brand
      : 'chrome';
  const spec = CHROME_ATTACH_TARGET_SPECS[normalizedBrand];
  const url = `${spec.scheme}://${options.pagePath}`;
  const launch = options.launchDetached ?? spawnDetached;

  if (platform === 'darwin') {
    const execScript = options.runAppleScript ?? runOsascript;
    const scriptResult = await execScript(buildMacOpenTabAppleScript(spec.appName, url));
    if (scriptResult.ok) {
      log.info(
        { brand: normalizedBrand, url, method: 'applescript' },
        `Opened ${url} directly in ${spec.appName}`,
      );
      return {
        brand: normalizedBrand,
        url,
        openedDirectly: true,
        method: 'applescript',
      };
    }
    log.warn(
      { brand: normalizedBrand, url, errorMessage: scriptResult.error, phase: 'open_chrome_internal_page' },
      `AppleScript direct open fell back to app activation: ${scriptResult.error ?? 'unknown error'}`,
    );
    launch('open', ['-a', spec.appName]);
    return {
      brand: normalizedBrand,
      url,
      openedDirectly: false,
      method: 'launch_browser',
    };
  }

  launch(binary.executablePath, []);
  return {
    brand: normalizedBrand,
    url,
    openedDirectly: false,
    method: 'launch_browser',
  };
}

/**
 * Open the browser's remote-debugging configuration page (`chrome://inspect/#remote-debugging`).
 */
export async function openChromeRemoteDebuggingPage(
  options: OpenChromeRemoteDebuggingOptions = {},
): Promise<OpenChromeRemoteDebuggingResult> {
  return await openBrowserInternalPage({
    ...options,
    pagePath: 'inspect/#remote-debugging',
  });
}
