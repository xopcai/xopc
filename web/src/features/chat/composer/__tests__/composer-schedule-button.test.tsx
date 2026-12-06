// @vitest-environment jsdom

import { act, type ComponentProps } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ComposerToolbar } from '../composer-toolbar';
import { ensureLocaleLoaded, messages } from '@/i18n/messages';

describe('composer schedule action in add menu', () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;
  const onOpenSchedule = vi.fn();
  const onPickFiles = vi.fn();

  beforeEach(async () => {
    await ensureLocaleLoaded('zh');
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    onOpenSchedule.mockClear();
    onPickFiles.mockClear();
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  async function render(
    schedule?: ComponentProps<typeof ComposerToolbar>['schedule'],
    scheduleAvailable = true,
  ) {
    await act(async () => root.render(<ComposerToolbar
      chat={messages('zh').chat}
      disabled={false} sending={false} streaming={false} runBusy={false} hasDraft={false}
      showSteeringInterrupt={false} attachmentCount={0} maxAttachments={10} onPickFiles={onPickFiles}
      thinkingLevel="off" onThinkingChange={vi.fn()} voiceActive={false} onStartVoiceInput={vi.fn()}
      voiceConversationEnabled={false} onStartVoiceConversation={vi.fn()} onSend={vi.fn()} onAbort={vi.fn()}
      sessionModel="" showModelSelector={false} onModelChange={vi.fn()} modelDisabled={false}
      scheduleAvailable={scheduleAvailable} schedule={schedule} onOpenSchedule={onOpenSchedule}
    />));
  }

  async function openAddMenu() {
    const trigger = container.querySelector<HTMLButtonElement>('button[aria-haspopup="menu"]');
    expect(trigger).not.toBeNull();
    await act(async () => {
      trigger!.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, ctrlKey: false }));
    });
  }

  it('hides standalone eye icon from toolbar and places scheduled follow-up inside the + menu', async () => {
    await render();
    expect(container.querySelector('svg.lucide-eye')).toBeNull();
    expect(container.querySelector('button[aria-label="盯住这件事"]')).toBeNull();

    await openAddMenu();
    const items = Array.from(document.body.querySelectorAll<HTMLElement>('[role="menuitem"]'));
    const scheduleItem = items.find((el) => el.textContent?.includes('盯住这件事'));
    expect(scheduleItem).toBeDefined();
    expect(scheduleItem?.querySelector('svg.lucide-clock')).not.toBeNull();

    await act(async () => {
      scheduleItem!.click();
    });
    expect(onOpenSchedule).toHaveBeenCalledOnce();
  });

  it('keeps toolbar clean when active and shows live schedule status inside the + menu', async () => {
    await render({ mode: 'watch', status: 'active' });
    expect(container.querySelector('svg.lucide-eye')).toBeNull();

    await openAddMenu();
    const items = Array.from(document.body.querySelectorAll<HTMLElement>('[role="menuitem"]'));
    expect(items.some((el) => el.textContent?.includes('正在盯办'))).toBe(true);
  });

  it('keeps direct file picker click when schedule is unavailable and no other add actions exist', async () => {
    await render(undefined, false);
    const label = messages('zh').chat.attachFile;
    const trigger = container.querySelector<HTMLButtonElement>(`button[aria-label^="${label}"]`);
    expect(trigger).not.toBeNull();
    expect(trigger?.getAttribute('aria-haspopup')).toBeNull();
    await act(async () => trigger!.click());
    expect(onPickFiles).toHaveBeenCalledOnce();
  });
});
