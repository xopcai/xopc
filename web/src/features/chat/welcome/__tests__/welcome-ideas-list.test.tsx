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

  it('renders custom recording-note ideas with skills, tasks, and question icons', () => {
    const items: WelcomeIdeaItem[] = [
      {
        id: 'note-recording:organize',
        category: 'context',
        icon: 'skills',
        title: '整理成笔记并写入正文',
        prompt: '整理成笔记并写入正文',
        submitMode: 'prefill',
      },
      {
        id: 'note-recording:takeaways',
        category: 'context',
        icon: 'tasks',
        title: '提炼关键结论与待办',
        prompt: '提炼关键结论与待办',
        submitMode: 'prefill',
      },
      {
        id: 'note-recording:open-questions',
        category: 'context',
        icon: 'question',
        title: '有哪些没想清楚的地方？',
        prompt: '有哪些没想清楚的地方？',
        submitMode: 'prefill',
      },
    ];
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

    const rows = container.querySelectorAll('[data-welcome-idea-id]');
    expect(rows).toHaveLength(3);
    expect(container.textContent).toContain('整理成笔记并写入正文');
    expect(container.textContent).toContain('提炼关键结论与待办');
    expect(container.textContent).toContain('有哪些没想清楚的地方？');
    act(() => rows[1].querySelectorAll('button')[0].click());
    expect(onSelect).toHaveBeenCalledWith(items[1]);
  });
});
