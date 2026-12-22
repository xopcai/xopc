// @vitest-environment jsdom

import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { selectWelcomeIdeas, type WelcomeIdeaItem } from '@/features/chat/welcome/welcome-ideas';
import { WelcomeIdeasList } from '@/features/chat/welcome/welcome-ideas-list';
import { useGatewayStore } from '@/stores/gateway-store';

describe('WelcomeIdeasList', () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;

  beforeEach(() => {
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    localStorage.clear();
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

  it('renders pick_workspace idea first and triggers onSelect with pick_workspace mode', () => {
    const items = selectWelcomeIdeas({ language: 'zh', surface: 'chat', canPickWorkspace: true });
    const onSelect = vi.fn<(item: WelcomeIdeaItem) => void>();
    const onDismiss = vi.fn<(item: WelcomeIdeaItem) => void>();

    act(() => {
      root.render(
        <WelcomeIdeasList
          items={items}
          language="zh"
          onSelect={onSelect}
          onDismiss={onDismiss}
        />,
      );
    });

    const pickRow = container.querySelector('[data-welcome-idea-id="context:pick-workspace"]');
    expect(pickRow).not.toBeNull();
    act(() => pickRow!.querySelectorAll('button')[0].click());
    expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({
      id: 'context:pick-workspace',
      submitMode: 'pick_workspace',
    }));
  });
});
