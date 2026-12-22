import { statSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';

import { app, BrowserWindow, nativeImage, screen, shell, type IpcMain, type IpcMainEvent, type IpcMainInvokeEvent, type NativeImage } from 'electron';

import { openMacosPrivacyPane } from '../ipc/privacy-deep-links.js';
import { getElectronShellLanguage, guidedMacosPermissionStatus } from '../ipc/system-settings-ipc.js';
import type { GuidedPrivacyPane, PermissionGuideTarget, TccTriState } from '../ipc/system-settings-types.js';
import { assertMainRenderer } from '../ipc/trusted-renderer.js';
import { loadPrivateRendererDocument } from '../private-renderer-document.js';

const GUIDE_URL = 'xopc-renderer://permission-guide/';

type GuideWindow = {
  window: BrowserWindow;
  target: PermissionGuideTarget;
  ready: Promise<void>;
  request: number;
  openedPane?: GuidedPrivacyPane;
  failedPane?: GuidedPrivacyPane;
};

export type PermissionGuideState = {
  language: 'en' | 'zh';
  appName: string;
  icon: string;
  target: PermissionGuideTarget;
  permissions: { pane: GuidedPrivacyPane; status: TccTriState }[];
  openedPane?: GuidedPrivacyPane;
  failedPane?: GuidedPrivacyPane;
};

function permissionPanes(target: PermissionGuideTarget): readonly GuidedPrivacyPane[] {
  return [target];
}

export function applicationBundle(executable: string): string | undefined {
  const binaries = dirname(executable);
  const contents = dirname(binaries);
  const bundle = dirname(contents);
  if (basename(binaries) !== 'MacOS' || basename(contents) !== 'Contents' || !bundle.endsWith('.app')) return;
  if (statSync(bundle, { throwIfNoEntry: false })?.isDirectory()) return bundle;
}

function loadBundledAppIcon(): NativeImage | undefined {
  if (typeof nativeImage?.createFromPath !== 'function') return undefined;
  const candidateDirs = app.isPackaged
    ? [join(process.resourcesPath, 'resources')]
    : [
        join(import.meta.dirname, '../../electron/resources'),
        join(import.meta.dirname, '../resources'),
      ];
  for (const dir of candidateDirs) {
    for (const rel of [join('icons', '64x64.png'), 'icon.png']) {
      const candidate = nativeImage.createFromPath(join(dir, rel));
      if (candidate && !candidate.isEmpty()) {
        return rel === 'icon.png' ? candidate.resize({ width: 64, height: 64 }) : candidate;
      }
    }
  }
  return undefined;
}

export type PermissionGuideController = {
  open: (target: PermissionGuideTarget) => Promise<{ ok: boolean }>;
};

export function registerPermissionGuideIpc(
  ipc: IpcMain,
  getMainWindow: () => BrowserWindow | null,
): PermissionGuideController {
  if (process.platform !== 'darwin') {
    const unsupported = async (): Promise<{ ok: boolean }> => ({ ok: false });
    ipc.handle('permission-guide:open', unsupported);
    return { open: unsupported };
  }

  let guide: GuideWindow | undefined;
  let icon: NativeImage | undefined;
  let dragIcon: NativeImage | undefined;
  const bundle = applicationBundle(process.execPath);
  const appName = bundle ? basename(bundle, '.app') : app.getName();

  async function ensureIcons(): Promise<void> {
    if (!bundle || icon) return;
    // Prefer the bundled brand icon for xopc.app; macOS getFileIcon often returns
    // a generic placeholder icon for unsigned or uncached app bundles.
    const bundled = appName.toLowerCase() === 'xopc' ? loadBundledAppIcon() : undefined;
    icon = bundled ?? (await app.getFileIcon(bundle, { size: 'large' }).catch(() => undefined));
    if (icon && !icon.isEmpty()) {
      dragIcon = typeof icon.resize === 'function' ? icon.resize({ width: 32, height: 32 }) : icon;
    }
  }

  function authorizeGuide(event: IpcMainEvent | IpcMainInvokeEvent): GuideWindow {
    if (!guide || guide.window.isDestroyed() || event.sender !== guide.window.webContents
      || event.senderFrame !== event.sender.mainFrame || event.senderFrame?.url !== GUIDE_URL) {
      throw new Error('Permission guide requires its own main frame');
    }
    return guide;
  }

  async function openSettings(current: GuideWindow, pane: GuidedPrivacyPane): Promise<void> {
    const request = current.request;
    const opened = await openMacosPrivacyPane(pane);
    if (current.request !== request) return;
    current.openedPane = opened ? pane : undefined;
    current.failedPane = opened ? undefined : pane;
  }

  async function open(target: PermissionGuideTarget): Promise<{ ok: boolean }> {
    const main = getMainWindow();
    if (!guide || guide.window.isDestroyed()) {
      const display = main && !main.isDestroyed()
        ? screen.getDisplayMatching(main.getBounds())
        : typeof screen.getCursorScreenPoint === 'function'
          ? screen.getDisplayNearestPoint(screen.getCursorScreenPoint())
          : screen.getPrimaryDisplay();
      const { workArea } = display;
      const width = Math.min(390, workArea.width - 16);
      const height = Math.min(320, workArea.height - 16);
      const window = new BrowserWindow({
        x: workArea.x + workArea.width - width - 16,
        y: workArea.y + workArea.height - height - 16,
        width, height, frame: false, show: false, resizable: false, skipTaskbar: true,
        fullscreenable: false, alwaysOnTop: true, acceptFirstMouse: true,
        webPreferences: {
          preload: join(import.meta.dirname, '../preload/permission-guide.cjs'),
          partition: 'permission-guide-private', sandbox: true, contextIsolation: true, nodeIntegration: false,
        },
      });
      window.setAlwaysOnTop(true, 'floating');
      window.setVisibleOnAllWorkspaces?.(true, {
        visibleOnFullScreen: true,
        skipTransformProcessType: true,
      });
      window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
      window.webContents.on('will-navigate', event => event.preventDefault());
      window.on('closed', () => { if (guide?.window === window) guide = undefined; });
      guide = { window, target, ready: loadPrivateRendererDocument(window, 'permission-guide'), request: 0 };
    }
    const current = guide;
    const request = ++current.request;
    current.target = target;
    current.openedPane = undefined;
    current.failedPane = undefined;
    try {
      await current.ready;
      await ensureIcons();
      if (guide !== current || current.window.isDestroyed()) return { ok: false };
      if (current.request !== request) return { ok: true };
      await openSettings(current, target);
      if (current.window.isDestroyed()) return { ok: false };
      if (current.request !== request) return { ok: true };
      current.window.webContents.send('permission-guide:refresh');
      if (current.window.isMinimized?.()) current.window.restore();
      if (current.openedPane) current.window.showInactive();
      else current.window.show();
      return { ok: true };
    } catch {
      if (current.request === request && !current.window.isDestroyed()) current.window.destroy();
      return { ok: false };
    }
  }

  ipc.handle('permission-guide:open', async (event, target: unknown) => {
    const main = getMainWindow();
    assertMainRenderer(event, main);
    if (target !== 'accessibility' && target !== 'screen' && target !== 'fullDisk') {
      return { ok: false };
    }
    return open(target);
  });

  ipc.handle('permission-guide:status', async (event): Promise<PermissionGuideState> => {
    const { target, openedPane, failedPane } = authorizeGuide(event);
    return { target, openedPane, failedPane, language: getElectronShellLanguage(), appName,
      icon: icon?.toDataURL() ?? '',
      permissions: await Promise.all(permissionPanes(target).map(async pane => ({ pane, status: await guidedMacosPermissionStatus(pane) }))),
    };
  });
  ipc.handle('permission-guide:settings', async (event, pane: GuidedPrivacyPane) => {
    const current = authorizeGuide(event);
    if (!permissionPanes(current.target).includes(pane)) return;
    await openSettings(current, pane);
  });
  ipc.handle('permission-guide:reveal', event => {
    authorizeGuide(event);
    if (bundle) shell.showItemInFolder(bundle);
  });
  ipc.handle('permission-guide:close', event => authorizeGuide(event).window.close());
  ipc.on('permission-guide:drag', event => {
    try {
      const current = authorizeGuide(event);
      const effectiveDragIcon = dragIcon ?? icon;
      if (bundle && effectiveDragIcon && !effectiveDragIcon.isEmpty()) {
        current.window.webContents.startDrag({ file: bundle, icon: effectiveDragIcon });
      }
    } catch {
      // Invalid senders or a window closing during drag cannot start a native operation.
    }
  });

  return { open };
}
