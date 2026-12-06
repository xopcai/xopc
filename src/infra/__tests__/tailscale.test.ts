import * as childProcess from 'node:child_process';
import * as fs from 'node:fs';

import { describe, expect, it, beforeEach, afterEach, vi } from 'vitest';

vi.mock('node:fs', async (importOriginal) => ({
  ...await importOriginal<typeof import('node:fs')>(),
  existsSync: vi.fn(),
}));

vi.mock('node:child_process', async (importOriginal) => ({
  ...await importOriginal<typeof import('node:child_process')>(),
  execFileSync: vi.fn(),
}));

import * as execModule from '../exec.js';
import {
  resetTailscaleBinaryCacheForTest,
  getTailnetIPv4Sync,
  requireTailscaleBinary,
  TailscaleCliNotFoundError,
  findTailscaleBinary,
  getTailscaleConnectionStatus,
  enableTailscaleServe,
  TailscaleServeSetupRequiredError,
} from '../tailscale.js';

describe('tailscale infra', () => {
  beforeEach(() => {
    resetTailscaleBinaryCacheForTest();
    delete process.env.XOPC_TEST_TAILSCALE_BINARY;
    vi.restoreAllMocks();
    vi.mocked(fs.existsSync).mockReset();
    vi.mocked(childProcess.execFileSync).mockReset();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('finds Windows installations outside PATH using the configured Program Files directory', async () => {
    vi.stubGlobal('process', {
      ...process,
      platform: 'win32',
      env: { ...process.env, ProgramW6432: 'D:\\Apps' },
    });
    const binary = 'D:\\Apps\\Tailscale\\tailscale.exe';
    vi.mocked(fs.existsSync).mockImplementation((path) => path === binary);
    const runExec = vi.spyOn(execModule, 'runExec').mockResolvedValue({ stdout: '1.106.4', stderr: '' });

    await expect(requireTailscaleBinary()).resolves.toBe(binary);
    expect(runExec).toHaveBeenCalledWith(binary, ['--version'], { timeoutMs: 3000 });
  });

  it('checks each Windows PATH match from where.exe', async () => {
    vi.stubGlobal('process', { ...process, platform: 'win32' });
    const binary = 'D:\\Custom\\tailscale.exe';
    vi.mocked(fs.existsSync).mockImplementation((path) => path === binary);
    const runExec = vi.spyOn(execModule, 'runExec').mockImplementation(async (file) => {
      if (file === 'where.exe') {
        return { stdout: `D:\\Missing\\tailscale.exe\r\n${binary}\r\n`, stderr: '' };
      }
      if (file === binary) {
        return { stdout: '1.106.4', stderr: '' };
      }
      throw new Error('Unexpected command');
    });

    await expect(findTailscaleBinary()).resolves.toBe(binary);
    expect(runExec).not.toHaveBeenCalledWith('which', expect.anything(), expect.anything());
  });

  it('returns undefined when tailscale is not available', () => {
    process.env.XOPC_TEST_TAILSCALE_BINARY = '/nonexistent/tailscale';
    process.env.VITEST = 'true';
    expect(getTailnetIPv4Sync()).toBeUndefined();
  });

  it.each([
    ['win32', 'C:\\Program Files\\Tailscale\\tailscale.exe'],
    ['linux', '/usr/bin/tailscale'],
    ['linux', '/snap/bin/tailscale'],
    ['darwin', '/opt/homebrew/bin/tailscale'],
    ['darwin', '/Applications/Tailscale.app/Contents/MacOS/Tailscale'],
  ])('detects a standard %s installation at %s in both entry points', async (platform, binary) => {
    vi.stubGlobal('process', { ...process, platform });
    vi.mocked(fs.existsSync).mockImplementation((path) => path === binary);
    vi.spyOn(execModule, 'runExec').mockResolvedValue({ stdout: '1.106.4', stderr: '' });
    vi.mocked(childProcess.execFileSync).mockReturnValue('100.64.0.1\n');

    await expect(findTailscaleBinary()).resolves.toBe(binary);
    expect(getTailnetIPv4Sync()).toBe('100.64.0.1');
    expect(childProcess.execFileSync).toHaveBeenCalledWith(binary, ['ip', '-4'], expect.anything());
  });

  it.each(['win32', 'linux', 'darwin'])('detects custom PATH installations on %s in both entry points', async (platform) => {
    vi.stubGlobal('process', { ...process, platform });
    const binary = platform === 'win32' ? 'D:\\Custom\\tailscale.exe' : '/custom/bin/tailscale';
    const locator = platform === 'win32' ? 'where.exe' : 'which';
    vi.mocked(fs.existsSync).mockImplementation((path) => path === binary);
    vi.spyOn(execModule, 'runExec').mockImplementation(async (file) => ({
      stdout: file === locator ? `${binary}\n` : '1.106.4', stderr: '',
    }));
    vi.mocked(childProcess.execFileSync).mockImplementation((file) =>
      file === locator ? `${binary}\n` : '100.64.0.1\n',
    );

    await expect(findTailscaleBinary()).resolves.toBe(binary);
    expect(getTailnetIPv4Sync()).toBe('100.64.0.1');
    expect(childProcess.execFileSync).toHaveBeenCalledWith(locator, ['tailscale'], expect.anything());
  });

  it('finds a relocated macOS app as a last resort', async () => {
    vi.stubGlobal('process', { ...process, platform: 'darwin' });
    const binary = '/Applications/Utilities/Tailscale.app/Contents/MacOS/Tailscale';
    vi.mocked(fs.existsSync).mockImplementation((path) => path === binary);
    vi.spyOn(execModule, 'runExec').mockImplementation(async (file) => {
      if (file === 'which') throw new Error('not on PATH');
      return { stdout: file === 'find' ? `${binary}\n` : '1.106.4', stderr: '' };
    });

    await expect(findTailscaleBinary()).resolves.toBe(binary);
  });

  it.each(['win32', 'linux', 'darwin'])('reports a missing CLI on %s', async (platform) => {
    vi.stubGlobal('process', { ...process, platform });
    vi.spyOn(execModule, 'runExec').mockRejectedValue(new Error('tailscale not available'));
    await expect(requireTailscaleBinary()).rejects.toBeInstanceOf(TailscaleCliNotFoundError);
    expect(getTailnetIPv4Sync()).toBeUndefined();
  });

  it.each([
    ['Running', 'connected'],
    ['NeedsLogin', 'needs-login'],
    ['NeedsMachineAuth', 'needs-login'],
    ['Stopped', 'stopped'],
    ['Starting', 'unavailable'],
  ])('reports the connection state for %s', async (backendState, expected) => {
    process.env.XOPC_TEST_TAILSCALE_BINARY = '/test/tailscale';
    vi.spyOn(execModule, 'runExec').mockResolvedValue({
      stdout: JSON.stringify({ BackendState: backendState }), stderr: '',
    });
    await expect(getTailscaleConnectionStatus()).resolves.toMatchObject({
      cliAvailable: true, connectionState: expected,
    });
  });

  it('distinguishes an unreachable service from an uninstalled CLI', async () => {
    process.env.XOPC_TEST_TAILSCALE_BINARY = '/test/tailscale';
    vi.spyOn(execModule, 'runExec').mockRejectedValue(new Error('daemon unavailable'));
    await expect(getTailscaleConnectionStatus()).resolves.toMatchObject({
      cliAvailable: true, connectionState: 'unavailable',
    });
  });

  it('preserves the official Serve setup link from CLI stdout', async () => {
    process.env.XOPC_TEST_TAILSCALE_BINARY = '/test/tailscale';
    const setupUrl = 'https://login.tailscale.com/f/serve?node=test-node';
    const exec = vi.fn().mockRejectedValue(Object.assign(new Error('Process exited with code 1'), {
      stdout: `Serve is not enabled on your tailnet.\nTo enable, visit:\n${setupUrl}\n`, stderr: '',
    }));
    await expect(enableTailscaleServe(18790, exec)).rejects.toMatchObject({
      name: TailscaleServeSetupRequiredError.name, setupUrl,
    });
  });
});
