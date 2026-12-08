// @vitest-environment jsdom

import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { useLocaleStore } from '@/stores/locale-store';
import type { P2pLinkStatusResponse } from '../remote-access-api';

const fixture = vi.hoisted((): {
  data: P2pLinkStatusResponse | undefined;
  error: unknown;
  mutate: ReturnType<typeof vi.fn>;
  globalMutate: ReturnType<typeof vi.fn>;
  start: ReturnType<typeof vi.fn>;
  stop: ReturnType<typeof vi.fn>;
  reprobe: ReturnType<typeof vi.fn>;
  revokePeer: ReturnType<typeof vi.fn>;
} => ({
  data: undefined,
  error: undefined,
  mutate: vi.fn(),
  globalMutate: vi.fn(),
  start: vi.fn(),
  stop: vi.fn(),
  reprobe: vi.fn(),
  revokePeer: vi.fn(),
}));

vi.mock('swr', () => ({
  default: () => ({ ...fixture, isLoading: false, isValidating: false }),
  useSWRConfig: () => ({ mutate: fixture.globalMutate }),
}));
vi.mock('@/stores/gateway-store', () => ({
  useGatewayStore: (selector: (state: { conversationId: string }) => unknown) => selector({ conversationId: 'token' }),
}));
vi.mock('@/features/remote-access/remote-access-api', async (importOriginal) => ({
  ...await importOriginal<typeof import('../remote-access-api')>(),
  fetchP2pLinkStatus: vi.fn(),
  startP2pLink: fixture.start,
  stopP2pLink: fixture.stop,
  triggerP2pLinkNetworkRefresh: fixture.reprobe,
  revokeP2pLinkPeer: fixture.revokePeer,
}));

import { DEVICE_PAIRING_READINESS_KEY } from '@/features/endpoint-tools/device-access-api';
import { P2pLinkSection } from '../p2p-link-section';

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  useLocaleStore.setState({ language: 'en' });
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  fixture.error = undefined;
  fixture.mutate.mockReset();
  fixture.globalMutate.mockReset();
  fixture.start.mockReset();
  fixture.stop.mockReset();
  fixture.reprobe.mockReset();
  fixture.revokePeer.mockReset();
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

it('renders running P2P status, Recommended badge, device metadata, peer path badges, and revokes a peer', async () => {
  const initialStatus: P2pLinkStatusResponse = {
    enabled: true,
    state: 'running',
    endpointId: 'ab'.repeat(32),
    relayUrls: ['https://relay.xopc.ai/'],
    discoveryUrl: 'https://discovery.xopc.ai/pkarr',
    disableRelays: false,
    pid: 12345,
    startedAt: new Date().toISOString(),
    lastError: null,
    allowedPeerCount: 2,
    activePeers: [
      {
        remote_endpoint_id: 'cd'.repeat(32),
        selected_kind: 'direct_lan',
        selected_remote_addr: 'Ip(192.168.1.46:50411)',
        rtt_ms: 2,
        paths: [],
        deviceId: 'dev-iphone',
        displayName: 'Alice iPhone',
        platform: 'ios',
      },
      {
        remote_endpoint_id: 'ef'.repeat(32),
        selected_kind: 'relay',
        selected_remote_addr: 'Relay(https://relay.xopc.ai/)',
        rtt_ms: 48,
        paths: [],
        deviceId: 'dev-android',
        displayName: 'Bob Pixel',
        platform: 'android',
      },
    ],
    binaryAvailable: true,
    config: {
      autoStart: true,
      relayUrls: ['https://relay.xopc.ai/'],
      discoveryUrl: 'https://discovery.xopc.ai/pkarr',
      disableRelays: false,
    },
  };
  fixture.data = initialStatus;
  fixture.revokePeer.mockResolvedValueOnce({
    ok: true,
    deviceId: 'dev-iphone',
    revoked: true,
    status: {
      ...initialStatus,
      allowedPeerCount: 1,
      activePeers: [initialStatus.activePeers[1]],
    },
  });

  act(() => {
    root.render(
      <MemoryRouter>
        <P2pLinkSection showConnectionGuide />
      </MemoryRouter>,
    );
  });

  const text = container.textContent ?? '';
  expect(text).toContain('Recommended');
  expect(text).toContain('XOPC Link active');
  expect(text).toContain('2 authorized');
  expect(text).toContain('https://relay.xopc.ai/');
  expect(text).toContain('Alice iPhone');
  expect(text).toContain('iOS');
  expect(text).toContain('LAN Direct');
  expect(text).toContain('2 ms');
  expect(text).toContain('Bob Pixel');
  expect(text).toContain('Android');
  expect(text).toContain('Encrypted Relay');
  expect(text).toContain('48 ms');

  // Clicking Revoke asks for inline confirmation, then calls revokeP2pLinkPeer.
  const revokeBtns = Array.from(container.querySelectorAll('button')).filter((b) =>
    b.textContent?.trim() === 'Revoke',
  );
  expect(revokeBtns.length).toBe(2);
  await act(async () => {
    revokeBtns[0].click();
    await Promise.resolve();
  });

  const confirmBtn = Array.from(container.querySelectorAll('button')).find((b) =>
    b.textContent?.trim() === 'Confirm revoke',
  );
  expect(confirmBtn).toBeDefined();
  await act(async () => {
    confirmBtn!.click();
    await Promise.resolve();
  });

  expect(fixture.revokePeer).toHaveBeenCalledWith('dev-iphone');
  expect(fixture.mutate).toHaveBeenCalledTimes(1);
  expect(fixture.globalMutate).toHaveBeenCalledWith('exposure-status');
});

it('shows binary missing warning and disables Enable when daemon is unavailable', () => {
  fixture.data = {
    enabled: false,
    state: 'stopped',
    endpointId: null,
    relayUrls: ['https://relay.xopc.ai/'],
    discoveryUrl: 'https://discovery.xopc.ai/pkarr',
    disableRelays: false,
    pid: null,
    startedAt: null,
    lastError: null,
    allowedPeerCount: 0,
    activePeers: [],
    binaryAvailable: false,
    config: {
      autoStart: false,
      relayUrls: ['https://relay.xopc.ai/'],
      discoveryUrl: 'https://discovery.xopc.ai/pkarr',
      disableRelays: false,
    },
  };

  act(() => {
    root.render(
      <MemoryRouter>
        <P2pLinkSection />
      </MemoryRouter>,
    );
  });

  const enableBtn = Array.from(container.querySelectorAll('button')).find((b) =>
    b.textContent?.includes('Enable Direct P2P'),
  );
  expect(enableBtn?.disabled).toBe(true);
  expect(container.textContent).toContain('xopc-link-daemon binary not found');
});

it('separates status refresh from network re-probe, invalidates global SWR keys on start/stop, and clears error on running event', async () => {
  const runningData: P2pLinkStatusResponse = {
    enabled: true,
    state: 'running',
    endpointId: 'ab'.repeat(32),
    relayUrls: ['https://relay.xopc.ai/'],
    discoveryUrl: 'https://discovery.xopc.ai/pkarr',
    disableRelays: false,
    pid: 99,
    startedAt: new Date().toISOString(),
    lastError: null,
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
  fixture.data = runningData;
  fixture.reprobe.mockRejectedValueOnce(new Error('Reprobe failed'));
  fixture.stop.mockResolvedValueOnce({ ...runningData, enabled: false, state: 'stopped', pid: null });

  act(() => {
    root.render(
      <MemoryRouter>
        <P2pLinkSection />
      </MemoryRouter>,
    );
  });

  // Clicking Refresh only mutates status without triggering network_changed().
  const refreshBtn = Array.from(container.querySelectorAll('button')).find((b) =>
    b.textContent?.trim() === 'Refresh',
  );
  expect(refreshBtn).toBeDefined();
  await act(async () => {
    refreshBtn!.click();
    await Promise.resolve();
  });
  expect(fixture.mutate).toHaveBeenCalledTimes(1);
  expect(fixture.reprobe).not.toHaveBeenCalled();

  // Clicking Re-probe network triggers reprobe and surfaces error on failure.
  const reprobeBtn = Array.from(container.querySelectorAll('button')).find((b) =>
    b.textContent?.includes('Re-probe network'),
  );
  expect(reprobeBtn).toBeDefined();
  await act(async () => {
    reprobeBtn!.click();
    await Promise.resolve();
  });
  expect(fixture.reprobe).toHaveBeenCalledTimes(1);
  expect(container.textContent).toContain('Reprobe failed');

  // Receiving a realtime 'running' event clears the local error banner.
  act(() => {
    window.dispatchEvent(new CustomEvent('p2p-link-status', { detail: runningData }));
  });
  expect(container.textContent).not.toContain('Reprobe failed');

  // Stopping invalidates exposure-status and device-pairing-readiness.
  const disableBtn = Array.from(container.querySelectorAll('button')).find((b) =>
    b.textContent?.includes('Disable'),
  );
  expect(disableBtn).toBeDefined();
  await act(async () => {
    disableBtn!.click();
    await Promise.resolve();
  });
  expect(fixture.globalMutate).toHaveBeenCalledWith('exposure-status');
  expect(fixture.globalMutate).toHaveBeenCalledWith(DEVICE_PAIRING_READINESS_KEY);
});
