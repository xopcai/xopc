import type { BrowserWindow, IpcMainEvent, IpcMainInvokeEvent } from 'electron';

import { isEmbeddedGatewayLoopbackUrl } from '../loopback-url.js';

let desktopOrigin: string | undefined;

export function setTrustedDesktopOrigin(origin: string | undefined): void {
  desktopOrigin = origin;
}

export function isTrustedElectronRendererUrl(raw: string | undefined): boolean {
  if (typeof raw !== 'string') return false;
  if (!desktopOrigin) return isEmbeddedGatewayLoopbackUrl(raw);
  try {
    const url = new URL(raw);
    return url.origin === desktopOrigin && ['/', '/index.html'].includes(url.pathname);
  } catch {
    return false;
  }
}

export function assertTrustedRenderer(event: IpcMainEvent | IpcMainInvokeEvent): void {
  const frameUrl = event.senderFrame?.url;
  const contentsUrl = event.sender.getURL();
  if (frameUrl !== undefined && !isTrustedElectronRendererUrl(frameUrl)) {
    throw new Error('IPC denied from untrusted renderer');
  }
  if (
    desktopOrigin
      ? event.senderFrame === event.sender.mainFrame
        && isTrustedElectronRendererUrl(frameUrl)
        && isTrustedElectronRendererUrl(contentsUrl)
      : isTrustedElectronRendererUrl(frameUrl) || isTrustedElectronRendererUrl(contentsUrl)
  ) {
    return;
  }
  throw new Error('IPC denied from untrusted renderer');
}

export function assertMainRenderer(
  event: IpcMainEvent | IpcMainInvokeEvent,
  mainWindow: BrowserWindow | null | undefined,
): void {
  assertTrustedRenderer(event);
  if (
    !mainWindow
    || mainWindow.isDestroyed?.()
    || event.sender !== mainWindow.webContents
    || event.senderFrame !== mainWindow.webContents.mainFrame
  ) {
    throw new Error('IPC requires the main frame');
  }
}

export function createMainRendererGuard(
  getMainWindow: () => BrowserWindow | null | undefined,
): (event: IpcMainInvokeEvent) => void {
  return (event: IpcMainInvokeEvent) => {
    assertMainRenderer(event, getMainWindow());
  };
}

/**
 * Authorize `gateway:get-credential`.
 *
 * Why not `assertMainRenderer` alone:
 * Both `mainWindow` and the desktop-pet helper window (`petWindow`, loaded at
 * `<origin>/.../index.html#/desktop-pet` with `preload/index.cjs`) mount the
 * shared React SPA bundle, whose gateway store / session bootstrap may read
 * the transport credential.
 *
 * Why `assertTrustedRenderer` alone is insufficient:
 * Before or without `desktopOrigin` (such as unpackaged dev runs), generic
 * loopback checks do not verify that `event.sender` is an application-owned
 * top-level `BrowserWindow` rather than an embedded browser `WebContentsView`
 * navigated to localhost, nor do they pin the exact expected renderer origin.
 */
export function assertGatewayCredentialRenderer(
  event: IpcMainEvent | IpcMainInvokeEvent,
  options: {
    mainWindow: BrowserWindow | null | undefined;
    petWindow?: BrowserWindow | null | undefined;
    expectedOrigins?: ReadonlyArray<string | undefined>;
  },
): void {
  assertTrustedRenderer(event);
  if (event.senderFrame && event.sender.mainFrame && event.senderFrame !== event.sender.mainFrame) {
    throw new Error('Gateway credential requires a top-level frame');
  }

  const isMain =
    Boolean(options.mainWindow)
    && !options.mainWindow!.isDestroyed?.()
    && event.sender === options.mainWindow!.webContents
    && event.senderFrame === options.mainWindow!.webContents.mainFrame;
  const isPet =
    Boolean(options.petWindow)
    && !options.petWindow!.isDestroyed?.()
    && event.sender === options.petWindow!.webContents
    && event.senderFrame === options.petWindow!.webContents.mainFrame;

  if (!isMain && !isPet) {
    throw new Error('Gateway credential denied for non-application window');
  }

  const origins = (options.expectedOrigins ?? []).filter(
    (origin): origin is string => typeof origin === 'string' && origin.length > 0,
  );
  if (origins.length > 0) {
    let senderOrigin: string;
    try {
      senderOrigin = new URL(event.sender.getURL()).origin;
    } catch {
      throw new Error('Gateway credential denied for invalid renderer origin');
    }
    if (!origins.includes(senderOrigin)) {
      throw new Error('Gateway credential denied for unexpected renderer origin');
    }
    if (event.senderFrame?.url !== undefined) {
      let frameOrigin: string;
      try {
        frameOrigin = new URL(event.senderFrame.url).origin;
      } catch {
        throw new Error('Gateway credential denied for invalid frame origin');
      }
      if (frameOrigin !== senderOrigin || !origins.includes(frameOrigin)) {
        throw new Error('Gateway credential denied for unexpected renderer origin');
      }
    }
  }
}
