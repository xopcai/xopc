import { existsSync, lstatSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { BrowserConfigSchema } from '../../../config/schema/browser.js';
import { resolveManagedChromeBinary } from '../chrome-binary.js';
import {
  cleanupEphemeralProfileDir,
  prepareManagedChromeProfileDir,
  readManagedChromeLock,
  resolveManagedChromeProfile,
  writeManagedChromeLock,
} from '../chrome-profile-manager.js';
import { buildManagedChromeLaunchArgs } from '../stealth-args.js';

describe('managed-chrome binary discovery, profile lifecycle, and stealth launch args', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('discovers system Chrome first, falls back to Playwright Chromium, and returns undefined when missing', async () => {
    const darwinChrome = await resolveManagedChromeBinary({
      platform: 'darwin',
      checkFile: async (p) => p === '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      resolvePlaywrightBinary: async () => '/pw/chrome',
    });
    expect(darwinChrome).toEqual({
      executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      brand: 'chrome',
      source: 'system',
    });

    const pwFallback = await resolveManagedChromeBinary({
      platform: 'linux',
      checkFile: async () => false,
      resolvePlaywrightBinary: async () => '/pw/chrome-for-testing',
    });
    expect(pwFallback).toEqual({
      executablePath: '/pw/chrome-for-testing',
      brand: 'chrome-for-testing',
      source: 'playwright',
    });

    const none = await resolveManagedChromeBinary({
      platform: 'linux',
      checkFile: async () => false,
      resolvePlaywrightBinary: async () => undefined,
    });
    expect(none).toBeUndefined();
  });

  it('seeds Preferences, recovers stale dead-PID locks, and cleans up ephemeral profiles', () => {
    const base = mkdtempSync(join(tmpdir(), 'xopc-chrome-profile-'));
    tempDirs.push(base);

    const persistentCfg = BrowserConfigSchema.parse({});
    const persistent = resolveManagedChromeProfile(persistentCfg, 'sess-1', base);
    expect(persistent.ephemeral).toBe(false);
    expect(persistent.slug).toBe('default');

    prepareManagedChromeProfileDir(persistent);
    const prefsPath = join(persistent.userDataDir, 'Default', 'Preferences');
    expect(existsSync(prefsPath)).toBe(true);
    const prefs = JSON.parse(readFileSync(prefsPath, 'utf8')) as { credentials_enable_service?: boolean };
    expect(prefs.credentials_enable_service).toBe(false);

    // Simulate a stale crash lock from a dead PID and verify recovery cleans SingletonLock.
    writeManagedChromeLock(persistent.userDataDir, {
      pid: 99999999,
      wsEndpoint: 'ws://127.0.0.1:9999/devtools/browser/stale',
      startedAt: Date.now() - 60_000,
    });
    writeFileSync(join(persistent.userDataDir, 'SingletonLock'), 'stale');
    prepareManagedChromeProfileDir(persistent);
    expect(readManagedChromeLock(persistent.userDataDir)).toBeUndefined();
    expect(existsSync(join(persistent.userDataDir, 'SingletonLock'))).toBe(false);

    // Recover stale cross-container SingletonLock symlink (e.g. replaced Fly Machine with new hostname).
    symlinkSync('old-fly-machine-648', join(persistent.userDataDir, 'SingletonLock'));
    expect(lstatSync(join(persistent.userDataDir, 'SingletonLock')).isSymbolicLink()).toBe(true);
    prepareManagedChromeProfileDir(persistent);
    expect(() => lstatSync(join(persistent.userDataDir, 'SingletonLock'))).toThrow();

    const tempCfg = BrowserConfigSchema.parse({ profile: { storage: 'temporary' } });
    const ephemeral = resolveManagedChromeProfile(tempCfg, 'sess-tmp', base);
    expect(ephemeral.ephemeral).toBe(true);
    prepareManagedChromeProfileDir(ephemeral);
    expect(existsSync(ephemeral.userDataDir)).toBe(true);
    cleanupEphemeralProfileDir(ephemeral);
    expect(existsSync(ephemeral.userDataDir)).toBe(false);
  });

  it('builds stealth launch args without --enable-automation and routes loopback through guard proxy', () => {
    const headedArgs = buildManagedChromeLaunchArgs({
      userDataDir: '/tmp/profile-1',
      windowMode: 'headed',
      proxyServerUrl: 'http://127.0.0.1:54321',
      locale: 'zh-CN',
    });
    expect(headedArgs).not.toContain('--enable-automation');
    expect(headedArgs).not.toContain('--headless=new');
    expect(headedArgs).toContain('--disable-blink-features=AutomationControlled');
    expect(headedArgs).toContain('--proxy-server=http://127.0.0.1:54321');
    expect(headedArgs).toContain('--proxy-bypass-list=<-loopback>');
    expect(headedArgs).toContain('--lang=zh-CN');
    expect(headedArgs).toContain('about:blank');

    const headlessArgs = buildManagedChromeLaunchArgs({
      userDataDir: '/tmp/profile-2',
      windowMode: 'headless',
    });
    expect(headlessArgs).toContain('--headless=new');
    expect(headlessArgs).not.toContain('--no-sandbox');

    const cloudArgs = buildManagedChromeLaunchArgs({
      userDataDir: '/tmp/profile-3',
      windowMode: 'headless',
      containerSafe: true,
    });
    expect(cloudArgs).toContain('--headless=new');
    expect(cloudArgs).toContain('--no-sandbox');
    expect(cloudArgs).toContain('--disable-setuid-sandbox');
    expect(cloudArgs).toContain('--disable-dev-shm-usage');
    expect(cloudArgs).toContain('--disable-gpu');
    expect(cloudArgs).toContain('--disable-crash-reporter');
    expect(cloudArgs).toContain('--disable-breakpad');
  });
});
