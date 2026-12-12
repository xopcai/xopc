// @vitest-environment jsdom

import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { SWRConfig } from 'swr';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const fetchJsonMock = vi.hoisted(() => vi.fn());

vi.mock('@/lib/fetch', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/fetch')>();
  return {
    ...actual,
    fetchJson: fetchJsonMock,
  };
});

import { selectWelcomeIdeas, type WelcomeIdeaItem } from '@/features/chat/welcome/welcome-ideas';
import { WelcomeIdeasList } from '@/features/chat/welcome/welcome-ideas-list';
import { HomeStarterCapsules } from '@/features/disclosure/home-starter-capsules';
import { useGatewayStore } from '@/stores/gateway-store';

describe('WelcomeIdeasList and HomeStarterCapsules', () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;

  beforeEach(() => {
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    localStorage.clear();
    fetchJsonMock.mockReset();
    useGatewayStore.setState({ conversationId: undefined });
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it('renders rows, invokes onSelect, and stops propagation on dismiss', () => {
    const items = selectWelcomeIdeas({ language: 'en', surface: 'chat' });
    const onSelect = vi.fn<(item: WelcomeIdeaItem) => void>();
    const onDismiss = vi.fn<(item: WelcomeIdeaItem) => void>();

    act(() => {
      root.render(
        <WelcomeIdeasList
          items={items}
          language="en"
          onSelect={onSelect}
          onDismiss={onDismiss}
        />,
      );
    });

    const rows = container.querySelectorAll('[data-welcome-idea-id]');
    expect(rows).toHaveLength(3);

    const firstMainButton = rows[0].querySelectorAll('button')[0];
    act(() => firstMainButton.click());
    expect(onSelect).toHaveBeenCalledWith(items[0]);
    expect(onDismiss).not.toHaveBeenCalled();

    const firstDismissButton = rows[0].querySelectorAll('button')[1];
    act(() => firstDismissButton.click());
    expect(onDismiss).toHaveBeenCalledWith(items[0]);
    expect(onSelect).toHaveBeenCalledTimes(1);
  });

  it('unifies HomeStarterCapsules with real readiness, direct setup page navigation, and non-jumping dismissal', async () => {
    useGatewayStore.setState({ conversationId: 'session-1' });
    fetchJsonMock.mockResolvedValue({
      ok: true,
      payload: {
        hasWebSearch: true,
        hasConnectedTools: true,
        hasChannels: true,
        hasVoice: false,
        hasBrowser: false,
        hasComputer: false,
        hasCustomSkills: false,
        hasAutomations: false,
        hasNotes: false,
        hasLocalApps: false,
        hasProjects: false,
        agentCount: 1,
      },
    });

    const onSelect = vi.fn();
    const onStartConversation = vi.fn();
    const onNavigate = vi.fn();

    await act(async () => {
      root.render(
        <SWRConfig value={{ provider: () => new Map() }}>
          <HomeStarterCapsules
            language="zh"
            onSelect={onSelect}
            onStartConversation={onStartConversation}
            onNavigate={onNavigate}
          />
        </SWRConfig>,
      );
      await Promise.resolve();
    });

    expect(container.querySelector('[data-home-starter-capsules]')).not.toBeNull();
    const rows = () => container.querySelectorAll('[data-welcome-idea-id]');
    expect(rows()).toHaveLength(3);
    expect(container.querySelector('[data-welcome-idea-id="setup:web-search"]')).toBeNull();
    expect(rows()[2].getAttribute('data-welcome-idea-id')).toBe('setup:discover-skills');

    // First row is a capability idea -> prefills composer via onSelect.
    act(() => rows()[0].querySelectorAll('button')[0].click());
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onStartConversation).not.toHaveBeenCalled();
    expect(onNavigate).not.toHaveBeenCalled();

    // Third row is a setup idea -> navigates directly to the dedicated configuration page.
    act(() => rows()[2].querySelectorAll('button')[0].click());
    expect(onNavigate).toHaveBeenCalledTimes(1);
    expect(onNavigate).toHaveBeenCalledWith('/capabilities/skills');
    expect(onStartConversation).not.toHaveBeenCalled();

    // Dismissing shrinks 3 -> 2 without replacing under the cursor and persists across remount.
    const dismissedId = rows()[0].getAttribute('data-welcome-idea-id');
    act(() => rows()[0].querySelectorAll('button')[1].click());
    expect(rows()).toHaveLength(2);
    expect(container.querySelector(`[data-welcome-idea-id="${dismissedId}"]`)).toBeNull();

    await act(async () => {
      root.unmount();
      root = createRoot(container);
      root.render(
        <SWRConfig value={{ provider: () => new Map() }}>
          <HomeStarterCapsules
            language="zh"
            onSelect={onSelect}
            onStartConversation={onStartConversation}
            onNavigate={onNavigate}
          />
        </SWRConfig>,
      );
      await Promise.resolve();
    });
    expect(container.querySelector(`[data-welcome-idea-id="${dismissedId}"]`)).toBeNull();
  });
});
