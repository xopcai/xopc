import type { CalendarEventCategory, CalendarOccurrence } from '@xopcai/gateway-contract';

export type CalendarViewMode = 'week' | 'day' | 'month' | 'agenda';

export const HOUR_HEIGHT_PX = 60;
export const SNAP_MINUTES = 15;
export const MIN_EVENT_MINUTES = 15;
export const ALL_CATEGORIES: readonly CalendarEventCategory[] = [
  'meeting',
  'work',
  'focus',
  'deadline',
  'personal',
  'other',
];

/**
 * Restrained Calm Intelligence visual styling per category:
 * neutral/soft card surfaces with a crisp left accent bar (never loud rainbows).
 */
export const CATEGORY_STYLE: Record<
  CalendarEventCategory,
  {
    bar: string;
    dot: string;
    bg: string;
    text: string;
    ring: string;
  }
> = {
  meeting: {
    bar: 'bg-accent',
    dot: 'bg-accent',
    bg: 'bg-accent-soft/85 hover:bg-accent-soft',
    text: 'text-fg',
    ring: 'ring-accent/40',
  },
  work: {
    bar: 'bg-fg-muted',
    dot: 'bg-fg-muted',
    bg: 'bg-surface-active/80 hover:bg-surface-active',
    text: 'text-fg',
    ring: 'ring-edge-strong',
  },
  focus: {
    bar: 'bg-success-solid',
    dot: 'bg-success-solid',
    bg: 'bg-success-soft/85 hover:bg-success-soft',
    text: 'text-fg',
    ring: 'ring-success-solid/40',
  },
  deadline: {
    bar: 'bg-danger-solid',
    dot: 'bg-danger-solid',
    bg: 'bg-danger-soft/85 hover:bg-danger-soft',
    text: 'text-fg',
    ring: 'ring-danger-solid/40',
  },
  personal: {
    bar: 'bg-warning-solid',
    dot: 'bg-warning-solid',
    bg: 'bg-warning-soft/85 hover:bg-warning-soft',
    text: 'text-fg',
    ring: 'ring-warning-solid/40',
  },
  other: {
    bar: 'bg-fg-subtle',
    dot: 'bg-fg-subtle',
    bg: 'bg-surface-hover/85 hover:bg-surface-active/75',
    text: 'text-fg',
    ring: 'ring-edge-strong',
  },
};

export function startOfLocalDay(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate(), 0, 0, 0, 0);
}

export function addDays(date: Date, days: number): Date {
  const next = new Date(date.getFullYear(), date.getMonth(), date.getDate() + days, 0, 0, 0, 0);
  return next;
}

export function startOfWeekMonday(date: Date): Date {
  const d = startOfLocalDay(date);
  const dow = d.getDay(); // 0=Sun..6=Sat
  const diff = dow === 0 ? -6 : 1 - dow;
  return addDays(d, diff);
}

export function isSameLocalDay(a: Date, b: Date): boolean {
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  );
}

export function toLocalDateKey(date: Date): string {
  const y = String(date.getFullYear()).padStart(4, '0');
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function toLocalDateTimeInputValue(epochMs: number): string {
  const d = new Date(epochMs);
  const yyyy = String(d.getFullYear()).padStart(4, '0');
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mi = String(d.getMinutes()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}T${hh}:${mi}`;
}

export function toLocalDateInputValue(epochMs: number): string {
  return toLocalDateKey(new Date(epochMs));
}

export function getMonthGridDays(anchor: Date): Date[] {
  const first = new Date(anchor.getFullYear(), anchor.getMonth(), 1);
  const gridStart = startOfWeekMonday(first);
  return Array.from({ length: 42 }, (_, idx) => addDays(gridStart, idx));
}

export function getVisibleRange(
  anchor: Date,
  view: CalendarViewMode,
): { start: Date; end: Date; days: Date[] } {
  const base = startOfLocalDay(anchor);
  if (view === 'day') {
    return { start: base, end: addDays(base, 1), days: [base] };
  }
  if (view === 'week') {
    const start = startOfWeekMonday(base);
    const days = Array.from({ length: 7 }, (_, i) => addDays(start, i));
    return { start, end: addDays(start, 7), days };
  }
  if (view === 'month') {
    const days = getMonthGridDays(base);
    return { start: days[0]!, end: addDays(days[days.length - 1]!, 1), days };
  }
  // agenda: 14 days from anchor
  const days = Array.from({ length: 14 }, (_, i) => addDays(base, i));
  return { start: base, end: addDays(base, 14), days };
}

export function shiftAnchorDate(anchor: Date, view: CalendarViewMode, direction: -1 | 1): Date {
  const base = startOfLocalDay(anchor);
  if (view === 'day') return addDays(base, direction);
  if (view === 'week') return addDays(base, direction * 7);
  if (view === 'month') return new Date(base.getFullYear(), base.getMonth() + direction, 1);
  return addDays(base, direction * 14);
}

export function formatTimeShort(epochMs: number): string {
  const d = new Date(epochMs);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

export function formatTimeRange(startAtMs: number, endAtMs: number, allDay: boolean, allDayLabel: string): string {
  if (allDay) return allDayLabel;
  return `${formatTimeShort(startAtMs)} – ${formatTimeShort(endAtMs)}`;
}

export function formatHeaderTitle(anchor: Date, view: CalendarViewMode, language: 'en' | 'zh'): string {
  const locale = language === 'zh' ? 'zh-CN' : 'en-US';
  if (view === 'month') {
    return new Intl.DateTimeFormat(locale, { year: 'numeric', month: 'long' }).format(anchor);
  }
  if (view === 'day') {
    return new Intl.DateTimeFormat(locale, {
      year: 'numeric',
      month: 'long',
      day: 'numeric',
      weekday: 'short',
    }).format(anchor);
  }
  if (view === 'week') {
    const start = startOfWeekMonday(anchor);
    const end = addDays(start, 6);
    if (start.getMonth() === end.getMonth()) {
      return new Intl.DateTimeFormat(locale, { year: 'numeric', month: 'long' }).format(start);
    }
    const startLabel = new Intl.DateTimeFormat(locale, { month: 'short' }).format(start);
    const endLabel = new Intl.DateTimeFormat(locale, { year: 'numeric', month: 'short' }).format(end);
    return `${startLabel} – ${endLabel}`;
  }
  const end = addDays(startOfLocalDay(anchor), 13);
  const startLabel = new Intl.DateTimeFormat(locale, { month: 'short', day: 'numeric' }).format(anchor);
  const endLabel = new Intl.DateTimeFormat(locale, { month: 'short', day: 'numeric' }).format(end);
  return `${startLabel} – ${endLabel}`;
}

export function snapMinutes(minutes: number, step = SNAP_MINUTES): number {
  return Math.max(0, Math.min(24 * 60, Math.round(minutes / step) * step));
}

export function minutesFromDayStart(epochMs: number, day: Date): number {
  const dayStart = startOfLocalDay(day).getTime();
  return (epochMs - dayStart) / 60_000;
}

export function isMultiDayOrAllDay(occ: CalendarOccurrence): boolean {
  if (occ.allDay) return true;
  return occ.endAtMs - occ.startAtMs >= 24 * 60 * 60 * 1000;
}

export function occurrenceOverlapsDay(occ: CalendarOccurrence, day: Date): boolean {
  const dayStart = startOfLocalDay(day).getTime();
  const dayEnd = addDays(day, 1).getTime();
  if (occ.startAtMs === occ.endAtMs) {
    return occ.startAtMs >= dayStart && occ.startAtMs < dayEnd;
  }
  return occ.startAtMs < dayEnd && occ.endAtMs > dayStart;
}

export interface PositionedDayOccurrence {
  occurrence: CalendarOccurrence;
  topPx: number;
  heightPx: number;
  column: number;
  totalColumns: number;
  clampedStartMinutes: number;
  clampedEndMinutes: number;
}

/**
 * Computes side-by-side non-overlapping column layout for timed events on a single day,
 * matching Notion Calendar / Google Calendar cluster packing.
 */
export function layoutDayOccurrences(
  occurrences: CalendarOccurrence[],
  day: Date,
  hourHeightPx = HOUR_HEIGHT_PX,
): PositionedDayOccurrence[] {
  const dayStart = startOfLocalDay(day).getTime();
  const dayEnd = addDays(day, 1).getTime();

  const items = occurrences
    .filter((occ) => !isMultiDayOrAllDay(occ) && occurrenceOverlapsDay(occ, day))
    .map((occ) => {
      const startMin = Math.max(0, (occ.startAtMs - dayStart) / 60_000);
      const rawEndMin = Math.min(24 * 60, (occ.endAtMs - dayStart) / 60_000);
      const endMin = Math.max(startMin + MIN_EVENT_MINUTES, rawEndMin);
      return { occ, startMin, endMin };
    })
    .sort((a, b) => {
      if (a.startMin !== b.startMin) return a.startMin - b.startMin;
      return (b.endMin - b.startMin) - (a.endMin - a.startMin);
    });

  if (items.length === 0) return [];

  // Group into connected overlap clusters
  const clusters: Array<typeof items> = [];
  let currentCluster: typeof items = [];
  let clusterEnd = -1;

  for (const item of items) {
    if (currentCluster.length === 0 || item.startMin < clusterEnd) {
      currentCluster.push(item);
      clusterEnd = Math.max(clusterEnd, item.endMin);
    } else {
      clusters.push(currentCluster);
      currentCluster = [item];
      clusterEnd = item.endMin;
    }
  }
  if (currentCluster.length > 0) clusters.push(currentCluster);

  const positioned: PositionedDayOccurrence[] = [];

  for (const cluster of clusters) {
    const colEnds: number[] = [];
    const assigned: Array<{ item: (typeof items)[number]; col: number }> = [];

    for (const item of cluster) {
      let col = colEnds.findIndex((end) => end <= item.startMin);
      if (col === -1) {
        col = colEnds.length;
        colEnds.push(item.endMin);
      } else {
        colEnds[col] = item.endMin;
      }
      assigned.push({ item, col });
    }

    const totalColumns = Math.max(1, colEnds.length);
    for (const { item, col } of assigned) {
      const clampedStart = Math.max(0, Math.min(24 * 60, item.startMin));
      const clampedEnd = Math.max(clampedStart + MIN_EVENT_MINUTES, Math.min(24 * 60, item.endMin));
      // Guard day boundary edge
      if (item.occ.startAtMs >= dayEnd) continue;
      positioned.push({
        occurrence: item.occ,
        topPx: (clampedStart / 60) * hourHeightPx,
        heightPx: Math.max(22, ((clampedEnd - clampedStart) / 60) * hourHeightPx),
        column: col,
        totalColumns,
        clampedStartMinutes: clampedStart,
        clampedEndMinutes: clampedEnd,
      });
    }
  }

  return positioned;
}

export function formatSourceLabel(source: string, manualLabel: string): string {
  const normalized = source.trim().toLowerCase();
  if (!normalized || normalized === 'manual') return manualLabel;
  return source;
}
