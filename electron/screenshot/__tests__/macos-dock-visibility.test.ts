import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => {
  const createdWindows: Array<{
    options: Record<string, unknown>;
    setBounds: ReturnType<typeof vi.fn>;
    setAlwaysOnTop: ReturnType<typeof vi.fn>;
    setVisibleOnAllWorkspaces: ReturnType<typeof vi.fn>;
    show: ReturnType<typeof vi.fn>;
    destroy: ReturnType<typeof vi.fn>;
    once: ReturnType<typeof vi.fn>;
    isDestroyed: ReturnType<typeof vi.fn>;
    webContents: {
      setWindowOpenHandler: ReturnType<typeof vi.fn>;
      on: ReturnType<typeof vi.fn>;
      send: ReturnType<typeof vi.fn>;
    };
  }> = [];

  class MockBrowserWindow {
    static getAllWindows = vi.fn(() => []);
    setBounds = vi.fn();
    setAlwaysOnTop = vi.fn();
    setVisibleOnAllWorkspaces = vi.fn();
    show = vi.fn();
    destroy = vi.fn();
    once = vi.fn();
    isDestroyed = vi.fn(() => false);
    webContents = {
      setWindowOpenHandler: vi.fn(),
      on: vi.fn(),
      send: vi.fn(),
    };

    constructor(readonly options: Record<string, unknown>) {
      createdWindows.push(this);
    }
  }

  return {
    createdWindows,
    MockBrowserWindow,
    captureDesktopFrames: vi.fn(),
    loadPrivateRendererDocument: vi.fn(async () => undefined),
  };
});

vi.mock('electron', () => ({
  BrowserWindow: mocks.MockBrowserWindow,
  Menu: { buildFromTemplate: vi.fn(() => ({ popup: vi.fn() })) },
  clipboard: { writeImage: vi.fn(), writeText: vi.fn() },
  dialog: { showMessageBox: vi.fn(), showSaveDialog: vi.fn() },
  ipcMain: {
    handle: vi.fn(),
    on: vi.fn(),
    removeHandler: vi.fn(),
    removeAllListeners: vi.fn(),
  },
  nativeImage: { createFromBuffer: vi.fn(() => ({ isEmpty: () => true })) },
  screen: { getAllDisplays: vi.fn(() => []), getPrimaryDisplay: vi.fn() },
}));

vi.mock('../capture-provider.js', () => ({
  captureDesktopFrames: mocks.captureDesktopFrames,
  captureDisplayRegionRgba: vi.fn(),
  isAutoScrollSupported: () => false,
  performScrollStep: vi.fn(),
  recognizeTextFromPng: vi.fn(),
  rgbaFrameToPngBuffer: vi.fn(),
}));
vi.mock('../../desktop-screenshot.js', () => ({ captureDesktopScreenshot: vi.fn() }));
vi.mock('../../ipc/system-settings-ipc.js', () => ({ getElectronShellLanguage: () => 'en' }));
vi.mock('../../private-renderer-document.js', () => ({
  loadPrivateRendererDocument: mocks.loadPrivateRendererDocument,
}));

import { ScreenshotPinManager } from '../pin-manager.js';
import { ScreenshotManager } from '../screenshot-manager.js';

beforeEach(() => {
  mocks.createdWindows.length = 0;
  vi.clearAllMocks();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('macOS Dock and Command+Tab visibility during screenshot flows', () => {
  it('sets skipTransformProcessType on screenshot overlay windows on macOS', async () => {
    vi.stubGlobal('process', { ...process, platform: 'darwin' });
    mocks.captureDesktopFrames.mockResolvedValue({
      status: 'ok',
      isWayland: false,
      windows: [],
      frames: [
        {
          displayId: 1,
          bounds: { x: 0, y: 0, width: 1440, height: 900 },
          scaleFactor: 2,
          pixelWidth: 2880,
          pixelHeight: 1800,
          pngBase64: 'AAAA',
        },
      ],
    });

    const manager = new ScreenshotManager({
      getMainWindow: () => null,
      focusOrCreateMainWindow: () => {},
      getGatewayTarget: () => undefined,
      assertMainRenderer: () => {},
    });
    vi.spyOn(manager, 'getPreferences').mockReturnValue({ hideMainWindow: false });

    const result = await manager.startCapture();
    expect(result).toEqual({ ok: true });
    expect(mocks.createdWindows).toHaveLength(1);
    expect(mocks.createdWindows[0]!.setVisibleOnAllWorkspaces).toHaveBeenCalledExactlyOnceWith(true, {
      visibleOnFullScreen: true,
      skipTransformProcessType: true,
    });

    manager.dispose();
  });

  it('sets skipTransformProcessType on screenshot pin windows on macOS', async () => {
    vi.stubGlobal('process', { ...process, platform: 'darwin' });
    const pinManager = new ScreenshotPinManager({
      onCopy: vi.fn(),
      onSave: vi.fn(async () => undefined),
      onSendToChat: vi.fn(),
      getLanguage: () => 'en',
    });

    await pinManager.createPin({
      screenBounds: { x: 100, y: 120, width: 320, height: 240 },
      pngBase64: 'AAAA',
      scaleFactor: 2,
    });

    expect(mocks.createdWindows).toHaveLength(1);
    expect(mocks.createdWindows[0]!.setVisibleOnAllWorkspaces).toHaveBeenCalledExactlyOnceWith(true, {
      visibleOnFullScreen: true,
      skipTransformProcessType: true,
    });

    pinManager.dispose();
  });
});
