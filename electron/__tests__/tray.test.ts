import { afterEach, describe, expect, it, vi } from 'vitest';

const trayState = vi.hoisted(() => {
  const listeners = new Map<string, Array<() => void>>();
  const setContextMenu = vi.fn();
  const setToolTip = vi.fn();
  const destroy = vi.fn();
  const buildFromTemplate = vi.fn((template: unknown) => template);

  class MockTray {
    setToolTip = setToolTip;
    setContextMenu = setContextMenu;
    destroy = destroy;
    isDestroyed = () => false;
    on(event: string, listener: () => void) {
      const list = listeners.get(event) ?? [];
      list.push(listener);
      listeners.set(event, list);
      return this;
    }
  }

  return {
    listeners,
    setContextMenu,
    setToolTip,
    destroy,
    buildFromTemplate,
    MockTray,
  };
});

vi.mock('electron', () => ({
  app: {
    isPackaged: true,
  },
  Menu: {
    buildFromTemplate: trayState.buildFromTemplate,
  },
  Tray: trayState.MockTray,
  nativeImage: {
    createFromPath: () => ({
      isEmpty: () => false,
      resize: function () {
        return this;
      },
      setTemplateImage: vi.fn(),
    }),
  },
}));

import { getElectronMenuMessages } from '../i18n.js';
import {
  buildTrayMenuTemplate,
  createTray,
  destroyTray,
  updateTrayComputerControlActive,
  updateTrayDesktopPetState,
  updateTrayShortcuts,
  updateTrayTunnelStatus,
  type TrayActions,
} from '../tray.js';

function createActions(): TrayActions {
  return {
    showWindow: vi.fn(),
    navigate: vi.fn(),
    quickCapture: vi.fn(),
    screenshot: vi.fn(),
    toggleDesktopPet: vi.fn(),
    openDevTools: vi.fn(),
    quit: vi.fn(),
    stopComputer: vi.fn(),
  };
}

afterEach(() => {
  destroyTray();
  trayState.listeners.clear();
  vi.clearAllMocks();
});

describe('buildTrayMenuTemplate', () => {
  it('keeps idle tray concise with quick capture, persistent clickable remote access, and hides inactive controls', () => {
    const t = getElectronMenuMessages('zh');
    const actions = createActions();
    const template = buildTrayMenuTemplate(
      actions,
      t,
      {
        tunnelStatus: 'disconnected',
        computerControlActive: false,
        desktopPet: { enabled: false, visible: false },
        toggleWindowAccelerator: 'Command+Shift+Space',
        screenshotAccelerator: 'Command+Control+A',
      },
      { showDeveloperItems: false },
    );

    const labels = template
      .filter((entry) => entry.type !== 'separator')
      .map((entry) => entry.label);

    expect(labels).toEqual([
      '打开 xopc',
      '新建对话',
      '快速记录',
      '截图',
      '远程访问：关闭',
      '设置…',
      '退出 xopc',
    ]);

    const openItem = template.find((entry) => entry.label === '打开 xopc');
    expect(openItem?.accelerator).toBe('Command+Shift+Space');

    const screenshotItem = template.find((entry) => entry.label === '截图');
    expect(screenshotItem?.accelerator).toBe('Command+Control+A');

    const remoteItem = template.find((entry) => entry.label === '远程访问：关闭');
    expect(remoteItem?.enabled).not.toBe(false);
    remoteItem?.click?.(undefined as never, undefined, undefined as never);
    expect(actions.navigate).toHaveBeenCalledWith('/settings/remote-access');

    const settingsItem = template.find((entry) => entry.label === '设置…');
    settingsItem?.click?.(undefined as never, undefined, undefined as never);
    expect(actions.navigate).toHaveBeenCalledWith('/settings/overview');

    const quickCaptureItem = template.find((entry) => entry.label === '快速记录');
    quickCaptureItem?.click?.(undefined as never, undefined, undefined as never);
    expect(actions.quickCapture).toHaveBeenCalledTimes(1);
  });

  it('pins Stop Desktop Control at the top only while computer control is active', () => {
    const t = getElectronMenuMessages('en');
    const actions = createActions();
    const template = buildTrayMenuTemplate(
      actions,
      t,
      {
        tunnelStatus: 'connected',
        computerControlActive: true,
        desktopPet: { enabled: false, visible: false },
      },
      { showDeveloperItems: false },
    );

    expect(template[0]?.label).toBe('Stop Desktop Control · Ctrl+Alt+Esc');
    expect(template[1]?.type).toBe('separator');
    template[0]?.click?.(undefined as never, undefined, undefined as never);
    expect(actions.stopComputer).toHaveBeenCalledTimes(1);
  });

  it('shows dynamic desktop pet toggle only when enabled or visible', () => {
    const t = getElectronMenuMessages('zh');
    const actions = createActions();

    const hiddenPet = buildTrayMenuTemplate(
      actions,
      t,
      {
        tunnelStatus: 'disconnected',
        computerControlActive: false,
        desktopPet: { enabled: true, visible: false },
      },
      { showDeveloperItems: false },
    );
    expect(hiddenPet.some((entry) => entry.label === '显示宠物')).toBe(true);
    expect(hiddenPet.some((entry) => entry.label === '隐藏宠物')).toBe(false);

    const visiblePet = buildTrayMenuTemplate(
      actions,
      t,
      {
        tunnelStatus: 'disconnected',
        computerControlActive: false,
        desktopPet: { enabled: true, visible: true },
      },
      { showDeveloperItems: false },
    );
    expect(visiblePet.some((entry) => entry.label === '隐藏宠物')).toBe(true);
    expect(visiblePet.some((entry) => entry.label === '显示宠物')).toBe(false);
  });
});

describe('tray dynamic refresh & platform click behavior', () => {
  it('refreshes the tray context menu when dynamic states change', () => {
    const actions = createActions();
    createTray('/tmp', actions, getElectronMenuMessages('en'));
    expect(trayState.setContextMenu).toHaveBeenCalledTimes(1);

    updateTrayComputerControlActive(true);
    expect(trayState.setContextMenu).toHaveBeenCalledTimes(2);

    updateTrayDesktopPetState({ enabled: true, visible: true });
    expect(trayState.setContextMenu).toHaveBeenCalledTimes(3);

    updateTrayTunnelStatus('connected');
    expect(trayState.setContextMenu).toHaveBeenCalledTimes(4);

    updateTrayShortcuts({ screenshotAccelerator: 'Control+Alt+S' });
    expect(trayState.setContextMenu).toHaveBeenCalledTimes(5);
  });

  it('restores the window on single left-click on Windows only', () => {
    const originalPlatform = process.platform;
    try {
      Object.defineProperty(process, 'platform', { value: 'win32' });
      const winActions = createActions();
      createTray('/tmp', winActions, getElectronMenuMessages('en'));
      expect(trayState.listeners.get('click')?.length).toBe(1);
      trayState.listeners.get('click')?.[0]?.();
      expect(winActions.showWindow).toHaveBeenCalledTimes(1);

      destroyTray();
      trayState.listeners.clear();

      Object.defineProperty(process, 'platform', { value: 'darwin' });
      const macActions = createActions();
      createTray('/tmp', macActions, getElectronMenuMessages('en'));
      expect(trayState.listeners.get('click')).toBeUndefined();
      expect(trayState.listeners.get('double-click')?.length).toBe(1);
    } finally {
      Object.defineProperty(process, 'platform', { value: originalPlatform });
    }
  });
});
