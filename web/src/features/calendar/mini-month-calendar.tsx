import type { CalendarEventCategory } from '@xopcai/gateway-contract';
import { ChevronLeft, ChevronRight, Globe, RotateCcw } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';

import { cn } from '@/lib/cn';
import type { CalendarCopy } from './calendar-copy';
import {
  ALL_CATEGORIES,
  CATEGORY_STYLE,
  formatSourceLabel,
  getMonthGridDays,
  isSameLocalDay,
} from './calendar-utils';

export interface MiniMonthCalendarProps {
  anchorDate: Date;
  onSelectDate: (date: Date) => void;
  sources: string[];
  selectedSources: string[];
  onToggleSource: (source: string) => void;
  selectedCategories: CalendarEventCategory[];
  onToggleCategory: (category: CalendarEventCategory) => void;
  onClearFilters: () => void;
  language: 'en' | 'zh';
  copy: CalendarCopy;
}

export function MiniMonthCalendar({
  anchorDate,
  onSelectDate,
  sources,
  selectedSources,
  onToggleSource,
  selectedCategories,
  onToggleCategory,
  onClearFilters,
  language,
  copy,
}: MiniMonthCalendarProps) {
  const [displayMonth, setDisplayMonth] = useState(
    () => new Date(anchorDate.getFullYear(), anchorDate.getMonth(), 1),
  );

  useEffect(() => {
    setDisplayMonth(new Date(anchorDate.getFullYear(), anchorDate.getMonth(), 1));
  }, [anchorDate.getFullYear(), anchorDate.getMonth()]);

  const today = useMemo(() => new Date(), []);
  const gridDays = useMemo(() => getMonthGridDays(displayMonth), [displayMonth]);

  const monthTitle = useMemo(
    () =>
      new Intl.DateTimeFormat(language === 'zh' ? 'zh-CN' : 'en-US', {
        year: 'numeric',
        month: 'long',
      }).format(displayMonth),
    [displayMonth, language],
  );

  const hasFilters = selectedSources.length > 0 || selectedCategories.length > 0;

  return (
    <aside className="flex h-full w-60 shrink-0 flex-col gap-5 overflow-y-auto border-r border-edge-subtle bg-surface-grouped/60 px-3.5 py-4">
      {/* Mini Month Picker */}
      <div>
        <div className="mb-2 flex items-center justify-between px-1">
          <span className="text-xs font-semibold tracking-tight text-fg">{monthTitle}</span>
          <div className="flex items-center gap-0.5">
            <button
              type="button"
              onClick={() =>
                setDisplayMonth(new Date(displayMonth.getFullYear(), displayMonth.getMonth() - 1, 1))
              }
              className="rounded-md p-1 text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg"
              aria-label="Previous month"
            >
              <ChevronLeft className="size-3.5" />
            </button>
            <button
              type="button"
              onClick={() =>
                setDisplayMonth(new Date(displayMonth.getFullYear(), displayMonth.getMonth() + 1, 1))
              }
              className="rounded-md p-1 text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg"
              aria-label="Next month"
            >
              <ChevronRight className="size-3.5" />
            </button>
          </div>
        </div>

        <div className="grid grid-cols-7 text-center text-[11px] font-medium text-fg-subtle">
          {copy.weekdaysShort.map((label) => (
            <div key={label} className="py-1">
              {label}
            </div>
          ))}
        </div>

        <div className="grid grid-cols-7 gap-y-0.5 text-center">
          {gridDays.map((day) => {
            const inMonth = day.getMonth() === displayMonth.getMonth();
            const isToday = isSameLocalDay(day, today);
            const isSelected = isSameLocalDay(day, anchorDate);
            return (
              <button
                key={day.toISOString()}
                type="button"
                onClick={() => onSelectDate(day)}
                className={cn(
                  'mx-auto flex size-7 items-center justify-center rounded-full text-xs transition-colors',
                  isToday && 'bg-accent font-semibold text-on-accent',
                  !isToday && isSelected && 'bg-surface-active font-semibold text-fg',
                  !isToday && !isSelected && inMonth && 'text-fg hover:bg-surface-hover',
                  !isToday && !isSelected && !inMonth && 'text-fg-disabled hover:bg-surface-hover/60',
                )}
              >
                {day.getDate()}
              </button>
            );
          })}
        </div>
      </div>

      {/* Sources Filter */}
      <div className="space-y-1.5 border-t border-edge-subtle pt-4">
        <div className="flex items-center justify-between px-1">
          <span className="text-[11px] font-semibold uppercase tracking-wider text-fg-subtle">
            {copy.sourcesTitle}
          </span>
          {hasFilters ? (
            <button
              type="button"
              onClick={onClearFilters}
              className="inline-flex items-center gap-1 text-[11px] text-accent-fg hover:underline"
            >
              <RotateCcw className="size-3" />
              {copy.clearFilters}
            </button>
          ) : null}
        </div>
        <div className="flex flex-col gap-0.5">
          {(sources.length > 0 ? sources : ['manual']).map((source) => {
            const active = selectedSources.includes(source);
            const dimmed = selectedSources.length > 0 && !active;
            return (
              <button
                key={source}
                type="button"
                onClick={() => onToggleSource(source)}
                className={cn(
                  'flex items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs transition-colors',
                  active
                    ? 'bg-surface-active font-medium text-fg'
                    : 'text-fg-muted hover:bg-surface-hover hover:text-fg',
                  dimmed && 'opacity-50',
                )}
              >
                <Globe className="size-3.5 shrink-0 text-fg-subtle" />
                <span className="truncate">{formatSourceLabel(source, copy.manualSource)}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Categories Filter */}
      <div className="space-y-1.5 border-t border-edge-subtle pt-4">
        <div className="px-1 text-[11px] font-semibold uppercase tracking-wider text-fg-subtle">
          {copy.categoriesTitle}
        </div>
        <div className="flex flex-col gap-0.5">
          {ALL_CATEGORIES.map((category) => {
            const active = selectedCategories.includes(category);
            const dimmed = selectedCategories.length > 0 && !active;
            const style = CATEGORY_STYLE[category];
            return (
              <button
                key={category}
                type="button"
                onClick={() => onToggleCategory(category)}
                className={cn(
                  'flex items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs transition-colors',
                  active
                    ? 'bg-surface-active font-medium text-fg'
                    : 'text-fg-muted hover:bg-surface-hover hover:text-fg',
                  dimmed && 'opacity-50',
                )}
              >
                <span className={cn('size-2 shrink-0 rounded-full', style.dot)} />
                <span className="truncate">{copy.categories[category]}</span>
              </button>
            );
          })}
        </div>
      </div>

      <div className="mt-auto border-t border-edge-subtle pt-3 text-[11px] leading-relaxed text-fg-subtle">
        {copy.shortcutsHint}
      </div>
    </aside>
  );
}
