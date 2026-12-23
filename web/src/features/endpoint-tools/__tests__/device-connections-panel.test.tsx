// @vitest-environment jsdom

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { SWRConfig } from 'swr';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DeviceConnections } from '@xopcai/endpoint-tools-protocol';

import { fetchJson } from '@/lib/fetch';
import { DeviceConnectionsPanel } from '../device-connections-panel';

vi.mock('@/lib/fetch', () => ({
  fetchJson: vi.fn(),
}));

vi.mock('@/features/remote-access/mobile-pair-qr', () => ({
  encodeMobilePairQr: vi.fn().mockResolvedValue('data:image/png;base64,downloadqr'),
}));

const wizardPropsSpy = vi.fn();
vi.mock('../device-pairing-wizard', () => ({
  DevicePairingWizard: (props: { open: boolean; targetKind?: string }) => {
    wizardPropsSpy(props);
    return props.open ? <div data-testid="pairing-wizard" data-target={props.targetKind ?? 'chooser'} /> : null;
  },
}));

const desktopDeviceFixture: DeviceConnections['devices'][number] = {
  id: 'dev-desktop-1',
  kind: 'desktop',
  platform: 'win32',
  name: 'xopc Desktop',
  endpointId: 'ep-desktop-1',
  availability: 'foreground',
  tools: ['desktop.file.pick', 'desktop.clipboard.read', 'desktop.notification.show'],
  capabilities: [
    { name: 'desktop.file.pick', title: 'Choose file', titleZh: '选择文件', requiresForeground: true, allowed: false },
    { name: 'desktop.clipboard.read', title: 'Read clipboard', titleZh: '读取剪贴板', requiresForeground: false, allowed: true },
    { name: 'desktop.notification.show', title: 'System notification', titleZh: '系统通知', requiresForeground: false, allowed: false },
  ],
  folders: [],
};

const mobileDeviceFixture: DeviceConnections['devices'][number] = {
  id: 'dev-mobile-1',
  kind: 'mobile',
  platform: 'ios',
  name: 'My iPhone',
  endpointId: 'ep-mobile-1',
  availability: 'foreground',
  tools: ['mobile.media.pick', 'mobile.calendar.query_events', 'mobile.device.get_power'],
  capabilities: [
    { name: 'mobile.media.pick', title: 'Analyze photo', titleZh: '解读照片', requiresForeground: true, allowed: true },
    { name: 'mobile.calendar.query_events', title: 'Check schedule', titleZh: '查看日程', requiresForeground: false, allowed: true },
    { name: 'mobile.device.get_power', title: 'Battery', titleZh: '电量', requiresForeground: false, allowed: false },
  ],
  folders: [],
};

let container: HTMLDivElement;
let root: Root;

async function renderPanel(payload: DeviceConnections, zh = true) {
  vi.mocked(fetchJson).mockResolvedValue({ payload });
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);

  await act(async () => {
    root.render(
      <MemoryRouter>
        <SWRConfig value={{ provider: () => new Map(), shouldRetryOnError: false }}>
          <DeviceConnectionsPanel zh={zh} />
        </SWRConfig>
      </MemoryRouter>,
    );
  });
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

describe('DeviceConnectionsPanel', () => {
  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    delete (window as { electronAPI?: unknown }).electronAPI;
    wizardPropsSpy.mockClear();
  });

  afterEach(() => {
    act(() => root?.unmount());
    container?.remove();
    delete (window as { electronAPI?: unknown }).electronAPI;
    vi.clearAllMocks();
  });

  it('offers native re-registration after revocation even when the device list is empty', async () => {
    const status = vi.fn().mockResolvedValue({ reenrollmentRequired: true });
    const reenroll = vi.fn(async () => {
      status.mockResolvedValue({ connected: true });
      return { connected: true };
    });
    Object.assign(window, { electronAPI: { desktopEndpoint: { status, reenroll } } });
    await renderPanel({ devices: [] });
    const button = Array.from(container.querySelectorAll('button')).find(b => b.textContent === '重新注册此电脑');
    expect(button).toBeDefined();
    expect(reenroll).not.toHaveBeenCalled();
    await act(async () => button!.click());
    expect(reenroll).toHaveBeenCalledTimes(1);
    expect(container.textContent).not.toContain('重新注册此电脑');
  });

  it('renders single desktop with scenario groups, folder controls, and integrated mobile onboarding', async () => {
    const changeCapability = vi.fn().mockResolvedValue(undefined);
    const changeFolder = vi.fn().mockResolvedValue(undefined);
    Object.assign(window, {
      electronAPI: {
        deviceFolders: {
          status: vi.fn().mockResolvedValue({ ready: true, gatewayAccess: true, endpointId: 'ep-desktop-1', folders: [] }),
          change: changeFolder,
        },
        deviceCapabilities: {
          status: vi.fn().mockResolvedValue({ ready: true, endpointId: 'ep-desktop-1', allowed: ['desktop.clipboard.read'] }),
          change: changeCapability,
        },
      },
    });

    await renderPanel({ devices: [desktopDeviceFixture] });

    // Single device uses summary header instead of multi-device shelf
    expect(container.querySelector('section[aria-label="已配对设备"]')).toBeNull();
    expect(container.textContent).toContain('xopc Desktop');
    expect(container.textContent).toContain('已开启 1/3 项能力');

    // Capabilities are organized by scenario groups
    expect(container.querySelector('section[aria-label="文件与剪贴板"]')).not.toBeNull();
    expect(container.querySelector('section[aria-label="通知与系统协同"]')).not.toBeNull();

    // Folders use natural copy without technical Gateway wording
    const foldersSection = container.querySelector('section[aria-label="文件夹访问"]');
    expect(foldersSection?.textContent).toContain('桌面');
    expect(foldersSection?.textContent).toContain('开启访问');
    expect(foldersSection?.textContent).not.toContain('授权给 Gateway');

    // Integrated mobile onboarding is present and launches mobile pairing directly
    const mobileGuide = container.querySelector('section[aria-label="连接手机引导"]');
    expect(mobileGuide).not.toBeNull();

    // Toggle a capability switch
    const notifySwitch = container.querySelector<HTMLButtonElement>('button[role="switch"][aria-label="开启「系统通知」"]');
    expect(notifySwitch).not.toBeNull();
    await act(async () => {
      notifySwitch?.click();
    });
    expect(changeCapability).toHaveBeenCalledWith({
      endpointId: 'ep-desktop-1',
      toolName: 'desktop.notification.show',
      allowed: true,
    });

    // Authorize desktop folder
    const allowDesktopBtn = container.querySelector<HTMLButtonElement>('button[aria-label="开启「桌面」文件夹访问"]');
    expect(allowDesktopBtn).not.toBeNull();
    await act(async () => {
      allowDesktopBtn?.click();
    });
    expect(changeFolder).toHaveBeenCalledWith({ kind: 'desktop' });

    // Clicking mobile CTA opens wizard directly on mobile target
    const connectMobileBtn = [...container.querySelectorAll('button')].find((btn) => btn.textContent?.includes('扫码连接手机'));
    expect(connectMobileBtn).toBeDefined();
    await act(async () => {
      connectMobileBtn?.click();
    });
    const wizard = container.querySelector('[data-testid="pairing-wizard"]');
    expect(wizard?.getAttribute('data-target')).toBe('mobile');
  });

  it('switches cleanly between multiple devices and hides mobile onboarding when a phone is connected', async () => {
    await renderPanel({ devices: [desktopDeviceFixture, mobileDeviceFixture] });

    // Multi-device shelf is rendered and mobile onboarding is hidden
    const shelf = container.querySelector('section[aria-label="已配对设备"]');
    expect(shelf).not.toBeNull();
    expect(container.querySelector('section[aria-label="连接手机引导"]')).toBeNull();

    // Click the mobile device card to switch workspace
    const phoneCard = [...(shelf?.querySelectorAll('button') ?? [])].find((btn) => btn.textContent?.includes('My iPhone'));
    expect(phoneCard).toBeDefined();
    await act(async () => {
      phoneCard?.click();
    });

    // Mobile scenario groups are shown
    expect(container.querySelector('section[aria-label="文件与影像"]')).not.toBeNull();
    expect(container.querySelector('section[aria-label="日程与联系人"]')).not.toBeNull();
    expect(container.querySelector('section[aria-label="位置与设备状态"]')).not.toBeNull();
    expect(container.textContent).toContain('在手机端开启');
  });

  it('renders standalone onboarding stage when no devices are connected', async () => {
    await renderPanel({ devices: [] });

    const standalone = container.querySelector('section[aria-label="连接你的第一台设备"]');
    expect(standalone).not.toBeNull();
    expect(standalone?.textContent).toContain('扫码连接手机');
    expect(standalone?.textContent).toContain('获取手机端');

    const otherBtn = [...container.querySelectorAll('button')].find((btn) => btn.textContent?.includes('连接浏览器或其他设备'));
    expect(otherBtn).toBeDefined();
    await act(async () => {
      otherBtn?.click();
    });
    const wizard = container.querySelector('[data-testid="pairing-wizard"]');
    expect(wizard?.getAttribute('data-target')).toBe('chooser');
  });

  it('renders offline workspace with remove action when offline removal is permitted', async () => {
    await renderPanel({
      canRemoveOfflineDevices: true,
      devices: [{ ...desktopDeviceFixture, availability: 'offline' }],
    });

    const offlineSection = container.querySelector('section[aria-label="设备离线"]');
    expect(offlineSection).not.toBeNull();
    expect(offlineSection?.textContent).toContain('当前离线');
    expect(container.querySelector('button[aria-label="删除设备 xopc Desktop"]')).not.toBeNull();
  });
});
