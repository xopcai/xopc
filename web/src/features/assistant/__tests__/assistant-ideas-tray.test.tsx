// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { applyWireToEditor, selectEditorTextRange } from '@/features/chat/composer/composer-editor-wire';
import { getAssistantIdeaFloors } from '../assistant-ideas';
import { AssistantIdeasTray, type AssistantIdeasTrayProps } from '../assistant-ideas-tray';

describe('AssistantIdeasTray', () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;

  const onApplyIdea = vi.fn();
  const onSelectSlotOption = vi.fn();
  const onDismissSlotSession = vi.fn();
  const onRestoreEditorFocus = vi.fn();

  const renderTray = async (props: Partial<AssistantIdeasTrayProps> = {}) => {
    await act(async () => {
      root.render(
        <AssistantIdeasTray
          language="zh"
          isColdStart={false}
          disabled={false}
          canDirectSend
          activeSlotSession={null}
          onApplyIdea={onApplyIdea}
          onSelectSlotOption={onSelectSlotOption}
          onDismissSlotSession={onDismissSlotSession}
          onRestoreEditorFocus={onRestoreEditorFocus}
          {...props}
        />,
      );
    });
  };

  beforeEach(() => {
    vi.clearAllMocks();
    window.localStorage.clear();
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it('renders the nested tray with primary trigger and 4 quick pills, and supports minimal collapse', async () => {
    await renderTray();

    expect(container.querySelector('[data-assistant-ideas-trigger]')?.textContent).toContain('灵感');
    expect(container.querySelectorAll('[data-assistant-quick-idea]')).toHaveLength(4);

    const collapseBtn = container.querySelector<HTMLButtonElement>('[aria-label="收起快捷场景胶囊"]')!;
    await act(async () => collapseBtn.click());

    expect(container.querySelectorAll('[data-assistant-quick-idea]')).toHaveLength(0);
    expect(window.localStorage.getItem('xopc.assistant.ideasTrayCompact')).toBe('1');
  });

  it('opens anchored elevator popover, filters via live search, jumps floors, and applies or direct-sends scenarios', async () => {
    await renderTray();

    const trigger = container.querySelector<HTMLButtonElement>('[data-assistant-ideas-trigger]')!;
    await act(async () => trigger.click());

    const railButtons = document.querySelectorAll('[data-elevator-floor]');
    expect(railButtons.length).toBe(5);

    const scrollContainer = document.querySelector<HTMLElement>('[data-elevator-scroll]')!;
    const scrollToSpy = vi.fn();
    scrollContainer.scrollTo = scrollToSpy;

    const scheduleRailBtn = document.querySelector<HTMLButtonElement>('[data-elevator-floor="schedule"]')!;
    await act(async () => scheduleRailBtn.click());
    expect(scheduleRailBtn.getAttribute('aria-current')).toBe('location');
    expect(scrollToSpy).toHaveBeenCalledTimes(1);

    const searchInput = document.querySelector<HTMLInputElement>('[aria-label="搜索场景或关键词"]')!;
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
      setter?.call(searchInput, '梳理今天');
      searchInput.dispatchEvent(new Event('input', { bubbles: true }));
    });

    const directSendBtn = document.querySelector<HTMLButtonElement>('[data-idea-direct-send="ada-idea-today"]');
    expect(directSendBtn).not.toBeNull();
    await act(async () => directSendBtn!.click());

    expect(onApplyIdea).toHaveBeenCalledTimes(1);
    expect(onApplyIdea).toHaveBeenCalledWith(expect.objectContaining({ id: 'ada-idea-today' }), true);
    expect(document.querySelector('[data-elevator-scroll]')).toBeNull();
  });

  it('switches tray in-place to slot quick-fill bar when an active slot session is present', async () => {
    const followItem = getAssistantIdeaFloors('zh', false)
      .flatMap((floor) => floor.items)
      .find((item) => item.id === 'ada-idea-follow')!;

    await renderTray({
      activeSlotSession: { item: followItem, slotIndex: 0 },
    });

    expect(container.querySelector('[data-assistant-ideas-trigger]')).toBeNull();
    expect(container.textContent).toContain('填入事项 (1/2)');

    const optionBtn = Array.from(container.querySelectorAll('button')).find(
      (btn) => btn.textContent === followItem.slots![0].options[0],
    )!;
    await act(async () => optionBtn.click());
    expect(onSelectSlotOption).toHaveBeenCalledWith(followItem.slots![0].options[0]);

    const backBtn = Array.from(container.querySelectorAll('button')).find((btn) =>
      btn.textContent?.includes('填入事项'),
    )!;
    await act(async () => backBtn.click());
    expect(onDismissSlotSession).toHaveBeenCalledTimes(1);
  });

  it('toggles the ideas popover with Cmd+J on macOS', async () => {
    const originalElectron = window.electronAPI;
    Object.defineProperty(window, 'electronAPI', { configurable: true, value: { platform: 'darwin' } });
    try {
      await renderTray();
      expect(document.querySelector('[data-elevator-scroll]')).toBeNull();

      await act(async () => {
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'j', metaKey: true, bubbles: true, cancelable: true }));
      });
      expect(document.querySelector('[data-elevator-scroll]')).not.toBeNull();

      await act(async () => {
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'j', metaKey: true, bubbles: true, cancelable: true }));
      });
      expect(document.querySelector('[data-elevator-scroll]')).toBeNull();
    } finally {
      Object.defineProperty(window, 'electronAPI', { configurable: true, value: originalElectron });
    }
  });

  it('applies the top matching scenario when pressing Enter in the popover search box', async () => {
    await renderTray();
    const trigger = container.querySelector<HTMLButtonElement>('[data-assistant-ideas-trigger]')!;
    await act(async () => trigger.click());

    const searchInput = document.querySelector<HTMLInputElement>('[aria-label="搜索场景或关键词"]')!;
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
      setter?.call(searchInput, '每周复盘');
      searchInput.dispatchEvent(new Event('input', { bubbles: true }));
    });

    await act(async () => {
      searchInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    });

    expect(onApplyIdea).toHaveBeenCalledWith(expect.objectContaining({ id: 'ada-idea-weekly' }), false);
    expect(document.querySelector('[data-elevator-scroll]')).toBeNull();
  });

  it('selects prefilled slot text accurately in contentEditable even when a skill pill precedes it', () => {
    const editor = document.createElement('div');
    editor.setAttribute('contenteditable', 'true');
    document.body.append(editor);
    try {
      const wire = '/skill:research 帮我设一个自动化：每天「早上 8:30」推送';
      applyWireToEditor(editor, wire, wire.length);
      const start = wire.indexOf('早上 8:30');
      const end = start + '早上 8:30'.length;
      expect(selectEditorTextRange(editor, start, end)).toBe(true);
      expect(window.getSelection()?.toString()).toBe('早上 8:30');
    } finally {
      editor.remove();
    }
  });
});
