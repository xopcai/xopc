// @vitest-environment jsdom

import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { SWRConfig } from 'swr';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { fetchExposureStatus, type ExposureStatusResponse, type P2pLinkStatusResponse } from '../remote-access-api';
import { fetchTunnelStatus } from '@/features/remote-access/tunnel-api';
import { RemoteAccessGuideTab } from '../remote-access-guide-tab';
import { parseRemoteAccessTab, toPrimaryRemoteAccessTab } from '../remote-access-tabs';
import { useLocaleStore } from '@/stores/locale-store';

vi.mock('@/stores/gateway-store', () => ({
  useGatewayStore: Object.assign(
    (selector: (state: { conversationId: string }) => unknown) => selector({ conversationId: 'token' }),
    { subscribe: vi.fn(() => () => {}) },
  ),
}));

vi.mock('@/features/remote-access/remote-access-api', async (importOriginal) => ({
  ...await importOriginal<typeof import('../remote-access-api')>(),
  fetchExposureStatus: vi.fn(),
}));

vi.mock('@/features/remote-access/tunnel-api', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/features/remote-access/tunnel-api')>(),
  fetchTunnelStatus: vi.fn(),
}));

vi.mock('@/features/gateway/gateway-config-swr', () => ({
  useGatewayConfigSwr: () => ({ data: { payload: { config: {} } } }),
}));

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

function makeP2pStatus(state: P2pLinkStatusResponse['state']): P2pLinkStatusResponse {
  return {
    enabled: state !== 'stopped',
    state,
    endpointId: state === 'running' ? 'ab'.repeat(32) : null,
    relayUrls: ['https://relay.xopc.ai/'],
    discoveryUrl: 'https://discovery.xopc.ai/pkarr',
    disableRelays: false,
    pid: state === 'running' ? 123 : null,
    startedAt: null,
    lastError: null,
    allowedPeerCount: 2,
    activePeers: [],
    binaryAvailable: true,
    config: {
      autoStart: true,
      relayUrls: ['https://relay.xopc.ai/'],
      discoveryUrl: 'https://discovery.xopc.ai/pkarr',
      disableRelays: false,
    },
  };
}

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  useLocaleStore.setState({ language: 'zh' });
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.clearAllMocks();
});

describe('RemoteAccessGuideTab & tabs IA', () => {
  it('maps secondary deep-link tabs cleanly onto the consolidated "more" primary tab', () => {
    expect(toPrimaryRemoteAccessTab(parseRemoteAccessTab('tailscale'))).toBe('more');
    expect(toPrimaryRemoteAccessTab(parseRemoteAccessTab('lan'))).toBe('more');
    expect(toPrimaryRemoteAccessTab(parseRemoteAccessTab('reverse-proxy'))).toBe('more');
    expect(toPrimaryRemoteAccessTab(parseRemoteAccessTab('ssh'))).toBe('more');
    expect(toPrimaryRemoteAccessTab(parseRemoteAccessTab('p2p-link'))).toBe('p2p-link');
    expect(toPrimaryRemoteAccessTab(parseRemoteAccessTab('public'))).toBe('public');
    expect(toPrimaryRemoteAccessTab(parseRemoteAccessTab(null))).toBe('guide');
  });

  it('shows dual-channel quick connect hero and triggers dual-channel pairing when channels are off', async () => {
    const exposure: ExposureStatusResponse = {
      bindMode: 'loopback',
      tailscale: { mode: 'off', active: false, hostname: null, resetOnExit: false },
      tunnel: { enabled: false, state: 'disconnected' },
      p2pLink: makeP2pStatus('stopped'),
      conflicts: [],
    };
    vi.mocked(fetchExposureStatus).mockResolvedValue(exposure);
    vi.mocked(fetchTunnelStatus).mockResolvedValue({ enabled: false, state: 'disconnected' } as never);

    const onStartDual = vi.fn();
    await act(async () => {
      root.render(
        <MemoryRouter>
          <SWRConfig value={{ provider: () => new Map(), shouldRetryOnError: false }}>
            <RemoteAccessGuideTab onOpenTab={() => {}} onStartDualChannelPairing={onStartDual} />
          </SWRConfig>
        </MemoryRouter>,
      );
    });
    await act(async () => {
      await Promise.resolve();
    });

    expect(container.textContent).toContain('智能连接');
    expect(container.textContent).toContain('反向代理');
    expect(container.textContent).toContain('SSH 隧道');
    const cta = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('一键开启并扫码'),
    );
    expect(cta).toBeDefined();
    await act(async () => {
      cta!.click();
    });
    expect(onStartDual).toHaveBeenCalledTimes(1);
  });

  it('shows ready dual-channel CTA when both XOPC Link and Public Tunnel are active', async () => {
    const exposure: ExposureStatusResponse = {
      bindMode: 'loopback',
      tailscale: { mode: 'off', active: false, hostname: null, resetOnExit: false },
      tunnel: { enabled: true, state: 'connected' },
      p2pLink: makeP2pStatus('running'),
      conflicts: [],
    };
    vi.mocked(fetchExposureStatus).mockResolvedValue(exposure);
    vi.mocked(fetchTunnelStatus).mockResolvedValue({
      enabled: true,
      state: 'connected',
      publicUrl: 'https://demo.frp.xopc.ai',
    } as never);

    await act(async () => {
      root.render(
        <MemoryRouter>
          <SWRConfig value={{ provider: () => new Map(), shouldRetryOnError: false }}>
            <RemoteAccessGuideTab onOpenTab={() => {}} />
          </SWRConfig>
        </MemoryRouter>,
      );
    });
    await act(async () => {
      await Promise.resolve();
    });

    expect(container.textContent).toContain('扫码连接手机');
    expect(container.textContent).toContain('Wi-Fi 与移动网络均已就绪');
    expect(container.textContent).toContain('https://demo.frp.xopc.ai');
  });
});
