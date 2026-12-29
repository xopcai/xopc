import type { BrowserWindow, IpcMain, IpcMainInvokeEvent } from 'electron';
import { afterEach, describe, expect, it, vi } from 'vitest';

const electronMocks = vi.hoisted(() => {
  const writeText = vi.fn();
  const readText = vi.fn(() => 'clipboard-secret');
  const fromWebContents = vi.fn();
  const getFocusedWindow = vi.fn();
  const getSources = vi.fn();
  const getMediaAccessStatus = vi.fn(() => 'granted');
  const setPermissionCheckHandler = vi.fn();
  const setPermissionRequestHandler = vi.fn();
  const setDisplayMediaRequestHandler = vi.fn();
  return {
    writeText,
    readText,
    fromWebContents,
    getFocusedWindow,
    getSources,
    getMediaAccessStatus,
    setPermissionCheckHandler,
    setPermissionRequestHandler,
    setDisplayMediaRequestHandler,
  };
});

vi.mock('electron', () => ({
  BrowserWindow: {
    fromWebContents: electronMocks.fromWebContents,
    getFocusedWindow: electronMocks.getFocusedWindow,
  },
  app: { isPackaged: false },
  clipboard: {
    writeText: electronMocks.writeText,
    readText: electronMocks.readText,
  },
  desktopCapturer: { getSources: electronMocks.getSources },
  session: {
    defaultSession: {
      setPermissionCheckHandler: electronMocks.setPermissionCheckHandler,
      setPermissionRequestHandler: electronMocks.setPermissionRequestHandler,
      setDisplayMediaRequestHandler: electronMocks.setDisplayMediaRequestHandler,
    },
  },
  shell: { openExternal: vi.fn() },
  systemPreferences: {
    getMediaAccessStatus: electronMocks.getMediaAccessStatus,
  },
}));

vi.mock('../menu.js', () => ({
  buildAppMenuModel: vi.fn(() => []),
  invokeAppMenuAction: vi.fn(() => ({ ok: true })),
}));

vi.mock('../auto-updater.js', () => ({ hasPendingInstall: () => false }));

import { getElectronMenuMessages } from '../i18n.js';
import {
  assertGatewayCredentialRenderer,
  assertMainRenderer,
  assertTrustedRenderer,
  isTrustedElectronRendererUrl,
  setTrustedDesktopOrigin,
} from '../ipc/trusted-renderer.js';
import {
  computeExpandedWindowBounds,
  registerSessionPermissionHandlers,
  registerWindowShellIpc,
} from '../ipc/window-shell-ipc.js';

function createMockWindow(url: string) {
  let fullscreen = false;
  const mainFrame = { url };
  const webContents = {
    getURL: () => url,
    mainFrame,
  };
  const win = {
    isDestroyed: () => false,
    isFullScreen: () => fullscreen,
    setFullScreen: vi.fn((next: boolean) => {
      fullscreen = next;
    }),
    webContents,
  } as unknown as BrowserWindow;
  return { win, webContents, mainFrame };
}

function createInvokeEvent(params: {
  contentsUrl: string;
  frameUrl?: string;
  sender?: unknown;
  mainFrame?: unknown;
  senderFrame?: unknown;
}): IpcMainInvokeEvent {
  const mainFrame = params.mainFrame ?? { url: params.contentsUrl };
  const senderFrame =
    params.senderFrame !== undefined
      ? params.senderFrame
      : params.frameUrl !== undefined
        ? { url: params.frameUrl }
        : mainFrame;
  const sender = params.sender ?? {
    getURL: () => params.contentsUrl,
    mainFrame,
  };
  return {
    sender,
    senderFrame,
  } as unknown as IpcMainInvokeEvent;
}

afterEach(() => {
  setTrustedDesktopOrigin(undefined);
  vi.clearAllMocks();
});

describe('isTrustedElectronRendererUrl', () => {
  it('allows embedded loopback gateway URLs', () => {
    expect(isTrustedElectronRendererUrl('http://127.0.0.1:18790/?token=abc#/chat')).toBe(true);
    expect(isTrustedElectronRendererUrl('http://localhost:5173/#/chat')).toBe(true);
  });

  it('rejects non-loopback and non-http URLs', () => {
    expect(isTrustedElectronRendererUrl('https://xopc.ai/docs')).toBe(false);
    expect(isTrustedElectronRendererUrl('file:///tmp/index.html')).toBe(false);
    expect(isTrustedElectronRendererUrl(undefined)).toBe(false);
  });

  it('restricts to the pinned desktop origin and root entry paths once configured', () => {
    setTrustedDesktopOrigin('http://127.0.0.1:41234');
    expect(isTrustedElectronRendererUrl('http://127.0.0.1:41234/?gateway=1#/chat')).toBe(true);
    expect(isTrustedElectronRendererUrl('http://127.0.0.1:41234/index.html#/tasks')).toBe(true);
    expect(isTrustedElectronRendererUrl('http://127.0.0.1:41234/api/preview/html')).toBe(false);
    expect(isTrustedElectronRendererUrl('http://127.0.0.1:18790/#/chat')).toBe(false);
  });
});

describe('assertTrustedRenderer & assertMainRenderer', () => {
  it('rejects untrusted subframes even when top-level webContents is on a trusted URL', () => {
    const main = createMockWindow('http://localhost:5173/#/chat');
    const iframeEvent = createInvokeEvent({
      contentsUrl: 'http://localhost:5173/#/chat',
      sender: main.webContents,
      mainFrame: main.mainFrame,
      senderFrame: { url: 'https://evil.example/embed' },
    });
    expect(() => assertTrustedRenderer(iframeEvent)).toThrow('IPC denied from untrusted renderer');

    setTrustedDesktopOrigin('http://127.0.0.1:41234');
    const pinnedMain = createMockWindow('http://127.0.0.1:41234/?gateway=1#/chat');
    const sandboxPreviewEvent = createInvokeEvent({
      contentsUrl: 'http://127.0.0.1:41234/?gateway=1#/chat',
      sender: pinnedMain.webContents,
      mainFrame: pinnedMain.mainFrame,
      senderFrame: { url: 'http://127.0.0.1:41234/api/preview/html' },
    });
    expect(() => assertTrustedRenderer(sandboxPreviewEvent)).toThrow('IPC denied from untrusted renderer');
  });

  it('enforces mainWindow top-level frame in assertMainRenderer', () => {
    setTrustedDesktopOrigin('http://127.0.0.1:41234');
    const main = createMockWindow('http://127.0.0.1:41234/?gateway=1#/chat');
    const helper = createMockWindow('http://127.0.0.1:41234/?gateway=1#/tasks');

    const validMainEvent = createInvokeEvent({
      contentsUrl: 'http://127.0.0.1:41234/?gateway=1#/chat',
      sender: main.webContents,
      mainFrame: main.mainFrame,
      senderFrame: main.mainFrame,
    });
    expect(() => assertMainRenderer(validMainEvent, main.win)).not.toThrow();

    const helperEvent = createInvokeEvent({
      contentsUrl: 'http://127.0.0.1:41234/?gateway=1#/tasks',
      sender: helper.webContents,
      mainFrame: helper.mainFrame,
      senderFrame: helper.mainFrame,
    });
    expect(() => assertMainRenderer(helperEvent, main.win)).toThrow('IPC requires the main frame');
  });
});

describe('assertGatewayCredentialRenderer', () => {
  it('allows mainWindow on expected origin while blocking unowned views and mismatched origins', () => {
    const origin = 'http://127.0.0.1:41234';
    setTrustedDesktopOrigin(origin);
    const main = createMockWindow(`${origin}/?gateway=1#/chat`);
    const browserGuest = createMockWindow(`${origin}/`);

    const mainEvent = createInvokeEvent({
      contentsUrl: `${origin}/?gateway=1#/chat`,
      sender: main.webContents,
      mainFrame: main.mainFrame,
      senderFrame: main.mainFrame,
    });
    const guestEvent = createInvokeEvent({
      contentsUrl: `${origin}/`,
      sender: browserGuest.webContents,
      mainFrame: browserGuest.mainFrame,
      senderFrame: browserGuest.mainFrame,
    });

    expect(() =>
      assertGatewayCredentialRenderer(mainEvent, {
        mainWindow: main.win,
        expectedOrigins: [origin],
      }),
    ).not.toThrow();

    expect(() =>
      assertGatewayCredentialRenderer(guestEvent, {
        mainWindow: main.win,
        expectedOrigins: [origin],
      }),
    ).toThrow('Gateway credential denied for non-application window');

    expect(() =>
      assertGatewayCredentialRenderer(mainEvent, {
        mainWindow: main.win,
        expectedOrigins: ['http://127.0.0.1:59999'],
      }),
    ).toThrow('Gateway credential denied for unexpected renderer origin');
  });
});

describe('registerWindowShellIpc authorization checks', () => {
  function setupShellHandlers(mainWindow: BrowserWindow | null) {
    const handlers = new Map<string, (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown>();
    const ipcMain = {
      handle: (channel: string, fn: (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown) => {
        handlers.set(channel, fn);
      },
      on: vi.fn(),
    } as unknown as IpcMain;

    registerWindowShellIpc(ipcMain, {
      getMainWindow: () => mainWindow,
      debugWindowLifecycle: false,
      getMenuMessages: () => getElectronMenuMessages('en'),
      onScreenshot: vi.fn(),
    });
    return handlers;
  }

  it('enforces assertTrustedRenderer on clipboard:write-text, clipboard:read-text, and window:fullscreen-*', async () => {
    const origin = 'http://127.0.0.1:41234';
    setTrustedDesktopOrigin(origin);
    const main = createMockWindow(`${origin}/?gateway=1#/chat`);
    electronMocks.fromWebContents.mockImplementation((wc: unknown) =>
      wc === main.webContents ? main.win : null,
    );

    const handlers = setupShellHandlers(main.win);
    const untrustedEvent = createInvokeEvent({
      contentsUrl: 'https://untrusted.example/page',
    });
    const trustedEvent = createInvokeEvent({
      contentsUrl: `${origin}/?gateway=1#/chat`,
      sender: main.webContents,
      mainFrame: main.mainFrame,
      senderFrame: main.mainFrame,
    });

    await expect(handlers.get('clipboard:write-text')!(untrustedEvent, 'hello')).rejects.toThrow(
      'IPC denied from untrusted renderer',
    );
    expect(electronMocks.writeText).not.toHaveBeenCalled();

    expect(() => handlers.get('clipboard:read-text')!(untrustedEvent)).toThrow(
      'IPC denied from untrusted renderer',
    );
    expect(electronMocks.readText).not.toHaveBeenCalled();

    for (const channel of [
      'window:fullscreen-enter',
      'window:fullscreen-exit',
      'window:fullscreen-toggle',
      'window:fullscreen-is',
      'window:ensure-bounds',
    ]) {
      expect(() => handlers.get(channel)!(untrustedEvent)).toThrow(
        'IPC denied from untrusted renderer',
      );
    }

    await expect(handlers.get('clipboard:write-text')!(trustedEvent, 'copied')).resolves.toBe(true);
    expect(electronMocks.writeText).toHaveBeenCalledWith('copied');
    expect(handlers.get('clipboard:read-text')!(trustedEvent)).toBe('clipboard-secret');

    handlers.get('window:fullscreen-enter')!(trustedEvent);
    expect(handlers.get('window:fullscreen-is')!(trustedEvent)).toBe(true);
    handlers.get('window:fullscreen-toggle')!(trustedEvent);
    expect(handlers.get('window:fullscreen-is')!(trustedEvent)).toBe(false);
    handlers.get('window:fullscreen-enter')!(trustedEvent);
    handlers.get('window:fullscreen-exit')!(trustedEvent);
    expect(handlers.get('window:fullscreen-is')!(trustedEvent)).toBe(false);
  });

  it('computes clamped expanded window bounds without overflowing the display workArea', () => {
    const workArea = { x: 0, y: 25, width: 1512, height: 900 };
    // Already wide enough -> no resize needed.
    expect(
      computeExpandedWindowBounds(
        { x: 40, y: 60, width: 1480, height: 820 },
        workArea,
        { minWidth: 1400 },
      ),
    ).toBeNull();

    // Expanding near right edge shifts x left so the window stays completely inside workArea.
    expect(
      computeExpandedWindowBounds(
        { x: 300, y: 60, width: 1200, height: 820 },
        workArea,
        { minWidth: 1440 },
      ),
    ).toEqual({
      x: 72,
      y: 60,
      width: 1440,
      height: 820,
    });
  });
});

describe('registerSessionPermissionHandlers display-media security', () => {
  it('grants loopback audio only to the exact main frame with a matching trusted origin and OS screen access', async () => {
    const primarySource = { id: 'screen:0:0', name: 'Entire Screen' };
    electronMocks.getSources.mockResolvedValue([primarySource]);
    electronMocks.getMediaAccessStatus.mockReturnValue('granted');

    const origin = 'http://127.0.0.1:18790';
    setTrustedDesktopOrigin(origin);
    const main = createMockWindow(`${origin}/#/notes/n1`);

    registerSessionPermissionHandlers({ getMainWindow: () => main.win });
    const handler = electronMocks.setDisplayMediaRequestHandler.mock.calls.at(-1)?.[0] as (
      request: { frame?: unknown; securityOrigin?: string; audioRequested?: boolean },
      callback: (streams: Record<string, unknown>) => void,
    ) => void;
    expect(handler).toBeTypeOf('function');

    const invoke = (req: { frame?: unknown; securityOrigin?: string; audioRequested?: boolean }) =>
      new Promise<Record<string, unknown>>((resolve) => {
        handler(req, resolve);
      });

    // Trusted main frame + matching origin -> grants loopback audio
    await expect(
      invoke({ frame: main.mainFrame, securityOrigin: origin, audioRequested: true }),
    ).resolves.toEqual({ video: primarySource, audio: 'loopback' });

    // Child iframe (even when frame.top === mainFrame) -> rejected
    const childIframe = { url: 'https://untrusted.example/', top: main.mainFrame };
    await expect(
      invoke({ frame: childIframe, securityOrigin: origin, audioRequested: true }),
    ).resolves.toEqual({});

    // Empty / missing securityOrigin -> rejected
    await expect(
      invoke({ frame: main.mainFrame, securityOrigin: '', audioRequested: true }),
    ).resolves.toEqual({});

    // Cross-origin request -> rejected
    await expect(
      invoke({ frame: main.mainFrame, securityOrigin: 'https://evil.example', audioRequested: true }),
    ).resolves.toEqual({});

    // Denied OS screen permission -> rejected
    electronMocks.getMediaAccessStatus.mockReturnValue('denied');
    await expect(
      invoke({ frame: main.mainFrame, securityOrigin: origin, audioRequested: true }),
    ).resolves.toEqual({});
  });
});
