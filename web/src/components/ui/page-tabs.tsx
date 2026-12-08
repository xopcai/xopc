import type { LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import { useLayoutEffect, useRef, useState } from 'react';

import { SlidingIndicator, useSlidingIndicator } from '@/components/ui/sliding-indicator';

import { cn } from '@/lib/cn';
import { interaction } from '@/lib/interaction';

export type PageTabItem<T extends string> = {
  id: T;
  label: ReactNode;
  icon?: LucideIcon;
  count?: ReactNode;
  badge?: string;
  suffix?: ReactNode;
  title?: string;
};

type PageTabsDropPosition = 'before' | 'after';

export function PageTabs<T extends string>({
  items,
  activeTab,
  onChange,
  ariaLabel,
  tabIdPrefix,
  panelIdPrefix,
  orientation = 'horizontal',
  className,
  buttonClassName,
  selectedClassName = 'bg-surface-active text-fg',
  unselectedClassName = 'text-fg-muted hover:bg-surface-hover hover:text-fg',
  countClassName,
  scrollActiveIntoView = false,
  onReorder,
}: {
  items: readonly PageTabItem<T>[];
  activeTab: T;
  onChange: (tab: T) => void;
  ariaLabel: string;
  tabIdPrefix?: string;
  panelIdPrefix?: string;
  orientation?: 'horizontal' | 'vertical';
  className?: string;
  buttonClassName?: string;
  selectedClassName?: string;
  unselectedClassName?: string;
  countClassName?: string;
  scrollActiveIntoView?: boolean;
  onReorder?: (draggedId: T, targetId: T, position: PageTabsDropPosition) => void;
}) {
  const trackRef = useRef<HTMLElement>(null);
  const indicator = useSlidingIndicator(trackRef, '[role="tab"]', '[role="tab"][aria-selected="true"]');
  const [draggedId, setDraggedId] = useState<T | null>(null);
  const [dropTarget, setDropTarget] = useState<{ id: T; position: PageTabsDropPosition } | null>(null);

  useLayoutEffect(() => {
    const track = trackRef.current;
    if (!scrollActiveIntoView || !track || track.scrollWidth <= track.clientWidth) return;
    const active = track.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]');
    if (!active) return;
    const viewport = track.getBoundingClientRect();
    const tab = active.getBoundingClientRect();
    const offset = tab.left < viewport.left ? tab.left - viewport.left
      : tab.right > viewport.right ? tab.right - viewport.right : 0;
    if (offset) track.scrollBy({
      left: offset,
      behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth',
    });
  }, [activeTab, scrollActiveIntoView]);

  const clearDragState = () => {
    setDraggedId(null);
    setDropTarget(null);
  };

  return (
    <nav
      ref={trackRef}
      aria-label={ariaLabel}
      className={cn('relative isolate -mx-1 flex gap-1 overflow-x-auto overscroll-x-contain px-1 pb-1', className)}
      role="tablist"
      aria-orientation={orientation}
      onDragLeave={(event) => {
        if (!onReorder) return;
        const relatedTarget = event.relatedTarget;
        if (relatedTarget instanceof Node && event.currentTarget.contains(relatedTarget)) return;
        setDropTarget(null);
      }}
      onKeyDown={(event) => {
        const previousKey = orientation === 'vertical' ? 'ArrowUp' : 'ArrowLeft';
        const nextKey = orientation === 'vertical' ? 'ArrowDown' : 'ArrowRight';
        if (![previousKey, nextKey, 'Home', 'End'].includes(event.key)) return;
        if (!items.length) return;
        event.preventDefault();
        const currentIndex = items.findIndex((item) => item.id === activeTab);
        const nextIndex = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1
          : (Math.max(0, currentIndex) + (event.key === nextKey ? 1 : -1) + items.length) % items.length;
        onChange(items[nextIndex].id);
        const next = event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]')[nextIndex];
        next?.focus({ preventScroll: scrollActiveIntoView });
        if (!scrollActiveIntoView) next?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      }}
    >
      <SlidingIndicator bounds={indicator} className={cn('rounded-lg', buttonClassName, selectedClassName)} />
      {items.map(({ id, icon: Icon, label, count, badge, suffix, title }) => {
        const selected = id === activeTab;
        const dragging = draggedId === id;
        const dropBefore = dropTarget?.id === id && dropTarget.position === 'before';
        const dropAfter = dropTarget?.id === id && dropTarget.position === 'after';
        return (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={selected}
            tabIndex={selected ? 0 : -1}
            id={tabIdPrefix ? `${tabIdPrefix}-${id}` : undefined}
            aria-controls={panelIdPrefix ? `${panelIdPrefix}-${id}` : undefined}
            aria-grabbed={onReorder ? dragging : undefined}
            draggable={Boolean(onReorder)}
            title={title}
            className={cn(
              'touch-target relative z-[1] inline-flex shrink-0 items-center gap-1.5 rounded-lg px-3 py-2 text-sm font-medium transition-colors',
              'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent',
              interaction.press,
              selected ? selectedClassName : unselectedClassName,
              onReorder && 'cursor-grab active:cursor-grabbing',
              dragging && 'scale-[0.98] border border-edge bg-surface-active/60 opacity-55 shadow-surface',
              (dropBefore || dropAfter) && !dragging && 'bg-surface-hover text-fg',
              buttonClassName,
            )}
            style={selected && indicator ? { backgroundColor: 'transparent', borderColor: 'transparent', boxShadow: 'none' } : undefined}
            onClick={() => onChange(id)}
            onDragStart={(event) => {
              if (!onReorder) return;
              setDraggedId(id);
              setDropTarget(null);
              event.dataTransfer.effectAllowed = 'move';
              event.dataTransfer.setData('text/plain', id);
            }}
            onDragOver={(event) => {
              if (!onReorder || !draggedId) return;
              if (draggedId === id) {
                setDropTarget(null);
                return;
              }
              event.preventDefault();
              event.dataTransfer.dropEffect = 'move';
              const rect = event.currentTarget.getBoundingClientRect();
              const position: PageTabsDropPosition = event.clientX < rect.left + rect.width / 2 ? 'before' : 'after';
              setDropTarget((current) => (
                current?.id === id && current.position === position
                  ? current
                  : { id, position }
              ));
            }}
            onDrop={(event) => {
              if (!onReorder || !draggedId || draggedId === id) return;
              event.preventDefault();
              onReorder(draggedId, id, dropTarget?.id === id ? dropTarget.position : 'before');
              clearDragState();
            }}
            onDragEnd={clearDragState}
          >
            {dropBefore ? (
              <span className="pointer-events-none absolute -left-0.5 top-1/2 h-5 w-0.5 -translate-y-1/2 rounded-full bg-accent shadow-[0_0_0_2px_var(--color-surface-panel)]" aria-hidden />
            ) : null}
            {Icon ? <Icon className="size-3.5 shrink-0" strokeWidth={1.75} aria-hidden /> : null}
            <span>{label}</span>
            {badge ? (
              <span className="rounded-full bg-accent-soft px-1.5 py-0.5 text-[10px] font-medium leading-none text-accent-fg">
                {badge}
              </span>
            ) : null}
            {count !== undefined && count !== null ? (
              <span className={cn('rounded-full bg-surface-hover px-1.5 py-0.5 text-xs tabular-nums text-fg-muted', countClassName)}>
                {count}
              </span>
            ) : null}
            {suffix}
            {dropAfter ? (
              <span className="pointer-events-none absolute -right-0.5 top-1/2 h-5 w-0.5 -translate-y-1/2 rounded-full bg-accent shadow-[0_0_0_2px_var(--color-surface-panel)]" aria-hidden />
            ) : null}
          </button>
        );
      })}
    </nav>
  );
}
