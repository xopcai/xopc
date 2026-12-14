import {
  CalendarEventCategorySchema,
  CalendarEventCreateInputSchema,
  CalendarEventStatusSchema,
  CalendarEventUpdateInputSchema,
} from '@xopcai/gateway-contract';
import { z } from 'zod';

import {
  CalendarNotFoundError,
  CalendarRevisionConflictError,
  CalendarValidationError,
  type CalendarService,
} from '../calendar/index.js';
import {
  CapabilityError,
  defineAtomicCapability,
  defineReadCapability,
  type CapabilityContext,
  type CapabilityDispatcher,
} from '../capabilities/runtime/dispatcher.js';

const NamedAgendaRangeSchema = z.enum(['today', 'tomorrow', 'this_week', 'next_7_days']);

const CalendarAgendaInputSchema = z.strictObject({
  range: NamedAgendaRangeSchema.optional(),
  start: z.string().trim().min(1).max(64).optional(),
  end: z.string().trim().min(1).max(64).optional(),
  timezone: z.string().trim().min(1).max(80).optional(),
  includeCancelled: z.boolean().optional(),
});

const CalendarListInputSchema = z.strictObject({
  start: z.string().trim().min(1).max(64),
  end: z.string().trim().min(1).max(64),
  timezone: z.string().trim().min(1).max(80).optional(),
  sources: z.array(z.string().trim().min(1).max(120)).max(20).optional(),
  categories: z.array(CalendarEventCategorySchema).max(10).optional(),
  includeCancelled: z.boolean().optional(),
  search: z.string().trim().min(1).max(200).optional(),
  limit: z.number().int().min(1).max(200).optional(),
});

const CalendarSearchInputSchema = z.strictObject({
  query: z.string().trim().min(1).max(200).optional(),
  start: z.string().trim().min(1).max(64).optional(),
  end: z.string().trim().min(1).max(64).optional(),
  timezone: z.string().trim().min(1).max(80).optional(),
  source: z.string().trim().min(1).max(120).optional(),
  category: CalendarEventCategorySchema.optional(),
  status: CalendarEventStatusSchema.optional(),
  includeCancelled: z.boolean().optional(),
  limit: z.number().int().min(1).max(200).optional(),
});

const CalendarGetInputSchema = z.strictObject({
  id: z.string().trim().min(1).max(200),
});

const CalendarCheckConflictsInputSchema = z.strictObject({
  startAt: z.string().trim().min(1).max(64),
  endAt: z.string().trim().min(1).max(64),
  timezone: z.string().trim().min(1).max(80).optional(),
  excludeEventId: z.string().trim().min(1).max(200).optional(),
  includeAllDay: z.boolean().optional(),
});

const CalendarFindFreeSlotsInputSchema = z.strictObject({
  start: z.string().trim().min(1).max(64),
  end: z.string().trim().min(1).max(64),
  timezone: z.string().trim().min(1).max(80).optional(),
  minDurationMinutes: z.number().int().min(5).max(1440).optional(),
  workHoursStart: z.string().regex(/^\d{2}:\d{2}$/).optional(),
  workHoursEnd: z.string().regex(/^\d{2}:\d{2}$/).optional(),
  includeAllDayAsBusy: z.boolean().optional(),
});

const CalendarUpdateInputSchema = z.strictObject({
  id: z.string().trim().min(1).max(200),
  patch: CalendarEventUpdateInputSchema,
});

const CalendarDeleteInputSchema = z.strictObject({
  id: z.string().trim().min(1).max(200),
  expectedRevision: z.number().int().positive().optional(),
  scope: z.enum(['series', 'occurrence']).optional(),
  occurrenceDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
});

const GenericCalendarOutputSchema = z.record(z.string(), z.unknown());

export const mcpCalendarTools = {
  'xopc.calendar.agenda': {
    scope: 'workspace.read' as const,
    output: GenericCalendarOutputSchema,
    description: 'Read calendar agenda for a named range (today, tomorrow, this_week, next_7_days) or custom start/end dates.',
  },
  'xopc.calendar.list': {
    scope: 'workspace.read' as const,
    output: GenericCalendarOutputSchema,
    description: 'List expanded calendar event occurrences within a start..end date/time range.',
  },
  'xopc.calendar.search': {
    scope: 'workspace.read' as const,
    output: GenericCalendarOutputSchema,
    description: 'Search calendar events by keyword, category, status, source, or date range.',
  },
  'xopc.calendar.get': {
    scope: 'workspace.read' as const,
    output: GenericCalendarOutputSchema,
    description: 'Read full details and revision of a single calendar event by ID.',
  },
  'xopc.calendar.check_conflicts': {
    scope: 'workspace.read' as const,
    output: GenericCalendarOutputSchema,
    description: 'Check whether a proposed startAt..endAt time window conflicts with existing calendar events.',
  },
  'xopc.calendar.find_free_slots': {
    scope: 'workspace.read' as const,
    output: GenericCalendarOutputSchema,
    description: 'Find available free time slots within a date range respecting work hours and minimum duration.',
  },
  'xopc.calendar.create': {
    scope: 'workspace.write' as const,
    output: GenericCalendarOutputSchema,
    description: 'Create a calendar event (supports timed, all-day, and recurring events) and report any schedule conflicts.',
  },
  'xopc.calendar.update': {
    scope: 'workspace.write' as const,
    output: GenericCalendarOutputSchema,
    description: 'Update an existing calendar event by ID (optionally guarded by patch.expectedRevision).',
  },
  'xopc.calendar.delete': {
    scope: 'workspace.write' as const,
    output: GenericCalendarOutputSchema,
    description: 'Delete a calendar event series or a single recurring occurrence.',
  },
} as const;

function requireCalendar(getCalendar?: () => CalendarService | undefined): CalendarService {
  const service = getCalendar?.();
  if (!service) throw new CapabilityError('UNAVAILABLE', 'Calendar service is unavailable');
  return service;
}

function mapCalendarError(error: unknown): never {
  if (error instanceof CapabilityError) throw error;
  if (error instanceof CalendarNotFoundError) throw new CapabilityError('NOT_FOUND', error.message);
  if (error instanceof CalendarRevisionConflictError) throw new CapabilityError('REVISION_CONFLICT', error.message);
  if (error instanceof CalendarValidationError) throw new CapabilityError('INVALID_INPUT', error.message);
  throw new CapabilityError('INTERNAL', error instanceof Error ? error.message : String(error));
}

function actorMeta(context: CapabilityContext) {
  return {
    createdBy: 'agent' as const,
    ...(context.conversationId ? { conversationId: context.conversationId } : {}),
  };
}

export function registerCalendarTools(
  dispatcher: CapabilityDispatcher,
  getCalendar?: () => CalendarService | undefined,
): void {
  const readPolicy = {
    majorVersion: 1,
    effect: 'read' as const,
    surfaces: ['mcp'] as const,
    scopes: ['workspace.read'] as const,
  };
  const writePolicy = {
    majorVersion: 1,
    effect: 'local-write' as const,
    surfaces: ['mcp'] as const,
    scopes: ['workspace.write'] as const,
  };

  dispatcher.register(defineReadCapability({
    ...readPolicy,
    id: 'xopc.calendar.agenda',
    description: mcpCalendarTools['xopc.calendar.agenda'].description,
    input: CalendarAgendaInputSchema,
    output: GenericCalendarOutputSchema,
    execute(input, context) {
      context.assertCurrent?.();
      try {
        return { ok: true, ...requireCalendar(getCalendar).getAgenda(input) };
      } catch (error) {
        mapCalendarError(error);
      }
    },
  }));

  dispatcher.register(defineReadCapability({
    ...readPolicy,
    id: 'xopc.calendar.list',
    description: mcpCalendarTools['xopc.calendar.list'].description,
    input: CalendarListInputSchema,
    output: GenericCalendarOutputSchema,
    execute(input, context) {
      context.assertCurrent?.();
      try {
        return { ok: true, ...requireCalendar(getCalendar).listOccurrences(input) };
      } catch (error) {
        mapCalendarError(error);
      }
    },
  }));

  dispatcher.register(defineReadCapability({
    ...readPolicy,
    id: 'xopc.calendar.search',
    description: mcpCalendarTools['xopc.calendar.search'].description,
    input: CalendarSearchInputSchema,
    output: GenericCalendarOutputSchema,
    execute(input, context) {
      context.assertCurrent?.();
      try {
        const events = requireCalendar(getCalendar).searchEvents(input);
        return { ok: true, events, count: events.length };
      } catch (error) {
        mapCalendarError(error);
      }
    },
  }));

  dispatcher.register(defineReadCapability({
    ...readPolicy,
    id: 'xopc.calendar.get',
    description: mcpCalendarTools['xopc.calendar.get'].description,
    input: CalendarGetInputSchema,
    output: GenericCalendarOutputSchema,
    execute({ id }, context) {
      context.assertCurrent?.();
      const event = requireCalendar(getCalendar).getEvent(id);
      if (!event) throw new CapabilityError('NOT_FOUND', `Calendar event not found: ${id}`);
      return { ok: true, event };
    },
  }));

  dispatcher.register(defineReadCapability({
    ...readPolicy,
    id: 'xopc.calendar.check_conflicts',
    description: mcpCalendarTools['xopc.calendar.check_conflicts'].description,
    input: CalendarCheckConflictsInputSchema,
    output: GenericCalendarOutputSchema,
    execute(input, context) {
      context.assertCurrent?.();
      try {
        const conflicts = requireCalendar(getCalendar).checkConflicts(input);
        return { ok: true, hasConflicts: conflicts.length > 0, conflicts };
      } catch (error) {
        mapCalendarError(error);
      }
    },
  }));

  dispatcher.register(defineReadCapability({
    ...readPolicy,
    id: 'xopc.calendar.find_free_slots',
    description: mcpCalendarTools['xopc.calendar.find_free_slots'].description,
    input: CalendarFindFreeSlotsInputSchema,
    output: GenericCalendarOutputSchema,
    execute(input, context) {
      context.assertCurrent?.();
      try {
        return { ok: true, ...requireCalendar(getCalendar).findFreeSlots(input) };
      } catch (error) {
        mapCalendarError(error);
      }
    },
  }));

  dispatcher.register(defineAtomicCapability({
    ...writePolicy,
    id: 'xopc.calendar.create',
    description: mcpCalendarTools['xopc.calendar.create'].description,
    input: CalendarEventCreateInputSchema,
    output: GenericCalendarOutputSchema,
    execute(input, context) {
      context.assertCurrent?.();
      try {
        const created = requireCalendar(getCalendar).createEvent(input, actorMeta(context));
        return { ok: true, ...created };
      } catch (error) {
        mapCalendarError(error);
      }
    },
  }));

  dispatcher.register(defineAtomicCapability({
    ...writePolicy,
    id: 'xopc.calendar.update',
    description: mcpCalendarTools['xopc.calendar.update'].description,
    input: CalendarUpdateInputSchema,
    output: GenericCalendarOutputSchema,
    execute({ id, patch }, context) {
      context.assertCurrent?.();
      try {
        const updated = requireCalendar(getCalendar).updateEvent(id, patch, actorMeta(context));
        return { ok: true, ...updated };
      } catch (error) {
        mapCalendarError(error);
      }
    },
  }));

  dispatcher.register(defineAtomicCapability({
    ...writePolicy,
    id: 'xopc.calendar.delete',
    description: mcpCalendarTools['xopc.calendar.delete'].description,
    input: CalendarDeleteInputSchema,
    output: GenericCalendarOutputSchema,
    execute({ id, expectedRevision, scope, occurrenceDate }, context) {
      context.assertCurrent?.();
      try {
        const outcome = requireCalendar(getCalendar).deleteEvent(id, {
          ...(expectedRevision !== undefined ? { expectedRevision } : {}),
          ...(scope ? { scope } : {}),
          ...(occurrenceDate ? { occurrenceDate } : {}),
        });
        return { ok: true, ...outcome };
      } catch (error) {
        mapCalendarError(error);
      }
    },
  }));
}
