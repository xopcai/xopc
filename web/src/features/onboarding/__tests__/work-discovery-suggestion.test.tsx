// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({
  fetch: vi.fn(),
  mark: vi.fn(async () => {}),
  dismiss: vi.fn(async () => {}),
  cloud: { ready: true, loading: false, pending: false },
}));

vi.mock('@/features/onboarding/use-needs-model-setup', () => ({
  useNeedsModelSetup: () => ({ ready: true, needsSetup: false, guideDismissed: false }),
}));
vi.mock('@/features/onboarding/cloud-onboarding', () => ({
  useCloudOnboarding: () => api.cloud,
}));
vi.mock('@/features/work-discovery/api', () => ({
  fetchWorkDiscoveryOnboarding: api.fetch,
  markWorkDiscoveryFirstChatCompleted: api.mark,
  dismissWorkDiscoveryOnboarding: api.dismiss,
}));
vi.mock('@/stores/gateway-store', () => ({
  useGatewayStore: (selector: (state: { conversationId: string }) => unknown) => selector({ conversationId: 'token' }),
}));
vi.mock('@/lib/electron-env', () => ({ isElectron: () => false }));

import { useLocaleStore } from '@/stores/locale-store';
import { WorkDiscoverySuggestion } from '../work-discovery-suggestion';

function LocationProbe() {
  return <output data-testid="route">{useLocation().pathname}</output>;
}

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

const renderSuggestion = async (props?: Partial<{ hasAssistantMessage: boolean; running: boolean }>) => {
  await act(async () => {
    root.render(
      <MemoryRouter initialEntries={['/chat']}>
        <WorkDiscoverySuggestion
          active
          conversationId="chat-1"
          hasAssistantMessage={props?.hasAssistantMessage ?? true}
          running={props?.running ?? false}
        />
        <LocationProbe />
      </MemoryRouter>,
    );
  });
};

const card = () => container.querySelector('[data-testid="work-discovery-suggestion"]');

describe('work discovery suggestion', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    api.cloud = { ready: true, loading: false, pending: false };
    api.fetch.mockResolvedValue({ enabled: true, state: { status: 'not_started' } });
    api.mark.mockResolvedValue(undefined);
    api.dismiss.mockResolvedValue(undefined);
    useLocaleStore.setState({ language: 'en' });
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
  });

  it('stays hidden until the first successful chat, then can be dismissed', async () => {
    await renderSuggestion();
    expect(card()).toBeNull();

    await act(async () => {
      window.dispatchEvent(new CustomEvent('run-completed', {
        detail: { conversationId: 'chat-1', status: 'error' },
      }));
    });
    expect(api.mark).not.toHaveBeenCalled();
    expect(card()).toBeNull();

    await act(async () => {
      window.dispatchEvent(new CustomEvent('run-completed', {
        detail: { conversationId: 'chat-1', status: 'success' },
      }));
    });
    expect(api.mark).toHaveBeenCalledOnce();
    expect(card()).not.toBeNull();
    expect(card()?.textContent).toContain('Connect your recent work');

    await act(async () => {
      const dismiss = [...container.querySelectorAll('button')].find((button) => button.textContent === 'Not now');
      dismiss?.click();
    });
    expect(api.dismiss).toHaveBeenCalledOnce();
    expect(card()).toBeNull();
  });

  it('shows the saved suggestion after reload and opens the existing flow', async () => {
    api.fetch.mockResolvedValue({
      enabled: true,
      state: { status: 'in_progress', firstChatCompletedAt: 20 },
    });
    await renderSuggestion();
    expect(card()).not.toBeNull();
    expect(api.mark).not.toHaveBeenCalled();

    await act(async () => {
      const accept = [...container.querySelectorAll('button')].find((button) => button.textContent === 'Connect recent work');
      accept?.click();
    });
    expect(container.querySelector('[data-testid="route"]')?.textContent).toBe('/onboarding/workspace');
  });

  it('does not return after work discovery is already finished', async () => {
    api.fetch.mockResolvedValue({ enabled: true, state: { status: 'completed', firstChatCompletedAt: 20 } });
    await renderSuggestion();
    await act(async () => {
      window.dispatchEvent(new CustomEvent('run-completed', {
        detail: { conversationId: 'chat-1', status: 'success' },
      }));
    });
    expect(api.mark).not.toHaveBeenCalled();
    expect(card()).toBeNull();
  });

  it('does not show the suggestion before this chat has an assistant reply', async () => {
    api.fetch.mockResolvedValue({
      enabled: true,
      state: { status: 'not_started', firstChatCompletedAt: 20 },
    });
    await renderSuggestion({ hasAssistantMessage: false });
    expect(card()).toBeNull();
  });

  it('still shows the suggestion if cloud onboarding status fails to load', async () => {
    api.cloud = { ready: false, loading: false, pending: false };
    api.fetch.mockResolvedValue({
      enabled: true,
      state: { status: 'not_started', firstChatCompletedAt: 20 },
    });
    await renderSuggestion();
    expect(card()).not.toBeNull();
  });

  it('waits while cloud onboarding status is still loading', async () => {
    api.cloud = { ready: false, loading: true, pending: false };
    api.fetch.mockResolvedValue({
      enabled: true,
      state: { status: 'not_started', firstChatCompletedAt: 20 },
    });
    await renderSuggestion();
    expect(card()).toBeNull();
  });
});
