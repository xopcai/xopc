import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { IpcMain, IpcMainEvent, IpcMainInvokeEvent, NativeImage } from 'electron';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => {
  const createdWindows: Array<{
    options: Record<string, unknown>;
    setAlwaysOnTop: ReturnType<typeof vi.fn>;
    setVisibleOnAllWorkspaces: ReturnType<typeof vi.fn>;
    show: ReturnType<typeof vi.fn>;
    showInactive: ReturnType<typeof vi.fn>;
    isMinimized: ReturnType<typeof vi.fn>;
    restore: ReturnType<typeof vi.fn>;
    destroy: ReturnType<typeof vi.fn>;
    close: ReturnType<typeof vi.fn>;
    on: ReturnType<typeof vi.fn>;
    isDestroyed: ReturnType<typeof vi.fn>;
    webContents: {
      mainFrame: { url: string };
      setWindowOpenHandler: ReturnType<typeof vi.fn>;
      on: ReturnType<typeof vi.fn>;
      send: ReturnType<typeof vi.fn>;
      startDrag: ReturnType<typeof vi.fn>;
    };
  }> = [];

  class MockBrowserWindow {
    setAlwaysOnTop = vi.fn();
    setVisibleOnAllWorkspaces = vi.fn();
    show = vi.fn();
    showInactive = vi.fn();
    isMinimized = vi.fn(() => false);
    restore = vi.fn();
    destroy = vi.fn();
    close = vi.fn();
    on = vi.fn();
    isDestroyed = vi.fn(() => false);
    webContents = {
      mainFrame: { url: 'xopc-renderer://permission-guide/' },
      setWindowOpenHandler: vi.fn(),
      on: vi.fn(),
      send: vi.fn(),
      startDrag: vi.fn(),
    };

    constructor(readonly options: Record<string, unknown>) {
      createdWindows.push(this);
    }
  }

  const fakeDragIcon = {
    isEmpty: () => false,
    toDataURL: () => 'data:image/png;base64,DRAG_ICON',
  } as unknown as NativeImage;

  const fakeIcon = {
    isEmpty: () => false,
    toDataURL: () => 'data:image/png;base64,ICON',
    resize: vi.fn(() => fakeDragIcon),
  } as unknown as NativeImage;

  const fakeBundledIcon = {
    isEmpty: () => false,
    toDataURL: () => 'data:image/png;base64,BUNDLED_ICON',
    resize: vi.fn(() => fakeDragIcon),
  } as unknown as NativeImage;

  const emptyIcon = {
    isEmpty: () => true,
    toDataURL: () => '',
  } as unknown as NativeImage;

  return {
    createdWindows,
    MockBrowserWindow,
    fakeIcon,
    fakeDragIcon,
    fakeBundledIcon,
    emptyIcon,
    openMacosPrivacyPane: vi.fn(async () => true),
    loadPrivateRendererDocument: vi.fn(async () => undefined),
    getFileIcon: vi.fn(async () => fakeIcon),
    createFromPath: vi.fn(() => emptyIcon),
    showItemInFolder: vi.fn(),
    getDisplayMatching: vi.fn(() => ({ workArea: { x: 0, y: 0, width: 1440, height: 900 } })),
    getCursorScreenPoint: vi.fn(() => ({ x: 400, y: 300 })),
    getDisplayNearestPoint: vi.fn(() => ({ workArea: { x: 0, y: 0, width: 1440, height: 900 } })),
    getPrimaryDisplay: vi.fn(() => ({ workArea: { x: 0, y: 0, width: 1440, height: 900 } })),
  };
});

vi.mock('electron', () => ({
  app: {
    isPackaged: false,
    getName: () => 'xopc',
    getFileIcon: mocks.getFileIcon,
  },
  BrowserWindow: mocks.MockBrowserWindow,
  nativeImage: {
    createFromPath: mocks.createFromPath,
  },
  screen: {
    getDisplayMatching: mocks.getDisplayMatching,
    getCursorScreenPoint: mocks.getCursorScreenPoint,
    getDisplayNearestPoint: mocks.getDisplayNearestPoint,
    getPrimaryDisplay: mocks.getPrimaryDisplay,
  },
  shell: {
    showItemInFolder: mocks.showItemInFolder,
  },
}));

vi.mock('../ipc/privacy-deep-links.js', () => ({
  openMacosPrivacyPane: mocks.openMacosPrivacyPane,
}));

vi.mock('../ipc/system-settings-ipc.js', () => ({
  getElectronShellLanguage: () => 'zh',
  guidedMacosPermissionStatus: vi.fn(async () => 'denied'),
}));

vi.mock('../ipc/trusted-renderer.js', () => ({
  assertMainRenderer: vi.fn(),
}));

vi.mock('../private-renderer-document.js', () => ({
  loadPrivateRendererDocument: mocks.loadPrivateRendererDocument,
}));

import { registerPermissionGuideIpc } from '../permissions/guide.js';

let tempRoot: string | undefined;

beforeEach(() => {
  mocks.createdWindows.length = 0;
  vi.clearAllMocks();
});

afterEach(() => {
  vi.unstubAllGlobals();
  if (tempRoot) {
    rmSync(tempRoot, { recursive: true, force: true });
    tempRoot = undefined;
  }
});

describe('registerPermissionGuideIpc', () => {
  it('opens macOS Screen Recording settings and floating drag-and-drop guide even without a main window', async () => {
    tempRoot = mkdtempSync(join(tmpdir(), 'xopc-perm-guide-'));
    const bundlePath = join(tempRoot, 'xopc.app');
    const execPath = join(bundlePath, 'Contents', 'MacOS', 'xopc');
    mkdirSync(join(bundlePath, 'Contents', 'MacOS'), { recursive: true });
    vi.stubGlobal('process', { ...process, platform: 'darwin', execPath });

    const handlers = new Map<string, (...args: unknown[]) => unknown>();
    const listeners = new Map<string, (...args: unknown[]) => unknown>();
    const ipc = {
      handle: vi.fn((channel: string, fn: (...args: unknown[]) => unknown) => {
        handlers.set(channel, fn);
      }),
      on: vi.fn((channel: string, fn: (...args: unknown[]) => unknown) => {
        listeners.set(channel, fn);
      }),
    } as unknown as IpcMain;

    const controller = registerPermissionGuideIpc(ipc, () => null);
    const result = await controller.open('screen');

    expect(result).toEqual({ ok: true });
    expect(mocks.openMacosPrivacyPane).toHaveBeenCalledExactlyOnceWith('screen');
    expect(mocks.getDisplayNearestPoint).toHaveBeenCalledWith({ x: 400, y: 300 });
    expect(mocks.createdWindows).toHaveLength(1);

    const win = mocks.createdWindows[0]!;
    expect(win.setAlwaysOnTop).toHaveBeenCalledWith(true, 'floating');
    expect(win.setVisibleOnAllWorkspaces).toHaveBeenCalledWith(true, {
      visibleOnFullScreen: true,
      skipTransformProcessType: true,
    });
    expect(win.webContents.send).toHaveBeenCalledWith('permission-guide:refresh');
    expect(win.showInactive).toHaveBeenCalledTimes(1);

    const guideEvent = {
      sender: win.webContents,
      senderFrame: win.webContents.mainFrame,
    } as unknown as IpcMainEvent & IpcMainInvokeEvent;

    listeners.get('permission-guide:drag')?.(guideEvent);
    expect(win.webContents.startDrag).toHaveBeenCalledExactlyOnceWith({
      file: bundlePath,
      icon: mocks.fakeDragIcon,
    });

    await handlers.get('permission-guide:reveal')?.(guideEvent);
    expect(mocks.showItemInFolder).toHaveBeenCalledExactlyOnceWith(bundlePath);
  });

  it('prefers the bundled xopc brand icon over macOS getFileIcon when available', async () => {
    mocks.createFromPath.mockReturnValueOnce(mocks.fakeBundledIcon);
    tempRoot = mkdtempSync(join(tmpdir(), 'xopc-perm-guide-'));
    const bundlePath = join(tempRoot, 'xopc.app');
    const execPath = join(bundlePath, 'Contents', 'MacOS', 'xopc');
    mkdirSync(join(bundlePath, 'Contents', 'MacOS'), { recursive: true });
    vi.stubGlobal('process', { ...process, platform: 'darwin', execPath });

    const handlers = new Map<string, (...args: unknown[]) => unknown>();
    const ipc = {
      handle: vi.fn((channel: string, fn: (...args: unknown[]) => unknown) => {
        handlers.set(channel, fn);
      }),
      on: vi.fn(),
    } as unknown as IpcMain;

    const controller = registerPermissionGuideIpc(ipc, () => null);
    await controller.open('screen');

    const win = mocks.createdWindows[0]!;
    const guideEvent = {
      sender: win.webContents,
      senderFrame: win.webContents.mainFrame,
    } as unknown as IpcMainInvokeEvent;

    const status = await handlers.get('permission-guide:status')?.(guideEvent) as { icon: string };
    expect(status.icon).toBe('data:image/png;base64,BUNDLED_ICON');
    expect(mocks.getFileIcon).not.toHaveBeenCalled();
  });
});
