// @vitest-environment jsdom

import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { SWRConfig } from 'swr';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  fetchCloudCompanionDevices: vi.fn(),
  setCloudCompanionPaused: vi.fn(),
  issueCloudChromePairingToken: vi.fn(),
  revokePairedCloudChromeDevice: vi.fn(),
}));

vi.mock('@/lib/cloud-mode', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/cloud-mode')>()),
  fetchCloudCompanionDevices: (...args: unknown[]) => mocks.fetchCloudCompanionDevices(...args),
  setCloudCompanionPaused: (...args: unknown[]) => mocks.setCloudCompanionPaused(...args),
  issueCloudChromePairingToken: (...args: unknown[]) => mocks.issueCloudChromePairingToken(...args),
  revokePairedCloudChromeDevice: (...args: unknown[]) => mocks.revokePairedCloudChromeDevice(...args),
}));

vi.mock('@/components/shell/about-dialog', () => ({ AboutDialog: () => null }));
vi.mock('@/features/endpoint-tools/device-connections-panel', () => ({
  DeviceConnectionsPanel: () => <div data-testid="device-connections-panel" />,
  ConnectDeviceButton: () => null,
}));
vi.mock('@/pages/settings-page', () => ({}));
vi.mock('@/features/logs/logs-page', () => ({}));
vi.mock('@/features/automations/automations-page', () => ({}));

import { PrimaryAppHeader } from '@/components/shell/primary-app-header';
import { SidebarFooter } from '@/components/shell/sidebar-footer';
import { CapabilitiesPage } from '@/features/capabilities/capabilities-page';
import { useGatewayStore } from '@/stores/gateway-store';
import { useLocaleStore } from '@/stores/locale-store';
import { usePageHeaderStore } from '@/stores/page-header-store';

let container: HTMLDivElement;
let unmount: () => void;

beforeAll(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  class TestResizeObserver implements ResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  globalThis.ResizeObserver = TestResizeObserver;
});

beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  useLocaleStore.setState({ language: 'zh' });
  useGatewayStore.setState({ cloudMode: true, conversationId: 'cloud-endpoint-1' });
  usePageHeaderStore.getState().clearPageHeader();
});

afterEach(() => {
  act(() => unmount?.());
  container.remove();
  useGatewayStore.setState({ cloudMode: false, conversationId: undefined });
  usePageHeaderStore.getState().clearPageHeader();
  vi.clearAllMocks();
});

describe('Cloud Companion layered placement', () => {
  it('keeps PrimaryAppHeader free of the local bridge pill on Ada (/assistant)', async () => {
    mocks.fetchCloudCompanionDevices.mockResolvedValue({
      ok: true,
      online: [],
      pairedChromeDevices: [],
    });

    usePageHeaderStore.getState().setPageHeader({
      startExtra: null,
      main: <div>Ada</div>,
      end: (
        <div>
          <button type="button">通话</button>
          <button type="button">设置</button>
        </div>
      ),
    });

    const root = createRoot(container);
    unmount = () => root.unmount();

    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/assistant']}>
          <SWRConfig value={{ provider: () => new Map(), shouldRetryOnError: false }}>
            <PrimaryAppHeader />
          </SWRConfig>
        </MemoryRouter>,
      );
      await Promise.resolve();
    });

    expect(container.textContent).toContain('通话');
    expect(container.textContent).toContain('设置');
    expect(container.textContent).not.toContain('本机桥接');
    expect(container.querySelector('[data-cloud-companion-trigger]')).toBeNull();
  });

  it('shows a menu link in SidebarAppMenu when offline, and a compact status strip in SidebarFooter when online', async () => {
    mocks.fetchCloudCompanionDevices.mockResolvedValue({
      ok: true,
      online: [
        {
          deviceId: 'dev-1',
          displayName: 'MacBook-Pro',
          kind: 'desktop',
          chromeConnected: true,
          paused: false,
          projects: [{ id: 'p-1', label: 'xopc', tier: 'dev_exec', gitBranch: 'main' }],
        },
      ],
      pairedChromeDevices: [],
    });
    mocks.setCloudCompanionPaused.mockResolvedValue(true);

    const root = createRoot(container);
    unmount = () => root.unmount();

    await act(async () => {
      root.render(
        <MemoryRouter>
          <SWRConfig value={{ provider: () => new Map(), shouldRetryOnError: false }}>
            <SidebarFooter />
          </SWRConfig>
        </MemoryRouter>,
      );
      await Promise.resolve();
      await Promise.resolve();
    });

    const companionTrigger = container.querySelector<HTMLButtonElement>('[data-cloud-companion-trigger]');
    expect(companionTrigger).not.toBeNull();
    expect(companionTrigger?.textContent).toContain('MacBook-Pro');
    expect(companionTrigger?.textContent).toContain('1 项目');

    await act(async () => {
      companionTrigger?.click();
      await Promise.resolve();
    });

    const popover = document.body.querySelector<HTMLElement>('[data-radix-popper-content-wrapper]')?.firstElementChild;
    expect(popover?.className).toContain('bg-surface-overlay');
    expect(popover?.textContent).toContain('本机桥接');
    expect(popover?.querySelector('a[href="/capabilities/devices"]')).not.toBeNull();

    const pauseBtn = Array.from(popover?.querySelectorAll('button') ?? []).find((b) =>
      b.textContent?.includes('暂停'),
    );
    expect(pauseBtn).toBeDefined();
    await act(async () => {
      pauseBtn?.click();
      await Promise.resolve();
    });
    expect(mocks.setCloudCompanionPaused).toHaveBeenCalledWith('dev-1', true);
  });

  it('keeps SidebarFooter clean when no companion is online while exposing the link in SidebarAppMenu', async () => {
    mocks.fetchCloudCompanionDevices.mockResolvedValue({
      ok: true,
      online: [],
      pairedChromeDevices: [],
    });

    const root = createRoot(container);
    unmount = () => root.unmount();

    await act(async () => {
      root.render(
        <MemoryRouter>
          <SWRConfig value={{ provider: () => new Map(), shouldRetryOnError: false }}>
            <SidebarFooter />
          </SWRConfig>
        </MemoryRouter>,
      );
      await Promise.resolve();
    });

    expect(container.querySelector('[data-cloud-companion-trigger]')).toBeNull();

    await act(async () => {
      container.querySelector<HTMLButtonElement>('button[aria-haspopup="dialog"]')?.click();
      await Promise.resolve();
    });

    const appMenu = document.body.querySelector<HTMLElement>('[data-radix-popper-content-wrapper]')?.firstElementChild;
    const bridgeLink = appMenu?.querySelector<HTMLAnchorElement>('a[href="/capabilities/devices"]');
    expect(bridgeLink).not.toBeNull();
    expect(bridgeLink?.textContent).toContain('本机桥接');
    expect(bridgeLink?.textContent).toContain('未连接');
    expect(appMenu?.textContent).toContain('连接手机端');
  });

  it('renders full CloudCompanionBridgePanel inside /capabilities/devices in cloud mode', async () => {
    mocks.fetchCloudCompanionDevices.mockResolvedValue({
      ok: true,
      online: [
        {
          deviceId: 'dev-1',
          displayName: 'Studio-Mac',
          kind: 'desktop',
          chromeConnected: false,
          paused: false,
          projects: [],
        },
      ],
      pairedChromeDevices: [],
    });

    const root = createRoot(container);
    unmount = () => root.unmount();

    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/capabilities/devices']}>
          <SWRConfig value={{ provider: () => new Map(), shouldRetryOnError: false }}>
            <Routes>
              <Route path="/capabilities/:section?/:detailId?" element={<CapabilitiesPage />} />
            </Routes>
          </SWRConfig>
        </MemoryRouter>,
      );
    });

    await vi.waitFor(() => {
      expect(container.textContent).toContain('xopc 手机端');
      expect(container.textContent).toContain('Cloud Companion 本机桥接');
      expect(container.textContent).toContain('Studio-Mac');
    });
    expect(container.textContent).toContain('生成独立 Chrome 配对码');
    expect(container.querySelector('[data-testid="device-connections-panel"]')).toBeNull();
  });
});
