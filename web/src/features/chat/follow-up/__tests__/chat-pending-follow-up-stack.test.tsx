// @vitest-environment jsdom
import { ASSISTANT_WORKER_RESULT_GUIDANCE } from '@xopcai/gateway-contract';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ChatPendingFollowUpStack } from '../chat-pending-follow-up-stack';
import type { PendingFollowUp } from '../pending-follow-up.types';
import { messages } from '@/i18n/messages';
import { useLocaleStore } from '@/stores/locale-store';

const chat = messages('en').chat;
const item: PendingFollowUp = { id: 'first', clientMessageId: 'client-first', text: 'Review the change', version: 1, delivery: 'next', status: 'queued' };

describe('follow-up actions', () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;
  const callbacks = () => ({ onEditInComposer: vi.fn(), onRemove: vi.fn(), onMove: vi.fn(), onReorder: vi.fn(), onSteer: vi.fn(), onOpenSideChat: vi.fn() });
  beforeEach(() => {
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    useLocaleStore.setState({ language: 'en' });
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });
  afterEach(() => { act(() => root.unmount()); container.remove(); });
  const openMenu = async () => {
    await act(async () => {
      container.querySelector<HTMLButtonElement>(`[aria-label="${chat.followUpQueueMore}"]`)!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    });
  };
  const menuItem = (label: string) => Array.from(document.querySelectorAll<HTMLElement>('[role="menuitem"]')).find(el => el.textContent === label)!;

  it('sends an existing paused row with attachments without steering or removing it', () => {
    const handlers = callbacks();
    const onSendSingle = vi.fn();
    act(() => root.render(<ChatPendingFollowUpStack items={[{ ...item, attachments: [{ type: 'file', name: 'report.pdf' }] }]}
      {...handlers} queuePaused queueIdle onSendSingle={onSendSingle} />));
    act(() => container.querySelector<HTMLButtonElement>(`[aria-label="${chat.sendThisMessage}"]`)!.click());
    expect(onSendSingle).toHaveBeenCalledWith(item.id);
    expect(handlers.onSteer).not.toHaveBeenCalled();
    expect(handlers.onRemove).not.toHaveBeenCalled();
  });

  it('opens side chat with the selected message through a keyboard-accessible menu', async () => {
    const handlers = callbacks();
    act(() => root.render(<ChatPendingFollowUpStack items={[item]} {...handlers} />));
    expect(container.querySelector<HTMLButtonElement>(`[aria-label="${chat.followUpQueueClickToEdit}"]`)).toBeTruthy();
    await openMenu();
    expect(menuItem(chat.followUpQueueClickToEdit)).toBeUndefined();
    act(() => menuItem(chat.followUpQueueOpenSideChat).click());
    expect(handlers.onOpenSideChat).toHaveBeenCalledWith(item, item.text);
    expect(handlers.onRemove).not.toHaveBeenCalled();
  });

  it('keeps focus in the composer after clicking the inline edit icon', async () => {
    const editor = document.createElement('textarea');
    container.append(editor);
    const handlers = callbacks();
    handlers.onEditInComposer.mockImplementation(() => editor.focus());
    const host = document.createElement('div');
    document.body.append(host);
    editor.remove();
    host.append(editor);
    try {
      act(() => root.render(<ChatPendingFollowUpStack items={[item]} {...handlers} />));
      const editButton = container.querySelector<HTMLButtonElement>(`[aria-label="${chat.followUpQueueClickToEdit}"]`)!;
      await act(async () => {
        editButton.click();
        await new Promise(resolve => setTimeout(resolve, 10));
      });
      expect(handlers.onEditInComposer).toHaveBeenCalledWith(item.id);
      expect(document.activeElement).toBe(editor);
    } finally {
      host.remove();
    }
  });

  it.each(['attachment', 'reference'])('steers an %s-only message while keeping side chat text-only', async kind => {
    const handlers = callbacks();
    const rich = kind === 'attachment'
      ? { ...item, text: '', attachments: [{ type: 'file', name: 'report.pdf' }] }
      : { ...item, text: '', contextRefs: [{ kind: 'note' as const, sourceId: 'note', title: 'Note', expectedVersion: '1' }] };
    act(() => root.render(<ChatPendingFollowUpStack items={[rich]} {...handlers} />));
    const button = container.querySelector<HTMLButtonElement>(`[aria-label="${chat.followUpQueueSteerNow}"]`)!;
    expect(button.disabled).toBe(false);
    act(() => button.click());
    expect(handlers.onSteer).toHaveBeenCalledExactlyOnceWith(item.id);
    const editButton = container.querySelector<HTMLButtonElement>(`[aria-label="${chat.followUpQueueClickToEdit}"]`)!;
    expect(editButton.disabled).toBe(false);
    await openMenu();
    expect(menuItem(chat.followUpQueueOpenSideChat).hasAttribute('data-disabled')).toBe(true);
  });

  it('blocks row actions while steering is being submitted', () => {
    act(() => root.render(<ChatPendingFollowUpStack items={[item]} {...callbacks()} steeringBusyId={item.id} />));
    expect(Array.from(container.querySelectorAll<HTMLButtonElement>('button')).every(button => button.disabled)).toBe(true);
  });
  it('projects host instructions out of a retry preview without changing queued data', () => {
    const queued = { ...item, status: 'interrupted' as const, text: `<task_brief>\nReview the change\n\n${ASSISTANT_WORKER_RESULT_GUIDANCE}\n</task_brief>` };
    act(() => root.render(<ChatPendingFollowUpStack items={[queued]} {...callbacks()} />));
    expect(container.textContent).toContain('Review the change');
    expect(container.textContent).not.toMatch(/task_brief|publish_task_result|Result for the originating/);
    expect(queued.text).toContain(ASSISTANT_WORKER_RESULT_GUIDANCE);
  });

});
