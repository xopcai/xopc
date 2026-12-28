// @vitest-environment jsdom

import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { SWRConfig } from 'swr';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  fetchDevicePairingReadiness: vi.fn(),
  createDevicePairingSetup: vi.fn(),
  fetchTunnelStatus: vi.fn(),
  startP2pLink: vi.fn(),
  fetchManagedDevices: vi.fn(),
  encodeMobilePairQr: vi.fn(),
  apiFetch: vi.fn(),
}));

vi.mock('@/features/endpoint-tools/device-access-api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/features/endpoint-tools/device-access-api')>()),
  fetchDevicePairingReadiness: (...args: unknown[]) => mocks.fetchDevicePairingReadiness(...args),
  createDevicePairingSetup: (...args: unknown[]) => mocks.createDevicePairingSetup(...args),
}));

vi.mock('@/features/remote-access/tunnel-api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/features/remote-access/tunnel-api')>()),
  fetchTunnelStatus: (...args: unknown[]) => mocks.fetchTunnelStatus(...args),
}));

vi.mock('@/features/remote-access/remote-access-api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/features/remote-access/remote-access-api')>()),
  startP2pLink: (...args: unknown[]) => mocks.startP2pLink(...args),
}));

vi.mock('@/features/endpoint-tools/management-api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/features/endpoint-tools/management-api')>()),
  fetchManagedDevices: (...args: unknown[]) => mocks.fetchManagedDevices(...args),
}));

vi.mock('@/features/remote-access/mobile-pair-qr', () => ({
  encodeMobilePairQr: (...args: unknown[]) => mocks.encodeMobilePairQr(...args),
}));

vi.mock('@/lib/fetch', () => ({
  apiFetch: (...args: unknown[]) => mocks.apiFetch(...args),
  fetchJson: vi.fn(),
}));

import { atMentionProviders } from '@/features/chat/palette/at-mention-api';
import { DevicePairingWizard } from '@/features/endpoint-tools/device-pairing-wizard';
import { ExecutionDevicePicker } from '@/features/endpoint-tools/execution-device-picker';
import { useGatewayStore } from '@/stores/gateway-store';
import { useLocaleStore } from '@/stores/locale-store';

let container: HTMLDivElement;
let unmount: () => void;

beforeAll(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
});

beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  useLocaleStore.setState({ language: 'zh' });
  useGatewayStore.setState({
    cloudMode: true,
    cloudBootstrap: {
      user: { id: 'u-1', email: 'alice@example.com', name: 'Alice' },
      credits: {
        availableCreditMicro: 1_000_000,
        grantedCreditMicro: 1_000_000,
        purchasedCreditMicro: 0,
      },
      consoleUrl: 'https://cloud.xopc.ai',
    } as never,
  });
  mocks.encodeMobilePairQr.mockResolvedValue('data:image/svg+xml;base64,PHN2Zy8+');
  mocks.apiFetch.mockResolvedValue(new Response(null, { status: 404 }));
  mocks.fetchManagedDevices.mockResolvedValue([]);
});

afterEach(() => {
  act(() => unmount?.());
  container.remove();
  useGatewayStore.setState({ cloudMode: false, cloudBootstrap: null });
  vi.clearAllMocks();
});

describe('Cloud mode mobile & device connection UX', () => {
  it('renders Cloud account sign-in guidance in DevicePairingWizard without calling self-hosted pairing or tunnel APIs', async () => {
    mocks.fetchManagedDevices.mockResolvedValue([
      {
        id: 'ios-1',
        displayName: 'Alice iPhone',
        kind: 'mobile',
        platform: 'ios',
        createdAt: 100,
        access: null,
        principal: { createdAt: 100 },
        endpoints: [
          {
            principalId: 'ios-1',
            endpointId: 'ios:ios-1:1',
            connectionId: 'c1',
            displayName: 'Alice iPhone',
            kind: 'mobile',
            platform: 'ios',
            appVersion: '1.0.0',
            availability: 'foreground',
            lifecycle: 'online',
            lastHeartbeatAt: Date.now(),
            tools: [],
          },
        ],
      },
    ]);

    const root = createRoot(container);
    unmount = () => root.unmount();

    await act(async () => {
      root.render(
        <MemoryRouter>
          <SWRConfig value={{ provider: () => new Map(), shouldRetryOnError: false }}>
            <DevicePairingWizard open onOpenChange={() => {}} targetKind="mobile" />
          </SWRConfig>
        </MemoryRouter>,
      );
      await Promise.resolve();
      await Promise.resolve();
    });

    await vi.waitFor(() => {
      expect(document.body.textContent).toContain('在手机上连接 XOPC Cloud');
      expect(document.body.textContent).toContain('alice@example.com');
      expect(document.body.textContent).toContain('Alice iPhone');
    });

    expect(document.body.textContent).not.toContain('智能连接');
    expect(document.body.textContent).not.toContain('本地直连');
    expect(document.body.textContent).not.toContain('Tailscale');
    expect(mocks.fetchDevicePairingReadiness).not.toHaveBeenCalled();
    expect(mocks.createDevicePairingSetup).not.toHaveBeenCalled();
    expect(mocks.fetchTunnelStatus).not.toHaveBeenCalled();
    expect(mocks.startP2pLink).not.toHaveBeenCalled();
  });

  it('uses Cloud-appropriate connect copy in ExecutionDevicePicker and opens Cloud connect dialog', async () => {
    const root = createRoot(container);
    unmount = () => root.unmount();

    await act(async () => {
      root.render(
        <MemoryRouter>
          <SWRConfig value={{ provider: () => new Map(), shouldRetryOnError: false }}>
            <ExecutionDevicePicker
              conversationId="11111111-2222-4333-8444-555555555555"
              disabled={false}
            />
          </SWRConfig>
        </MemoryRouter>,
      );
      await Promise.resolve();
      await Promise.resolve();
    });

    await vi.waitFor(() => {
      expect(container.textContent).toContain('连接手机或本机伴侣');
    });
    expect(container.textContent).not.toContain('配对手机或 Chrome');

    const connectBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('连接手机或本机伴侣'),
    );
    expect(connectBtn).toBeDefined();

    await act(async () => {
      connectBtn?.click();
      await Promise.resolve();
    });

    await vi.waitFor(() => {
      expect(document.body.textContent).toContain('连接手机或其他设备');
      expect(document.body.textContent).toContain('无需配置局域网直连');
    });
    expect(mocks.fetchDevicePairingReadiness).not.toHaveBeenCalled();
    expect(mocks.fetchTunnelStatus).not.toHaveBeenCalled();
  });

  it('renders DevicePairingWizard safely outside a Router in Cloud mode and updates @mention companion description', async () => {
    const root = createRoot(container);
    unmount = () => root.unmount();

    await act(async () => {
      root.render(
        <SWRConfig value={{ provider: () => new Map(), shouldRetryOnError: false }}>
          <DevicePairingWizard open onOpenChange={() => {}} />
        </SWRConfig>,
      );
      await Promise.resolve();
      await Promise.resolve();
    });

    await vi.waitFor(() => {
      expect(document.body.textContent).toContain('连接手机或其他设备');
    });

    const endpointProvider = atMentionProviders.find((p) => p.kind === 'endpoint')!;
    const results = await endpointProvider.search('手机', {
      conversationId: 'conv-1',
      language: 'zh',
      selectedContextKeys: new Set(),
      recentPaths: new Set(),
    });
    expect(results).toEqual([
      expect.objectContaining({
        id: 'endpoint:pair-companion',
        action: 'pair_device',
        description: expect.stringContaining('XOPC Cloud'),
      }),
    ]);
  });
});
