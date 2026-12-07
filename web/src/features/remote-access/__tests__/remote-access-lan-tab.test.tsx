// @vitest-environment jsdom

import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { SWRConfig } from 'swr';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { useLocaleStore } from '@/stores/locale-store';

import { RemoteAccessLanTab } from '../remote-access-lan-tab';

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  useLocaleStore.setState({ language: 'en' });
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

async function renderWithListener(response: Response) {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response));
  await act(async () => root.render(
    <SWRConfig value={{ provider: () => new Map(), shouldRetryOnError: false }}>
      <MemoryRouter><RemoteAccessLanTab /></MemoryRouter>
    </SWRConfig>,
  ));
}

it('opens the listener editor when LAN mode is saved and the process still listens on loopback', async () => {
  await renderWithListener(Response.json({
    payload: { listener: { port: 18790, localOnly: true, configuredForLan: true, lanCandidates: [] } },
  }));
  expect(container.textContent).toContain('Gateway restart needed');
  expect(container.querySelector('a')?.getAttribute('href')).toBe('/settings/gateway?tab=network&edit=listener');
  expect(container.textContent).not.toContain('Scan to open the web console');
});

it('distinguishes a gateway without address detection from a connection failure', async () => {
  await renderWithListener(new Response(null, { status: 404 }));
  expect(container.textContent).toContain('Address detection unavailable on this gateway');
  expect(container.textContent).not.toContain('Could not read the gateway status');
});

it('shows browser access and a separate app pairing entry for a running LAN listener', async () => {
  const address = 'http://192.168.1.46:18790';
  await renderWithListener(Response.json({
    payload: { listener: {
      port: 18790,
      localOnly: false,
      configuredForLan: true,
      lanCandidates: [{ url: address, address: '192.168.1.46', interfaceName: 'en0' }],
    } },
  }));
  expect(container.textContent).toContain('Listening on the local network');
  expect(container.querySelector(`a[href="${address}"]`)).not.toBeNull();
  expect(container.querySelector('a[href="/settings/devices?startDevicePairing=mobile"]')).not.toBeNull();
  const qrButton = [...container.querySelectorAll('button')].find((button) => button.textContent?.includes('Scan to open the web console'))!;
  expect(container.querySelector('img')).toBeNull();
  await act(async () => qrButton.click());
  await vi.waitFor(() => expect(container.querySelector('img')?.src).toMatch(/^data:image\/svg\+xml/));
  expect(qrButton.getAttribute('aria-expanded')).toBe('true');
});
