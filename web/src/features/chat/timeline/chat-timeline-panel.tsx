import * as Dialog from '@radix-ui/react-dialog';
import { History, Wrench, X } from 'lucide-react';
import { memo, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { Virtuoso, type VirtuosoHandle } from 'react-virtuoso';

import { Button } from '@/components/ui/button';
import { formatChatMessageTime } from '@/features/chat/messages/message-time';
import { chatScrollBehavior } from '@/features/chat/scroll/chat-scroll-geometry';
import type { SessionTimelineItem } from '@/features/chat/session/session-manager';
import type { ActiveMessageIndexSource } from '@/features/chat/use-chat-timeline-scroll-sync';

const noopSubscribe = () => () => {};
const PANEL_BOTTOM_SNAP_TURNS = 2;
import {
  activeTimelineIndex,
  buildTimeline,
  formatToolCount,
  type ChatTimelineLabels,
  type TimelineTurn,
} from '@/features/chat/timeline/chat-timeline-rail-model';
import { cn } from '@/lib/cn';

function TimelineRow({
  turn,
  active,
  labels,
  currentLabel,
  onSelect,
}: {
  turn: TimelineTurn;
  active: boolean;
  labels: ChatTimelineLabels;
  currentLabel: string;
  onSelect: () => void;
}) {
  const visibleTools = turn.tools.slice(0, 2);
  const visibleEvents = turn.events.slice(0, Math.max(0, 3 - visibleTools.length));
  const hiddenToolCount = Math.max(0, turn.tools.length - visibleTools.length);
  const hiddenEventCount = Math.max(0, turn.events.length - visibleEvents.length);
  const hiddenItemCount = hiddenToolCount + hiddenEventCount;

  return (
    <div>
      <button
        type="button"
        className={cn(
          'flex w-full min-w-0 items-start gap-3 border-b border-edge-subtle px-4 py-3 text-left transition-colors',
          'hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent',
          active && 'bg-accent-soft/70',
        )}
        onClick={onSelect}
      >
        <span
          className={cn(
            'mt-1 size-2.5 shrink-0 rounded-full border border-edge-strong bg-surface-panel',
            active && 'border-accent bg-accent',
          )}
          aria-hidden
        />
        <span className="min-w-0 flex-1">
          <span className="flex min-w-0 items-center gap-2">
            <span className="min-w-0 truncate text-sm font-medium text-fg">{turn.preview}</span>
            {active ? (
              <span className="shrink-0 rounded-full bg-accent px-1.5 py-0.5 text-[10px] font-medium text-on-accent">
                {currentLabel}
              </span>
            ) : null}
          </span>
          <span className="mt-1 flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-xs text-fg-muted">
            <span>{turn.title}</span>
            {turn.timestamp ? (
              <time suppressHydrationWarning dateTime={new Date(turn.timestamp).toISOString()}>
                {formatChatMessageTime(turn.timestamp)}
              </time>
            ) : null}
            {turn.tools.length > 0 ? (
              <span className="inline-flex items-center gap-1">
                <Wrench className="size-3.5 shrink-0" aria-hidden />
                {formatToolCount(turn.tools.length, labels)}
              </span>
            ) : null}
          </span>
          {visibleTools.length > 0 || turn.events.length > 0 ? (
            <span className="mt-2 flex min-w-0 flex-wrap gap-1.5">
              {visibleTools.map((tool) => (
                <span
                  key={tool.key}
                  className={cn(
                    'inline-flex max-w-[9rem] items-center gap-1 rounded-md bg-surface-hover px-1.5 py-0.5 text-[11px] text-fg-muted',
                    tool.running && 'text-accent-fg',
                  )}
                >
                  <Wrench className="size-3 shrink-0" aria-hidden />
                  <span className="truncate">{tool.label}</span>
                </span>
              ))}
              {visibleEvents.map((event) => (
                <span
                  key={event.key}
                  className="inline-flex max-w-[10rem] items-center gap-1 rounded-md bg-surface-hover px-1.5 py-0.5 text-[11px] text-fg-muted"
                >
                  <span className="size-1.5 shrink-0 rounded-full bg-current opacity-70" aria-hidden />
                  <span className="truncate">{event.label}</span>
                </span>
              ))}
              {hiddenItemCount > 0 ? (
                <span className="rounded-md bg-surface-hover px-1.5 py-0.5 text-[11px] text-fg-muted">
                  +{hiddenItemCount}
                </span>
              ) : null}
            </span>
          ) : null}
        </span>
      </button>
    </div>
  );
}

export const ChatTimelinePanel = memo(function ChatTimelinePanel({
  items,
  activeMessageIndex,
  activeMessageIndexOffset = 0,
  labels,
  openLabel,
  closeLabel,
  currentLabel,
  onSelectMessage,
}: {
  items: SessionTimelineItem[];
  activeMessageIndex: number | ActiveMessageIndexSource;
  activeMessageIndexOffset?: number;
  labels: ChatTimelineLabels;
  openLabel: string;
  closeLabel: string;
  currentLabel: string;
  onSelectMessage: (messageIndex: number) => void;
}) {
  const [open, setOpen] = useState(false);
  const virtuosoRef = useRef<VirtuosoHandle | null>(null);
  const wasOpenRef = useRef(false);
  const isSource = typeof activeMessageIndex !== 'number';
  const rawActiveIndex = useSyncExternalStore(
    isSource && open ? activeMessageIndex.subscribe : noopSubscribe,
    () => (isSource ? activeMessageIndex.getSnapshot() : activeMessageIndex),
    () => (isSource ? activeMessageIndex.getSnapshot() : activeMessageIndex),
  );
  const resolvedActiveMessageIndex = rawActiveIndex + activeMessageIndexOffset;
  const turns = useMemo(() => open ? buildTimeline(items, labels) : [], [items, labels, open]);
  const hasTimeline = useMemo(() => {
    let users = 0;
    return items.some(item => item.kind === 'turn' && item.role === 'user' && ++users >= 4);
  }, [items]);
  const activeIndex = turns.length > 0 ? activeTimelineIndex(turns, resolvedActiveMessageIndex) : 0;

  useEffect(() => {
    if (!open || turns.length === 0) {
      wasOpenRef.current = false;
      return;
    }
    if (!wasOpenRef.current) {
      wasOpenRef.current = true;
      return;
    }
    const handle = virtuosoRef.current;
    if (!handle) return;
    const behavior: 'auto' | 'smooth' = chatScrollBehavior() === 'smooth' ? 'smooth' : 'auto';
    if (activeIndex >= turns.length - 1) {
      handle.scrollToIndex({ index: turns.length - 1, align: 'end', behavior });
    } else {
      handle.scrollIntoView({ index: activeIndex, behavior });
    }
  }, [activeIndex, open, turns.length]);

  if (!hasTimeline) return null;

  const activeTurnId = turns[activeIndex]?.id;
  const initialVirtuosoLocation = turns.length > 0
    ? activeIndex >= turns.length - PANEL_BOTTOM_SNAP_TURNS
      ? { index: turns.length - 1, align: 'end' as const }
      : { index: activeIndex, align: 'center' as const }
    : 0;

  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Dialog.Trigger asChild>
        <Button
          type="button"
          variant="ghost"
          className="size-10 shrink-0 rounded-full p-0 sm:size-9 xl:@min-[59rem]/chat-viewport:hidden"
          aria-label={openLabel}
          title={openLabel}
        >
          <History className="size-[1.125rem]" strokeWidth={1.8} aria-hidden />
        </Button>
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className="xopc-dialog-overlay fixed inset-0 z-[80] bg-scrim/60" />
        <Dialog.Content
          className={cn(
            'xopc-dialog-content-pane fixed inset-x-2 bottom-[max(.5rem,env(safe-area-inset-bottom))] z-[90] flex h-[min(72dvh,34rem)] flex-col overflow-hidden',
            'rounded-2xl border border-edge bg-surface-overlay shadow-popover outline-none',
            'sm:left-auto sm:right-3 sm:w-[min(24rem,calc(100vw-1.5rem))]',
            'md:bottom-[max(1rem,env(safe-area-inset-bottom))] md:right-4 md:h-[min(calc(100dvh-6rem),40rem)]',
          )}
          aria-describedby={undefined}
        >
          <div className="flex min-w-0 shrink-0 items-center justify-between gap-3 border-b border-edge-subtle px-3.5 py-3">
            <Dialog.Title className="min-w-0 truncate text-base font-semibold text-fg">
              {labels.title}
            </Dialog.Title>
            <Dialog.Close asChild>
              <Button type="button" variant="ghost" className="size-8 shrink-0 p-0" aria-label={closeLabel}>
                <X className="size-4" strokeWidth={1.75} aria-hidden />
              </Button>
            </Dialog.Close>
          </div>
          <Virtuoso
            ref={virtuosoRef}
            className="min-h-0 flex-1"
            data={turns}
            initialTopMostItemIndex={initialVirtuosoLocation}
            computeItemKey={(_, turn) => turn.id}
            itemContent={(_, turn) => (
              <TimelineRow
                turn={turn}
                active={turn.id === activeTurnId}
                labels={labels}
                currentLabel={currentLabel}
                onSelect={() => {
                  onSelectMessage(turn.messageIndex);
                  setOpen(false);
                }}
              />
            )}
          />
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
});
