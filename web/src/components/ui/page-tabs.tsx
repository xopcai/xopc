import type { LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import { useLayoutEffect, useRef } from 'react';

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
  separatorBefore?: boolean;
  pushEnd?: boolean;
};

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
}) {
  const trackRef = useRef<HTMLElement>(null);
  const indicator = useSlidingIndicator(trackRef, '[role="tab"]', '[role="tab"][aria-selected="true"]');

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

  return (
    <nav
      ref={trackRef}
      aria-label={ariaLabel}
      className={cn('relative isolate -mx-1 flex gap-1 overflow-x-auto overscroll-x-contain px-1 pb-1', className)}
      role="tablist"
      aria-orientation={orientation}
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
      {items.map(({ id, icon: Icon, label, count, badge, suffix, title, separatorBefore, pushEnd }) => {
        const selected = id === activeTab;
        const button = (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={selected}
            tabIndex={selected ? 0 : -1}
            id={tabIdPrefix ? `${tabIdPrefix}-${id}` : undefined}
            aria-controls={panelIdPrefix ? `${panelIdPrefix}-${id}` : undefined}
            title={title}
            className={cn(
              'touch-target relative z-[1] inline-flex shrink-0 items-center gap-1.5 rounded-lg px-3 py-2 text-sm font-medium transition-colors',
              'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent',
              interaction.press,
              selected ? selectedClassName : unselectedClassName,
              !separatorBefore && pushEnd && 'ml-auto',
              buttonClassName,
            )}
            style={selected && indicator ? { backgroundColor: 'transparent', borderColor: 'transparent', boxShadow: 'none' } : undefined}
            onClick={() => onChange(id)}
          >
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
          </button>
        );
        if (!separatorBefore) return button;
        return (
          <span
            key={id}
            className={cn('inline-flex shrink-0 items-center gap-1 border-l border-edge pl-2', pushEnd && 'ml-auto')}
          >
            {button}
          </span>
        );
      })}
    </nav>
  );
}
