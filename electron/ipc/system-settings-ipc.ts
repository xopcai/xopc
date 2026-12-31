/**
 * Electron shell: login item, power save blocker, notification preferences (userData),
 * and OS-specific privacy / settings helpers (TCC on macOS, getMediaAccessStatus on win32/darwin,
 * deep links on Windows, GNOME on Linux with documentation fallback).
 */

import { execFile } from 'node:child_process';
import { constants as fsConstants, access, readFile, writeFile } from 'node:fs/promises';
import { promisify } from 'node:util';
import { join } from 'node:path';

import { BrowserWindow, type IpcMain, type IpcMainInvokeEvent, app, desktopCapturer, Notification, powerSaveBlocker, shell, systemPreferences } from 'electron';
import {
  NotificationTargetSchema,
  notificationTargetRoute,
  type NotificationTarget,
} from '@xopcai/gateway-contract';

import type { GuidedPrivacyPane, PrivacyPaneKind, ShellPermissionSnapshot, SystemSettingsBehavior, TccTriState, PermissionRequestResult } from './system-settings-types.js';
import { rawMediaAccessStatus, tccToTriState } from './shell-permission-gates.js';
import { isPrivacyPaneKind, openMacosPrivacyPane, openWinPrivacyPane } from './privacy-deep-links.js';
import { assertTrustedRenderer } from './trusted-renderer.js';
import { hasSystemTray } from '../tray.js';
import { normalizeElectronUiLanguage, type ElectronUiLanguage } from '../i18n.js';
import { normalizeShellColorScheme, type ShellColorScheme } from '../generated/shell-tokens.js';
import { productNotificationActivationRoute, productNotificationToastXml } from '../product-notification-activation.js';
import {
  type DesktopPowerPatchOutcome,
  type DesktopPowerPatchPayload,
  type DesktopPowerReportPayload,
} from '../power/desktop-power-bridge.js';
import { LidAwakeManager } from '../power/lid-awake-manager.js';

const execFileAsync = promisify(execFile);

const PREFS_NAME = 'electron-shell-prefs.json';
const MICROPHONE_PERMISSION_PROMPT_TIMEOUT_MS = 15_000;

const LINUX_HELP_URL = 'https://xopcai.github.io/xopc/';

type ElectronShellPreferences = {
  runInBackground: boolean;
  keepAwakePreferred: boolean;
  keepAwakeWhenLidClosedPreferred: boolean;
  notifyEnabled: boolean;
  notifySoundEnabled: boolean;
  language?: ElectronUiLanguage;
  themePreference?: ElectronThemePreference;
  colorScheme?: ShellColorScheme;
  /** Best-effort macOS UNUserNotificationCenter status after probe / request. */
  notificationAuthStatus?: TccTriState;
};

export type ElectronThemePreference = 'light' | 'dark' | 'system';
export type ElectronColorScheme = ShellColorScheme;

type EndpointNotificationInput = { title: string; body: string };
type ProductNotificationInput = EndpointNotificationInput & { id: string; target: NotificationTarget; allowWhenFocused?: boolean };

const defaultPrefs: ElectronShellPreferences = {
  runInBackground: process.platform === 'darwin',
  keepAwakePreferred: false,
  keepAwakeWhenLidClosedPreferred: false,
  notifyEnabled: true,
  notifySoundEnabled: true,
};

let prefs: ElectronShellPreferences = { ...defaultPrefs };
let prefsPath: string | null = null;
let powerBlockerId: number | null = null;
let loaded = false;
let lidAwakeManager: LidAwakeManager | null = null;
const desktopPowerListeners = new Set<() => void>();
const activeProductNotifications = new Set<Notification>();

function notifyDesktopPowerListeners(): void {
  for (const listener of desktopPowerListeners) {
    try {
      listener();
    } catch {
      /* ignore listener errors */
    }
  }
}

export function onDesktopPowerStateChanged(listener: () => void): () => void {
  desktopPowerListeners.add(listener);
  return () => desktopPowerListeners.delete(listener);
}

export function getDesktopPowerReport(): DesktopPowerReportPayload {
  return {
    platform: process.platform as 'darwin' | 'win32' | 'linux',
    keepAwakeEnabled: powerBlockerId != null,
    keepAwakePreferred: prefs.keepAwakePreferred,
    lidAwake: getLidAwakeManager().getState(),
  };
}

/**
 * Applies an Agent-initiated power preference patch strictly without interactive
 * administrator authorization prompts (`allowInteractiveInstall: false`).
 */
export async function applyAgentDesktopPowerPatch(
  patch: DesktopPowerPatchPayload,
): Promise<DesktopPowerPatchOutcome> {
  // Validate lid-awake preconditions BEFORE mutating any preference so a rejected
  // patch never leaves a partial state change on disk.
  if (typeof patch.keepAwakeWhenLidClosedPreferred === 'boolean') {
    const manager = getLidAwakeManager();
    const refreshed = await manager.refreshStatus();
    if (!refreshed.supported) {
      return {
        ok: false,
        snapshot: getDesktopPowerReport(),
        error: 'PLATFORM_UNSUPPORTED',
      };
    }
    if (
      patch.keepAwakeWhenLidClosedPreferred === true
      && process.platform === 'darwin'
      && !refreshed.helperInstalled
    ) {
      return {
        ok: false,
        requiresUserAuthorization: true,
        snapshot: getDesktopPowerReport(),
        error: 'MACOS_ADMIN_AUTH_REQUIRED',
      };
    }
  }

  const prevLidPreferred = prefs.keepAwakeWhenLidClosedPreferred;
  if (typeof patch.keepAwakeWhenLidClosedPreferred === 'boolean') {
    const manager = getLidAwakeManager();
    const result = await manager.setPreferred(patch.keepAwakeWhenLidClosedPreferred, {
      allowInteractiveInstall: false,
    });
    if (patch.keepAwakeWhenLidClosedPreferred === true) {
      if (result.state.reason === 'helper-not-installed') {
        if (!prevLidPreferred) {
          await manager.setPreferred(false, { allowInteractiveInstall: false });
        }
        return {
          ok: false,
          requiresUserAuthorization: true,
          snapshot: getDesktopPowerReport(),
          error: 'MACOS_ADMIN_AUTH_REQUIRED',
        };
      }
      if (
        result.state.reason === 'access-denied'
        || result.state.reason === 'helper-missing'
        || result.state.reason === 'error'
      ) {
        prefs = { ...prefs, keepAwakeWhenLidClosedPreferred: result.appliedPreferred };
        await writePrefsFile(prefs);
        broadcastBehaviorChanged();
        notifyDesktopPowerListeners();
        return {
          ok: false,
          snapshot: getDesktopPowerReport(),
          error: result.state.errorMessage ?? result.state.reason.toUpperCase(),
        };
      }
    }

    prefs = { ...prefs, keepAwakeWhenLidClosedPreferred: result.appliedPreferred };
  }

  if (typeof patch.keepAwakePreferred === 'boolean') {
    prefs = { ...prefs, keepAwakePreferred: patch.keepAwakePreferred };
    applyKeepAwakeFromPref();
  }

  await writePrefsFile(prefs);
  broadcastBehaviorChanged();
  notifyDesktopPowerListeners();
  return {
    ok: true,
    snapshot: getDesktopPowerReport(),
  };
}

function getLidAwakeManager(): LidAwakeManager {
  if (!lidAwakeManager) {
    lidAwakeManager = new LidAwakeManager({
      onStateChanged: () => {
        broadcastBehaviorChanged();
        notifyDesktopPowerListeners();
      },
    });
  }
  return lidAwakeManager;
}

function broadcastBehaviorChanged(): void {
  try {
    if (typeof BrowserWindow?.getAllWindows !== 'function') return;
    const behavior = getBehaviorState();
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed()) {
        win.webContents.send('system-settings:behavior-changed', behavior);
      }
    }
  } catch {
    /* ignore when BrowserWindow is unavailable (e.g. unit tests) */
  }
}

function resolvePrefsPath(): string {
  if (prefsPath) {
    return prefsPath;
  }
  prefsPath = join(app.getPath('userData'), PREFS_NAME);
  return prefsPath;
}

async function readPrefsFile(): Promise<ElectronShellPreferences> {
  const path = resolvePrefsPath();
  try {
    const raw = await readFile(path, 'utf-8');
    const j = JSON.parse(raw) as Partial<ElectronShellPreferences>;
    return {
      runInBackground: typeof j.runInBackground === 'boolean' ? j.runInBackground : defaultPrefs.runInBackground,
      keepAwakePreferred: typeof j.keepAwakePreferred === 'boolean' ? j.keepAwakePreferred : defaultPrefs.keepAwakePreferred,
      keepAwakeWhenLidClosedPreferred:
        typeof j.keepAwakeWhenLidClosedPreferred === 'boolean'
          ? j.keepAwakeWhenLidClosedPreferred
          : defaultPrefs.keepAwakeWhenLidClosedPreferred,
      notifyEnabled: typeof j.notifyEnabled === 'boolean' ? j.notifyEnabled : defaultPrefs.notifyEnabled,
      notifySoundEnabled: typeof j.notifySoundEnabled === 'boolean' ? j.notifySoundEnabled : defaultPrefs.notifySoundEnabled,
      language: j.language === 'en' || j.language === 'zh' ? j.language : undefined,
      themePreference:
        j.themePreference === 'light' || j.themePreference === 'dark' || j.themePreference === 'system'
          ? j.themePreference
          : undefined,
      colorScheme: j.colorScheme ? normalizeShellColorScheme(j.colorScheme) : undefined,
      notificationAuthStatus:
        j.notificationAuthStatus === 'granted' || j.notificationAuthStatus === 'denied' || j.notificationAuthStatus === 'unknown'
          ? j.notificationAuthStatus
          : undefined,
    };
  } catch {
    return { ...defaultPrefs };
  }
}

async function writePrefsFile(next: ElectronShellPreferences): Promise<void> {
  await writeFile(resolvePrefsPath(), `${JSON.stringify(next, null, 2)}\n`, 'utf-8');
}

/**
 * Call after `app` is ready. Restores keep-awake from disk.
 */
export async function initElectronShellPreferences(): Promise<void> {
  if (loaded) {
    return;
  }
  loaded = true;
  prefs = await readPrefsFile();
  applyKeepAwakeFromPref();
  // Startup initialization never prompts for macOS administrator privileges.
  await getLidAwakeManager().init(prefs.keepAwakeWhenLidClosedPreferred);
}

export function getElectronShellLanguage(): ElectronUiLanguage {
  return normalizeElectronUiLanguage(prefs.language, app.getLocale());
}

export function getElectronShellThemePreference(): ElectronThemePreference {
  return prefs.themePreference ?? 'system';
}

export function getElectronShellColorScheme(): ElectronColorScheme {
  return normalizeShellColorScheme(prefs.colorScheme);
}

async function setElectronShellLanguage(language: unknown): Promise<ElectronUiLanguage> {
  const next = normalizeElectronUiLanguage(language, app.getLocale());
  if (prefs.language === next) {
    return next;
  }
  prefs = { ...prefs, language: next };
  await writePrefsFile(prefs);
  return next;
}

async function setElectronShellThemePreference(theme: unknown): Promise<ElectronThemePreference> {
  const next: ElectronThemePreference =
    theme === 'light' || theme === 'dark' || theme === 'system' ? theme : 'system';
  if (prefs.themePreference === next) {
    return next;
  }
  prefs = { ...prefs, themePreference: next };
  await writePrefsFile(prefs);
  return next;
}

async function setElectronShellColorScheme(colorScheme: unknown): Promise<ElectronColorScheme> {
  const next = normalizeShellColorScheme(colorScheme);
  if (prefs.colorScheme === next) {
    return next;
  }
  prefs = { ...prefs, colorScheme: next };
  await writePrefsFile(prefs);
  return next;
}

function applyKeepAwakeFromPref(): void {
  if (powerBlockerId != null) {
    powerSaveBlocker.stop(powerBlockerId);
    powerBlockerId = null;
  }
  if (prefs.keepAwakePreferred) {
    powerBlockerId = powerSaveBlocker.start('prevent-app-suspension');
  }
}

export function stopAllPowerSaveBlockers(): void {
  if (powerBlockerId != null) {
    powerSaveBlocker.stop(powerBlockerId);
    powerBlockerId = null;
  }
}

export async function stopLidAwakeManager(): Promise<void> {
  if (!lidAwakeManager) return;
  await lidAwakeManager.shutdown();
}

/** Used by main-process session permission handlers (renderer Notification API). */
export function isShellNotificationGranted(): boolean {
  return prefs.notificationAuthStatus === 'granted';
}

export function showEndpointNotification(input: unknown): { ok: true } | { ok: false; error: string } {
  const notificationInput = parseEndpointNotificationInput(input);
  if (!notificationInput) return { ok: false, error: 'INVALID_ARGUMENTS' };
  if (!prefs.notifyEnabled) return { ok: false, error: 'NOTIFICATIONS_DISABLED' };
  if (!Notification.isSupported()) return { ok: false, error: 'NOTIFICATIONS_UNSUPPORTED' };
  if (!isShellNotificationGranted()) return { ok: false, error: 'PERMISSION_DENIED' };
  try {
    new Notification({ ...notificationInput, silent: !prefs.notifySoundEnabled }).show();
    return { ok: true };
  } catch { return { ok: false, error: 'NOTIFICATION_FAILED' }; }
}

async function persistNotificationAuthStatus(status: TccTriState): Promise<void> {
  if (prefs.notificationAuthStatus === status) {
    return;
  }
  prefs = { ...prefs, notificationAuthStatus: status };
  await writePrefsFile(prefs);
}

function notificationAccessState(): TccTriState {
  return prefs.notificationAuthStatus ?? 'unknown';
}

function parseEndpointNotificationInput(input: unknown): EndpointNotificationInput | undefined {
  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).length !== 2) {
    return undefined;
  }
  const { title, body } = input as { title?: unknown; body?: unknown };
  if (
    typeof title !== 'string'
    || !title.trim()
    || title.length > 120
    || typeof body !== 'string'
    || !body.trim()
    || body.length > 500
  ) {
    return undefined;
  }
  return { title, body };
}

function parseProductNotificationInput(input: unknown): ProductNotificationInput | undefined {
  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some(key => !['id', 'title', 'body', 'target', 'allowWhenFocused'].includes(key))) {
    return undefined;
  }
  const { id, title, body, target, allowWhenFocused } = input as Record<string, unknown>;
  const text = parseEndpointNotificationInput({ title, body });
  const parsedTarget = NotificationTargetSchema.safeParse(target);
  if (
    !text
    || (allowWhenFocused !== undefined && typeof allowWhenFocused !== 'boolean')
    || !parsedTarget.success
    || typeof id !== 'string'
    || !id.trim()
    || id.length > 160
  ) return undefined;
  return { id, target: parsedTarget.data, ...text, ...(allowWhenFocused === true ? { allowWhenFocused: true } : {}) };
}

function mapMediaStatusWhenAvailable(type: 'microphone' | 'screen' | 'camera'): TccTriState {
  return tccToTriState(rawMediaAccessStatus(type));
}

async function probeFullDiskAccess(): Promise<TccTriState> {
  if (process.platform !== 'darwin') {
    return 'unknown';
  }
  const probe = join(app.getPath('home'), 'Library/Mail');
  try {
    await access(probe, fsConstants.R_OK);
    return 'granted';
  } catch (e) {
    const c = (e as NodeJS.ErrnoException).code;
    if (c === 'EACCES' || c === 'EPERM') {
      return 'denied';
    }
    return 'unknown';
  }
}

function accessibilityState(): TccTriState {
  if (process.platform !== 'darwin') {
    return 'unknown';
  }
  try {
    if (systemPreferences.isTrustedAccessibilityClient(false)) {
      return 'granted';
    }
    // API cannot distinguish not-determined from denied.
    return 'unknown';
  } catch {
    return 'unknown';
  }
}

export async function guidedMacosPermissionStatus(pane: GuidedPrivacyPane): Promise<TccTriState> {
  if (pane === 'accessibility') return accessibilityState();
  if (pane === 'screen') return mapMediaStatusWhenAvailable('screen');
  return probeFullDiskAccess();
}

function unknownAll(): ShellPermissionSnapshot {
  return {
    fullDisk: 'unknown',
    screen: 'unknown',
    microphone: 'unknown',
    accessibility: 'unknown',
    automation: 'unknown',
    notifications: 'unknown',
    location: 'unknown',
  };
}

async function buildSnapshotDarwin(): Promise<ShellPermissionSnapshot> {
  const fullDisk = await probeFullDiskAccess();
  return {
    fullDisk,
    screen: mapMediaStatusWhenAvailable('screen'),
    microphone: mapMediaStatusWhenAvailable('microphone'),
    accessibility: accessibilityState(),
    automation: 'unknown',
    notifications: notificationAccessState(),
    location: 'unknown',
  };
}

/**
 * getMediaAccessStatus is documented for win32,darwin. Screen often reports granted on Windows; mic/camera reflect privacy toggles.
 */
function buildSnapshotWin32(): ShellPermissionSnapshot {
  return {
    fullDisk: 'unknown',
    screen: mapMediaStatusWhenAvailable('screen'),
    microphone: mapMediaStatusWhenAvailable('microphone'),
    /** Win32: no TCC; global accessibility policies differ. */
    accessibility: 'unknown',
    automation: 'unknown',
    notifications: notificationAccessState(),
    location: 'unknown',
  };
}

function buildSnapshotLinux(): ShellPermissionSnapshot {
  const base = unknownAll();
  base.notifications = notificationAccessState();
  /** Electron documents getMediaAccessStatus for win32/darwin; some Linux builds may still expose it. */
  try {
    base.microphone = tccToTriState(systemPreferences.getMediaAccessStatus('microphone'));
    base.screen = tccToTriState(systemPreferences.getMediaAccessStatus('screen'));
  } catch {
    /* leave unknown */
  }
  return base;
}

const LINUX_PANEL_COMMANDS: Partial<Record<PrivacyPaneKind, Array<{ cmd: string; args: string[] }>>> = {
  fullDisk: [{ cmd: 'gnome-control-center', args: ['privacy'] }],
  storage: [
    { cmd: 'baobab', args: [] },
    { cmd: 'gnome-control-center', args: ['info-overview'] },
  ],
  screen: [
    { cmd: 'gnome-control-center', args: ['display'] },
    { cmd: 'systemsettings', args: ['kcm_screensaver'] },
  ],
  microphone: [
    { cmd: 'gnome-control-center', args: ['sound'] },
    { cmd: 'systemsettings', args: ['kcm_pulseaudio'] },
  ],
  accessibility: [
    { cmd: 'gnome-control-center', args: ['universal-access'] },
    { cmd: 'systemsettings', args: ['kcmaccess'] },
  ],
  automation: [
    { cmd: 'gnome-control-center', args: ['keyboard'] },
    { cmd: 'systemsettings', args: ['kcm_keyboard'] },
  ],
  notifications: [
    { cmd: 'gnome-control-center', args: ['notifications'] },
    { cmd: 'systemsettings', args: ['kcm_notifications'] },
  ],
  location: [{ cmd: 'gnome-control-center', args: ['location'] }],
  camera: [{ cmd: 'gnome-control-center', args: ['privacy'] }],
};

async function openLinuxPrivacyPanel(kind: PrivacyPaneKind): Promise<void> {
  const commands = LINUX_PANEL_COMMANDS[kind] ?? [{ cmd: 'gnome-control-center', args: ['privacy'] }];
  for (const { cmd, args } of commands) {
    try {
      await execFileAsync(cmd, args, { windowsHide: true, timeout: 5_000 });
      return;
    } catch {
      /* try next desktop environment */
    }
  }
  try {
    await execFileAsync('unity-control-center', ['privacy'], { windowsHide: true, timeout: 3_000 });
    return;
  } catch {
    void shell.openExternal(LINUX_HELP_URL);
  }
}

async function openPrivacyForPlatform(kind: PrivacyPaneKind): Promise<boolean> {
  if (process.platform === 'darwin') {
    return openMacosPrivacyPane(kind);
  }
  if (process.platform === 'win32') {
    return openWinPrivacyPane(kind);
  }
  if (process.platform === 'linux') {
    await openLinuxPrivacyPanel(kind);
    return true;
  }
  return false;
}

async function askForMicrophoneAccessWithTimeout(): Promise<
  | { state: 'resolved'; granted: boolean }
  | { state: 'failed' | 'timed-out' }
> {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  const timeoutPromise = new Promise<{ state: 'timed-out' }>((resolve) => {
    timeout = setTimeout(
      () => resolve({ state: 'timed-out' }),
      MICROPHONE_PERMISSION_PROMPT_TIMEOUT_MS,
    );
  });
  try {
    return await Promise.race([
      systemPreferences.askForMediaAccess('microphone').then(
        (granted) => ({ state: 'resolved' as const, granted }),
        () => ({ state: 'failed' as const }),
      ),
      timeoutPromise,
    ]);
  } finally {
    if (timeout) clearTimeout(timeout);
  }
}

async function requestMicrophoneAccess(): Promise<PermissionRequestResult> {
  if (process.platform === 'darwin') {
    const raw = rawMediaAccessStatus('microphone');
    if (raw === 'granted') {
      return { status: 'granted', outcome: 'already-granted' };
    }
    if (raw === 'denied' || raw === 'restricted') {
      await openMacosPrivacyPane('microphone');
      return { status: 'denied', outcome: 'opened-settings' };
    }
    const prompt = await askForMicrophoneAccessWithTimeout();
    if (prompt.state === 'resolved') {
      return {
        status: prompt.granted ? 'granted' : mapMediaStatusWhenAvailable('microphone'),
        outcome: prompt.granted ? 'granted' : 'denied',
      };
    }
    await openMacosPrivacyPane('microphone');
    return {
      status: mapMediaStatusWhenAvailable('microphone'),
      outcome: 'opened-settings',
    };
  }
  if (process.platform === 'win32') {
    const raw = rawMediaAccessStatus('microphone');
    if (raw === 'denied' || raw === 'restricted') {
      await openWinPrivacyPane('microphone');
      return { status: 'denied', outcome: 'opened-settings' };
    }
    return { status: mapMediaStatusWhenAvailable('microphone'), outcome: 'prompted' };
  }
  await openLinuxPrivacyPanel('microphone');
  return { status: mapMediaStatusWhenAvailable('microphone'), outcome: 'opened-settings' };
}

async function requestScreenAccess(): Promise<PermissionRequestResult> {
  const currentScreenStatus = (): TccTriState => mapMediaStatusWhenAvailable('screen');

  if (process.platform === 'darwin') {
    const raw = rawMediaAccessStatus('screen');
    if (raw === 'granted') {
      return { status: 'granted', outcome: 'already-granted' };
    }
    if (raw === 'denied' || raw === 'restricted') {
      await openMacosPrivacyPane('screen');
      return { status: 'denied', outcome: 'opened-settings' };
    }
    try {
      await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 0, height: 0 } });
      const status = currentScreenStatus();
      return {
        status,
        outcome: status === 'granted' ? 'granted' : 'prompted',
      };
    } catch {
      const status = currentScreenStatus();
      if (status === 'denied') {
        await openMacosPrivacyPane('screen');
        return { status: 'denied', outcome: 'opened-settings' };
      }
      return { status, outcome: 'prompted' };
    }
  }

  if (process.platform === 'win32') {
    const raw = rawMediaAccessStatus('screen');
    if (raw === 'granted') {
      return { status: 'granted', outcome: 'already-granted' };
    }
    if (raw === 'denied' || raw === 'restricted') {
      await openWinPrivacyPane('screen');
      return { status: 'denied', outcome: 'opened-settings' };
    }
    try {
      await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 0, height: 0 } });
    } catch {
      /* capture prompt may still update OS state */
    }
    return { status: currentScreenStatus(), outcome: 'prompted' };
  }

  await openLinuxPrivacyPanel('screen');
  return { status: currentScreenStatus(), outcome: 'opened-settings' };
}

async function requestAccessibilityAccess(): Promise<PermissionRequestResult> {
  if (process.platform === 'darwin') {
    if (accessibilityState() === 'granted') {
      return { status: 'granted', outcome: 'already-granted' };
    }
    try {
      if (systemPreferences.isTrustedAccessibilityClient(true)) {
        return { status: 'granted', outcome: 'granted' };
      }
    } catch {
      /* fall through to System Settings */
    }
    await openMacosPrivacyPane('accessibility');
    return { status: accessibilityState(), outcome: 'opened-settings' };
  }
  if (process.platform === 'win32') {
    await openWinPrivacyPane('accessibility');
    return { status: 'unknown', outcome: 'opened-settings' };
  }
  await openLinuxPrivacyPanel('accessibility');
  return { status: 'unknown', outcome: 'opened-settings' };
}

const NOTIFICATION_PROBE_TIMEOUT_MS = 4_000;

/**
 * Post a silent native notification to detect OS notification authorization.
 * First call may show the system permission dialog (macOS / some Linux builds).
 */
async function probeNotificationAccess(): Promise<TccTriState> {
  if (!Notification.isSupported()) {
    return 'unknown';
  }

  let status: TccTriState;
  try {
    status = await new Promise<TccTriState>((resolve) => {
      const notification = new Notification({
        title: 'xopc',
        body: ' ',
        silent: true,
      });
      let settled = false;
      const finish = (next: TccTriState) => {
        if (settled) {
          return;
        }
        settled = true;
        clearTimeout(timer);
        try {
          notification.close();
        } catch {
          /* ignore */
        }
        resolve(next);
      };
      const timer = setTimeout(() => finish(notificationAccessState()), NOTIFICATION_PROBE_TIMEOUT_MS);
      notification.once('show', () => finish('granted'));
      notification.once('failed', () => finish('denied'));
      try {
        notification.show();
      } catch {
        finish('unknown');
      }
    });
  } catch {
    status = 'unknown';
  }

  await persistNotificationAuthStatus(status);
  return status;
}

async function requestNotificationAccess(): Promise<PermissionRequestResult> {
  if (!Notification.isSupported()) {
    return { status: 'unknown', outcome: 'denied' };
  }

  if (process.platform === 'darwin') {
    const cached = notificationAccessState();
    if (cached === 'granted') {
      return { status: 'granted', outcome: 'already-granted' };
    }
    if (cached === 'denied') {
      await openMacosPrivacyPane('notifications');
      return { status: 'denied', outcome: 'opened-settings' };
    }
    const status = await probeNotificationAccess();
    if (status === 'granted') {
      return { status: 'granted', outcome: 'granted' };
    }
    if (status === 'denied') {
      await openMacosPrivacyPane('notifications');
      return { status: 'denied', outcome: 'opened-settings' };
    }
    return { status: 'unknown', outcome: 'prompted' };
  }

  if (process.platform === 'win32') {
    const cached = notificationAccessState();
    if (cached === 'granted') {
      return { status: 'granted', outcome: 'already-granted' };
    }
    if (cached === 'denied') {
      await openWinPrivacyPane('notifications');
      return { status: 'denied', outcome: 'opened-settings' };
    }
    const status = await probeNotificationAccess();
    if (status === 'granted') {
      return { status: 'granted', outcome: 'granted' };
    }
    if (status === 'denied') {
      await openWinPrivacyPane('notifications');
      return { status: 'denied', outcome: 'opened-settings' };
    }
    return { status: 'unknown', outcome: 'prompted' };
  }

  const cached = notificationAccessState();
  if (cached === 'granted') {
    return { status: 'granted', outcome: 'already-granted' };
  }
  if (cached === 'denied') {
    await openLinuxPrivacyPanel('notifications');
    return { status: 'denied', outcome: 'opened-settings' };
  }
  const status = await probeNotificationAccess();
  if (status === 'granted') {
    return { status: 'granted', outcome: 'granted' };
  }
  if (status === 'denied') {
    await openLinuxPrivacyPanel('notifications');
    return { status: 'denied', outcome: 'opened-settings' };
  }
  return { status: 'unknown', outcome: 'prompted' };
}

function getBehaviorState(): SystemSettingsBehavior {
  const login = app.getLoginItemSettings();
  const lidState = getLidAwakeManager().getState();
  return {
    platform: process.platform as 'darwin' | 'win32' | 'linux',
    packaged: app.isPackaged,
    runInBackground: prefs.runInBackground,
    backgroundSupported: hasSystemTray(),
    openAtLogin: login.openAtLogin,
    keepAwakeEnabled: powerBlockerId != null,
    keepAwakePreferred: prefs.keepAwakePreferred,
    keepAwakeWhenLidClosedSupported: lidState.supported,
    keepAwakeWhenLidClosedPreferred: prefs.keepAwakeWhenLidClosedPreferred,
    keepAwakeWhenLidClosedActive: lidState.active,
    keepAwakeWhenLidClosedState: lidState,
    notifyEnabled: prefs.notifyEnabled,
    notifySoundEnabled: prefs.notifySoundEnabled,
  };
}

export function registerSystemSettingsIpc(
  ipcMain: IpcMain,
  options?: {
    onLanguageChanged?: (language: ElectronUiLanguage) => void;
    onThemeChanged?: (theme: ElectronThemePreference) => void;
    onColorSchemeChanged?: (colorScheme: ElectronColorScheme) => void;
    isMainWindowFocused?: () => boolean;
    navigateMainWindow?: (route: string) => void;
  },
): void {
  const nativeActivation = process.platform === 'win32' && typeof Notification.handleActivation === 'function';
  if (nativeActivation) Notification.handleActivation(details => {
    if (details.type !== 'click') return;
    const route = productNotificationActivationRoute(details.arguments);
    if (route) options?.navigateMainWindow?.(route);
  });
  ipcMain.handle('system-settings:get-behavior', async (event): Promise<SystemSettingsBehavior> => {
    assertTrustedRenderer(event);
    await getLidAwakeManager().refreshStatus();
    return getBehaviorState();
  });

  ipcMain.handle('electron-locale:get', (event): ElectronUiLanguage => {
    assertTrustedRenderer(event);
    return getElectronShellLanguage();
  });

  ipcMain.handle('electron-theme:get', (event): ElectronThemePreference => {
    assertTrustedRenderer(event);
    return getElectronShellThemePreference();
  });

  ipcMain.handle(
    'electron-theme:set',
    async (event: IpcMainInvokeEvent, theme: unknown): Promise<{ ok: true; theme: ElectronThemePreference }> => {
      assertTrustedRenderer(event);
      const before = getElectronShellThemePreference();
      const next = await setElectronShellThemePreference(theme);
      if (next !== before) {
        options?.onThemeChanged?.(next);
      }
      return { ok: true, theme: next };
    },
  );

  ipcMain.handle('electron-theme:get-scheme', (event): ElectronColorScheme => {
    assertTrustedRenderer(event);
    return getElectronShellColorScheme();
  });

  ipcMain.handle(
    'electron-theme:set-scheme',
    async (
      event: IpcMainInvokeEvent,
      colorScheme: unknown,
    ): Promise<{ ok: true; colorScheme: ElectronColorScheme }> => {
      assertTrustedRenderer(event);
      const before = getElectronShellColorScheme();
      const next = await setElectronShellColorScheme(colorScheme);
      if (next !== before) {
        options?.onColorSchemeChanged?.(next);
      }
      return { ok: true, colorScheme: next };
    },
  );

  ipcMain.handle(
    'electron-locale:set',
    async (event: IpcMainInvokeEvent, language: unknown): Promise<{ ok: true; language: ElectronUiLanguage }> => {
      assertTrustedRenderer(event);
      const before = getElectronShellLanguage();
      const next = await setElectronShellLanguage(language);
      if (next !== before) {
        options?.onLanguageChanged?.(next);
      }
      return { ok: true, language: next };
    },
  );

  ipcMain.handle(
    'system-settings:set-behavior',
    async (
      _e: IpcMainInvokeEvent,
      patch: Partial<{
        runInBackground: boolean;
        openAtLogin: boolean;
        keepAwakePreferred: boolean;
        keepAwakeWhenLidClosedPreferred: boolean;
        notifyEnabled: boolean;
        notifySoundEnabled: boolean;
      }>,
    ): Promise<{ ok: true; behavior: SystemSettingsBehavior }> => {
      assertTrustedRenderer(_e);
      if (typeof patch.openAtLogin === 'boolean') {
        app.setLoginItemSettings({
          openAtLogin: patch.openAtLogin,
        });
      }
      if (typeof patch.runInBackground === 'boolean') {
        if (patch.runInBackground && !hasSystemTray()) throw new Error('Background mode requires a system tray');
        prefs = { ...prefs, runInBackground: patch.runInBackground };
        await writePrefsFile(prefs);
      }
      if (typeof patch.keepAwakePreferred === 'boolean') {
        prefs = { ...prefs, keepAwakePreferred: patch.keepAwakePreferred };
        await writePrefsFile(prefs);
        applyKeepAwakeFromPref();
        notifyDesktopPowerListeners();
      }
      if (typeof patch.keepAwakeWhenLidClosedPreferred === 'boolean') {
        const result = await getLidAwakeManager().setPreferred(patch.keepAwakeWhenLidClosedPreferred, {
          allowInteractiveInstall: true,
        });
        prefs = { ...prefs, keepAwakeWhenLidClosedPreferred: result.appliedPreferred };
        await writePrefsFile(prefs);
        notifyDesktopPowerListeners();
      }
      if (typeof patch.notifyEnabled === 'boolean' || typeof patch.notifySoundEnabled === 'boolean') {
        prefs = {
          ...prefs,
          ...(typeof patch.notifyEnabled === 'boolean' ? { notifyEnabled: patch.notifyEnabled } : {}),
          ...(typeof patch.notifySoundEnabled === 'boolean' ? { notifySoundEnabled: patch.notifySoundEnabled } : {}),
        };
        await writePrefsFile(prefs);
      }
      return { ok: true, behavior: getBehaviorState() };
    },
  );

  ipcMain.handle(
    'system-settings:uninstall-lid-awake-helper',
    async (
      event: IpcMainInvokeEvent,
    ): Promise<
      | { ok: true; behavior: SystemSettingsBehavior }
      | { ok: false; error: string; behavior: SystemSettingsBehavior }
    > => {
      assertTrustedRenderer(event);
      const res = await getLidAwakeManager().uninstallHelper();
      prefs = { ...prefs, keepAwakeWhenLidClosedPreferred: false };
      await writePrefsFile(prefs);
      notifyDesktopPowerListeners();
      const behavior = getBehaviorState();
      if (!res.ok) {
        return { ok: false, error: res.error, behavior };
      }
      return { ok: true, behavior };
    },
  );

  ipcMain.handle(
    'system-settings:open-power-settings',
    async (event: IpcMainInvokeEvent): Promise<{ ok: true } | { ok: false; error: string }> => {
      assertTrustedRenderer(event);
      try {
        if (process.platform === 'win32') {
          try {
            await execFileAsync('control.exe', ['powercfg.cpl,,3'], { windowsHide: true, timeout: 5_000 });
            return { ok: true };
          } catch {
            await shell.openExternal('ms-settings:powersleep');
            return { ok: true };
          }
        }
        if (process.platform === 'darwin') {
          await shell.openExternal('x-apple.systempreferences:com.apple.Battery-Settings.extension');
          return { ok: true };
        }
        return { ok: false, error: 'PLATFORM_UNSUPPORTED' };
      } catch {
        return { ok: false, error: 'OPEN_POWER_SETTINGS_FAILED' };
      }
    },
  );

  const permissionsHandler = async (
    event: IpcMainInvokeEvent,
    options?: { probe?: boolean },
  ): Promise<ShellPermissionSnapshot> => {
    assertTrustedRenderer(event);
    if (options?.probe) {
      await probeNotificationAccess();
    }
    if (process.platform === 'linux') {
      return buildSnapshotLinux();
    }
    if (process.platform === 'win32') {
      return buildSnapshotWin32();
    }
    if (process.platform === 'darwin') {
      return await buildSnapshotDarwin();
    }
    return unknownAll();
  };

  ipcMain.handle('system-settings:get-permissions', permissionsHandler);

  const openHandler = async (event: IpcMainInvokeEvent, kind: PrivacyPaneKind) => {
    assertTrustedRenderer(event);
    if (!isPrivacyPaneKind(kind)) {
      return { ok: false as const, error: 'UNSUPPORTED_PRIVACY_PANE' };
    }
    const ok = await openPrivacyForPlatform(kind);
    return ok ? ({ ok: true as const }) : ({ ok: false as const, error: 'OPEN_SETTINGS_FAILED' });
  };

  ipcMain.handle('system-settings:open-privacy', openHandler);

  ipcMain.handle('system-settings:request-microphone', async (event): Promise<PermissionRequestResult> => {
    assertTrustedRenderer(event);
    return requestMicrophoneAccess();
  });

  ipcMain.handle('system-settings:request-accessibility', async (event): Promise<PermissionRequestResult> => {
    assertTrustedRenderer(event);
    return requestAccessibilityAccess();
  });

  ipcMain.handle('system-settings:request-notifications', async (event): Promise<PermissionRequestResult> => {
    assertTrustedRenderer(event);
    return requestNotificationAccess();
  });

  ipcMain.handle(
    'system-settings:show-endpoint-notification',
    (event, input: unknown): { ok: true } | { ok: false; error: string } => {
      assertTrustedRenderer(event);
      return showEndpointNotification(input);
    },
  );

  ipcMain.handle(
    'system-settings:show-product-notification',
    async (event, input: unknown): Promise<
      { ok: true; outcome: 'shown' | 'suppressed-focused' }
      | { ok: false; error: string }
    > => {
      assertTrustedRenderer(event);
      const notificationInput = parseProductNotificationInput(input);
      if (!notificationInput) return { ok: false, error: 'INVALID_ARGUMENTS' };
      if (!prefs.notifyEnabled) return { ok: false, error: 'NOTIFICATIONS_DISABLED' };
      if (options?.isMainWindowFocused?.() && !notificationInput.allowWhenFocused) return { ok: true, outcome: 'suppressed-focused' };
      if (!Notification.isSupported()) return { ok: false, error: 'NOTIFICATIONS_UNSUPPORTED' };
      if (!isShellNotificationGranted() && await probeNotificationAccess() !== 'granted') {
        return { ok: false, error: 'PERMISSION_DENIED' };
      }
      try {
        const notification = new Notification({
          title: notificationInput.title,
          body: notificationInput.body,
          silent: !prefs.notifySoundEnabled,
          ...(nativeActivation ? { toastXml: productNotificationToastXml({ ...notificationInput, silent: !prefs.notifySoundEnabled }) } : {}),
        });
        activeProductNotifications.add(notification);
        const release = () => activeProductNotifications.delete(notification);
        notification.once('close', release);
        notification.once('click', () => {
          release();
          if (!nativeActivation) options?.navigateMainWindow?.(notificationTargetRoute(notificationInput.target, 'web'));
        });
        const outcome = await new Promise<'shown' | 'failed' | 'timeout'>((resolve) => {
          let settled = false;
          const timer = setTimeout(() => finish('timeout'), 5_000);
          const finish = (value: 'shown' | 'failed' | 'timeout') => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            resolve(value);
          };
          notification.once('show', () => finish('shown'));
          notification.once('failed', () => {
            release();
            finish('failed');
          });
          try {
            notification.show();
          } catch {
            release();
            finish('failed');
          }
        });
        if (outcome !== 'shown') {
          release();
          if (outcome === 'timeout') {
            try {
              notification.close();
            } catch {
              /* ignore */
            }
          }
          await persistNotificationAuthStatus('unknown');
          return { ok: false, error: outcome === 'timeout' ? 'NOTIFICATION_TIMEOUT' : 'NOTIFICATION_FAILED' };
        }
        return { ok: true, outcome };
      } catch {
        return { ok: false, error: 'NOTIFICATION_FAILED' };
      }
    },
  );

  ipcMain.handle('system-settings:request-screen', async (event): Promise<PermissionRequestResult> => {
    assertTrustedRenderer(event);
    return requestScreenAccess();
  });

  ipcMain.handle('system-settings:get-uninstall-info', async (event) => {
    assertTrustedRenderer(event);
    const { getUninstallInfo } = await import('../uninstall/get-uninstall-info.js');
    return getUninstallInfo();
  });

  ipcMain.handle('system-settings:clear-user-data', async (event) => {
    assertTrustedRenderer(event);
    const { clearUserData } = await import('../uninstall/clear-user-data.js');
    return clearUserData();
  });

  ipcMain.handle(
    'system-settings:uninstall-app',
    async (event: IpcMainInvokeEvent, options?: { removeUserData?: boolean }) => {
      assertTrustedRenderer(event);
      const { uninstallApp } = await import('../uninstall/index.js');
      return uninstallApp({ removeUserData: options?.removeUserData === true });
    },
  );
}

export function shouldKeepAppInBackground(): boolean { return prefs.runInBackground && hasSystemTray(); }
