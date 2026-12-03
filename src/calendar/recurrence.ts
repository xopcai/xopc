import type { CalendarEvent, CalendarOccurrence } from '@xopcai/gateway-contract';

export interface WallClockParts {
  year: number;
  month: number; // 1-12
  day: number; // 1-31
  hour: number; // 0-23
  minute: number; // 0-59
  second: number; // 0-59
}

const MAX_OCCURRENCES_PER_EVENT = 500;
const MAX_STEP_ITERATIONS = 5000;

export function getDefaultTimezone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
}

export function normalizeTimezone(tz?: string | null): string {
  const trimmed = tz?.trim();
  if (!trimmed) return getDefaultTimezone();
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: trimmed });
    return trimmed;
  } catch {
    return getDefaultTimezone();
  }
}

const formatterCache = new Map<string, Intl.DateTimeFormat>();

function getPartsFormatter(timeZone: string): Intl.DateTimeFormat {
  let fmt = formatterCache.get(timeZone);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat('en-US', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    });
    formatterCache.set(timeZone, fmt);
  }
  return fmt;
}

export function getLocalParts(epochMs: number, timeZone: string): WallClockParts {
  const safeTz = normalizeTimezone(timeZone);
  const parts = getPartsFormatter(safeTz).formatToParts(new Date(epochMs));
  const map: Record<string, number> = {};
  for (const part of parts) {
    if (part.type !== 'literal') {
      map[part.type] = Number.parseInt(part.value, 10);
    }
  }
  return {
    year: map.year ?? 1970,
    month: map.month ?? 1,
    day: map.day ?? 1,
    hour: map.hour === 24 ? 0 : (map.hour ?? 0),
    minute: map.minute ?? 0,
    second: map.second ?? 0,
  };
}

export function formatDateKey(parts: Pick<WallClockParts, 'year' | 'month' | 'day'>): string {
  const y = String(parts.year).padStart(4, '0');
  const m = String(parts.month).padStart(2, '0');
  const d = String(parts.day).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function getDateKeyAt(epochMs: number, timeZone: string): string {
  return formatDateKey(getLocalParts(epochMs, timeZone));
}

function getTimezoneOffsetMs(epochMs: number, timeZone: string): number {
  const local = getLocalParts(epochMs, timeZone);
  const asUtc = Date.UTC(local.year, local.month - 1, local.day, local.hour, local.minute, local.second);
  // Truncate sub-second from epochMs so offset is an exact minute/second delta
  const truncatedEpoch = Math.floor(epochMs / 1000) * 1000;
  return asUtc - truncatedEpoch;
}

export function zonedWallClockToEpochMs(parts: WallClockParts, timeZone: string): number {
  const safeTz = normalizeTimezone(timeZone);
  const utcGuess = Date.UTC(
    parts.year,
    parts.month - 1,
    parts.day,
    parts.hour,
    parts.minute,
    parts.second,
  );
  const offset1 = getTimezoneOffsetMs(utcGuess, safeTz);
  const candidate = utcGuess - offset1;
  const offset2 = getTimezoneOffsetMs(candidate, safeTz);
  return utcGuess - offset2;
}

function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

function addCalendarDays(
  parts: Pick<WallClockParts, 'year' | 'month' | 'day'>,
  days: number,
): Pick<WallClockParts, 'year' | 'month' | 'day'> {
  const d = new Date(Date.UTC(parts.year, parts.month - 1, parts.day + days));
  return {
    year: d.getUTCFullYear(),
    month: d.getUTCMonth() + 1,
    day: d.getUTCDate(),
  };
}

function dayOfWeek(parts: Pick<WallClockParts, 'year' | 'month' | 'day'>): number {
  return new Date(Date.UTC(parts.year, parts.month - 1, parts.day)).getUTCDay();
}

function addCalendarMonths(
  anchor: Pick<WallClockParts, 'year' | 'month' | 'day'>,
  months: number,
): Pick<WallClockParts, 'year' | 'month' | 'day'> {
  const totalMonths = (anchor.year * 12 + (anchor.month - 1)) + months;
  const year = Math.floor(totalMonths / 12);
  const month = ((totalMonths % 12) + 12) % 12 + 1;
  const day = Math.min(anchor.day, daysInMonth(year, month));
  return { year, month, day };
}

const DATE_ONLY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const NAIVE_DATETIME_RE = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?$/;

/**
 * Parses an ISO timestamp, naive local datetime (interpreted in `timezone`),
 * or date-only string (`YYYY-MM-DD`).
 */
export function parseCalendarTimestamp(
  value: string,
  timeZone: string,
  options?: { dateOnlyEndExclusive?: boolean },
): { epochMs: number; isDateOnly: boolean } {
  const trimmed = value.trim();
  const dateOnly = DATE_ONLY_RE.exec(trimmed);
  if (dateOnly) {
    const base = {
      year: Number.parseInt(dateOnly[1]!, 10),
      month: Number.parseInt(dateOnly[2]!, 10),
      day: Number.parseInt(dateOnly[3]!, 10),
    };
    const dateParts = options?.dateOnlyEndExclusive ? addCalendarDays(base, 1) : base;
    return {
      epochMs: zonedWallClockToEpochMs({ ...dateParts, hour: 0, minute: 0, second: 0 }, timeZone),
      isDateOnly: true,
    };
  }

  const naive = NAIVE_DATETIME_RE.exec(trimmed);
  if (naive) {
    return {
      epochMs: zonedWallClockToEpochMs(
        {
          year: Number.parseInt(naive[1]!, 10),
          month: Number.parseInt(naive[2]!, 10),
          day: Number.parseInt(naive[3]!, 10),
          hour: Number.parseInt(naive[4]!, 10),
          minute: Number.parseInt(naive[5]!, 10),
          second: naive[6] ? Number.parseInt(naive[6], 10) : 0,
        },
        timeZone,
      ),
      isDateOnly: false,
    };
  }

  const parsed = Date.parse(trimmed);
  if (!Number.isFinite(parsed)) {
    throw new Error(`Invalid timestamp: "${value}"`);
  }
  return { epochMs: parsed, isDateOnly: false };
}

export function overlapsRange(
  startMs: number,
  endMs: number,
  rangeStartMs: number,
  rangeEndMs: number,
): boolean {
  if (startMs === endMs) {
    return startMs >= rangeStartMs && startMs < rangeEndMs;
  }
  return startMs < rangeEndMs && endMs > rangeStartMs;
}

export function expandEventOccurrences(
  event: CalendarEvent,
  rangeStartMs: number,
  rangeEndMs: number,
  maxOccurrences = MAX_OCCURRENCES_PER_EVENT,
): CalendarOccurrence[] {
  const tz = normalizeTimezone(event.timezone);

  if (!event.recurrence) {
    if (!overlapsRange(event.startAtMs, event.endAtMs, rangeStartMs, rangeEndMs)) {
      return [];
    }
    const dateKey = getDateKeyAt(event.startAtMs, tz);
    return [
      {
        ...event,
        occurrenceId: event.id,
        eventId: event.id,
        occurrenceDate: dateKey,
        isRecurringInstance: false,
      },
    ];
  }

  const { freq, interval = 1, until, count, exceptions = [] } = event.recurrence;
  const exceptionSet = new Set(exceptions);
  const durationMs = Math.max(0, event.endAtMs - event.startAtMs);
  const untilMs = until
    ? parseCalendarTimestamp(until, tz, { dateOnlyEndExclusive: true }).epochMs
    : Number.POSITIVE_INFINITY;

  const anchor = getLocalParts(event.startAtMs, tz);
  const results: CalendarOccurrence[] = [];

  let generatedCount = 0; // Total occurrences including before rangeStartMs (for `count`)
  let weekdayOffsetDays = 0;

  for (let step = 0; step < MAX_STEP_ITERATIONS; step++) {
    let dateParts: Pick<WallClockParts, 'year' | 'month' | 'day'>;

    if (freq === 'daily') {
      dateParts = addCalendarDays(anchor, step * interval);
    } else if (freq === 'weekly') {
      dateParts = addCalendarDays(anchor, step * interval * 7);
    } else if (freq === 'monthly') {
      dateParts = addCalendarMonths(anchor, step * interval);
    } else {
      // weekdays (Mon-Fri)
      if (step === 0) {
        dateParts = { year: anchor.year, month: anchor.month, day: anchor.day };
        const dow = dayOfWeek(dateParts);
        if (dow === 0 || dow === 6) {
          // Advance to next Monday if anchor somehow fell on a weekend
          const shift = dow === 6 ? 2 : 1;
          weekdayOffsetDays += shift;
          dateParts = addCalendarDays(anchor, weekdayOffsetDays);
        }
      } else {
        let remaining = interval;
        while (remaining > 0) {
          weekdayOffsetDays += 1;
          const candidate = addCalendarDays(anchor, weekdayOffsetDays);
          const dow = dayOfWeek(candidate);
          if (dow >= 1 && dow <= 5) {
            remaining -= 1;
          }
        }
        dateParts = addCalendarDays(anchor, weekdayOffsetDays);
      }
    }

    const occStartMs = zonedWallClockToEpochMs(
      {
        ...dateParts,
        hour: anchor.hour,
        minute: anchor.minute,
        second: anchor.second,
      },
      tz,
    );
    const occEndMs = occStartMs + durationMs;

    if (occStartMs >= untilMs) break;
    if (occStartMs >= rangeEndMs) break;

    generatedCount += 1;
    if (count && generatedCount > count) break;

    const dateKey = formatDateKey(dateParts);
    if (!exceptionSet.has(dateKey) && overlapsRange(occStartMs, occEndMs, rangeStartMs, rangeEndMs)) {
      results.push({
        ...event,
        occurrenceId: `${event.id}::${dateKey}`,
        eventId: event.id,
        occurrenceDate: dateKey,
        isRecurringInstance: true,
        startAtMs: occStartMs,
        endAtMs: occEndMs,
        startAt: new Date(occStartMs).toISOString(),
        endAt: new Date(occEndMs).toISOString(),
      });
      if (results.length >= maxOccurrences) break;
    }
  }

  return results;
}

export type NamedAgendaRange = 'today' | 'tomorrow' | 'this_week' | 'next_7_days';

export function resolveNamedRange(
  range: NamedAgendaRange,
  timeZone: string,
  nowMs = Date.now(),
): { startMs: number; endMs: number } {
  const tz = normalizeTimezone(timeZone);
  const today = getLocalParts(nowMs, tz);
  const startOfToday = zonedWallClockToEpochMs(
    { year: today.year, month: today.month, day: today.day, hour: 0, minute: 0, second: 0 },
    tz,
  );

  if (range === 'today') {
    const tomorrow = addCalendarDays(today, 1);
    return {
      startMs: startOfToday,
      endMs: zonedWallClockToEpochMs({ ...tomorrow, hour: 0, minute: 0, second: 0 }, tz),
    };
  }
  if (range === 'tomorrow') {
    const tomorrow = addCalendarDays(today, 1);
    const dayAfter = addCalendarDays(today, 2);
    return {
      startMs: zonedWallClockToEpochMs({ ...tomorrow, hour: 0, minute: 0, second: 0 }, tz),
      endMs: zonedWallClockToEpochMs({ ...dayAfter, hour: 0, minute: 0, second: 0 }, tz),
    };
  }
  if (range === 'this_week') {
    // Monday-start week
    const dow = dayOfWeek(today);
    const diffToMonday = dow === 0 ? -6 : 1 - dow;
    const monday = addCalendarDays(today, diffToMonday);
    const nextMonday = addCalendarDays(monday, 7);
    return {
      startMs: zonedWallClockToEpochMs({ ...monday, hour: 0, minute: 0, second: 0 }, tz),
      endMs: zonedWallClockToEpochMs({ ...nextMonday, hour: 0, minute: 0, second: 0 }, tz),
    };
  }
  // next_7_days
  const plus7 = addCalendarDays(today, 7);
  return {
    startMs: startOfToday,
    endMs: zonedWallClockToEpochMs({ ...plus7, hour: 0, minute: 0, second: 0 }, tz),
  };
}

export function enumerateLocalDates(
  startMs: number,
  endMs: number,
  timeZone: string,
): Array<Pick<WallClockParts, 'year' | 'month' | 'day'>> {
  const tz = normalizeTimezone(timeZone);
  const start = getLocalParts(startMs, tz);
  const result: Array<Pick<WallClockParts, 'year' | 'month' | 'day'>> = [];
  for (let i = 0; i < 400; i++) {
    const day = addCalendarDays(start, i);
    const dayStart = zonedWallClockToEpochMs({ ...day, hour: 0, minute: 0, second: 0 }, tz);
    if (dayStart >= endMs) break;
    result.push(day);
  }
  return result;
}
