import {
  BrowserWindow,
  clipboard,
  desktopCapturer,
  session,
  shell,
  type IpcMain,
  type IpcMainInvokeEvent,
  type WebContents,
} from 'electron';

import { appendElectronStartupLog } from '../devtools.js';
import { normalizeExternalHttpUrl } from '../external-url.js';
import type { getElectronMenuMessages } from '../i18n.js';
import { buildAppMenuModel, invokeAppMenuAction } from '../menu.js';
import {
  isShellChromiumPermissionGranted,
  isTrustedShellPermissionRequest,
} from './shell-permission-gates.js';
import { isShellNotificationGranted } from './system-settings-ipc.js';
import {
  assertTrustedRenderer,
  isTrustedElectronRendererUrl,
} from './trusted-renderer.js';

export function redactUrlForLog(href: string): string {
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

export function windowStateForLog(win: BrowserWindow): string {
  const wc = win.webContents;
  const isCrashed =
    typeof (wc as { isCrashed?: () => boolean }).isCrashed === 'function'
      ? (wc as { isCrashed: () => boolean }).isCrashed()
      : false;
  return `url=${redactUrlForLog(wc.getURL() || 'about:blank')} loading=${wc.isLoading()} crashed=${isCrashed}`;
}

export function appendWindowLifecycleLog(
  win: BrowserWindow,
  debugEnabled: boolean,
  eventName: string,
  detail?: string,
): void {
  if (!debugEnabled) return;
  appendElectronStartupLog(
    `window ${eventName}${detail ? ` ${detail}` : ''} ${windowStateForLog(win)}`,
  );
}

export function registerSessionPermissionHandlers(deps: {
  getMainWindow: () => BrowserWindow | null;
}): void {
  const canEnterFullscreen = (contents: WebContents | null, isMainFrame: boolean) =>
    isMainFrame
    && contents !== null
    && contents === deps.getMainWindow()?.webContents
    && isTrustedElectronRendererUrl(contents.getURL());

  // Align Chromium media / screen capture with OS privacy before granting renderer access.
  session.defaultSession.setPermissionCheckHandler(
    (webContents, permission, requestingOrigin, details) => {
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
    },
  );

  session.defaultSession.setPermissionRequestHandler(
    (webContents, permission, callback, details) => {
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
      } else {
        const mediaTypes = 'mediaTypes' in details ? details.mediaTypes : undefined;
        callback(isShellChromiumPermissionGranted(permission, { mediaTypes }));
      }
    },
  );

  // Enable OS system-audio loopback capture for trusted main-window online meeting recordings.
  session.defaultSession.setDisplayMediaRequestHandler((request, callback) => {
    const mainWindow = deps.getMainWindow();
    const trustedMainFrame =
      Boolean(mainWindow)
      && request.frame?.top === mainWindow?.webContents.mainFrame
      && isTrustedShellPermissionRequest([
        mainWindow?.webContents.getURL(),
        request.securityOrigin,
      ])
      && isShellChromiumPermissionGranted('display-capture');
    if (!trustedMainFrame) {
      callback({});
      return;
    }
    void desktopCapturer
      .getSources({
        types: ['screen'],
        thumbnailSize: { width: 1, height: 1 },
        fetchWindowIcons: false,
      })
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
}

export interface WindowShellIpcDeps {
  getMainWindow: () => BrowserWindow | null;
  debugWindowLifecycle: boolean;
  getMenuMessages: () => ReturnType<typeof getElectronMenuMessages>;
  onGatewaySettings: () => void;
  onScreenshot: () => void;
}

export function registerWindowShellIpc(ipcMain: IpcMain, deps: WindowShellIpcDeps): void {
  ipcMain.on('preload:ready', (event, payload: unknown) => {
    if (!deps.debugWindowLifecycle) return;
    const href =
      payload && typeof payload === 'object' && 'href' in payload && typeof payload.href === 'string'
        ? payload.href
        : event.sender.getURL();
    appendElectronStartupLog(`preload ready url=${redactUrlForLog(href || 'about:blank')}`);
  });

  ipcMain.on('preload:dom-content-loaded', (event, payload: unknown) => {
    if (!deps.debugWindowLifecycle) return;
    const href =
      payload && typeof payload === 'object' && 'href' in payload && typeof payload.href === 'string'
        ? payload.href
        : event.sender.getURL();
    appendElectronStartupLog(
      `preload dom-content-loaded url=${redactUrlForLog(href || 'about:blank')}`,
    );
  });

  ipcMain.handle('clipboard:write-text', async (event, text: unknown) => {
    assertTrustedRenderer(event);
    if (typeof text !== 'string' || !text) return false;
    await clipboard.writeText(text);
    return true;
  });

  ipcMain.handle('clipboard:read-text', (event) => {
    assertTrustedRenderer(event);
    return clipboard.readText();
  });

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
    return buildAppMenuModel(deps.getMenuMessages(), process.platform);
  });

  ipcMain.handle('menu:invoke', (event, actionId: unknown) => {
    assertTrustedRenderer(event);
    if (typeof actionId !== 'string' || !actionId) {
      return { ok: false as const, error: 'UNKNOWN_MENU_ACTION' as const };
    }
    const win = BrowserWindow.fromWebContents(event.sender) ?? deps.getMainWindow();
    if (!win || win.isDestroyed()) {
      return { ok: false as const, error: 'UNKNOWN_MENU_ACTION' as const };
    }
    return invokeAppMenuAction(win, actionId, {
      gatewaySettings: deps.onGatewaySettings,
      screenshot: deps.onScreenshot,
    });
  });

  const resolveFullscreenTargetWindow = (event: IpcMainInvokeEvent): BrowserWindow | null => {
    const senderWin = BrowserWindow.fromWebContents(event.sender);
    if (senderWin && !senderWin.isDestroyed?.()) return senderWin;
    const focused = BrowserWindow.getFocusedWindow();
    return focused && !focused.isDestroyed?.() ? focused : null;
  };

  ipcMain.handle('window:fullscreen-enter', (event) => {
    assertTrustedRenderer(event);
    const win = resolveFullscreenTargetWindow(event);
    if (win) win.setFullScreen(true);
  });

  ipcMain.handle('window:fullscreen-exit', (event) => {
    assertTrustedRenderer(event);
    const win = resolveFullscreenTargetWindow(event);
    if (win) win.setFullScreen(false);
  });

  ipcMain.handle('window:fullscreen-toggle', (event) => {
    assertTrustedRenderer(event);
    const win = resolveFullscreenTargetWindow(event);
    if (win) win.setFullScreen(!win.isFullScreen());
  });

  ipcMain.handle('window:fullscreen-is', (event) => {
    assertTrustedRenderer(event);
    const win = resolveFullscreenTargetWindow(event);
    return win ? win.isFullScreen() : false;
  });
}
