import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { BrowserContext, Page } from 'playwright-core';

import { createLogger } from '../../utils/logger.js';
import type { ResolvedChromeBinary } from './chrome-binary.js';
import {
  cleanupEphemeralProfileDir,
  clearManagedChromeLock,
  prepareManagedChromeProfileDir,
  writeManagedChromeLock,
  type ResolvedManagedChromeProfile,
} from './chrome-profile-manager.js';
import {
  ManagedChromeNetworkGuardProxy,
  type ManagedNetworkGuardPolicy,
} from './network-guard-proxy.js';
import { buildManagedChromeLaunchArgs } from './stealth-args.js';

const log = createLogger('ManagedChromeProcess');

const CDP_LISTEN_RE = /DevTools listening on (ws:\/\/127\.0\.0\.1:\d+\/devtools\/browser\/[^\s]+)/;
const DEFAULT_CDP_READY_TIMEOUT_MS = 15_000;
const DEFAULT_IDLE_BROWSER_TTL_MS = 5 * 60 * 1_000;

export interface WindowAnchorBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ManagedChromeInstance {
  readonly key: string;
  readonly pid: number;
  readonly wsEndpoint: string;
  readonly windowMode: 'headed' | 'headless';
  readonly profile: ResolvedManagedChromeProfile;
  readonly guardProxy: ManagedChromeNetworkGuardProxy;
  readonly binary: ResolvedChromeBinary;
  isAlive(): boolean;
  updatePolicy(sessionId: string, policy: ManagedNetworkGuardPolicy): void;
  release(sessionId: string): Promise<void>;
  shutdownNow(): Promise<void>;
}

interface PoolEntry {
  key: string;
  child: ChildProcess;
  pid: number;
  wsEndpoint: string;
  windowMode: 'headed' | 'headless';
  profile: ResolvedManagedChromeProfile;
  guardProxy: ManagedChromeNetworkGuardProxy;
  binary: ResolvedChromeBinary;
  activeSessions: Set<string>;
  idleTimer: ReturnType<typeof setTimeout> | null;
  exited: boolean;
  closing: Promise<void> | null;
  idleTtlMs: number;
}

async function waitForDevToolsEndpoint(
  child: ChildProcess,
  userDataDir: string,
  timeoutMs: number,
): Promise<string> {
  return await new Promise<string>((resolve, reject) => {
    let settled = false;
    let stderrTail = '';

    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearInterval(poll);
      child.stderr?.off('data', onStderr);
      child.off('exit', onExit);
      child.off('error', onError);
      fn();
    };

    const onStderr = (chunk: Buffer | string) => {
      const text = String(chunk);
      stderrTail = (stderrTail + text).slice(-2048);
      const match = CDP_LISTEN_RE.exec(text) ?? CDP_LISTEN_RE.exec(stderrTail);
      if (match?.[1]) {
        finish(() => resolve(match[1]!));
      }
    };

    const onExit = (code: number | null, signal: NodeJS.Signals | null) => {
      finish(() => reject(new Error(
        `Managed Chrome exited before DevTools became ready (code=${code}, signal=${signal}). ${stderrTail.trim()}`.trim(),
      )));
    };

    const onError = (err: Error) => {
      finish(() => reject(new Error(`Failed to spawn managed Chrome: ${err.message}`, { cause: err })));
    };

    const poll = setInterval(() => {
      void readFile(join(userDataDir, 'DevToolsActivePort'), 'utf8')
        .then((raw) => {
          const lines = raw.trim().split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
          const port = Number.parseInt(lines[0] ?? '', 10);
          const wsPath = lines[1];
          if (Number.isInteger(port) && port > 0 && wsPath?.startsWith('/devtools/browser/')) {
            finish(() => resolve(`ws://127.0.0.1:${port}${wsPath}`));
          }
        })
        .catch(() => {
          // File not written yet.
        });
    }, 50);

    const timer = setTimeout(() => {
      finish(() => reject(new Error(
        `Timed out waiting for managed Chrome DevTools endpoint after ${timeoutMs}ms. ${stderrTail.trim()}`.trim(),
      )));
    }, timeoutMs);

    child.stderr?.on('data', onStderr);
    child.once('exit', onExit);
    child.once('error', onError);
  });
}

async function terminateChildGracefully(child: ChildProcess, wsEndpoint: string): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;

  // Attempt graceful CDP Browser.close so Chromium flushes Cookies/Cache/IndexedDB cleanly.
  try {
    const versionUrl = wsEndpoint.replace(/^ws:/, 'http:').replace(/\/devtools\/browser\/.*$/, '/json/version');
    void versionUrl;
  } catch {
    // Ignore.
  }

  const exited = new Promise<void>((resolve) => {
    if (child.exitCode !== null || child.signalCode !== null) {
      resolve();
      return;
    }
    child.once('exit', () => resolve());
  });

  try {
    child.kill('SIGTERM');
  } catch {
    // Ignore already exited.
  }

  await Promise.race([
    exited,
    new Promise<void>((resolve) => setTimeout(resolve, 2_500)),
  ]);

  if (child.exitCode === null && child.signalCode === null) {
    try {
      child.kill('SIGKILL');
    } catch {
      // Ignore already exited.
    }
    await Promise.race([
      exited,
      new Promise<void>((resolve) => setTimeout(resolve, 1_000)),
    ]);
  }
}

/** Best-effort OS-level window activation by PID so the user can interact with real Chrome immediately. */
export async function activateOsWindowByPid(pid: number): Promise<void> {
  if (!Number.isInteger(pid) || pid <= 0) return;
  if (process.platform === 'darwin') {
    await new Promise<void>((resolve) => {
      execFile(
        'osascript',
        ['-e', `tell application "System Events" to set frontmost of (first process whose unix id is ${pid}) to true`],
        { timeout: 2_000 },
        () => resolve(),
      );
    });
    return;
  }
  if (process.platform === 'win32') {
    await new Promise<void>((resolve) => {
      execFile(
        'powershell.exe',
        [
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          `$wshell = New-Object -ComObject WScript.Shell; [void]$wshell.AppActivate(${pid})`,
        ],
        { timeout: 2_000 },
        () => resolve(),
      );
    });
  }
}

/** Minimize the native Chrome window owning `page` via CDP so background automation does not steal focus. */
export async function minimizeChromeWindowForPage(context: BrowserContext, page: Page): Promise<void> {
  if (page.isClosed()) return;
  let cdp;
  try {
    cdp = await context.newCDPSession(page);
    const { windowId } = await cdp.send('Browser.getWindowForTarget') as { windowId?: number };
    if (typeof windowId === 'number') {
      await cdp.send('Browser.setWindowBounds', {
        windowId,
        bounds: { windowState: 'minimized' },
      });
    }
  } catch {
    // Best-effort; headless or restricted targets may not support window bounds.
  } finally {
    await cdp?.detach().catch(() => {});
  }
}

/** Restore, optionally dock beside `anchorBounds`, bring to front, and OS-focus the real Chrome window. */
export async function focusChromeWindowForPage(
  context: BrowserContext,
  page: Page,
  pid: number,
  anchorBounds?: WindowAnchorBounds,
): Promise<void> {
  if (page.isClosed()) return;
  let cdp;
  try {
    cdp = await context.newCDPSession(page);
    const { windowId } = await cdp.send('Browser.getWindowForTarget') as { windowId?: number };
    if (typeof windowId === 'number') {
      await cdp.send('Browser.setWindowBounds', {
        windowId,
        bounds: { windowState: 'normal' },
      }).catch(() => {});
      if (anchorBounds && anchorBounds.width > 0 && anchorBounds.height > 0) {
        const dockWidth = Math.max(960, Math.min(1280, Math.round(anchorBounds.width)));
        const dockHeight = Math.max(700, Math.round(anchorBounds.height));
        await cdp.send('Browser.setWindowBounds', {
          windowId,
          bounds: {
            left: Math.round(anchorBounds.x + anchorBounds.width + 12),
            top: Math.round(anchorBounds.y),
            width: dockWidth,
            height: dockHeight,
            windowState: 'normal',
          },
        }).catch(() => {});
      }
    }
    await cdp.send('Page.bringToFront').catch(() => {});
  } catch {
    // Best-effort CDP window restoration.
  } finally {
    await cdp?.detach().catch(() => {});
  }
  await page.bringToFront().catch(() => {});
  await activateOsWindowByPid(pid);
}

export interface AcquireManagedChromeOptions {
  sessionId: string;
  binary: ResolvedChromeBinary;
  profile: ResolvedManagedChromeProfile;
  windowMode: 'headed' | 'headless';
  policy: ManagedNetworkGuardPolicy;
  locale?: string;
  timezoneId?: string;
  windowSize?: { width: number; height: number };
  /** Warm idle retention TTL after last session releases (0 shuts down immediately). */
  idleTtlMs?: number;
  /** Ready timeout in ms (default 15_000). */
  readyTimeoutMs?: number;
}

class ManagedChromePool {
  private readonly entries = new Map<string, PoolEntry>();
  private readonly launching = new Map<string, Promise<PoolEntry>>();

  async acquire(options: AcquireManagedChromeOptions): Promise<ManagedChromeInstance> {
    const key = `${options.profile.userDataDir}::${options.windowMode}`;
    let entry = this.entries.get(key);

    if (entry && entry.exited) {
      this.entries.delete(key);
      entry = undefined;
    }

    if (!entry) {
      let launchPromise = this.launching.get(key);
      if (!launchPromise) {
        launchPromise = this.spawnNewEntry(key, options);
        this.launching.set(key, launchPromise);
      }
      try {
        entry = await launchPromise;
      } finally {
        if (this.launching.get(key) === launchPromise) {
          this.launching.delete(key);
        }
      }
    }

    if (entry.idleTimer) {
      clearTimeout(entry.idleTimer);
      entry.idleTimer = null;
    }
    entry.activeSessions.add(options.sessionId);
    entry.guardProxy.setSessionPolicy(options.sessionId, options.policy);

    return this.wrapEntry(entry);
  }

  private async spawnNewEntry(key: string, options: AcquireManagedChromeOptions): Promise<PoolEntry> {
    prepareManagedChromeProfileDir(options.profile);
    const guardProxy = new ManagedChromeNetworkGuardProxy();
    guardProxy.setSessionPolicy(options.sessionId, options.policy);
    const proxyServerUrl = await guardProxy.start();

    const args = buildManagedChromeLaunchArgs({
      userDataDir: options.profile.userDataDir,
      windowMode: options.windowMode,
      proxyServerUrl,
      locale: options.locale,
      windowSize: options.windowSize,
    });

    const env: NodeJS.ProcessEnv = { ...process.env };
    if (options.timezoneId && options.timezoneId !== 'auto') {
      env.TZ = options.timezoneId;
    }

    const child = spawn(options.binary.executablePath, args, {
      env,
      stdio: ['ignore', 'ignore', 'pipe'],
      detached: false,
    });

    let wsEndpoint: string;
    try {
      wsEndpoint = await waitForDevToolsEndpoint(
        child,
        options.profile.userDataDir,
        options.readyTimeoutMs ?? DEFAULT_CDP_READY_TIMEOUT_MS,
      );
    } catch (err) {
      await terminateChildGracefully(child, '').catch(() => {});
      await guardProxy.close().catch(() => {});
      cleanupEphemeralProfileDir(options.profile);
      throw err;
    }

    const pid = child.pid ?? 0;
    writeManagedChromeLock(options.profile.userDataDir, {
      pid,
      wsEndpoint,
      guardProxyPort: guardProxy.listenPort,
      startedAt: Date.now(),
    });

    const idleTtlMs = options.profile.ephemeral
      ? 0
      : (options.idleTtlMs ?? DEFAULT_IDLE_BROWSER_TTL_MS);

    const entry: PoolEntry = {
      key,
      child,
      pid,
      wsEndpoint,
      windowMode: options.windowMode,
      profile: options.profile,
      guardProxy,
      binary: options.binary,
      activeSessions: new Set(),
      idleTimer: null,
      exited: false,
      closing: null,
      idleTtlMs,
    };

    child.once('exit', () => {
      entry.exited = true;
      if (entry.idleTimer) {
        clearTimeout(entry.idleTimer);
        entry.idleTimer = null;
      }
      if (this.entries.get(key) === entry) {
        this.entries.delete(key);
      }
      clearManagedChromeLock(entry.profile.userDataDir);
      void entry.guardProxy.close().catch(() => {});
      cleanupEphemeralProfileDir(entry.profile);
    });

    this.entries.set(key, entry);
    log.info(
      {
        brand: options.binary.brand,
        pid,
        windowMode: options.windowMode,
        profile: options.profile.slug,
        guardProxyPort: guardProxy.listenPort,
      },
      `Managed Chrome launched (${options.binary.brand}, mode=${options.windowMode})`,
    );

    return entry;
  }

  private wrapEntry(entry: PoolEntry): ManagedChromeInstance {
    return {
      key: entry.key,
      pid: entry.pid,
      wsEndpoint: entry.wsEndpoint,
      windowMode: entry.windowMode,
      profile: entry.profile,
      guardProxy: entry.guardProxy,
      binary: entry.binary,
      isAlive: () => !entry.exited && entry.child.exitCode === null,
      updatePolicy: (sessionId, policy) => {
        entry.guardProxy.setSessionPolicy(sessionId, policy);
      },
      release: async (sessionId) => {
        entry.activeSessions.delete(sessionId);
        entry.guardProxy.removeSessionPolicy(sessionId);
        if (entry.activeSessions.size > 0 || entry.exited) return;

        if (entry.idleTtlMs <= 0) {
          await this.shutdownEntry(entry);
          return;
        }
        if (entry.idleTimer) clearTimeout(entry.idleTimer);
        entry.idleTimer = setTimeout(() => {
          entry.idleTimer = null;
          if (entry.activeSessions.size === 0) {
            void this.shutdownEntry(entry);
          }
        }, entry.idleTtlMs);
        entry.idleTimer.unref?.();
      },
      shutdownNow: () => this.shutdownEntry(entry),
    };
  }

  private async shutdownEntry(entry: PoolEntry): Promise<void> {
    if (entry.closing) return entry.closing;
    entry.closing = (async () => {
      if (entry.idleTimer) {
        clearTimeout(entry.idleTimer);
        entry.idleTimer = null;
      }
      if (this.entries.get(entry.key) === entry) {
        this.entries.delete(entry.key);
      }
      entry.exited = true;
      await terminateChildGracefully(entry.child, entry.wsEndpoint).catch(() => {});
      clearManagedChromeLock(entry.profile.userDataDir);
      await entry.guardProxy.close().catch(() => {});
      cleanupEphemeralProfileDir(entry.profile);
    })();
    return entry.closing;
  }

  async shutdownAll(): Promise<void> {
    const all = [...this.entries.values()];
    await Promise.all(all.map((entry) => this.shutdownEntry(entry)));
  }
}

export const managedChromePool = new ManagedChromePool();

export async function shutdownAllManagedChrome(): Promise<void> {
  await managedChromePool.shutdownAll();
}
