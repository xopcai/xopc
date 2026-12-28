// @vitest-environment jsdom

import { act, forwardRef, useImperativeHandle, useRef, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { Message } from '@/features/chat/messages/messages.types';
import type { SessionTimelineItem } from '@/features/chat/session/session-manager';
import { ChatTimelinePanel } from '@/features/chat/timeline/chat-timeline-panel';
import { ChatTimelineRail } from '@/features/chat/timeline/chat-timeline-rail';
import type { ChatTimelineLabels } from '@/features/chat/timeline/chat-timeline-rail-model';
import { useChatTimelineScrollSync, type ActiveMessageIndexSource } from '@/features/chat/use-chat-timeline-scroll-sync';
import { messages as getMessages } from '@/i18n/messages';

const virtuosoSpy = vi.hoisted((): {
  initialTopMostItemIndex: unknown;
  scrollToIndex: ReturnType<typeof vi.fn>;
  scrollIntoView: ReturnType<typeof vi.fn>;
  reset: () => void;
} => ({
  initialTopMostItemIndex: undefined,
  scrollToIndex: vi.fn(),
  scrollIntoView: vi.fn(),
  reset() {
    this.initialTopMostItemIndex = undefined;
    this.scrollToIndex.mockReset();
    this.scrollIntoView.mockReset();
  },
}));

vi.mock('react-virtuoso', () => ({
  Virtuoso: forwardRef(function MockVirtuoso(
    props: {
      data?: unknown[];
      initialTopMostItemIndex?: unknown;
      itemContent?: (index: number, item: unknown) => ReactNode;
      className?: string;
    },
    ref,
  ) {
    virtuosoSpy.initialTopMostItemIndex = props.initialTopMostItemIndex;
    useImperativeHandle(ref, () => ({
      scrollToIndex: virtuosoSpy.scrollToIndex,
      scrollIntoView: virtuosoSpy.scrollIntoView,
    }));
    const data = props.data ?? [];
    return (
      <div data-mock-virtuoso className={props.className}>
        {data.slice(0, 5).map((item, index) => (
          <div key={index}>{props.itemContent?.(index, item)}</div>
        ))}
      </div>
    );
  }),
}));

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

function mockOverflowGeometry(
  scrollContainer: HTMLElement,
  opts: { clientHeight: number; tickHeight: number; totalTicks: number },
) {
  const { clientHeight, tickHeight, totalTicks } = opts;
  const scrollHeight = totalTicks * tickHeight;
  Object.defineProperty(scrollContainer, 'clientHeight', { configurable: true, value: clientHeight });
  Object.defineProperty(scrollContainer, 'scrollHeight', { configurable: true, value: scrollHeight });
  scrollContainer.scrollTo = ((arg: ScrollToOptions | number) => {
    if (typeof arg === 'number') {
      scrollContainer.scrollTop = arg;
    } else if (arg && typeof arg.top === 'number') {
      scrollContainer.scrollTop = arg.top;
    }
  }) as HTMLElement['scrollTo'];
  vi.spyOn(scrollContainer, 'getBoundingClientRect').mockImplementation(() => ({
    top: 100,
    bottom: 100 + clientHeight,
    left: 0,
    right: 48,
    width: 48,
    height: clientHeight,
    x: 0,
    y: 100,
    toJSON: () => ({}),
  }));
  const ticks = [...scrollContainer.querySelectorAll<HTMLElement>('[data-timeline-turn-index]')];
  for (const tick of ticks) {
    const index = Number(tick.dataset.timelineTurnIndex);
    Object.defineProperty(tick, 'offsetTop', { configurable: true, value: index * tickHeight });
    Object.defineProperty(tick, 'offsetHeight', { configurable: true, value: tickHeight });
    vi.spyOn(tick, 'getBoundingClientRect').mockImplementation(() => ({
      top: 100 + index * tickHeight - scrollContainer.scrollTop,
      bottom: 100 + (index + 1) * tickHeight - scrollContainer.scrollTop,
      left: 0,
      right: 48,
      width: 48,
      height: tickHeight,
      x: 0,
      y: 100 + index * tickHeight - scrollContainer.scrollTop,
      toJSON: () => ({}),
    }));
  }
}

describe('ChatTimelineRail', () => {
  afterEach(() => {
    virtuosoSpy.reset();
    vi.restoreAllMocks();
  });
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
      for (const bar of initialBars) {
        expect(bar.classList.contains('w-2')).toBe(true);
        expect(bar.classList.contains('w-3.5')).toBe(false);
        expect(bar.classList.contains('bg-accent')).toBe(false);
      }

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
      for (const tick of ticks) {
        const bar = tick.querySelector('span')!;
        expect(bar.classList.contains('w-2')).toBe(true);
        expect(bar.classList.contains('bg-accent')).toBe(false);
      }
    } finally {
      await act(async () => root.unmount());
      container.remove();
    }
  });

  it('defaults to the bottom on overflowing rails and follows active turn changes without fighting hover', async () => {
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean })
      .IS_REACT_ACT_ENVIRONMENT = true;
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    const turns50 = makeTurns(50);

    try {
      // Mount with 50 turns (700px total height) in a 280px viewport -> maxScrollTop = 420.
      await act(async () => {
        root.render(
          <ChatTimelineRail
            items={turns50}
            activeMessageIndex={98}
            labels={labels}
            onSelectMessage={() => {}}
          />,
        );
      });

      const scrollEl = container.querySelector<HTMLElement>('.chat-timeline-scroll')!;
      mockOverflowGeometry(scrollEl, { clientHeight: 280, tickHeight: 14, totalTicks: 50 });

      // Trigger initial sync with a fresh conversation key so layout measurements apply.
      const turns50ConvB = makeTurns(50).map((item, i) => ({ ...item, id: `conv-b-${i + 1}` }));
      await act(async () => {
        root.render(
          <ChatTimelineRail
            items={turns50ConvB}
            activeMessageIndex={98}
            labels={labels}
            onSelectMessage={() => {}}
          />,
        );
      });
      // Re-attach geometry for the updated ticks and verify bottom alignment on a new turn.
      mockOverflowGeometry(scrollEl, { clientHeight: 280, tickHeight: 14, totalTicks: 50 });
      await act(async () => {
        root.render(
          <ChatTimelineRail
            items={turns50ConvB}
            activeMessageIndex={96}
            labels={labels}
            onSelectMessage={() => {}}
          />,
        );
      });
      expect(scrollEl.scrollTop).toBe(420);

      // Scrolling chat up to turn 5 (index 4 -> top = 56px) scrolls the rail upward with breathing margin.
      await act(async () => {
        root.render(
          <ChatTimelineRail
            items={turns50ConvB}
            activeMessageIndex={8}
            labels={labels}
            onSelectMessage={() => {}}
          />,
        );
      });
      expect(scrollEl.scrollTop).toBe(14);

      // Hovering the rail pauses automatic scroll tracking.
      const aside = container.querySelector('aside')!;
      await act(async () => {
        aside.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
      });
      await act(async () => {
        root.render(
          <ChatTimelineRail
            items={turns50ConvB}
            activeMessageIndex={98}
            labels={labels}
            onSelectMessage={() => {}}
          />,
        );
      });
      expect(scrollEl.scrollTop).toBe(14);

      // Leaving the rail and receiving a subsequent active change resumes tracking back to the bottom.
      await act(async () => {
        aside.dispatchEvent(new MouseEvent('mouseout', { bubbles: true }));
      });
      const turns51ConvB = [
        ...turns50ConvB,
        {
          id: 'conv-b-51',
          kind: 'turn' as const,
          role: 'user' as const,
          title: 'Turn 51',
          preview: 'Question 51',
          depth: 0,
          turn: 51,
          displayIndex: 100,
          rowNumber: 51,
        },
      ];
      mockOverflowGeometry(scrollEl, { clientHeight: 280, tickHeight: 14, totalTicks: 51 });
      await act(async () => {
        root.render(
          <ChatTimelineRail
            items={turns51ConvB}
            activeMessageIndex={100}
            labels={labels}
            onSelectMessage={() => {}}
          />,
        );
      });
      expect(scrollEl.scrollTop).toBe(434);
    } finally {
      await act(async () => root.unmount());
      container.remove();
    }
  });

  it('starts windowed Virtuoso rails at the bottom and follows active highlight changes', async () => {
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean })
      .IS_REACT_ACT_ENVIRONMENT = true;
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    const turns90 = makeTurns(90);

    try {
      await act(async () => {
        root.render(
          <ChatTimelineRail
            items={turns90}
            activeMessageIndex={178}
            labels={labels}
            onSelectMessage={() => {}}
          />,
        );
      });

      expect(virtuosoSpy.initialTopMostItemIndex).toEqual({ index: 89, align: 'end' });
      expect(virtuosoSpy.scrollToIndex).not.toHaveBeenCalled();

      await act(async () => {
        root.render(
          <ChatTimelineRail
            items={turns90}
            activeMessageIndex={20}
            labels={labels}
            onSelectMessage={() => {}}
          />,
        );
      });
      expect(virtuosoSpy.scrollIntoView).toHaveBeenCalledWith(
        expect.objectContaining({ index: 10 }),
      );

      await act(async () => {
        root.render(
          <ChatTimelineRail
            items={turns90}
            activeMessageIndex={178}
            labels={labels}
            onSelectMessage={() => {}}
          />,
        );
      });
      expect(virtuosoSpy.scrollToIndex).toHaveBeenCalledWith(
        expect.objectContaining({ index: 89, align: 'end' }),
      );
    } finally {
      await act(async () => root.unmount());
      container.remove();
    }
  });

  it('opens ChatTimelinePanel scrolled to the bottom and follows highlight updates', async () => {
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean })
      .IS_REACT_ACT_ENVIRONMENT = true;
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    const turns20 = makeTurns(20);

    try {
      await act(async () => {
        root.render(
          <ChatTimelinePanel
            items={turns20}
            activeMessageIndex={38}
            labels={labels}
            openLabel="Open timeline"
            closeLabel="Close timeline"
            currentLabel="Current"
            onSelectMessage={() => {}}
          />,
        );
      });

      const trigger = container.querySelector<HTMLButtonElement>('button[aria-label="Open timeline"]')!;
      await act(async () => {
        trigger.click();
      });

      expect(virtuosoSpy.initialTopMostItemIndex).toEqual({ index: 19, align: 'end' });

      await act(async () => {
        root.render(
          <ChatTimelinePanel
            items={turns20}
            activeMessageIndex={4}
            labels={labels}
            openLabel="Open timeline"
            closeLabel="Close timeline"
            currentLabel="Current"
            onSelectMessage={() => {}}
          />,
        );
      });

      expect(virtuosoSpy.scrollIntoView).toHaveBeenCalledWith(
        expect.objectContaining({ index: 2 }),
      );
    } finally {
      await act(async () => root.unmount());
      container.remove();
    }
  });

  it('defaults useChatTimelineScrollSync active snapshot to the latest message and resets per conversation', async () => {
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean })
      .IS_REACT_ACT_ENVIRONMENT = true;
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    const chatLabels = getMessages('en').chat;
    const sourceRef: { current: ActiveMessageIndexSource | null } = { current: null };

    function Harness({ conversationId, count }: { conversationId: string; count: number }) {
      const scrollRef = useRef<HTMLDivElement>(null);
      const msgs: Message[] = Array.from({ length: count }, (_, idx) => ({
        role: idx % 2 === 0 ? 'user' : 'assistant',
        timestamp: idx + 1,
        content: [{ type: 'text', text: `msg ${idx}` }],
      }));
      const result = useChatTimelineScrollSync({
        scrollRef,
        onChatViewportScroll: () => {},
        conversationId,
        messages: msgs,
        timelineItems: [],
        hasMore: false,
        loadingMore: false,
        loadMoreMessages: async () => {},
        readableHistoryReady: true,
        mediaSourceIndex: -1,
        mediaSourceKnown: false,
        mediaSourceNavigationKey: 'k',
        chatLabels,
      });
      sourceRef.current = result.activeMessageIndexSource;
      return <div ref={scrollRef} />;
    }

    try {
      await act(async () => {
        root.render(<Harness conversationId="conv-1" count={20} />);
      });
      expect(sourceRef.current?.getSnapshot()).toBe(19);

      await act(async () => {
        root.render(<Harness conversationId="conv-2" count={12} />);
      });
      expect(sourceRef.current?.getSnapshot()).toBe(11);
    } finally {
      await act(async () => root.unmount());
      container.remove();
    }
  });
});
