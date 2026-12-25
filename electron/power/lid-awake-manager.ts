import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createConnection } from 'node:net';
import { join } from 'node:path';
import { promisify } from 'node:util';

import { app, powerMonitor, powerSaveBlocker } from 'electron';

import type { LidAwakeState, LidAwakeStatusReason } from '../ipc/system-settings-types.js';

const execFileAsync = promisify(execFile);

export const MACOS_SLEEP_HELPER_VERSION = '1';
export const MACOS_SLEEP_HELPER_LABEL = 'ai.xopc.xopc.sleep-helper';
export const MACOS_SLEEP_HELPER_DIR = '/Library/Application Support/xopc';
export const MACOS_SLEEP_HELPER_DEST = `${MACOS_SLEEP_HELPER_DIR}/xopc-sleep-helper`;
export const MACOS_SLEEP_HELPER_PLIST_PATH = `/Library/LaunchDaemons/${MACOS_SLEEP_HELPER_LABEL}.plist`;
export const MACOS_SLEEP_HELPER_SOCKET_PATH = '/var/run/ai.xopc.sleep-helper.sock';
export const MACOS_SLEEP_HELPER_LEASE_PATH = '/var/run/ai.xopc.sleep-helper.lease';
export const MACOS_SLEEP_HELPER_LOG_PATH = '/var/log/xopc-sleep-helper.log';

const HELPER_SOCKET_TIMEOUT_MS = 3_000;
const HELPER_BOOT_POLL_ATTEMPTS = 15;
const HELPER_BOOT_POLL_INTERVAL_MS = 200;
const WINDOWS_GUARD_READY_TIMEOUT_MS = 5_000;
const WINDOWS_GUARD_STOP_TIMEOUT_MS = 3_000;
const WINDOWS_BACKUP_FILENAME = 'lid-awake-backup.json';

export interface LidAwakeDeps {
  platform?: NodeJS.Platform;
  pid?: number;
  isPackaged?: () => boolean;
  getResourcesPath?: () => string;
  getAppPath?: () => string;
  getUserDataPath?: () => string;
  existsSync?: (path: string) => boolean;
  isOnBatteryPower?: () => boolean;
  subscribePowerEvents?: (handlers: { onBattery: () => void; onAc: () => void }) => () => void;
  startPowerSaveBlocker?: () => number;
  stopPowerSaveBlocker?: (id: number) => void;
  sendMacosCommand?: (command: string) => Promise<string>;
  runElevatedMacosScript?: (shellScript: string) => Promise<void>;
  spawnProcess?: typeof spawn;
  execFile?: (file: string, args: string[], options?: { windowsHide?: boolean; timeout?: number }) => Promise<{ stdout: string; stderr: string }>;
  delay?: (ms: number) => Promise<void>;
  onStateChanged?: (state: LidAwakeState) => void;
}

export function resolveSleepHelperBinaryPath(options?: {
  platform?: NodeJS.Platform;
  isPackaged?: boolean;
  resourcesPath?: string;
  appPath?: string;
  exists?: (path: string) => boolean;
}): string | null {
  const platform = options?.platform ?? process.platform;
  if (platform !== 'darwin' && platform !== 'win32') return null;

  const isPackaged = options?.isPackaged ?? Boolean(app?.isPackaged);
  const resourcesPath = options?.resourcesPath ?? (process.resourcesPath ?? '');
  const appPath = options?.appPath ?? (typeof app?.getAppPath === 'function' ? app.getAppPath() : process.cwd());
  const exists = options?.exists ?? existsSync;
  const binaryName = platform === 'win32' ? 'xopc-sleep-helper.exe' : 'xopc-sleep-helper';

  const candidates = isPackaged
    ? [join(resourcesPath, 'bin', binaryName)]
    : [
        join(appPath, 'dist', 'electron', 'native', binaryName),
        join(process.cwd(), 'dist', 'electron', 'native', binaryName),
      ];

  for (const candidate of candidates) {
    if (exists(candidate)) return candidate;
  }
  return null;
}

export function buildMacosLaunchDaemonPlist(binaryPath = MACOS_SLEEP_HELPER_DEST): string {
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    '<dict>',
    '  <key>Label</key>',
    `  <string>${MACOS_SLEEP_HELPER_LABEL}</string>`,
    '  <key>ProgramArguments</key>',
    '  <array>',
    `    <string>${binaryPath}</string>`,
    '  </array>',
    '  <key>RunAtLoad</key>',
    '  <true/>',
    '  <key>KeepAlive</key>',
    '  <true/>',
    '  <key>StandardErrorPath</key>',
    '  <string>/var/log/xopc-sleep-helper.log</string>',
    '</dict>',
    '</plist>',
    '',
  ].join('\n');
}

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

function escapeAppleScriptString(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

export function buildMacosInstallShellScript(bundledHelperPath: string): string {
  const plistBase64 = Buffer.from(buildMacosLaunchDaemonPlist(), 'utf8').toString('base64');
  return [
    `/bin/mkdir -p ${shellQuote(MACOS_SLEEP_HELPER_DIR)}`,
    `/bin/cp ${shellQuote(bundledHelperPath)} ${shellQuote(MACOS_SLEEP_HELPER_DEST)}`,
    `/usr/sbin/chown root:wheel ${shellQuote(MACOS_SLEEP_HELPER_DIR)} ${shellQuote(MACOS_SLEEP_HELPER_DEST)}`,
    `/bin/chmod 755 ${shellQuote(MACOS_SLEEP_HELPER_DIR)} ${shellQuote(MACOS_SLEEP_HELPER_DEST)}`,
    `/usr/bin/printf '%s' ${shellQuote(plistBase64)} | /usr/bin/base64 -D > ${shellQuote(MACOS_SLEEP_HELPER_PLIST_PATH)}`,
    `/usr/sbin/chown root:wheel ${shellQuote(MACOS_SLEEP_HELPER_PLIST_PATH)}`,
    `/bin/chmod 644 ${shellQuote(MACOS_SLEEP_HELPER_PLIST_PATH)}`,
    `(/bin/launchctl bootout system/${MACOS_SLEEP_HELPER_LABEL} >/dev/null 2>&1 || true)`,
    `/bin/launchctl bootstrap system ${shellQuote(MACOS_SLEEP_HELPER_PLIST_PATH)}`,
  ].join(' && ');
}

export function buildMacosUninstallShellScript(): string {
  const lease = shellQuote(MACOS_SLEEP_HELPER_LEASE_PATH);
  return [
    `(/bin/launchctl bootout system/${MACOS_SLEEP_HELPER_LABEL} >/dev/null 2>&1 || true)`,
    `(if [ -f ${lease} ] && ! /usr/bin/grep -q ':1$' ${lease}; then /usr/bin/pmset -a disablesleep 0 >/dev/null 2>&1 || true; fi)`,
    `/bin/rm -f ${shellQuote(MACOS_SLEEP_HELPER_PLIST_PATH)} ${shellQuote(MACOS_SLEEP_HELPER_DEST)} ${shellQuote(MACOS_SLEEP_HELPER_SOCKET_PATH)} ${lease} ${shellQuote(MACOS_SLEEP_HELPER_LOG_PATH)}`,
    `(/bin/rmdir ${shellQuote(MACOS_SLEEP_HELPER_DIR)} >/dev/null 2>&1 || true)`,
  ].join(' && ');
}

function isMacosAuthCancelledError(error: unknown): boolean {
  const message =
    error instanceof Error
      ? `${error.message} ${String((error as { stderr?: unknown }).stderr ?? '')}`
      : String(error ?? '');
  return (
    message.includes('-128') ||
    /user cancel(?:ed|led)/i.test(message) ||
    /cancelled by user/i.test(message)
  );
}

function defaultSendMacosCommand(command: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = createConnection(MACOS_SLEEP_HELPER_SOCKET_PATH);
    let settled = false;
    let buffer = '';

    const finish = (err?: Error, reply?: string) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      if (err) reject(err);
      else resolve((reply ?? '').trim());
    };

    const timer = setTimeout(() => {
      finish(new Error('Sleep helper socket timeout'));
    }, HELPER_SOCKET_TIMEOUT_MS);

    socket.once('error', (err) => finish(err));
    socket.once('connect', () => {
      socket.write(`${command}\n`);
    });
    socket.on('data', (chunk) => {
      buffer += chunk.toString('utf8');
      const nl = buffer.indexOf('\n');
      if (nl >= 0) {
        finish(undefined, buffer.slice(0, nl));
      }
    });
    socket.once('end', () => {
      finish(undefined, buffer);
    });
  });
}

async function defaultRunElevatedMacosScript(shellScript: string): Promise<void> {
  const appleScript = `do shell script "${escapeAppleScriptString(shellScript)}" with administrator privileges`;
  await execFileAsync('/usr/bin/osascript', ['-e', appleScript], { timeout: 120_000 });
}

function defaultDelay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function safeIsOnBatteryPower(): boolean {
  try {
    return typeof powerMonitor.isOnBatteryPower === 'function' ? powerMonitor.isOnBatteryPower() : false;
  } catch {
    return false;
  }
}

function defaultSubscribePowerEvents(handlers: { onBattery: () => void; onAc: () => void }): () => void {
  try {
    if (typeof powerMonitor?.on !== 'function' || typeof powerMonitor?.removeListener !== 'function') {
      return () => {};
    }
    powerMonitor.on('on-battery', handlers.onBattery);
    powerMonitor.on('on-ac', handlers.onAc);
    return () => {
      try {
        powerMonitor.removeListener('on-battery', handlers.onBattery);
        powerMonitor.removeListener('on-ac', handlers.onAc);
      } catch {
        /* ignore */
      }
    };
  } catch {
    return () => {};
  }
}

export class LidAwakeManager {
  private readonly platform: NodeJS.Platform;
  private readonly pid: number;
  private readonly isPackagedFn: () => boolean;
  private readonly getResourcesPathFn: () => string;
  private readonly getAppPathFn: () => string;
  private readonly getUserDataPathFn: () => string;
  private readonly existsFn: (path: string) => boolean;
  private readonly isOnBatteryFn: () => boolean;
  private readonly subscribePowerEventsFn: (handlers: { onBattery: () => void; onAc: () => void }) => () => void;
  private readonly startBlockerFn: () => number;
  private readonly stopBlockerFn: (id: number) => void;
  private readonly sendMacosCommandFn: (command: string) => Promise<string>;
  private readonly runElevatedMacosScriptFn: (shellScript: string) => Promise<void>;
  private readonly spawnFn: typeof spawn;
  private readonly execFileFn: (
    file: string,
    args: string[],
    options?: { windowsHide?: boolean; timeout?: number },
  ) => Promise<{ stdout: string; stderr: string }>;
  private readonly delayFn: (ms: number) => Promise<void>;
  private readonly onStateChanged?: (state: LidAwakeState) => void;

  private state: LidAwakeState;
  private powerBlockerId: number | null = null;
  private unsubscribePower: (() => void) | null = null;
  private winGuardProcess: ChildProcess | null = null;
  private winGuardStopping = false;
  private initialized = false;
  private opChain: Promise<unknown> = Promise.resolve();

  constructor(deps: LidAwakeDeps = {}) {
    this.platform = deps.platform ?? process.platform;
    this.pid = deps.pid ?? process.pid;
    this.isPackagedFn = deps.isPackaged ?? (() => Boolean(app?.isPackaged));
    this.getResourcesPathFn = deps.getResourcesPath ?? (() => process.resourcesPath ?? '');
    this.getAppPathFn = deps.getAppPath ?? (() => (typeof app?.getAppPath === 'function' ? app.getAppPath() : process.cwd()));
    this.getUserDataPathFn = deps.getUserDataPath ?? (() => app.getPath('userData'));
    this.existsFn = deps.existsSync ?? existsSync;
    this.isOnBatteryFn = deps.isOnBatteryPower ?? safeIsOnBatteryPower;
    this.subscribePowerEventsFn = deps.subscribePowerEvents ?? defaultSubscribePowerEvents;
    this.startBlockerFn = deps.startPowerSaveBlocker ?? (() => powerSaveBlocker.start('prevent-app-suspension'));
    this.stopBlockerFn = deps.stopPowerSaveBlocker ?? ((id) => powerSaveBlocker.stop(id));
    this.sendMacosCommandFn = deps.sendMacosCommand ?? defaultSendMacosCommand;
    this.runElevatedMacosScriptFn = deps.runElevatedMacosScript ?? defaultRunElevatedMacosScript;
    this.spawnFn = deps.spawnProcess ?? spawn;
    this.execFileFn =
      deps.execFile ??
      (async (file, args, options) => {
        const res = await execFileAsync(file, args, options);
        return { stdout: String(res.stdout ?? ''), stderr: String(res.stderr ?? '') };
      });
    this.delayFn = deps.delay ?? defaultDelay;
    this.onStateChanged = deps.onStateChanged;

    const sleepHelperDisabled =
      process.env['XOPC_ELECTRON_DISABLE_SLEEP_HELPER'] === '1'
      || (process.env['XOPC_ENV'] === 'dev' && process.env['XOPC_DEV_ENABLE_SLEEP_HELPER'] !== '1');
    const supported = !sleepHelperDisabled && (this.platform === 'darwin' || this.platform === 'win32');
    this.state = {
      supported,
      preferred: false,
      active: false,
      onBattery: supported ? this.isOnBatteryFn() : false,
      helperInstalled: this.platform === 'win32',
      reason: supported ? 'inactive' : 'unsupported',
    };
  }

  getState(): LidAwakeState {
    return { ...this.state };
  }

  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const next = this.opChain.then(task, task);
    this.opChain = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  private updateState(patch: Partial<LidAwakeState>): void {
    const prev = this.state;
    const next: LidAwakeState = {
      ...prev,
      ...patch,
    };
    if (!patch.errorMessage && patch.reason !== 'error') {
      delete next.errorMessage;
    }
    this.state = next;
    const changed =
      prev.supported !== next.supported ||
      prev.preferred !== next.preferred ||
      prev.active !== next.active ||
      prev.onBattery !== next.onBattery ||
      prev.helperInstalled !== next.helperInstalled ||
      prev.reason !== next.reason ||
      prev.errorMessage !== next.errorMessage;
    if (changed) {
      this.onStateChanged?.({ ...next });
    }
  }

  private ensurePowerBlocker(): void {
    if (this.powerBlockerId == null) {
      this.powerBlockerId = this.startBlockerFn();
    }
  }

  private releasePowerBlocker(): void {
    if (this.powerBlockerId != null) {
      this.stopBlockerFn(this.powerBlockerId);
      this.powerBlockerId = null;
    }
  }

  private resolveHelperPath(): string | null {
    return resolveSleepHelperBinaryPath({
      platform: this.platform,
      isPackaged: this.isPackagedFn(),
      resourcesPath: this.getResourcesPathFn(),
      appPath: this.getAppPathFn(),
      exists: this.existsFn,
    });
  }

  private windowsBackupFilePath(): string {
    return join(this.getUserDataPathFn(), WINDOWS_BACKUP_FILENAME);
  }

  private async probeMacosHelperVersion(): Promise<string | null> {
    try {
      const reply = await this.sendMacosCommandFn('VERSION');
      const match = /^OK VERSION\s+(\S+)$/.exec(reply);
      return match ? match[1] : null;
    } catch {
      return null;
    }
  }

  private async waitForMacosHelperReady(): Promise<boolean> {
    for (let i = 0; i < HELPER_BOOT_POLL_ATTEMPTS; i += 1) {
      const version = await this.probeMacosHelperVersion();
      if (version === MACOS_SLEEP_HELPER_VERSION) return true;
      await this.delayFn(HELPER_BOOT_POLL_INTERVAL_MS);
    }
    return false;
  }

  /**
   * Startup initialization: NEVER prompts for macOS administrator privileges.
   */
  async init(preferred: boolean): Promise<LidAwakeState> {
    return this.enqueue(async () => {
      if (!this.state.supported) {
        return this.getState();
      }
      if (!this.initialized) {
        this.initialized = true;
        this.unsubscribePower = this.subscribePowerEventsFn({
          onBattery: () => {
            void this.handlePowerSourceChanged(true);
          },
          onAc: () => {
            void this.handlePowerSourceChanged(false);
          },
        });
      }

      await this.syncLocked(preferred, { allowInteractiveInstall: false });
      return this.getState();
    });
  }

  /**
   * Explicit user toggle from Settings / Preferences.
   * On macOS, prompts for one-time administrator authorization ONLY here when enabling
   * and the root helper is not yet installed (or needs an upgrade).
   */
  async setPreferred(
    enabled: boolean,
    options?: { allowInteractiveInstall?: boolean },
  ): Promise<{ appliedPreferred: boolean; state: LidAwakeState }> {
    return this.enqueue(async () => {
      if (!this.state.supported) {
        return { appliedPreferred: false, state: this.getState() };
      }
      const allowInteractiveInstall = options?.allowInteractiveInstall ?? true;
      await this.syncLocked(enabled, { allowInteractiveInstall });
      return { appliedPreferred: this.state.preferred, state: this.getState() };
    });
  }

  /**
   * Refresh live helper / battery status without prompting for privileges.
   */
  async refreshStatus(): Promise<LidAwakeState> {
    return this.enqueue(async () => {
      if (!this.state.supported) return this.getState();
      const onBattery = this.isOnBatteryFn();
      if (this.state.preferred) {
        await this.syncLocked(true, { allowInteractiveInstall: false, onBatteryOverride: onBattery });
        return this.getState();
      }
      if (this.platform === 'darwin') {
        const version = await this.probeMacosHelperVersion();
        const helperInstalled = version === MACOS_SLEEP_HELPER_VERSION;
        this.updateState({ onBattery, helperInstalled });
      } else {
        this.updateState({ onBattery });
      }
      return this.getState();
    });
  }

  /**
   * macOS-only: remove the installed LaunchDaemon helper cleanly (requires one admin prompt).
   */
  async uninstallHelper(): Promise<{ ok: true; state: LidAwakeState } | { ok: false; error: string; state: LidAwakeState }> {
    return this.enqueue(async () => {
      if (this.platform !== 'darwin') {
        return { ok: false, error: 'PLATFORM_UNSUPPORTED', state: this.getState() };
      }

      await this.deactivateMacosQuietly();
      this.releasePowerBlocker();

      try {
        await this.runElevatedMacosScriptFn(buildMacosUninstallShellScript());
      } catch (error) {
        const cancelled = isMacosAuthCancelledError(error);
        const reason: LidAwakeStatusReason = cancelled ? 'auth-cancelled' : 'error';
        const errorMessage = cancelled ? undefined : error instanceof Error ? error.message : String(error);
        this.updateState({
          preferred: false,
          active: false,
          reason,
          ...(errorMessage ? { errorMessage } : {}),
        });
        return {
          ok: false,
          error: cancelled ? 'AUTH_CANCELLED' : (errorMessage ?? 'UNINSTALL_HELPER_FAILED'),
          state: this.getState(),
        };
      }

      this.updateState({
        preferred: false,
        active: false,
        helperInstalled: false,
        reason: 'inactive',
      });
      return { ok: true, state: this.getState() };
    });
  }

  /**
   * Called on app quit / uninstall shutdown: releases any active lid-sleep override
   * and stops the dedicated powerSaveBlocker without prompting for privileges.
   */
  async shutdown(): Promise<void> {
    return this.enqueue(async () => {
      if (this.unsubscribePower) {
        this.unsubscribePower();
        this.unsubscribePower = null;
      }
      this.initialized = false;
      this.releasePowerBlocker();

      if (this.platform === 'darwin') {
        if (this.state.active || this.state.preferred || this.state.helperInstalled) {
          await this.deactivateMacosQuietly();
        }
      } else if (this.platform === 'win32') {
        await this.stopWindowsGuard();
      }

      this.updateState({
        active: false,
        reason: this.state.supported ? 'inactive' : 'unsupported',
      });
    });
  }

  private async handlePowerSourceChanged(onBattery: boolean): Promise<void> {
    await this.enqueue(async () => {
      if (!this.state.supported) return;
      this.updateState({ onBattery });
      if (!this.state.preferred) return;
      // Power transitions must never trigger an interactive admin dialog.
      await this.syncLocked(true, { allowInteractiveInstall: false, onBatteryOverride: onBattery });
    });
  }

  private async syncLocked(
    preferred: boolean,
    options: { allowInteractiveInstall: boolean; onBatteryOverride?: boolean },
  ): Promise<void> {
    const onBattery = options.onBatteryOverride ?? this.isOnBatteryFn();

    if (this.platform === 'darwin') {
      await this.syncMacosLocked(preferred, onBattery, options.allowInteractiveInstall);
      return;
    }
    if (this.platform === 'win32') {
      await this.syncWindowsLocked(preferred, onBattery);
      return;
    }
    this.updateState({
      supported: false,
      preferred: false,
      active: false,
      onBattery: false,
      helperInstalled: false,
      reason: 'unsupported',
    });
  }

  private async deactivateMacosQuietly(): Promise<void> {
    try {
      await this.sendMacosCommandFn('DISABLE');
    } catch {
      /* Helper may not be installed or already stopped. */
    }
  }

  private async syncMacosLocked(
    preferred: boolean,
    onBattery: boolean,
    allowInteractiveInstall: boolean,
  ): Promise<void> {
    let version = await this.probeMacosHelperVersion();
    let helperInstalled = version === MACOS_SLEEP_HELPER_VERSION;

    if (!preferred) {
      this.releasePowerBlocker();
      if (helperInstalled) {
        await this.deactivateMacosQuietly();
      }
      this.updateState({
        preferred: false,
        active: false,
        onBattery,
        helperInstalled,
        reason: 'inactive',
      });
      return;
    }

    if (!helperInstalled) {
      if (!allowInteractiveInstall) {
        this.releasePowerBlocker();
        this.updateState({
          preferred: true,
          active: false,
          onBattery,
          helperInstalled: false,
          reason: 'helper-not-installed',
        });
        return;
      }

      const bundledPath = this.resolveHelperPath();
      if (!bundledPath) {
        this.releasePowerBlocker();
        this.updateState({
          preferred: false,
          active: false,
          onBattery,
          helperInstalled: false,
          reason: 'helper-missing',
        });
        return;
      }

      try {
        await this.runElevatedMacosScriptFn(buildMacosInstallShellScript(bundledPath));
      } catch (error) {
        this.releasePowerBlocker();
        const cancelled = isMacosAuthCancelledError(error);
        this.updateState({
          preferred: false,
          active: false,
          onBattery,
          helperInstalled: false,
          reason: cancelled ? 'auth-cancelled' : 'error',
          ...(cancelled ? {} : { errorMessage: error instanceof Error ? error.message : String(error) }),
        });
        return;
      }

      const ready = await this.waitForMacosHelperReady();
      if (!ready) {
        this.releasePowerBlocker();
        this.updateState({
          preferred: false,
          active: false,
          onBattery,
          helperInstalled: false,
          reason: 'error',
          errorMessage: 'Sleep helper daemon did not respond after installation',
        });
        return;
      }
      version = MACOS_SLEEP_HELPER_VERSION;
      helperInstalled = true;
    }

    if (onBattery) {
      this.releasePowerBlocker();
      await this.deactivateMacosQuietly();
      this.updateState({
        preferred: true,
        active: false,
        onBattery: true,
        helperInstalled: true,
        reason: 'paused-on-battery',
      });
      return;
    }

    try {
      const reply = await this.sendMacosCommandFn('ENABLE');
      if (reply === 'OK ENABLED') {
        this.ensurePowerBlocker();
        this.updateState({
          preferred: true,
          active: true,
          onBattery: false,
          helperInstalled: true,
          reason: 'active',
        });
        return;
      }
      if (reply === 'ERR ON_BATTERY') {
        this.releasePowerBlocker();
        this.updateState({
          preferred: true,
          active: false,
          onBattery: true,
          helperInstalled: true,
          reason: 'paused-on-battery',
        });
        return;
      }
      this.releasePowerBlocker();
      this.updateState({
        preferred: true,
        active: false,
        onBattery,
        helperInstalled: version === MACOS_SLEEP_HELPER_VERSION,
        reason: 'error',
        errorMessage: reply || 'Unexpected sleep helper response',
      });
    } catch (error) {
      this.releasePowerBlocker();
      this.updateState({
        preferred: true,
        active: false,
        onBattery,
        helperInstalled: false,
        reason: 'error',
        errorMessage: error instanceof Error ? error.message : String(error),
      });
    }
  }

  private async restoreStaleWindowsBackup(): Promise<void> {
    const backupPath = this.windowsBackupFilePath();
    if (!this.existsFn(backupPath)) return;
    const helperPath = this.resolveHelperPath();
    if (!helperPath) return;
    try {
      await this.execFileFn(helperPath, ['--restore', '--backup-file', backupPath], {
        windowsHide: true,
        timeout: 5_000,
      });
    } catch {
      /* Best-effort stale backup restore on startup. */
    }
  }

  private async stopWindowsGuard(): Promise<void> {
    const child = this.winGuardProcess;
    if (!child) {
      await this.restoreStaleWindowsBackup();
      return;
    }
    this.winGuardStopping = true;
    this.winGuardProcess = null;

    const exited = await new Promise<boolean>((resolve) => {
      let settled = false;
      const done = (ok: boolean) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(ok);
      };
      const timer = setTimeout(() => done(false), WINDOWS_GUARD_STOP_TIMEOUT_MS);
      child.once('exit', () => done(true));
      child.once('error', () => done(false));
      try {
        if (child.stdin && !child.stdin.destroyed) {
          child.stdin.write('STOP\n');
          child.stdin.end();
        }
      } catch {
        /* ignore write failure if child already exited */
      }
    });

    if (!exited) {
      try {
        child.kill();
      } catch {
        /* ignore */
      }
      await this.restoreStaleWindowsBackup();
    }
    this.winGuardStopping = false;
  }

  private async startWindowsGuard(helperPath: string): Promise<{ ok: true } | { ok: false; reason: LidAwakeStatusReason; errorMessage?: string }> {
    if (this.winGuardProcess && this.winGuardProcess.exitCode == null && !this.winGuardProcess.killed) {
      return { ok: true };
    }

    const backupPath = this.windowsBackupFilePath();
    const child = this.spawnFn(
      helperPath,
      ['--guard', '--parent-pid', String(this.pid), '--backup-file', backupPath],
      { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] },
    );

    const outcome = await new Promise<{ ok: true } | { ok: false; reason: LidAwakeStatusReason; errorMessage?: string }>((resolve) => {
      let settled = false;
      let stdoutBuf = '';
      let stderrBuf = '';

      const finish = (res: { ok: true } | { ok: false; reason: LidAwakeStatusReason; errorMessage?: string }) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(res);
      };

      const timer = setTimeout(() => {
        try {
          child.kill();
        } catch {
          /* ignore */
        }
        finish({ ok: false, reason: 'error', errorMessage: 'Windows sleep helper timed out' });
      }, WINDOWS_GUARD_READY_TIMEOUT_MS);

      child.stdout?.on('data', (chunk: Buffer | string) => {
        stdoutBuf += chunk.toString();
        if (stdoutBuf.split(/\r?\n/).some((line) => line.trim().startsWith('READY '))) {
          finish({ ok: true });
        }
      });

      child.stderr?.on('data', (chunk: Buffer | string) => {
        stderrBuf += chunk.toString();
      });

      child.once('error', (err) => {
        finish({ ok: false, reason: 'error', errorMessage: err.message });
      });

      child.once('exit', (code) => {
        if (settled) return;
        const combined = stderrBuf.trim();
        if (code === 5 || combined.includes('ACCESS_DENIED')) {
          finish({ ok: false, reason: 'access-denied' });
          return;
        }
        finish({
          ok: false,
          reason: 'error',
          errorMessage: combined || `Windows sleep helper exited with code ${String(code ?? -1)}`,
        });
      });
    });

    if (!outcome.ok) {
      return outcome;
    }

    this.winGuardProcess = child;
    child.once('exit', () => {
      if (this.winGuardProcess === child) {
        this.winGuardProcess = null;
      }
      if (!this.winGuardStopping && this.state.active) {
        this.releasePowerBlocker();
        this.updateState({
          active: false,
          reason: 'error',
          errorMessage: 'Windows sleep helper exited unexpectedly',
        });
      }
    });

    return { ok: true };
  }

  private async syncWindowsLocked(preferred: boolean, onBattery: boolean): Promise<void> {
    if (!preferred) {
      this.releasePowerBlocker();
      await this.stopWindowsGuard();
      this.updateState({
        preferred: false,
        active: false,
        onBattery,
        helperInstalled: true,
        reason: 'inactive',
      });
      return;
    }

    const helperPath = this.resolveHelperPath();
    if (!helperPath) {
      this.releasePowerBlocker();
      this.updateState({
        preferred: false,
        active: false,
        onBattery,
        helperInstalled: false,
        reason: 'helper-missing',
      });
      return;
    }

    if (onBattery) {
      this.releasePowerBlocker();
      await this.stopWindowsGuard();
      this.updateState({
        preferred: true,
        active: false,
        onBattery: true,
        helperInstalled: true,
        reason: 'paused-on-battery',
      });
      return;
    }

    const started = await this.startWindowsGuard(helperPath);
    if (!started.ok) {
      this.releasePowerBlocker();
      const keepPreferred = started.reason !== 'access-denied' && started.reason !== 'helper-missing';
      this.updateState({
        preferred: keepPreferred,
        active: false,
        onBattery: false,
        helperInstalled: started.reason !== 'helper-missing',
        reason: started.reason,
        ...(started.errorMessage ? { errorMessage: started.errorMessage } : {}),
      });
      return;
    }

    this.ensurePowerBlocker();
    this.updateState({
      preferred: true,
      active: true,
      onBattery: false,
      helperInstalled: true,
      reason: 'active',
    });
  }
}
