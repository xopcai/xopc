import { join } from 'node:path';

import { Menu, Tray, app, nativeImage, type MenuItemConstructorOptions } from 'electron';

import type { ElectronMenuMessages } from './i18n.js';

const showDeveloperTrayItems =
  !app.isPackaged || process.env['XOPC_ELECTRON_SHOW_DEV_MENU'] === '1';

export type TrayTunnelStatus = 'connected' | 'disconnected' | 'connecting' | 'error';

export type TrayCompanionStatus = {
  connected: boolean;
  standbyConnected?: boolean;
  paused: boolean;
  activeToolLabel?: string;
};

export type TrayMenuState = {
  tunnelStatus: TrayTunnelStatus;
  toggleWindowAccelerator?: string;
  screenshotAccelerator?: string;
  companion?: TrayCompanionStatus;
};

let tray: Tray | null = null;
let currentActions: TrayActions | null = null;
let currentMessages: ElectronMenuMessages | null = null;
let currentState: TrayMenuState = {
  tunnelStatus: 'disconnected',
};

export type TrayActions = {
  /** Focus existing window or create one — must not close over a BrowserWindow (stale after close). */
  showWindow: () => void;
  /** Open app and navigate once content can receive IPC. */
  navigate: (hashPath: string) => void;
  quickCapture?: () => void;
  screenshot?: () => void;
  /** Main-process DevTools (works when the page is blank). */
  openDevTools: () => void;
  toggleCompanionPaused?: () => void;
  quit: () => void;
};

function tunnelStatusLabel(
  t: ElectronMenuMessages,
  status: TrayTunnelStatus,
): string {
  const labelMap = {
    connected: t.tray.remoteAccessConnected,
    disconnected: t.tray.remoteAccessOff,
    connecting: t.tray.remoteAccessReconnecting,
    error: t.tray.remoteAccessError,
  };
  return labelMap[status] ?? t.tray.remoteAccessOff;
}

export function buildTrayMenuTemplate(
  actions: TrayActions,
  t: ElectronMenuMessages,
  state: TrayMenuState = currentState,
  options?: { showDeveloperItems?: boolean },
): MenuItemConstructorOptions[] {
  const includeDeveloperItems = options?.showDeveloperItems ?? showDeveloperTrayItems;

  return [
    {
      label: t.tray.showWindow,
      ...(state.toggleWindowAccelerator ? { accelerator: state.toggleWindowAccelerator } : {}),
      click: () => {
        actions.showWindow();
      },
    },
    {
      label: t.tray.newChat,
      click: () => {
        actions.navigate('/chat/new');
      },
    },
    ...(actions.quickCapture
      ? [
          {
            label: t.tray.quickCapture,
            click: () => {
              actions.quickCapture?.();
            },
          },
        ]
      : []),
    ...(actions.screenshot
      ? [
          {
            label: t.tray.screenshot,
            ...(state.screenshotAccelerator ? { accelerator: state.screenshotAccelerator } : {}),
            click: () => {
              actions.screenshot?.();
            },
          },
        ]
      : []),
    { type: 'separator' },
    ...(state.companion
      ? [
          {
            label: state.companion.paused
              ? 'Cloud Companion: Paused'
              : state.companion.activeToolLabel
                ? `Cloud Companion: Running ${state.companion.activeToolLabel}`
                : state.companion.connected
                  ? 'Cloud Companion: Attached'
                  : state.companion.standbyConnected
                    ? 'Cloud Companion: Standby'
                    : 'Cloud Companion: Connecting…',
            enabled: false,
          },
          ...(actions.toggleCompanionPaused
            ? [
                {
                  label: state.companion.paused ? 'Resume Cloud Companion' : 'Pause Cloud Companion (Kill Switch)',
                  click: () => {
                    actions.toggleCompanionPaused?.();
                  },
                },
              ]
            : []),
          { type: 'separator' as const },
        ]
      : []),
    {
      label: tunnelStatusLabel(t, state.tunnelStatus),
      click: () => {
        actions.navigate('/settings/remote-access');
      },
    },
    {
      label: t.tray.settings,
      click: () => {
        actions.navigate('/settings/overview');
      },
    },
    ...(includeDeveloperItems
      ? [
          { type: 'separator' as const },
          {
            label: t.tray.developerTools,
            click: () => {
              actions.openDevTools();
            },
          },
        ]
      : []),
    { type: 'separator' },
    {
      label: t.tray.quit,
      click: () => {
        actions.quit();
      },
    },
  ];
}

function buildContextMenu(actions: TrayActions, t: ElectronMenuMessages): Menu {
  return Menu.buildFromTemplate(buildTrayMenuTemplate(actions, t, currentState));
}

/** Update tray menu tunnel status line (Electron has no per-item label API). */
export function updateTrayTunnelStatus(status: TrayTunnelStatus): void {
  if (status === currentState.tunnelStatus) return;
  currentState = { ...currentState, tunnelStatus: status };
  refreshTrayMenu();
}

export function updateTrayCompanionStatus(companion: TrayCompanionStatus | undefined): void {
  const prev = currentState.companion;
  if (
    prev?.connected === companion?.connected
    && prev?.standbyConnected === companion?.standbyConnected
    && prev?.paused === companion?.paused
    && prev?.activeToolLabel === companion?.activeToolLabel
  ) {
    return;
  }
  currentState = { ...currentState, companion };
  refreshTrayMenu();
}

export function updateTrayShortcuts(shortcuts: {
  toggleWindowAccelerator?: string;
  screenshotAccelerator?: string;
}): void {
  const nextToggle =
    shortcuts.toggleWindowAccelerator !== undefined
      ? shortcuts.toggleWindowAccelerator
      : currentState.toggleWindowAccelerator;
  const nextScreenshot =
    shortcuts.screenshotAccelerator !== undefined
      ? shortcuts.screenshotAccelerator
      : currentState.screenshotAccelerator;
  if (
    nextToggle === currentState.toggleWindowAccelerator
    && nextScreenshot === currentState.screenshotAccelerator
  ) {
    return;
  }
  currentState = {
    ...currentState,
    toggleWindowAccelerator: nextToggle,
    screenshotAccelerator: nextScreenshot,
  };
  refreshTrayMenu();
}

export function updateTrayLanguage(messages: ElectronMenuMessages): void {
  currentMessages = messages;
  refreshTrayMenu();
}

function refreshTrayMenu(): void {
  if (!tray || !currentActions || !currentMessages) return;
  tray.setContextMenu(buildContextMenu(currentActions, currentMessages));
}

export function createTray(
  iconDir: string,
  actions: TrayActions,
  messages: ElectronMenuMessages,
  options?: { tooltip?: string },
): Tray {
  currentActions = actions;
  currentMessages = messages;
  if (tray) {
    tray.destroy();
    tray = null;
  }

  const iconFile =
    process.platform === 'darwin'
      ? 'tray-iconTemplate.png'
      : process.platform === 'win32'
        ? 'tray-icon-win.png'
        : 'tray-icon.png';
  const iconPath = join(iconDir, iconFile);
  let icon = nativeImage.createFromPath(iconPath);
  if (icon.isEmpty()) {
    icon = nativeImage.createFromPath(join(iconDir, 'icon.png'));
  }
  if (process.platform === 'darwin') {
    // Keep status bar icon aligned with macOS menubar glyph size.
    icon = icon.resize({ height: 20 });
    icon.setTemplateImage(true);
  } else if (process.platform === 'win32') {
    // Windows notification area icons render best from a real small bitmap.
    icon = icon.resize({ width: 16, height: 16 });
  }

  tray = new Tray(icon);
  tray.setToolTip(options?.tooltip ?? 'xopc');

  tray.setContextMenu(buildContextMenu(actions, messages));

  if (process.platform === 'win32') {
    tray.on('click', () => {
      actions.showWindow();
    });
  }
  tray.on('double-click', () => {
    actions.showWindow();
  });

  return tray;
}

export function destroyTray(): void {
  if (tray) {
    tray.destroy();
    tray = null;
  }
  currentActions = null;
  currentMessages = null;
  currentState = {
    tunnelStatus: 'disconnected',
  };
}

export function hasSystemTray(): boolean { return tray !== null && !tray.isDestroyed(); }
