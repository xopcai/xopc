import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import type { ChildProcess } from 'node:child_process';

import { describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({
  app: { isPackaged: false, getAppPath: () => '/workspace', getPath: () => '/test/userData' },
  powerMonitor: { isOnBatteryPower: () => false, on: vi.fn(), removeListener: vi.fn() },
  powerSaveBlocker: { start: vi.fn(() => 1), stop: vi.fn() },
}));

import {
  LidAwakeManager,
  MACOS_SLEEP_HELPER_DEST,
  MACOS_SLEEP_HELPER_PLIST_PATH,
  buildMacosInstallShellScript,
  buildMacosLaunchDaemonPlist,
  buildMacosUninstallShellScript,
  resolveSleepHelperBinaryPath,
} from '../power/lid-awake-manager.js';

function createFakeWinGuardChild() {
  const child = new EventEmitter() as ChildProcess & {
    stdin: PassThrough;
    stdout: PassThrough;
    stderr: PassThrough;
    exitCode: number | null;
    killed: boolean;
    kill: ReturnType<typeof vi.fn>;
  };
  child.stdin = new PassThrough();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.exitCode = null;
  child.killed = false;
  child.kill = vi.fn(() => {
    child.killed = true;
    child.exitCode = 1;
    child.emit('exit', 1);
    return true;
  });
  return child;
}

describe('resolveSleepHelperBinaryPath', () => {
  it('resolves dev and packaged binary paths on darwin and win32', () => {
    expect(
      resolveSleepHelperBinaryPath({
        platform: 'darwin',
        isPackaged: false,
        appPath: '/workspace',
        exists: (p) => p === '/workspace/dist/electron/native/xopc-sleep-helper',
      }),
    ).toBe('/workspace/dist/electron/native/xopc-sleep-helper');

    expect(
      resolveSleepHelperBinaryPath({
        platform: 'win32',
        isPackaged: true,
        resourcesPath: 'C:/xopc/resources',
        exists: (p) => p.endsWith('xopc-sleep-helper.exe'),
      }),
    ).toContain('xopc-sleep-helper.exe');

    expect(
      resolveSleepHelperBinaryPath({
        platform: 'linux',
        isPackaged: true,
        resourcesPath: '/opt/xopc/resources',
        exists: () => true,
      }),
    ).toBeNull();
  });
});

describe('macOS helper install/uninstall scripts', () => {
  it('builds a root-owned LaunchDaemon plist and quoted install/uninstall commands', () => {
    const plist = buildMacosLaunchDaemonPlist();
    expect(plist).toContain('<string>ai.xopc.xopc.sleep-helper</string>');
    expect(plist).toContain(`<string>${MACOS_SLEEP_HELPER_DEST}</string>`);
    expect(plist).toContain('<key>RunAtLoad</key>');

    const install = buildMacosInstallShellScript("/Applications/xopc's.app/Contents/Resources/bin/xopc-sleep-helper");
    expect(install).toContain("'/Applications/xopc'\\''s.app/Contents/Resources/bin/xopc-sleep-helper'");
    expect(install).toContain(`/usr/sbin/chown root:wheel`);
    expect(install).toContain(MACOS_SLEEP_HELPER_PLIST_PATH);
    expect(install).toContain('launchctl bootstrap system');

    const uninstall = buildMacosUninstallShellScript();
    expect(uninstall).toContain('launchctl bootout system/ai.xopc.xopc.sleep-helper');
    expect(uninstall).toContain("grep -q ':1$'");
    expect(uninstall).toContain('/usr/bin/pmset -a disablesleep 0');
    expect(uninstall).toContain('/var/log/xopc-sleep-helper.log');

    const swiftSource = readFileSync(join(process.cwd(), 'electron/native/sleep-helper-macos.swift'), 'utf8');
    expect(swiftSource).toContain('IOPSGetProvidingPowerSourceType(snapshot)?.takeUnretainedValue()');
    expect(swiftSource).not.toContain('IOPSGetProvidingPowerSourceType(snapshot)?.takeRetainedValue()');
    expect(swiftSource).toContain('getpeereid');
  });
});

describe('LidAwakeManager (macOS)', () => {
  it('never prompts for administrator privileges during startup init when helper is missing', async () => {
    const runElevated = vi.fn(async () => {});
    const sendCommand = vi.fn(async () => {
      throw new Error('ENOENT');
    });

    const manager = new LidAwakeManager({
      platform: 'darwin',
      isOnBatteryPower: () => false,
      subscribePowerEvents: () => () => {},
      sendMacosCommand: sendCommand,
      runElevatedMacosScript: runElevated,
      existsSync: () => true,
      startPowerSaveBlocker: vi.fn(() => 10),
      stopPowerSaveBlocker: vi.fn(),
    });

    const state = await manager.init(true);
    expect(runElevated).not.toHaveBeenCalled();
    expect(state).toMatchObject({
      supported: true,
      preferred: true,
      active: false,
      helperInstalled: false,
      reason: 'helper-not-installed',
    });
  });

  it('installs helper once on explicit enable in Settings and reuses it without prompting again', async () => {
    let installed = false;
    let enabled = false;
    const blockerStart = vi.fn(() => 42);
    const blockerStop = vi.fn();
    const runElevated = vi.fn(async () => {
      installed = true;
    });
    const sendCommand = vi.fn(async (cmd: string) => {
      if (!installed) throw new Error('ENOENT');
      if (cmd === 'VERSION') return 'OK VERSION 1';
      if (cmd === 'ENABLE') {
        enabled = true;
        return 'OK ENABLED';
      }
      if (cmd === 'DISABLE') {
        enabled = false;
        return 'OK DISABLED';
      }
      return 'ERR UNKNOWN_COMMAND';
    });

    const manager = new LidAwakeManager({
      platform: 'darwin',
      isPackaged: () => false,
      getAppPath: () => '/workspace',
      existsSync: (p) => p === '/workspace/dist/electron/native/xopc-sleep-helper',
      isOnBatteryPower: () => false,
      subscribePowerEvents: () => () => {},
      startPowerSaveBlocker: blockerStart,
      stopPowerSaveBlocker: blockerStop,
      sendMacosCommand: sendCommand,
      runElevatedMacosScript: runElevated,
      delay: async () => {},
    });

    await manager.init(false);
    expect(runElevated).not.toHaveBeenCalled();

    const firstEnable = await manager.setPreferred(true);
    expect(runElevated).toHaveBeenCalledTimes(1);
    expect(firstEnable.appliedPreferred).toBe(true);
    expect(firstEnable.state).toMatchObject({ active: true, helperInstalled: true, reason: 'active' });
    expect(enabled).toBe(true);
    expect(blockerStart).toHaveBeenCalledTimes(1);

    const disable = await manager.setPreferred(false);
    expect(disable.appliedPreferred).toBe(false);
    expect(disable.state).toMatchObject({ active: false, helperInstalled: true, reason: 'inactive' });
    expect(enabled).toBe(false);
    expect(blockerStop).toHaveBeenCalledWith(42);

    const secondEnable = await manager.setPreferred(true);
    expect(runElevated).toHaveBeenCalledTimes(1);
    expect(secondEnable.state).toMatchObject({ active: true, reason: 'active' });
  });

  it('handles macOS authorization cancellation cleanly without enabling the toggle', async () => {
    const manager = new LidAwakeManager({
      platform: 'darwin',
      isPackaged: () => false,
      getAppPath: () => '/workspace',
      existsSync: (p) => p === '/workspace/dist/electron/native/xopc-sleep-helper',
      isOnBatteryPower: () => false,
      subscribePowerEvents: () => () => {},
      sendMacosCommand: async () => {
        throw new Error('ENOENT');
      },
      runElevatedMacosScript: async () => {
        throw new Error('execution error: User canceled. (-128)');
      },
    });

    const res = await manager.setPreferred(true);
    expect(res.appliedPreferred).toBe(false);
    expect(res.state).toMatchObject({
      preferred: false,
      active: false,
      helperInstalled: false,
      reason: 'auth-cancelled',
    });
  });

  it('pauses on battery and resumes silently on AC power without prompting', async () => {
    let onBattery = true;
    let installed = false;
    let powerHandlers: { onBattery: () => void; onAc: () => void } | null = null;
    const commands: string[] = [];
    const runElevated = vi.fn(async () => {
      installed = true;
    });

    const manager = new LidAwakeManager({
      platform: 'darwin',
      isPackaged: () => false,
      getAppPath: () => '/workspace',
      existsSync: (p) => p === '/workspace/dist/electron/native/xopc-sleep-helper',
      isOnBatteryPower: () => onBattery,
      subscribePowerEvents: (handlers) => {
        powerHandlers = handlers;
        return () => {};
      },
      startPowerSaveBlocker: vi.fn(() => 7),
      stopPowerSaveBlocker: vi.fn(),
      runElevatedMacosScript: runElevated,
      sendMacosCommand: async (cmd) => {
        if (!installed) throw new Error('ENOENT');
        commands.push(cmd);
        if (cmd === 'VERSION') return 'OK VERSION 1';
        if (cmd === 'ENABLE') return onBattery ? 'ERR ON_BATTERY' : 'OK ENABLED';
        if (cmd === 'DISABLE') return 'OK DISABLED';
        return 'ERR UNKNOWN';
      },
      delay: async () => {},
    });

    await manager.init(false);
    const enabledOnBattery = await manager.setPreferred(true);
    expect(runElevated).toHaveBeenCalledTimes(1);
    expect(enabledOnBattery.appliedPreferred).toBe(true);
    expect(enabledOnBattery.state).toMatchObject({
      preferred: true,
      active: false,
      onBattery: true,
      helperInstalled: true,
      reason: 'paused-on-battery',
    });

    onBattery = false;
    powerHandlers!.onAc();
    await new Promise((r) => setTimeout(r, 10));
    expect(manager.getState()).toMatchObject({ active: true, onBattery: false, reason: 'active' });
    expect(runElevated).toHaveBeenCalledTimes(1);

    onBattery = true;
    powerHandlers!.onBattery();
    await new Promise((r) => setTimeout(r, 10));
    expect(manager.getState()).toMatchObject({ active: false, onBattery: true, reason: 'paused-on-battery' });
    expect(commands).toContain('DISABLE');

    await manager.shutdown();
    expect(manager.getState().active).toBe(false);
  });

  it('uninstalls the macOS helper cleanly and resets state', async () => {
    const runElevated = vi.fn(async () => {});
    const sendCommand = vi.fn(async (cmd: string) => (cmd === 'VERSION' ? 'OK VERSION 1' : 'OK DISABLED'));
    const manager = new LidAwakeManager({
      platform: 'darwin',
      isOnBatteryPower: () => false,
      subscribePowerEvents: () => () => {},
      sendMacosCommand: sendCommand,
      runElevatedMacosScript: runElevated,
      startPowerSaveBlocker: vi.fn(() => 1),
      stopPowerSaveBlocker: vi.fn(),
    });

    const result = await manager.uninstallHelper();
    expect(result.ok).toBe(true);
    expect(sendCommand).toHaveBeenCalledWith('DISABLE');
    expect(runElevated).toHaveBeenCalledTimes(1);
    expect(result.state).toMatchObject({ preferred: false, active: false, helperInstalled: false, reason: 'inactive' });
  });

  it('reconciles removed helper on refreshStatus without prompting and preserves auth-cancelled when disabled', async () => {
    let installed = true;
    const runElevated = vi.fn(async () => {});
    const blockerStop = vi.fn();

    const manager = new LidAwakeManager({
      platform: 'darwin',
      isOnBatteryPower: () => false,
      subscribePowerEvents: () => () => {},
      startPowerSaveBlocker: vi.fn(() => 55),
      stopPowerSaveBlocker: blockerStop,
      runElevatedMacosScript: runElevated,
      sendMacosCommand: async (cmd) => {
        if (!installed) throw new Error('ENOENT');
        if (cmd === 'VERSION') return 'OK VERSION 1';
        if (cmd === 'ENABLE') return 'OK ENABLED';
        return 'OK DISABLED';
      },
    });

    await manager.init(true);
    expect(manager.getState()).toMatchObject({ active: true, helperInstalled: true, reason: 'active' });

    installed = false;
    const refreshed = await manager.refreshStatus();
    expect(runElevated).not.toHaveBeenCalled();
    expect(blockerStop).toHaveBeenCalledWith(55);
    expect(refreshed).toMatchObject({
      preferred: true,
      active: false,
      helperInstalled: false,
      reason: 'helper-not-installed',
    });

    // When disabled after auth-cancelled, refreshStatus preserves auth-cancelled feedback.
    const cancelledManager = new LidAwakeManager({
      platform: 'darwin',
      isPackaged: () => false,
      getAppPath: () => '/workspace',
      existsSync: (p) => p === '/workspace/dist/electron/native/xopc-sleep-helper',
      isOnBatteryPower: () => false,
      subscribePowerEvents: () => () => {},
      sendMacosCommand: async () => {
        throw new Error('ENOENT');
      },
      runElevatedMacosScript: async () => {
        throw new Error('User canceled. (-128)');
      },
    });
    await cancelledManager.setPreferred(true);
    expect(cancelledManager.getState().reason).toBe('auth-cancelled');
    const afterRefresh = await cancelledManager.refreshStatus();
    expect(afterRefresh.reason).toBe('auth-cancelled');
  });
});

describe('LidAwakeManager (Windows)', () => {
  it('starts guard process on AC, pauses on battery, and restores cleanly on disable', async () => {
    let onBattery = false;
    let powerHandlers: { onBattery: () => void; onAc: () => void } | null = null;
    const spawned: Array<{ args: string[]; child: ReturnType<typeof createFakeWinGuardChild>; stdinLog: string }> = [];
    const blockerStart = vi.fn(() => 99);
    const blockerStop = vi.fn();

    const manager = new LidAwakeManager({
      platform: 'win32',
      pid: 12345,
      isPackaged: () => true,
      getResourcesPath: () => 'C:\\xopc\\resources',
      getUserDataPath: () => 'C:\\Users\\test\\AppData\\Roaming\\xopc',
      existsSync: (p) => p.endsWith('xopc-sleep-helper.exe'),
      isOnBatteryPower: () => onBattery,
      subscribePowerEvents: (handlers) => {
        powerHandlers = handlers;
        return () => {};
      },
      startPowerSaveBlocker: blockerStart,
      stopPowerSaveBlocker: blockerStop,
      spawnProcess: ((_cmd: string, args: string[]) => {
        const child = createFakeWinGuardChild();
        const entry = { args, child, stdinLog: '' };
        child.stdin.on('data', (chunk) => {
          entry.stdinLog += chunk.toString();
          if (entry.stdinLog.includes('STOP')) {
            child.exitCode = 0;
            child.emit('exit', 0);
          }
        });
        spawned.push(entry);
        queueMicrotask(() => {
          child.stdout.write('READY 381b4222-f694-41f0-9685-ff5bb260df2e 1\r\n');
        });
        return child;
      }) as unknown as typeof import('node:child_process').spawn,
    });

    await manager.init(false);
    const enabled = await manager.setPreferred(true);
    expect(enabled.appliedPreferred).toBe(true);
    expect(enabled.state).toMatchObject({ active: true, onBattery: false, reason: 'active' });
    expect(spawned).toHaveLength(1);
    expect(spawned[0].args).toContain('--guard');
    expect(spawned[0].args).toContain('12345');
    expect(blockerStart).toHaveBeenCalledTimes(1);

    onBattery = true;
    powerHandlers!.onBattery();
    await new Promise((r) => setTimeout(r, 10));
    expect(spawned[0].stdinLog).toContain('STOP');
    expect(blockerStop).toHaveBeenCalledWith(99);
    expect(manager.getState()).toMatchObject({ preferred: true, active: false, reason: 'paused-on-battery' });

    await manager.setPreferred(false);
    expect(manager.getState()).toMatchObject({ preferred: false, active: false, reason: 'inactive' });
  });

  it('restores stale backup on Windows startup when preference is disabled', async () => {
    const execFile = vi.fn(async () => ({ stdout: 'OK RESTORED\n', stderr: '' }));
    const manager = new LidAwakeManager({
      platform: 'win32',
      isPackaged: () => true,
      getResourcesPath: () => 'C:\\xopc\\resources',
      getUserDataPath: () => 'C:\\Users\\test\\AppData\\Roaming\\xopc',
      existsSync: (p) => p.endsWith('lid-awake-backup.json') || p.endsWith('xopc-sleep-helper.exe'),
      isOnBatteryPower: () => false,
      subscribePowerEvents: () => () => {},
      execFile,
    });

    await manager.init(false);
    expect(execFile).toHaveBeenCalledTimes(1);
    expect(execFile.mock.calls[0][1]).toEqual(expect.arrayContaining(['--restore', '--backup-file']));
  });

  it('reports access-denied when Windows Group Policy blocks modifying AC lid action', async () => {
    const manager = new LidAwakeManager({
      platform: 'win32',
      isPackaged: () => true,
      getResourcesPath: () => 'C:\\xopc\\resources',
      getUserDataPath: () => 'C:\\Users\\test\\AppData\\Roaming\\xopc',
      existsSync: (p) => p.endsWith('xopc-sleep-helper.exe'),
      isOnBatteryPower: () => false,
      subscribePowerEvents: () => () => {},
      spawnProcess: (() => {
        const child = createFakeWinGuardChild();
        queueMicrotask(() => {
          child.stderr.write('ERR ACCESS_DENIED\r\n');
          child.exitCode = 5;
          child.emit('exit', 5);
        });
        return child;
      }) as unknown as typeof import('node:child_process').spawn,
    });

    const res = await manager.setPreferred(true);
    expect(res.appliedPreferred).toBe(false);
    expect(res.state).toMatchObject({ preferred: false, active: false, reason: 'access-denied' });
  });

  it('keeps sleep-helper-windows.cs compatible with build-sleep-helper.ps1', () => {
    const cs = readFileSync(join(process.cwd(), 'electron/native/sleep-helper-windows.cs'), 'utf8');
    expect(cs).toContain('internal static class SleepHelper');
    expect(cs).toContain('powrprof.dll');
    expect(cs).toContain('PowerReadACValueIndex');
    expect(cs).toContain('PowerWriteACValueIndex');
    expect(cs).toContain('PowerSetActiveScheme');
    expect(cs).toContain('4f971e89-eebd-4455-a8de-9e59040e7347');
    expect(cs).toContain('5ca83367-6e45-459f-a27b-476b1d01c936');
  });
});

describe('LidAwakeManager (Linux)', () => {
  it('reports unsupported cleanly', async () => {
    const manager = new LidAwakeManager({ platform: 'linux' });
    const state = await manager.init(true);
    expect(state).toMatchObject({ supported: false, active: false, reason: 'unsupported' });
  });
});
