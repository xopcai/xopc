import { BrowserWindow, Menu, app, shell, type MenuItemConstructorOptions } from 'electron';

import { checkForUpdates } from './auto-updater.js';
import { toggleMainWindowDevTools } from './devtools.js';
import type { ElectronMenuMessages } from './i18n.js';
import { isTrustedElectronRendererUrl } from './ipc/trusted-renderer.js';

export type ElectronAppMenuItemModel =
  | { type: 'separator' }
  | {
      type: 'item';
      id: string;
      label: string;
      accelerator?: string;
      role?: MenuItemConstructorOptions['role'];
    };

export type ElectronAppMenuGroupModel = {
  id: string;
  label: string;
  items: ElectronAppMenuItemModel[];
};

const showDeveloperMenuItems =
  !app.isPackaged || process.env['XOPC_ELECTRON_SHOW_DEV_MENU'] === '1';

function separator(): ElectronAppMenuItemModel {
  return { type: 'separator' };
}

function item(
  id: string,
  label: string,
  options?: Pick<Extract<ElectronAppMenuItemModel, { type: 'item' }>, 'accelerator' | 'role'>,
): ElectronAppMenuItemModel {
  return { type: 'item', id, label, ...options };
}

export function buildAppMenuModel(
  t: ElectronMenuMessages,
  platform: NodeJS.Platform = process.platform,
  options?: { showDeveloperItems?: boolean },
): ElectronAppMenuGroupModel[] {
  const isMac = platform === 'darwin';
  const includeDeveloperItems = options?.showDeveloperItems ?? showDeveloperMenuItems;

  return [
    ...(isMac
      ? [
          {
            id: 'app',
            label: 'xopc',
            items: [
              item('role.about', t.app.about, { role: 'about' }),
              item('help.checkForUpdates', t.app.checkForUpdates),
              separator(),
              item('app.settings', t.app.settings, { accelerator: 'CmdOrCtrl+,' }),
              separator(),
              item('role.services', t.app.services, { role: 'services' }),
              separator(),
              item('role.hide', t.app.hide, { role: 'hide' }),
              item('role.hideOthers', t.app.hideOthers, { role: 'hideOthers' }),
              item('role.unhide', t.app.unhide, { role: 'unhide' }),
              separator(),
              item('app.quit', t.app.quit, { role: 'quit' }),
            ],
          },
        ]
      : []),

    {
      id: 'file',
      label: t.file.label,
      items: [
        item('file.newChat', t.file.newChat, { accelerator: 'CmdOrCtrl+N' }),
        item('file.quickCapture', t.file.quickCapture),
        item('file.screenshot', t.file.screenshot),
        separator(),
        item('file.search', t.file.search, { accelerator: 'CmdOrCtrl+K' }),
        separator(),
        ...(isMac
          ? []
          : [
              item('app.settings', t.file.settings, { accelerator: 'CmdOrCtrl+,' }),
              separator(),
            ]),
        item('file.close', t.window.close, { accelerator: 'CmdOrCtrl+W' }),
        item('window.close', t.window.closeWindow, { accelerator: 'CmdOrCtrl+Shift+W' }),
        ...(!isMac
          ? [
              separator(),
              item('app.quit', t.tray.quit, { role: 'quit' }),
            ]
          : []),
      ],
    },

    {
      id: 'edit',
      label: t.edit.label,
      items: [
        item('edit.undo', t.edit.undo, { role: 'undo' }),
        item('edit.redo', t.edit.redo, { role: 'redo' }),
        separator(),
        item('edit.cut', t.edit.cut, { role: 'cut' }),
        item('edit.copy', t.edit.copy, { role: 'copy' }),
        item('edit.paste', t.edit.paste, { role: 'paste' }),
        ...(isMac
          ? [
              item('edit.pasteAndMatchStyle', t.edit.pasteAndMatchStyle, {
                role: 'pasteAndMatchStyle',
              }),
              item('edit.delete', t.edit.delete, { role: 'delete' }),
              item('edit.selectAll', t.edit.selectAll, { role: 'selectAll' }),
            ]
          : [
              item('edit.delete', t.edit.delete, { role: 'delete' }),
              separator(),
              item('edit.selectAll', t.edit.selectAll, { role: 'selectAll' }),
            ]),
      ],
    },

    {
      id: 'view',
      label: t.view.label,
      items: [
        item('view.toggleSidebar', t.view.toggleSidebar, { accelerator: 'CmdOrCtrl+B' }),
        separator(),
        item('navigate.back', t.navigate.back, { accelerator: isMac ? 'Cmd+[' : 'Alt+Left' }),
        item('navigate.forward', t.navigate.forward, { accelerator: isMac ? 'Cmd+]' : 'Alt+Right' }),
        separator(),
        item('view.resetZoom', t.view.resetZoom, { role: 'resetZoom' }),
        item('view.zoomIn', t.view.zoomIn, { role: 'zoomIn' }),
        item('view.zoomOut', t.view.zoomOut, { role: 'zoomOut' }),
        separator(),
        item('view.toggleFullscreen', t.view.toggleFullscreen, {
          ...(isMac ? {} : { accelerator: 'F11' }),
          role: 'togglefullscreen',
        }),
        separator(),
        item('view.reload', t.view.reload, { role: 'reload' }),
        ...(includeDeveloperItems
          ? [
              item('view.forceReload', t.view.forceReload, { role: 'forceReload' }),
              item('view.toggleDevTools', t.view.toggleDevTools, { role: 'toggleDevTools' }),
            ]
          : []),
      ],
    },

    ...(isMac
      ? [
          {
            id: 'window',
            label: t.window.label,
            items: [
              item('window.minimize', t.window.minimize, { role: 'minimize' }),
              item('window.zoom', t.window.zoom, { role: 'zoom' }),
              separator(),
              item('role.front', t.window.front, { role: 'front' }),
            ],
          },
        ]
      : []),

    {
      id: 'help',
      label: t.help.label,
      items: [
        item('help.documentation', t.help.documentation),
        item('help.releaseNotes', t.help.releaseNotes),
        separator(),
        item('help.reportIssue', t.help.reportIssue),
        ...(isMac ? [] : [item('help.checkForUpdates', t.help.checkForUpdates)]),
      ],
    },
  ];
}

export type AppMenuActions = {
  screenshot?(): void;
  isEmbeddedBrowserFocused?(): boolean;
  isRendererCloseReady?(): boolean;
};

function defaultIsRendererCloseReady(mainWindow: BrowserWindow): boolean {
  const wc = mainWindow.webContents;
  if (typeof wc.isLoadingMainFrame === 'function' && wc.isLoadingMainFrame()) return false;
  return isTrustedElectronRendererUrl(wc.getURL());
}

export function invokeAppMenuAction(
  mainWindow: BrowserWindow,
  id: string,
  actions: AppMenuActions = {},
): { ok: true } | { ok: false; error: 'UNKNOWN_MENU_ACTION' } {
  const wc = mainWindow.webContents;

  switch (id) {
    case 'file.close': {
      const focused = typeof BrowserWindow?.getFocusedWindow === 'function'
        ? BrowserWindow.getFocusedWindow()
        : null;
      if (focused && !focused.isDestroyed() && focused !== mainWindow) {
        focused.close();
        break;
      }
      if (typeof wc.isDevToolsFocused === 'function' && wc.isDevToolsFocused()) {
        wc.closeDevTools();
        break;
      }
      const ready = actions.isRendererCloseReady
        ? actions.isRendererCloseReady()
        : defaultIsRendererCloseReady(mainWindow);
      if (!ready) {
        mainWindow.close();
        break;
      }
      wc.send('menu:close-active', {
        embeddedBrowserFocused: Boolean(actions.isEmbeddedBrowserFocused?.()),
      });
      break;
    }
    case 'file.screenshot':
      if (!actions.screenshot) return { ok: false, error: 'UNKNOWN_MENU_ACTION' };
      actions.screenshot();
      break;
    case 'app.settings':
      wc.send('menu:navigate', '/settings/overview');
      break;
    case 'app.quit':
      app.quit();
      break;
    case 'file.newChat':
      wc.send('menu:navigate', '/chat/new');
      break;
    case 'file.quickCapture':
      wc.send('menu:quick-capture');
      break;
    case 'file.search':
      wc.send('menu:toggle-palette');
      break;
    case 'edit.undo':
      wc.undo();
      break;
    case 'edit.redo':
      wc.redo();
      break;
    case 'edit.cut':
      wc.cut();
      break;
    case 'edit.copy':
      wc.copy();
      break;
    case 'edit.paste':
      wc.paste();
      break;
    case 'edit.pasteAndMatchStyle':
      wc.pasteAndMatchStyle();
      break;
    case 'edit.delete':
      wc.delete();
      break;
    case 'edit.selectAll':
      wc.selectAll();
      break;
    case 'view.reload':
      wc.reload();
      break;
    case 'view.forceReload':
      wc.reloadIgnoringCache();
      break;
    case 'view.toggleDevTools':
      toggleMainWindowDevTools(mainWindow);
      break;
    case 'view.resetZoom':
      wc.setZoomLevel(0);
      break;
    case 'view.zoomIn':
      wc.setZoomLevel(wc.getZoomLevel() + 0.5);
      break;
    case 'view.zoomOut':
      wc.setZoomLevel(wc.getZoomLevel() - 0.5);
      break;
    case 'view.toggleFullscreen':
      mainWindow.setFullScreen(!mainWindow.isFullScreen());
      break;
    case 'view.toggleSidebar':
      wc.send('menu:toggle-sidebar');
      break;
    case 'navigate.back':
      wc.send('menu:history-navigate', -1);
      break;
    case 'navigate.forward':
      wc.send('menu:history-navigate', 1);
      break;
    case 'window.minimize':
      mainWindow.minimize();
      break;
    case 'window.zoom':
      if (mainWindow.isMaximized()) {
        mainWindow.unmaximize();
      } else {
        mainWindow.maximize();
      }
      break;
    case 'window.close': {
      const focused = typeof BrowserWindow?.getFocusedWindow === 'function'
        ? BrowserWindow.getFocusedWindow()
        : null;
      if (focused && !focused.isDestroyed() && focused !== mainWindow) {
        focused.close();
        break;
      }
      mainWindow.close();
      break;
    }
    case 'help.documentation':
      void shell.openExternal('https://xopcai.github.io/xopc/');
      break;
    case 'help.releaseNotes':
      void shell.openExternal('https://github.com/xopcai/xopc/releases');
      break;
    case 'help.reportIssue':
      void shell.openExternal('https://github.com/xopcai/xopc/issues/new/choose');
      break;
    case 'help.checkForUpdates':
      checkForUpdates(true);
      wc.send('menu:navigate', '/settings/desktop-app');
      break;
    default:
      return { ok: false, error: 'UNKNOWN_MENU_ACTION' };
  }

  return { ok: true };
}

export function buildAppMenu(
  mainWindow: BrowserWindow,
  t: ElectronMenuMessages,
  actions: AppMenuActions = {},
): Menu {
  const template: MenuItemConstructorOptions[] = buildAppMenuModel(t).map((group) => ({
    label: group.label,
    ...(group.id === 'window' ? { role: 'windowMenu' as const } : {}),
    submenu: group.items.map((menuItem): MenuItemConstructorOptions => {
      if (menuItem.type === 'separator') return { type: 'separator' };
      if (menuItem.role) {
        return {
          role: menuItem.role,
          label: menuItem.label,
          ...(menuItem.accelerator ? { accelerator: menuItem.accelerator } : {}),
        };
      }
      return {
        label: menuItem.label,
        ...(menuItem.accelerator ? { accelerator: menuItem.accelerator } : {}),
        click: () => {
          invokeAppMenuAction(mainWindow, menuItem.id, actions);
        },
      };
    }),
  }));

  return Menu.buildFromTemplate(template);
}
