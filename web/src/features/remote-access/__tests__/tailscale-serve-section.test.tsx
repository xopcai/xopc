// @vitest-environment jsdom

import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { useLocaleStore } from '@/stores/locale-store';

const fixture = vi.hoisted((): {
  data: unknown;
  error: unknown;
  mutate: ReturnType<typeof vi.fn>;
  start: ReturnType<typeof vi.fn>;
  readiness: unknown;
} => ({
  data: undefined,
  error: undefined,
  mutate: vi.fn(),
  start: vi.fn(),
  readiness: undefined,
}));
vi.mock('swr', () => ({
  default: (key: string) => key === 'device-pairing-readiness'
    ? { data: fixture.readiness }
    : { ...fixture, isLoading: false, isValidating: false },
}));
vi.mock('@/stores/gateway-store', () => ({
  useGatewayStore: (selector: (state: { conversationId: string }) => unknown) => selector({ conversationId: 'token' }),
}));
vi.mock('@/features/remote-access/remote-access-api', async (importOriginal) => ({
  ...await importOriginal<typeof import('../remote-access-api')>(),
  fetchExposureStatus: vi.fn(),
  startTailscaleExposure: fixture.start,
  stopTailscaleExposure: vi.fn(),
}));

import { TailscaleServeSection } from '../tailscale-serve-section';
import { TailscaleServeSetupRequiredError } from '../remote-access-api';

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  useLocaleStore.setState({ language: 'en' });
  fixture.data = { tailscale: { cliAvailable: true, connectionState: 'connected', active: false } };
  fixture.error = undefined;
  fixture.readiness = undefined;
  vi.clearAllMocks();
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});
const render = async () => act(async () => root.render(<TailscaleServeSection embedded />));
const button = (label: string) => [...container.querySelectorAll('button')].find((el) => el.textContent?.includes(label))!;

it('offers re-detection without requiring existing users to reinstall', async () => {
  fixture.data = { tailscale: { cliAvailable: false, connectionState: 'missing' } };
  await render();
  expect(container.textContent).toContain('No reinstall needed');
  expect(button('Enable Serve').disabled).toBe(true);
  await act(async () => button('Check again').click());
  expect(fixture.mutate).toHaveBeenCalledOnce();
});

it('guides Linux login before enabling Serve', async () => {
  fixture.data = { tailscale: { cliAvailable: true, connectionState: 'needs-login', platform: 'linux' } };
  await render();
  expect(container.querySelector('input')?.value).toBe('sudo tailscale up');
  expect(button('Enable Serve').disabled).toBe(true);
  expect(container.textContent).not.toContain('Download from');
});

it('enables Serve once connected and refreshes its status', async () => {
  await render();
  expect(button('Enable Serve').disabled).toBe(false);
  await act(async () => button('Enable Serve').click());
  expect(fixture.start).toHaveBeenCalledWith('serve');
  expect(fixture.mutate).toHaveBeenCalledOnce();
});

it('shows a usable HTTPS link only after Serve is active', async () => {
  fixture.data = { tailscale: { cliAvailable: true, connectionState: 'connected', active: false, hostname: 'gateway.example.ts.net' } };
  await render();
  expect(container.querySelector('a[href="https://gateway.example.ts.net/"]')).toBeNull();
  fixture.data = { tailscale: { cliAvailable: true, connectionState: 'connected', active: true, hostname: 'gateway.example.ts.net' } };
  await render();
  expect(container.querySelector('a[href="https://gateway.example.ts.net/"]')).not.toBeNull();
  expect(container.textContent).toContain('join the same network');
});

it('offers phone and Chrome pairing only when the active Serve address is ready for pairing', async () => {
  const renderGuide = () => act(async () => root.render(<MemoryRouter><TailscaleServeSection embedded showConnectionGuide /></MemoryRouter>));
  const phone = () => container.querySelector('a[href="/settings/devices?startDevicePairing=mobile"]');
  const browser = () => container.querySelector('a[href="/settings/devices?startDevicePairing=browser"]');
  fixture.data = { tailscale: { active: true, hostname: 'gateway.example.ts.net' } };
  fixture.readiness = { ready: true, routes: [{ url: 'https://other.example.com' }] };
  await renderGuide();
  expect(container.querySelector('a[href="https://gateway.example.ts.net/"]')).not.toBeNull();
  expect(phone()).toBeNull();
  expect(browser()).toBeNull();

  fixture.readiness = { ready: true, routes: [{ url: 'https://gateway.example.ts.net' }] };
  await renderGuide();
  expect(phone()?.textContent).toContain('Pair your phone');
  expect(browser()?.textContent).toContain('Connect Chrome extension');

  fixture.data = { tailscale: { active: false, hostname: 'gateway.example.ts.net' } };
  await renderGuide();
  expect(phone()).toBeNull();
});

it('provides recovery when status cannot be loaded', async () => {
  fixture.error = new Error('offline');
  await render();
  expect(container.textContent).toContain('Could not load status');
  expect(button('Enable Serve').disabled).toBe(true);
  expect(button('Check again').disabled).toBe(false);
});

it('keeps an enable failure recoverable with setup guidance and retry', async () => {
  fixture.start.mockRejectedValueOnce(new Error('HTTPS authorization required'));
  await render();
  await act(async () => button('Enable Serve').click());
  expect(container.querySelector('[role="alert"]')?.textContent).toContain('HTTPS authorization required');
  expect(container.textContent).toContain('finish setup in the admin console');
  expect(button('Enable Serve').disabled).toBe(false);
  expect(button('Check again').disabled).toBe(false);
});

it('offers the official authorization link when the network needs Serve setup', async () => {
  const setupUrl = 'https://login.tailscale.com/f/serve?node=test-node';
  fixture.start.mockRejectedValueOnce(new TailscaleServeSetupRequiredError(setupUrl));
  await render();
  await act(async () => button('Enable Serve').click());
  expect(container.querySelector('[role="alert"]')?.textContent).toContain('Serve is not enabled');
  expect(container.querySelector(`a[href="${setupUrl}"]`)).not.toBeNull();
});

it('renders Tailscale Serve title without a Recommended label in standalone mode', async () => {
  await act(async () => root.render(<TailscaleServeSection />));
  expect(container.textContent).toContain('Tailscale Serve');
  expect(container.textContent?.toLowerCase()).not.toContain('recommended');
});
