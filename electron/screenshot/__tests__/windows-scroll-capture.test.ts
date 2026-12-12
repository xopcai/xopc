import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => {
  const ipcHandlers = new Map<string, (...args: unknown[]) => unknown>();
  const ipcListeners = new Map<string, (...args: unknown[]) => unknown>();
  const createdWindows: Array<{
    options: Record<string, unknown>;
    setBounds: ReturnType<typeof vi.fn>;
    setAlwaysOnTop: ReturnType<typeof vi.fn>;
    setVisibleOnAllWorkspaces: ReturnType<typeof vi.fn>;
    setContentProtection: ReturnType<typeof vi.fn>;
    setIgnoreMouseEvents: ReturnType<typeof vi.fn>;
    blur: ReturnType<typeof vi.fn>;
    show: ReturnType<typeof vi.fn>;
    focus: ReturnType<typeof vi.fn>;
    close: ReturnType<typeof vi.fn>;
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
    setContentProtection = vi.fn();
    setIgnoreMouseEvents = vi.fn();
    blur = vi.fn();
    show = vi.fn();
    focus = vi.fn();
    close = vi.fn();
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

  let cursorPoint = { x: 200, y: 200 };
  const activeWindowsSession = {
    isReady: true,
    start: vi.fn(async () => true),
    moveCursor: vi.fn(async () => true),
    focusWindowAt: vi.fn(async () => true),
    wheel: vi.fn(async () => true),
    captureRegion: vi.fn(),
    close: vi.fn(),
  };

  return {
    ipcHandlers,
    ipcListeners,
    createdWindows,
    MockBrowserWindow,
    getCursorPoint: () => cursorPoint,
    setCursorPoint: (pt: { x: number; y: number }) => {
      cursorPoint = pt;
    },
    activeWindowsSession,
    captureDesktopFrames: vi.fn(),
    captureDisplayRegionRgba: vi.fn(),
    sendPlatformAutoScrollStep: vi.fn(async () => true),
    loadPrivateRendererDocument: vi.fn(async () => undefined),
  };
});

vi.mock('electron', () => ({
  BrowserWindow: mocks.MockBrowserWindow,
  Menu: { buildFromTemplate: vi.fn(() => ({ popup: vi.fn() })) },
  app: { getPath: vi.fn(() => '/tmp') },
  clipboard: { write: vi.fn(), writeText: vi.fn() },
  dialog: { showMessageBox: vi.fn(), showSaveDialog: vi.fn() },
  ipcMain: {
    handle: vi.fn((channel: string, fn: (...args: unknown[]) => unknown) => {
      mocks.ipcHandlers.set(channel, fn);
    }),
    on: vi.fn((channel: string, fn: (...args: unknown[]) => unknown) => {
      mocks.ipcListeners.set(channel, fn);
    }),
    removeHandler: vi.fn((channel: string) => {
      mocks.ipcHandlers.delete(channel);
    }),
    removeAllListeners: vi.fn((channel: string) => {
      mocks.ipcListeners.delete(channel);
    }),
  },
  nativeImage: {
    createFromBuffer: vi.fn(() => ({ isEmpty: () => true })),
    createFromBitmap: vi.fn((buf: Buffer) => ({
      isEmpty: () => false,
      toPNG: () => Buffer.from(`png:${buf.byteLength}`),
    })),
  },
  screen: {
    getAllDisplays: vi.fn(() => [
      { id: 1, bounds: { x: 0, y: 0, width: 1920, height: 1080 }, scaleFactor: 1.5 },
    ]),
    getPrimaryDisplay: vi.fn(() => ({ id: 1, bounds: { x: 0, y: 0, width: 1920, height: 1080 }, scaleFactor: 1.5 })),
    getCursorScreenPoint: vi.fn(() => mocks.getCursorPoint()),
    dipToScreenPoint: vi.fn((pt: { x: number; y: number }) => ({
      x: Math.round(pt.x * 1.5),
      y: Math.round(pt.y * 1.5),
    })),
    dipToScreenRect: vi.fn((_win: unknown, rect: { x: number; y: number; width: number; height: number }) => ({
      x: Math.round(rect.x * 1.5),
      y: Math.round(rect.y * 1.5),
      width: Math.round(rect.width * 1.5),
      height: Math.round(rect.height * 1.5),
    })),
  },
}));

vi.mock('../capture-provider.js', () => ({
  captureDesktopFrames: mocks.captureDesktopFrames,
  captureDisplayRegionRgba: mocks.captureDisplayRegionRgba,
  computeWindowsWheelDelta: (h: number) => (h < 300 ? -120 : h < 600 ? -240 : -360),
  createWindowsScrollSession: () => mocks.activeWindowsSession,
  isAutoScrollSupported: () => true,
  runPlatformLocalOcr: vi.fn(async () => null),
  sendPlatformAutoScrollStep: mocks.sendPlatformAutoScrollStep,
  toWindowsPhysicalPoint: (display: { bounds: { x: number; y: number }; scaleFactor: number }, lx: number, ly: number) => ({
    x: Math.round((display.bounds.x + lx) * display.scaleFactor),
    y: Math.round((display.bounds.y + ly) * display.scaleFactor),
  }),
  toWindowsPhysicalRect: (
    display: { bounds: { x: number; y: number }; scaleFactor: number },
    rect: { x: number; y: number; width: number; height: number },
  ) => ({
    x: Math.round((display.bounds.x + rect.x) * display.scaleFactor),
    y: Math.round((display.bounds.y + rect.y) * display.scaleFactor),
    width: Math.round(rect.width * display.scaleFactor),
    height: Math.round(rect.height * display.scaleFactor),
  }),
}));
vi.mock('../../desktop-screenshot.js', () => ({ captureDesktopScreenshot: vi.fn() }));
vi.mock('../../ipc/system-settings-ipc.js', () => ({ getElectronShellLanguage: () => 'zh' }));
vi.mock('../../private-renderer-document.js', () => ({
  loadPrivateRendererDocument: mocks.loadPrivateRendererDocument,
}));

import { ScreenshotManager, computeAutoScrollAnchorLocal } from '../screenshot-manager.js';
import type { RgbaFrame } from '../stitch.js';
import {
  ScrollSessionFrameDecoder,
  WindowsScrollSession,
  gdiBgraToRgba,
} from '../windows-helper.js';

function encodeSessionFrame(ok: boolean, payload: Buffer = Buffer.alloc(0)): Buffer {
  const header = Buffer.alloc(9);
  header.write('XOPC', 0, 'ascii');
  header[4] = ok ? 1 : 0;
  header.writeUInt32LE(payload.byteLength, 5);
  return Buffer.concat([header, payload]);
}

function makeScrollFrame(width: number, height: number, scrollY: number): RgbaFrame {
  const data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    const docY = scrollY + y;
    for (let x = 0; x < width; x += 1) {
      const idx = (y * width + x) * 4;
      data[idx] = (docY * 37 + x * 3) & 255;
      data[idx + 1] = (docY * 73 + x * 5) & 255;
      data[idx + 2] = (docY * 19 + (docY >> 2) * 41) & 255;
      data[idx + 3] = 255;
    }
  }
  return { width, height, data };
}

beforeEach(() => {
  vi.useFakeTimers();
  mocks.ipcHandlers.clear();
  mocks.ipcListeners.clear();
  mocks.createdWindows.length = 0;
  mocks.setCursorPoint({ x: 200, y: 200 });
  mocks.activeWindowsSession.isReady = true;
  mocks.activeWindowsSession.start.mockReset().mockResolvedValue(true);
  mocks.activeWindowsSession.moveCursor.mockReset().mockResolvedValue(true);
  mocks.activeWindowsSession.focusWindowAt.mockReset().mockResolvedValue(true);
  mocks.activeWindowsSession.wheel.mockReset().mockResolvedValue(true);
  mocks.activeWindowsSession.captureRegion.mockReset();
  mocks.activeWindowsSession.close.mockReset();
  mocks.captureDesktopFrames.mockReset();
  mocks.captureDisplayRegionRgba.mockReset();
  mocks.sendPlatformAutoScrollStep.mockReset().mockResolvedValue(true);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('Windows scroll session framing and GDI pixel conversion', () => {
  it('converts GDI BGRA buffers to opaque RGBA even when alpha bytes are zero', () => {
    const bgra = new Uint8Array([10, 20, 30, 0, 200, 150, 100, 0]);
    const rgba = gdiBgraToRgba(bgra);
    expect(Array.from(rgba)).toEqual([30, 20, 10, 255, 100, 150, 200, 255]);
  });

  it('decodes fragmented frames and skips stray prefix bytes before XOPC magic', () => {
    const decoder = new ScrollSessionFrameDecoder();
    const frame1 = encodeSessionFrame(true, Buffer.from([1, 2, 3, 4]));
    const frame2 = encodeSessionFrame(false, Buffer.alloc(0));
    const combined = Buffer.concat([Buffer.from('banner\r\n'), frame1, frame2]);

    const received = [];
    for (let i = 0; i < combined.byteLength; i += 3) {
      received.push(...decoder.push(combined.subarray(i, Math.min(combined.byteLength, i + 3))));
    }

    expect(received).toHaveLength(2);
    expect(received[0]!.ok).toBe(true);
    expect(Array.from(received[0]!.payload)).toEqual([1, 2, 3, 4]);
    expect(received[1]!.ok).toBe(false);
    expect(received[1]!.payload.byteLength).toBe(0);
  });

  it('runs persistent WindowsScrollSession commands over stdio without spawning per tick', async () => {
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    const stderr = new PassThrough();
    const fakeProc = Object.assign(new EventEmitter(), {
      stdin,
      stdout,
      stderr,
      killed: false,
      kill: vi.fn(() => {
        fakeProc.killed = true;
      }),
    });

    const commands: string[] = [];
    stdin.on('data', (chunk: Buffer) => {
      for (const line of chunk.toString('utf8').split('\n')) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        commands.push(trimmed);
        if (trimmed.startsWith('CAPTURE ')) {
          const [, , , wStr, hStr] = trimmed.split(' ');
          const bytes = Buffer.alloc(Number(wStr) * Number(hStr) * 4);
          bytes[0] = 5; // B
          bytes[1] = 15; // G
          bytes[2] = 25; // R
          bytes[3] = 0; // GDI alpha
          stdout.write(encodeSessionFrame(true, bytes));
        } else {
          stdout.write(encodeSessionFrame(true));
        }
      }
    });

    const spawnSpy = vi.fn(() => fakeProc as never);
    const session = new WindowsScrollSession({
      helperPath: 'C:\\xopc\\voice-hotkey-helper.exe',
      spawnProcess: spawnSpy,
    });

    await expect(session.start()).resolves.toBe(true);
    expect(spawnSpy).toHaveBeenCalledTimes(1);
    expect(spawnSpy).toHaveBeenCalledWith('C:\\xopc\\voice-hotkey-helper.exe', ['--scroll-session']);

    await expect(session.moveCursor(400.4, 300.6)).resolves.toBe(true);
    await expect(session.focusWindowAt(400, 300, 1234)).resolves.toBe(true);
    await expect(session.wheel(400, 300, -360, false)).resolves.toBe(true);
    const frame = await session.captureRegion({ x: 10, y: 20, width: 16, height: 32 });
    expect(frame).not.toBeNull();
    expect(frame!.width).toBe(16);
    expect(frame!.height).toBe(32);
    expect(Array.from(frame!.data.subarray(0, 4))).toEqual([25, 15, 5, 255]);

    session.close();
    expect(commands).toEqual([
      'PING',
      'MOVE 400 301',
      'FOCUS 400 300 1234',
      'WHEEL 400 300 -360 0',
      'CAPTURE 10 20 16 32',
      'QUIT',
    ]);
  });

  it('keeps voice-hotkey-windows.cs compatible with the Windows helper build script', () => {
    const cs = readFileSync(join(process.cwd(), 'electron/native/voice-hotkey-windows.cs'), 'utf8');
    expect(cs).toContain('internal static class VoiceHotkeyHelper');
    expect(cs).toContain('--scroll-session');
    expect(cs).toContain('--scroll');
    expect(cs).toContain('SendInput');
    expect(cs).toContain('BitBlt');
  });
});

describe('Windows ScreenshotManager scroll capture flow', () => {
  it('picks an auto-scroll anchor inside captureRect that avoids an overlapping dock', () => {
    const captureRect = { x: 0, y: 0, width: 1000, height: 800 };
    const overlappingCenterDock = { x: 400, y: 300, width: 268, height: 220 };
    const anchor = computeAutoScrollAnchorLocal(captureRect, overlappingCenterDock);
    expect(anchor.x).toBe(250);
    expect(anchor.y).toBe(400);
  });

  it('disables WH_MOUSE_LL forwarding on Windows and runs native auto-scroll + GDI capture cleanly', async () => {
    vi.stubGlobal('process', { ...process, platform: 'win32' });
    mocks.captureDesktopFrames.mockResolvedValue({
      status: 'ok',
      isWayland: false,
      windows: [],
      frames: [
        {
          displayId: 1,
          bounds: { x: 0, y: 0, width: 1920, height: 1080 },
          scaleFactor: 1.5,
          pixelWidth: 2880,
          pixelHeight: 1620,
          pngBase64: 'AAAA',
        },
      ],
    });

    let scrollOffset = 0;
    mocks.activeWindowsSession.captureRegion.mockImplementation(async () => makeScrollFrame(300, 400, scrollOffset));
    mocks.activeWindowsSession.wheel.mockImplementation(async () => {
      scrollOffset += 90;
      return true;
    });

    const manager = new ScreenshotManager({
      getMainWindow: () => null,
      focusOrCreateMainWindow: () => {},
      getGatewayTarget: () => undefined,
      assertMainRenderer: () => {},
    });
    vi.spyOn(manager, 'getPreferences').mockReturnValue({ hideMainWindow: false });

    await manager.startCapture();
    expect(mocks.createdWindows).toHaveLength(1);
    const overlayWin = mocks.createdWindows[0]!;
    const sessionCall = overlayWin.webContents.send.mock.calls.find(
      ([ch]) => ch === 'screenshot-overlay:session',
    );
    const sessionId = (sessionCall?.[1] as { sessionId: string }).sessionId;

    const scrollStart = mocks.ipcHandlers.get('screenshot-overlay:scroll-start')!;
    const progress = await scrollStart(
      { sender: overlayWin.webContents },
      { sessionId, displayId: 1, rect: { x: 100, y: 100, width: 400, height: 500 } },
    );
    expect(progress).toBeTruthy();

    // Must use click-through WITHOUT `{ forward: true }` on Windows (no WH_MOUSE_LL hook).
    expect(overlayWin.setIgnoreMouseEvents).toHaveBeenCalledWith(true);
    expect(overlayWin.setIgnoreMouseEvents).not.toHaveBeenCalledWith(true, { forward: true });
    expect(overlayWin.blur).toHaveBeenCalled();

    // Report dock bounds to main process so cursor watcher toggles mouse events only over the dock.
    const dockBoundsListener = mocks.ipcListeners.get('screenshot-overlay:scroll-dock-bounds')!;
    dockBoundsListener(
      { sender: overlayWin.webContents },
      { sessionId, displayId: 1, rect: { x: 520, y: 100, width: 268, height: 220 } },
    );

    // Move cursor over dock -> overlay accepts mouse clicks for dock buttons.
    mocks.setCursorPoint({ x: 600, y: 180 });
    await vi.advanceTimersByTimeAsync(40);
    expect(overlayWin.setIgnoreMouseEvents).toHaveBeenLastCalledWith(false);

    // Click "Auto Scroll": overlay returns to click-through, cursor moves to anchor, target window focused!
    const toggleAuto = mocks.ipcHandlers.get('screenshot-overlay:scroll-toggle-auto')!;
    mocks.setCursorPoint({ x: 300, y: 350 });
    const toggleRes = await toggleAuto({ sender: overlayWin.webContents }, { sessionId });
    expect(toggleRes).toEqual({ ok: true, autoScrolling: true });
    expect(overlayWin.setIgnoreMouseEvents).toHaveBeenLastCalledWith(true);
    expect(mocks.activeWindowsSession.moveCursor).toHaveBeenCalledTimes(1);
    expect(mocks.activeWindowsSession.focusWindowAt).toHaveBeenCalledTimes(1);

    // Advance timers so auto-scroll tick fires wheel + settle delay + GDI capture + stitch.
    await vi.advanceTimersByTimeAsync(200);
    expect(mocks.activeWindowsSession.wheel).toHaveBeenCalled();
    expect(mocks.activeWindowsSession.captureRegion).toHaveBeenCalled();
    expect(mocks.captureDisplayRegionRgba).not.toHaveBeenCalled();

    const progressUpdates = overlayWin.webContents.send.mock.calls
      .filter(([ch]) => ch === 'screenshot-overlay:scroll-progress')
      .map(([, payload]) => payload as { frameCount: number; pixelHeight: number });
    expect(progressUpdates.some((p) => p.frameCount >= 2 && p.pixelHeight > 400)).toBe(true);

    // Hovering over the dock pauses synthetic wheel scrolling so the user can click Stop/Done cleanly.
    const wheelCallsBeforeHover = mocks.activeWindowsSession.wheel.mock.calls.length;
    mocks.setCursorPoint({ x: 600, y: 180 });
    await vi.advanceTimersByTimeAsync(350);
    expect(mocks.activeWindowsSession.wheel.mock.calls.length).toBe(wheelCallsBeforeHover);

    manager.dispose();
    expect(mocks.activeWindowsSession.close).toHaveBeenCalledTimes(1);
  });

  it('emits scroll-progress update when auto-scroll wheel dispatch fails so UI button resets', async () => {
    vi.stubGlobal('process', { ...process, platform: 'win32' });
    mocks.captureDesktopFrames.mockResolvedValue({
      status: 'ok',
      isWayland: false,
      windows: [],
      frames: [
        {
          displayId: 1,
          bounds: { x: 0, y: 0, width: 1920, height: 1080 },
          scaleFactor: 1,
          pixelWidth: 1920,
          pixelHeight: 1080,
          pngBase64: 'AAAA',
        },
      ],
    });
    mocks.activeWindowsSession.captureRegion.mockResolvedValue(makeScrollFrame(200, 300, 0));
    mocks.activeWindowsSession.wheel.mockResolvedValue(false);

    const manager = new ScreenshotManager({
      getMainWindow: () => null,
      focusOrCreateMainWindow: () => {},
      getGatewayTarget: () => undefined,
      assertMainRenderer: () => {},
    });
    vi.spyOn(manager, 'getPreferences').mockReturnValue({ hideMainWindow: false });

    await manager.startCapture();
    const overlayWin = mocks.createdWindows[0]!;
    const sessionCall = overlayWin.webContents.send.mock.calls.find(
      ([ch]) => ch === 'screenshot-overlay:session',
    );
    const sessionId = (sessionCall?.[1] as { sessionId: string }).sessionId;

    await mocks.ipcHandlers.get('screenshot-overlay:scroll-start')!(
      { sender: overlayWin.webContents },
      { sessionId, displayId: 1, rect: { x: 100, y: 100, width: 300, height: 400 } },
    );
    await mocks.ipcHandlers.get('screenshot-overlay:scroll-toggle-auto')!(
      { sender: overlayWin.webContents },
      { sessionId },
    );

    await vi.advanceTimersByTimeAsync(200);
    const lastProgress = overlayWin.webContents.send.mock.calls
      .filter(([ch]) => ch === 'screenshot-overlay:scroll-progress')
      .map(([, payload]) => payload as { autoScrolling: boolean; statusMessage?: string })
      .at(-1);

    expect(lastProgress?.autoScrolling).toBe(false);
    expect(lastProgress?.statusMessage).toBeTruthy();

    manager.dispose();
  });
});
