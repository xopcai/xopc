import { Component, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { Virtuoso, type VirtuosoHandle } from 'react-virtuoso';

import { chatScrollBehavior } from '@/features/chat/scroll/chat-scroll-geometry';
import { pauseChatTailFollowing, registerChatVirtualScroll } from '@/features/chat/scroll/chat-virtual-scroll';

export interface MessageRowDescriptor {
  key: string;
  index: number;
  aliases: number[];
  compactTop?: boolean;
  previousVisibleIndex?: number;
  previousMessageIndex?: number;
}

function MessageFooter({ context }: { context?: { footer: ReactNode } }) {
  return context?.footer;
}
const virtualComponents = { Footer: MessageFooter };
const INITIAL_OVERSCAN = { top: 240, bottom: 160 };
const HISTORY_OVERSCAN = { top: 800, bottom: 800 };
const PROGRESSIVE_OVERSCAN_ROW_THRESHOLD = 16;

type AnchorProps = {
  parent: HTMLElement;
  first: number;
  children: ReactNode;
};

function contentTop(row: HTMLElement) {
  const content = row.querySelector('[data-chat-time-separator]')?.nextElementSibling ?? row;
  return content.getBoundingClientRect().top;
}

// Virtuoso compensates the estimated prepend height before measuring the
// overscan. Keep the actual reading line fixed through those two commits.
class PrependAnchor extends Component<AnchorProps> {
  private cancel?: () => void;

  getSnapshotBeforeUpdate(previous: AnchorProps) {
    const { parent, first } = this.props;
    if (previous.first <= first || parent !== previous.parent) return null;
    const top = parent.getBoundingClientRect().top;
    for (const row of parent.querySelectorAll<HTMLElement>('[data-message-render-key]')) {
      const rect = row.getBoundingClientRect();
      if (rect.bottom > top && rect.top < top + parent.clientHeight) {
        return { key: row.dataset.messageRenderKey, top: contentTop(row) };
      }
    }
    return null;
  }

  componentDidUpdate(_previous: AnchorProps, _state: unknown, anchor: ReturnType<PrependAnchor['getSnapshotBeforeUpdate']>) {
    if (!anchor) return;
    this.cancel?.();
    const { parent } = this.props;
    const correct = () => {
      for (const row of parent.querySelectorAll<HTMLElement>('[data-message-render-key]')) {
        if (row.dataset.messageRenderKey !== anchor.key) continue;
        const delta = contentTop(row) - anchor.top;
        if (Math.abs(delta) > 0.5) parent.scrollTop += delta;
        break;
      }
    };
    let mutationFrame: number | null = null;
    const scheduleCorrect = () => {
      if (mutationFrame !== null) return;
      mutationFrame = requestAnimationFrame(() => {
        mutationFrame = null;
        correct();
      });
    };
    const observer = new MutationObserver(scheduleCorrect);
    observer.observe(parent, { childList: true, subtree: true, attributes: true, attributeFilter: ['style'] });
    let frame = requestAnimationFrame(() => {
      correct();
      frame = requestAnimationFrame(() => { correct(); cancel(); });
    });
    const controller = new AbortController();
    const cancel = () => {
      observer.disconnect();
      if (mutationFrame !== null) {
        cancelAnimationFrame(mutationFrame);
        mutationFrame = null;
      }
      cancelAnimationFrame(frame);
      controller.abort();
      this.cancel = undefined;
    };
    for (const event of ['wheel', 'touchmove', 'pointerdown', 'keydown', 'chat-scroll-reading']) {
      parent.addEventListener(event, cancel, { passive: true, signal: controller.signal });
    }
    this.cancel = cancel;
  }

  componentWillUnmount() { this.cancel?.(); }
  render() { return this.props.children; }
}

/** Keep selected history mounted as the user scrolls through the virtual window. */
export function VirtualMessageRows({ rows, scrollRef, renderRow, footer }: {
  rows: MessageRowDescriptor[];
  scrollRef: RefObject<HTMLDivElement | null>;
  footer: ReactNode;
  renderRow: (row: MessageRowDescriptor) => ReactNode;
}) {
  const handle = useRef<VirtuosoHandle>(null);
  const [parent, setParent] = useState<HTMLElement | undefined>(() => scrollRef.current ?? undefined);
  const startOverscan = rows.length > PROGRESSIVE_OVERSCAN_ROW_THRESHOLD ? INITIAL_OVERSCAN : HISTORY_OVERSCAN;
  const [baseOverscan, setBaseOverscan] = useState(startOverscan);
  const [selectionViewport, setSelectionViewport] = useState(startOverscan);
  const [position, setPosition] = useState({ rows, first: 1_000_000_000 });
  if (position.rows !== rows) {
    const previousFirst = position.rows[0]?.key;
    const prepended = previousFirst ? rows.findIndex(row => row.key === previousFirst) : 0;
    const removed = prepended < 0 && rows.length ? position.rows.findIndex(row => row.key === rows[0].key) : 0;
    setPosition({ rows, first: position.first - Math.max(0, prepended) + Math.max(0, removed) });
  }

  useLayoutEffect(() => {
    if (baseOverscan === HISTORY_OVERSCAN) return;
    let frameB: number | null = null;
    const frameA = requestAnimationFrame(() => {
      frameB = requestAnimationFrame(() => {
        setBaseOverscan(HISTORY_OVERSCAN);
        setSelectionViewport((current) => (
          current.top < HISTORY_OVERSCAN.top || current.bottom < HISTORY_OVERSCAN.bottom
            ? {
                top: Math.max(current.top, HISTORY_OVERSCAN.top),
                bottom: Math.max(current.bottom, HISTORY_OVERSCAN.bottom),
              }
            : current
        ));
      });
    });
    return () => {
      cancelAnimationFrame(frameA);
      if (frameB !== null) cancelAnimationFrame(frameB);
    };
  }, [baseOverscan]);

  useLayoutEffect(() => {
    const next = scrollRef.current ?? undefined;
    setParent(current => (current === next ? current : next));
  }, [scrollRef]);
  useLayoutEffect(() => {
    if (!parent) return;
    const revealOffset = (offset: number) => {
      if (offset < 0) return false;
      pauseChatTailFollowing(parent);
      handle.current?.scrollToIndex({ index: offset, align: 'start', offset: -16, behavior: 'auto' });
      return true;
    };
    return registerChatVirtualScroll(parent, {
      reveal: index => revealOffset(rows.findIndex(row => row.index === index || row.aliases.includes(index))),
      revealKey: key => revealOffset(rows.findIndex(row => row.key === key)),
      end: smooth => handle.current?.scrollToIndex({ index: 'LAST', align: 'end',
        // Virtuoso includes its Footer, but the outer list and scroll container own extra padding.
        offset: (parseFloat(getComputedStyle(parent).paddingBottom) || 0)
          + (parseFloat(getComputedStyle(parent.querySelector('[data-chat-virtualized]') ?? parent).paddingBottom) || 0),
        behavior: smooth && chatScrollBehavior() === 'smooth' ? 'smooth' : 'auto' }),
    });
  }, [parent, rows, position.first]);
  useLayoutEffect(() => {
    if (!parent) return;
    let selectionWindow: { start: number; end: number } | null = null;
    const update = () => {
      const selection = window.getSelection();
      const selected = Boolean(selection && !selection.isCollapsed && parent.contains(selection.anchorNode));
      if (!selected) selectionWindow = null;
      else {
        selectionWindow ??= { start: parent.scrollTop, end: parent.scrollTop };
        selectionWindow.start = Math.min(selectionWindow.start, parent.scrollTop);
        selectionWindow.end = Math.max(selectionWindow.end, parent.scrollTop);
      }
      // Retain the traversed window instead of mounting all unmeasured history.
      // Measuring the entire transcript on selection changes shifts disclosure controls.
      const top = baseOverscan.top + (selectionWindow ? parent.scrollTop - selectionWindow.start : 0);
      const bottom = baseOverscan.bottom + (selectionWindow ? selectionWindow.end - parent.scrollTop : 0);
      setSelectionViewport(previous => previous.top === top && previous.bottom === bottom
        ? previous : { top, bottom });
    };
    const onScroll = () => { if (selectionWindow !== null) update(); };
    document.addEventListener('selectionchange', update);
    parent.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      document.removeEventListener('selectionchange', update);
      parent.removeEventListener('scroll', onScroll);
    };
  }, [parent, baseOverscan]);

  if (!parent) return null;
  // During the unshift commit Virtuoso still supplies descriptors from the previous
  // range. Resolving their old indices against the new transcript measures unrelated rows.
  let currentByKey: Map<string, MessageRowDescriptor> | undefined;
  return <PrependAnchor parent={parent} first={position.first}>
    <Virtuoso ref={handle} customScrollParent={parent} data={rows}
      skipAnimationFrameInResizeObserver components={virtualComponents} context={{ footer }}
      firstItemIndex={position.first} initialTopMostItemIndex={{ index: rows.length - 1, align: 'end' }}
      defaultItemHeight={260} increaseViewportBy={selectionViewport}
      computeItemKey={(_index, row) => row.key}
      itemContent={(index, descriptor) => {
        let row = descriptor;
        if (rows[index - position.first] !== descriptor) {
          currentByKey ??= new Map(rows.map(item => [item.key, item]));
          row = currentByKey.get(descriptor.key) ?? descriptor;
        }
        return <div className={row === rows[0] ? undefined : row.compactTop ? 'pt-3' : 'pt-8'}>
          {renderRow(row)}
        </div>;
      }}
    />
  </PrependAnchor>;
}
