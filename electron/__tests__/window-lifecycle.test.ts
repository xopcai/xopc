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
  focusOrCreateWindow,
  hideMainWindow,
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
