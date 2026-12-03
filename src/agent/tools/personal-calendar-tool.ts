import type { AgentTool } from '@earendil-works/pi-agent-core';
import { Type, type Static } from '@sinclair/typebox';
import {
  appendProductDeliveryText,
  type ProductDeliveryEnvelope,
} from '@xopcai/gateway-contract';

import type { CalendarService } from '../../calendar/index.js';
import { getEmbeddedExecutionSession } from '../embedded/execution-context.js';
import { executeCalendarCommand } from './calendar-tool-handler.js';

const RecurrenceSchema = Type.Union([
  Type.Null(),
  Type.Object({
    freq: Type.Union([
      Type.Literal('daily'),
      Type.Literal('weekdays'),
      Type.Literal('weekly'),
      Type.Literal('monthly'),
    ]),
    interval: Type.Optional(Type.Integer({ minimum: 1, maximum: 365 })),
    until: Type.Optional(Type.Union([Type.String({ maxLength: 64 }), Type.Null()])),
    count: Type.Optional(Type.Union([Type.Integer({ minimum: 1, maximum: 1000 }), Type.Null()])),
  }, { additionalProperties: false }),
]);

const CalendarItemSchema = Type.Object({
  title: Type.String({ minLength: 1, maxLength: 300 }),
  startAt: Type.String({ minLength: 1, maxLength: 64, description: 'ISO-8601 timestamp or local wall-clock datetime (e.g. 2026-12-03T15:00:00+08:00 or YYYY-MM-DD for allDay).' }),
  endAt: Type.String({ minLength: 1, maxLength: 64, description: 'ISO-8601 timestamp or YYYY-MM-DD for allDay.' }),
  allDay: Type.Optional(Type.Boolean()),
  timezone: Type.Optional(Type.String({ maxLength: 100, description: 'IANA timezone, e.g. Asia/Shanghai.' })),
  status: Type.Optional(Type.Union([Type.Literal('confirmed'), Type.Literal('tentative'), Type.Literal('cancelled')])),
  category: Type.Optional(Type.Union([
    Type.Literal('work'),
    Type.Literal('meeting'),
    Type.Literal('focus'),
    Type.Literal('personal'),
    Type.Literal('deadline'),
    Type.Literal('other'),
  ])),
  location: Type.Optional(Type.Union([Type.String({ maxLength: 500 }), Type.Null()])),
  meetingUrl: Type.Optional(Type.Union([Type.String({ maxLength: 2000 }), Type.Null()])),
  notes: Type.Optional(Type.Union([Type.String({ maxLength: 20_000 }), Type.Null()])),
  source: Type.Optional(Type.String({ maxLength: 120, description: 'Source label, e.g. manual, feishu, dingtalk, gmail, web.' })),
  sourceUrl: Type.Optional(Type.Union([Type.String({ maxLength: 2000 }), Type.Null()])),
  externalKey: Type.Optional(Type.Union([Type.String({ maxLength: 300 }), Type.Null()])),
  recurrence: Type.Optional(RecurrenceSchema),
}, { additionalProperties: false });

const PersonalCalendarSchema = Type.Object({
  command: Type.Union([
    Type.Literal('agenda'),
    Type.Literal('list'),
    Type.Literal('search'),
    Type.Literal('get'),
    Type.Literal('create'),
    Type.Literal('upsert'),
    Type.Literal('batch_upsert'),
    Type.Literal('update'),
    Type.Literal('delete'),
    Type.Literal('check_conflicts'),
    Type.Literal('find_free_slots'),
  ]),
  eventId: Type.Optional(Type.String({ minLength: 1, maxLength: 200 })),
  range: Type.Optional(Type.Union([
    Type.Literal('today'),
    Type.Literal('tomorrow'),
    Type.Literal('this_week'),
    Type.Literal('next_7_days'),
  ], { description: 'Shortcut range for agenda/list.' })),
  start: Type.Optional(Type.String({ maxLength: 64, description: 'Range start ISO timestamp or YYYY-MM-DD for list/agenda/search/find_free_slots.' })),
  end: Type.Optional(Type.String({ maxLength: 64, description: 'Range end ISO timestamp or YYYY-MM-DD for list/agenda/search/find_free_slots.' })),
  query: Type.Optional(Type.String({ maxLength: 300, description: 'Keyword search for search/list.' })),
  title: Type.Optional(Type.String({ minLength: 1, maxLength: 300 })),
  startAt: Type.Optional(Type.String({ minLength: 1, maxLength: 64 })),
  endAt: Type.Optional(Type.String({ minLength: 1, maxLength: 64 })),
  allDay: Type.Optional(Type.Boolean()),
  timezone: Type.Optional(Type.String({ maxLength: 100 })),
  status: Type.Optional(Type.Union([Type.Literal('confirmed'), Type.Literal('tentative'), Type.Literal('cancelled')])),
  category: Type.Optional(Type.Union([
    Type.Literal('work'),
    Type.Literal('meeting'),
    Type.Literal('focus'),
    Type.Literal('personal'),
    Type.Literal('deadline'),
    Type.Literal('other'),
  ])),
  location: Type.Optional(Type.Union([Type.String({ maxLength: 500 }), Type.Null()])),
  meetingUrl: Type.Optional(Type.Union([Type.String({ maxLength: 2000 }), Type.Null()])),
  notes: Type.Optional(Type.Union([Type.String({ maxLength: 20_000 }), Type.Null()])),
  source: Type.Optional(Type.String({ maxLength: 120 })),
  sources: Type.Optional(Type.Array(Type.String({ maxLength: 120 }), { maxItems: 20 })),
  sourceUrl: Type.Optional(Type.Union([Type.String({ maxLength: 2000 }), Type.Null()])),
  externalKey: Type.Optional(Type.Union([Type.String({ maxLength: 300 }), Type.Null()])),
  recurrence: Type.Optional(RecurrenceSchema),
  items: Type.Optional(Type.Array(CalendarItemSchema, { minItems: 1, maxItems: 100, description: 'Events list for batch_upsert.' })),
  dedupeByContent: Type.Optional(Type.Boolean({ description: 'When true (default), upsert/batch_upsert deduplicates identical title+time if externalKey is omitted.' })),
  expectedRevision: Type.Optional(Type.Integer({ minimum: 1 })),
  scope: Type.Optional(Type.Union([Type.Literal('series'), Type.Literal('occurrence')])),
  occurrenceDate: Type.Optional(Type.String({ pattern: '^\\d{4}-\\d{2}-\\d{2}$' })),
  minDurationMinutes: Type.Optional(Type.Integer({ minimum: 5, maximum: 1440 })),
  workHoursStart: Type.Optional(Type.String({ maxLength: 10, description: 'Daily work hours start (HH:MM), e.g. 09:00.' })),
  workHoursEnd: Type.Optional(Type.String({ maxLength: 10, description: 'Daily work hours end (HH:MM), e.g. 18:00.' })),
  includeCancelled: Type.Optional(Type.Boolean()),
  includeAllDay: Type.Optional(Type.Boolean()),
  includeAllDayAsBusy: Type.Optional(Type.Boolean()),
  limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 100 })),
}, { additionalProperties: false });

type PersonalCalendarInput = Static<typeof PersonalCalendarSchema>;

export interface PersonalCalendarToolDeps {
  getCalendarService: () => CalendarService | undefined;
  getCurrentConversationId?: () => string | undefined;
}

function textResult(text: string, details: Record<string, unknown> = {}) {
  return {
    content: [{
      type: 'text' as const,
      text: appendProductDeliveryText(
        text,
        details.delivery as ProductDeliveryEnvelope | undefined,
      ),
    }],
    details,
  };
}

export function createPersonalCalendarTool(
  deps: PersonalCalendarToolDeps,
): AgentTool<typeof PersonalCalendarSchema, Record<string, unknown>> {
  return {
    name: 'personal_calendar',
    label: 'Personal Calendar',
    description:
      'Read, query, create, upsert, batch-import, update, or delete events in the user\'s unified Calendar. '
      + 'Use agenda/list/search to inspect schedules, check_conflicts or find_free_slots to let the server compute overlaps and open time windows. '
      + 'When capturing schedule items from web pages, emails, or external apps, prefer upsert or batch_upsert with source, sourceUrl, and externalKey so repeated syncs never create duplicates. '
      + 'Do not confuse this with personal_schedule (which schedules automated agent runs, not the user\'s calendar). '
      + 'Only claim an event was saved after a successful tool result, and always report any returned conflicts.',
    parameters: PersonalCalendarSchema,
    async execute(_toolCallId, rawParams) {
      const params = rawParams as PersonalCalendarInput;
      const calendar = deps.getCalendarService();
      if (!calendar) {
        return textResult('Calendar service is unavailable.', { ok: false });
      }
      const conversationId = getEmbeddedExecutionSession() ?? deps.getCurrentConversationId?.();
      try {
        const outcome = executeCalendarCommand(
          calendar,
          params.command,
          params as unknown as Record<string, unknown>,
          { conversationId },
        );
        return textResult(JSON.stringify(outcome.result), {
          ...outcome.result,
          ...(outcome.delivery ? { delivery: outcome.delivery } : {}),
        });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return textResult(JSON.stringify({ ok: false, error: message }), { ok: false, error: message });
      }
    },
  };
}
