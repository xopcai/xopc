import { existsSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';

import {
  BrowserWindow,
  Menu,
  app,
  clipboard,
  crashReporter,
  desktopCapturer,
  dialog,
  globalShortcut,
  ipcMain,
  nativeTheme,
  powerMonitor,
  session,
  safeStorage,
  shell,
  type BrowserWindowConstructorOptions,
  type IpcMainInvokeEvent,
  type WebContents,
} from 'electron';

import { finishQuitCleanup, isInstallerQuitRequest } from './installer-quit.js';
import { ensureGatewayConfigForElectron, getElectronUserPaths } from './ensure-gateway-config.js';
import { ExternalIntakeQueue, intakePaths } from './external-intake.js';
import { xopcDeepLinkTarget } from './deep-link.js';
import {
  isCliBundlePresent,
  resolveCliEntry,
  resolveGatewayStartupMode,
  spawnGatewayProcess,
  stopGatewayProcess,
  stopGatewayProcessAndWait,
  registerGatewayConnection,
  registerEmbeddedGatewayRuntime,
  getGatewayCredential,
  restartEmbeddedGatewayFromSavedConfig,
  waitForGatewayReady,
  type GatewayProcessOptions,
} from './gateway-process.js';
import { registerBrowserIpc } from './browser/browser-host.js';
import { registerAgentIpc } from './ipc/agent-ipc.js';
import { registerUnderstandingSourcesIpc } from './ipc/understanding-sources-ipc.js';
import { registerFileIpc } from './ipc/file-ipc.js';
import { registerSearchIpc } from './ipc/search-ipc.js';
import { registerTerminalIpc, resetAllTerminals, stopAllTerminals } from './ipc/terminal-ipc.js';
import {
  getElectronShellLanguage,
  getElectronShellThemePreference,
  initElectronShellPreferences,
  isShellNotificationGranted,
  registerSystemSettingsIpc,
  stopAllPowerSaveBlockers,
  shouldKeepAppInBackground,
} from './ipc/system-settings-ipc.js';
import {
  isShellChromiumPermissionGranted,
  isTrustedShellPermissionRequest,
} from './ipc/shell-permission-gates.js';
import { registerCronDisplayWakeIpc, stopCronDisplayWakeBlocker } from './ipc/cron-display-wake-ipc.js';
import { registerUpdaterIpc } from './ipc/updater-ipc.js';
import { registerDesktopPetIpc } from './desktop-pet/ipc.js';
import { normalizeExternalHttpUrl } from './external-url.js';
import { decideElectronNavigation } from './navigation-policy.js';
import {
  destroyDesktopPetWindow,
  initDesktopPetWindow,
  maybeShowDesktopPetOnStartup,
  toggleDesktopPet,
} from './desktop-pet/window.js';
import { assertTrustedRenderer, isTrustedElectronRendererUrl, setTrustedDesktopOrigin } from './ipc/trusted-renderer.js';
import { setSelectedDesktopGateway } from './gateway/selected-gateway.js';
import { DesktopEndpointHost } from './computer/desktop-host.js';
import { registerComputerPreviewIpc } from './computer/preview-ipc.js';
import { getGatewayConnection } from './gateway-process.js';
import { localGatewayOrigin } from './gateway/local-connection.js';
import {
  getLoadingPageDataUrl,
  getRendererCrashPageDataUrl,
  getStartupRecoveryPageDataUrl,
} from './loading-page.js';
import { isEmbeddedGatewayLoopbackUrl } from './loopback-url.js';
import {
  checkForUpdates,
  getUpdateStatus,
  hasPendingInstall,
  initAutoUpdater,
  quitAndInstall,
  stopAutoUpdater,
} from './auto-updater.js';
import { getElectronMenuMessages, type ElectronUiLanguage } from './i18n.js';
import { buildAppMenu, buildAppMenuModel, invokeAppMenuAction } from './menu.js';
import { DesktopGatewayTransport, type DesktopGatewayTarget } from './gateway/desktop-transport.js';
import { discoverCloudCompanionTarget } from './gateway/cloud-companion-discovery.js';
import { DesktopGatewaySettings, type DesktopGatewaySettingsData } from './gateway/desktop-settings.js';
import { getProviderAuthService } from '../src/providers/provider-auth-service.js';
import { RemoteGatewayUpstream } from './gateway/remote-upstream.js';
import { assertGatewayCompatibility } from './gateway-compatibility.js';
import {
  appQuitConfirmationGate,
  bypassNextAppQuitConfirmation,
} from './quit-confirmation.js';
import { getAppQuitImpact } from './quit-impact.js';
import {
  classifyGatewayStartupFailure,
  enrichGatewayStartupFailure,
  isGatewayStartupError,
  type GatewayStartupFailure,
} from './startup-failure.js';
import type { StartupProgressReporter } from './startup-progress.js';
import {
  maybeAutoStartTunnel,
  registerTunnelPowerMonitor,
  setEmbeddedGatewayCredentials,
  startTunnelStatusPolling,
  stopTunnelStatusPolling,
} from './tunnel-main.js';
import { createTray, destroyTray, hasSystemTray, updateTrayLanguage } from './tray.js';
import { ScreenshotManager } from './screenshot/screenshot-manager.js';
import { registerScreenshotShortcut } from './screenshot-shortcut.js';
import { registerPrivateRendererScheme } from './private-renderer-document.js';
import {
  startVoiceInputHotkey,
  stopVoiceInputHotkey,
  type VoiceHotkeyEvent,
} from './voice-input-hotkey.js';
import {
  MAIN_WINDOW_MIN_HEIGHT,
  MAIN_WINDOW_MIN_WIDTH,
  registerMainWindowStatePersistence,
  resolveInitialMainWindowState,
} from './window-state.js';
import {
  appendElectronStartupLog,
  devToolsGlobalShortcutAccelerator,
  openMainWindowDevTools,
  shouldAutoOpenDevTools,
  toggleMainWindowDevTools,
} from './devtools.js';

registerPrivateRendererScheme();

/** Track the main window for gateway exit notifications. */
let mainWindow: BrowserWindow | null = null;
let stopScreenshotShortcut: (() => void) | undefined;
let screenshotManager: ScreenshotManager | undefined;
let desktopEndpointHost: DesktopEndpointHost | undefined;
let mainWindowNavigationReady = false;
let pendingMainWindowNavigation: string | null = null;

let crashReporterStarted = false;
let rendererCrashReloadAttempted = false;
let lastGatewayConsoleHref: string | null = null;
let rendererCrashExternalOpened = false;
let currentStartupFailure: GatewayStartupFailure | null = null;

const debugWindowLifecycle = process.env['XOPC_ELECTRON_DEBUG_LIFECYCLE'] === '1';
const openBrowserOnRendererCrash = process.env['XOPC_ELECTRON_OPEN_BROWSER_ON_CRASH'] === '1';
const LIGHT_WINDOW_BACKGROUND = '#f7f8fa';
const DARK_WINDOW_BACKGROUND = '#14171c';

function currentMenuMessages() {
  return getElectronMenuMessages(getElectronShellLanguage());
}

function refreshElectronMenus(language?: ElectronUiLanguage): void {
  const messages = getElectronMenuMessages(language ?? getElectronShellLanguage());
  if (mainWindow && !mainWindow.isDestroyed()) {
    Menu.setApplicationMenu(
      buildAppMenu(mainWindow, messages, {
        gatewaySettings: () => navigateMainWindow('/settings/gateway'),
        screenshot: () => {
          void screenshotManager?.startCapture();
        },
      }),
    );
    if (process.platform === 'win32') {
      mainWindow.setMenuBarVisibility(false);
    }
    mainWindow.webContents.send('electron-locale:changed', language ?? getElectronShellLanguage());
  }
  updateTrayLanguage(messages);
}

function redactUrlForLog(href: string): string {
  if (href.startsWith('data:')) {
    return `data:<${href.length} chars>`;
  }
  try {
    const url = new URL(href);
    for (const name of ['token', 'code', 'state', 'request_id']) {
      if (url.searchParams.has(name)) url.searchParams.set(name, '[redacted]');
    }
    return url.toString();
  } catch {
    return href.length > 300 ? `${href.slice(0, 300)}...` : href;
  }
}

function windowStateForLog(win: BrowserWindow): string {
  const wc = win.webContents;
  const isCrashed =
    typeof (wc as { isCrashed?: () => boolean }).isCrashed === 'function'
      ? (wc as { isCrashed: () => boolean }).isCrashed()
      : false;
  return `url=${redactUrlForLog(wc.getURL() || 'about:blank')} loading=${wc.isLoading()} crashed=${isCrashed}`;
}

function appendWindowLifecycleLog(win: BrowserWindow, eventName: string, detail?: string): void {
  if (!debugWindowLifecycle) return;
  appendElectronStartupLog(
    `window ${eventName}${detail ? ` ${detail}` : ''} ${windowStateForLog(win)}`,
  );
}

function startLocalCrashReporter(): void {
  if (process.env['XOPC_ELECTRON_CRASH_REPORTER'] === '0') return;
  try {
    crashReporter.start({
      uploadToServer: false,
      globalExtra: {
        product: 'xopc',
        platform: process.platform,
        packaged: String(app.isPackaged),
      },
    });
    crashReporterStarted = true;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    appendElectronStartupLog(`crashReporter start failed: ${message}`);
  }
}

function browserWindowChromeOptions(isDark: boolean): Pick<
  BrowserWindowConstructorOptions,
  'titleBarStyle' | 'titleBarOverlay' | 'autoHideMenuBar'
> {
  if (process.platform === 'darwin') {
    return { titleBarStyle: 'hiddenInset' };
  }
  if (process.platform === 'win32') {
    return {
      titleBarStyle: 'hidden',
      titleBarOverlay: {
        color: '#00000000',
        symbolColor: isDark ? '#e2e8f0' : '#475569',
        height: 36,
      },
      autoHideMenuBar: true,
    };
  }
  // Linux keeps the native frame so menu bar and caption buttons follow the window manager.
  return {};
}

function syncMainWindowNativeTheme(): void {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const isDark = nativeTheme.shouldUseDarkColors;
  mainWindow.setBackgroundColor(isDark ? DARK_WINDOW_BACKGROUND : LIGHT_WINDOW_BACKGROUND);
  if (process.platform === 'win32') {
    mainWindow.setTitleBarOverlay({
      color: '#00000000',
      symbolColor: isDark ? '#e2e8f0' : '#475569',
      height: 36,
    });
  }
}

const MACOS_WINDOW_BUTTON_X = 16;
const MACOS_WINDOW_BUTTON_Y = 19;

function applyDarwinWindowButtonPosition(win: BrowserWindow): void {
  if (process.platform !== 'darwin') return;
  try {
    if (win.isFullScreen()) {
      win.setWindowButtonPosition(null);
    } else {
      win.setWindowButtonPosition({ x: MACOS_WINDOW_BUTTON_X, y: MACOS_WINDOW_BUTTON_Y });
    }
  } catch {
    /* hiddenInset / OS build may not support custom placement */
  }
}

const win32StabilityMode = process.env['XOPC_ELECTRON_STABILITY_MODE'] === '1';
const win32UseSoftwareRendering =
  process.env['XOPC_ELECTRON_DISABLE_GPU'] === '1' || win32StabilityMode;
const win32UseJitless =
  process.env['XOPC_ELECTRON_DISABLE_JIT'] === '1' || win32StabilityMode;
const win32DisableSandbox =
  process.env['XOPC_ELECTRON_DISABLE_SANDBOX'] === '1' || win32StabilityMode;
const win32DisableRendererCodeIntegrity =
  process.env['XOPC_ELECTRON_DISABLE_RENDERER_CODE_INTEGRITY'] === '1' || win32StabilityMode;
const win32DisableNativeWinOcclusion =
  process.env['XOPC_ELECTRON_DISABLE_NATIVE_WIN_OCCLUSION'] === '1' || win32StabilityMode;

if (process.platform === 'linux' && !app.isPackaged) app.setDesktopName('ai.xopc.xopc.desktop');

if (process.platform === 'win32') {
  app.setAppUserModelId('ai.xopc.xopc');
  // Keep the default Windows renderer close to macOS/Linux. The broad software-rendering
  // fallback below is useful on some locked-down hosts. Leave it opt-in instead
  // of changing the normal UI/security model.
  const disabledFeatures: string[] = [];
  if (win32DisableRendererCodeIntegrity) {
    disabledFeatures.push('RendererCodeIntegrity');
  }
  if (win32DisableNativeWinOcclusion) {
    disabledFeatures.push('CalculateNativeWinOcclusion');
  }
  if (disabledFeatures.length > 0) {
    app.commandLine.appendSwitch('disable-features', disabledFeatures.join(','));
  }
  if (win32UseSoftwareRendering) {
    app.disableHardwareAcceleration();
    app.commandLine.appendSwitch('disable-gpu');
    app.commandLine.appendSwitch('disable-gpu-compositing');
    app.commandLine.appendSwitch('disable-gpu-sandbox');
    app.commandLine.appendSwitch('disable-gpu-rasterization');
    app.commandLine.appendSwitch('disable-accelerated-2d-canvas');
    app.commandLine.appendSwitch('disable-accelerated-video-decode');
    app.commandLine.appendSwitch('disable-direct-composition');
    app.commandLine.appendSwitch('disable-zero-copy');
    app.commandLine.appendSwitch('disable-vulkan');
    app.commandLine.appendSwitch('use-angle', 'swiftshader');
  }
  if (win32UseJitless) {
    // Some Windows Server / security-software combinations crash Chromium's
    // renderer in V8 JIT code with 0xC0000005. Keep this opt-in because chat's
    // React editor and streaming path should match macOS by default.
    app.commandLine.appendSwitch('js-flags', '--jitless');
  }
  if (win32DisableSandbox) {
    // Last-resort stability path for locked-down Windows hosts. The desktop
    // renderer already has nodeIntegration=false and contextIsolation=true.
    app.commandLine.appendSwitch('no-sandbox');
    app.commandLine.appendSwitch('disable-setuid-sandbox');
  }
}

// Keep portable and validation instances independent before Chromium takes its lock.
const electronUserDataDir = process.env['XOPC_ELECTRON_USER_DATA_DIR'];
if (electronUserDataDir) {
  const directory = resolve(electronUserDataDir);
  mkdirSync(directory, { recursive: true });
  app.setPath('userData', directory);
}

startLocalCrashReporter();

const externalIntake = new ExternalIntakeQueue(join(app.getPath('userData'), 'external-intake'));
function receiveExternalFiles(paths: string[]): void {
  void externalIntake.receive(paths).then(() => {
    if (app.isReady()) focusOrCreateMainWindow();
    mainWindow?.webContents.send('intake:changed');
  }).catch(error => {
    console.error('[ExternalIntake] File capture failed', error);
    void app.whenReady().then(() => dialog.showErrorBox('Unable to add files', error instanceof Error ? error.message : String(error)));
  });
}
let externalOpenTimer: ReturnType<typeof setTimeout> | undefined;
let externalOpenPaths: string[] = [];
app.on('open-file', (event, path) => {
  event.preventDefault(); externalOpenPaths.push(path);
  clearTimeout(externalOpenTimer);
  externalOpenTimer = setTimeout(() => {
    const paths = externalOpenPaths; externalOpenPaths = []; receiveExternalFiles(paths);
  }, 80);
});
const gotTheLock = app.requestSingleInstanceLock();
const installerQuitRequested = isInstallerQuitRequest(process.argv, process.platform, app.isPackaged);
if (gotTheLock && !installerQuitRequested && process.platform !== 'darwin') receiveExternalFiles(intakePaths(process.argv.slice(process.defaultApp ? 2 : 1), process.cwd()));
if (!gotTheLock || installerQuitRequested) {
  app.quit();
}

if (process.defaultApp) {
  if (process.argv.length >= 2) {
    app.setAsDefaultProtocolClient('xopc', process.execPath, [process.argv[1]!]);
  }
} else {
  app.setAsDefaultProtocolClient('xopc');
}

function handleDeepLink(url: string): boolean {
  const target = xopcDeepLinkTarget(url);
  if (!target) {
    console.warn('[main] Invalid xopc deep link');
    return false;
  }
  if (
    target.focusOnlyWhenReady &&
    mainWindowNavigationReady &&
    mainWindow &&
    !mainWindow.isDestroyed()
  ) {
    focusOrCreateMainWindow();
    return true;
  }
  pendingMainWindowNavigation = target.route;
  if (app.isReady()) navigateMainWindow(target.route);
  return true;
}

if (process.platform === 'darwin') {
  app.on('open-url', (event, url) => {
    event.preventDefault();
    handleDeepLink(url);
  });
}

if (gotTheLock) {
  app.on('second-instance', (_event, commandLine, workingDirectory) => {
    if (isInstallerQuitRequest(commandLine, process.platform, app.isPackaged)) {
      void app.whenReady().then(() => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          if (mainWindow.isMinimized()) mainWindow.restore();
          mainWindow.show();
          mainWindow.focus();
        }
        app.quit();
      });
      return;
    }
    if (commandLine.includes('--screenshot')) {
      void app.whenReady().then(() => screenshotManager?.startCapture());
      return;
    }
    receiveExternalFiles(intakePaths(commandLine.slice(1), workingDirectory));
    const url = commandLine.find((arg) => arg.startsWith('xopc://'));
    if (url) handleDeepLink(url);

    if (mainWindow && !mainWindow.isDestroyed()) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    } else {
      createWindow();
    }
  });
}

/** True while `before-quit` has run so window `close` does not call `preventDefault` during a normal quit. */
let appIsQuitting = false;
let quitCleanupComplete = false;
let quitCleanupPromise: Promise<void> | null = null;


function approveAppQuit(): void {
  if (appQuitConfirmationGate.resolve(true)) app.quit();
}

async function evaluateAppQuit(): Promise<void> {
  let impact: Awaited<ReturnType<typeof getAppQuitImpact>>;
  try {
    impact = await getAppQuitImpact();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    appendElectronStartupLog(`quit impact check failed; continuing quit: ${message}`);
    approveAppQuit();
    return;
  }

  if (!impact.shouldConfirm) {
    approveAppQuit();
    return;
  }

  const copy = currentMenuMessages().quitConfirmation;
  const title = copy.title(impact.blockingCount, impact.taskTitle);
  const options = {
    type: 'warning' as const,
    title,
    message: title,
    detail: copy.detail,
    buttons: [copy.cancel, copy.quit],
    defaultId: 0,
    cancelId: 0,
    noLink: true,
  };
  const owner = mainWindow && !mainWindow.isDestroyed() ? mainWindow : null;
  try {
    const result = owner
      ? await dialog.showMessageBox(owner, options)
      : await dialog.showMessageBox(options);
    if (result.response === 1) approveAppQuit();
    else { appQuitConfirmationGate.resolve(false); }
  } catch (error) {
    appQuitConfirmationGate.resolve(false);
    const message = error instanceof Error ? error.message : String(error);
    appendElectronStartupLog(`quit confirmation failed: ${message}`);
  }
}

/** Track if gateway exited unexpectedly so we can show an error dialog. */
let gatewayExitedUnexpectedly = false;

/** Dev / unpackaged: window icon (Linux/Windows). Packaged apps use the bundle icon from electron-builder. */
const devWindowIcon = join(import.meta.dirname, '../../electron/resources/icon.png');

/**
 * Open published sites and off-origin http(s) links in the system browser instead of replacing
 * the app window / spawning an in-app BrowserWindow (e.g. chat markdown with target=_blank).
 */
function attachExternalUrlHandlers(win: BrowserWindow): void {
  const wc = win.webContents;
  const openExternal = (url: string) => {
    void shell.openExternal(url).catch((error) => {
      console.warn(`[main] Failed to open external URL: ${error instanceof Error ? error.message : String(error)}`);
    });
  };

  wc.setWindowOpenHandler((details) => {
    const decision = decideElectronNavigation(wc.getURL(), details.url);
    if (decision.kind === 'internal-deep-link') {
      handleDeepLink(decision.url);
    } else if (decision.kind === 'same-origin' && decision.route) {
      navigateMainWindow(decision.route);
    } else if (decision.kind === 'external-http') {
      openExternal(decision.url);
    }
    return { action: 'deny' };
  });

  wc.on('will-navigate', (event, navigationUrl) => {
    const decision = decideElectronNavigation(wc.getURL(), navigationUrl);
    if (decision.kind === 'same-origin' && !decision.route) return;

    event.preventDefault();
    if (decision.kind === 'internal-deep-link') {
      handleDeepLink(decision.url);
    } else if (decision.kind === 'same-origin' && decision.route) {
      navigateMainWindow(decision.route);
    } else if (decision.kind === 'external-http') {
      openExternal(decision.url);
    }
  });
}

async function loadMainWindowUrl(win: BrowserWindow, href: string): Promise<void> {
  await win.loadURL(href);
}

function shouldEmbedGateway(): boolean {
  if (process.env['ELECTRON_RENDERER_URL']) return false;
  const force = process.env['ELECTRON_EMBED_GATEWAY'] === '1';
  return app.isPackaged || force;
}

function buildStartupFailureMessage(detail: string): string {
  return (
    `Failed to start xopc.\n\n${detail}\n\n` +
    'The desktop app could not start its local service. If the configured port is occupied by another process, stop it or choose another local port, then restart.\n\n' +
    '(Developers: pnpm run build && pnpm run electron:vite:build && pnpm run electron:server:build && pnpm run electron:extensions:build)'
  );
}

function startupFailureFromError(error: unknown): GatewayStartupFailure {
  if (isGatewayStartupError(error)) {
    return error.failure;
  }
  const message = error instanceof Error ? error.message : String(error);
  return classifyGatewayStartupFailure({ message });
}

function enrichStartupFailureForElectron(failure: GatewayStartupFailure): GatewayStartupFailure {
  const paths = getElectronUserPaths();
  return enrichGatewayStartupFailure(failure, {
    configPath: paths.configPath,
    stateDir: paths.stateDir,
    dbPath: join(paths.stateDir, 'xopc.db'),
    appRelease: app.getVersion(),
    isPackaged: app.isPackaged,
  });
}

async function loadStartupRecoveryPage(
  win: BrowserWindow,
  failure: GatewayStartupFailure,
): Promise<void> {
  currentStartupFailure = enrichStartupFailureForElectron(failure);
  appendElectronStartupLog(`startup recovery kind=${currentStartupFailure.kind} message=${currentStartupFailure.message}`);
  await loadMainWindowUrl(win, getStartupRecoveryPageDataUrl(getElectronShellLanguage(), currentStartupFailure));
}

function assertStartupRecoveryRenderer(event: IpcMainInvokeEvent): void {
  if (!currentStartupFailure || !mainWindow || mainWindow.isDestroyed()) {
    throw new Error('No startup recovery session is active');
  }
  if (event.sender !== mainWindow.webContents) {
    throw new Error('IPC denied from non-recovery renderer');
  }
}

async function collectStartupSupportReport(): Promise<string> {
  if (!currentStartupFailure) throw new Error('No startup recovery session is active');
  const { collectSupportReport } = await import('../src/support/collect-support-report.js');
  const paths = getElectronUserPaths();
  const report = await collectSupportReport({
    problem: `Gateway startup failed: ${currentStartupFailure.message}`,
    occurredAt: new Date().toISOString(),
    clientContext: {
      rendererError: JSON.stringify(currentStartupFailure, null, 2),
      surface: 'electron',
    },
  }, {
    paths: {
      configPath: paths.configPath,
      stateDir: paths.stateDir,
      workspaceDir: paths.workspacePath,
    },
  });
  return report.markdown;
}

function registerStartupRecoveryIpc(): void {
  ipcMain.handle('startup:get-diagnostic', (event) => {
    assertStartupRecoveryRenderer(event);
    return currentStartupFailure;
  });

  ipcMain.handle('startup:copy-diagnostic', async (event) => {
    assertStartupRecoveryRenderer(event);
    try {
      await clipboard.writeText(await collectStartupSupportReport());
      return { ok: true };
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : String(error) };
    }
  });

  ipcMain.handle('startup:open-data-dir', async (event) => {
    assertStartupRecoveryRenderer(event);
    const target = currentStartupFailure?.stateDir ?? getElectronUserPaths().stateDir;
    const message = await shell.openPath(target);
    return message ? { ok: false, message } : { ok: true };
  });

  ipcMain.handle('startup:get-update-status', (event) => {
    assertStartupRecoveryRenderer(event);
    return getUpdateStatus();
  });

  ipcMain.handle('startup:check-update', (event) => {
    assertStartupRecoveryRenderer(event);
    if (!app.isPackaged) {
      return {
        ok: false,
        message: 'Auto-update is only available in packaged desktop builds. Rebuild this development checkout, then retry.',
      };
    }
    checkForUpdates(true);
    return { ok: true };
  });

  ipcMain.handle('startup:quit-and-install', (event) => {
    assertStartupRecoveryRenderer(event);
    quitAndInstall();
    return { ok: true };
  });

  ipcMain.handle('startup:retry-gateway', async (event) => {
    assertStartupRecoveryRenderer(event);
    if (!shouldEmbedGateway()) {
      return { ok: false, message: 'Embedded gateway is not active in this session.' };
    }
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win || win.isDestroyed()) {
      return { ok: false, message: 'Recovery window is no longer available.' };
    }
    try {
      const load = await resolveWindowLoad();
      if (load.kind !== 'url') {
        return { ok: false, message: 'Embedded gateway did not return a gateway URL.' };
      }
      currentStartupFailure = null;
      appendElectronStartupLog(`startup recovery retry succeeded url=${redactUrlForLog(load.href)}`);
      if (isEmbeddedGatewayLoopbackUrl(load.href)) {
        lastGatewayConsoleHref = load.href;
      }
      await loadMainWindowUrl(win, load.href);
      markMainWindowNavigationReady(win);
      return { ok: true };
    } catch (err) {
      const failure = startupFailureFromError(err);
      await loadStartupRecoveryPage(win, failure);
      return { ok: false, message: failure.message };
    }
  });
}

if (gotTheLock) {
  // Recovery pages can be created by deep-link or second-instance events before
  // the async ready callback has completed normal application initialization.
  registerStartupRecoveryIpc();
}

export function proxyUrlFromElectronSpec(spec: string): string | undefined {
  for (const entry of spec.split(';')) {
    const match = entry.trim().match(/^(?:PROXY|HTTPS?)\s+(.+)$/i);
    if (!match?.[1]) continue;
    try {
      const url = new URL(`http://${match[1].trim()}`);
      if (!url.hostname || !url.port) continue;
      return url.toString();
    } catch {
      // Try the next proxy returned by Chromium.
    }
  }
  return undefined;
}

async function resolveVoiceModelProxyUrl(): Promise<string | undefined> {
  if (
    process.env.HTTPS_PROXY
    || process.env.https_proxy
    || process.env.HTTP_PROXY
    || process.env.http_proxy
  ) {
    return undefined;
  }
  try {
    const spec = await session.defaultSession.resolveProxy('https://huggingface.co');
    return proxyUrlFromElectronSpec(spec);
  } catch {
    return undefined;
  }
}

let desktopTransport: DesktopGatewayTransport | undefined;
let desktopSettings: DesktopGatewaySettings;
let desktopGatewayData: DesktopGatewaySettingsData | undefined;
let activeGateway: DesktopGatewayTarget | undefined;
let gatewayConnectionError: string | undefined;
let gatewaySwitching = false;
let gatewayRevision = 0;
const desktopFileRoots: string[] = [];

async function initializeDesktopGateway(): Promise<void> {
  if (desktopTransport) return;
  desktopSettings = new DesktopGatewaySettings(join(app.getPath('userData'), 'desktop-gateway.json'), {
    encrypt: async value => {
      if (!await safeStorage.isAsyncEncryptionAvailable()) throw new Error('Gateway credentials require the OS keychain');
      return safeStorage.encryptStringAsync(value);
    },
    decrypt: async value => (await safeStorage.decryptStringAsync(value)).result,
  });
  desktopGatewayData = await desktopSettings.read();
  desktopFileRoots.push(app.getPath('userData'), getElectronUserPaths().workspacePath);
  const assets = app.isPackaged ? join(process.resourcesPath, 'app.asar.unpacked/dist/gateway/static/root')
    : join(import.meta.dirname, '../../dist/gateway/static/root');
  desktopTransport = new DesktopGatewayTransport(assets);
  await desktopTransport.start(desktopGatewayData.uiPort);
  desktopGatewayData = { ...desktopGatewayData, uiPort: Number(new URL(desktopTransport.origin).port) };
  await desktopSettings.write(desktopGatewayData);
  setTrustedDesktopOrigin(desktopTransport.origin);
}

async function selectDesktopGateway(data: DesktopGatewaySettingsData, reportProgress: StartupProgressReporter = () => {}): Promise<void> {
  let target: DesktopGatewayTarget;
  let localRoots: string[] | undefined;
  if (data.mode === 'remote') {
    const remote = await desktopSettings.remote(data);
    const upstream = new RemoteGatewayUpstream({ ...remote, transport: remote.origin.startsWith('https:') ? 'direct' : 'ssh', identity: data.remote?.identity });
    try {
      const identity = await upstream.authenticate();
      await assertGatewayCompatibility(remote);
      data = { ...data, remote: { ...data.remote!, identity } };
    } finally { upstream.close(); }
    target = { ...remote, scope: remote.origin };
  } else {
    await resolveLocalWindowLoad(reportProgress);
    if (!getGatewayConnection()) {
      const config = await ensureGatewayConfigForElectron(getElectronUserPaths());
      registerGatewayConnection({ port: config.port, token: config.token });
    }
    const local = getGatewayConnection();
    if (!local) throw new Error('Local Gateway is unavailable');
    localRoots = (await ensureGatewayConfigForElectron(getElectronUserPaths())).fileIpcRoots;
    target = { origin: localGatewayOrigin(local), token: local.token, scope: 'local' };
  }
  // Stop every native invocation and old realtime connection before changing authority.
  await desktopEndpointHost?.close();
  if (data.mode === 'remote') { stopTunnelStatusPolling(); await stopGatewayProcessAndWait(); }
  if (localRoots) desktopFileRoots.splice(0, desktopFileRoots.length, ...localRoots);
  resetAllTerminals();
  desktopTransport!.select(target);
  activeGateway = target;
  setSelectedDesktopGateway(target);
  desktopGatewayData = data;
  gatewayRevision += 1;
  await desktopSettings.write(data);
  desktopEndpointHost = new DesktopEndpointHost({ connection: () => activeGateway, window: () => mainWindow });
  void desktopEndpointHost.start();
  gatewayConnectionError = undefined;
}

async function resolveWindowLoad(reportProgress: StartupProgressReporter = () => {}): Promise<{ kind: 'url'; href: string; openDevTools: boolean }> {
  await initializeDesktopGateway();
  if (!activeGateway) {
    try { await selectDesktopGateway(desktopGatewayData!, reportProgress); }
    catch (error) {
      if (desktopGatewayData?.mode !== 'remote') throw error;
      gatewayConnectionError = error instanceof Error ? error.message : String(error);
    }
  }
  return { kind: 'url', href: desktopTransport!.origin + '/?gateway=' + gatewayRevision + '#/chat', openDevTools: false };
}

async function resolveLocalWindowLoad(reportProgress: StartupProgressReporter = () => {}): Promise<
  { kind: 'url'; href: string; openDevTools: boolean } | { kind: 'file'; path: string }
> {
  const devUrl = process.env['ELECTRON_RENDERER_URL'];
  if (devUrl) {
    return { kind: 'url', href: devUrl, openDevTools: true };
  }

  if (shouldEmbedGateway()) {
    reportProgress({ phase: 'preparing-workspace' });
    const paths = getElectronUserPaths();
    const { port, token, bind, bindHost } = await ensureGatewayConfigForElectron(paths);
    if (!getGatewayConnection() || getGatewayConnection()!.port !== port || getGatewayConnection()!.token !== token) registerGatewayConnection({ port, token });
    // Browser-extension artifacts and the Native Messaging enrollment host are
    // installed/repaired inside the gateway subprocess (see
    // gateway/service.ts → ensureBrowserExtensionOnStartup). Main does not import src/.
    try {
      const proxyUrl = await resolveVoiceModelProxyUrl();
      const spawnOpts: GatewayProcessOptions = {
        configPath: paths.configPath,
        workspacePath: paths.workspacePath,
        port,
        bind,
        ...(proxyUrl ? { proxyUrl } : {}),
        onUnexpectedExit: (code, signal) => {
          gatewayExitedUnexpectedly = true;
          console.error(`[main] Gateway recovery failed: code=${code}, signal=${signal}`);

          if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send('gateway:exited', { code, signal });
          } else {
            void dialog.showErrorBox(
              'xopc stopped',
              `The local service stopped (exit code: ${code ?? 'unknown'}, signal: ${signal ?? 'none'}).\n\n` +
                'Restart the application.',
            );
          }
        },
      };
      reportProgress({ phase: 'checking-core' });
      const startupMode = await resolveGatewayStartupMode({ port, token, bindHost });
      if (startupMode === 'spawn') {
        reportProgress({ phase: 'starting-core' });
        if (!isCliBundlePresent()) {
          throw new Error(`Embedded gateway bundle is missing: ${resolveCliEntry()}`);
        }
        const child = spawnGatewayProcess(spawnOpts);
        reportProgress({ phase: 'connecting-assistant' });
        const readyPort = await waitForGatewayReady(port, token, child);
        registerEmbeddedGatewayRuntime({ ...spawnOpts, port: readyPort, authToken: token }, child);
      } else {
        registerGatewayConnection({ port, token });
      }
      setEmbeddedGatewayCredentials(port, token);
      void maybeAutoStartTunnel();
      startTunnelStatusPolling();
      reportProgress({ phase: 'opening-workspace' });
      const u = new URL(`${localGatewayOrigin({ port })}/`);
      u.hash = '#/chat';
      return { kind: 'url', href: u.toString(), openDevTools: false };
    } catch (e) {
      stopGatewayProcess();
      throw e;
    }
  }

  return { kind: 'file', path: join(import.meta.dirname, '../renderer/index.html') };
}

/** Send navigate IPC once the window can receive it (handles tray actions after window was closed). */
function navigateMainWindow(hashPath: string): void {
  const path = hashPath.startsWith('/') ? hashPath : `/${hashPath}`;
  pendingMainWindowNavigation = path;
  const needNew = !mainWindow || mainWindow.isDestroyed();
  if (needNew) {
    createWindow();
  }
  const win = mainWindow;
  if (!win || win.isDestroyed()) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
  if (!mainWindowNavigationReady) return;
  pendingMainWindowNavigation = null;
  win.webContents.send('menu:navigate', path);
}

function markMainWindowNavigationReady(win: BrowserWindow): void {
  if (win.isDestroyed() || win !== mainWindow) return;
  mainWindowNavigationReady = true;
  if (!pendingMainWindowNavigation) return;
  const path = pendingMainWindowNavigation;
  pendingMainWindowNavigation = null;
  win.webContents.send('menu:navigate', path);
}

function focusOrCreateMainWindow(): void {
  if (!mainWindow || mainWindow.isDestroyed()) {
    createWindow();
    return;
  }
  if (mainWindow.isMinimized()) {
    mainWindow.restore();
  }
  mainWindow.show();
  mainWindow.focus();
}

function handleVoiceInputSystemHotkey(event: VoiceHotkeyEvent): void {
  if (!mainWindow || mainWindow.isDestroyed()) {
    createWindow();
  }
  const win = mainWindow;
  if (!win || win.isDestroyed()) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
  const send = () => {
    if (!win.isDestroyed()) win.webContents.send('voice-input:hotkey', event.action);
  };
  if (win.webContents.isLoading()) {
    win.webContents.once('did-finish-load', send);
  } else {
    send();
  }
}

function resolveDesktopPetUrl(): string | null {
  const rendererUrl = process.env['ELECTRON_RENDERER_URL'];
  const baseHref = rendererUrl || lastGatewayConsoleHref;
  if (!baseHref) return null;
  try {
    const u = new URL(baseHref);
    u.hash = '#/desktop-pet';
    return u.toString();
  } catch {
    return null;
  }
}

function createWindow(): void {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.focus();
    return;
  }

  const initialWindowState = resolveInitialMainWindowState();
  const isDark = nativeTheme.shouldUseDarkColors;
  const win = new BrowserWindow({
    ...initialWindowState.bounds,
    minWidth: MAIN_WINDOW_MIN_WIDTH,
    minHeight: MAIN_WINDOW_MIN_HEIGHT,
    /** Allows renderer `Element.requestFullscreen()` (file preview) like Chromium. */
    fullscreenable: true,
    backgroundColor: isDark ? DARK_WINDOW_BACKGROUND : LIGHT_WINDOW_BACKGROUND,
    ...browserWindowChromeOptions(isDark),
    ...(!app.isPackaged && existsSync(devWindowIcon) ? { icon: devWindowIcon } : {}),
    webPreferences: {
      preload: join(import.meta.dirname, '../preload/index.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      ...(win32DisableSandbox ? { sandbox: false } : {}),
    },
  });

  mainWindow = win;
  const visibilityChanged = () => desktopEndpointHost?.visibilityChanged();
  win.on('hide', visibilityChanged);
  win.on('minimize', visibilityChanged);
  win.on('blur', visibilityChanged);
  win.on('focus', visibilityChanged);
  win.on('show', visibilityChanged);
  win.on('restore', visibilityChanged);
  win.webContents.on('render-process-gone', () => { void desktopEndpointHost?.broker.stop(); });
  mainWindowNavigationReady = false;
  registerMainWindowStatePersistence(win);
  if (initialWindowState.isMaximized) {
    win.maximize();
  }

  if (process.platform === 'darwin') {
    applyDarwinWindowButtonPosition(win);
    win.once('ready-to-show', () => {
      applyDarwinWindowButtonPosition(win);
    });
    win.on('enter-full-screen', () => {
      try {
        win.setWindowButtonPosition(null);
      } catch {
        /* ignore */
      }
    });
    win.on('leave-full-screen', () => {
      applyDarwinWindowButtonPosition(win);
    });
  }

  // Notify renderer of OS-level fullscreen changes so the file-preview pane can sync its UI state.
  win.on('enter-full-screen', () => {
    if (!win.isDestroyed()) {
      win.webContents.send('window:fullscreen-changed', true);
    }
  });
  win.on('leave-full-screen', () => {
    if (!win.isDestroyed()) {
      win.webContents.send('window:fullscreen-changed', false);
    }
  });

  const menuMessages = currentMenuMessages();
  Menu.setApplicationMenu(
    buildAppMenu(win, menuMessages, {
      gatewaySettings: () => navigateMainWindow('/settings/gateway'),
      screenshot: () => {
        void screenshotManager?.startCapture();
      },
    }),
  );
  if (process.platform === 'win32') {
    win.setMenuBarVisibility(false);
  }

  const trayIconDir = app.isPackaged
    ? join(process.resourcesPath, 'resources')
    : join(import.meta.dirname, '../../electron/resources');
  createTray(
    trayIconDir,
    {
      showWindow: () => {
        focusOrCreateMainWindow();
      },
      navigate: (hashPath) => {
        navigateMainWindow(hashPath);
      },
      screenshot: () => {
        void screenshotManager?.startCapture();
      },
      openDevTools: () => {
        focusOrCreateMainWindow();
        toggleMainWindowDevTools(mainWindow);
      },
      toggleDesktopPet: () => {
        void toggleDesktopPet();
      },
      openDesktopPetSettings: () => {
        navigateMainWindow('/settings/desktop-pet');
      },
      quit: () => {
        app.quit();
      },
      stopComputer: () => { void desktopEndpointHost?.stopControl(); },
    },
    menuMessages,
  );

  void import('./update-preferences.js').then(async ({ automaticDesktopUpdatesEnabled }) => {
    const automaticUpdates = await automaticDesktopUpdatesEnabled();
    if (!win.isDestroyed()) initAutoUpdater(win, { automaticUpdates });
  });

  appendWindowLifecycleLog(win, 'created');

  if (debugWindowLifecycle) {
    win.webContents.on('console-message', (_event, level, message, line, sourceId) => {
      appendElectronStartupLog(`renderer console level=${level} source=${sourceId}:${line} ${message}`);
    });
  }

  win.webContents.on('preload-error', (_event, preloadPath, error) => {
    appendElectronStartupLog(
      `preload-error path=${preloadPath} name=${error.name} message=${error.message} stack=${error.stack ?? ''}`,
    );
  });

  win.webContents.on('did-start-loading', () => {
    appendWindowLifecycleLog(win, 'did-start-loading');
  });

  win.webContents.on('dom-ready', () => {
    appendWindowLifecycleLog(win, 'dom-ready');
  });

  win.webContents.on('did-stop-loading', () => {
    appendWindowLifecycleLog(win, 'did-stop-loading');
  });

  win.webContents.on('did-start-navigation', (_event, navigationUrl, isSameDocument, isMainFrame) => {
    if (!isMainFrame) return;
    appendWindowLifecycleLog(
      win,
      'did-start-navigation',
      `target=${redactUrlForLog(navigationUrl)} sameDocument=${isSameDocument}`,
    );
  });

  win.webContents.on('did-navigate', (_event, navigationUrl) => {
    appendWindowLifecycleLog(win, 'did-navigate', `target=${redactUrlForLog(navigationUrl)}`);
  });

  win.webContents.on('did-frame-finish-load', (_event, isMainFrame) => {
    if (!isMainFrame) return;
    appendWindowLifecycleLog(win, 'did-frame-finish-load');
  });

  win.webContents.on('did-fail-load', (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
    if (!isMainFrame) return;
    const msg = `did-fail-load code=${errorCode} desc=${errorDescription} url=${redactUrlForLog(validatedURL)} ${windowStateForLog(win)}`;
    console.error(`[main] Window failed to load (${errorCode} ${errorDescription}): ${validatedURL}`);
    appendElectronStartupLog(msg);
    if (shouldAutoOpenDevTools()) {
      openMainWindowDevTools(win);
    }
  });

  win.webContents.on('render-process-gone', (_event, details) => {
    const msg =
      `render-process-gone reason=${details.reason} exitCode=${details.exitCode} ` +
      `${windowStateForLog(win)} crashReporter=${crashReporterStarted} crashDumps=${app.getPath('crashDumps')}`;
    console.error(`[main] Renderer process gone: ${details.reason} (exitCode=${details.exitCode})`);
    appendElectronStartupLog(msg);
    if (!appIsQuitting && details.reason === 'crashed') {
      if (!rendererCrashReloadAttempted) {
        rendererCrashReloadAttempted = true;
        appendElectronStartupLog('renderer crash recovery: reloading main window once');
        setTimeout(() => {
          if (!win.isDestroyed()) {
            win.reload();
          }
        }, 500);
      } else {
        appendElectronStartupLog('renderer crash recovery: showing diagnostic page after repeated crash');
        const externalHref = lastGatewayConsoleHref || win.webContents.getURL();
        const canOpenExternal = isEmbeddedGatewayLoopbackUrl(externalHref);
        if (openBrowserOnRendererCrash && canOpenExternal && !rendererCrashExternalOpened) {
          rendererCrashExternalOpened = true;
          appendElectronStartupLog(
            `renderer crash fallback: opening default browser url=${redactUrlForLog(externalHref)}`,
          );
          void shell.openExternal(externalHref).catch((err) => {
            const em = err instanceof Error ? err.message : String(err);
            appendElectronStartupLog(`renderer crash fallback openExternal failed: ${em}`);
          });
        } else if (openBrowserOnRendererCrash && !canOpenExternal) {
          appendElectronStartupLog(
            `renderer crash fallback skipped: non-loopback url=${redactUrlForLog(externalHref)}`,
          );
        }
        setTimeout(() => {
          if (!win.isDestroyed()) {
            void win
              .loadURL(
                getRendererCrashPageDataUrl(getElectronShellLanguage(), msg, {
                  openedExternal: openBrowserOnRendererCrash && canOpenExternal,
                }),
              )
              .catch((err) => {
                const em = err instanceof Error ? err.message : String(err);
                appendElectronStartupLog(`renderer crash diagnostic page failed: ${em}`);
              });
          }
        }, 500);
      }
    }
    if (shouldAutoOpenDevTools()) {
      setImmediate(() => openMainWindowDevTools(win));
    }
  });

  win.webContents.on('did-finish-load', () => {
    appendWindowLifecycleLog(win, 'did-finish-load');
  });

  const keepWindowsAppRunning = (): void => {
    if (win.isDestroyed()) return;
    if (hasSystemTray()) win.hide();
    else win.minimize();
  };
  let windowsClosePending = false;

  win.on('close', (e) => {
    if (appIsQuitting) {
      return;
    }
    if (process.platform === 'win32') {
      e.preventDefault();
      if (windowsClosePending) return;
      windowsClosePending = true;
      void (async () => {
        try {
          const impact = await getAppQuitImpact();
          if (win.isDestroyed()) return;
          if (!impact.shouldConfirm) {
            keepWindowsAppRunning();
            return;
          }

          const copy = currentMenuMessages().quitConfirmation;
          const title = copy.title(impact.blockingCount, impact.taskTitle);
          const result = await dialog.showMessageBox(win, {
            type: 'warning',
            title,
            message: title,
            detail: copy.closeDetail,
            buttons: [copy.cancel, copy.background, copy.quit],
            defaultId: 1,
            cancelId: 0,
            noLink: true,
          });
          if (win.isDestroyed()) return;
          if (result.response === 1) keepWindowsAppRunning();
          if (result.response === 2) {
            bypassNextAppQuitConfirmation();
            app.quit();
          }
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          appendElectronStartupLog(`Windows window close check failed: ${message}`);
          keepWindowsAppRunning();
        } finally {
          windowsClosePending = false;
        }
      })();
      return;
    }
    if (shouldKeepAppInBackground() && !(app.isPackaged && hasPendingInstall())) {
      e.preventDefault();
      win.hide();
      return;
    }
    e.preventDefault();
    app.quit();
  });

  win.on('closed', () => {
    mainWindow = null;
    mainWindowNavigationReady = false;
    desktopEndpointHost?.visibilityChanged();
  });

  let externalUrlHandlersAttached = false;
  const attachExternalUrlHandlersOnce = (): void => {
    if (externalUrlHandlersAttached || win.isDestroyed()) return;
    externalUrlHandlersAttached = true;
    attachExternalUrlHandlers(win);
  };

  void (async () => {
    const embed = shouldEmbedGateway();
    try {
      if (embed || app.isPackaged) {
        await loadMainWindowUrl(
          win,
          getLoadingPageDataUrl(getElectronShellLanguage(), getElectronShellThemePreference()),
        );
      }
      const load = await resolveWindowLoad((detail) => {
        if (!win.isDestroyed()) {
          win.webContents.send('startup:progress', detail);
        }
      });
      if (gatewayExitedUnexpectedly) {
        return;
      }
      // Let the embedded startup page complete its short exit transition before replacing
      // the document. This only runs for embedded/package startup, never the Vite dev renderer.
      if (embed && load.kind === 'url') {
        await new Promise((resolve) => setTimeout(resolve, 140));
      }
      if (load.kind === 'url') {
        appendElectronStartupLog(`loading gateway url=${redactUrlForLog(load.href)}`);
        if (isEmbeddedGatewayLoopbackUrl(load.href)) {
          lastGatewayConsoleHref = load.href;
        }
        await loadMainWindowUrl(win, load.href);
        if (load.openDevTools || shouldAutoOpenDevTools()) {
          openMainWindowDevTools(win);
        }
      }
      // Install link guards only after the first document is loaded. Startup uses main-process
      // loadURL (data: loading page → loopback gateway SPA); deferring avoids any chance that
      // will-navigate / window.open handlers interfere with that transition on Windows.
      attachExternalUrlHandlersOnce();
      markMainWindowNavigationReady(win);
      void maybeShowDesktopPetOnStartup();
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (embed && !win.isDestroyed()) {
        await loadStartupRecoveryPage(win, startupFailureFromError(e));
        attachExternalUrlHandlersOnce();
        return;
      }
      void dialog.showErrorBox('xopc', buildStartupFailureMessage(msg));
      bypassNextAppQuitConfirmation();
      app.quit();
    }
  })();
}

app.whenReady().then(async () => {
  if (!gotTheLock || installerQuitRequested) return;

  const canEnterFullscreen = (contents: WebContents | null, isMainFrame: boolean) =>
    isMainFrame && contents !== null && contents === mainWindow?.webContents
    && isTrustedElectronRendererUrl(contents.getURL());

  // Align Chromium media / screen capture with OS privacy before granting renderer access.
  session.defaultSession.setPermissionCheckHandler((webContents, permission, requestingOrigin, details) => {
    const trusted = isTrustedShellPermissionRequest([
      webContents?.getURL(),
      requestingOrigin,
      details.requestingUrl,
      details.securityOrigin,
      details.embeddingOrigin,
    ]);
    if (!trusted) return false;
    if (permission === 'fullscreen') return canEnterFullscreen(webContents, details.isMainFrame);
    if (permission === 'notifications') {
      return isShellNotificationGranted();
    }
    return isShellChromiumPermissionGranted(permission, details);
  });

  session.defaultSession.setPermissionRequestHandler((webContents, permission, callback, details) => {
    const requestingUrl = 'requestingUrl' in details ? details.requestingUrl : undefined;
    const securityOrigin = 'securityOrigin' in details ? details.securityOrigin : undefined;
    const trusted = isTrustedShellPermissionRequest([
      webContents.getURL(),
      requestingUrl,
      securityOrigin,
    ]);
    if (!trusted) {
      callback(false);
      return;
    }
    if (permission === 'fullscreen') {
      callback(canEnterFullscreen(webContents, details.isMainFrame));
      return;
    }
    if (permission === 'notifications') {
      callback(isShellNotificationGranted());
      return;
    }
    const mediaTypes = 'mediaTypes' in details ? details.mediaTypes : undefined;
    callback(isShellChromiumPermissionGranted(permission, { mediaTypes }));
  });

  // Enable OS system-audio loopback capture for trusted main-window online meeting recordings.
  session.defaultSession.setDisplayMediaRequestHandler((request, callback) => {
    const trustedMainFrame =
      Boolean(mainWindow)
      && request.frame?.top === mainWindow?.webContents.mainFrame
      && isTrustedShellPermissionRequest([mainWindow?.webContents.getURL(), request.securityOrigin])
      && isShellChromiumPermissionGranted('display-capture');
    if (!trustedMainFrame) {
      callback({});
      return;
    }
    void desktopCapturer
      .getSources({ types: ['screen'], thumbnailSize: { width: 1, height: 1 }, fetchWindowIcons: false })
      .then((sources) => {
        const primary = sources[0];
        if (!primary) {
          callback({});
          return;
        }
        callback({
          video: primary,
          ...(request.audioRequested ? { audio: 'loopback' } : {}),
        });
      })
      .catch(() => callback({}));
  });

  await initElectronShellPreferences();
  nativeTheme.themeSource = getElectronShellThemePreference();
  nativeTheme.on('updated', syncMainWindowNativeTheme);
  await initializeDesktopGateway();
  desktopEndpointHost = new DesktopEndpointHost({ connection: () => activeGateway, window: () => mainWindow });
  if (!globalShortcut.register('Control+Alt+Escape', () => { void desktopEndpointHost?.stopControl(); })) {
    console.warn('[Computer] Emergency shortcut unavailable; use the tray or settings Stop control.');
  }
  powerMonitor.on('lock-screen', () => { desktopEndpointHost?.setScreenLocked(true); });
  powerMonitor.on('unlock-screen', () => { desktopEndpointHost?.setScreenLocked(false); });
  powerMonitor.on('suspend', () => { void desktopEndpointHost?.stopControl(); });
  const assertMainRenderer = (event: IpcMainInvokeEvent) => {
    assertTrustedRenderer(event);
    if (event.sender !== mainWindow?.webContents || event.senderFrame !== mainWindow?.webContents.mainFrame) {
      throw new Error('IPC requires the main frame');
    }
  };
  ipcMain.handle('device-folders:status', (event) => {
    assertMainRenderer(event);
    return desktopEndpointHost?.deviceFolders();
  });
  ipcMain.handle('device-folders:change', (event, input: unknown) => {
    assertMainRenderer(event);
    return desktopEndpointHost?.changeDeviceFolder(input);
  });
  ipcMain.handle('device-capabilities:status', (event) => {
    assertMainRenderer(event);
    return desktopEndpointHost?.deviceCapabilities();
  });
  ipcMain.handle('device-capabilities:change', (event, input: unknown) => {
    assertMainRenderer(event);
    return desktopEndpointHost?.changeDeviceCapability(input);
  });
  ipcMain.handle('computer:status', (event) => { assertMainRenderer(event); return desktopEndpointHost?.snapshot(); });
  registerComputerPreviewIpc(() => desktopEndpointHost, assertMainRenderer);
  ipcMain.handle('computer:access', async (event) => { assertMainRenderer(event); return desktopEndpointHost?.computerAccess(); });
  ipcMain.handle('computer:set-all-app-access', async (event, allowed: boolean) => {
    assertMainRenderer(event);
    if (typeof allowed !== 'boolean') throw new Error('Invalid computer access request');
    return desktopEndpointHost?.setComputerAllAppAccess(allowed);
  });
  ipcMain.handle('computer:set-app-access', async (event, appId: string, allowed: boolean) => {
    assertMainRenderer(event);
    if (typeof appId !== 'string' || typeof allowed !== 'boolean') throw new Error('Invalid computer access request');
    return desktopEndpointHost?.setComputerAppAccess(appId, allowed);
  });
  ipcMain.handle('computer:stop', async (event) => { assertMainRenderer(event); await desktopEndpointHost?.stopControl(); return { ok: true }; });
  ipcMain.handle('computer:reenroll', async (event) => { assertMainRenderer(event); await desktopEndpointHost?.reenroll(); return desktopEndpointHost?.snapshot(); });
  const fileIpcRoots = desktopFileRoots;
  registerFileIpc(ipcMain, { allowedRoots: fileIpcRoots });
  const intakeGuard = (event: IpcMainInvokeEvent) => {
    assertTrustedRenderer(event);
    if (event.sender !== mainWindow?.webContents || event.senderFrame !== event.sender.mainFrame) throw new Error('Intake requires the main window');
  };
  ipcMain.handle('intake:list', event => { intakeGuard(event); return externalIntake.list(); });
  ipcMain.handle('intake:read', (event, id: string, itemId: string) => { intakeGuard(event); return externalIntake.read(id, itemId); });
  ipcMain.handle('intake:target', (event, id: string, scope: string, conversationId: string) => { intakeGuard(event); return externalIntake.target(id, scope, conversationId); });
  ipcMain.handle('intake:release', (event, id: string, scope: string) => { intakeGuard(event); return externalIntake.release(id, scope); });
  ipcMain.handle('intake:remove', (event, id: string) => { intakeGuard(event); return externalIntake.remove(id); });
  registerSearchIpc(ipcMain, { allowedRoots: fileIpcRoots });
  registerAgentIpc(ipcMain);
  registerBrowserIpc(ipcMain, () => mainWindow);
  registerTerminalIpc(ipcMain);
  registerUnderstandingSourcesIpc(ipcMain);
  registerSystemSettingsIpc(ipcMain, {
    onLanguageChanged: (language) => {
      refreshElectronMenus(language);
    },
    onThemeChanged: (theme) => {
      nativeTheme.themeSource = theme;
      syncMainWindowNativeTheme();
    },
    isMainWindowFocused: () => Boolean(
      mainWindow
      && !mainWindow.isDestroyed()
      && mainWindow.isVisible()
      && !mainWindow.isMinimized()
      && mainWindow.isFocused(),
    ),
    navigateMainWindow,
  });
  initDesktopPetWindow({
    resolveUrl: resolveDesktopPetUrl,
    openMainWindow: (hashPath) => {
      if (hashPath) {
        navigateMainWindow(hashPath);
      } else {
        focusOrCreateMainWindow();
      }
    },
    disableSandbox: win32DisableSandbox,
  });
  registerDesktopPetIpc(ipcMain);
  registerCronDisplayWakeIpc(ipcMain);
  registerUpdaterIpc(ipcMain);

  ipcMain.on('preload:ready', (event, payload: unknown) => {
    if (!debugWindowLifecycle) return;
    const href =
      payload && typeof payload === 'object' && 'href' in payload && typeof payload.href === 'string'
        ? payload.href
        : event.sender.getURL();
    appendElectronStartupLog(`preload ready url=${redactUrlForLog(href || 'about:blank')}`);
  });

  ipcMain.on('preload:dom-content-loaded', (event, payload: unknown) => {
    if (!debugWindowLifecycle) return;
    const href =
      payload && typeof payload === 'object' && 'href' in payload && typeof payload.href === 'string'
        ? payload.href
        : event.sender.getURL();
    appendElectronStartupLog(`preload dom-content-loaded url=${redactUrlForLog(href || 'about:blank')}`);
  });

  ipcMain.handle('clipboard:write-text', async (_event, text: unknown) => {
    if (typeof text !== 'string' || !text) return false;
    await clipboard.writeText(text);
    return true;
  });

  ipcMain.handle('clipboard:read-text', () => clipboard.readText());

  ipcMain.handle('shell:open-external-url', async (event, rawUrl: unknown) => {
    assertTrustedRenderer(event);
    try {
      await shell.openExternal(normalizeExternalHttpUrl(rawUrl));
      return { ok: true as const };
    } catch (error) {
      return {
        ok: false as const,
        error: error instanceof Error ? error.message : 'Failed to open the system browser',
      };
    }
  });

  ipcMain.handle('menu:get-model', (event) => {
    assertTrustedRenderer(event);
    return buildAppMenuModel(currentMenuMessages(), process.platform);
  });

  ipcMain.handle('menu:invoke', (event, actionId: unknown) => {
    assertTrustedRenderer(event);
    if (typeof actionId !== 'string' || !actionId) {
      return { ok: false as const, error: 'UNKNOWN_MENU_ACTION' as const };
    }
    const win = BrowserWindow.fromWebContents(event.sender) ?? mainWindow;
    if (!win || win.isDestroyed()) {
      return { ok: false as const, error: 'UNKNOWN_MENU_ACTION' as const };
    }
    return invokeAppMenuAction(win, actionId, {
      gatewaySettings: () => navigateMainWindow('/settings/gateway'),
      screenshot: () => {
        void screenshotManager?.startCapture();
      },
    });
  });

  ipcMain.handle('window:fullscreen-enter', () => {
    const win = BrowserWindow.getFocusedWindow();
    if (win) win.setFullScreen(true);
  });

  ipcMain.handle('window:fullscreen-exit', () => {
    const win = BrowserWindow.getFocusedWindow();
    if (win) win.setFullScreen(false);
  });

  ipcMain.handle('window:fullscreen-toggle', () => {
    const win = BrowserWindow.getFocusedWindow();
    if (win) win.setFullScreen(!win.isFullScreen());
  });

  ipcMain.handle('window:fullscreen-is', () => {
    const win = BrowserWindow.getFocusedWindow();
    return win ? win.isFullScreen() : false;
  });

  ipcMain.handle('gateway:restart', async (event) => {
    assertTrustedRenderer(event);
    if (!shouldEmbedGateway() || desktopGatewayData?.mode === 'remote') {
      return { ok: false, message: 'The selected Gateway is managed on its server.' };
    }
    try {
      const paths = getElectronUserPaths();
      const { port, token } = await restartEmbeddedGatewayFromSavedConfig({
        configPath: paths.configPath,
        workspacePath: paths.workspacePath,
        resolveCredentials: () => ensureGatewayConfigForElectron(paths),
      });
      setEmbeddedGatewayCredentials(port, token);
      await desktopEndpointHost?.close();
      activeGateway = { origin: localGatewayOrigin({ port }), token, scope: 'local' };
      setSelectedDesktopGateway(activeGateway);
      desktopTransport?.select(activeGateway);
      desktopEndpointHost = new DesktopEndpointHost({ connection: () => activeGateway, window: () => mainWindow });
      void desktopEndpointHost.start();
      return { ok: true, token: desktopTransport?.credential ?? token, port };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return { ok: false, message };
    }
  });

  ipcMain.handle('gateway:connection', (event) => {
    assertMainRenderer(event);
    return { mode: desktopGatewayData?.mode ?? 'local', origin: activeGateway?.origin,
      remoteOrigin: desktopGatewayData?.remote?.origin ?? '', hasCredential: !!desktopGatewayData?.remote,
      endpointConnected: desktopEndpointHost?.snapshot().connected ?? false, error: gatewayConnectionError };
  });
  ipcMain.handle('gateway:switch', async (event, input: unknown) => {
    assertMainRenderer(event);
    if (gatewaySwitching) return { ok: false, error: 'Gateway switch already in progress' };
    gatewaySwitching = true;
    try {
      const value = input as { mode?: unknown; origin?: unknown; credential?: unknown };
      if (!value || !['local', 'remote'].includes(String(value.mode)) || Object.keys(value).some(key => !['mode', 'origin', 'credential'].includes(key))) throw new Error('Invalid Gateway configuration');
      if (value.mode === 'remote' && (typeof value.origin !== 'string' || value.credential !== undefined && typeof value.credential !== 'string')) throw new Error('Invalid Gateway configuration');
      const next = value.mode === 'local' ? { ...await desktopSettings.read(), mode: 'local' as const }
        : await desktopSettings.configure(value.origin as string, value.credential as string | undefined);
      await selectDesktopGateway(next);
      // Reload this same window to discard old Gateway caches and transient UI state.
      setTimeout(() => { if (mainWindow && !mainWindow.isDestroyed()) void loadMainWindowUrl(mainWindow, desktopTransport!.origin + '/?gateway=' + gatewayRevision + '#/chat'); }, 100);
      return { ok: true };
    } catch (error) { return { ok: false, error: error instanceof Error ? error.message : String(error) }; }
    finally { gatewaySwitching = false; }
  });
  ipcMain.handle('gateway:get-credential', (event) => {
    assertTrustedRenderer(event);
    return desktopTransport?.credential ?? getGatewayCredential();
  });
  ipcMain.handle('gateway:discover-cloud', async (event, input: unknown) => {
    assertMainRenderer(event);
    try {
      const value = (input && typeof input === 'object' ? input : {}) as { platformUrl?: unknown };
      if (value.platformUrl !== undefined && typeof value.platformUrl !== 'string') {
        throw new Error('Invalid platform URL');
      }
      const platformUrl = typeof value.platformUrl === 'string' ? value.platformUrl : undefined;
      const discovery = await discoverCloudCompanionTarget({
        ...(platformUrl !== undefined ? { platformUrl } : {}),
        resolveSavedCloudToken: async () =>
          (await getProviderAuthService().resolveApiKey('xopc-cloud')) ?? undefined,
      });
      return { ok: true as const, discovery };
    } catch (error) {
      return { ok: false as const, error: error instanceof Error ? error.message : String(error) };
    }
  });
  ipcMain.handle('gateway:connect-cloud', async (event, input: unknown) => {
    assertMainRenderer(event);
    if (gatewaySwitching) return { ok: false as const, error: 'Gateway switch already in progress' };
    gatewaySwitching = true;
    try {
      const value = (input && typeof input === 'object' ? input : {}) as {
        platformUrl?: unknown;
        credential?: unknown;
      };
      if (value.platformUrl !== undefined && typeof value.platformUrl !== 'string') {
        throw new Error('Invalid platform URL');
      }
      if (value.credential !== undefined && typeof value.credential !== 'string') {
        throw new Error('Invalid Gateway credential');
      }
      const platformUrl = typeof value.platformUrl === 'string' ? value.platformUrl : undefined;
      const explicitToken = typeof value.credential === 'string' ? value.credential.trim() : undefined;
      const discovery = await discoverCloudCompanionTarget({
        ...(platformUrl !== undefined ? { platformUrl } : {}),
        resolveSavedCloudToken: async () =>
          (await getProviderAuthService().resolveApiKey('xopc-cloud')) ?? undefined,
      });
      if (!discovery.managedRuntime || !discovery.brainOrigin) {
        return {
          ok: false as const,
          code: 'MANAGED_RUNTIME_UNAVAILABLE' as const,
          error: 'This XOPC Platform does not advertise a managed Cloud Brain runtime',
        };
      }
      const savedToken = explicitToken || (await getProviderAuthService().resolveApiKey('xopc-cloud'))?.trim();
      if (!savedToken) {
        return {
          ok: false as const,
          code: 'AUTH_REQUIRED' as const,
          consoleLoginUrl: discovery.consoleLoginUrl,
          error: 'Sign in to XOPC Cloud or enter an access token first',
        };
      }
      const next = await desktopSettings.configure(discovery.brainOrigin, savedToken);
      await selectDesktopGateway(next);
      setTimeout(() => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          void loadMainWindowUrl(mainWindow, desktopTransport!.origin + '/?gateway=' + gatewayRevision + '#/chat');
        }
      }, 100);
      return { ok: true as const, brainOrigin: discovery.brainOrigin, displayName: discovery.displayName };
    } catch (error) {
      return { ok: false as const, error: error instanceof Error ? error.message : String(error) };
    } finally {
      gatewaySwitching = false;
    }
  });

  registerTunnelPowerMonitor();
  startVoiceInputHotkey(handleVoiceInputSystemHotkey);

  const hotkey = process.platform === 'darwin' ? 'Command+Shift+Space' : 'Control+Shift+Space';
  const registered = globalShortcut.register(hotkey, () => {
    if (!mainWindow || mainWindow.isDestroyed()) {
      createWindow();
      return;
    }
    if (mainWindow.isVisible() && mainWindow.isFocused()) {
      mainWindow.hide();
    } else {
      mainWindow.show();
      mainWindow.focus();
    }
  });

  if (!registered) {
    console.warn(`[main] Failed to register global shortcut: ${hotkey}`);
  }

  const devToolsHotkey = devToolsGlobalShortcutAccelerator();
  const devToolsRegistered = globalShortcut.register(devToolsHotkey, () => {
    toggleMainWindowDevTools(mainWindow);
  });
  if (!devToolsRegistered) {
    console.warn(`[main] Failed to register global shortcut: ${devToolsHotkey}`);
  }

  screenshotManager = new ScreenshotManager({
    getMainWindow: () => mainWindow,
    focusOrCreateMainWindow,
    getGatewayTarget: () => activeGateway,
    assertMainRenderer,
    disableSandbox: win32DisableSandbox,
  });
  screenshotManager.registerIpc();

  stopScreenshotShortcut = registerScreenshotShortcut(
    () => mainWindow,
    assertMainRenderer,
    () => screenshotManager?.startCapture(),
  );

  appendElectronStartupLog(
    `app ready platform=${process.platform} packaged=${app.isPackaged} ` +
      `electron=${process.versions.electron} chrome=${process.versions.chrome} ` +
      `crashReporter=${crashReporterStarted} crashDumps=${app.getPath('crashDumps')}`,
  );
  if (process.platform === 'win32') {
    appendElectronStartupLog(
      `win32 stability flags gpu=${win32UseSoftwareRendering ? 'software' : 'default'} ` +
        `jit=${win32UseJitless ? 'jitless' : 'default'} ` +
        `sandbox=${win32DisableSandbox ? 'disabled' : 'default'} ` +
        `rendererCodeIntegrity=${win32DisableRendererCodeIntegrity ? 'disabled' : 'default'} ` +
        `nativeWinOcclusion=${win32DisableNativeWinOcclusion ? 'disabled' : 'default'}`,
    );
    appendElectronStartupLog(`gpu feature status=${JSON.stringify(app.getGPUFeatureStatus())}`);
  }

  app.on('child-process-gone', (_event, details) => {
    appendElectronStartupLog(
      `child-process-gone type=${details.type} reason=${details.reason} exitCode=${details.exitCode} ` +
        `serviceName=${details.serviceName ?? ''} name=${details.name ?? ''}`,
    );
  });

  createWindow();

  const startupLink = process.argv.find((arg) => arg.startsWith('xopc://'));
  if (startupLink) handleDeepLink(startupLink);
});

app.on('before-quit', (event) => {
  const canConfirm = app.isReady();
  const confirmationStep = appQuitConfirmationGate.begin(canConfirm);
  if (confirmationStep !== 'allow') {
    event.preventDefault();
    if (confirmationStep === 'evaluate') {
      void evaluateAppQuit();
    }
    return;
  }

  appIsQuitting = true;
  if (quitCleanupComplete) {
    return;
  }

  event.preventDefault();
  if (!quitCleanupPromise) {
    quitCleanupPromise = finishQuitCleanup([
      () => destroyDesktopPetWindow(),
      () => destroyTray(),
      () => stopVoiceInputHotkey(),
      () => screenshotManager?.dispose(),
      () => stopScreenshotShortcut?.(),
      () => globalShortcut.unregisterAll(),
      () => stopAllPowerSaveBlockers(),
      () => stopCronDisplayWakeBlocker(),
      () => stopAllTerminals(),
      () => stopTunnelStatusPolling(),
      () => stopAutoUpdater(),
      () => stopGatewayProcessAndWait(),
      () => desktopEndpointHost?.close(),
      () => desktopTransport?.close(),
    ], message => appendElectronStartupLog(`quit cleanup failed: ${message}`)).then(clean => {
      quitCleanupComplete = true;
      if (clean) app.quit();
      else app.exit(0);
    });
  }
});

app.on('window-all-closed', () => {
  if (!shouldKeepAppInBackground()) app.quit();
});

app.on('activate', () => {
  // Auxiliary capture windows do not replace the main user window.
  if (!mainWindow || mainWindow.isDestroyed()) {
    createWindow();
  }
});
