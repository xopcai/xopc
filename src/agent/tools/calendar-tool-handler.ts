import {
  PRODUCT_DELIVERY_VERSION,
  type CalendarEvent,
  type CalendarEventCategory,
  type CalendarEventCreateInput,
  type CalendarEventStatus,
  type CalendarEventUpdateInput,
  type CalendarOccurrence,
  type ProductDeliveryEnvelope,
  type ProductReference,
} from '@xopcai/gateway-contract';

import type { CalendarService, NamedAgendaRange } from '../../calendar/index.js';
import {
  enumValue,
  finiteNumber,
  optionalString,
  record,
  stringArray,
  trimString,
} from './xopc-use-shared.js';

const STATUS_SET = new Set<CalendarEventStatus>(['confirmed', 'tentative', 'cancelled']);
const CATEGORY_SET = new Set<CalendarEventCategory>([
  'work',
  'meeting',
  'focus',
  'personal',
  'deadline',
  'other',
]);
const RANGE_SET = new Set<NamedAgendaRange>(['today', 'tomorrow', 'this_week', 'next_7_days']);
const FREQ_SET = new Set(['daily', 'weekdays', 'weekly', 'monthly'] as const);

export function formatEventTimeSummary(event: Pick<CalendarEvent, 'startAt' | 'endAt' | 'allDay' | 'timezone' | 'source' | 'location'>): string {
  try {
    const startDate = new Date(event.startAt);
    const endDate = new Date(event.endAt);
    const tz = event.timezone || undefined;
    if (event.allDay) {
      const dateStr = new Intl.DateTimeFormat('en-CA', {
        timeZone: tz,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      }).format(startDate);
      return `${dateStr} · All day${event.source && event.source !== 'manual' ? ` · ${event.source}` : ''}`;
    }
    const startStr = new Intl.DateTimeFormat('en-CA', {
      timeZone: tz,
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }).format(startDate);
    const endTime = new Intl.DateTimeFormat('en-GB', {
      timeZone: tz,
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }).format(endDate);
    const parts = [`${startStr}–${endTime}`];
    if (event.location) parts.push(event.location);
    if (event.source && event.source !== 'manual') parts.push(event.source);
    return parts.join(' · ');
  } catch {
    return `${event.startAt} – ${event.endAt}`;
  }
}

export function calendarEventReference(event: CalendarEvent): ProductReference {
  return {
    kind: 'calendar_event',
    id: event.id,
    title: event.title,
    summary: formatEventTimeSummary(event),
    status: event.status,
    revision: String(event.revision),
    capabilities: ['open', 'edit'],
  };
}

export function calendarDeliveryForEvent(
  event: CalendarEvent,
  operation: 'created' | 'updated' | 'opened',
): ProductDeliveryEnvelope {
  return {
    version: PRODUCT_DELIVERY_VERSION,
    operation,
    primary: calendarEventReference(event),
  };
}

export function calendarDeliveryForList(
  events: CalendarEvent[],
  operation: 'created' | 'updated' | 'opened',
): ProductDeliveryEnvelope | undefined {
  if (events.length === 0) return undefined;
  if (events.length === 1) {
    return calendarDeliveryForEvent(events[0]!, operation);
  }
  return {
    version: PRODUCT_DELIVERY_VERSION,
    operation,
    presentation: {
      kind: 'table',
      items: events.slice(0, 50).map((event) => ({
        ...calendarEventReference(event),
        capabilities: ['open'],
      })),
      truncated: events.length > 50,
    },
  };
}

export function summarizeCalendarEvent(event: CalendarEvent) {
  return {
    id: event.id,
    title: event.title,
    startAt: event.startAt,
    endAt: event.endAt,
    allDay: event.allDay,
    timezone: event.timezone,
    status: event.status,
    category: event.category,
    ...(event.location ? { location: event.location } : {}),
    ...(event.meetingUrl ? { meetingUrl: event.meetingUrl } : {}),
    ...(event.notes ? { notes: event.notes.slice(0, 1200) } : {}),
    source: event.source,
    ...(event.sourceUrl ? { sourceUrl: event.sourceUrl } : {}),
    ...(event.externalKey ? { externalKey: event.externalKey } : {}),
    ...(event.recurrence ? { recurrence: event.recurrence } : {}),
    createdBy: event.createdBy,
    revision: event.revision,
  };
}

export function summarizeCalendarOccurrence(occ: CalendarOccurrence) {
  return {
    occurrenceId: occ.occurrenceId,
    eventId: occ.eventId,
    occurrenceDate: occ.occurrenceDate,
    isRecurringInstance: occ.isRecurringInstance,
    title: occ.title,
    startAt: occ.startAt,
    endAt: occ.endAt,
    allDay: occ.allDay,
    timezone: occ.timezone,
    status: occ.status,
    category: occ.category,
    ...(occ.location ? { location: occ.location } : {}),
    ...(occ.meetingUrl ? { meetingUrl: occ.meetingUrl } : {}),
    source: occ.source,
    ...(occ.sourceUrl ? { sourceUrl: occ.sourceUrl } : {}),
    revision: occ.revision,
  };
}

function parseRecurrenceArg(raw: unknown): CalendarEventCreateInput['recurrence'] {
  if (raw === null) return null;
  if (raw === undefined) return undefined;
  const obj = record(raw);
  if (!obj) return undefined;
  const freq = enumValue(obj.freq, FREQ_SET);
  if (!freq) return undefined;
  const interval = finiteNumber(obj.interval);
  const count = finiteNumber(obj.count);
  const until = optionalString(obj.until);
  const exceptions = stringArray(obj.exceptions);
  return {
    freq,
    ...(interval !== undefined ? { interval: Math.trunc(interval) } : {}),
    ...(until !== undefined ? { until } : {}),
    ...(count !== undefined ? { count: Math.trunc(count) } : {}),
    ...(exceptions !== undefined ? { exceptions } : {}),
  };
}

function parseCreateArgs(args: Record<string, unknown>): CalendarEventCreateInput {
  const title = trimString(args.title);
  const startAt = trimString(args.startAt);
  const endAt = trimString(args.endAt);
  if (!title) throw new Error('title is required');
  if (!startAt) throw new Error('startAt is required');
  if (!endAt) throw new Error('endAt is required');

  return {
    title,
    startAt,
    endAt,
    ...(typeof args.allDay === 'boolean' ? { allDay: args.allDay } : {}),
    ...(trimString(args.timezone) ? { timezone: trimString(args.timezone) } : {}),
    ...(enumValue(args.status, STATUS_SET) ? { status: enumValue(args.status, STATUS_SET) } : {}),
    ...(enumValue(args.category, CATEGORY_SET) ? { category: enumValue(args.category, CATEGORY_SET) } : {}),
    ...(optionalString(args.location) !== undefined ? { location: optionalString(args.location) } : {}),
    ...(optionalString(args.meetingUrl) !== undefined ? { meetingUrl: optionalString(args.meetingUrl) } : {}),
    ...(optionalString(args.notes) !== undefined ? { notes: optionalString(args.notes) } : {}),
    ...(trimString(args.source) ? { source: trimString(args.source) } : {}),
    ...(optionalString(args.sourceUrl) !== undefined ? { sourceUrl: optionalString(args.sourceUrl) } : {}),
    ...(optionalString(args.externalKey) !== undefined ? { externalKey: optionalString(args.externalKey) } : {}),
    ...(args.recurrence !== undefined ? { recurrence: parseRecurrenceArg(args.recurrence) } : {}),
  };
}

function parseUpdateArgs(args: Record<string, unknown>): CalendarEventUpdateInput {
  const patch: CalendarEventUpdateInput = {};
  if (trimString(args.title)) patch.title = trimString(args.title);
  if (trimString(args.startAt)) patch.startAt = trimString(args.startAt);
  if (trimString(args.endAt)) patch.endAt = trimString(args.endAt);
  if (typeof args.allDay === 'boolean') patch.allDay = args.allDay;
  if (trimString(args.timezone)) patch.timezone = trimString(args.timezone);
  const status = enumValue(args.status, STATUS_SET);
  if (status) patch.status = status;
  const category = enumValue(args.category, CATEGORY_SET);
  if (category) patch.category = category;
  if (optionalString(args.location) !== undefined) patch.location = optionalString(args.location);
  if (optionalString(args.meetingUrl) !== undefined) patch.meetingUrl = optionalString(args.meetingUrl);
  if (optionalString(args.notes) !== undefined) patch.notes = optionalString(args.notes);
  if (trimString(args.source)) patch.source = trimString(args.source);
  if (optionalString(args.sourceUrl) !== undefined) patch.sourceUrl = optionalString(args.sourceUrl);
  if (optionalString(args.externalKey) !== undefined) patch.externalKey = optionalString(args.externalKey);
  if (args.recurrence !== undefined) patch.recurrence = parseRecurrenceArg(args.recurrence);
  const expectedRevision = finiteNumber(args.expectedRevision);
  if (expectedRevision !== undefined) patch.expectedRevision = Math.trunc(expectedRevision);
  if (args.scope === 'series' || args.scope === 'occurrence') patch.scope = args.scope;
  if (trimString(args.occurrenceDate)) patch.occurrenceDate = trimString(args.occurrenceDate);
  return patch;
}

export interface CalendarCommandOutcome {
  result: Record<string, unknown>;
  delivery?: ProductDeliveryEnvelope;
}

export function executeCalendarCommand(
  calendar: CalendarService,
  command: string,
  args: Record<string, unknown>,
  options: {
    dryRun?: boolean;
    conversationId?: string;
  } = {},
): CalendarCommandOutcome {
  const dryRun = options.dryRun === true;
  const meta = {
    createdBy: 'agent' as const,
    conversationId: options.conversationId ?? null,
  };

  switch (command) {
    case 'agenda': {
      const range = enumValue(args.range, RANGE_SET);
      const start = trimString(args.start);
      const end = trimString(args.end);
      const timezone = trimString(args.timezone);
      const includeCancelled = args.includeCancelled === true;
      const agenda = calendar.getAgenda({ range, start, end, timezone, includeCancelled });
      return {
        result: {
          ok: true,
          timezone: agenda.timezone,
          rangeStart: agenda.rangeStart,
          rangeEnd: agenda.rangeEnd,
          total: agenda.total,
          days: agenda.days.map((day) => ({
            date: day.date,
            events: day.occurrences.map(summarizeCalendarOccurrence),
          })),
          conflicts: agenda.conflicts,
        },
      };
    }

    case 'list': {
      const start = trimString(args.start);
      const end = trimString(args.end);
      if (!start || !end) {
        // Fallback to this_week if agent omits start/end for convenience
        const agenda = calendar.getAgenda({
          range: enumValue(args.range, RANGE_SET) ?? 'this_week',
          timezone: trimString(args.timezone),
          includeCancelled: args.includeCancelled === true,
        });
        const occurrences = agenda.days.flatMap((d) => d.occurrences);
        return {
          result: {
            ok: true,
            rangeStart: agenda.rangeStart,
            rangeEnd: agenda.rangeEnd,
            total: occurrences.length,
            occurrences: occurrences.map(summarizeCalendarOccurrence),
            sources: calendar.listSources(),
          },
        };
      }
      const sources = stringArray(args.sources) ?? (trimString(args.source) ? [trimString(args.source)!] : undefined);
      const rawCategories = stringArray(args.categories) ?? (trimString(args.category) ? [trimString(args.category)!] : undefined);
      const categories = rawCategories?.filter((c): c is CalendarEventCategory => CATEGORY_SET.has(c as CalendarEventCategory));
      const limit = finiteNumber(args.limit);
      const listed = calendar.listOccurrences({
        start,
        end,
        timezone: trimString(args.timezone),
        sources,
        categories: categories?.length ? categories : undefined,
        includeCancelled: args.includeCancelled === true,
        search: trimString(args.search) ?? trimString(args.query),
        limit: limit !== undefined ? Math.trunc(limit) : 100,
      });
      return {
        result: {
          ok: true,
          rangeStart: listed.rangeStart,
          rangeEnd: listed.rangeEnd,
          total: listed.total,
          occurrences: listed.occurrences.map(summarizeCalendarOccurrence),
          sources: listed.sources,
        },
      };
    }

    case 'search': {
      const limit = finiteNumber(args.limit);
      const events = calendar.searchEvents({
        query: trimString(args.query) ?? trimString(args.search),
        start: trimString(args.start),
        end: trimString(args.end),
        timezone: trimString(args.timezone),
        source: trimString(args.source),
        category: enumValue(args.category, CATEGORY_SET),
        status: enumValue(args.status, STATUS_SET),
        includeCancelled: args.includeCancelled === true,
        limit: limit !== undefined ? Math.trunc(limit) : 30,
      });
      return {
        result: {
          ok: true,
          total: events.length,
          events: events.map(summarizeCalendarEvent),
        },
      };
    }

    case 'get': {
      const eventId = trimString(args.eventId) ?? trimString(args.id);
      if (!eventId) throw new Error('eventId is required');
      const event = calendar.getEvent(eventId);
      if (!event) {
        return { result: { ok: false, error: `Calendar event not found: ${eventId}` } };
      }
      return {
        result: { ok: true, event: summarizeCalendarEvent(event) },
        delivery: calendarDeliveryForEvent(event, 'opened'),
      };
    }

    case 'check_conflicts': {
      const startAt = trimString(args.startAt) ?? trimString(args.start);
      const endAt = trimString(args.endAt) ?? trimString(args.end);
      if (!startAt || !endAt) throw new Error('startAt and endAt are required');
      const conflicts = calendar.checkConflicts({
        startAt,
        endAt,
        timezone: trimString(args.timezone),
        excludeEventId: trimString(args.excludeEventId),
        includeAllDay: args.includeAllDay === true,
      });
      return {
        result: {
          ok: true,
          hasConflicts: conflicts.length > 0,
          conflicts: conflicts.map(summarizeCalendarOccurrence),
        },
      };
    }

    case 'find_free_slots': {
      const start = trimString(args.start) ?? trimString(args.startAt);
      const end = trimString(args.end) ?? trimString(args.endAt);
      if (!start || !end) throw new Error('start and end are required');
      const minDurationMinutes = finiteNumber(args.minDurationMinutes);
      const free = calendar.findFreeSlots({
        start,
        end,
        timezone: trimString(args.timezone),
        minDurationMinutes: minDurationMinutes !== undefined ? Math.trunc(minDurationMinutes) : 30,
        workHoursStart: trimString(args.workHoursStart),
        workHoursEnd: trimString(args.workHoursEnd),
        includeAllDayAsBusy: args.includeAllDayAsBusy === true,
      });
      return {
        result: {
          ok: true,
          timezone: free.timezone,
          rangeStart: free.rangeStart,
          rangeEnd: free.rangeEnd,
          slots: free.slots.map((slot) => ({
            startAt: slot.startAt,
            endAt: slot.endAt,
            durationMinutes: slot.durationMinutes,
          })),
        },
      };
    }

    case 'create': {
      const input = parseCreateArgs(args);
      if (dryRun) {
        const conflicts = input.allDay
          ? []
          : calendar.checkConflicts({ startAt: input.startAt, endAt: input.endAt, timezone: input.timezone });
        return {
          result: {
            ok: true,
            dryRun: true,
            preview: input,
            conflicts: conflicts.map(summarizeCalendarOccurrence),
          },
        };
      }
      const created = calendar.createEvent(input, meta);
      return {
        result: {
          ok: true,
          event: summarizeCalendarEvent(created.event),
          conflicts: created.conflicts.map(summarizeCalendarOccurrence),
        },
        delivery: calendarDeliveryForEvent(created.event, 'created'),
      };
    }

    case 'upsert': {
      const input = parseCreateArgs(args);
      const dedupeByContent = args.dedupeByContent !== false;
      if (dryRun) {
        const conflicts = input.allDay
          ? []
          : calendar.checkConflicts({ startAt: input.startAt, endAt: input.endAt, timezone: input.timezone });
        return {
          result: {
            ok: true,
            dryRun: true,
            preview: input,
            conflicts: conflicts.map(summarizeCalendarOccurrence),
          },
        };
      }
      const res = calendar.upsertEvent(input, meta, { dedupeByContent });
      return {
        result: {
          ok: true,
          action: res.action,
          event: summarizeCalendarEvent(res.event),
          conflicts: res.conflicts.map(summarizeCalendarOccurrence),
        },
        delivery: calendarDeliveryForEvent(
          res.event,
          res.action === 'created' ? 'created' : 'updated',
        ),
      };
    }

    case 'batch_upsert': {
      const rawItems = Array.isArray(args.items) ? args.items : [];
      if (rawItems.length === 0) throw new Error('items must be a non-empty array of calendar events');
      const items = rawItems.map((item) => {
        const obj = record(item);
        if (!obj) throw new Error('Each item in items must be an object');
        return parseCreateArgs(obj);
      });
      const dedupeByContent = args.dedupeByContent !== false;
      if (dryRun) {
        return {
          result: {
            ok: true,
            dryRun: true,
            count: items.length,
            preview: items.slice(0, 20),
          },
        };
      }
      const batch = calendar.batchUpsertEvents(items, meta, { dedupeByContent });
      const conflictsCount = batch.results.filter((r) => r.conflicts.length > 0).length;
      return {
        result: {
          ok: true,
          created: batch.created,
          updated: batch.updated,
          unchanged: batch.unchanged,
          conflictsCount,
          events: batch.results.map((r) => ({
            action: r.action,
            event: summarizeCalendarEvent(r.event),
            ...(r.conflicts.length > 0 ? { conflicts: r.conflicts.map(summarizeCalendarOccurrence) } : {}),
          })),
        },
        delivery: calendarDeliveryForList(
          batch.events,
          batch.created > 0 ? 'created' : 'updated',
        ),
      };
    }

    case 'update': {
      const eventId = trimString(args.eventId) ?? trimString(args.id);
      if (!eventId) throw new Error('eventId is required');
      const patch = parseUpdateArgs(args);
      if (dryRun) {
        const existing = calendar.getEvent(eventId);
        if (!existing) return { result: { ok: false, error: `Calendar event not found: ${eventId}` } };
        return {
          result: { ok: true, dryRun: true, existing: summarizeCalendarEvent(existing), patch },
        };
      }
      const updated = calendar.updateEvent(eventId, patch, meta);
      return {
        result: {
          ok: true,
          event: summarizeCalendarEvent(updated.event),
          conflicts: updated.conflicts.map(summarizeCalendarOccurrence),
        },
        delivery: calendarDeliveryForEvent(updated.event, 'updated'),
      };
    }

    case 'delete': {
      const eventId = trimString(args.eventId) ?? trimString(args.id);
      if (!eventId) throw new Error('eventId is required');
      const expectedRevision = finiteNumber(args.expectedRevision);
      const scope = args.scope === 'occurrence' || args.scope === 'series' ? args.scope : undefined;
      const occurrenceDate = trimString(args.occurrenceDate);
      if (dryRun) {
        const existing = calendar.getEvent(eventId);
        if (!existing) return { result: { ok: false, error: `Calendar event not found: ${eventId}` } };
        return {
          result: { ok: true, dryRun: true, eventId, scope: scope ?? 'series', occurrenceDate },
        };
      }
      const outcome = calendar.deleteEvent(eventId, {
        expectedRevision: expectedRevision !== undefined ? Math.trunc(expectedRevision) : undefined,
        scope,
        occurrenceDate,
      });
      return {
        result: {
          ok: true,
          deleted: outcome.deleted,
          ...(outcome.event ? { event: summarizeCalendarEvent(outcome.event) } : {}),
        },
      };
    }

    default:
      return { result: { ok: false, error: `Unsupported calendar command: ${command}` } };
  }
}
