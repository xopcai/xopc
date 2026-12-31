// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/cloud-mode', () => ({ isCloudModeEnabled: () => false }));
vi.mock('@/lib/electron-env', () => ({ isElectron: () => true }));
vi.mock('@/features/settings/compliance-settings-card', () => ({
  ComplianceSettingsCard: () => <div data-testid="compliance-card" />,
}));
vi.mock('@/features/settings/cloud-security-backup-card', () => ({
  CloudSecurityBackupCard: () => <div data-testid="backup-card" />,
}));

import { ensureLocaleLoaded } from '@/i18n/messages';
import { useLocaleStore } from '@/stores/locale-store';
import type { ShellPermissionSnapshot, SystemSettingsBehavior, UninstallInfo } from '@/types/electron';
import { SystemSettingsPanel } from '../system-settings-panel';

function makeBehavior(overrides: Partial<SystemSettingsBehavior> = {}): SystemSettingsBehavior {
  return {
    platform: 'darwin',
    packaged: true,
    backgroundSupported: true,
    runInBackground: true,
    openAtLogin: false,
    keepAwakeEnabled: false,
    keepAwakePreferred: false,
    keepAwakeWhenLidClosedSupported: true,
    keepAwakeWhenLidClosedPreferred: true,
    keepAwakeWhenLidClosedActive: false,
    keepAwakeWhenLidClosedState: {
      supported: true,
      preferred: true,
      active: false,
      onBattery: true,
      helperInstalled: true,
      reason: 'paused-on-battery',
    },
    notifyEnabled: true,
    notifySoundEnabled: true,
    ...overrides,
  };
}

function makePerms(overrides: Partial<ShellPermissionSnapshot> = {}): ShellPermissionSnapshot {
  return {
    fullDisk: 'granted',
    screen: 'granted',
    microphone: 'denied',
    accessibility: 'unknown',
    notifications: 'granted',
    automation: 'granted',
    location: 'unknown',
    ...overrides,
  };
}

function makeUninstallInfo(): UninstallInfo {
  return {
    platform: 'darwin',
    packaged: true,
    pendingUpdate: false,
    uninstallMode: 'manual',
    appPath: '/Applications/xopc.app',
    dataPath: '/Users/test/.xopc',
    dataSizeBytes: 1024 * 1024 * 12,
    uninstallerPath: null,
  };
}

describe('SystemSettingsPanel', () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;
  const initialLanguage = useLocaleStore.getState().language;
  const originalElectronAPI = window.electronAPI;

  beforeAll(async () => {
    await ensureLocaleLoaded('zh');
    await ensureLocaleLoaded('en');
  });

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
    useLocaleStore.setState({ language: 'zh' });
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    useLocaleStore.setState({ language: initialLanguage });
    window.electronAPI = originalElectronAPI;
    vi.clearAllMocks();
  });

  function installMockApi(behavior = makeBehavior(), perms = makePerms()) {
    let currentBehavior = behavior;
    const systemApi = {
      getBehavior: vi.fn(async () => currentBehavior),
      setBehavior: vi.fn(async (patch: Partial<SystemSettingsBehavior>) => {
        currentBehavior = { ...currentBehavior, ...patch };
        return { ok: true as const, behavior: currentBehavior };
      }),
      getPermissions: vi.fn(async () => perms),
      openPrivacy: vi.fn(async () => ({ ok: true as const })),
      requestMicrophone: vi.fn(async () => ({ status: 'granted' as const, outcome: 'granted' as const })),
      requestAccessibility: vi.fn(async () => ({ status: 'granted' as const, outcome: 'granted' as const })),
      requestNotifications: vi.fn(async () => ({ status: 'granted' as const, outcome: 'granted' as const })),
      showEndpointNotification: vi.fn(async () => ({ ok: true as const })),
      showProductNotification: vi.fn(async () => ({ ok: true as const })),
      getUninstallInfo: vi.fn(async () => makeUninstallInfo()),
      openPowerSettings: vi.fn(async () => ({ ok: false as const, error: 'blocked' })),
      uninstallLidAwakeHelper: vi.fn(async () => ({
        ok: true as const,
        behavior: {
          ...currentBehavior,
          keepAwakeWhenLidClosedPreferred: false,
          keepAwakeWhenLidClosedActive: false,
          keepAwakeWhenLidClosedState: {
            supported: true,
            preferred: false,
            active: false,
            onBattery: true,
            helperInstalled: false,
            reason: 'inactive' as const,
          },
        },
      })),
    };
    window.electronAPI = { system: systemApi } as unknown as typeof window.electronAPI;
    return systemApi;
  }

  async function renderPanel(initialPath = '/settings/system') {
    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={[initialPath]}>
          <Routes>
            <Route path="/settings/system" element={<SystemSettingsPanel />} />
          </Routes>
        </MemoryRouter>,
      );
      await Promise.resolve();
      await Promise.resolve();
    });
  }

  it('shows permissions health summary, pending count badge, and filters pending items', async () => {
    installMockApi();
    await renderPanel();

    expect(container.textContent).toContain('4 / 7 项权限已授权');
    expect(container.querySelector('#system-tab-permissions')?.textContent).toContain('3');

    const filterBtn = [...container.querySelectorAll('button')].find((b) => b.textContent === '仅看待处理');
    expect(filterBtn).toBeDefined();
    await act(async () => {
      filterBtn!.click();
    });

    expect(container.textContent).toContain('麦克风');
    expect(container.textContent).toContain('辅助功能');
    expect(container.textContent).toContain('位置');
    expect(container.textContent).not.toContain('文件与磁盘访问');
  });

  it('links sound notifications to desktop notifications and sends test alerts inline', async () => {
    const api = installMockApi(makeBehavior({ notifyEnabled: true, notifySoundEnabled: true }));
    await renderPanel('/settings/system?tab=behavior');

    const switches = [...container.querySelectorAll<HTMLInputElement>('input[role="switch"]')];
    expect(switches.length).toBeGreaterThanOrEqual(5);

    const testBtn = [...container.querySelectorAll('button')].find((b) => b.textContent === '发送测试');
    expect(testBtn).toBeDefined();
    await act(async () => {
      testBtn!.click();
      await Promise.resolve();
    });
    expect(api.showEndpointNotification).toHaveBeenCalledTimes(1);
    expect(container.textContent).toContain('已发送测试通知');

    const desktopSwitch = container.querySelector<HTMLInputElement>('#system-notify-desktop')!;
    await act(async () => {
      desktopSwitch.click();
      await Promise.resolve();
    });
    expect(api.setBehavior).toHaveBeenCalledWith({ notifyEnabled: false });

    const updatedSwitches = [...container.querySelectorAll<HTMLInputElement>('input[role="switch"]')];
    const soundSwitch = updatedSwitches[updatedSwitches.length - 1];
    expect(soundSwitch.disabled).toBe(true);
    expect(container.textContent).toContain('需先开启「桌面通知」后才能播放提示音。');
  });

  it('keeps permissions hint visible when filtering hides optional rows and preserves concurrent row feedback', async () => {
    installMockApi(
      makeBehavior(),
      makePerms({
        fullDisk: 'granted',
        screen: 'granted',
        microphone: 'denied',
        accessibility: 'unknown',
        notifications: 'granted',
        automation: 'granted',
        location: 'granted',
      }),
    );
    await renderPanel();

    const filterBtn = [...container.querySelectorAll('button')].find((b) => b.textContent === '仅看待处理');
    await act(async () => {
      filterBtn!.click();
    });

    expect(container.textContent).toContain('macOS 隐私与媒体权限状态仅供参考');

    const openBtn = [...container.querySelectorAll('button')].find((b) => b.textContent?.includes('去设置'));
    const reqBtn = [...container.querySelectorAll('button')].find((b) => b.textContent === '请求访问');
    expect(openBtn).toBeDefined();
    expect(reqBtn).toBeDefined();

    await act(async () => {
      openBtn!.click();
      reqBtn!.click();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(container.textContent).toContain('已打开系统设置');
    expect(container.textContent).toContain('辅助功能已授权');
  });

  it('renders warning tone when opening power settings fails and overlays switch input across track', async () => {
    installMockApi(
      makeBehavior({
        keepAwakeWhenLidClosedState: {
          supported: true,
          preferred: true,
          active: false,
          onBattery: false,
          helperInstalled: false,
          reason: 'access-denied',
        },
      }),
    );
    await renderPanel('/settings/system?tab=behavior');

    const desktopSwitch = container.querySelector<HTMLInputElement>('#system-notify-desktop')!;
    expect(desktopSwitch.className).toContain('inset-0');
    expect(desktopSwitch.className).not.toContain('sr-only');

    const powerBtn = [...container.querySelectorAll('button')].find((b) => b.textContent === '打开电源选项');
    expect(powerBtn).toBeDefined();
    await act(async () => {
      powerBtn!.click();
      await Promise.resolve();
    });

    const alertEl = container.querySelector('[role="alert"]');
    expect(alertEl?.textContent).toContain('无法打开系统设置');
    expect(alertEl?.className).toContain('text-warning-fg');
  });

  it('renders data paths, backup, compliance, and danger zone in the data tab', async () => {
    installMockApi();
    await renderPanel('/settings/system?tab=data');

    expect(container.textContent).toContain('/Applications/xopc.app');
    expect(container.textContent).toContain('/Users/test/.xopc');
    expect(container.textContent).toContain('危险操作');
    expect(container.querySelector('[data-testid="backup-card"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="compliance-card"]')).not.toBeNull();
  });
});
