import {
  app,
  dialog,
  shell,
  type BrowserWindow,
} from 'electron';

import { hasPendingInstall } from '../auto-updater.js';
import {
  appendElectronStartupLog,
  openMainWindowDevTools,
  shouldAutoOpenDevTools,
} from '../devtools.js';
import type { getElectronMenuMessages } from '../i18n.js';
import { getRendererCrashPageDataUrl } from '../loading-page.js';
import { isEmbeddedGatewayLoopbackUrl } from '../loopback-url.js';
import { decideElectronNavigation } from '../navigation-policy.js';
import {
  appQuitConfirmationGate,
  bypassNextAppQuitConfirmation,
} from '../quit-confirmation.js';
import { getAppQuitImpact } from '../quit-impact.js';
import { hasSystemTray } from '../tray.js';
import {
  getElectronShellLanguage,
  shouldKeepAppInBackground,
} from './system-settings-ipc.js';
import { isTrustedElectronRendererUrl } from './trusted-renderer.js';
import {
  appendWindowLifecycleLog,
  redactUrlForLog,
  windowStateForLog,
} from './window-shell-ipc.js';

let rendererCrashReloadAttempted = false;
let rendererCrashExternalOpened = false;
const mainFrameLoadFailedWindows = new WeakMap<BrowserWindow, boolean>();

export function hasMainFrameLoadFailed(win: BrowserWindow): boolean {
  return mainFrameLoadFailedWindows.get(win) === true;
}

export interface MainWindowDiagnosticsDeps {
  debugWindowLifecycle: boolean;
  isCrashReporterStarted: () => boolean;
  isAppQuitting: () => boolean;
  openBrowserOnRendererCrash: boolean;
  getLastGatewayConsoleHref: () => string | null;
}

export function attachMainWindowDiagnostics(
  win: BrowserWindow,
  deps: MainWindowDiagnosticsDeps,
): void {
  appendWindowLifecycleLog(win, deps.debugWindowLifecycle, 'created');

  if (deps.debugWindowLifecycle) {
    win.webContents.on('console-message', (_event, level, message, line, sourceId) => {
      appendElectronStartupLog(
        `renderer console level=${level} source=${sourceId}:${line} ${message}`,
      );
    });
  }

  win.webContents.on('preload-error', (_event, preloadPath, error) => {
    appendElectronStartupLog(
      `preload-error path=${preloadPath} name=${error.name} message=${error.message} stack=${error.stack ?? ''}`,
    );
  });

  win.webContents.on('did-start-loading', () => {
    appendWindowLifecycleLog(win, deps.debugWindowLifecycle, 'did-start-loading');
  });

  win.webContents.on('dom-ready', () => {
    appendWindowLifecycleLog(win, deps.debugWindowLifecycle, 'dom-ready');
  });

  win.webContents.on('did-stop-loading', () => {
    appendWindowLifecycleLog(win, deps.debugWindowLifecycle, 'did-stop-loading');
  });

  win.webContents.on(
    'did-start-navigation',
    (_event, navigationUrl, isSameDocument, isMainFrame) => {
      if (!isMainFrame) return;
      appendWindowLifecycleLog(
        win,
        deps.debugWindowLifecycle,
        'did-start-navigation',
        `target=${redactUrlForLog(navigationUrl)} sameDocument=${isSameDocument}`,
      );
    },
  );

  win.webContents.on('did-navigate', (_event, navigationUrl) => {
    appendWindowLifecycleLog(
      win,
      deps.debugWindowLifecycle,
      'did-navigate',
      `target=${redactUrlForLog(navigationUrl)}`,
    );
  });

  win.webContents.on('did-frame-finish-load', (_event, isMainFrame) => {
    if (!isMainFrame) return;
    mainFrameLoadFailedWindows.set(win, false);
    appendWindowLifecycleLog(win, deps.debugWindowLifecycle, 'did-frame-finish-load');
  });

  win.webContents.on(
    'did-fail-load',
    (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
      if (!isMainFrame) return;
      if (errorCode !== -3) {
        mainFrameLoadFailedWindows.set(win, true);
      }
      const msg = `did-fail-load code=${errorCode} desc=${errorDescription} url=${redactUrlForLog(validatedURL)} ${windowStateForLog(win)}`;
      console.error(
        `[main] Window failed to load (${errorCode} ${errorDescription}): ${validatedURL}`,
      );
      appendElectronStartupLog(msg);
      if (shouldAutoOpenDevTools()) {
        openMainWindowDevTools(win);
      }
    },
  );

  win.webContents.on('render-process-gone', (_event, details) => {
    const msg =
      `render-process-gone reason=${details.reason} exitCode=${details.exitCode} ` +
      `${windowStateForLog(win)} crashReporter=${deps.isCrashReporterStarted()} crashDumps=${app.getPath('crashDumps')}`;
    console.error(
      `[main] Renderer process gone: ${details.reason} (exitCode=${details.exitCode})`,
    );
    appendElectronStartupLog(msg);
    if (!deps.isAppQuitting() && details.reason === 'crashed') {
      if (!rendererCrashReloadAttempted) {
        rendererCrashReloadAttempted = true;
        appendElectronStartupLog('renderer crash recovery: reloading main window once');
        setTimeout(() => {
          if (!win.isDestroyed()) {
            win.reload();
          }
        }, 500);
      } else {
        appendElectronStartupLog(
          'renderer crash recovery: showing diagnostic page after repeated crash',
        );
        const externalHref = deps.getLastGatewayConsoleHref() || win.webContents.getURL();
        const canOpenExternal = isEmbeddedGatewayLoopbackUrl(externalHref);
        if (deps.openBrowserOnRendererCrash && canOpenExternal && !rendererCrashExternalOpened) {
          rendererCrashExternalOpened = true;
          appendElectronStartupLog(
            `renderer crash fallback: opening default browser url=${redactUrlForLog(externalHref)}`,
          );
          void shell.openExternal(externalHref).catch((err) => {
            const em = err instanceof Error ? err.message : String(err);
            appendElectronStartupLog(`renderer crash fallback openExternal failed: ${em}`);
          });
        } else if (deps.openBrowserOnRendererCrash && !canOpenExternal) {
          appendElectronStartupLog(
            `renderer crash fallback skipped: non-loopback url=${redactUrlForLog(externalHref)}`,
          );
        }
        setTimeout(() => {
          if (!win.isDestroyed()) {
            void win
              .loadURL(
                getRendererCrashPageDataUrl(getElectronShellLanguage(), msg, {
                  openedExternal: deps.openBrowserOnRendererCrash && canOpenExternal,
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
    appendWindowLifecycleLog(win, deps.debugWindowLifecycle, 'did-finish-load');
  });
}

/**
 * Open published sites and off-origin http(s) links in the system browser instead of replacing
 * the app window / spawning an in-app BrowserWindow (e.g. chat markdown with target=_blank).
 */
export function attachExternalUrlHandlers(
  win: BrowserWindow,
  deps: {
    onDeepLink: (url: string) => void;
    onNavigateMainWindow: (route: string) => void;
  },
): void {
  const wc = win.webContents;
  const openExternal = (url: string) => {
    void shell.openExternal(url).catch((error) => {
      console.warn(
        `[main] Failed to open external URL: ${error instanceof Error ? error.message : String(error)}`,
      );
    });
  };

  wc.setWindowOpenHandler((details) => {
    const decision = decideElectronNavigation(wc.getURL(), details.url);
    if (decision.kind === 'internal-deep-link') {
      deps.onDeepLink(decision.url);
    } else if (decision.kind === 'same-origin' && decision.route) {
      deps.onNavigateMainWindow(decision.route);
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
      deps.onDeepLink(decision.url);
    } else if (decision.kind === 'same-origin' && decision.route) {
      deps.onNavigateMainWindow(decision.route);
    } else if (decision.kind === 'external-http') {
      openExternal(decision.url);
    }
  });
}

export async function evaluateAppQuit(deps: {
  getMainWindow: () => BrowserWindow | null;
  getMenuMessages: () => ReturnType<typeof getElectronMenuMessages>;
}): Promise<void> {
  const approveAppQuit = (): void => {
    if (appQuitConfirmationGate.resolve(true)) app.quit();
  };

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

  const copy = deps.getMenuMessages().quitConfirmation;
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
  const mainWindow = deps.getMainWindow();
  const owner = mainWindow && !mainWindow.isDestroyed() ? mainWindow : null;
  try {
    const result = owner
      ? await dialog.showMessageBox(owner, options)
      : await dialog.showMessageBox(options);
    if (result.response === 1) approveAppQuit();
    else {
      appQuitConfirmationGate.resolve(false);
    }
  } catch (error) {
    appQuitConfirmationGate.resolve(false);
    const message = error instanceof Error ? error.message : String(error);
    appendElectronStartupLog(`quit confirmation failed: ${message}`);
  }
}

export type MainWindowFocusTarget = Pick<
  BrowserWindow,
  'isDestroyed' | 'isMinimized' | 'restore' | 'show' | 'focus'
>;

/** Bring an existing (including hidden or minimized) main window forward, or create one if absent. */
export function focusOrCreateWindow(
  win: MainWindowFocusTarget | null | undefined,
  createWindow: () => void,
): void {
  if (!win || win.isDestroyed()) {
    createWindow();
    return;
  }
  if (win.isMinimized()) {
    win.restore();
  }
  win.show();
  win.focus();
}

export type MainWindowHideTarget = Pick<
  BrowserWindow,
  'isDestroyed' | 'isFullScreen' | 'setFullScreen' | 'once' | 'hide'
>;

/** Hide the main window cleanly; on macOS exit native fullscreen first to avoid a black Space. */
export function hideMainWindow(
  win: MainWindowHideTarget,
  platform: NodeJS.Platform = process.platform,
): void {
  if (win.isDestroyed()) return;
  if (platform === 'darwin' && win.isFullScreen()) {
    win.once('leave-full-screen', () => {
      if (!win.isDestroyed()) win.hide();
    });
    win.setFullScreen(false);
    return;
  }
  win.hide();
}

export type HistoryNavigationDelta = -1 | 1;

export type HistoryNavigationWindowTarget = Pick<BrowserWindow, 'isDestroyed' | 'on'> & {
  webContents: Pick<BrowserWindow['webContents'], 'isDestroyed' | 'getURL' | 'send'>;
};

/**
 * Map OS-level back/forward triggers to renderer history navigation:
 * - Windows / Linux mouse side buttons & browser keys (`app-command`)
 * - macOS trackpad 3-finger / utility swipe gestures (`swipe`)
 */
export function attachWindowHistoryNavigation(
  win: HistoryNavigationWindowTarget,
  deps: {
    onEmbeddedBrowserNavigate?: (delta: HistoryNavigationDelta) => boolean;
  } = {},
): void {
  const dispatch = (delta: HistoryNavigationDelta): void => {
    if (win.isDestroyed()) return;
    if (deps.onEmbeddedBrowserNavigate?.(delta)) return;
    const wc = win.webContents;
    if (wc.isDestroyed()) return;
    if (!isTrustedElectronRendererUrl(wc.getURL())) return;
    wc.send('menu:history-navigate', delta);
  };

  win.on('app-command', (_event, command) => {
    if (command === 'browser-backward') {
      dispatch(-1);
    } else if (command === 'browser-forward') {
      dispatch(1);
    }
  });

  win.on('swipe', (_event, direction) => {
    if (direction === 'left') {
      dispatch(-1);
    } else if (direction === 'right') {
      dispatch(1);
    }
  });
}

export function attachMainWindowCloseHandler(
  win: BrowserWindow,
  deps: {
    isAppQuitting: () => boolean;
    getMenuMessages: () => ReturnType<typeof getElectronMenuMessages>;
    platform?: NodeJS.Platform;
  },
): void {
  const platform = deps.platform ?? process.platform;
  const keepWindowsAppRunning = (): void => {
    if (win.isDestroyed()) return;
    if (hasSystemTray()) win.hide();
    else win.minimize();
  };
  let windowsClosePending = false;

  win.on('close', (e) => {
    if (deps.isAppQuitting()) {
      return;
    }
    if (platform === 'win32') {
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

          const copy = deps.getMenuMessages().quitConfirmation;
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
    if ((platform === 'darwin' || shouldKeepAppInBackground()) && !(app.isPackaged && hasPendingInstall())) {
      e.preventDefault();
      hideMainWindow(win, platform);
      return;
    }
    e.preventDefault();
    app.quit();
  });
}
