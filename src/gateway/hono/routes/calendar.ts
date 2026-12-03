import {
  CalendarEventCategorySchema,
  CalendarEventCreateInputSchema,
  CalendarEventStatusSchema,
  CalendarEventUpdateInputSchema,
} from '@xopcai/gateway-contract';
import type { Context, Hono } from 'hono';
import { z, ZodError } from 'zod';

import {
  CalendarNotFoundError,
  CalendarRevisionConflictError,
  CalendarValidationError,
  type NamedAgendaRange,
} from '../../../calendar/index.js';
import type { AuthenticatedRouteDeps } from './deps.js';

const NamedRangeSchema = z.enum(['today', 'tomorrow', 'this_week', 'next_7_days']);

const BatchUpsertBodySchema = z.object({
  items: z.array(CalendarEventCreateInputSchema).min(1).max(100),
  dedupeByContent: z.boolean().optional(),
});

const UpsertBodySchema = CalendarEventCreateInputSchema.extend({
  dedupeByContent: z.boolean().optional(),
});

const ConflictsBodySchema = z.object({
  startAt: z.string().trim().min(1).max(64),
  endAt: z.string().trim().min(1).max(64),
  timezone: z.string().trim().min(1).max(100).optional(),
  excludeEventId: z.string().trim().min(1).max(200).optional(),
  includeAllDay: z.boolean().optional(),
});

const FreeSlotsBodySchema = z.object({
  start: z.string().trim().min(1).max(64),
  end: z.string().trim().min(1).max(64),
  timezone: z.string().trim().min(1).max(100).optional(),
  minDurationMinutes: z.number().int().min(5).max(1440).optional(),
  workHoursStart: z.string().trim().max(10).optional(),
  workHoursEnd: z.string().trim().max(10).optional(),
  includeAllDayAsBusy: z.boolean().optional(),
});

function handleCalendarError(c: Context, err: unknown): Response {
  if (err instanceof ZodError) {
    return c.json(
      { ok: false, error: { code: 'BAD_REQUEST', message: err.issues[0]?.message ?? 'Invalid calendar payload' } },
      400,
    );
  }
  if (err instanceof CalendarValidationError) {
    return c.json({ ok: false, error: { code: err.code, message: err.message } }, 400);
  }
  if (err instanceof CalendarNotFoundError) {
    return c.json({ ok: false, error: { code: err.code, message: err.message } }, 404);
  }
  if (err instanceof CalendarRevisionConflictError) {
    return c.json(
      {
        ok: false,
        error: {
          code: err.code,
          message: err.message,
          details: {
            expectedRevision: err.expectedRevision,
            actualRevision: err.actualRevision,
          },
        },
      },
      409,
    );
  }
  throw err;
}

function parseCsvList(value: string | undefined): string[] | undefined {
  if (!value) return undefined;
  const parts = value
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
  return parts.length > 0 ? parts : undefined;
}

export function registerCalendarRoutes(authenticated: Hono, deps: AuthenticatedRouteDeps): void {
  const { service } = deps;

  authenticated.get('/api/calendar/occurrences', (c) => {
    try {
      const start = c.req.query('start')?.trim();
      const end = c.req.query('end')?.trim();
      if (!start || !end) {
        return c.json(
          { ok: false, error: { code: 'BAD_REQUEST', message: 'start and end query parameters are required' } },
          400,
        );
      }
      const timezone = c.req.query('timezone')?.trim() || undefined;
      const sources = parseCsvList(c.req.query('source') ?? c.req.query('sources'));
      const rawCategories = parseCsvList(c.req.query('category') ?? c.req.query('categories'));
      const categories = rawCategories?.map((cat) => CalendarEventCategorySchema.parse(cat));
      const includeCancelled = c.req.query('includeCancelled') === 'true';
      const search = c.req.query('search')?.trim() || undefined;
      const limitParam = Number(c.req.query('limit'));
      const limit = Number.isFinite(limitParam) && limitParam > 0 ? Math.min(500, Math.trunc(limitParam)) : undefined;

      const payload = service.calendarServiceInstance.listOccurrences({
        start,
        end,
        timezone,
        sources,
        categories,
        includeCancelled,
        search,
        limit,
      });
      return c.json({ ok: true, payload });
    } catch (err) {
      return handleCalendarError(c, err);
    }
  });

  authenticated.get('/api/calendar/agenda', (c) => {
    try {
      const rangeRaw = c.req.query('range')?.trim();
      const range: NamedAgendaRange | undefined = rangeRaw ? NamedRangeSchema.parse(rangeRaw) : undefined;
      const start = c.req.query('start')?.trim() || undefined;
      const end = c.req.query('end')?.trim() || undefined;
      const timezone = c.req.query('timezone')?.trim() || undefined;
      const includeCancelled = c.req.query('includeCancelled') === 'true';

      const payload = service.calendarServiceInstance.getAgenda({
        range,
        start,
        end,
        timezone,
        includeCancelled,
      });
      return c.json({ ok: true, payload });
    } catch (err) {
      return handleCalendarError(c, err);
    }
  });

  authenticated.get('/api/calendar/sources', (c) => {
    const sources = service.calendarServiceInstance.listSources();
    return c.json({ ok: true, payload: { sources } });
  });

  authenticated.get('/api/calendar/events', (c) => {
    try {
      const query = c.req.query('query')?.trim() ?? c.req.query('search')?.trim() ?? undefined;
      const start = c.req.query('start')?.trim() || undefined;
      const end = c.req.query('end')?.trim() || undefined;
      const timezone = c.req.query('timezone')?.trim() || undefined;
      const source = c.req.query('source')?.trim() || undefined;
      const categoryRaw = c.req.query('category')?.trim();
      const category = categoryRaw ? CalendarEventCategorySchema.parse(categoryRaw) : undefined;
      const statusRaw = c.req.query('status')?.trim();
      const status = statusRaw ? CalendarEventStatusSchema.parse(statusRaw) : undefined;
      const includeCancelled = c.req.query('includeCancelled') === 'true';
      const limitParam = Number(c.req.query('limit'));
      const limit = Number.isFinite(limitParam) && limitParam > 0 ? Math.min(100, Math.trunc(limitParam)) : 50;

      const events = service.calendarServiceInstance.searchEvents({
        query,
        start,
        end,
        timezone,
        source,
        category,
        status,
        includeCancelled,
        limit,
      });
      return c.json({ ok: true, payload: { events } });
    } catch (err) {
      return handleCalendarError(c, err);
    }
  });

  authenticated.get('/api/calendar/events/:eventId', (c) => {
    const eventId = c.req.param('eventId')?.trim();
    if (!eventId) {
      return c.json({ ok: false, error: { code: 'BAD_REQUEST', message: 'Invalid eventId' } }, 400);
    }
    const event = service.calendarServiceInstance.getEvent(eventId);
    if (!event) {
      return c.json({ ok: false, error: { code: 'CALENDAR_EVENT_NOT_FOUND', message: `Calendar event not found: ${eventId}` } }, 404);
    }
    return c.json({ ok: true, payload: { event } });
  });

  authenticated.post('/api/calendar/events', async (c) => {
    try {
      const body = CalendarEventCreateInputSchema.parse(await c.req.json().catch(() => null));
      const result = service.calendarServiceInstance.createEvent(body, { createdBy: 'user' });
      return c.json({ ok: true, payload: result }, 201);
    } catch (err) {
      return handleCalendarError(c, err);
    }
  });

  authenticated.post('/api/calendar/events/upsert', async (c) => {
    try {
      const { dedupeByContent, ...input } = UpsertBodySchema.parse(await c.req.json().catch(() => null));
      const result = service.calendarServiceInstance.upsertEvent(input, { createdBy: 'user' }, { dedupeByContent });
      return c.json({ ok: true, payload: result }, result.action === 'created' ? 201 : 200);
    } catch (err) {
      return handleCalendarError(c, err);
    }
  });

  authenticated.post('/api/calendar/events/batch-upsert', async (c) => {
    try {
      const body = BatchUpsertBodySchema.parse(await c.req.json().catch(() => null));
      const result = service.calendarServiceInstance.batchUpsertEvents(
        body.items,
        { createdBy: 'user' },
        { dedupeByContent: body.dedupeByContent },
      );
      return c.json({ ok: true, payload: result });
    } catch (err) {
      return handleCalendarError(c, err);
    }
  });

  authenticated.patch('/api/calendar/events/:eventId', async (c) => {
    const eventId = c.req.param('eventId')?.trim();
    if (!eventId) {
      return c.json({ ok: false, error: { code: 'BAD_REQUEST', message: 'Invalid eventId' } }, 400);
    }
    try {
      const body = CalendarEventUpdateInputSchema.parse(await c.req.json().catch(() => null));
      const result = service.calendarServiceInstance.updateEvent(eventId, body, { createdBy: 'user' });
      return c.json({ ok: true, payload: result });
    } catch (err) {
      return handleCalendarError(c, err);
    }
  });

  authenticated.delete('/api/calendar/events/:eventId', (c) => {
    const eventId = c.req.param('eventId')?.trim();
    if (!eventId) {
      return c.json({ ok: false, error: { code: 'BAD_REQUEST', message: 'Invalid eventId' } }, 400);
    }
    try {
      const expectedRevRaw = c.req.query('expectedRevision');
      const expectedRevision = expectedRevRaw ? Number.parseInt(expectedRevRaw, 10) : undefined;
      const scopeRaw = c.req.query('scope');
      const scope = scopeRaw === 'occurrence' || scopeRaw === 'series' ? scopeRaw : undefined;
      const occurrenceDate = c.req.query('occurrenceDate')?.trim() || undefined;
      const result = service.calendarServiceInstance.deleteEvent(eventId, {
        expectedRevision: Number.isFinite(expectedRevision) ? expectedRevision : undefined,
        scope,
        occurrenceDate,
      });
      return c.json({ ok: true, payload: result });
    } catch (err) {
      return handleCalendarError(c, err);
    }
  });

  authenticated.post('/api/calendar/conflicts', async (c) => {
    try {
      const body = ConflictsBodySchema.parse(await c.req.json().catch(() => null));
      const conflicts = service.calendarServiceInstance.checkConflicts(body);
      return c.json({ ok: true, payload: { conflicts } });
    } catch (err) {
      return handleCalendarError(c, err);
    }
  });

  authenticated.post('/api/calendar/free-slots', async (c) => {
    try {
      const body = FreeSlotsBodySchema.parse(await c.req.json().catch(() => null));
      const result = service.calendarServiceInstance.findFreeSlots(body);
      return c.json({ ok: true, payload: result });
    } catch (err) {
      return handleCalendarError(c, err);
    }
  });
}
