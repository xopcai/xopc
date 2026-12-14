import type { BrowserWindow } from 'electron';
import { describe, expect, it, vi } from 'vitest';

const electronMocks = vi.hoisted(() => ({
  quit: vi.fn(),
  openExternal: vi.fn(),
  buildFromTemplate: vi.fn((template: unknown) => template),
  getFocusedWindow: vi.fn(() => null),
}));

vi.mock('electron', () => ({
  app: {
    isPackaged: true,
    quit: electronMocks.quit,
  },
  BrowserWindow: {
    getFocusedWindow: electronMocks.getFocusedWindow,
  },
  Menu: {
    buildFromTemplate: electronMocks.buildFromTemplate,
  },
  shell: {
    openExternal: electronMocks.openExternal,
  },
}));

vi.mock('../auto-updater.js', () => ({
  checkForUpdates: vi.fn(),
}));

vi.mock('../devtools.js', () => ({
  toggleMainWindowDevTools: vi.fn(),
}));

import { getElectronMenuMessages } from '../i18n.js';
import { buildAppMenuModel, invokeAppMenuAction } from '../menu.js';

function itemIds(groups: ReturnType<typeof buildAppMenuModel>, groupId: string): string[] {
  const group = groups.find((entry) => entry.id === groupId);
  return (group?.items ?? []).flatMap((entry) => (entry.type === 'item' ? [entry.id] : []));
}

describe('buildAppMenuModel', () => {
  it('uses standard 6 macOS groups without Agent menu and puts Check for Updates in app menu', () => {
    const t = getElectronMenuMessages('zh');
    const groups = buildAppMenuModel(t, 'darwin', { showDeveloperItems: false });

    expect(groups.map((g) => g.id)).toEqual(['app', 'file', 'edit', 'view', 'window', 'help']);
    expect(itemIds(groups, 'app')).toContain('help.checkForUpdates');
    expect(itemIds(groups, 'help')).not.toContain('help.checkForUpdates');
    expect(itemIds(groups, 'help')).not.toContain('help.openLogs');
    expect(itemIds(groups, 'help')).not.toContain('help.developerTools');
    expect(itemIds(groups, 'file')).not.toContain('file.gatewaySettings');
    expect(itemIds(groups, 'view')).not.toContain('view.forceReload');
    expect(itemIds(groups, 'view')).not.toContain('view.toggleDevTools');

    const appGroup = groups.find((g) => g.id === 'app')!;
    const aboutItem = appGroup.items.find((i) => i.type === 'item' && i.id === 'role.about');
    expect(aboutItem && aboutItem.type === 'item' ? aboutItem.label : undefined).toBe('关于 xopc');

    const viewGroup = groups.find((g) => g.id === 'view')!;
    const fullscreenItem = viewGroup.items.find(
      (i) => i.type === 'item' && i.id === 'view.toggleFullscreen',
    );
    expect(fullscreenItem && fullscreenItem.type === 'item' ? fullscreenItem.accelerator : undefined).toBeUndefined();
  });

  it('uses streamlined 4 flat groups on Windows and Linux without Agent menu', () => {
    const t = getElectronMenuMessages('en');
    for (const platform of ['win32', 'linux'] as const) {
      const groups = buildAppMenuModel(t, platform, { showDeveloperItems: false });

      expect(groups.map((g) => g.id)).toEqual(['file', 'edit', 'view', 'help']);
      expect(itemIds(groups, 'file')).toContain('app.settings');
      expect(itemIds(groups, 'file')).toContain('app.quit');
      expect(itemIds(groups, 'file')).not.toContain('file.gatewaySettings');
      expect(itemIds(groups, 'help')).toContain('help.checkForUpdates');
      expect(itemIds(groups, 'help')).not.toContain('help.openLogs');

      const viewGroup = groups.find((g) => g.id === 'view')!;
      const fullscreenItem = viewGroup.items.find(
        (i) => i.type === 'item' && i.id === 'view.toggleFullscreen',
      );
      expect(fullscreenItem && fullscreenItem.type === 'item' ? fullscreenItem.accelerator : undefined).toBe('F11');
    }
  });

  it('includes developer reload and DevTools items under View when showDeveloperItems is enabled', () => {
    const groups = buildAppMenuModel(getElectronMenuMessages('en'), 'darwin', {
      showDeveloperItems: true,
    });
    expect(itemIds(groups, 'view')).toContain('view.forceReload');
    expect(itemIds(groups, 'view')).toContain('view.toggleDevTools');
    expect(itemIds(groups, 'help')).not.toContain('help.developerTools');
  });
});

describe('invokeAppMenuAction', () => {
  function createMockWindow() {
    const send = vi.fn();
    const win = {
      webContents: {
        send,
        getURL: () => 'http://127.0.0.1:18790/#/chat',
        isLoadingMainFrame: () => false,
      },
      isDestroyed: () => false,
      isFullScreen: () => false,
      setFullScreen: vi.fn(),
      close: vi.fn(),
      minimize: vi.fn(),
      maximize: vi.fn(),
      unmaximize: vi.fn(),
      isMaximized: () => false,
    } as unknown as BrowserWindow;
    return { win, send };
  }

  it('navigates Settings to /settings/overview and rejects removed menu action ids', () => {
    const { win, send } = createMockWindow();

    expect(invokeAppMenuAction(win, 'app.settings')).toEqual({ ok: true });
    expect(send).toHaveBeenCalledWith('menu:navigate', '/settings/overview');

    expect(invokeAppMenuAction(win, 'file.quickCapture')).toEqual({ ok: true });
    expect(send).toHaveBeenCalledWith('menu:quick-capture');

    expect(invokeAppMenuAction(win, 'agent.agents')).toEqual({
      ok: false,
      error: 'UNKNOWN_MENU_ACTION',
    });
    expect(invokeAppMenuAction(win, 'file.gatewaySettings')).toEqual({
      ok: false,
      error: 'UNKNOWN_MENU_ACTION',
    });
    expect(invokeAppMenuAction(win, 'help.openLogs')).toEqual({
      ok: false,
      error: 'UNKNOWN_MENU_ACTION',
    });
  });

  it('forwards file.close to menu:close-active when ready, closes secondary windows or DevTools directly, and closes mainWindow on window.close', () => {
    const { win, send } = createMockWindow();
    const wc = win.webContents as unknown as {
      isDevToolsFocused?: () => boolean;
      closeDevTools?: ReturnType<typeof vi.fn>;
      getURL: () => string;
    };
    wc.isDevToolsFocused = () => false;
    wc.closeDevTools = vi.fn();

    electronMocks.getFocusedWindow.mockReturnValue(win as never);
    expect(
      invokeAppMenuAction(win, 'file.close', { isEmbeddedBrowserFocused: () => true }),
    ).toEqual({ ok: true });
    expect(send).toHaveBeenCalledWith('menu:close-active', { embeddedBrowserFocused: true });
    expect(win.close).not.toHaveBeenCalled();

    // Docked DevTools focused -> closes DevTools without sending menu:close-active.
    send.mockClear();
    wc.isDevToolsFocused = () => true;
    expect(invokeAppMenuAction(win, 'file.close')).toEqual({ ok: true });
    expect(wc.closeDevTools).toHaveBeenCalledTimes(1);
    expect(send).not.toHaveBeenCalled();

    // Secondary window focused -> closes that secondary window directly.
    wc.isDevToolsFocused = () => false;
    const popout = { isDestroyed: () => false, close: vi.fn() };
    electronMocks.getFocusedWindow.mockReturnValue(popout as never);
    expect(invokeAppMenuAction(win, 'file.close')).toEqual({ ok: true });
    expect(popout.close).toHaveBeenCalledTimes(1);
    expect(win.close).not.toHaveBeenCalled();

    // Untrusted loading/recovery page -> falls back to closing mainWindow directly.
    electronMocks.getFocusedWindow.mockReturnValue(win as never);
    wc.getURL = () => 'data:text/html,loading';
    expect(invokeAppMenuAction(win, 'file.close')).toEqual({ ok: true });
    expect(win.close).toHaveBeenCalledTimes(1);

    // Explicit window.close -> closes mainWindow directly.
    (win.close as ReturnType<typeof vi.fn>).mockClear();
    expect(invokeAppMenuAction(win, 'window.close')).toEqual({ ok: true });
    expect(win.close).toHaveBeenCalledTimes(1);
    electronMocks.getFocusedWindow.mockReturnValue(null);
  });
});
