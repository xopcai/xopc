import { createServer, type Server } from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { BrowserConfigSchema } from '../../../config/schema/browser.js';
import { BrowserSessionManager } from '../browser-session-manager.js';

let server: Server;
let baseUrl = '';
let tempDir = '';

beforeAll(async () => {
  tempDir = mkdtempSync(join(tmpdir(), 'xopc-browser-session-mgr-'));
  server = createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end('<!doctype html><html><head><title>Session Fixture</title></head><body><h1>Ready</h1></body></html>');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address();
  if (!addr || typeof addr === 'string') throw new Error('Failed to bind fixture server');
  baseUrl = `http://127.0.0.1:${addr.port}`;
}, 30_000);

afterAll(async () => {
  await new Promise<void>((resolve) => server?.close(() => resolve()));
  if (tempDir) rmSync(tempDir, { recursive: true, force: true });
});

describe('BrowserSessionManager lifecycle & profile persistence', () => {
  it('reaps idle sessions exceeding limits.sessionTimeoutMs while preserving pinned and human-controlled sessions', async () => {
    const config = BrowserConfigSchema.parse({
      enabled: true,
      profile: { storage: 'temporary' },
      limits: { sessionTimeoutMs: 60_000 },
      security: { allowedPrivateHosts: ['127.0.0.1'] },
    });
    const manager = new BrowserSessionManager({
      getConfig: () => config,
      idleSweepIntervalMs: 60_000,
    });

    try {
      await manager.executeScript('conv-idle', {
        code: `await page.goto(${JSON.stringify(baseUrl)}); return await page.title();`,
      });
      await manager.executeScript('conv-pinned', {
        code: `await page.goto(${JSON.stringify(baseUrl)}); return await page.title();`,
      });
      await manager.executeScript('conv-human', {
        code: `await page.goto(${JSON.stringify(baseUrl)}); return await page.title();`,
      });

      manager.pinSession('conv-pinned');
      manager.setHumanControlled('conv-human', true);

      // Not expired yet.
      expect(await manager.reapIdleSessions(Date.now() + 10_000)).toEqual([]);
      expect(manager.getSessionId('conv-idle')).toBeDefined();

      // Past sessionTimeoutMs: only conv-idle is reaped.
      const reaped = await manager.reapIdleSessions(Date.now() + 120_000);
      expect(reaped).toEqual(['conv-idle']);
      expect(manager.getSessionId('conv-idle')).toBeUndefined();
      expect(manager.getSessionId('conv-pinned')).toBeDefined();
      expect(manager.getSessionId('conv-human')).toBeDefined();
    } finally {
      await manager.shutdown();
    }
  }, 30_000);

  it('persists named Playwright profile storageState across sessions and reloads localStorage/cookies', async () => {
    const profileDir = join(tempDir, 'profiles');
    const config = BrowserConfigSchema.parse({
      enabled: true,
      driver: { kind: 'playwright', headless: true },
      profile: {
        storage: 'named',
        name: 'work-test',
        dir: profileDir,
      },
      security: { allowedPrivateHosts: ['127.0.0.1'] },
    });

    const manager1 = new BrowserSessionManager({
      getConfig: () => config,
      idleSweepIntervalMs: 60_000,
    });
    try {
      const r1 = await manager1.executeScript('conv-profile-1', {
        code: `
          await page.goto(${JSON.stringify(baseUrl)});
          await page.evaluate(() => { localStorage.setItem('xopc_profile_marker', 'persisted-42'); });
          return true;
        `,
      });
      expect(r1.ok).toBe(true);
      await manager1.closeTaskSession('conv-profile-1');
    } finally {
      await manager1.shutdown();
    }

    expect(existsSync(join(profileDir, 'work-test.storage-state.json'))).toBe(true);

    const manager2 = new BrowserSessionManager({
      getConfig: () => config,
      idleSweepIntervalMs: 60_000,
    });
    try {
      const r2 = await manager2.executeScript('conv-profile-2', {
        code: `
          await page.goto(${JSON.stringify(baseUrl)});
          return await page.evaluate(() => localStorage.getItem('xopc_profile_marker'));
        `,
      });
      expect(r2.ok).toBe(true);
      expect(r2.value).toBe('persisted-42');
    } finally {
      await manager2.shutdown();
    }
  }, 30_000);

  it('recovers gracefully when a named profile storage-state.json is corrupted', async () => {
    const profileDir = join(tempDir, 'corrupt-profiles');
    mkdirSync(profileDir, { recursive: true });
    writeFileSync(join(profileDir, 'broken.storage-state.json'), '{not-valid-json', 'utf-8');

    const config = BrowserConfigSchema.parse({
      enabled: true,
      driver: { kind: 'playwright', headless: true },
      profile: {
        storage: 'named',
        name: 'broken',
        dir: profileDir,
      },
      security: { allowedPrivateHosts: ['127.0.0.1'] },
    });

    const manager = new BrowserSessionManager({
      getConfig: () => config,
      idleSweepIntervalMs: 60_000,
    });
    try {
      const res = await manager.executeScript('conv-corrupt', {
        code: `await page.goto(${JSON.stringify(baseUrl)}); return await page.title();`,
      });
      expect(res.ok).toBe(true);
      expect(res.value).toBe('Session Fixture');
    } finally {
      await manager.shutdown();
    }
  }, 30_000);

  it('bounds hung session launches with launchTimeoutMs, cleans up resources, and avoids wedging pendingLaunches', async () => {
    const config = BrowserConfigSchema.parse({
      enabled: true,
      driver: { kind: 'playwright', headless: true },
      profile: { storage: 'temporary' },
      security: { allowedPrivateHosts: ['127.0.0.1'] },
    });

    const closeMock = vi.fn(async () => {});
    const neverRoute = new Promise<void>(() => {});
    let attempt = 0;

    const manager = new BrowserSessionManager({
      getConfig: () => config,
      idleSweepIntervalMs: 60_000,
      launchTimeoutMs: 1_000,
      launchSession: async (opts) => {
        attempt += 1;
        if (attempt === 1) {
          const fakePage = {
            url: () => 'https://kyfw.12306.cn/otn/resources/login.html',
            title: async () => '12306',
            isClosed: () => false,
            viewportSize: () => ({ width: 1280, height: 800 }),
            on: () => {},
            off: () => {},
            evaluate: async () => {},
          };
          const fakeContext = {
            on: () => {},
            off: () => {},
            addInitScript: async () => {},
            route: () => neverRoute,
          };
          const fakeBrowser = {
            isConnected: () => true,
            on: () => {},
          };
          return {
            sessionId: opts.sessionId,
            backendKind: 'chrome_extension',
            driverKind: 'extension',
            browser: fakeBrowser as never,
            context: fakeContext as never,
            initialPage: fakePage as never,
            close: closeMock,
          };
        }
        throw new Error('SECOND_ATTEMPT_REACHED');
      },
    });

    try {
      await expect(
        manager.executeScript('conv-hung-launch', { code: 'return 1;' }),
      ).rejects.toThrow(/timed out/i);
      expect(closeMock).toHaveBeenCalledTimes(1);
      expect(manager.getSessionId('conv-hung-launch')).toBeUndefined();

      // Next call must NOT hang on a wedged pendingLaunches entry.
      await expect(
        manager.executeScript('conv-hung-launch', { code: 'return 1;' }),
      ).rejects.toThrow('SECOND_ATTEMPT_REACHED');
      expect(attempt).toBe(2);
    } finally {
      await manager.shutdown();
    }
  }, 15_000);

  it('cleans up the session and clears liveSink immediately when the last page closes out-of-band', async () => {
    const config = BrowserConfigSchema.parse({
      enabled: true,
      driver: { kind: 'playwright', headless: true },
      profile: { storage: 'temporary' },
      security: { allowedPrivateHosts: ['127.0.0.1'] },
    });

    const closeHandlers: Array<() => void> = [];
    let closed = false;
    const closeUnified = vi.fn(async () => {});
    const setSource = vi.fn();
    const clearSource = vi.fn();

    const manager = new BrowserSessionManager({
      getConfig: () => config,
      idleSweepIntervalMs: 60_000,
      liveSink: { setSource, clearSource },
      launchSession: async (opts) => {
        const fakePage = {
          url: () => 'https://kyfw.12306.cn/otn/resources/login.html',
          title: async () => '12306',
          isClosed: () => closed,
          viewportSize: () => ({ width: 1280, height: 800 }),
          on: (event: string, fn: () => void) => {
            if (event === 'close') closeHandlers.push(fn);
          },
          off: () => {},
          evaluate: async () => {},
        };
        const fakeContext = {
          on: () => {},
          off: () => {},
          addInitScript: async () => {},
          route: async () => {},
        };
        const fakeBrowser = {
          isConnected: () => !closed,
          on: () => {},
        };
        return {
          sessionId: opts.sessionId,
          backendKind: 'chrome_extension',
          driverKind: 'extension',
          browser: fakeBrowser as never,
          context: fakeContext as never,
          initialPage: fakePage as never,
          close: closeUnified,
        };
      },
    });

    try {
      await manager.executeScript('conv-dead-page', { code: 'return 1;' });
      expect(manager.getSessionId('conv-dead-page')).toBeDefined();
      expect(setSource).toHaveBeenCalled();

      // Simulate Chrome debugger detach / tab close destroying the Playwright page.
      closed = true;
      for (const fn of closeHandlers) fn();
      await vi.waitFor(() => expect(clearSource).toHaveBeenCalledWith('conv-dead-page'));
      expect(manager.getSessionId('conv-dead-page')).toBeUndefined();
      expect(await manager.getActiveSessionSnapshot('conv-dead-page')).toBeUndefined();
      expect(closeUnified).toHaveBeenCalledTimes(1);
    } finally {
      await manager.shutdown();
    }
  }, 15_000);

  it('closes a late-resolving launcher after launchTimeoutMs without unhandled rejections and honors caller AbortSignal', async () => {
    const config = BrowserConfigSchema.parse({
      enabled: true,
      driver: { kind: 'playwright', headless: true },
      profile: { storage: 'temporary' },
      security: { allowedPrivateHosts: ['127.0.0.1'] },
    });

    const lateClose = vi.fn(async () => {});
    const deferred = Promise.withResolvers<Awaited<ReturnType<NonNullable<ConstructorParameters<typeof BrowserSessionManager>[0]['launchSession']>>>>();

    const manager = new BrowserSessionManager({
      getConfig: () => config,
      idleSweepIntervalMs: 60_000,
      launchTimeoutMs: 1_000,
      launchSession: () => deferred.promise,
    });

    try {
      const abortController = new AbortController();
      const callerPromise = manager.executeScript('conv-abort-launch', {
        code: 'return 1;',
        signal: abortController.signal,
      });
      setTimeout(() => abortController.abort(), 50);
      await expect(callerPromise).rejects.toThrow(/aborted/i);

      // Wait for the underlying launchTimeoutMs to fire, then resolve the late launcher.
      await new Promise((resolve) => setTimeout(resolve, 1_150));
      deferred.resolve({
        sessionId: 'bs_late',
        backendKind: 'chrome_extension',
        driverKind: 'extension',
        browser: { isConnected: () => true, on: () => {} } as never,
        context: { on: () => {}, off: () => {}, addInitScript: async () => {}, route: async () => {} } as never,
        initialPage: { url: () => 'https://kyfw.12306.cn', title: async () => '12306', isClosed: () => false, viewportSize: () => ({ width: 1280, height: 800 }), on: () => {}, off: () => {}, evaluate: async () => {} } as never,
        close: lateClose,
      });
      await vi.waitFor(() => expect(lateClose).toHaveBeenCalledTimes(1));
      expect(manager.getSessionId('conv-abort-launch')).toBeUndefined();
    } finally {
      await manager.shutdown();
    }
  }, 15_000);
});
