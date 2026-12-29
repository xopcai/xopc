import { EventEmitter } from 'node:events';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  appQuit: vi.fn(),
  isPackaged: false,
  hasPendingInstall: false,
  keepInBackground: false,
}));

vi.mock('electron', () => ({
  app: {
    get isPackaged() { return mocks.isPackaged; },
    quit: mocks.appQuit,
    getPath: vi.fn(() => '/tmp'),
  },
  dialog: { showMessageBox: vi.fn() },
  shell: { openExternal: vi.fn() },
}));
vi.mock('../auto-updater.js', () => ({ hasPendingInstall: () => mocks.hasPendingInstall }));
vi.mock('../ipc/system-settings-ipc.js', () => ({
  getElectronShellLanguage: () => 'en',
  shouldKeepAppInBackground: () => mocks.keepInBackground,
}));
vi.mock('../tray.js', () => ({ hasSystemTray: () => true }));

import { getElectronMenuMessages } from '../i18n.js';
import {
  attachMainWindowCloseHandler,
  attachMainWindowDiagnostics,
  attachWindowHistoryNavigation,
  focusOrCreateWindow,
  hasMainFrameLoadFailed,
  hideMainWindow,
  type HistoryNavigationWindowTarget,
  type MainWindowFocusTarget,
  type MainWindowHideTarget,
} from '../ipc/window-lifecycle.js';

function createWindowStub(overrides: Partial<MainWindowFocusTarget> = {}): MainWindowFocusTarget {
  return {
    isDestroyed: vi.fn(() => false),
    isMinimized: vi.fn(() => false),
    restore: vi.fn(),
    show: vi.fn(),
    focus: vi.fn(),
    ...overrides,
  };
}

function createCloseableWindowStub(overrides: Partial<MainWindowHideTarget> = {}) {
  const emitter = new EventEmitter();
  return Object.assign(emitter, {
    isDestroyed: vi.fn(() => false),
    isFullScreen: vi.fn(() => false),
    setFullScreen: vi.fn(),
    hide: vi.fn(),
    minimize: vi.fn(),
    ...overrides,
  });
}

beforeEach(() => {
  mocks.appQuit.mockReset();
  mocks.isPackaged = false;
  mocks.hasPendingInstall = false;
  mocks.keepInBackground = false;
});

describe('focusOrCreateWindow', () => {
  it('creates a new window when no main window exists or it is destroyed', () => {
    const createWindow = vi.fn();
    focusOrCreateWindow(null, createWindow);
    focusOrCreateWindow(createWindowStub({ isDestroyed: () => true }), createWindow);
    expect(createWindow).toHaveBeenCalledTimes(2);
  });

  it('shows and focuses an existing hidden window without recreating it', () => {
    const win = createWindowStub();
    const createWindow = vi.fn();
    focusOrCreateWindow(win, createWindow);
    expect(createWindow).not.toHaveBeenCalled();
    expect(win.restore).not.toHaveBeenCalled();
    expect(win.show).toHaveBeenCalledTimes(1);
    expect(win.focus).toHaveBeenCalledTimes(1);
  });

  it('restores, shows, and focuses a minimized window', () => {
    const win = createWindowStub({ isMinimized: () => true });
    const createWindow = vi.fn();
    focusOrCreateWindow(win, createWindow);
    expect(createWindow).not.toHaveBeenCalled();
    expect(win.restore).toHaveBeenCalledTimes(1);
    expect(win.show).toHaveBeenCalledTimes(1);
    expect(win.focus).toHaveBeenCalledTimes(1);
  });
});

describe('hideMainWindow & attachMainWindowCloseHandler', () => {
  it('exits fullscreen before hiding on macOS', () => {
    const win = createCloseableWindowStub({ isFullScreen: () => true });
    hideMainWindow(win as unknown as MainWindowHideTarget, 'darwin');
    expect(win.setFullScreen).toHaveBeenCalledWith(false);
    expect(win.hide).not.toHaveBeenCalled();
    win.emit('leave-full-screen');
    expect(win.hide).toHaveBeenCalledTimes(1);
  });

  it('hides the window instead of quitting on macOS even when background mode is disabled', () => {
    mocks.keepInBackground = false;
    const win = createCloseableWindowStub();
    attachMainWindowCloseHandler(win as never, {
      isAppQuitting: () => false,
      getMenuMessages: () => getElectronMenuMessages('en'),
      platform: 'darwin',
    });
    const preventDefault = vi.fn();
    win.emit('close', { preventDefault });
    expect(preventDefault).toHaveBeenCalledTimes(1);
    expect(win.hide).toHaveBeenCalledTimes(1);
    expect(mocks.appQuit).not.toHaveBeenCalled();
  });

  it('allows closing normally when app is quitting', () => {
    const win = createCloseableWindowStub();
    attachMainWindowCloseHandler(win as never, {
      isAppQuitting: () => true,
      getMenuMessages: () => getElectronMenuMessages('en'),
      platform: 'darwin',
    });
    const preventDefault = vi.fn();
    win.emit('close', { preventDefault });
    expect(preventDefault).not.toHaveBeenCalled();
    expect(win.hide).not.toHaveBeenCalled();
    expect(mocks.appQuit).not.toHaveBeenCalled();
  });

  it('quits on Linux when background mode is disabled', () => {
    mocks.keepInBackground = false;
    const win = createCloseableWindowStub();
    attachMainWindowCloseHandler(win as never, {
      isAppQuitting: () => false,
      getMenuMessages: () => getElectronMenuMessages('en'),
      platform: 'linux',
    });
    const preventDefault = vi.fn();
    win.emit('close', { preventDefault });
    expect(preventDefault).toHaveBeenCalledTimes(1);
    expect(win.hide).not.toHaveBeenCalled();
    expect(mocks.appQuit).toHaveBeenCalledTimes(1);
  });
});

describe('attachWindowHistoryNavigation', () => {
  function createHistoryWindowStub(url = 'http://127.0.0.1:18790/#/assistant') {
    const emitter = new EventEmitter();
    const send = vi.fn();
    let currentUrl = url;
    let destroyed = false;
    const win = Object.assign(emitter, {
      isDestroyed: vi.fn(() => destroyed),
      webContents: {
        isDestroyed: vi.fn(() => destroyed),
        getURL: vi.fn(() => currentUrl),
        send,
      },
      setUrl(next: string) {
        currentUrl = next;
      },
      setDestroyed(value: boolean) {
        destroyed = value;
      },
    });
    return { win, send };
  }

  it('forwards Windows/Linux app-command browser-backward and browser-forward events', () => {
    const { win, send } = createHistoryWindowStub();
    attachWindowHistoryNavigation(win as unknown as HistoryNavigationWindowTarget);

    win.emit('app-command', {}, 'browser-backward');
    win.emit('app-command', {}, 'browser-forward');
    win.emit('app-command', {}, 'media-play-pause');

    expect(send).toHaveBeenNthCalledWith(1, 'menu:history-navigate', -1);
    expect(send).toHaveBeenNthCalledWith(2, 'menu:history-navigate', 1);
    expect(send).toHaveBeenCalledTimes(2);
  });

  it('forwards macOS horizontal swipe events and ignores vertical swipes', () => {
    const { win, send } = createHistoryWindowStub();
    attachWindowHistoryNavigation(win as unknown as HistoryNavigationWindowTarget);

    win.emit('swipe', {}, 'left');
    win.emit('swipe', {}, 'right');
    win.emit('swipe', {}, 'up');
    win.emit('swipe', {}, 'down');

    expect(send).toHaveBeenNthCalledWith(1, 'menu:history-navigate', -1);
    expect(send).toHaveBeenNthCalledWith(2, 'menu:history-navigate', 1);
    expect(send).toHaveBeenCalledTimes(2);
  });

  it('routes navigation to a focused embedded browser tab before the main window', () => {
    const { win, send } = createHistoryWindowStub();
    const onEmbeddedBrowserNavigate = vi.fn(() => true);
    attachWindowHistoryNavigation(win as unknown as HistoryNavigationWindowTarget, {
      onEmbeddedBrowserNavigate,
    });

    win.emit('app-command', {}, 'browser-backward');
    win.emit('swipe', {}, 'right');

    expect(onEmbeddedBrowserNavigate).toHaveBeenNthCalledWith(1, -1);
    expect(onEmbeddedBrowserNavigate).toHaveBeenNthCalledWith(2, 1);
    expect(send).not.toHaveBeenCalled();
  });

  it('ignores untrusted renderer pages and destroyed windows', () => {
    const { win, send } = createHistoryWindowStub('data:text/html,loading');
    attachWindowHistoryNavigation(win as unknown as HistoryNavigationWindowTarget);

    win.emit('app-command', {}, 'browser-backward');
    expect(send).not.toHaveBeenCalled();

    win.setUrl('http://127.0.0.1:18790/#/notes');
    win.setDestroyed(true);
    win.emit('swipe', {}, 'left');
    expect(send).not.toHaveBeenCalled();
  });

  it('tracks main-frame load failures and clears them once the main frame finishes loading', () => {
    const webContents = Object.assign(new EventEmitter(), {
      getURL: vi.fn(() => 'http://127.0.0.1:18790/'),
      isLoading: vi.fn(() => false),
      isCrashed: vi.fn(() => false),
      isDestroyed: vi.fn(() => false),
      isDevToolsOpened: vi.fn(() => false),
    });
    const win = Object.assign(new EventEmitter(), {
      isDestroyed: vi.fn(() => false),
      isVisible: vi.fn(() => true),
      isMinimized: vi.fn(() => false),
      isFocused: vi.fn(() => true),
      getBounds: vi.fn(() => ({ x: 0, y: 0, width: 1200, height: 800 })),
      webContents,
    });
    attachMainWindowDiagnostics(win as never, {
      debugWindowLifecycle: false,
      isCrashReporterStarted: () => false,
      isAppQuitting: () => false,
      openBrowserOnRendererCrash: false,
      getLastGatewayConsoleHref: () => 'http://127.0.0.1:18790/',
    });

    expect(hasMainFrameLoadFailed(win as never)).toBe(false);
    // Aborted navigation (-3) or subframe failure should not mark main frame failed.
    webContents.emit('did-fail-load', {}, -3, 'ERR_ABORTED', 'http://127.0.0.1:18790/', true);
    webContents.emit('did-fail-load', {}, -102, 'ERR_CONNECTION_REFUSED', 'http://127.0.0.1:18790/sub', false);
    expect(hasMainFrameLoadFailed(win as never)).toBe(false);

    // Main-frame connection failure marks window for recovery reload.
    webContents.emit('did-fail-load', {}, -102, 'ERR_CONNECTION_REFUSED', 'http://127.0.0.1:18790/', true);
    expect(hasMainFrameLoadFailed(win as never)).toBe(true);

    // Successful main-frame load clears the flag.
    webContents.emit('did-frame-finish-load', {}, true);
    expect(hasMainFrameLoadFailed(win as never)).toBe(false);
  });
});
