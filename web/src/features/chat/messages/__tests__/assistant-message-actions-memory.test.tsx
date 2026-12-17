// @vitest-environment jsdom

import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { MeasuringChatTail } from '@/features/chat/messages/measuring-chat-tail';
import { MessageBubble } from '@/features/chat/messages/message-bubble';
import { useLocaleStore } from '@/stores/locale-store';

const mockFetchJson = vi.fn();

vi.mock('@/lib/fetch', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/fetch')>();
  return {
    ...actual,
    fetchJson: (...args: unknown[]) => mockFetchJson(...args),
  };
});

describe('AssistantMessageActions hover visibility and memory menu entry', () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;

  beforeEach(() => {
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean })
      .IS_REACT_ACT_ENVIRONMENT = true;
    useLocaleStore.setState({ language: 'zh' });
    mockFetchJson.mockReset();
    mockFetchJson.mockResolvedValue({
      resolvedItems: [
        {
          objectType: 'assertion',
          objectId: 'mem-1',
          included: true,
          content: 'Prefers concise answers',
          sourceLabel: 'User profile',
          origin: 'told_by_user',
        },
        {
          objectType: 'assertion',
          objectId: 'mem-2',
          included: true,
          content: 'Uses macOS',
          sourceLabel: 'User profile',
          origin: 'observed',
        },
      ],
    });
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  });

  it.each([true, false])('only delays hidden controls during initial measurement (hover %s)', (hover) => {
    vi.stubGlobal('matchMedia', () => ({
      matches: hover, addEventListener: vi.fn(), removeEventListener: vi.fn(),
    }));
    const render = (measuring: boolean) => act(() => root.render(
      <MemoryRouter>
        <MeasuringChatTail value={measuring}>
          <MessageBubble message={{ role: 'assistant', content: [{ type: 'text', text: 'Completed answer' }] }}
            isStreaming={false} progress={null} responseFeedbackEnabled={false} />
        </MeasuringChatTail>
      </MemoryRouter>,
    ));
    render(true);
    expect(container.textContent).toContain('Completed answer');
    expect(Boolean(container.querySelector('[data-assistant-message-actions]'))).toBe(!hover);
    render(false);
    expect(container.querySelector('[data-assistant-message-actions]')).not.toBeNull();
  });

  it('keeps the action bar hover-only and puts referenced memories inside the more-actions menu', async () => {
    act(() => {
      root.render(
        <MemoryRouter>
          <MessageBubble
            message={{
              role: 'assistant',
              content: [{ type: 'text', text: 'Completed answer' }],
              turnId: 'turn-memory-1',
            }}
            isStreaming={false}
            progress={null}
            responseFeedbackEnabled={false}
          />
        </MemoryRouter>,
      );
    });

    const actionsBar = container.querySelector<HTMLDivElement>('[data-assistant-message-actions]');
    expect(actionsBar).not.toBeNull();
    expect(actionsBar?.className).toContain('opacity-0');
    expect(actionsBar?.className).toContain('group-hover/msg:opacity-100');
    expect(actionsBar?.className).not.toContain(' opacity-100');
    expect(actionsBar?.textContent).not.toContain('条记忆');
    expect(mockFetchJson).not.toHaveBeenCalled();

    const moreButton = container.querySelector<HTMLButtonElement>('button[aria-label="更多操作"]');
    expect(moreButton).not.toBeNull();

    await act(async () => {
      moreButton?.click();
      await Promise.resolve();
    });

    expect(mockFetchJson).toHaveBeenCalledTimes(1);
    expect(actionsBar?.textContent).not.toContain('条记忆');

    const memoryMenuButton = Array.from(document.body.querySelectorAll<HTMLButtonElement>('button'))
      .find((button) => button.textContent?.includes('参考了 2 条记忆'));
    expect(memoryMenuButton).toBeDefined();

    await act(async () => {
      memoryMenuButton?.click();
      await Promise.resolve();
    });

    expect(document.body.textContent).toContain('Prefers concise answers');
    expect(document.body.textContent).toContain('Uses macOS');

    // After closing the popover (clicking the menu item closes it via Popover.Close),
    // the action bar returns to hover-only instead of staying permanently visible.
    expect(actionsBar?.className).toContain('opacity-0');
    expect(actionsBar?.className).not.toMatch(/(^|\s)opacity-100(\s|$)/);
  });

  it('does not invoke DOMParser synchronously on mount before copy is clicked', () => {
    const parseSpy = vi.spyOn(DOMParser.prototype, 'parseFromString');
    act(() => {
      root.render(
        <MemoryRouter>
          <MessageBubble
            message={{
              role: 'assistant',
              content: [{ type: 'text', text: '## Heading\n\nSome **bold** historical answer' }],
            }}
            isStreaming={false}
            progress={null}
            responseFeedbackEnabled={false}
          />
        </MemoryRouter>,
      );
    });
    expect(parseSpy).not.toHaveBeenCalled();
    parseSpy.mockRestore();
  });
});
