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
  start: ReturnType<typeof vi.fn>;
  stop: ReturnType<typeof vi.fn>;
} => ({
  data: undefined,
  error: undefined,
  mutate: vi.fn(),
  start: vi.fn(),
  stop: vi.fn(),
}));

vi.mock('swr', () => ({
  default: () => ({ ...fixture, isLoading: false, isValidating: false }),
}));
vi.mock('@/stores/gateway-store', () => ({
  useGatewayStore: (selector: (state: { conversationId: string }) => unknown) => selector({ conversationId: 'token' }),
}));
vi.mock('@/features/remote-access/remote-access-api', async (importOriginal) => ({
  ...await importOriginal<typeof import('../remote-access-api')>(),
  fetchP2pLinkStatus: vi.fn(),
  startP2pLink: fixture.start,
  stopP2pLink: fixture.stop,
  triggerP2pLinkNetworkRefresh: vi.fn(),
}));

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
  fixture.start.mockReset();
  fixture.stop.mockReset();
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

it('renders running P2P status, endpointId, and live peer path badges', () => {
  fixture.data = {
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
      },
      {
        remote_endpoint_id: 'ef'.repeat(32),
        selected_kind: 'relay',
        selected_remote_addr: 'Relay(https://relay.xopc.ai/)',
        rtt_ms: 48,
        paths: [],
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

  act(() => {
    root.render(
      <MemoryRouter>
        <P2pLinkSection showConnectionGuide />
      </MemoryRouter>,
    );
  });

  const text = container.textContent ?? '';
  expect(text).toContain('XOPC Link active');
  expect(text).toContain('2 authorized');
  expect(text).toContain('https://relay.xopc.ai/');
  expect(text).toContain('LAN Direct');
  expect(text).toContain('2 ms');
  expect(text).toContain('Encrypted Relay');
  expect(text).toContain('48 ms');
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
