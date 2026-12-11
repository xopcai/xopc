// @vitest-environment jsdom

import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { MessageBubble } from '@/features/chat/messages/message-bubble';
import * as spaceApi from '@/features/space/space-api';
import { clearActionFeedback, useActionFeedbackStore } from '@/stores/action-feedback-store';
import { useLocaleStore } from '@/stores/locale-store';

describe('MessageBubble save as note & save to space actions', () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;

  beforeEach(() => {
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean })
      .IS_REACT_ACT_ENVIRONMENT = true;
    useLocaleStore.setState({ language: 'en' });
    clearActionFeedback();
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    clearActionFeedback();
    vi.restoreAllMocks();
  });

  it('saves the assistant Markdown from the more menu', async () => {
    const onSaveAssistantAsNote = vi.fn(async () => {});
    act(() => {
      root.render(
        <MemoryRouter>
          <MessageBubble
            message={{
              role: 'assistant',
              content: [{ type: 'text', text: '## Result\n\nKeep **this**.' }],
            }}
            isStreaming={false}
            progress={null}
            onSaveAssistantAsNote={onSaveAssistantAsNote}
            responseFeedbackEnabled={false}
          />
        </MemoryRouter>,
      );
    });

    await act(async () => container.querySelector<HTMLButtonElement>('button[aria-label="More actions"]')?.click());
    const saveButton = Array.from(document.body.querySelectorAll<HTMLButtonElement>('button'))
      .find((button) => button.textContent?.includes('Save as note'));
    expect(saveButton).not.toBeNull();

    await act(async () => saveButton?.click());

    expect(onSaveAssistantAsNote).toHaveBeenCalledOnce();
    expect(onSaveAssistantAsNote).toHaveBeenCalledWith('## Result\n\nKeep **this**.');
    await act(async () => container.querySelector<HTMLButtonElement>('button[aria-label="More actions"]')?.click());
    expect(document.body.textContent).toContain('Saved as note');
  });

  it('renders inline and menu quick-jump links when saving as a note returns a receipt', async () => {
    const onSaveAssistantAsNote = vi.fn(async () => ({
      id: 'note-123',
      href: '/chat/conv-1?note=note-123',
    }));
    act(() => {
      root.render(
        <MemoryRouter>
          <MessageBubble
            message={{
              role: 'assistant',
              turnId: 'turn-note-1',
              content: [{ type: 'text', text: 'Key decision summary.' }],
            }}
            conversationId="conv-1"
            isStreaming={false}
            progress={null}
            onSaveAssistantAsNote={onSaveAssistantAsNote}
            responseFeedbackEnabled={false}
          />
        </MemoryRouter>,
      );
    });

    await act(async () => container.querySelector<HTMLButtonElement>('button[aria-label="More actions"]')?.click());
    const saveButton = Array.from(document.body.querySelectorAll<HTMLButtonElement>('button'))
      .find((button) => button.textContent?.includes('Save as note'));
    await act(async () => saveButton?.click());

    const inlineLink = container.querySelector<HTMLAnchorElement>('[data-saved-note-link]');
    expect(inlineLink?.getAttribute('href')).toBe('/chat/conv-1?note=note-123');
    expect(inlineLink?.textContent).toContain('Saved as note');

    await act(async () => container.querySelector<HTMLButtonElement>('button[aria-label="More actions"]')?.click());
    const menuLink = Array.from(document.body.querySelectorAll<HTMLAnchorElement>('a'))
      .find((link) => link.textContent?.includes('Open saved note'));
    expect(menuLink?.getAttribute('href')).toBe('/chat/conv-1?note=note-123');
  });

  it('saves to Space, shows toast + inline link, survives turnId->entryId hydration, and exposes menu jump', async () => {
    const saveSpy = vi.spyOn(spaceApi, 'saveReplyToSpace').mockResolvedValue({ id: 'space-item-9' });

    const renderBubble = (transcriptEntryId?: string) => {
      act(() => {
        root.render(
          <MemoryRouter>
            <MessageBubble
              message={{
                role: 'assistant',
                turnId: 'turn-space-1',
                ...(transcriptEntryId ? { transcriptEntryId } : {}),
                content: [{ type: 'text', text: 'Final report.' }],
              }}
              conversationId="conv-1"
              isStreaming={false}
              progress={null}
              responseFeedbackEnabled={false}
            />
          </MemoryRouter>,
        );
      });
    };

    renderBubble();

    await act(async () => container.querySelector<HTMLButtonElement>('button[aria-label="More actions"]')?.click());
    const saveButton = Array.from(document.body.querySelectorAll<HTMLButtonElement>('button'))
      .find((button) => button.textContent?.includes('Save to Space'));
    expect(saveButton).toBeTruthy();

    await act(async () => saveButton?.click());

    expect(saveSpy).toHaveBeenCalledWith('conv-1', { turnId: 'turn-space-1' });
    expect(container.querySelector<HTMLAnchorElement>('[data-saved-space-link]')?.getAttribute('href'))
      .toBe('/space?item=space-item-9');
    expect(useActionFeedbackStore.getState().items[0]).toMatchObject({
      tone: 'success',
      href: '/space?item=space-item-9',
    });

    // Simulate history sync attaching transcriptEntryId without dropping the saved state
    renderBubble('entry-hydrated-1');
    expect(container.querySelector<HTMLAnchorElement>('[data-saved-space-link]')?.getAttribute('href'))
      .toBe('/space?item=space-item-9');

    await act(async () => container.querySelector<HTMLButtonElement>('button[aria-label="More actions"]')?.click());
    const menuLink = Array.from(document.body.querySelectorAll<HTMLAnchorElement>('a'))
      .find((link) => link.textContent?.includes('View in Space'));
    expect(menuLink?.getAttribute('href')).toBe('/space?item=space-item-9');
  });

  it('hides Save to Space when allowSaveToSpace is false and restores savedSpaceItemId from history', async () => {
    act(() => {
      root.render(
        <MemoryRouter>
          <MessageBubble
            message={{
              role: 'assistant',
              turnId: 'turn-side-1',
              content: [{ type: 'text', text: 'Side chat answer.' }],
            }}
            conversationId="side-1"
            allowSaveToSpace={false}
            isStreaming={false}
            progress={null}
            responseFeedbackEnabled={false}
          />
        </MemoryRouter>,
      );
    });

    await act(async () => container.querySelector<HTMLButtonElement>('button[aria-label="More actions"]')?.click());
    const saveButton = Array.from(document.body.querySelectorAll<HTMLButtonElement>('button'))
      .find((button) => button.textContent?.includes('Save to Space'));
    expect(saveButton).toBeUndefined();

    act(() => {
      root.render(
        <MemoryRouter>
          <MessageBubble
            message={{
              role: 'assistant',
              transcriptEntryId: 'entry-existing',
              savedSpaceItemId: 'space-existing-7',
              content: [{ type: 'text', text: 'Persisted reply.' }],
            }}
            conversationId="conv-1"
            isStreaming={false}
            progress={null}
            responseFeedbackEnabled={false}
          />
        </MemoryRouter>,
      );
    });

    expect(container.querySelector<HTMLAnchorElement>('[data-saved-space-link]')?.getAttribute('href'))
      .toBe('/space?item=space-existing-7');
  });
});
