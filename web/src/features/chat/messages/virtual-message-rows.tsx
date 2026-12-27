import { Component, startTransition, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
import { Virtuoso, type ListProps, type VirtuosoHandle } from 'react-virtuoso';

import { chatScrollBehavior, chatScrollTopInset, scrollChatToEnd } from '@/features/chat/scroll/chat-scroll-geometry';
import { notifyChatVirtualScrollMounted, pauseChatTailFollowing, registerChatVirtualScroll } from '@/features/chat/scroll/chat-virtual-scroll';

import { LongHistoryTail, MeasuringChatTail } from './measuring-chat-tail';

export interface MessageRowDescriptor {
  key: string;
  index: number;
  aliases: number[];
  compactTop?: boolean;
  longAnswer?: boolean;
  toolAnswer?: boolean;
  previousVisibleIndex?: number;
  previousMessageIndex?: number;
}

function MessageFooter({ context }: { context?: { footer: ReactNode } }) {
  return context?.footer;
}

type ListContext = { footer: ReactNode; seed?: { count: number; visible: number } };

// Virtuoso initially reports an empty range until its custom scroll parent
// is measured. Mount the keyed tail items in that first commit, with the
// same estimated space above them as the measured window will have.
function TailList({ context, children, style, ...props }: ListProps & { context: ListContext }) {
  const seed = context.seed;
  if (seed && Array.isArray(children) && children.length === seed.count
    && !style?.paddingTop && Number(style?.paddingBottom) > 0) {
    return <div {...props} style={{ ...style, paddingTop: (seed.count - seed.visible) * ESTIMATED_ROW_HEIGHT, paddingBottom: 0 }}>
      {children.slice(-seed.visible)}
    </div>;
  }
  return <div {...props} style={style}>{children}</div>;
}

// Delay expensive bubble creation until TailList has selected its children.
function Row({ row, renderRow }: { row: MessageRowDescriptor; renderRow: (r: MessageRowDescriptor) => ReactNode }) {
  return renderRow(row);
}

const virtualComponents = { Footer: MessageFooter };
const seededComponents = { ...virtualComponents, List: TailList };
// initialItemCount allocates an element per descriptor, even for skipped rows.
const MAX_INITIAL_ITEMS = 64;
const ESTIMATED_ROW_HEIGHT = 210;
const INITIAL_OVERSCAN = { top: 240, bottom: 160 };
const LONG_TAIL_OVERSCAN = { top: 0, bottom: INITIAL_OVERSCAN.bottom };
const HISTORY_OVERSCAN = { top: 800, bottom: 800 };
const PROGRESSIVE_OVERSCAN_ROW_THRESHOLD = 6;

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
// overscan. Keep the actual reading line fixed until the measurements settle.
class PrependAnchor extends Component<AnchorProps> {
  private cancel?: () => void;

  getSnapshotBeforeUpdate(previous: AnchorProps) {
    const { parent, first } = this.props;
    if (previous.first <= first || parent !== previous.parent) return null;
    const top = parent.getBoundingClientRect().top;
    for (const row of parent.querySelectorAll<HTMLElement>('[data-message-render-key]')) {
      const rect = row.getBoundingClientRect();
      if (rect.bottom > top && rect.top < top + parent.clientHeight) {
        return { row, key: row.dataset.messageRenderKey, top: contentTop(row) };
      }
    }
    return null;
  }

  componentDidUpdate(_previous: AnchorProps, _state: unknown, anchor: ReturnType<PrependAnchor['getSnapshotBeforeUpdate']>) {
    if (!anchor) return;
    this.cancel?.();
    const { parent } = this.props;
    let row: HTMLElement | undefined = anchor.row;
    let remaining = 8;
    let stable = 0;
    const correct = () => {
      if (!row || !parent.contains(row) || row.dataset.messageRenderKey !== anchor.key) {
        row = Array.from(parent.querySelectorAll<HTMLElement>('[data-message-render-key]'))
          .find(candidate => candidate.dataset.messageRenderKey === anchor.key);
      }
      if (!row) return;
      const delta = contentTop(row) - anchor.top;
      if (Math.abs(delta) > 0.5) {
        stable = 0;
        parent.scrollTop += delta;
      }
    };
    // A second overscan measurement can land after the second frame. Correct
    // before paint, then release after two quiet frames or any new input.
    const observer = new MutationObserver(correct);
    const list = anchor.row.closest('[data-item-index]')?.parentElement;
    if (list) observer.observe(list, { childList: true, attributes: true, attributeFilter: ['style'] });
    const check = () => {
      stable++;
      correct();
      if (--remaining === 0 || stable >= 2) cancel();
      else frame = requestAnimationFrame(check);
    };
    let frame = requestAnimationFrame(check);
    const controller = new AbortController();
    const cancel = () => {
      observer.disconnect();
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
export function VirtualMessageRows({ rows, scrollRef, renderRow, footer, initialHeights }: {
  rows: MessageRowDescriptor[];
  scrollRef: RefObject<HTMLDivElement | null>;
  footer: ReactNode;
  renderRow: (row: MessageRowDescriptor) => ReactNode;
  initialHeights?: number[];
}) {
  const handle = useRef<VirtuosoHandle>(null);
  const [parent, setParent] = useState<HTMLElement | undefined>(() => scrollRef.current ?? undefined);
  // A long final answer commonly fills the whole viewport. Seed this
  // estimate only once so appends and prepends retain measured heights.
  const [initialWindow] = useState(() => {
    if (initialHeights?.length === rows.length && rows.length > 0) return;
    const last = rows.at(-1);
    if (rows.length > MAX_INITIAL_ITEMS || (!last?.longAnswer && !last?.toolAnswer)) return;
    // A collapsed tool log may leave several earlier messages visible.
    const visible = last.longAnswer ? 1 : Math.min(rows.length, PROGRESSIVE_OVERSCAN_ROW_THRESHOLD);
    return { key: last.key, count: rows.length, visible };
  });
  const [initialTail] = useState(() => {
    if (initialHeights?.length === rows.length && rows.length > 0) {
      return {
        key: rows.at(-1)!.key,
        heights: initialHeights,
        total: initialHeights.reduce((sum, height) => sum + height, 0),
        measuredTransition: true,
      };
    }
    const last = rows.at(-1);
    if (!last?.longAnswer) return;
    const heights = rows.map(row => row === last ? 1200 : ESTIMATED_ROW_HEIGHT);
    return {
      key: last.key,
      heights,
      total: heights.reduce((sum, height) => sum + height, 0),
      measuredTransition: false,
    };
  });
  const startOverscan = !initialTail?.measuredTransition && (initialTail || rows.length > PROGRESSIVE_OVERSCAN_ROW_THRESHOLD)
    ? INITIAL_OVERSCAN : HISTORY_OVERSCAN;
  const [baseOverscan, setBaseOverscan] = useState(startOverscan);
  const [selectionExtra, setSelectionExtra] = useState({ top: 0, bottom: 0 });
  const [position, setPosition] = useState({ rows, first: 1_000_000_000 });
  if (position.rows !== rows) {
    const previousFirst = position.rows[0]?.key;
    const prepended = previousFirst ? rows.findIndex(row => row.key === previousFirst) : 0;
    const removed = prepended < 0 && rows.length ? position.rows.findIndex(row => row.key === rows[0].key) : 0;
    setPosition({ rows, first: position.first - Math.max(0, prepended) + Math.max(0, removed) });
  }

  useLayoutEffect(() => {
    if (baseOverscan === HISTORY_OVERSCAN) return;
    // Do not measure older rows while the last Markdown block expands.
    let remaining = initialTail ? 5 : 2;
    const advance = () => {
      if (--remaining) frame = requestAnimationFrame(advance);
      else if (initialTail) startTransition(() => setBaseOverscan(HISTORY_OVERSCAN));
      else setBaseOverscan(HISTORY_OVERSCAN);
    };
    let frame = requestAnimationFrame(advance);
    return () => cancelAnimationFrame(frame);
  }, [baseOverscan, initialTail]);

  // An ancestor ref attaches after child layout effects on a simultaneous mount.
  useEffect(() => {
    const next = scrollRef.current ?? undefined;
    setParent(current => (current === next ? current : next));
  }, [scrollRef]);
  useLayoutEffect(() => {
    if (!parent) return;
    const revealOffset = (offset: number) => {
      if (offset < 0) return false;
      pauseChatTailFollowing(parent);
      handle.current?.scrollToIndex({
        index: offset,
        align: 'start',
        offset: -chatScrollTopInset(parent, 16),
        behavior: 'auto',
      });
      return true;
    };
    return registerChatVirtualScroll(parent, {
      reveal: index => revealOffset(rows.findIndex(row => row.index === index || row.aliases.includes(index))),
      revealKey: key => revealOffset(rows.findIndex(row => row.key === key)),
      end: smooth => {
        const lastItemIndex = position.first + rows.length - 1;
        const lastMounted = rows.length > 0 && Boolean(parent.querySelector(`[data-item-index="${lastItemIndex}"]`));
        // When the tail item is already mounted and following instantaneously,
        // snap directly to DOM scrollHeight so Virtuoso's stale sizeTree cannot seek upward.
        if (!smooth && lastMounted) {
          scrollChatToEnd(parent);
          return;
        }
        handle.current?.scrollToIndex({ index: 'LAST', align: 'end',
          // Virtuoso includes its Footer, but the outer list and scroll container own extra padding.
          offset: (parseFloat(getComputedStyle(parent).paddingBottom) || 0)
            + (parseFloat(getComputedStyle(parent.querySelector('[data-chat-virtualized]') ?? parent).paddingBottom) || 0),
          behavior: smooth && chatScrollBehavior() === 'smooth' ? 'smooth' : 'auto' });
      },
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
      const top = selectionWindow ? parent.scrollTop - selectionWindow.start : 0;
      const bottom = selectionWindow ? selectionWindow.end - parent.scrollTop : 0;
      setSelectionExtra(previous => previous.top === top && previous.bottom === bottom
        ? previous : { top, bottom });
    };
    const onScroll = () => { if (selectionWindow !== null) update(); };
    document.addEventListener('selectionchange', update);
    parent.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      document.removeEventListener('selectionchange', update);
      parent.removeEventListener('scroll', onScroll);
    };
  }, [parent]);

  // Seed the scroller height before Virtuoso reads the parent. Otherwise it
  // mounts the first rows, discards them and only then measures the tail.
  // Virtuoso replaces the estimate with the measured height after mount.
  useLayoutEffect(() => {
    if (!parent) return;
    parent.scrollTop = parent.scrollHeight;
    notifyChatVirtualScrollMounted(parent);
  }, [parent]);

  const seed = baseOverscan === INITIAL_OVERSCAN && rows.length === initialWindow?.count
    && rows.at(-1)?.key === initialWindow.key ? initialWindow : undefined;
  const listContext = useMemo<ListContext>(() => ({ footer, seed }), [footer, seed]);
  const virtuosoStyle = useMemo(
    () => ({ height: initialTail?.total ?? rows.length * ESTIMATED_ROW_HEIGHT }),
    [initialTail, rows.length],
  );
  if (!parent) return null;
  const selectionViewport = selectionExtra.top || selectionExtra.bottom
    ? { top: baseOverscan.top + selectionExtra.top, bottom: baseOverscan.bottom + selectionExtra.bottom }
    : initialTail && baseOverscan === INITIAL_OVERSCAN ? LONG_TAIL_OVERSCAN : baseOverscan;
  // During the unshift commit Virtuoso still supplies descriptors from the previous
  // range. Resolving their old indices against the new transcript measures unrelated rows.
  let currentByKey: Map<string, MessageRowDescriptor> | undefined;
  return <MeasuringChatTail value={baseOverscan === INITIAL_OVERSCAN}>
    <PrependAnchor parent={parent} first={position.first}>
      <Virtuoso ref={handle} customScrollParent={parent} data={rows}
        skipAnimationFrameInResizeObserver components={initialWindow ? seededComponents : virtualComponents}
        initialItemCount={initialWindow?.count ?? 0}
        context={listContext}
        firstItemIndex={position.first}
        style={virtuosoStyle}
        heightEstimates={initialTail?.heights}
        defaultItemHeight={initialTail ? undefined : ESTIMATED_ROW_HEIGHT} increaseViewportBy={selectionViewport}
        computeItemKey={(_index, row) => row.key}
        itemContent={(index, descriptor) => {
          let row = descriptor;
          if (rows[index - position.first] !== descriptor) {
            currentByKey ??= new Map(rows.map(item => [item.key, item]));
            row = currentByKey.get(descriptor.key) ?? descriptor;
          }
          return <div className={row === rows[0] ? undefined : row.compactTop ? 'pt-3' : 'pt-8'}>
            <LongHistoryTail value={baseOverscan === INITIAL_OVERSCAN && !initialTail?.measuredTransition && row.key === initialTail?.key}>
              {initialWindow ? <Row row={row} renderRow={renderRow} /> : renderRow(row)}
            </LongHistoryTail>
          </div>;
        }}
      />
    </PrependAnchor>
  </MeasuringChatTail>;
}
