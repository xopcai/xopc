import { join } from 'node:path';

import type { BrowserPreviewIce, BrowserPreviewSignal } from '@xopcai/realtime-protocol';
import { BrowserWindow, desktopCapturer, MessageChannelMain } from 'electron';

import { loadPrivateRendererDocument } from '../private-renderer-document.js';
import { exactPreviewSource } from './preview-capture.js';

export interface ComputerTakeoverMedia {
  signal(signal: BrowserPreviewSignal): void;
  sendControl(text: string): void;
  close(): void;
}

interface ComputerTakeoverMediaOptions {
  windowId: string;
  ice: BrowserPreviewIce;
  signal: AbortSignal;
  validateTarget(): Promise<void>;
  onSignal(signal: BrowserPreviewSignal): void;
  onControl(text: string): void;
  onConnection(open: boolean): void;
  onCaptureSize?(width: number, height: number): void;
  onFailure(code: string): void;
  onStats?(rows: unknown): void;
}

/** Publishes one authorized native window. The caller owns input admission and signaling. */
export async function startComputerTakeoverMedia(options: ComputerTakeoverMediaOptions): Promise<ComputerTakeoverMedia> {
  options.signal.throwIfAborted();
  if (process.platform !== 'darwin' && process.platform !== 'win32') throw new Error('COMPUTER_TAKEOVER_UNSUPPORTED');
  const sources = await desktopCapturer.getSources({ types: ['window'], thumbnailSize: { width: 0, height: 0 } });
  const sourceId = exactPreviewSource(sources, options.windowId);
  const source = sources.find(entry => entry.id === sourceId);
  if (!source) throw new Error('COMPUTER_PREVIEW_EXACT_WINDOW_UNAVAILABLE');
  await options.validateTarget();
  options.signal.throwIfAborted();

  const worker = new BrowserWindow({
    width: 1280, height: 720, show: false, focusable: false, skipTaskbar: true,
    webPreferences: {
      preload: join(import.meta.dirname, '../preload/computer-takeover-media.cjs'),
      partition: 'computer-takeover-private',
      contextIsolation: true, sandbox: true, nodeIntegration: false, backgroundThrottling: false, offscreen: true,
    },
  });
  worker.webContents.setFrameRate(30);
  const session = worker.webContents.session;
  const { port1, port2 } = new MessageChannelMain();
  let port2Transferred = false;
  let statsTimer: ReturnType<typeof setTimeout> | undefined;
  let closed = false;
  let checking = false;

  function close(): void {
    if (closed) return;
    closed = true;
    clearInterval(watchdog);
    clearTimeout(statsTimer);
    options.signal.removeEventListener('abort', cancelled);
    session.setPermissionCheckHandler(() => false);
    session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
    session.setDisplayMediaRequestHandler(null);
    port1.close();
    if (!port2Transferred) port2.close();
    if (!worker.isDestroyed()) worker.destroy();
  }

  let rejectCapture!: (error: Error) => void;
  const ready = new Promise<void>((resolve, reject) => {
    rejectCapture = reject;
    port1.on('message', ({ data }) => {
      if (closed) return;
      if (data?.type === 'worker_ready') {
        options.onCaptureSize?.(data.width, data.height);
        resolve();
      }
      else if (data?.type === 'capture_size') options.onCaptureSize?.(data.width, data.height);
      else if (data?.type === 'failed') fail('COMPUTER_TAKEOVER_MEDIA_FAILED');
      else if (data?.type === 'signal') options.onSignal(data.signal);
      else if (data?.type === 'control' && typeof data.text === 'string') options.onControl(data.text);
      else if (data?.type === 'control_open' || data?.type === 'control_closed') {
        options.onConnection(data.type === 'control_open');
        if (options.onStats && data.type === 'control_open') {
          clearTimeout(statsTimer);
          statsTimer = setTimeout(() => { if (!closed) port1.postMessage({ type: 'stats' }); }, 3000);
        }
      }
      else if (data?.type === 'stats') options.onStats?.(data.rows);
    });
  });

  function fail(code: string): void {
    if (closed) return;
    rejectCapture(new Error(code));
    close();
    options.onFailure(code);
  }

  function cancelled(): void {
    rejectCapture(new Error('COMPUTER_TAKEOVER_MEDIA_CANCELLED'));
    close();
  }

  const watchdog = setInterval(() => {
    if (checking || closed) return;
    checking = true;
    void options.validateTarget().catch(() => fail('COMPUTER_TAKEOVER_TARGET_CHANGED')).finally(() => { checking = false; });
  }, 1000);
  const deadline = setTimeout(() => fail('COMPUTER_TAKEOVER_CAPTURE_TIMEOUT'), 8000);
  options.signal.addEventListener('abort', cancelled, { once: true });
  worker.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  worker.webContents.on('will-navigate', event => event.preventDefault());
  worker.webContents.on('render-process-gone', () => fail('COMPUTER_TAKEOVER_MEDIA_FAILED'));
  worker.once('closed', () => fail('COMPUTER_TAKEOVER_MEDIA_FAILED'));
  session.setPermissionCheckHandler((contents, permission, _origin, details) =>
    !closed && contents === worker.webContents && permission === 'display-capture' && details.isMainFrame === true);
  session.setPermissionRequestHandler((contents, permission, callback, details) =>
    callback(!closed && contents === worker.webContents && permission === 'display-capture' && details.isMainFrame === true));
  session.setDisplayMediaRequestHandler((request, callback) => {
    callback(!closed && request.frame === worker.webContents.mainFrame && request.videoRequested ? { video: source } : {});
  });
  port1.start();

  try {
    await Promise.all([ready, (async () => {
      await loadPrivateRendererDocument(worker, 'computer-takeover-media');
      if (closed) return;
      await worker.webContents.executeJavaScript('0', true);
      if (closed) return;
      port2Transferred = true;
      worker.webContents.postMessage('computer-takeover:media', { sourceId, ice: options.ice }, [port2]);
    })()]);
    options.signal.throwIfAborted();
  } catch (error) {
    close();
    throw error;
  } finally {
    clearTimeout(deadline);
  }

  return {
    signal: signal => { if (!closed) port1.postMessage({ type: 'signal', signal }); },
    sendControl: text => { if (!closed && text.length <= 4096) port1.postMessage({ type: 'control', text }); },
    close,
  };
}
