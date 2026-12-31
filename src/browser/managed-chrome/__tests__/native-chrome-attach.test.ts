import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { BrowserConfigSchema } from '../../../config/schema/browser.js';
import {
  connectUserChromeSession,
  discoverUserChromeDebugEndpoints,
  findManagedChromeBinaryForConfig,
  launchManagedChromeSession,
  openChromeRemoteDebuggingPage,
  parseDevToolsActivePort,
  shutdownAllManagedChrome,
} from '../index.js';

describe('Native Chrome Attach (DevToolsActivePort discovery & non-destructive attach)', () => {
  it('parses valid DevToolsActivePort payloads and rejects malformed or non-browser paths', () => {
    expect(parseDevToolsActivePort('9222\n/devtools/browser/abc-123\n')).toEqual({
      port: 9222,
      wsEndpoint: 'ws://127.0.0.1:9222/devtools/browser/abc-123',
    });
    expect(parseDevToolsActivePort('0\n/devtools/browser/abc')).toBeUndefined();
    expect(parseDevToolsActivePort('9222\n/not-devtools/abc')).toBeUndefined();
    expect(parseDevToolsActivePort('garbage')).toBeUndefined();
  });

  it('discovers reachable DevToolsActivePort entries across user Chrome dirs and optional HTTP /json/version port', async () => {
    const found = await discoverUserChromeDebugEndpoints({
      platform: 'darwin',
      homeDir: '/Users/demo',
      readTextFile: async (path) => {
        if (path === '/Users/demo/Library/Application Support/Google/Chrome/DevToolsActivePort') {
          return '9333\n/devtools/browser/live-chrome-id\n';
        }
        if (path === '/Users/demo/Library/Application Support/Microsoft Edge/DevToolsActivePort') {
          return '9444\n/devtools/browser/stale-edge-id\n';
        }
        throw new Error('ENOENT');
      },
      checkPort: async (port) => port === 9333,
      port: 9222,
      probePortVersion: async (port) => (port === 9222 ? 'ws://127.0.0.1:9222/devtools/browser/port-probe' : undefined),
    });

    expect(found).toEqual([
      {
        brand: 'chrome',
        wsEndpoint: 'ws://127.0.0.1:9333/devtools/browser/live-chrome-id',
        port: 9333,
        userDataDir: '/Users/demo/Library/Application Support/Google/Chrome',
        source: 'devtools_active_port',
      },
      {
        brand: 'chrome',
        wsEndpoint: 'ws://127.0.0.1:9222/devtools/browser/port-probe',
        port: 9222,
        source: 'http_json_version',
      },
    ]);
  });

  it('opens chrome://inspect/#remote-debugging directly via AppleScript on macOS and falls back cleanly', async () => {
    const scripts: string[] = [];
    const launches: Array<{ command: string; args: readonly string[] }> = [];

    const direct = await openChromeRemoteDebuggingPage({
      platform: 'darwin',
      channel: 'chrome',
      resolveBinary: async () => ({
        brand: 'chrome',
        executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
        source: 'system',
      }),
      runAppleScript: async (script) => {
        scripts.push(script);
        return { ok: true };
      },
      launchDetached: (command, args) => {
        launches.push({ command, args });
      },
    });

    expect(direct).toEqual({
      brand: 'chrome',
      url: 'chrome://inspect/#remote-debugging',
      openedDirectly: true,
      method: 'applescript',
    });
    expect(scripts[0]).toContain('tell application "Google Chrome"');
    expect(scripts[0]).toContain('chrome://inspect/#remote-debugging');
    expect(launches).toEqual([]);

    const fallback = await openChromeRemoteDebuggingPage({
      platform: 'darwin',
      channel: 'edge',
      resolveBinary: async () => ({
        brand: 'edge',
        executablePath: '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
        source: 'system',
      }),
      runAppleScript: async () => ({ ok: false, error: 'Not authorized to send Apple events' }),
      launchDetached: (command, args) => {
        launches.push({ command, args });
      },
    });

    expect(fallback).toEqual({
      brand: 'edge',
      url: 'edge://inspect/#remote-debugging',
      openedDirectly: false,
      method: 'launch_browser',
    });
    expect(launches).toEqual([{ command: 'open', args: ['-a', 'Microsoft Edge'] }]);
  });

  it('activates the resolved browser binary on Windows/Linux and rejects missing or Playwright-only binaries', async () => {
    const launches: Array<{ command: string; args: readonly string[] }> = [];
    const winResult = await openChromeRemoteDebuggingPage({
      platform: 'win32',
      channel: 'auto',
      resolveBinary: async () => ({
        brand: 'chrome',
        executablePath: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
        source: 'system',
      }),
      launchDetached: (command, args) => {
        launches.push({ command, args });
      },
    });

    expect(winResult).toEqual({
      brand: 'chrome',
      url: 'chrome://inspect/#remote-debugging',
      openedDirectly: false,
      method: 'launch_browser',
    });
    expect(launches).toEqual([
      { command: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', args: [] },
    ]);

    await expect(
      openChromeRemoteDebuggingPage({
        platform: 'linux',
        resolveBinary: async () => undefined,
      }),
    ).rejects.toThrow(/No installed Chrome/);
  });

  describe('real Chrome non-destructive attach E2E', () => {
    let server: Server;
    let baseUrl = '';
    let tempDir = '';

    beforeAll(async () => {
      tempDir = mkdtempSync(join(tmpdir(), 'xopc-chrome-attach-e2e-'));
      server = createServer((req, res) => {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`<!doctype html><html><head><title>Page ${req.url}</title></head><body><h1>${req.url}</h1></body></html>`);
      });
      await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
      baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    });

    afterAll(async () => {
      await shutdownAllManagedChrome();
      await new Promise<void>((r) => server?.close(() => r()));
      rmSync(tempDir, { recursive: true, force: true });
    });

    it('attaches to a running Chrome via its DevToolsActivePort, opens an isolated tab, and leaves pre-existing user tabs + Chrome alive on close', async () => {
      const config = BrowserConfigSchema.parse({
        enabled: true,
        driver: { kind: 'managed_chrome', windowMode: 'headless', startMinimized: true, channel: 'auto' },
        profile: { storage: 'temporary' },
        security: { allowedPrivateHosts: ['127.0.0.1'] },
      });
      const binary = await findManagedChromeBinaryForConfig(config);
      if (!binary) return;

      // Launch a real Chrome instance to represent the user's running browser.
      const hostChrome = await launchManagedChromeSession({
        sessionId: 'user-chrome-host',
        config,
        binary,
        windowMode: 'headless',
        profileBaseDir: tempDir,
        idleTtlMs: 0,
      });

      try {
        // User has an existing tab open on /user-work.
        await hostChrome.initialPage.goto(`${baseUrl}/user-work`, { waitUntil: 'load' });
        expect(hostChrome.context.pages().length).toBe(1);

        // Discover its DevToolsActivePort and attach natively!
        const discovered = await discoverUserChromeDebugEndpoints({
          userDataDir: hostChrome.instance.profile.userDataDir,
        });
        expect(discovered.length).toBe(1);

        const attached = await connectUserChromeSession({
          sessionId: 'attach-sess-1',
          endpoint: discovered[0]!,
        });

        // Attached session got its own dedicated tab; user's tab is untouched.
        await attached.initialPage.goto(`${baseUrl}/agent-task`, { waitUntil: 'load' });
        expect(await attached.initialPage.title()).toBe('Page /agent-task');
        expect(await hostChrome.initialPage.title()).toBe('Page /user-work');

        // Closing the attached session closes only xopc's tab and keeps Chrome + user's tab alive!
        await attached.close();
        expect(hostChrome.instance.isAlive()).toBe(true);
        expect(hostChrome.initialPage.isClosed()).toBe(false);
        expect(await hostChrome.initialPage.title()).toBe('Page /user-work');
      } finally {
        await hostChrome.close();
      }
    }, 30_000);
  });
});
