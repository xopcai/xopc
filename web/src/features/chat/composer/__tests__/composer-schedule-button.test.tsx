// @vitest-environment jsdom

import { act, type ComponentProps } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ComposerToolbar } from '../composer-toolbar';
import { ensureLocaleLoaded, messages } from '@/i18n/messages';

describe('composer schedule button', () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;
  const onOpenSchedule = vi.fn();

  beforeEach(async () => {
    await ensureLocaleLoaded('zh');
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    container = document.createElement('div');
    root = createRoot(container);
    onOpenSchedule.mockClear();
  });

  afterEach(() => { act(() => root.unmount()); });

  async function render(schedule?: ComponentProps<typeof ComposerToolbar>['schedule']) {
    await act(async () => root.render(<ComposerToolbar
      chat={messages('zh').chat}
      disabled={false} sending={false} streaming={false} runBusy={false} hasDraft={false}
      showSteeringInterrupt={false} attachmentCount={0} maxAttachments={10} onPickFiles={vi.fn()}
      thinkingLevel="off" onThinkingChange={vi.fn()} voiceActive={false} onStartVoiceInput={vi.fn()}
      voiceConversationEnabled={false} onStartVoiceConversation={vi.fn()} onSend={vi.fn()} onAbort={vi.fn()}
      sessionModel="" showModelSelector={false} onModelChange={vi.fn()} modelDisabled={false}
      scheduleAvailable schedule={schedule} onOpenSchedule={onOpenSchedule}
    />));
  }

  function button(label: string) {
    const element = container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
    expect(element).not.toBeNull();
    expect(element?.title).toBe(label);
    return element!;
  }

  it('updates the button appearance as a watch starts and ends', async () => {
    await render();
    expect(button('盯住这件事').querySelector('svg.lucide-eye')).not.toBeNull();

    await render({ mode: 'watch', status: 'active' });
    const active = button('正在盯办');
    expect(active.querySelector('svg.lucide-eye')).not.toBeNull();
    expect(active.classList.contains('text-accent-fg')).toBe(true);
    expect(active.children).toHaveLength(1);

    await render({ mode: 'watch', status: 'completed' });
    const ended = button('跟进已结束');
    expect(ended.querySelector('svg.lucide-circle-check')).not.toBeNull();
    await act(async () => ended.click());
    expect(onOpenSchedule).toHaveBeenCalledOnce();
  });

  it('distinguishes pending, paused, and unsuccessful follow-ups', async () => {
    await render({ mode: 'watch', status: 'draft' });
    expect(button('盯办待确认').querySelector('svg.lucide-eye')).not.toBeNull();

    await render({ mode: 'watch', status: 'paused' });
    expect(button('跟进已暂停').querySelector('svg.lucide-circle-pause')).not.toBeNull();

    await render({ mode: 'watch', status: 'expired' });
    expect(button('跟进已到期').querySelector('svg.lucide-timer-off')).not.toBeNull();

    await render({ mode: 'watch', status: 'failed' });
    expect(button('跟进失败').querySelector('svg.lucide-circle-alert')).not.toBeNull();

    await render({ mode: 'direct', status: 'active' });
    expect(button('定时发送中').querySelector('svg.lucide-eye')).not.toBeNull();
  });
});
