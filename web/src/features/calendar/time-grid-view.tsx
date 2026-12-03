import type { CalendarOccurrence } from '@xopcai/gateway-contract';
import { Repeat } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';

import { cn } from '@/lib/cn';
import type { CalendarCopy } from './calendar-copy';
import {
  CATEGORY_STYLE,
  formatSourceLabel,
  formatTimeShort,
  HOUR_HEIGHT_PX,
  isMultiDayOrAllDay,
  isSameLocalDay,
  layoutDayOccurrences,
  MIN_EVENT_MINUTES,
  occurrenceOverlapsDay,
  snapMinutes,
  startOfLocalDay,
  toLocalDateKey,
} from './calendar-utils';

const HOURS = Array.from({ length: 24 }, (_, i) => i);
const TOTAL_GRID_HEIGHT_PX = 24 * HOUR_HEIGHT_PX;

type DragState =
  | {
      kind: 'create';
      dayIndex: number;
      anchorMinutes: number;
      currentMinutes: number;
    }
  | {
      kind: 'move';
      occurrence: CalendarOccurrence;
      originDayIndex: number;
      targetDayIndex: number;
      pointerOffsetMinutes: number;
      durationMinutes: number;
      startMinutes: number;
      moved: boolean;
      startClientX: number;
      startClientY: number;
    }
  | {
      kind: 'resize';
      occurrence: CalendarOccurrence;
      dayIndex: number;
      startMinutes: number;
      endMinutes: number;
    };

export interface TimeGridViewProps {
  days: Date[];
  occurrences: CalendarOccurrence[];
  selectedOccurrenceId: string | null;
  onSelectOccurrence: (occurrence: CalendarOccurrence) => void;
  onCreateSlot: (startAtMs: number, endAtMs: number, allDay?: boolean) => void;
  onCreateOnDay: (day: Date) => void;
  onMoveOccurrence: (occurrence: CalendarOccurrence, nextStartAtMs: number, nextEndAtMs: number) => void;
  language: 'en' | 'zh';
  copy: CalendarCopy;
}

export function TimeGridView({
  days,
  occurrences,
  selectedOccurrenceId,
  onSelectOccurrence,
  onCreateSlot,
  onCreateOnDay,
  onMoveOccurrence,
  language,
  copy,
}: TimeGridViewProps) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const columnsContainerRef = useRef<HTMLDivElement | null>(null);
  const [drag, setDrag] = useState<DragState | null>(null);
  const [now, setNow] = useState(() => new Date());
  const didInitialScrollRef = useRef(false);

  // Tick current time line every 30s
  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), 30_000);
    return () => window.clearInterval(timer);
  }, []);

  // Auto-scroll to ~08:00 or 2h before current time on first mount
  useEffect(() => {
    if (didInitialScrollRef.current || !scrollRef.current) return;
    didInitialScrollRef.current = true;
    const currentHour = new Date().getHours();
    const targetHour = currentHour >= 7 && currentHour <= 20 ? Math.max(0, currentHour - 2) : 8;
    scrollRef.current.scrollTop = targetHour * HOUR_HEIGHT_PX;
  }, []);

  const allDayByDay = useMemo(
    () =>
      days.map((day) =>
        occurrences.filter((occ) => isMultiDayOrAllDay(occ) && occurrenceOverlapsDay(occ, day)),
      ),
    [days, occurrences],
  );
  const hasAnyAllDay = allDayByDay.some((list) => list.length > 0);

  const positionedByDay = useMemo(
    () => days.map((day) => layoutDayOccurrences(occurrences, day, HOUR_HEIGHT_PX)),
    [days, occurrences],
  );

  const nowMinutes = now.getHours() * 60 + now.getMinutes();
  const nowTopPx = (nowMinutes / 60) * HOUR_HEIGHT_PX;

  function clientYToMinutes(clientY: number): number {
    const container = columnsContainerRef.current;
    if (!container) return 0;
    const rect = container.getBoundingClientRect();
    const y = Math.max(0, Math.min(TOTAL_GRID_HEIGHT_PX, clientY - rect.top));
    return snapMinutes((y / HOUR_HEIGHT_PX) * 60);
  }

  function clientXToDayIndex(clientX: number): number {
    const container = columnsContainerRef.current;
    if (!container) return 0;
    const rect = container.getBoundingClientRect();
    const ratio = (clientX - rect.left) / Math.max(1, rect.width);
    return Math.max(0, Math.min(days.length - 1, Math.floor(ratio * days.length)));
  }

  // Global window pointer listeners during drag/resize for silky responsiveness
  useEffect(() => {
    if (!drag) return;

    const handleMove = (e: PointerEvent) => {
      if (drag.kind === 'create') {
        const nextMin = clientYToMinutes(e.clientY);
        setDrag((prev) => (prev && prev.kind === 'create' ? { ...prev, currentMinutes: nextMin } : prev));
      } else if (drag.kind === 'move') {
        const dist = Math.hypot(e.clientX - drag.startClientX, e.clientY - drag.startClientY);
        const targetDayIndex = clientXToDayIndex(e.clientX);
        const rawMinutes = clientYToMinutes(e.clientY) - drag.pointerOffsetMinutes;
        const maxStart = Math.max(0, 24 * 60 - drag.durationMinutes);
        const snappedStart = Math.max(0, Math.min(maxStart, snapMinutes(rawMinutes)));
        setDrag((prev) =>
          prev && prev.kind === 'move'
            ? {
                ...prev,
                moved: prev.moved || dist > 5,
                targetDayIndex,
                startMinutes: snappedStart,
              }
            : prev,
        );
      } else if (drag.kind === 'resize') {
        const nextEnd = Math.max(drag.startMinutes + MIN_EVENT_MINUTES, clientYToMinutes(e.clientY));
        setDrag((prev) =>
          prev && prev.kind === 'resize' ? { ...prev, endMinutes: Math.min(24 * 60, nextEnd) } : prev,
        );
      }
    };

    const handleUp = () => {
      if (drag.kind === 'create') {
        const day = days[drag.dayIndex];
        if (day) {
          const minA = Math.min(drag.anchorMinutes, drag.currentMinutes);
          const minB = Math.max(drag.anchorMinutes, drag.currentMinutes);
          const startMin = minA;
          const endMin = minB - minA >= MIN_EVENT_MINUTES ? minB : Math.min(24 * 60, minA + 60);
          const dayStartMs = startOfLocalDay(day).getTime();
          onCreateSlot(dayStartMs + startMin * 60_000, dayStartMs + endMin * 60_000);
        }
      } else if (drag.kind === 'move') {
        if (!drag.moved) {
          onSelectOccurrence(drag.occurrence);
        } else {
          const day = days[drag.targetDayIndex];
          if (day) {
            const dayStartMs = startOfLocalDay(day).getTime();
            const nextStartMs = dayStartMs + drag.startMinutes * 60_000;
            const nextEndMs = nextStartMs + drag.durationMinutes * 60_000;
            if (nextStartMs !== drag.occurrence.startAtMs || nextEndMs !== drag.occurrence.endAtMs) {
              onMoveOccurrence(drag.occurrence, nextStartMs, nextEndMs);
            }
          }
        }
      } else if (drag.kind === 'resize') {
        const day = days[drag.dayIndex];
        if (day) {
          const dayStartMs = startOfLocalDay(day).getTime();
          const nextStartMs = dayStartMs + drag.startMinutes * 60_000;
          const nextEndMs = dayStartMs + drag.endMinutes * 60_000;
          if (nextEndMs !== drag.occurrence.endAtMs && nextEndMs > nextStartMs) {
            onMoveOccurrence(drag.occurrence, nextStartMs, nextEndMs);
          }
        }
      }
      setDrag(null);
    };

    window.addEventListener('pointermove', handleMove);
    window.addEventListener('pointerup', handleUp);
    window.addEventListener('pointercancel', handleUp);
    return () => {
      window.removeEventListener('pointermove', handleMove);
      window.removeEventListener('pointerup', handleUp);
      window.removeEventListener('pointercancel', handleUp);
    };
  }, [drag, days, onCreateSlot, onMoveOccurrence, onSelectOccurrence]);

  function onColumnPointerDown(e: ReactPointerEvent<HTMLDivElement>, dayIndex: number) {
    if (e.button !== 0) return;
    if ((e.target as HTMLElement).closest('[data-calendar-event="true"]')) return;
    e.preventDefault();
    const minutes = clientYToMinutes(e.clientY);
    setDrag({
      kind: 'create',
      dayIndex,
      anchorMinutes: minutes,
      currentMinutes: minutes,
    });
  }

  function onEventPointerDown(
    e: ReactPointerEvent<HTMLDivElement>,
    occ: CalendarOccurrence,
    dayIndex: number,
    startMinutes: number,
  ) {
    if (e.button !== 0) return;
    e.stopPropagation();
    const pointerMinutes = clientYToMinutes(e.clientY);
    const durationMinutes = Math.max(MIN_EVENT_MINUTES, Math.round((occ.endAtMs - occ.startAtMs) / 60_000));
    setDrag({
      kind: 'move',
      occurrence: occ,
      originDayIndex: dayIndex,
      targetDayIndex: dayIndex,
      pointerOffsetMinutes: Math.max(0, pointerMinutes - startMinutes),
      durationMinutes,
      startMinutes: Math.round(startMinutes),
      moved: false,
      startClientX: e.clientX,
      startClientY: e.clientY,
    });
  }

  function onResizePointerDown(
    e: ReactPointerEvent<HTMLDivElement>,
    occ: CalendarOccurrence,
    dayIndex: number,
    startMinutes: number,
    endMinutes: number,
  ) {
    if (e.button !== 0) return;
    e.stopPropagation();
    e.preventDefault();
    setDrag({
      kind: 'resize',
      occurrence: occ,
      dayIndex,
      startMinutes: Math.round(startMinutes),
      endMinutes: Math.round(endMinutes),
    });
  }

  const locale = language === 'zh' ? 'zh-CN' : 'en-US';

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-surface-panel select-none">
      {/* Sticky Day Column Headers */}
      <div className="flex shrink-0 border-b border-edge-subtle bg-surface-panel">
        <div className="w-14 shrink-0 border-r border-edge-subtle" />
        <div
          className="grid min-w-0 flex-1"
          style={{ gridTemplateColumns: `repeat(${days.length}, minmax(0, 1fr))` }}
        >
          {days.map((day) => {
            const isToday = isSameLocalDay(day, now);
            const weekday = new Intl.DateTimeFormat(locale, { weekday: 'short' }).format(day);
            return (
              <button
                key={toLocalDateKey(day)}
                type="button"
                onClick={() => onCreateOnDay(day)}
                title={copy.newEvent}
                className="flex items-center justify-center gap-1.5 border-r border-edge-subtle/70 py-2.5 transition-colors last:border-r-0 hover:bg-surface-hover/50"
              >
                <span className={cn('text-xs font-medium', isToday ? 'text-accent-fg' : 'text-fg-subtle')}>
                  {weekday}
                </span>
                <span
                  className={cn(
                    'flex size-7 items-center justify-center rounded-full text-sm font-semibold tabular-nums',
                    isToday ? 'bg-accent text-on-accent' : 'text-fg',
                  )}
                >
                  {day.getDate()}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {/* All-day Row */}
      {hasAnyAllDay ? (
        <div className="flex shrink-0 border-b border-edge-subtle bg-surface-grouped/40">
          <div className="flex w-14 shrink-0 items-center justify-end border-r border-edge-subtle px-2 py-1.5 text-[10px] font-medium text-fg-subtle">
            {copy.allDay}
          </div>
          <div
            className="grid min-w-0 flex-1"
            style={{ gridTemplateColumns: `repeat(${days.length}, minmax(0, 1fr))` }}
          >
            {days.map((day, dayIndex) => {
              const items = allDayByDay[dayIndex] ?? [];
              return (
                <div
                  key={toLocalDateKey(day)}
                  onClick={() => {
                    const dayStartMs = startOfLocalDay(day).getTime();
                    onCreateSlot(dayStartMs, dayStartMs + 24 * 60 * 60_000, true);
                  }}
                  className="flex min-h-8 cursor-pointer flex-col gap-1 border-r border-edge-subtle/70 px-1 py-1 transition-colors last:border-r-0 hover:bg-surface-hover/40"
                >
                  {items.map((occ) => {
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
                          'relative flex w-full items-center gap-1.5 overflow-hidden rounded px-1.5 py-0.5 text-left text-[11px] font-medium transition-colors',
                          style.bg,
                          style.text,
                          occ.status === 'tentative' && 'border border-dashed border-edge-strong',
                          selected && 'ring-2 ring-accent',
                        )}
                      >
                        <span className={cn('h-3 w-0.5 shrink-0 rounded-full', style.bar)} />
                        <span className="truncate">{occ.title}</span>
                      </button>
                    );
                  })}
                </div>
              );
            })}
          </div>
        </div>
      ) : null}

      {/* Scrollable 24-hour Grid */}
      <div ref={scrollRef} className="relative min-h-0 flex-1 overflow-y-auto">
        <div className="flex" style={{ height: `${TOTAL_GRID_HEIGHT_PX}px` }}>
          {/* Time Rail */}
          <div className="relative w-14 shrink-0 border-r border-edge-subtle bg-surface-panel">
            {HOURS.map((hour) => (
              <div
                key={hour}
                className="relative flex justify-end pr-2 text-[11px] font-medium tabular-nums text-fg-subtle"
                style={{ height: `${HOUR_HEIGHT_PX}px` }}
              >
                {hour > 0 ? (
                  <span className="-translate-y-2">{`${String(hour).padStart(2, '0')}:00`}</span>
                ) : null}
              </div>
            ))}
          </div>

          {/* Day Columns */}
          <div
            ref={columnsContainerRef}
            className="relative grid min-w-0 flex-1"
            style={{ gridTemplateColumns: `repeat(${days.length}, minmax(0, 1fr))` }}
          >
            {/* Horizontal Hour Lines */}
            <div className="pointer-events-none absolute inset-0">
              {HOURS.map((hour) => (
                <div
                  key={hour}
                  className="border-b border-edge-subtle/75"
                  style={{ height: `${HOUR_HEIGHT_PX}px` }}
                />
              ))}
            </div>

            {days.map((day, dayIndex) => {
              const isToday = isSameLocalDay(day, now);
              const positioned = positionedByDay[dayIndex] ?? [];
              const dayStartMs = startOfLocalDay(day).getTime();

              // Ghost preview for drag-to-create
              const createGhost =
                drag?.kind === 'create' && drag.dayIndex === dayIndex
                  ? (() => {
                      const minA = Math.min(drag.anchorMinutes, drag.currentMinutes);
                      const minB = Math.max(drag.anchorMinutes, drag.currentMinutes);
                      const endMin = minB - minA >= MIN_EVENT_MINUTES ? minB : Math.min(24 * 60, minA + 60);
                      return {
                        topPx: (minA / 60) * HOUR_HEIGHT_PX,
                        heightPx: Math.max(22, ((endMin - minA) / 60) * HOUR_HEIGHT_PX),
                        label: `${formatTimeShort(dayStartMs + minA * 60_000)} – ${formatTimeShort(dayStartMs + endMin * 60_000)}`,
                      };
                    })()
                  : null;

              // Ghost preview for drag-to-move
              const moveGhost =
                drag?.kind === 'move' && drag.moved && drag.targetDayIndex === dayIndex
                  ? {
                      topPx: (drag.startMinutes / 60) * HOUR_HEIGHT_PX,
                      heightPx: Math.max(22, (drag.durationMinutes / 60) * HOUR_HEIGHT_PX),
                      title: drag.occurrence.title,
                      label: `${formatTimeShort(dayStartMs + drag.startMinutes * 60_000)} – ${formatTimeShort(
                        dayStartMs + (drag.startMinutes + drag.durationMinutes) * 60_000,
                      )}`,
                    }
                  : null;

              return (
                <div
                  key={toLocalDateKey(day)}
                  onPointerDown={(e) => onColumnPointerDown(e, dayIndex)}
                  className={cn(
                    'relative border-r border-edge-subtle/70 last:border-r-0',
                    isToday && 'bg-accent-soft/15',
                  )}
                >
                  {/* Event Cards */}
                  {positioned.map((item) => {
                    const { occurrence: occ, column, totalColumns } = item;
                    const isBeingResized =
                      drag?.kind === 'resize' && drag.occurrence.occurrenceId === occ.occurrenceId;
                    const isBeingMoved =
                      drag?.kind === 'move' && drag.moved && drag.occurrence.occurrenceId === occ.occurrenceId;
                    const topPx = item.topPx;
                    const heightPx = isBeingResized
                      ? Math.max(22, ((drag.endMinutes - drag.startMinutes) / 60) * HOUR_HEIGHT_PX)
                      : item.heightPx;
                    const widthPct = 100 / totalColumns;
                    const leftPct = column * widthPct;
                    const style = CATEGORY_STYLE[occ.category];
                    const selected = selectedOccurrenceId === occ.occurrenceId;
                    const compact = heightPx < 42;
                    const sourceBadge =
                      occ.source && occ.source !== 'manual'
                        ? formatSourceLabel(occ.source, copy.manualSource)
                        : null;

                    return (
                      <div
                        key={occ.occurrenceId}
                        data-calendar-event="true"
                        onPointerDown={(e) =>
                          onEventPointerDown(
                            e,
                            occ,
                            dayIndex,
                            item.clampedStartMinutes,
                          )
                        }
                        style={{
                          top: `${topPx}px`,
                          height: `${heightPx}px`,
                          left: `calc(${leftPct}% + 2px)`,
                          width: `calc(${widthPct}% - 4px)`,
                        }}
                        className={cn(
                          'group absolute z-10 flex cursor-pointer flex-col overflow-hidden rounded-md pl-2 pr-1.5 py-1 text-left transition-shadow',
                          style.bg,
                          style.text,
                          occ.status === 'tentative' && 'border border-dashed border-edge-strong',
                          occ.status === 'cancelled' && 'line-through opacity-55',
                          selected && 'z-20 ring-2 ring-accent shadow-sm',
                          isBeingMoved && 'opacity-35',
                        )}
                      >
                        {/* Crisp left semantic bar */}
                        <span
                          className={cn(
                            'pointer-events-none absolute inset-y-0 left-0 w-[3px]',
                            style.bar,
                          )}
                        />

                        {compact ? (
                          <div className="flex min-w-0 items-center gap-1 text-[11px] leading-tight">
                            <span className="truncate font-medium">{occ.title}</span>
                            <span className="shrink-0 tabular-nums text-fg-subtle">
                              {formatTimeShort(occ.startAtMs)}
                            </span>
                          </div>
                        ) : (
                          <>
                            <div className="flex min-w-0 items-start justify-between gap-1">
                              <span className="truncate text-xs font-medium leading-snug">
                                {occ.title}
                              </span>
                              {occ.recurrence ? (
                                <Repeat className="mt-0.5 size-3 shrink-0 text-fg-subtle" />
                              ) : null}
                            </div>
                            <div className="mt-0.5 flex min-w-0 items-center gap-1.5 text-[11px] tabular-nums text-fg-muted">
                              <span className="shrink-0">
                                {formatTimeShort(occ.startAtMs)}–
                                {isBeingResized
                                  ? formatTimeShort(dayStartMs + drag.endMinutes * 60_000)
                                  : formatTimeShort(occ.endAtMs)}
                              </span>
                              {heightPx >= 64 && (occ.location || sourceBadge) ? (
                                <span className="truncate text-fg-subtle">
                                  · {occ.location || sourceBadge}
                                </span>
                              ) : null}
                            </div>
                          </>
                        )}

                        {/* Bottom Resize Handle */}
                        <div
                          onPointerDown={(e) =>
                            onResizePointerDown(
                              e,
                              occ,
                              dayIndex,
                              item.clampedStartMinutes,
                              item.clampedEndMinutes,
                            )
                          }
                          className="absolute inset-x-0 bottom-0 h-2 cursor-ns-resize opacity-0 transition-opacity group-hover:opacity-100"
                          title="Resize"
                        >
                          <div className="mx-auto mt-0.5 h-0.5 w-6 rounded-full bg-fg-subtle/50" />
                        </div>
                      </div>
                    );
                  })}

                  {/* Create Ghost Block */}
                  {createGhost ? (
                    <div
                      style={{ top: `${createGhost.topPx}px`, height: `${createGhost.heightPx}px` }}
                      className="pointer-events-none absolute inset-x-1 z-30 rounded-md border border-accent bg-accent-soft/80 px-2 py-1 text-xs font-medium text-accent-fg shadow-sm"
                    >
                      <div className="truncate">{copy.newEvent}</div>
                      <div className="text-[11px] tabular-nums opacity-85">{createGhost.label}</div>
                    </div>
                  ) : null}

                  {/* Move Ghost Block */}
                  {moveGhost ? (
                    <div
                      style={{ top: `${moveGhost.topPx}px`, height: `${moveGhost.heightPx}px` }}
                      className="pointer-events-none absolute inset-x-1 z-30 rounded-md border border-accent bg-accent-soft/90 px-2 py-1 text-xs font-medium text-fg shadow-md"
                    >
                      <div className="truncate">{moveGhost.title}</div>
                      <div className="text-[11px] tabular-nums text-accent-fg">{moveGhost.label}</div>
                    </div>
                  ) : null}

                  {/* Current Time Anchor Line */}
                  {isToday ? (
                    <div
                      style={{ top: `${nowTopPx}px` }}
                      className="pointer-events-none absolute inset-x-0 z-20 flex items-center"
                    >
                      <span className="-ml-1 size-2 rounded-full bg-accent" />
                      <span className="h-[1.5px] flex-1 bg-accent" />
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}
