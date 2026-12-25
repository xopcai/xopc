// @vitest-environment jsdom

import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';

import type { SessionTimelineItem } from '@/features/chat/session/session-manager';
import { ChatTimelineRail } from '@/features/chat/timeline/chat-timeline-rail';
import type { ChatTimelineLabels } from '@/features/chat/timeline/chat-timeline-rail-model';

const labels: ChatTimelineLabels = {
  title: 'Timeline',
  turn: 'Turn {{count}}',
  messageFallback: 'Message',
  toolCount_one: '{{count}} tool',
  toolCount_other: '{{count}} tools',
  searchedWeb: 'Searched web',
  searchedMemory: 'Searched memory',
  searchedCode: 'Searched codebase',
  searched: 'Searched',
  readFile: 'Read file',
  runCommand: 'Ran command',
  listDirectory: 'Listed directory',
  writeFile: 'Wrote file',
  editFile: 'Edited file',
  openUrl: 'Opened URL',
  fetchUrl: 'Fetched URL',
  unknownTool: 'Tool {{name}}',
};

function makeTurns(count: number): SessionTimelineItem[] {
  return Array.from({ length: count }, (_, index) => ({
    id: `turn-${index + 1}`,
    kind: 'turn',
    role: 'user',
    title: `Turn ${index + 1}`,
    preview: `Question ${index + 1}`,
    depth: 0,
    turn: index + 1,
    displayIndex: index * 2,
    rowNumber: index + 1,
  }));
}

describe('ChatTimelineRail', () => {
  it('aligns ticks on the left and opens the preview card to the right of the hovered tick', async () => {
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean })
      .IS_REACT_ACT_ENVIRONMENT = true;
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    const onSelectMessage = vi.fn();

    try {
      await act(async () => {
        root.render(
          <ChatTimelineRail
            items={makeTurns(6)}
            activeMessageIndex={0}
            labels={labels}
            onSelectMessage={onSelectMessage}
          />,
        );
      });

      const list = container.querySelector('ol')!;
      expect(list.classList.contains('items-start')).toBe(true);

      const ticks = [...container.querySelectorAll('ol > li')];
      expect(ticks).toHaveLength(6);
      for (const tick of ticks) {
        expect(tick.classList.contains('justify-start')).toBe(true);
        expect(tick.querySelector('button')?.classList.contains('justify-start')).toBe(true);
      }

      const initialBars = ticks.map((tick) => tick.querySelector('span')!);
      expect(initialBars[0].classList.contains('w-3.5')).toBe(true);
      expect(initialBars[1].classList.contains('w-2')).toBe(true);

      const railInner = list.parentElement?.parentElement as HTMLElement;
      vi.spyOn(railInner, 'getBoundingClientRect').mockReturnValue({
        top: 100,
        bottom: 220,
        left: 0,
        right: 48,
        width: 48,
        height: 120,
        x: 0,
        y: 100,
        toJSON: () => ({}),
      });
      vi.spyOn(ticks[4], 'getBoundingClientRect').mockReturnValue({
        top: 170,
        bottom: 184,
        left: 0,
        right: 48,
        width: 48,
        height: 14,
        x: 0,
        y: 170,
        toJSON: () => ({}),
      });

      await act(async () => {
        ticks[4].dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
      });

      const preview = container.querySelector<HTMLElement>('[data-timeline-preview-card]');
      expect(preview).not.toBeNull();
      expect(preview?.classList.contains('left-full')).toBe(true);
      expect(preview?.classList.contains('right-12')).toBe(false);
      expect(preview?.style.top).toBe('77px');
      expect(preview?.textContent).toContain('Question 5');

      const bars = ticks.map((tick) => tick.querySelector('span')!);
      expect(bars[4].classList.contains('w-7')).toBe(true);
      expect(bars[3].classList.contains('w-5')).toBe(true);
      expect(bars[5].classList.contains('w-5')).toBe(true);
      expect(bars[2].classList.contains('w-4')).toBe(true);
      expect(bars[1].classList.contains('w-3')).toBe(true);
      expect(bars[0].classList.contains('w-2')).toBe(true);

      await act(async () => {
        ticks[4].querySelector('button')?.click();
      });
      expect(onSelectMessage).toHaveBeenCalledWith(8);

      await act(async () => {
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      });
      expect(container.querySelector('[data-timeline-preview-card]')).toBeNull();
    } finally {
      await act(async () => root.unmount());
      container.remove();
    }
  });
});
