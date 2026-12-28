import { existsSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';

import {
  BrowserWindow,
  Menu,
  app,
  crashReporter,
  dialog,
  globalShortcut,
  ipcMain,
  nativeTheme,
  type BrowserWindowConstructorOptions,
} from 'electron';

import {
  hasPendingInstall,
  initAutoUpdater,
  stopAutoUpdater,
} from './auto-updater.js';
import { EmbeddedBrowserService, registerBrowserIpc } from './browser/browser-host.js';
import { setElectronRuntimeAppVersion } from './client-metadata.js';
import { xopcDeepLinkTarget } from './deep-link.js';
import {
  appendElectronStartupLog,
  devToolsGlobalShortcutAccelerator,
  openMainWindowDevTools,
  shouldAutoOpenDevTools,
  toggleMainWindowDevTools,
} from './devtools.js';
import { ExternalIntakeQueue, intakePaths } from './external-intake.js';
import { markNextGatewayStopAsRestart, stopGatewayProcessAndWait } from './gateway-process.js';
import { getElectronMenuMessages, type ElectronUiLanguage } from './i18n.js';
import { finishQuitCleanup, isInstallerQuitRequest } from './installer-quit.js';
import {
  registerEndpointAndIntakeIpc,
  registerEndpointHostSystemHooks,
} from './ipc/endpoint-and-intake-ipc.js';
import { registerFileIpc } from './ipc/file-ipc.js';
import {
  createDesktopGatewayCoordinator,
  proxyUrlFromElectronSpec,
  shouldEmbedGateway,
} from './ipc/gateway-ipc.js';
import {
  buildStartupFailureMessage,
  createStartupRecoveryController,
  startupFailureFromError,
} from './ipc/startup-recovery-ipc.js';
import {
  getElectronShellColorScheme,
  getElectronShellLanguage,
  getElectronShellThemePreference,
  initElectronShellPreferences,
  registerSystemSettingsIpc,
  shouldKeepAppInBackground,
  stopAllPowerSaveBlockers,
  stopLidAwakeManager,
} from './ipc/system-settings-ipc.js';
import {
  getShellTitlebarSymbolColor,
  getShellWindowBackground,
} from './generated/shell-tokens.js';
import { registerTerminalIpc, stopAllTerminals } from './ipc/terminal-ipc.js';
import { createMainRendererGuard } from './ipc/trusted-renderer.js';
import { registerUpdaterIpc } from './ipc/updater-ipc.js';
import {
  attachExternalUrlHandlers,
  attachMainWindowCloseHandler,
  attachMainWindowDiagnostics,
  attachWindowHistoryNavigation,
  evaluateAppQuit,
  focusOrCreateWindow,
} from './ipc/window-lifecycle.js';
import {
  redactUrlForLog,
  registerSessionPermissionHandlers,
  registerWindowShellIpc,
} from './ipc/window-shell-ipc.js';
import { getLoadingPageDataUrl } from './loading-page.js';
import { isEmbeddedGatewayLoopbackUrl } from './loopback-url.js';
import { buildAppMenu } from './menu.js';
import { registerPermissionGuideIpc } from './permissions/guide.js';
import { registerPrivateRendererScheme } from './private-renderer-document.js';
import {
  appQuitConfirmationGate,
  bypassNextAppQuitConfirmation,
} from './quit-confirmation.js';
import { registerScreenshotShortcut } from './screenshot-shortcut.js';
import { ScreenshotManager } from './screenshot/screenshot-manager.js';
import {
  createTray,
  destroyTray,
  updateTrayLanguage,
  updateTrayShortcuts,
} from './tray.js';
import {
  registerTunnelPowerMonitor,
  stopTunnelStatusPolling,
} from './tunnel-main.js';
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

export { proxyUrlFromElectronSpec };

registerPrivateRendererScheme();

/** Track the main window for gateway exit notifications. */
let mainWindow: BrowserWindow | null = null;
let stopScreenshotShortcut: (() => void) | undefined;
let screenshotManager: ScreenshotManager | undefined;
let mainWindowNavigationReady = false;
let pendingMainWindowNavigation: string | null = null;
let pendingMainWindowQuickCapture = false;

let crashReporterStarted = false;
let lastGatewayConsoleHref: string | null = null;

const debugWindowLifecycle = process.env['XOPC_ELECTRON_DEBUG_LIFECYCLE'] === '1';
const openBrowserOnRendererCrash = process.env['XOPC_ELECTRON_OPEN_BROWSER_ON_CRASH'] === '1';
const isDevElectronInstance =
  process.env['XOPC_ENV'] === 'dev' || process.env['XOPC_PROFILE'] === 'dev';
const skipProtocolRegistration =
  process.env['XOPC_ELECTRON_SKIP_PROTOCOL_REGISTRATION'] === '1'
  || (isDevElectronInstance && process.env['XOPC_DEV_ENABLE_DEEP_LINK'] !== '1');
const protocolScheme = isDevElectronInstance ? 'xopc-dev' : 'xopc';
const disableGlobalHotkeys =
  process.env['XOPC_ELECTRON_DISABLE_GLOBAL_HOTKEYS'] === '1'
  || (isDevElectronInstance && process.env['XOPC_DEV_ENABLE_HOTKEYS'] !== '1');
const disableAutoUpdater =
  isDevElectronInstance
  || process.env['XOPC_DISABLE_UPDATE_CHECK'] === '1'
  || process.env['XOPC_DISABLE_UPDATE_CHECK'] === 'true';

const assertMainRenderer = createMainRendererGuard(() => mainWindow);

function currentMenuMessages() {
  return getElectronMenuMessages(getElectronShellLanguage());
}

function refreshElectronMenus(language?: ElectronUiLanguage): void {
  const messages = getElectronMenuMessages(language ?? getElectronShellLanguage());
  if (mainWindow && !mainWindow.isDestroyed()) {
    Menu.setApplicationMenu(
      buildAppMenu(mainWindow, messages, {
        screenshot: () => {
          void screenshotManager?.startCapture();
        },
        isEmbeddedBrowserFocused: () => embeddedBrowserService?.hasFocusedTab() ?? false,
      }),
    );
    if (process.platform === 'win32') {
      mainWindow.setMenuBarVisibility(false);
    }
    mainWindow.webContents.send('electron-locale:changed', language ?? getElectronShellLanguage());
  }
  updateTrayLanguage(messages);
}

function startLocalCrashReporter(): void {
  if (process.env['XOPC_ELECTRON_CRASH_REPORTER'] === '0') return;
  try {
    crashReporter.start({
      uploadToServer: false,
      globalExtra: {
        product: isDevElectronInstance ? 'xopc-dev' : 'xopc',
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
        symbolColor: getShellTitlebarSymbolColor(getElectronShellColorScheme(), isDark),
        height: 36,
      },
      autoHideMenuBar: true,
    };
  }
  // Linux keeps the native frame with an auto-hidden menu bar (Alt reveals it; shortcuts stay active).
  return { autoHideMenuBar: true };
}

function syncMainWindowNativeTheme(): void {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const isDark = nativeTheme.shouldUseDarkColors;
  const colorScheme = getElectronShellColorScheme();
  mainWindow.setBackgroundColor(getShellWindowBackground(colorScheme, isDark));
  if (process.platform === 'win32') {
    mainWindow.setTitleBarOverlay({
      color: '#00000000',
      symbolColor: getShellTitlebarSymbolColor(colorScheme, isDark),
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

if (process.platform === 'linux' && !app.isPackaged) {
  app.setDesktopName(isDevElectronInstance ? 'ai.xopc.xopc.dev.desktop' : 'ai.xopc.xopc.desktop');
}

if (process.platform === 'win32') {
  app.setAppUserModelId(isDevElectronInstance ? 'ai.xopc.xopc.dev' : 'ai.xopc.xopc');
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
  void externalIntake
    .receive(paths)
    .then(() => {
      if (app.isReady()) focusOrCreateMainWindow();
      mainWindow?.webContents.send('intake:changed');
    })
    .catch((error) => {
      console.error('[ExternalIntake] File capture failed', error);
      void app
        .whenReady()
        .then(() =>
          dialog.showErrorBox(
            'Unable to add files',
            error instanceof Error ? error.message : String(error),
          ),
        );
    });
}

let externalOpenTimer: ReturnType<typeof setTimeout> | undefined;
let externalOpenPaths: string[] = [];
app.on('open-file', (event, path) => {
  event.preventDefault();
  externalOpenPaths.push(path);
  clearTimeout(externalOpenTimer);
  externalOpenTimer = setTimeout(() => {
    const paths = externalOpenPaths;
    externalOpenPaths = [];
    receiveExternalFiles(paths);
  }, 80);
});

const gotTheLock = app.requestSingleInstanceLock();
const installerQuitRequested = isInstallerQuitRequest(
  process.argv,
  process.platform,
  app.isPackaged,
);
if (gotTheLock && !installerQuitRequested && process.platform !== 'darwin') {
  receiveExternalFiles(
    intakePaths(process.argv.slice(process.defaultApp ? 2 : 1), process.cwd()),
  );
}
if (!gotTheLock || installerQuitRequested) {
  app.quit();
}

if (!skipProtocolRegistration) {
  if (process.defaultApp) {
    if (process.argv.length >= 2) {
      app.setAsDefaultProtocolClient(protocolScheme, process.execPath, [process.argv[1]!]);
    }
  } else {
    app.setAsDefaultProtocolClient(protocolScheme);
  }
}

function handleDeepLink(url: string): boolean {
  const target = xopcDeepLinkTarget(url);
  if (!target) {
    console.warn('[main] Invalid xopc deep link');
    return false;
  }
  if (
    target.focusOnlyWhenReady
    && mainWindowNavigationReady
    && mainWindow
    && !mainWindow.isDestroyed()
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
      markNextGatewayStopAsRestart('update');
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
    const url = commandLine.find(
      (arg) => arg.startsWith(`${protocolScheme}://`) || (!isDevElectronInstance && arg.startsWith('xopc://')),
    );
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
let quitCleanupPromise: Promise<boolean> | null = null;
let quitHandledByUpdater = false;

function closeWindowsForQuit(): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (win.isDestroyed()) continue;
    try {
      win.close();
      if (!win.isDestroyed() && (process.platform !== 'darwin' || !win.isFullScreen())) {
        win.hide();
      }
    } catch {
      /* ignore */
    }
  }
}

function runQuitCleanup(): Promise<boolean> {
  if (quitCleanupComplete) return Promise.resolve(true);
  if (!quitCleanupPromise) {
    appIsQuitting = true;
    closeWindowsForQuit();
    quitCleanupPromise = finishQuitCleanup(
      [
        () => destroyTray(),
        () => stopVoiceInputHotkey(),
        () => screenshotManager?.dispose(),
        () => stopScreenshotShortcut?.(),
        () => globalShortcut.unregisterAll(),
        () => stopAllPowerSaveBlockers(),
        () => stopLidAwakeManager(),
        () => stopAllTerminals(),
        () => stopTunnelStatusPolling(),
        () => stopAutoUpdater(),
        () => stopGatewayProcessAndWait(),
        () => gatewayCoordinator.closeEndpointHost(),
        () => gatewayCoordinator.closeTransport(),
      ],
      (message) => appendElectronStartupLog(`quit cleanup failed: ${message}`),
    ).then((clean) => {
      quitCleanupComplete = true;
      return clean;
    });
  }
  return quitCleanupPromise;
}

async function prepareBeforeQuitAndInstall(): Promise<void> {
  quitHandledByUpdater = true;
  appIsQuitting = true;
  await runQuitCleanup();
}

/** Dev / unpackaged: window icon (Linux/Windows). Packaged apps use the bundle icon from electron-builder. */
const devWindowIcon = join(import.meta.dirname, '../../electron/resources/icon.png');

async function loadMainWindowUrl(win: BrowserWindow, href: string): Promise<void> {
  await win.loadURL(href);
}

let embeddedBrowserService: EmbeddedBrowserService | undefined;

const gatewayCoordinator = createDesktopGatewayCoordinator({
  getMainWindow: () => mainWindow,
  assertMainRenderer,
  loadMainWindowUrl,
  get embeddedBrowser() {
    return embeddedBrowserService;
  },
});

const startupRecovery = createStartupRecoveryController({
  getMainWindow: () => mainWindow,
  shouldEmbedGateway,
  resolveWindowLoad: () => gatewayCoordinator.resolveWindowLoad(),
  loadMainWindowUrl,
  markMainWindowNavigationReady,
  setLastGatewayConsoleHref: (href) => {
    lastGatewayConsoleHref = href;
  },
  redactUrlForLog,
});

if (gotTheLock) {
  // Recovery pages can be created by deep-link or second-instance events before
  // the async ready callback has completed normal application initialization.
  startupRecovery.registerStartupRecoveryIpc(ipcMain);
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

/** Send quick-capture IPC once the window can receive it (handles tray actions after window was closed). */
function triggerMainWindowQuickCapture(): void {
  pendingMainWindowQuickCapture = true;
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
  pendingMainWindowQuickCapture = false;
  win.webContents.send('menu:quick-capture');
}

function markMainWindowNavigationReady(win: BrowserWindow): void {
  if (win.isDestroyed() || win !== mainWindow) return;
  mainWindowNavigationReady = true;
  if (pendingMainWindowNavigation) {
    const path = pendingMainWindowNavigation;
    pendingMainWindowNavigation = null;
    win.webContents.send('menu:navigate', path);
  }
  if (pendingMainWindowQuickCapture) {
    pendingMainWindowQuickCapture = false;
    win.webContents.send('menu:quick-capture');
  }
}

function focusOrCreateMainWindow(): void {
  focusOrCreateWindow(mainWindow, createWindow);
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

function createWindow(): void {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.focus();
    return;
  }

  const initialWindowState = resolveInitialMainWindowState();
  const isDark = nativeTheme.shouldUseDarkColors;
  const win = new BrowserWindow({
    ...initialWindowState.bounds,
    title: isDevElectronInstance ? 'xopc Dev' : 'xopc',
    minWidth: MAIN_WINDOW_MIN_WIDTH,
    minHeight: MAIN_WINDOW_MIN_HEIGHT,
    /** Allows renderer `Element.requestFullscreen()` (file preview) like Chromium. */
    fullscreenable: true,
    backgroundColor: getShellWindowBackground(getElectronShellColorScheme(), isDark),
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
  const visibilityChanged = () => gatewayCoordinator.getDesktopEndpointHost()?.visibilityChanged();
  win.on('hide', visibilityChanged);
  win.on('minimize', visibilityChanged);
  win.on('blur', visibilityChanged);
  win.on('focus', visibilityChanged);
  win.on('show', visibilityChanged);
  win.on('restore', visibilityChanged);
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
      screenshot: () => {
        void screenshotManager?.startCapture();
      },
      isEmbeddedBrowserFocused: () => embeddedBrowserService?.hasFocusedTab() ?? false,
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
      quickCapture: () => {
        triggerMainWindowQuickCapture();
      },
      screenshot: () => {
        void screenshotManager?.startCapture();
      },
      openDevTools: () => {
        focusOrCreateMainWindow();
        toggleMainWindowDevTools(mainWindow);
      },
      toggleCompanionPaused: () => {
        const host = gatewayCoordinator.getDesktopEndpointHost();
        if (host) {
          host.setPaused(!host.isPaused());
        }
      },
      quit: () => {
        app.quit();
      },
    },
    menuMessages,
    { tooltip: isDevElectronInstance ? 'xopc Dev' : 'xopc' },
  );

  if (!disableAutoUpdater) {
    void import('./update-preferences.js').then(async ({ automaticDesktopUpdatesEnabled }) => {
      const automaticUpdates = await automaticDesktopUpdatesEnabled();
      if (!win.isDestroyed()) {
        initAutoUpdater(win, { automaticUpdates, prepareBeforeQuitAndInstall });
      }
    });
  }

  attachMainWindowDiagnostics(win, {
    debugWindowLifecycle,
    isCrashReporterStarted: () => crashReporterStarted,
    isAppQuitting: () => appIsQuitting,
    openBrowserOnRendererCrash,
    getLastGatewayConsoleHref: () => lastGatewayConsoleHref,
  });

  attachMainWindowCloseHandler(win, {
    isAppQuitting: () => appIsQuitting,
    getMenuMessages: currentMenuMessages,
  });

  attachWindowHistoryNavigation(win, {
    onEmbeddedBrowserNavigate: (delta) =>
      embeddedBrowserService?.navigateFocusedTab(delta < 0 ? 'back' : 'forward') ?? false,
  });

  win.on('closed', () => {
    mainWindow = null;
    mainWindowNavigationReady = false;
    gatewayCoordinator.getDesktopEndpointHost()?.visibilityChanged();
  });

  let externalUrlHandlersAttached = false;
  const attachExternalUrlHandlersOnce = (): void => {
    if (externalUrlHandlersAttached || win.isDestroyed()) return;
    externalUrlHandlersAttached = true;
    attachExternalUrlHandlers(win, {
      onDeepLink: (url) => {
        handleDeepLink(url);
      },
      onNavigateMainWindow: navigateMainWindow,
    });
  };

  void (async () => {
    const embed = shouldEmbedGateway();
    try {
      let showedStartupLoadingPage = false;
      if (embed || app.isPackaged) {
        await loadMainWindowUrl(
          win,
          getLoadingPageDataUrl(
            getElectronShellLanguage(),
            getElectronShellThemePreference(),
            getElectronShellColorScheme(),
          ),
        );
        showedStartupLoadingPage = true;
      }
      const load = await gatewayCoordinator.resolveWindowLoad((detail) => {
        if (!win.isDestroyed()) {
          win.webContents.send('startup:progress', detail);
        }
      });
      if (gatewayCoordinator.hasGatewayExitedUnexpectedly()) {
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
        if (showedStartupLoadingPage && !win.isDestroyed()) {
          win.webContents.navigationHistory?.clear();
        }
        if (load.openDevTools || shouldAutoOpenDevTools()) {
          openMainWindowDevTools(win);
        }
      }
      // Install link guards only after the first document is loaded. Startup uses main-process
      // loadURL (data: loading page -> loopback gateway SPA); deferring avoids any chance that
      // will-navigate / window.open handlers interfere with that transition on Windows.
      attachExternalUrlHandlersOnce();
      markMainWindowNavigationReady(win);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (embed && !win.isDestroyed()) {
        await startupRecovery.loadStartupRecoveryPage(win, startupFailureFromError(e));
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
  setElectronRuntimeAppVersion(app.getVersion());

  registerSessionPermissionHandlers({ getMainWindow: () => mainWindow });

  await initElectronShellPreferences();
  nativeTheme.themeSource = getElectronShellThemePreference();
  nativeTheme.on('updated', syncMainWindowNativeTheme);
  embeddedBrowserService = new EmbeddedBrowserService({
    userDataDir: app.getPath('userData'),
    resolveVerifiedGatewayId: () => gatewayCoordinator.getVerifiedGatewayId(),
    resolveOutboundProxy: () => gatewayCoordinator.getOutboundProxy(),
  });
  await gatewayCoordinator.initializeDesktopGateway();
  gatewayCoordinator.ensureEndpointHost();

  registerEndpointHostSystemHooks(() => gatewayCoordinator.getDesktopEndpointHost());
  registerEndpointAndIntakeIpc(ipcMain, {
    getMainWindow: () => mainWindow,
    assertMainRenderer,
    getEndpointHost: () => gatewayCoordinator.getDesktopEndpointHost(),
    getProjectMountStore: () => gatewayCoordinator.getProjectMountStore(),
    getCompanionAuditLog: (limit?: number) => gatewayCoordinator.getCompanionAuditLog(limit),
    externalIntake,
  });

  const fileIpcRoots = gatewayCoordinator.getDesktopFileRoots();
  registerFileIpc(ipcMain, { allowedRoots: fileIpcRoots });
  registerBrowserIpc(ipcMain, () => mainWindow, embeddedBrowserService);
  registerTerminalIpc(ipcMain);
  const permissionGuide = registerPermissionGuideIpc(ipcMain, () => mainWindow);
  registerSystemSettingsIpc(ipcMain, {
    onLanguageChanged: (language) => {
      refreshElectronMenus(language);
    },
    onThemeChanged: (theme) => {
      nativeTheme.themeSource = theme;
      syncMainWindowNativeTheme();
    },
    onColorSchemeChanged: () => {
      syncMainWindowNativeTheme();
    },
    isMainWindowFocused: () =>
      Boolean(
        mainWindow
        && !mainWindow.isDestroyed()
        && mainWindow.isVisible()
        && !mainWindow.isMinimized()
        && mainWindow.isFocused(),
      ),
    navigateMainWindow,
  });
  registerUpdaterIpc(ipcMain);

  registerWindowShellIpc(ipcMain, {
    getMainWindow: () => mainWindow,
    debugWindowLifecycle,
    getMenuMessages: currentMenuMessages,
    onScreenshot: () => {
      void screenshotManager?.startCapture();
    },
    isEmbeddedBrowserFocused: () => embeddedBrowserService?.hasFocusedTab() ?? false,
  });
  gatewayCoordinator.registerGatewayIpc(ipcMain);

  registerTunnelPowerMonitor();
  if (!disableGlobalHotkeys) {
    startVoiceInputHotkey(handleVoiceInputSystemHotkey);

    const hotkey = process.platform === 'darwin' ? 'Command+Shift+Space' : 'Control+Shift+Space';
    updateTrayShortcuts({ toggleWindowAccelerator: hotkey });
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
  }

  screenshotManager = new ScreenshotManager({
    getMainWindow: () => mainWindow,
    focusOrCreateMainWindow,
    getGatewayTarget: () => gatewayCoordinator.getActiveGateway(),
    assertMainRenderer,
    openPermissionGuide: permissionGuide.open,
    disableSandbox: win32DisableSandbox,
  });
  screenshotManager.registerIpc();

  if (!disableGlobalHotkeys) {
    stopScreenshotShortcut = registerScreenshotShortcut(
      () => mainWindow,
      assertMainRenderer,
      () => screenshotManager?.startCapture(),
      (accelerator) => {
        updateTrayShortcuts({ screenshotAccelerator: accelerator });
      },
    );
  }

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

  const startupLink = process.argv.find(
    (arg) => arg.startsWith(`${protocolScheme}://`) || (!isDevElectronInstance && arg.startsWith('xopc://')),
  );
  if (startupLink) handleDeepLink(startupLink);
});

app.on('before-quit', (event) => {
  const canConfirm = app.isReady();
  const confirmationStep = appQuitConfirmationGate.begin(canConfirm);
  if (confirmationStep !== 'allow') {
    event.preventDefault();
    if (confirmationStep === 'evaluate') {
      void evaluateAppQuit({
        getMainWindow: () => mainWindow,
        getMenuMessages: currentMenuMessages,
      });
    }
    return;
  }

  appIsQuitting = true;
  if (quitCleanupComplete) {
    return;
  }

  event.preventDefault();
  const shouldDriveExit = !quitCleanupPromise && !quitHandledByUpdater;
  const cleanup = runQuitCleanup();
  if (shouldDriveExit) {
    void cleanup.then((clean) => {
      if (quitHandledByUpdater) return;
      if (clean || hasPendingInstall()) app.quit();
      else app.exit(0);
    });
  }
});

app.on('window-all-closed', () => {
  if (appIsQuitting) return;
  if (process.platform !== 'darwin' && !shouldKeepAppInBackground()) app.quit();
});

app.on('activate', () => {
  // Auxiliary capture windows do not replace the main user window, and closing to tray only hides it.
  focusOrCreateMainWindow();
});
