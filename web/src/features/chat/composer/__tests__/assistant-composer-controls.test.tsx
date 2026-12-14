// @vitest-environment jsdom

import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ComposerAttachButton, ComposerRunControl } from '@/features/chat/composer/composer-toolbar';
import { AssistantComposerActions, AssistantComposerAttachButton } from '@/features/chat/composer/assistant-composer-controls';
import { messages } from '@/i18n/messages';

const chat = messages('zh').chat;

describe('Personal composer controls', () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;

  beforeEach(() => {
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it('keeps steer and queue buttons out of the personal toolbar and hidden when capabilities are off', () => {
    const props = { disabled: false, voiceActive: false, hasDraft: true, chat, onSend: vi.fn() };
    act(() => root.render(<AssistantComposerActions {...props} onStartVoiceInput={vi.fn()} />));
    expect(container.querySelector(`button[aria-label="${chat.steerCurrentReply}"]`)).toBeNull();
    expect(container.querySelector(`button[aria-label="${chat.followUpQueueAdd}"]`)).toBeNull();

    act(() => root.render(<ComposerRunControl {...props} runBusy onAbort={vi.fn()} />));
    expect(container.querySelector(`button[aria-label="${chat.steerCurrentReply}"]`)).toBeNull();
    expect(container.querySelector(`button[aria-label="${chat.followUpQueueAdd}"]`)).toBeNull();
  });

  it.each([false, true])('omits the personal run menu with hasDraft=%s', hasDraft => {
    act(() => root.render(<AssistantComposerActions disabled={false} voiceActive={false} hasDraft={hasDraft} chat={chat}
      onSend={vi.fn()} onStartVoiceInput={vi.fn()} />));
    expect(container.querySelector(`button[aria-label="${chat.followUpQueueMore}"]`)).toBeNull();
    expect(document.querySelector('[role="menu"]')).toBeNull();
    expect(container.querySelectorAll('button')).toHaveLength(2);
  });

  it.each(['standard', 'personal'])('hides steer while idle in %s mode', mode => {
    const props = { disabled: false, voiceActive: false, hasDraft: true, chat, onSend: vi.fn() };
    act(() => root.render(mode === 'personal'
      ? <AssistantComposerActions {...props} onStartVoiceInput={vi.fn()} />
      : <ComposerRunControl {...props} runBusy={false} onAbort={vi.fn()} />));
    expect(container.querySelector(`button[aria-label="${chat.steerCurrentReply}"]`)).toBeNull();
  });

  it('always keeps send available for steering and never renders an abort button in Personal composer', () => {
    const onSend = vi.fn();
    const common = { disabled: false, voiceActive: false, chat, onStartVoiceInput: vi.fn(), onSend };

    act(() => root.render(<AssistantComposerActions {...common} hasDraft />));
    act(() => container.querySelector<HTMLButtonElement>(`button[aria-label="${chat.sendMessage}"]`)?.click());
    expect(onSend).toHaveBeenCalledOnce();
    expect(container.querySelector(`button[aria-label="${chat.abort}"]`)).toBeNull();

    act(() => root.render(<AssistantComposerActions {...common} hasDraft={false} />));
    const sendButton = container.querySelector<HTMLButtonElement>(`button[aria-label="${chat.sendMessage}"]`);
    expect(sendButton).not.toBeNull();
    expect(sendButton?.disabled).toBe(true);
    expect(container.querySelector(`button[aria-label="${chat.abort}"]`)).toBeNull();
  });

  it('exposes aligned steer, queue, and stop actions in the standard composer while busy', () => {
    const onQueueFollowUp = vi.fn();
    const onSteer = vi.fn();
    const onAbort = vi.fn();
    act(() => root.render(<ComposerRunControl disabled={false} voiceActive={false} runBusy hasDraft
      canSteer canQueueFollowUp chat={chat} onSend={vi.fn()} onSteer={onSteer} onQueueFollowUp={onQueueFollowUp} onAbort={onAbort} />));
    for (const label of [chat.followUpQueueAdd, chat.steerCurrentReply, chat.abort]) {
      act(() => container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!.click());
    }
    expect(onQueueFollowUp).toHaveBeenCalledOnce();
    expect(onSteer).toHaveBeenCalledOnce();
    expect(onAbort).toHaveBeenCalledOnce();
    expect(container.querySelector('button[aria-pressed]')).toBeNull();
  });

  it('shows double-Esc abort hint while armed and hides steer/queue while stopping', () => {
    const onAbort = vi.fn();
    act(() => root.render(<ComposerRunControl disabled={false} voiceActive={false} runBusy hasDraft
      canSteer canQueueFollowUp escAbortArmed chat={chat} onSend={vi.fn()} onSteer={vi.fn()} onQueueFollowUp={vi.fn()} onAbort={onAbort} />));
    expect(container.querySelector('[data-esc-abort-hint]')?.textContent).toBe(chat.escAbortHint);

    act(() => root.render(<ComposerRunControl disabled={false} voiceActive={false} runBusy stopping hasDraft
      canSteer canQueueFollowUp escAbortArmed chat={chat} onSend={vi.fn()} onSteer={vi.fn()} onQueueFollowUp={vi.fn()} onAbort={onAbort} />));
    expect(container.querySelector(`button[aria-label="${chat.steerCurrentReply}"]`)).toBeNull();
    expect(container.querySelector(`button[aria-label="${chat.followUpQueueAdd}"]`)).toBeNull();
    expect(container.querySelector('[data-esc-abort-hint]')).toBeNull();
    const stopButton = container.querySelector<HTMLButtonElement>(`button[aria-label="${chat.inputStopping}"]`);
    expect(stopButton).not.toBeNull();
    expect(stopButton?.disabled).toBe(true);
    expect(stopButton?.getAttribute('aria-busy')).toBe('true');
    act(() => stopButton?.click());
    expect(onAbort).not.toHaveBeenCalled();
  });

  it('keeps standard and personal attach buttons available independently of an active run', () => {
    const onPickFiles = vi.fn();
    act(() => root.render(<ComposerAttachButton disabled={false} attachmentCount={0} maxAttachments={5} chat={chat} onPickFiles={onPickFiles} />));
    act(() => container.querySelector<HTMLButtonElement>('button')?.click());
    expect(onPickFiles).toHaveBeenCalledOnce();

    act(() => root.render(<AssistantComposerAttachButton disabled={false} attachmentCount={0} maxAttachments={5} chat={chat} onPickFiles={onPickFiles} />));
    act(() => container.querySelector<HTMLButtonElement>('button')?.click());
    expect(onPickFiles).toHaveBeenCalledTimes(2);

    act(() => root.render(<AssistantComposerAttachButton disabled={false} attachmentCount={5} maxAttachments={5} chat={chat} onPickFiles={onPickFiles} />));
    expect(container.querySelector<HTMLButtonElement>('button')?.disabled).toBe(true);
  });
});
