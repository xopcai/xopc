import { Wrench } from 'lucide-react';
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { Virtuoso, type VirtuosoHandle } from 'react-virtuoso';

import type { SessionTimelineItem } from '@/features/chat/session/session-manager';
import type { ActiveMessageIndexSource } from '@/features/chat/use-chat-timeline-scroll-sync';
import { formatChatMessageTime } from '@/features/chat/messages/message-time';
import { chatScrollBehavior } from '@/features/chat/scroll/chat-scroll-geometry';

import {
  activeTimelineIndex,
  createTimelineBuilder,
  formatToolCount,
  type ChatTimelineLabels,
  type TimelineTurn,
} from '@/features/chat/timeline/chat-timeline-rail-model';
import { cn } from '@/lib/cn';

const noopSubscribe = () => () => {};
const TICK_SCROLL_MARGIN_PX = 42;
const RAIL_BOTTOM_SNAP_TURNS = 4;

function scrollElementTo(container: HTMLElement, top: number, instant: boolean) {
  if (instant || chatScrollBehavior() === 'auto' || typeof container.scrollTo !== 'function') {
    container.scrollTop = top;
    return;
  }
  container.scrollTo({ top, behavior: 'smooth' });
}

function scrollRailTickIntoView(
  container: HTMLElement,
  index: number,
  total: number,
  instant: boolean,
) {
  const maxScrollTop = Math.max(0, container.scrollHeight - container.clientHeight);
  if (maxScrollTop <= 0) return;

  if (index >= total - 1) {
    if (Math.abs(maxScrollTop - container.scrollTop) > 0.5) {
      scrollElementTo(container, maxScrollTop, instant);
    }
    return;
  }

  const tick = container.querySelector<HTMLElement>(`[data-timeline-turn-index="${index}"]`);
  if (!tick) return;

  const containerRect = container.getBoundingClientRect();
  const tickRect = tick.getBoundingClientRect();
  let tickTop: number;
  let tickBottom: number;
  if (containerRect.height > 0 && tickRect.height > 0) {
    tickTop = container.scrollTop + (tickRect.top - containerRect.top);
    tickBottom = tickTop + tickRect.height;
  } else {
    tickTop = tick.offsetTop;
    tickBottom = tick.offsetTop + (tick.offsetHeight || 14);
  }

  const margin = Math.min(TICK_SCROLL_MARGIN_PX, container.clientHeight * 0.2);
  const viewTop = container.scrollTop;
  const viewBottom = viewTop + container.clientHeight;

  let nextScrollTop: number | null = null;
  if (tickTop < viewTop + margin) {
    nextScrollTop = Math.max(0, tickTop - margin);
  } else if (tickBottom > viewBottom - margin) {
    nextScrollTop = Math.min(maxScrollTop, tickBottom + margin - container.clientHeight);
  }

  if (nextScrollTop !== null && Math.abs(nextScrollTop - container.scrollTop) > 0.5) {
    scrollElementTo(container, nextScrollTop, instant);
  }
}

function tickClass(opts: {
  active: boolean;
  scrubbing: boolean;
  distance: number;
}): string {
  const { active, scrubbing, distance } = opts;
  if (!scrubbing) {
    return active ? 'w-3.5 bg-accent' : 'w-2 bg-edge-strong/45';
  }
  if (distance === 0) return 'w-7 bg-fg';
  if (distance === 1) return 'w-5 bg-fg-muted';
  if (distance === 2) return 'w-4 bg-edge-strong/70';
  if (distance === 3) return 'w-3 bg-edge-strong/55';
  return active ? 'w-3.5 bg-accent' : 'w-2 bg-edge-strong/45';
}

function TimelinePreviewCard({
  turn,
  labels,
  offsetY,
}: {
  turn: TimelineTurn;
  labels: ChatTimelineLabels;
  offsetY: number | null;
}) {
  const visibleTools = turn.tools.slice(0, 3);
  const hiddenToolCount = Math.max(0, turn.tools.length - visibleTools.length);
  const visibleEvents = turn.events.slice(0, Math.max(0, 3 - visibleTools.length));
  const hiddenEventCount = Math.max(0, turn.events.length - visibleEvents.length);
  const hiddenItemCount = hiddenToolCount + hiddenEventCount;
  const hasDetails = turn.tools.length > 0 || turn.events.length > 0;

  return (
    <div
      data-timeline-preview-card
      className="pointer-events-auto absolute left-full z-[100] -translate-y-1/2 pl-2 transition-[top] duration-75 ease-out motion-reduce:transition-none"
      style={{ top: offsetY !== null ? `${offsetY}px` : '50%' }}
    >
      <div
        className={cn(
          'w-[min(25rem,calc(100vw-8rem))]',
          'rounded-2xl border border-edge bg-surface-overlay p-3 text-left shadow-popover backdrop-blur',
        )}
      >
        {turn.timestamp ? (
          <div className="mb-1 flex min-w-0 justify-end text-xs">
            <time
              suppressHydrationWarning
              className="shrink-0 tabular-nums text-fg-disabled"
              dateTime={new Date(turn.timestamp).toISOString()}
            >
              {formatChatMessageTime(turn.timestamp)}
            </time>
          </div>
        ) : null}
        <div className="min-w-0 text-sm font-semibold leading-5 text-fg">
          <span className="line-clamp-1">{turn.preview}</span>
        </div>
        {!hasDetails ? (
          <div className="mt-1 text-xs leading-5 text-fg-muted">{turn.title}</div>
        ) : null}
        <div className="mt-2.5 flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5 text-xs text-fg-subtle">
          {turn.tools.length > 0 ? (
            <span className="inline-flex items-center gap-1.5">
              <Wrench className="size-3.5 shrink-0" aria-hidden />
              <span>{formatToolCount(turn.tools.length, labels)}</span>
            </span>
          ) : (
            <span>{turn.title}</span>
          )}
          {visibleTools.map((tool) => (
            <span
              key={tool.key}
              className={cn(
                'inline-flex min-w-0 max-w-[9rem] items-center gap-1.5',
                tool.running && 'text-accent',
              )}
            >
              <Wrench className="size-3.5 shrink-0" aria-hidden />
              <span className="truncate">{tool.label}</span>
            </span>
          ))}
          {visibleEvents.map((event) => (
            <span
              key={event.key}
              className={cn(
                'inline-flex min-w-0 max-w-[10rem] items-center gap-1.5',
                event.tone === 'branch' && 'text-accent',
                event.tone === 'compaction' && 'text-fg-muted',
              )}
            >
              <span className="size-1.5 shrink-0 rounded-full bg-current opacity-70" aria-hidden />
              <span className="truncate">{event.label}</span>
            </span>
          ))}
          {hiddenItemCount > 0 ? <span>+{hiddenItemCount}</span> : null}
        </div>
      </div>
    </div>
  );
}

export const ChatTimelineRail = memo(function ChatTimelineRail({
  items,
  activeMessageIndex,
  activeMessageIndexOffset = 0,
  labels,
  onSelectMessage,
}: {
  items: SessionTimelineItem[];
  activeMessageIndex: number | ActiveMessageIndexSource;
  activeMessageIndexOffset?: number;
  labels: ChatTimelineLabels;
  onSelectMessage: (messageIndex: number) => void;
}) {
  const [build] = useState(createTimelineBuilder);
  const turns = useMemo(() => build(items, labels), [items, labels, build]);
  const [previewTurnId, setPreviewTurnId] = useState<string | null>(null);
  const [previewOffsetY, setPreviewOffsetY] = useState<number | null>(null);
  const railRef = useRef<HTMLElement | null>(null);
  const railInnerRef = useRef<HTMLDivElement | null>(null);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const virtuosoRef = useRef<VirtuosoHandle | null>(null);
  const pointerInsideRailRef = useRef(false);
  const scrubbingRef = useRef(false);
  const lastTimelineSyncRef = useRef<{ timelineKey: string | null; windowed: boolean }>({
    timelineKey: null,
    windowed: false,
  });
  const isSource = typeof activeMessageIndex !== 'number';
  // Moving from a question to its reply leaves the same tick selected.
  const readTurn = () => activeTimelineIndex(turns,
    (isSource ? activeMessageIndex.getSnapshot() : activeMessageIndex) + activeMessageIndexOffset);
  const activeIndex = useSyncExternalStore(
    isSource && turns.length >= 4 ? activeMessageIndex.subscribe : noopSubscribe,
    readTurn, readTurn,
  );
  const visible = turns.length >= 4;
  const windowed = turns.length > 80;
  const timelineKey = visible ? turns[0].id : null;
  const previewIndex = previewTurnId ? turns.findIndex(turn => turn.id === previewTurnId) : -1;
  const scrubbing = previewIndex >= 0;
  scrubbingRef.current = scrubbing;

  const clearPreview = () => {
    setPreviewTurnId(null);
    setPreviewOffsetY(null);
  };

  const handlePreviewTurn = (turnId: string, target: HTMLElement | null) => {
    setPreviewTurnId(turnId);
    const container = railInnerRef.current;
    if (!container || !target) return;
    const containerRect = container.getBoundingClientRect();
    if (containerRect.height <= 0) return;
    const targetRect = target.getBoundingClientRect();
    const centerY = targetRect.top - containerRect.top + targetRect.height / 2;
    setPreviewOffsetY(Math.min(Math.max(centerY, 0), containerRect.height));
  };

  useEffect(() => {
    if (!previewTurnId) return undefined;

    const onPointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Node)) return;
      if (!railRef.current?.contains(target)) clearPreview();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') clearPreview();
    };

    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [previewTurnId]);

  useLayoutEffect(() => {
    if (!visible) {
      lastTimelineSyncRef.current = { timelineKey: null, windowed: false };
      return;
    }

    const isNewTimeline =
      lastTimelineSyncRef.current.timelineKey !== timelineKey ||
      lastTimelineSyncRef.current.windowed !== windowed;
    lastTimelineSyncRef.current = { timelineKey, windowed };

    if (!isNewTimeline && (scrubbingRef.current || pointerInsideRailRef.current)) {
      return;
    }

    if (!windowed) {
      const container = scrollContainerRef.current;
      if (!container) return;
      if (isNewTimeline) {
        container.scrollTop = Math.max(0, container.scrollHeight - container.clientHeight);
      }
      scrollRailTickIntoView(container, activeIndex, turns.length, isNewTimeline);
      return;
    }

    if (isNewTimeline) return;

    const handle = virtuosoRef.current;
    if (!handle) return;
    const behavior: 'auto' | 'smooth' = chatScrollBehavior() === 'smooth' ? 'smooth' : 'auto';
    if (activeIndex >= turns.length - 1) {
      handle.scrollToIndex({ index: turns.length - 1, align: 'end', behavior });
    } else {
      handle.scrollIntoView({
        index: activeIndex,
        behavior,
        calculateViewLocation: ({
          itemTop,
          itemBottom,
          viewportTop,
          viewportBottom,
          locationParams,
        }) => {
          const margin = Math.min(TICK_SCROLL_MARGIN_PX, (viewportBottom - viewportTop) * 0.2);
          if (itemTop < viewportTop + margin) {
            return { ...locationParams, align: 'start', offset: -margin };
          }
          if (itemBottom > viewportBottom - margin) {
            return { ...locationParams, align: 'end', offset: margin };
          }
          return null;
        },
      });
    }
  }, [activeIndex, timelineKey, turns.length, visible, windowed]);

  if (!visible) return null;

  const activeTurnId = turns[activeIndex].id;
  const previewTurn = turns[previewIndex];
  const selectedTurnIndex = scrubbing ? previewIndex : activeIndex;
  const selectedTurnId = turns[selectedTurnIndex].id;
  const Tick = windowed ? 'div' : 'li';
  const initialVirtuosoLocation = activeIndex >= turns.length - RAIL_BOTTOM_SNAP_TURNS
    ? { index: turns.length - 1, align: 'end' as const }
    : { index: activeIndex, align: 'center' as const };
  const renderTick = (index: number, turn: TimelineTurn) => {
    const active = turn.id === selectedTurnId;
    const distance = Math.abs(index - selectedTurnIndex);
    return (
      <Tick
        key={turn.id}
        data-timeline-turn-index={index}
        className="group relative flex h-3.5 w-full shrink-0 items-center justify-start"
        onMouseEnter={(event) => handlePreviewTurn(turn.id, event.currentTarget)}
        onFocus={(event) => handlePreviewTurn(turn.id, event.currentTarget)}
      >
        <button
          type="button"
          className={cn(
            'flex h-3.5 w-full items-center justify-start rounded-sm pl-4 pr-1',
            'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent',
          )}
          onClick={() => onSelectMessage(turn.messageIndex)}
          aria-label={`${turn.title}: ${turn.preview}`}
        >
          <span
            className={cn(
              'block h-0.5 rounded-full transition-[width,background-color] duration-150 ease-out',
              tickClass({ active, scrubbing, distance }),
              'group-hover:bg-fg',
            )}
            aria-hidden
          />
        </button>
      </Tick>
    );
  };

  return (
    <aside
      ref={railRef}
      className="pointer-events-auto flex max-h-full w-12 shrink-0 items-center overflow-visible py-4"
      aria-label={labels.title}
      onMouseEnter={() => {
        pointerInsideRailRef.current = true;
      }}
      onMouseLeave={() => {
        pointerInsideRailRef.current = false;
        clearPreview();
      }}
      onBlur={(event) => {
        const next = event.relatedTarget;
        if (!(next instanceof Node) || !event.currentTarget.contains(next)) {
          clearPreview();
        }
      }}
    >
      <div
        ref={railInnerRef}
        className="relative z-[90] flex max-h-full min-h-0 w-full flex-col justify-center overflow-visible"
      >
        {windowed ? (
          <Virtuoso
            key={timelineKey}
            ref={virtuosoRef}
            className="chat-timeline-scroll h-[min(32rem,calc(100dvh-10rem))]"
            data={turns}
            initialTopMostItemIndex={initialVirtuosoLocation}
            increaseViewportBy={140}
            computeItemKey={(_, turn) => turn.id}
            itemContent={renderTick}
          />
        ) : (
          <div
            ref={scrollContainerRef}
            className="chat-timeline-scroll flex min-h-0 w-full flex-col"
          >
            <ol
              className="my-auto flex w-full shrink-0 flex-col items-start py-1"
              onMouseEnter={() => setPreviewTurnId((current) => current ?? activeTurnId ?? null)}
            >
              {turns.map((turn, index) => renderTick(index, turn))}
            </ol>
          </div>
        )}
        {previewTurn ? (
          <TimelinePreviewCard
            turn={previewTurn}
            labels={labels}
            offsetY={previewOffsetY}
          />
        ) : null}
      </div>
    </aside>
  );
});
