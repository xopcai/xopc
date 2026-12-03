import type {
  CalendarEvent,
  CalendarEventCategory,
  CalendarEventCreateInput,
  CalendarEventUpdateInput,
  CalendarFreeSlot,
  CalendarOccurrence,
} from '@xopcai/gateway-contract';

import { fetchJson } from '@/lib/fetch';
import { apiUrl } from '@/lib/url';

interface ApiSuccess<T> {
  ok: true;
  payload: T;
}

export interface CalendarOccurrencesPayload {
  occurrences: CalendarOccurrence[];
  total: number;
  sources: string[];
  rangeStart: string;
  rangeEnd: string;
}

export interface CalendarAgendaPayload {
  timezone: string;
  rangeStart: string;
  rangeEnd: string;
  total: number;
  days: Array<{ date: string; occurrences: CalendarOccurrence[] }>;
  conflicts: Array<{ a: string; b: string }>;
}

export function getBrowserTimezone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
}

export async function fetchCalendarOccurrences(params: {
  start: string;
  end: string;
  timezone?: string;
  sources?: string[];
  categories?: CalendarEventCategory[];
  search?: string;
  includeCancelled?: boolean;
}): Promise<CalendarOccurrencesPayload> {
  const qs = new URLSearchParams({
    start: params.start,
    end: params.end,
    timezone: params.timezone || getBrowserTimezone(),
  });
  if (params.sources?.length) qs.set('sources', params.sources.join(','));
  if (params.categories?.length) qs.set('categories', params.categories.join(','));
  if (params.search?.trim()) qs.set('search', params.search.trim());
  if (params.includeCancelled) qs.set('includeCancelled', 'true');
  const res = await fetchJson<ApiSuccess<CalendarOccurrencesPayload>>(
    apiUrl(`/api/calendar/occurrences?${qs.toString()}`),
  );
  return res.payload;
}

export async function fetchCalendarAgenda(params: {
  range?: 'today' | 'tomorrow' | 'this_week' | 'next_7_days';
  start?: string;
  end?: string;
  timezone?: string;
}): Promise<CalendarAgendaPayload> {
  const qs = new URLSearchParams({
    timezone: params.timezone || getBrowserTimezone(),
  });
  if (params.range) qs.set('range', params.range);
  if (params.start) qs.set('start', params.start);
  if (params.end) qs.set('end', params.end);
  const res = await fetchJson<ApiSuccess<CalendarAgendaPayload>>(
    apiUrl(`/api/calendar/agenda?${qs.toString()}`),
  );
  return res.payload;
}

export async function fetchCalendarEvent(eventId: string): Promise<CalendarEvent> {
  const res = await fetchJson<ApiSuccess<{ event: CalendarEvent }>>(
    apiUrl(`/api/calendar/events/${encodeURIComponent(eventId)}`),
  );
  return res.payload.event;
}

export async function createCalendarEvent(
  input: CalendarEventCreateInput,
): Promise<{ event: CalendarEvent; conflicts: CalendarOccurrence[] }> {
  const res = await fetchJson<ApiSuccess<{ event: CalendarEvent; conflicts: CalendarOccurrence[] }>>(
    apiUrl('/api/calendar/events'),
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    },
  );
  return res.payload;
}

export async function updateCalendarEvent(
  eventId: string,
  patch: CalendarEventUpdateInput,
): Promise<{ event: CalendarEvent; conflicts: CalendarOccurrence[] }> {
  const res = await fetchJson<ApiSuccess<{ event: CalendarEvent; conflicts: CalendarOccurrence[] }>>(
    apiUrl(`/api/calendar/events/${encodeURIComponent(eventId)}`),
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    },
  );
  return res.payload;
}

export async function deleteCalendarEvent(
  eventId: string,
  options?: {
    expectedRevision?: number;
    scope?: 'series' | 'occurrence';
    occurrenceDate?: string;
  },
): Promise<{ deleted: boolean; event?: CalendarEvent }> {
  const qs = new URLSearchParams();
  if (options?.expectedRevision !== undefined) qs.set('expectedRevision', String(options.expectedRevision));
  if (options?.scope) qs.set('scope', options.scope);
  if (options?.occurrenceDate) qs.set('occurrenceDate', options.occurrenceDate);
  const suffix = qs.toString() ? `?${qs.toString()}` : '';
  const res = await fetchJson<ApiSuccess<{ deleted: boolean; event?: CalendarEvent }>>(
    apiUrl(`/api/calendar/events/${encodeURIComponent(eventId)}${suffix}`),
    { method: 'DELETE' },
  );
  return res.payload;
}

export async function fetchCalendarFreeSlots(input: {
  start: string;
  end: string;
  timezone?: string;
  minDurationMinutes?: number;
  workHoursStart?: string;
  workHoursEnd?: string;
}): Promise<{ slots: CalendarFreeSlot[] }> {
  const res = await fetchJson<ApiSuccess<{ slots: CalendarFreeSlot[] }>>(
    apiUrl('/api/calendar/free-slots'),
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...input,
        timezone: input.timezone || getBrowserTimezone(),
      }),
    },
  );
  return res.payload;
}
