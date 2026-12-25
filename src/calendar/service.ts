import { randomUUID } from 'node:crypto';
import {
  CalendarEventCreateInputSchema,
  CalendarEventUpdateInputSchema,
  type CalendarCreatedBy,
  type CalendarEvent,
  type CalendarEventCategory,
  type CalendarEventCreateInput,
  type CalendarEventStatus,
  type CalendarEventUpdateInput,
  type CalendarFreeSlot,
  type CalendarOccurrence,
  type CalendarRecurrenceInput,
  type CalendarUpdatedRealtimeEvent,
} from '@xopcai/gateway-contract';

import { searchCalendarEventsFast } from '../storage/sqlite/global-search-repository.js';
import { runSqliteWriteTransaction } from '../storage/sqlite/transaction.js';
import { createLogger } from '../utils/logger.js';
import {
  enumerateLocalDates,
  expandEventOccurrences,
  formatDateKey,
  getDateKeyAt,
  getDefaultTimezone,
  normalizeTimezone,
  overlapsRange,
  parseCalendarTimestamp,
  resolveNamedRange,
  zonedWallClockToEpochMs,
  type NamedAgendaRange,
} from './recurrence.js';
import {
  deleteCalendarEventById,
  findExactTimeDuplicate,
  getCalendarEventByExternalKey,
  getCalendarEventById,
  insertCalendarEvent,
  listAllCalendarEvents,
  listCandidateEventsForRange,
  listDistinctCalendarSources,
  updateCalendarEventRecord,
  type CalendarEventPersistRecord,
} from './repository.js';

const log = createLogger('CalendarService');

export class CalendarNotFoundError extends Error {
  readonly code = 'CALENDAR_EVENT_NOT_FOUND';
  constructor(eventId: string) {
    super(`Calendar event not found: ${eventId}`);
    this.name = 'CalendarNotFoundError';
  }
}

export class CalendarRevisionConflictError extends Error {
  readonly code = 'CALENDAR_REVISION_CONFLICT';
  readonly expectedRevision: number;
  readonly actualRevision: number;
  constructor(eventId: string, expectedRevision: number, actualRevision: number) {
    super(`Calendar event ${eventId} revision conflict (expected ${expectedRevision}, actual ${actualRevision})`);
    this.name = 'CalendarRevisionConflictError';
    this.expectedRevision = expectedRevision;
    this.actualRevision = actualRevision;
  }
}

export class CalendarValidationError extends Error {
  readonly code = 'CALENDAR_VALIDATION_ERROR';
  constructor(message: string) {
    super(message);
    this.name = 'CalendarValidationError';
  }
}

export interface CalendarActorMeta {
  createdBy?: CalendarCreatedBy;
  conversationId?: string | null;
}

export interface CalendarListOccurrencesQuery {
  start: string;
  end: string;
  timezone?: string;
  sources?: string[];
  categories?: CalendarEventCategory[];
  includeCancelled?: boolean;
  search?: string;
  limit?: number;
}

export interface CalendarSearchQuery {
  query?: string;
  start?: string;
  end?: string;
  timezone?: string;
  source?: string;
  category?: CalendarEventCategory;
  status?: CalendarEventStatus;
  includeCancelled?: boolean;
  limit?: number;
}

export interface CalendarCheckConflictsInput {
  startAt: string;
  endAt: string;
  timezone?: string;
  excludeEventId?: string;
  includeAllDay?: boolean;
}

export interface CalendarFindFreeSlotsInput {
  start: string;
  end: string;
  timezone?: string;
  minDurationMinutes?: number;
  workHoursStart?: string; // "HH:MM", e.g. "09:00"
  workHoursEnd?: string; // "HH:MM", e.g. "18:00"
  includeAllDayAsBusy?: boolean;
}

export interface CalendarAgendaInput {
  range?: NamedAgendaRange;
  start?: string;
  end?: string;
  timezone?: string;
  includeCancelled?: boolean;
}

export interface CalendarUpsertResult {
  action: 'created' | 'updated' | 'unchanged';
  event: CalendarEvent;
  conflicts: CalendarOccurrence[];
}

export interface CalendarBatchUpsertResult {
  created: number;
  updated: number;
  unchanged: number;
  events: CalendarEvent[];
  results: Array<{
    action: 'created' | 'updated' | 'unchanged';
    event: CalendarEvent;
    conflicts: CalendarOccurrence[];
  }>;
}

export interface CalendarServiceOptions {
  onCalendarUpdated?: (event: CalendarUpdatedRealtimeEvent) => void;
}

function normalizeOptionalString(value: string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function normalizeSource(value: string | undefined): string {
  const trimmed = value?.trim().toLowerCase();
  return trimmed && trimmed.length > 0 ? trimmed.slice(0, 120) : 'manual';
}

function parseTimeBounds(
  startAt: string,
  endAt: string,
  timezone: string,
  allDay: boolean,
): { startAtMs: number; endAtMs: number } {
  const startParsed = parseCalendarTimestamp(startAt, timezone, { dateOnlyEndExclusive: false });
  const endParsed = parseCalendarTimestamp(endAt, timezone, {
    dateOnlyEndExclusive: allDay,
  });

  let startAtMs = startParsed.epochMs;
  let endAtMs = endParsed.epochMs;

  // If allDay was requested with identical ISO timestamps (e.g. midnight to midnight), expand to 1 day.
  if (allDay && endAtMs === startAtMs) {
    endAtMs = startAtMs + 24 * 60 * 60 * 1000;
  }

  if (endAtMs < startAtMs) {
    throw new CalendarValidationError('endAt must be greater than or equal to startAt');
  }
  return { startAtMs, endAtMs };
}

function normalizeRecurrenceFields(
  recurrence: CalendarRecurrenceInput | null | undefined,
  timezone: string,
): Pick<
  CalendarEventPersistRecord,
  'recurrenceFreq' | 'recurrenceInterval' | 'recurrenceUntilMs' | 'recurrenceCount' | 'recurrenceExceptions'
> {
  if (!recurrence) {
    return {
      recurrenceFreq: null,
      recurrenceInterval: 1,
      recurrenceUntilMs: null,
      recurrenceCount: null,
      recurrenceExceptions: [],
    };
  }
  const untilMs = recurrence.until
    ? parseCalendarTimestamp(recurrence.until, timezone, { dateOnlyEndExclusive: true }).epochMs
    : null;
  const exceptions = [...new Set(recurrence.exceptions ?? [])].sort();
  return {
    recurrenceFreq: recurrence.freq,
    recurrenceInterval: Math.max(1, recurrence.interval ?? 1),
    recurrenceUntilMs: untilMs,
    recurrenceCount: recurrence.count ?? null,
    recurrenceExceptions: exceptions,
  };
}

function parseHourMinute(value: string, fallbackHour: number, fallbackMinute: number): { hour: number; minute: number } {
  const match = /^(\d{1,2}):(\d{2})$/.exec(value.trim());
  if (!match) return { hour: fallbackHour, minute: fallbackMinute };
  const hour = Number.parseInt(match[1]!, 10);
  const minute = Number.parseInt(match[2]!, 10);
  if (hour < 0 || hour > 24 || minute < 0 || minute > 59 || (hour === 24 && minute > 0)) {
    return { hour: fallbackHour, minute: fallbackMinute };
  }
  return { hour, minute };
}

function sameMaterialEventContent(existing: CalendarEvent, next: CalendarEventPersistRecord): boolean {
  const existingRec = existing.recurrence;
  const existingUntilMs = existingRec?.until ? Date.parse(existingRec.until) : null;
  const existingExceptions = JSON.stringify(existingRec?.exceptions ?? []);
  const nextExceptions = JSON.stringify(next.recurrenceExceptions);

  return (
    existing.title === next.title &&
    existing.startAtMs === next.startAtMs &&
    existing.endAtMs === next.endAtMs &&
    existing.allDay === next.allDay &&
    existing.timezone === next.timezone &&
    existing.status === next.status &&
    existing.category === next.category &&
    (existing.location ?? null) === next.location &&
    (existing.meetingUrl ?? null) === next.meetingUrl &&
    (existing.notes ?? null) === next.notes &&
    existing.source === next.source &&
    (existing.sourceUrl ?? null) === next.sourceUrl &&
    (existing.externalKey ?? null) === next.externalKey &&
    (existingRec?.freq ?? null) === next.recurrenceFreq &&
    (existingRec?.interval ?? 1) === next.recurrenceInterval &&
    existingUntilMs === next.recurrenceUntilMs &&
    (existingRec?.count ?? null) === next.recurrenceCount &&
    existingExceptions === nextExceptions
  );
}

function eventToPersistRecord(event: CalendarEvent): CalendarEventPersistRecord {
  return {
    id: event.id,
    title: event.title,
    startAtMs: event.startAtMs,
    endAtMs: event.endAtMs,
    allDay: event.allDay,
    timezone: event.timezone,
    status: event.status,
    category: event.category,
    location: event.location ?? null,
    meetingUrl: event.meetingUrl ?? null,
    notes: event.notes ?? null,
    source: event.source,
    sourceUrl: event.sourceUrl ?? null,
    externalKey: event.externalKey ?? null,
    recurrenceFreq: event.recurrence?.freq ?? null,
    recurrenceInterval: event.recurrence?.interval ?? 1,
    recurrenceUntilMs: event.recurrence?.until ? Date.parse(event.recurrence.until) : null,
    recurrenceCount: event.recurrence?.count ?? null,
    recurrenceExceptions: event.recurrence?.exceptions ?? [],
    createdBy: event.createdBy,
    conversationId: event.conversationId ?? null,
    revision: event.revision,
    createdAtMs: event.createdAtMs,
    updatedAtMs: event.updatedAtMs,
  };
}

function matchesSearchText(item: Pick<CalendarEvent, 'title' | 'notes' | 'location' | 'source' | 'sourceUrl'>, needle: string): boolean {
  const q = needle.trim().toLowerCase();
  if (!q) return true;
  const haystack = [item.title, item.notes ?? '', item.location ?? '', item.source, item.sourceUrl ?? '']
    .join('\n')
    .toLowerCase();
  return haystack.includes(q);
}

export class CalendarService {
  private readonly onCalendarUpdated?: (event: CalendarUpdatedRealtimeEvent) => void;

  constructor(options: CalendarServiceOptions = {}) {
    this.onCalendarUpdated = options.onCalendarUpdated;
  }

  private emitUpdated(event: CalendarUpdatedRealtimeEvent): void {
    try {
      this.onCalendarUpdated?.(event);
    } catch (err) {
      log.warn({ err }, 'Calendar update listener failed');
    }
  }

  getEvent(eventId: string): CalendarEvent | null {
    return getCalendarEventById(eventId.trim());
  }

  listSources(): string[] {
    return listDistinctCalendarSources();
  }

  listEvents(options?: { includeCancelled?: boolean; limit?: number; offset?: number }): CalendarEvent[] {
    return listAllCalendarEvents(options);
  }

  listOccurrences(query: CalendarListOccurrencesQuery): {
    occurrences: CalendarOccurrence[];
    total: number;
    sources: string[];
    rangeStart: string;
    rangeEnd: string;
  } {
    const tz = normalizeTimezone(query.timezone);
    const rangeStartMs = parseCalendarTimestamp(query.start, tz, { dateOnlyEndExclusive: false }).epochMs;
    const rangeEndMs = parseCalendarTimestamp(query.end, tz, { dateOnlyEndExclusive: true }).epochMs;
    if (rangeEndMs <= rangeStartMs) {
      throw new CalendarValidationError('end must be after start');
    }

    const candidates = listCandidateEventsForRange(rangeStartMs, rangeEndMs, {
      includeCancelled: query.includeCancelled,
    });

    const sourceSet = query.sources?.length
      ? new Set(query.sources.map((s) => s.trim().toLowerCase()).filter(Boolean))
      : null;
    const categorySet = query.categories?.length ? new Set(query.categories) : null;
    const search = query.search?.trim();

    let occurrences: CalendarOccurrence[] = [];
    for (const event of candidates) {
      if (sourceSet && !sourceSet.has(event.source.toLowerCase())) continue;
      if (categorySet && !categorySet.has(event.category)) continue;
      if (search && !matchesSearchText(event, search)) continue;
      const expanded = expandEventOccurrences(event, rangeStartMs, rangeEndMs);
      occurrences.push(...expanded);
    }

    occurrences.sort((a, b) => {
      if (a.startAtMs !== b.startAtMs) return a.startAtMs - b.startAtMs;
      if (a.allDay !== b.allDay) return a.allDay ? -1 : 1;
      if (a.endAtMs !== b.endAtMs) return a.endAtMs - b.endAtMs;
      return a.title.localeCompare(b.title);
    });

    const total = occurrences.length;
    if (query.limit && query.limit > 0 && occurrences.length > query.limit) {
      occurrences = occurrences.slice(0, query.limit);
    }

    return {
      occurrences,
      total,
      sources: listDistinctCalendarSources(),
      rangeStart: new Date(rangeStartMs).toISOString(),
      rangeEnd: new Date(rangeEndMs).toISOString(),
    };
  }

  searchEvents(query: CalendarSearchQuery): CalendarEvent[] {
    const tz = normalizeTimezone(query.timezone);
    const limit = Math.max(1, Math.min(100, query.limit ?? 30));
    const sourceFilter = query.source?.trim().toLowerCase();

    let candidates: CalendarEvent[];
    if (query.start && query.end) {
      const startMs = parseCalendarTimestamp(query.start, tz, { dateOnlyEndExclusive: false }).epochMs;
      const endMs = parseCalendarTimestamp(query.end, tz, { dateOnlyEndExclusive: true }).epochMs;
      candidates = listCandidateEventsForRange(startMs, endMs, {
        includeCancelled: query.includeCancelled || query.status === 'cancelled',
      });
    } else if (query.query?.trim() && !query.includeCancelled && query.status !== 'cancelled') {
      const fast = searchCalendarEventsFast(query.query.trim(), { limit: Math.max(limit * 3, 60) });
      candidates = fast.items
        .map((hit) => getCalendarEventById(hit.id))
        .filter((event): event is CalendarEvent => event !== null);
    } else {
      candidates = listAllCalendarEvents({
        includeCancelled: query.includeCancelled || query.status === 'cancelled',
        limit: 500,
      });
    }

    return candidates
      .filter((event) => {
        if (sourceFilter && event.source.toLowerCase() !== sourceFilter) return false;
        if (query.category && event.category !== query.category) return false;
        if (query.status && event.status !== query.status) return false;
        if (query.query && !matchesSearchText(event, query.query)) return false;
        return true;
      })
      .slice(0, limit);
  }

  checkConflicts(input: CalendarCheckConflictsInput): CalendarOccurrence[] {
    const tz = normalizeTimezone(input.timezone);
    const startMs = parseCalendarTimestamp(input.startAt, tz).epochMs;
    const endMs = parseCalendarTimestamp(input.endAt, tz).epochMs;
    if (endMs <= startMs) return [];

    const candidates = listCandidateEventsForRange(startMs, endMs, { includeCancelled: false });
    const conflicts: CalendarOccurrence[] = [];
    for (const event of candidates) {
      if (input.excludeEventId && event.id === input.excludeEventId) continue;
      if (!input.includeAllDay && event.allDay) continue;
      const expanded = expandEventOccurrences(event, startMs, endMs);
      for (const occ of expanded) {
        if (overlapsRange(occ.startAtMs, occ.endAtMs, startMs, endMs)) {
          conflicts.push(occ);
        }
      }
    }

    conflicts.sort((a, b) => a.startAtMs - b.startAtMs);
    return conflicts;
  }

  findFreeSlots(input: CalendarFindFreeSlotsInput): {
    slots: CalendarFreeSlot[];
    timezone: string;
    rangeStart: string;
    rangeEnd: string;
  } {
    const tz = normalizeTimezone(input.timezone);
    const rangeStartMs = parseCalendarTimestamp(input.start, tz, { dateOnlyEndExclusive: false }).epochMs;
    const rangeEndMs = parseCalendarTimestamp(input.end, tz, { dateOnlyEndExclusive: true }).epochMs;
    if (rangeEndMs <= rangeStartMs) {
      throw new CalendarValidationError('end must be after start');
    }

    const minDurationMs = Math.max(5, input.minDurationMinutes ?? 30) * 60_000;
    const { occurrences } = this.listOccurrences({
      start: new Date(rangeStartMs).toISOString(),
      end: new Date(rangeEndMs).toISOString(),
      timezone: tz,
      includeCancelled: false,
    });

    const busyIntervals: Array<{ start: number; end: number }> = occurrences
      .filter((occ) => input.includeAllDayAsBusy || !occ.allDay)
      .map((occ) => ({
        start: Math.max(rangeStartMs, occ.startAtMs),
        end: Math.min(rangeEndMs, occ.endAtMs),
      }))
      .filter((interval) => interval.end > interval.start)
      .sort((a, b) => a.start - b.start);

    // Merge overlapping busy intervals
    const mergedBusy: Array<{ start: number; end: number }> = [];
    for (const interval of busyIntervals) {
      const last = mergedBusy[mergedBusy.length - 1];
      if (last && interval.start <= last.end) {
        last.end = Math.max(last.end, interval.end);
      } else {
        mergedBusy.push({ ...interval });
      }
    }

    // Build candidate windows (either daily work-hour windows or single full window)
    const windows: Array<{ start: number; end: number }> = [];
    if (input.workHoursStart || input.workHoursEnd) {
      const startHM = parseHourMinute(input.workHoursStart ?? '09:00', 9, 0);
      const endHM = parseHourMinute(input.workHoursEnd ?? '18:00', 18, 0);
      const dates = enumerateLocalDates(rangeStartMs, rangeEndMs, tz);
      for (const date of dates) {
        const wStart = Math.max(
          rangeStartMs,
          zonedWallClockToEpochMs({ ...date, hour: startHM.hour, minute: startHM.minute, second: 0 }, tz),
        );
        const wEnd = Math.min(
          rangeEndMs,
          endHM.hour === 24
            ? zonedWallClockToEpochMs({ ...date, hour: 0, minute: 0, second: 0 }, tz) + 24 * 60 * 60 * 1000
            : zonedWallClockToEpochMs({ ...date, hour: endHM.hour, minute: endHM.minute, second: 0 }, tz),
        );
        if (wEnd > wStart) {
          windows.push({ start: wStart, end: wEnd });
        }
      }
    } else {
      windows.push({ start: rangeStartMs, end: rangeEndMs });
    }

    const slots: CalendarFreeSlot[] = [];
    for (const win of windows) {
      let cursor = win.start;
      for (const busy of mergedBusy) {
        if (busy.end <= cursor) continue;
        if (busy.start >= win.end) break;
        if (busy.start > cursor && busy.start - cursor >= minDurationMs) {
          slots.push({
            startAt: new Date(cursor).toISOString(),
            endAt: new Date(busy.start).toISOString(),
            startAtMs: cursor,
            endAtMs: busy.start,
            durationMinutes: Math.floor((busy.start - cursor) / 60_000),
          });
        }
        cursor = Math.max(cursor, Math.min(busy.end, win.end));
      }
      if (win.end > cursor && win.end - cursor >= minDurationMs) {
        slots.push({
          startAt: new Date(cursor).toISOString(),
          endAt: new Date(win.end).toISOString(),
          startAtMs: cursor,
          endAtMs: win.end,
          durationMinutes: Math.floor((win.end - cursor) / 60_000),
        });
      }
    }

    return {
      slots,
      timezone: tz,
      rangeStart: new Date(rangeStartMs).toISOString(),
      rangeEnd: new Date(rangeEndMs).toISOString(),
    };
  }

  getAgenda(input: CalendarAgendaInput = {}): {
    timezone: string;
    rangeStart: string;
    rangeEnd: string;
    total: number;
    days: Array<{ date: string; occurrences: CalendarOccurrence[] }>;
    conflicts: Array<{ a: string; b: string }>;
  } {
    const tz = normalizeTimezone(input.timezone);
    let rangeStartMs: number;
    let rangeEndMs: number;

    if (input.start && input.end) {
      rangeStartMs = parseCalendarTimestamp(input.start, tz, { dateOnlyEndExclusive: false }).epochMs;
      rangeEndMs = parseCalendarTimestamp(input.end, tz, { dateOnlyEndExclusive: true }).epochMs;
    } else {
      const resolved = resolveNamedRange(input.range ?? 'today', tz);
      rangeStartMs = resolved.startMs;
      rangeEndMs = resolved.endMs;
    }

    const { occurrences } = this.listOccurrences({
      start: new Date(rangeStartMs).toISOString(),
      end: new Date(rangeEndMs).toISOString(),
      timezone: tz,
      includeCancelled: input.includeCancelled,
    });

    const grouped = new Map<string, CalendarOccurrence[]>();
    for (const date of enumerateLocalDates(rangeStartMs, rangeEndMs, tz)) {
      grouped.set(formatDateKey(date), []);
    }
    for (const occ of occurrences) {
      const key = getDateKeyAt(occ.startAtMs, tz);
      const bucket = grouped.get(key);
      if (bucket) {
        bucket.push(occ);
      } else {
        grouped.set(key, [occ]);
      }
    }

    const timed = occurrences.filter((occ) => !occ.allDay && occ.status !== 'cancelled');
    const conflicts: Array<{ a: string; b: string }> = [];
    for (let i = 0; i < timed.length; i++) {
      for (let j = i + 1; j < timed.length; j++) {
        const a = timed[i]!;
        const b = timed[j]!;
        if (b.startAtMs >= a.endAtMs) break;
        conflicts.push({ a: a.occurrenceId, b: b.occurrenceId });
      }
    }

    return {
      timezone: tz,
      rangeStart: new Date(rangeStartMs).toISOString(),
      rangeEnd: new Date(rangeEndMs).toISOString(),
      total: occurrences.length,
      days: [...grouped.entries()].map(([date, list]) => ({ date, occurrences: list })),
      conflicts,
    };
  }

  private buildCreateRecord(
    rawInput: CalendarEventCreateInput,
    meta?: CalendarActorMeta,
  ): CalendarEventPersistRecord {
    const parsed = CalendarEventCreateInputSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new CalendarValidationError(parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '));
    }
    const input = parsed.data;
    const timezone = normalizeTimezone(input.timezone);
    const allDay = input.allDay ?? false;
    const { startAtMs, endAtMs } = parseTimeBounds(input.startAt, input.endAt, timezone, allDay);
    const recurrenceFields = normalizeRecurrenceFields(input.recurrence, timezone);
    const now = Date.now();

    return {
      id: `cal_${randomUUID().replace(/-/g, '').slice(0, 16)}`,
      title: input.title.trim(),
      startAtMs,
      endAtMs,
      allDay,
      timezone,
      status: input.status ?? 'confirmed',
      category: input.category ?? 'work',
      location: normalizeOptionalString(input.location),
      meetingUrl: normalizeOptionalString(input.meetingUrl),
      notes: normalizeOptionalString(input.notes),
      source: normalizeSource(input.source),
      sourceUrl: normalizeOptionalString(input.sourceUrl),
      externalKey: normalizeOptionalString(input.externalKey),
      ...recurrenceFields,
      createdBy: meta?.createdBy ?? 'user',
      conversationId: normalizeOptionalString(meta?.conversationId),
      revision: 1,
      createdAtMs: now,
      updatedAtMs: now,
    };
  }

  createEvent(
    input: CalendarEventCreateInput,
    meta?: CalendarActorMeta,
  ): { event: CalendarEvent; conflicts: CalendarOccurrence[] } {
    const record = this.buildCreateRecord(input, meta);
    const event = runSqliteWriteTransaction(() => insertCalendarEvent(record));
    const conflicts = event.allDay
      ? []
      : this.checkConflicts({
          startAt: event.startAt,
          endAt: event.endAt,
          timezone: event.timezone,
          excludeEventId: event.id,
        });
    this.emitUpdated({ action: 'created', eventId: event.id, updatedAtMs: event.updatedAtMs });
    return { event, conflicts };
  }

  private upsertInsideTransaction(
    input: CalendarEventCreateInput,
    meta?: CalendarActorMeta,
    options?: { dedupeByContent?: boolean },
  ): CalendarUpsertResult {
    const candidate = this.buildCreateRecord(input, meta);

    let existing: CalendarEvent | null = null;
    if (candidate.externalKey) {
      existing = getCalendarEventByExternalKey(candidate.source, candidate.externalKey);
    } else if (options?.dedupeByContent !== false) {
      existing = findExactTimeDuplicate(candidate.title, candidate.startAtMs, candidate.endAtMs);
    }

    if (!existing) {
      const created = insertCalendarEvent(candidate);
      const conflicts = created.allDay
        ? []
        : this.checkConflicts({
            startAt: created.startAt,
            endAt: created.endAt,
            timezone: created.timezone,
            excludeEventId: created.id,
          });
      return { action: 'created', event: created, conflicts };
    }

    const merged: CalendarEventPersistRecord = {
      ...candidate,
      id: existing.id,
      createdBy: existing.createdBy,
      conversationId: existing.conversationId ?? candidate.conversationId,
      createdAtMs: existing.createdAtMs,
      revision: existing.revision + 1,
      updatedAtMs: Date.now(),
      // Preserve user's recurrence exceptions when syncing an existing series
      recurrenceExceptions: candidate.recurrenceExceptions.length > 0
        ? candidate.recurrenceExceptions
        : (existing.recurrence?.exceptions ?? []),
    };

    if (sameMaterialEventContent(existing, merged)) {
      const conflicts = existing.allDay
        ? []
        : this.checkConflicts({
            startAt: existing.startAt,
            endAt: existing.endAt,
            timezone: existing.timezone,
            excludeEventId: existing.id,
          });
      return { action: 'unchanged', event: existing, conflicts };
    }

    const updated = updateCalendarEventRecord(merged);
    const conflicts = updated.allDay
      ? []
      : this.checkConflicts({
          startAt: updated.startAt,
          endAt: updated.endAt,
          timezone: updated.timezone,
          excludeEventId: updated.id,
        });
    return { action: 'updated', event: updated, conflicts };
  }

  upsertEvent(
    input: CalendarEventCreateInput,
    meta?: CalendarActorMeta,
    options?: { dedupeByContent?: boolean },
  ): CalendarUpsertResult {
    const result = runSqliteWriteTransaction(() =>
      this.upsertInsideTransaction(input, meta, options),
    );
    if (result.action !== 'unchanged') {
      this.emitUpdated({
        action: result.action,
        eventId: result.event.id,
        updatedAtMs: result.event.updatedAtMs,
      });
    }
    return result;
  }

  batchUpsertEvents(
    items: CalendarEventCreateInput[],
    meta?: CalendarActorMeta,
    options?: { dedupeByContent?: boolean },
  ): CalendarBatchUpsertResult {
    if (!Array.isArray(items) || items.length === 0) {
      throw new CalendarValidationError('items must be a non-empty array');
    }
    if (items.length > 100) {
      throw new CalendarValidationError('batch_upsert supports at most 100 events per call');
    }

    const results = runSqliteWriteTransaction(() =>
      items.map((item) => this.upsertInsideTransaction(item, meta, options)),
    );

    let created = 0;
    let updated = 0;
    let unchanged = 0;
    const mutatedIds: string[] = [];

    for (const r of results) {
      if (r.action === 'created') {
        created += 1;
        mutatedIds.push(r.event.id);
      } else if (r.action === 'updated') {
        updated += 1;
        mutatedIds.push(r.event.id);
      } else {
        unchanged += 1;
      }
    }

    if (mutatedIds.length > 0) {
      this.emitUpdated({
        action: 'batch_upserted',
        eventIds: mutatedIds,
        updatedAtMs: Date.now(),
      });
    }

    return {
      created,
      updated,
      unchanged,
      events: results.map((r) => r.event),
      results,
    };
  }

  updateEvent(
    eventId: string,
    rawPatch: CalendarEventUpdateInput,
    meta?: CalendarActorMeta,
  ): { event: CalendarEvent; conflicts: CalendarOccurrence[] } {
    const parsed = CalendarEventUpdateInputSchema.safeParse(rawPatch);
    if (!parsed.success) {
      throw new CalendarValidationError(parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '));
    }
    const patch = parsed.data;

    const updatedEvent = runSqliteWriteTransaction(() => {
      const existing = getCalendarEventById(eventId.trim());
      if (!existing) throw new CalendarNotFoundError(eventId);
      if (patch.expectedRevision !== undefined && existing.revision !== patch.expectedRevision) {
        throw new CalendarRevisionConflictError(eventId, patch.expectedRevision, existing.revision);
      }

      // Editing a single occurrence of a recurring series detaches that date into a standalone event.
      if (patch.scope === 'occurrence' && existing.recurrence && patch.occurrenceDate) {
        const nextExceptions = [...new Set([...existing.recurrence.exceptions, patch.occurrenceDate])].sort();
        const parentRecord = eventToPersistRecord(existing);
        parentRecord.recurrenceExceptions = nextExceptions;
        parentRecord.revision = existing.revision + 1;
        parentRecord.updatedAtMs = Date.now();
        updateCalendarEventRecord(parentRecord);

        const tz = normalizeTimezone(patch.timezone ?? existing.timezone);
        const allDay = patch.allDay ?? existing.allDay;
        const startAt = patch.startAt ?? existing.startAt;
        const endAt = patch.endAt ?? existing.endAt;
        const { startAtMs, endAtMs } = parseTimeBounds(startAt, endAt, tz, allDay);
        const now = Date.now();

        return insertCalendarEvent({
          id: `cal_${randomUUID().replace(/-/g, '').slice(0, 16)}`,
          title: patch.title?.trim() ?? existing.title,
          startAtMs,
          endAtMs,
          allDay,
          timezone: tz,
          status: patch.status ?? existing.status,
          category: patch.category ?? existing.category,
          location: patch.location !== undefined ? normalizeOptionalString(patch.location) : (existing.location ?? null),
          meetingUrl: patch.meetingUrl !== undefined ? normalizeOptionalString(patch.meetingUrl) : (existing.meetingUrl ?? null),
          notes: patch.notes !== undefined ? normalizeOptionalString(patch.notes) : (existing.notes ?? null),
          source: patch.source !== undefined ? normalizeSource(patch.source) : existing.source,
          sourceUrl: patch.sourceUrl !== undefined ? normalizeOptionalString(patch.sourceUrl) : (existing.sourceUrl ?? null),
          externalKey: null,
          recurrenceFreq: null,
          recurrenceInterval: 1,
          recurrenceUntilMs: null,
          recurrenceCount: null,
          recurrenceExceptions: [],
          createdBy: meta?.createdBy ?? existing.createdBy,
          conversationId: normalizeOptionalString(meta?.conversationId) ?? existing.conversationId ?? null,
          revision: 1,
          createdAtMs: now,
          updatedAtMs: now,
        });
      }

      const timezone = normalizeTimezone(patch.timezone ?? existing.timezone);
      const allDay = patch.allDay ?? existing.allDay;
      const startAt = patch.startAt ?? existing.startAt;
      const endAt = patch.endAt ?? existing.endAt;
      const { startAtMs, endAtMs } = parseTimeBounds(startAt, endAt, timezone, allDay);

      const nextRecurrence =
        patch.recurrence === undefined
          ? {
              recurrenceFreq: existing.recurrence?.freq ?? null,
              recurrenceInterval: existing.recurrence?.interval ?? 1,
              recurrenceUntilMs: existing.recurrence?.until ? Date.parse(existing.recurrence.until) : null,
              recurrenceCount: existing.recurrence?.count ?? null,
              recurrenceExceptions: existing.recurrence?.exceptions ?? [],
            }
          : normalizeRecurrenceFields(patch.recurrence, timezone);

      const nextRecord: CalendarEventPersistRecord = {
        ...eventToPersistRecord(existing),
        title: patch.title !== undefined ? patch.title.trim() : existing.title,
        startAtMs,
        endAtMs,
        allDay,
        timezone,
        status: patch.status ?? existing.status,
        category: patch.category ?? existing.category,
        location: patch.location !== undefined ? normalizeOptionalString(patch.location) : (existing.location ?? null),
        meetingUrl: patch.meetingUrl !== undefined ? normalizeOptionalString(patch.meetingUrl) : (existing.meetingUrl ?? null),
        notes: patch.notes !== undefined ? normalizeOptionalString(patch.notes) : (existing.notes ?? null),
        source: patch.source !== undefined ? normalizeSource(patch.source) : existing.source,
        sourceUrl: patch.sourceUrl !== undefined ? normalizeOptionalString(patch.sourceUrl) : (existing.sourceUrl ?? null),
        externalKey: patch.externalKey !== undefined ? normalizeOptionalString(patch.externalKey) : (existing.externalKey ?? null),
        ...nextRecurrence,
        revision: existing.revision + 1,
        updatedAtMs: Date.now(),
      };

      return updateCalendarEventRecord(nextRecord);
    });

    const conflicts = updatedEvent.allDay
      ? []
      : this.checkConflicts({
          startAt: updatedEvent.startAt,
          endAt: updatedEvent.endAt,
          timezone: updatedEvent.timezone,
          excludeEventId: updatedEvent.id,
        });
    this.emitUpdated({
      action: 'updated',
      eventId: updatedEvent.id,
      updatedAtMs: updatedEvent.updatedAtMs,
    });
    return { event: updatedEvent, conflicts };
  }

  deleteEvent(
    eventId: string,
    options?: {
      expectedRevision?: number;
      scope?: 'series' | 'occurrence';
      occurrenceDate?: string;
    },
  ): { deleted: boolean; event?: CalendarEvent } {
    const outcome = runSqliteWriteTransaction(() => {
      const existing = getCalendarEventById(eventId.trim());
      if (!existing) throw new CalendarNotFoundError(eventId);
      if (options?.expectedRevision !== undefined && existing.revision !== options.expectedRevision) {
        throw new CalendarRevisionConflictError(eventId, options.expectedRevision, existing.revision);
      }

      if (options?.scope === 'occurrence' && existing.recurrence && options.occurrenceDate) {
        const record = eventToPersistRecord(existing);
        record.recurrenceExceptions = [...new Set([...existing.recurrence.exceptions, options.occurrenceDate])].sort();
        record.revision = existing.revision + 1;
        record.updatedAtMs = Date.now();
        const updated = updateCalendarEventRecord(record);
        return { deleted: true, event: updated, action: 'updated' as const };
      }

      const deleted = deleteCalendarEventById(existing.id);
      return { deleted, action: 'deleted' as const };
    });

    this.emitUpdated({
      action: outcome.action,
      eventId: eventId.trim(),
      updatedAtMs: Date.now(),
    });
    return { deleted: outcome.deleted, event: outcome.event };
  }
}

export { getDefaultTimezone };
