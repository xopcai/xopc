// @vitest-environment jsdom

import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { MessageBubble } from '@/features/chat/messages/message-bubble';
import type { Message } from '@/features/chat/messages/messages.types';
import { useLocaleStore } from '@/stores/locale-store';

describe('MessageBubble user edit action', () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;
  const message: Message = {
    role: 'user',
    turnId: 'turn-1',
    content: [{ type: 'text', text: 'original' }],
  };

  beforeEach(() => {
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean })
      .IS_REACT_ACT_ENVIRONMENT = true;
    useLocaleStore.setState({ language: 'en' });
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it('passes the persisted message identity to the editor', () => {
    const onEditUserMessage = vi.fn();
    act(() => {
      root.render(
        <MemoryRouter>
          <MessageBubble
            message={message}
            messageIndex={2}
            isStreaming={false}
            progress={null}
            onEditUserMessage={onEditUserMessage}
          />
        </MemoryRouter>,
      );
    });

    act(() => container.querySelector<HTMLButtonElement>('button[aria-label="Edit in composer"]')?.click());
    expect(onEditUserMessage).toHaveBeenCalledWith(message, 2);
  });

  it('disables replacement for non-latest user rows', () => {
    act(() => {
      root.render(
        <MemoryRouter>
          <MessageBubble
            message={message}
            messageIndex={0}
            isStreaming={false}
            progress={null}
            userMessageCanEdit={false}
          />
        </MemoryRouter>,
      );
    });

    expect(container.querySelector<HTMLButtonElement>('button[aria-label="Edit in composer"]')?.disabled).toBe(true);
  });

  it('keeps user actions below the bubble and aligned with its right edge', () => {
    act(() => {
      root.render(
        <MemoryRouter>
          <MessageBubble
            message={message}
            messageIndex={0}
            isStreaming={false}
            progress={null}
          />
        </MemoryRouter>,
      );
    });

    const article = container.querySelector('article');
    const actions = container.querySelector('[data-user-message-actions]');
    expect(actions?.parentElement).toBe(article?.firstElementChild);
    expect(actions?.previousElementSibling?.classList.contains('chat-user-message')).toBe(true);
    expect(actions?.classList.contains('justify-end')).toBe(true);
    expect(actions?.classList.contains('mt-1')).toBe(true);
  });

  it('shows quiet delivery progress only after a slow-send threshold', () => {
    vi.useFakeTimers();
    try {
      act(() => {
        root.render(
          <MemoryRouter>
            <MessageBubble
              message={{ ...message, deliveryStatus: 'sending', clientSubmissionId: 'local-1' }}
              messageIndex={0}
              isStreaming={false}
              progress={null}
              onRetryUserMessageRound={vi.fn()}
            />
          </MemoryRouter>,
        );
      });

      expect(container.querySelector('[data-delivery-status="sending"]')).toBeNull();
      act(() => vi.advanceTimersByTime(699));
      expect(container.querySelector('[data-delivery-status="sending"]')).toBeNull();
      act(() => vi.advanceTimersByTime(1));
      expect(container.textContent).toContain('Sending…');
      expect(container.querySelector('[data-delivery-status="sending"] button')).toBeNull();
      expect(container.querySelector('[data-delivery-status="sending"] svg')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('shows a network wait state immediately when the browser is offline', () => {
    vi.useFakeTimers();
    const online = vi.spyOn(window.navigator, 'onLine', 'get').mockReturnValue(false);
    try {
      act(() => {
        root.render(
          <MemoryRouter>
            <MessageBubble
              message={{ ...message, deliveryStatus: 'sending', clientSubmissionId: 'local-1' }}
              messageIndex={0}
              isStreaming={false}
              progress={null}
            />
          </MemoryRouter>,
        );
      });
      act(() => vi.advanceTimersByTime(0));

      expect(container.textContent).toContain('Waiting for network…');
    } finally {
      online.mockRestore();
      vi.useRealTimers();
    }
  });

  it('fades a visible sending state out after acceptance', () => {
    vi.useFakeTimers();
    try {
      act(() => {
        root.render(
          <MemoryRouter>
            <MessageBubble
              message={{ ...message, deliveryStatus: 'sending', clientSubmissionId: 'local-1' }}
              messageIndex={0}
              isStreaming={false}
              progress={null}
            />
          </MemoryRouter>,
        );
      });
      act(() => vi.advanceTimersByTime(700));

      act(() => {
        root.render(
          <MemoryRouter>
            <MessageBubble
              message={message}
              messageIndex={0}
              isStreaming={false}
              progress={null}
            />
          </MemoryRouter>,
        );
      });
      act(() => vi.advanceTimersByTime(16));
      expect(container.querySelector('[data-delivery-status="sending"]')?.classList.contains('opacity-0')).toBe(true);
      act(() => vi.advanceTimersByTime(120));
      expect(container.querySelector('[data-delivery-status="sending"]')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('shows an always-visible retry action when delivery fails', () => {
    const retry = vi.fn();
    act(() => {
      root.render(
        <MemoryRouter>
          <MessageBubble
            message={{ ...message, turnId: undefined, deliveryStatus: 'failed', clientSubmissionId: 'local-1' }}
            messageIndex={3}
            isStreaming={false}
            progress={null}
            onRetryUserMessageRound={retry}
          />
        </MemoryRouter>,
      );
    });

    expect(container.textContent).toContain('Not sent');
    const retryButton = container.querySelector<HTMLButtonElement>('[data-delivery-status="failed"] button');
    act(() => retryButton?.click());
    expect(retry).toHaveBeenCalledWith(3);
  });

  it('gives a newly submitted user row one subtle entrance animation', () => {
    const optimisticMessage: Message = {
      ...message,
      deliveryStatus: 'sending',
      clientSubmissionId: 'local-1',
    };
    act(() => {
      root.render(
        <MemoryRouter>
          <MessageBubble
            message={optimisticMessage}
            messageIndex={0}
            isStreaming={false}
            progress={null}
          />
        </MemoryRouter>,
      );
    });
    expect(container.querySelector('article')?.classList.contains('xopc-chat-user-message-enter')).toBe(true);

    act(() => {
      root.render(
        <MemoryRouter>
          <MessageBubble
            message={message}
            messageIndex={0}
            isStreaming={false}
            progress={null}
          />
        </MemoryRouter>,
      );
    });
    expect(container.querySelector('article')?.classList.contains('xopc-chat-user-message-enter')).toBe(true);
  });

  it('does not animate user messages loaded from history', () => {
    act(() => {
      root.render(
        <MemoryRouter>
          <MessageBubble
            message={message}
            messageIndex={0}
            isStreaming={false}
            progress={null}
          />
        </MemoryRouter>,
      );
    });

    expect(container.querySelector('article')?.classList.contains('xopc-chat-user-message-enter')).toBe(false);
  });

  it('shows steering status for pendingSteer user messages', () => {
    act(() => {
      root.render(
        <MemoryRouter>
          <MessageBubble
            message={{ ...message, pendingSteer: true }}
            messageIndex={1}
            isStreaming={false}
            progress={null}
          />
        </MemoryRouter>,
      );
    });
    expect(container.querySelector('[data-delivery-status="steering"]')?.textContent).toContain('Steering active reply');
  });

  it('highlights the user bubble while editing and shows a spinner while stopping to edit', () => {
    const onEditUserMessage = vi.fn();
    act(() => {
      root.render(
        <MemoryRouter>
          <MessageBubble
            message={message}
            messageIndex={2}
            isStreaming={false}
            progress={null}
            onEditUserMessage={onEditUserMessage}
            isEditing
          />
        </MemoryRouter>,
      );
    });
    expect(container.querySelector('[data-user-message-editing-badge]')?.textContent).toContain('Editing');

    act(() => {
      root.render(
        <MemoryRouter>
          <MessageBubble
            message={message}
            messageIndex={2}
            isStreaming={false}
            progress={null}
            onEditUserMessage={onEditUserMessage}
            isStoppingForEdit
          />
        </MemoryRouter>,
      );
    });
    const stoppingBtn = container.querySelector<HTMLButtonElement>('button[aria-label="Stopping current reply to edit…"]');
    expect(stoppingBtn?.disabled).toBe(true);
    expect(stoppingBtn?.getAttribute('aria-busy')).toBe('true');
    act(() => stoppingBtn?.click());
    expect(onEditUserMessage).not.toHaveBeenCalled();
  });

  it('offers branch & edit for earlier user messages when onForkEditUserMessage is provided', () => {
    const onForkEditUserMessage = vi.fn();
    act(() => {
      root.render(
        <MemoryRouter>
          <MessageBubble
            message={message}
            messageIndex={0}
            isStreaming={false}
            progress={null}
            userMessageCanEdit={false}
            onForkEditUserMessage={onForkEditUserMessage}
            forkEditPreviousTurnId="turn-0"
          />
        </MemoryRouter>,
      );
    });
    const forkBtn = Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find(
      (button) => button.getAttribute('aria-label') === 'Branch & edit (keeps local files)',
    ) ?? null;
    expect(forkBtn).not.toBeNull();
    expect(forkBtn?.disabled).toBe(false);
    act(() => forkBtn?.click());
    expect(onForkEditUserMessage).toHaveBeenCalledWith(message, 'turn-0');
  });
});
