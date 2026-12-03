import type { CalendarOccurrence } from '@xopcai/gateway-contract';
import { Plus } from 'lucide-react';
import { useMemo } from 'react';

import { cn } from '@/lib/cn';
import type { CalendarCopy } from './calendar-copy';
import {
  CATEGORY_STYLE,
  formatTimeShort,
  isSameLocalDay,
  occurrenceOverlapsDay,
  startOfLocalDay,
  toLocalDateKey,
} from './calendar-utils';

export interface MonthViewProps {
  anchorDate: Date;
  days: Date[];
  occurrences: CalendarOccurrence[];
  selectedOccurrenceId: string | null;
  onSelectOccurrence: (occurrence: CalendarOccurrence) => void;
  onSelectDay: (day: Date) => void;
  onCreateOnDay: (day: Date) => void;
  copy: CalendarCopy;
}

const MAX_PILLS_PER_CELL = 3;

export function MonthView({
  anchorDate,
  days,
  occurrences,
  selectedOccurrenceId,
  onSelectOccurrence,
  onSelectDay,
  onCreateOnDay,
  copy,
}: MonthViewProps) {
  const today = useMemo(() => new Date(), []);

  const eventsByDay = useMemo(
    () => days.map((day) => occurrences.filter((occ) => occurrenceOverlapsDay(occ, day))),
    [days, occurrences],
  );

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-surface-panel">
      {/* Weekday Header */}
      <div className="grid shrink-0 grid-cols-7 border-b border-edge-subtle bg-surface-panel">
        {copy.weekdaysShort.map((label) => (
          <div
            key={label}
            className="border-r border-edge-subtle/70 py-2 text-center text-xs font-medium text-fg-subtle last:border-r-0"
          >
            {label}
          </div>
        ))}
      </div>

      {/* 6x7 Grid */}
      <div className="grid min-h-0 flex-1 grid-cols-7 grid-rows-6">
        {days.map((day, idx) => {
          const inMonth = day.getMonth() === anchorDate.getMonth();
          const isToday = isSameLocalDay(day, today);
          const dayEvents = eventsByDay[idx] ?? [];
          const visible = dayEvents.slice(0, MAX_PILLS_PER_CELL);
          const overflow = dayEvents.length - visible.length;

          return (
            <div
              key={toLocalDateKey(day)}
              onClick={() => onCreateOnDay(startOfLocalDay(day))}
              className={cn(
                'group flex min-h-0 cursor-pointer flex-col border-b border-r border-edge-subtle/70 p-1.5 transition-colors last:border-r-0 hover:bg-surface-hover/40',
                !inMonth && 'bg-surface-grouped/45',
                isToday && 'bg-accent-soft/15',
              )}
            >
              <div className="mb-1 flex items-center justify-between">
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onSelectDay(day);
                  }}
                  className={cn(
                    'flex size-6 items-center justify-center rounded-full text-xs font-medium tabular-nums transition-colors',
                    isToday
                      ? 'bg-accent font-semibold text-on-accent'
                      : inMonth
                        ? 'text-fg hover:bg-surface-hover'
                        : 'text-fg-disabled hover:bg-surface-hover',
                  )}
                >
                  {day.getDate()}
                </button>
                <span
                  aria-hidden
                  className="flex size-5 items-center justify-center rounded text-fg-subtle opacity-0 transition-opacity group-hover:opacity-100"
                >
                  <Plus className="size-3.5" />
                </span>
              </div>

              <div className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-hidden">
                {visible.map((occ) => {
                  const style = CATEGORY_STYLE[occ.category];
                  const selected = selectedOccurrenceId === occ.occurrenceId;
                  return (
                    <button
                      key={occ.occurrenceId}
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onSelectOccurrence(occ);
                      }}
                      className={cn(
                        'flex w-full items-center gap-1 rounded px-1.5 py-0.5 text-left text-[11px] leading-tight transition-colors',
                        style.bg,
                        style.text,
                        occ.status === 'tentative' && 'border border-dashed border-edge-strong',
                        selected && 'ring-1 ring-accent',
                      )}
                    >
                      <span className={cn('size-1.5 shrink-0 rounded-full', style.dot)} />
                      {!occ.allDay ? (
                        <span className="shrink-0 tabular-nums text-fg-subtle">
                          {formatTimeShort(occ.startAtMs)}
                        </span>
                      ) : null}
                      <span className="truncate font-medium">{occ.title}</span>
                    </button>
                  );
                })}

                {overflow > 0 ? (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onSelectDay(day);
                    }}
                    className="px-1.5 text-left text-[11px] font-medium text-fg-subtle hover:text-fg"
                  >
                    +{overflow}
                  </button>
                ) : null}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
