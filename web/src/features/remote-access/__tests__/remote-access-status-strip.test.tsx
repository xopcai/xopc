// @vitest-environment jsdom

import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { SWRConfig } from 'swr';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { useLocaleStore } from '@/stores/locale-store';
import type { ExposureStatusResponse, P2pLinkStatusResponse } from '../remote-access-api';
import { fetchExposureStatus } from '../remote-access-api';
import { fetchTunnelStatus } from '@/features/tunnel/tunnel-api';
import { RemoteAccessStatusStrip } from '../remote-access-status-strip';

vi.mock('@/stores/gateway-store', () => ({
  useGatewayStore: (selector: (state: { conversationId: string }) => unknown) => selector({ conversationId: 'token' }),
}));

vi.mock('@/features/remote-access/remote-access-api', async (importOriginal) => ({
  ...await importOriginal<typeof import('../remote-access-api')>(),
  fetchExposureStatus: vi.fn(),
}));

vi.mock('@/features/tunnel/tunnel-api', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/features/tunnel/tunnel-api')>(),
  fetchTunnelStatus: vi.fn(),
}));

vi.mock('@/features/gateway/gateway-config-swr', () => ({
  useGatewayConfigSwr: () => ({ data: { payload: { config: {} } } }),
}));

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  useLocaleStore.setState({ language: 'en' });
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.clearAllMocks();
});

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
    lastError: state === 'error' ? 'daemon crashed' : null,
    allowedPeerCount: 0,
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

it('renders error state, updates live via p2p-link-status window event, and uses responsive 3-column grid without truncating labels', async () => {
  const initialExposure: ExposureStatusResponse = {
    bindMode: 'loopback',
    tailscale: { mode: 'off', active: false, hostname: null, resetOnExit: false },
    tunnel: { enabled: false, state: 'stopped' },
    p2pLink: makeP2pStatus('error'),
    conflicts: [],
  };
  vi.mocked(fetchExposureStatus).mockResolvedValue(initialExposure);
  vi.mocked(fetchTunnelStatus).mockResolvedValue({ enabled: false, state: 'stopped' } as never);

  await act(async () => {
    root.render(
      <SWRConfig value={{ provider: () => new Map(), shouldRetryOnError: false }}>
        <RemoteAccessStatusStrip onOpenTab={() => {}} />
      </SWRConfig>,
    );
  });
  await act(async () => {
    await Promise.resolve();
  });

  const grid = container.querySelector('.lg\\:grid-cols-3');
  expect(grid).not.toBeNull();
  const cards = Array.from(container.querySelectorAll('button'));
  const p2pCard = cards.find((b) => b.textContent?.includes('Built-in Direct'));
  const tailscaleCard = cards.find((b) => b.textContent?.includes('Tailscale Serve'));
  expect(p2pCard?.textContent).toContain('Recommended');
  expect(p2pCard?.textContent).toContain('Error');
  expect(tailscaleCard?.textContent).not.toContain('Recommended');

  // Realtime p2p-link-status event flips the card to Active immediately.
  await act(async () => {
    window.dispatchEvent(new CustomEvent('p2p-link-status', { detail: makeP2pStatus('running') }));
    await Promise.resolve();
  });
  expect(p2pCard?.textContent).toContain('Active');
});
