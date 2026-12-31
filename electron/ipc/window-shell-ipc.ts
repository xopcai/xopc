import { join } from 'node:path';

import {
  BrowserWindow,
  clipboard,
  desktopCapturer,
  screen,
  session,
  shell,
  type IpcMain,
  type IpcMainInvokeEvent,
  type Rectangle,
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
import { attachWindowHistoryNavigation } from './window-lifecycle.js';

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
    const mainUrl = mainWindow && !mainWindow.isDestroyed?.() ? mainWindow.webContents.getURL() : undefined;
    const requestOrigin = request.securityOrigin;
    const sameOriginTrustedRenderer = (() => {
      if (!mainUrl || !requestOrigin) return false;
      if (isTrustedShellPermissionRequest([mainUrl, requestOrigin])) {
        return true;
      }
      if (!isTrustedElectronRendererUrl(mainUrl)) return false;
      try {
        return new URL(mainUrl).origin === new URL(requestOrigin).origin;
      } catch {
        return false;
      }
    })();
    const trustedMainFrame =
      Boolean(mainWindow)
      && !mainWindow?.isDestroyed?.()
      && request.frame === mainWindow?.webContents.mainFrame
      && sameOriginTrustedRenderer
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

/**
 * Computes expanded window bounds clamped to `workArea`, shifting origin only when
 * needed to keep the expanded window completely inside the active display. Returns
 * `null` if the window already satisfies the requested minimum dimensions.
 */
export function computeExpandedWindowBounds(
  current: Rectangle,
  workArea: Rectangle,
  request: {
    minWidth?: number;
    minHeight?: number;
    targetWidth?: number;
    targetHeight?: number;
  },
): Rectangle | null {
  const clampPositive = (value: number | undefined): number =>
    typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.round(value) : 0;

  const desiredWidth = Math.max(
    current.width,
    clampPositive(request.minWidth),
    clampPositive(request.targetWidth),
  );
  const desiredHeight = Math.max(
    current.height,
    clampPositive(request.minHeight),
    clampPositive(request.targetHeight),
  );

  const clampedWidth = Math.min(desiredWidth, workArea.width);
  const clampedHeight = Math.min(desiredHeight, workArea.height);
  if (clampedWidth <= current.width && clampedHeight <= current.height) {
    return null;
  }

  const maxX = workArea.x + Math.max(0, workArea.width - clampedWidth);
  const maxY = workArea.y + Math.max(0, workArea.height - clampedHeight);
  const nextX = Math.min(Math.max(current.x, workArea.x), maxX);
  const nextY = Math.min(Math.max(current.y, workArea.y), maxY);

  return {
    x: nextX,
    y: nextY,
    width: clampedWidth,
    height: clampedHeight,
  };
}

export interface WindowShellIpcDeps {
  getMainWindow: () => BrowserWindow | null;
  debugWindowLifecycle: boolean;
  getMenuMessages: () => ReturnType<typeof getElectronMenuMessages>;
  onScreenshot: () => void;
  isEmbeddedBrowserFocused?: () => boolean;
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
      screenshot: deps.onScreenshot,
      isEmbeddedBrowserFocused: deps.isEmbeddedBrowserFocused,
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

  ipcMain.handle('window:ensure-bounds', (event, rawInput: unknown) => {
    assertTrustedRenderer(event);
    const win = resolveFullscreenTargetWindow(event);
    if (!win || win.isDestroyed?.() || win.isMinimized?.() || win.isMaximized?.() || win.isFullScreen?.()) {
      return { ok: false, resized: false };
    }
    const input = rawInput && typeof rawInput === 'object'
      ? (rawInput as Record<string, unknown>)
      : {};
    const current = win.getBounds();
    let workArea: Rectangle;
    try {
      workArea = screen.getDisplayMatching(current).workArea;
    } catch {
      return { ok: false, resized: false };
    }
    const next = computeExpandedWindowBounds(current, workArea, {
      minWidth: typeof input.minWidth === 'number' ? input.minWidth : undefined,
      minHeight: typeof input.minHeight === 'number' ? input.minHeight : undefined,
      targetWidth: typeof input.targetWidth === 'number' ? input.targetWidth : undefined,
      targetHeight: typeof input.targetHeight === 'number' ? input.targetHeight : undefined,
    });
    if (!next) {
      return { ok: true, resized: false, bounds: current };
    }
    win.setBounds(next, false);
    return { ok: true, resized: true, bounds: next };
  });

  const spacePopoutWindows = new Map<string, BrowserWindow>();

  ipcMain.handle('window:open-space-popout', async (event, rawInput: unknown) => {
    assertTrustedRenderer(event);
    const input = rawInput && typeof rawInput === 'object' ? (rawInput as Record<string, unknown>) : null;
    const extensionId = typeof input?.extensionId === 'string' ? input.extensionId.trim() : '';
    if (!extensionId || !/^[a-zA-Z0-9._-]{1,128}$/.test(extensionId)) {
      return { ok: false as const, error: 'Invalid extensionId' };
    }
    const existing = spacePopoutWindows.get(extensionId);
    if (existing && !existing.isDestroyed()) {
      if (typeof input?.alwaysOnTop === 'boolean') {
        existing.setAlwaysOnTop(input.alwaysOnTop);
      }
      if (existing.isMinimized()) existing.restore();
      existing.focus();
      return { ok: true as const };
    }

    const senderUrl = event.sender.getURL();
    if (!isTrustedElectronRendererUrl(senderUrl)) {
      return { ok: false as const, error: 'Untrusted renderer origin' };
    }
    const targetUrl = new URL(senderUrl);
    targetUrl.hash = `/extensions/${encodeURIComponent(extensionId)}?chrome=compact`;

    const title = typeof input?.title === 'string' && input.title.trim()
      ? input.title.trim().slice(0, 80)
      : extensionId;
    const alwaysOnTop = input?.alwaysOnTop === true;
    const preloadPath = join(import.meta.dirname, '../preload/index.cjs');

    const popout = new BrowserWindow({
      width: 440,
      height: 680,
      minWidth: 360,
      minHeight: 480,
      title,
      alwaysOnTop,
      autoHideMenuBar: true,
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        preload: preloadPath,
      },
    });
    spacePopoutWindows.set(extensionId, popout);
    attachWindowHistoryNavigation(popout);
    popout.webContents.on('will-attach-webview', (e) => e.preventDefault());
    popout.webContents.on('will-navigate', (e, navUrl) => {
      if (!isTrustedElectronRendererUrl(navUrl)) {
        e.preventDefault();
        const external = normalizeExternalHttpUrl(navUrl);
        if (external) void shell.openExternal(external);
      }
    });
    popout.webContents.setWindowOpenHandler(({ url: openUrl }) => {
      const external = normalizeExternalHttpUrl(openUrl);
      if (external) void shell.openExternal(external);
      return { action: 'deny' };
    });
    popout.on('closed', () => {
      if (spacePopoutWindows.get(extensionId) === popout) {
        spacePopoutWindows.delete(extensionId);
      }
    });
    await popout.loadURL(targetUrl.toString());
    return { ok: true as const };
  });

  const sessionWindows = new Map<string, BrowserWindow>();

  ipcMain.handle('window:open-session-window', async (event, rawInput: unknown) => {
    assertTrustedRenderer(event);
    const input = rawInput && typeof rawInput === 'object' ? (rawInput as Record<string, unknown>) : null;
    const conversationId = typeof input?.conversationId === 'string' ? input.conversationId.trim() : '';
    if (!conversationId || conversationId.length > 256 || /[\u0000-\u001f\u007f]/.test(conversationId)) {
      return { ok: false as const, error: 'Invalid conversationId' };
    }
    const existing = sessionWindows.get(conversationId);
    if (existing && !existing.isDestroyed()) {
      if (existing.isMinimized()) existing.restore();
      existing.focus();
      return { ok: true as const };
    }

    const senderUrl = event.sender.getURL();
    if (!isTrustedElectronRendererUrl(senderUrl)) {
      return { ok: false as const, error: 'Untrusted renderer origin' };
    }
    const targetUrl = new URL(senderUrl);
    targetUrl.hash = `/chat/${encodeURIComponent(conversationId)}`;

    const title = typeof input?.title === 'string' && input.title.trim()
      ? input.title.trim().slice(0, 120)
      : 'xopc';
    const preloadPath = join(import.meta.dirname, '../preload/index.cjs');

    const sessionWin = new BrowserWindow({
      width: 1080,
      height: 760,
      minWidth: 720,
      minHeight: 540,
      title,
      autoHideMenuBar: true,
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        preload: preloadPath,
      },
    });
    sessionWindows.set(conversationId, sessionWin);
    attachWindowHistoryNavigation(sessionWin);
    sessionWin.webContents.on('will-attach-webview', (e) => e.preventDefault());
    sessionWin.webContents.on('will-navigate', (e, navUrl) => {
      if (!isTrustedElectronRendererUrl(navUrl)) {
        e.preventDefault();
        const external = normalizeExternalHttpUrl(navUrl);
        if (external) void shell.openExternal(external);
      }
    });
    sessionWin.webContents.setWindowOpenHandler(({ url: openUrl }) => {
      const external = normalizeExternalHttpUrl(openUrl);
      if (external) void shell.openExternal(external);
      return { action: 'deny' };
    });
    sessionWin.on('closed', () => {
      if (sessionWindows.get(conversationId) === sessionWin) {
        sessionWindows.delete(conversationId);
      }
    });
    await sessionWin.loadURL(targetUrl.toString());
    return { ok: true as const };
  });
}
