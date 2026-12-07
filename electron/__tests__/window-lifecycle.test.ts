import { describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({
  app: { isPackaged: false, quit: vi.fn(), getPath: vi.fn(() => '/tmp') },
  dialog: { showMessageBox: vi.fn() },
  shell: { openExternal: vi.fn() },
}));
vi.mock('../auto-updater.js', () => ({ hasPendingInstall: () => false }));

import { focusOrCreateWindow, type MainWindowFocusTarget } from '../ipc/window-lifecycle.js';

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
