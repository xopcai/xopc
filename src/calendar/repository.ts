import {
  CalendarEventSchema,
  type CalendarCreatedBy,
  type CalendarEvent,
  type CalendarEventCategory,
  type CalendarEventStatus,
  type CalendarRecurrence,
  type CalendarRecurrenceFreq,
} from '@xopcai/gateway-contract';

import { getSqliteDatabase } from '../storage/sqlite/transaction.js';

type CalendarEventRow = {
  event_id: string;
  title: string;
  start_at_ms: number;
  end_at_ms: number;
  all_day: number;
  timezone: string;
  status: CalendarEventStatus;
  category: CalendarEventCategory;
  location: string | null;
  meeting_url: string | null;
  notes: string | null;
  source: string;
  source_url: string | null;
  external_key: string | null;
  recurrence_freq: CalendarRecurrenceFreq | null;
  recurrence_interval: number;
  recurrence_until_ms: number | null;
  recurrence_count: number | null;
  recurrence_exceptions_json: string;
  created_by: CalendarCreatedBy;
  conversation_id: string | null;
  revision: number;
  created_at_ms: number;
  updated_at_ms: number;
};

function parseExceptions(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is string => typeof item === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(item));
  } catch {
    return [];
  }
}

function rowToCalendarEvent(row: CalendarEventRow): CalendarEvent {
  const recurrence: CalendarRecurrence | null = row.recurrence_freq
    ? {
        freq: row.recurrence_freq,
        interval: Math.max(1, row.recurrence_interval || 1),
        until: row.recurrence_until_ms !== null ? new Date(row.recurrence_until_ms).toISOString() : null,
        count: row.recurrence_count,
        exceptions: parseExceptions(row.recurrence_exceptions_json),
      }
    : null;

  return CalendarEventSchema.parse({
    id: row.event_id,
    title: row.title,
    startAt: new Date(row.start_at_ms).toISOString(),
    endAt: new Date(row.end_at_ms).toISOString(),
    startAtMs: row.start_at_ms,
    endAtMs: row.end_at_ms,
    allDay: row.all_day === 1,
    timezone: row.timezone,
    status: row.status,
    category: row.category,
    location: row.location,
    meetingUrl: row.meeting_url,
    notes: row.notes,
    source: row.source,
    sourceUrl: row.source_url,
    externalKey: row.external_key,
    recurrence,
    createdBy: row.created_by,
    conversationId: row.conversation_id,
    revision: row.revision,
    createdAtMs: row.created_at_ms,
    updatedAtMs: row.updated_at_ms,
  });
}

export interface CalendarEventPersistRecord {
  id: string;
  title: string;
  startAtMs: number;
  endAtMs: number;
  allDay: boolean;
  timezone: string;
  status: CalendarEventStatus;
  category: CalendarEventCategory;
  location: string | null;
  meetingUrl: string | null;
  notes: string | null;
  source: string;
  sourceUrl: string | null;
  externalKey: string | null;
  recurrenceFreq: CalendarRecurrenceFreq | null;
  recurrenceInterval: number;
  recurrenceUntilMs: number | null;
  recurrenceCount: number | null;
  recurrenceExceptions: string[];
  createdBy: CalendarCreatedBy;
  conversationId: string | null;
  revision: number;
  createdAtMs: number;
  updatedAtMs: number;
}

export function insertCalendarEvent(record: CalendarEventPersistRecord): CalendarEvent {
  const db = getSqliteDatabase();
  db.prepare(
    `INSERT INTO calendar_events (
      event_id, title, start_at_ms, end_at_ms, all_day, timezone,
      status, category, location, meeting_url, notes,
      source, source_url, external_key,
      recurrence_freq, recurrence_interval, recurrence_until_ms, recurrence_count, recurrence_exceptions_json,
      created_by, conversation_id, revision, created_at_ms, updated_at_ms
    ) VALUES (
      ?, ?, ?, ?, ?, ?,
      ?, ?, ?, ?, ?,
      ?, ?, ?,
      ?, ?, ?, ?, ?,
      ?, ?, ?, ?, ?
    )`,
  ).run(
    record.id,
    record.title,
    record.startAtMs,
    record.endAtMs,
    record.allDay ? 1 : 0,
    record.timezone,
    record.status,
    record.category,
    record.location,
    record.meetingUrl,
    record.notes,
    record.source,
    record.sourceUrl,
    record.externalKey,
    record.recurrenceFreq,
    record.recurrenceInterval,
    record.recurrenceUntilMs,
    record.recurrenceCount,
    JSON.stringify(record.recurrenceExceptions),
    record.createdBy,
    record.conversationId,
    record.revision,
    record.createdAtMs,
    record.updatedAtMs,
  );
  return getCalendarEventById(record.id)!;
}

export function updateCalendarEventRecord(record: CalendarEventPersistRecord): CalendarEvent {
  const db = getSqliteDatabase();
  db.prepare(
    `UPDATE calendar_events SET
      title = ?,
      start_at_ms = ?,
      end_at_ms = ?,
      all_day = ?,
      timezone = ?,
      status = ?,
      category = ?,
      location = ?,
      meeting_url = ?,
      notes = ?,
      source = ?,
      source_url = ?,
      external_key = ?,
      recurrence_freq = ?,
      recurrence_interval = ?,
      recurrence_until_ms = ?,
      recurrence_count = ?,
      recurrence_exceptions_json = ?,
      revision = ?,
      updated_at_ms = ?
    WHERE event_id = ?`,
  ).run(
    record.title,
    record.startAtMs,
    record.endAtMs,
    record.allDay ? 1 : 0,
    record.timezone,
    record.status,
    record.category,
    record.location,
    record.meetingUrl,
    record.notes,
    record.source,
    record.sourceUrl,
    record.externalKey,
    record.recurrenceFreq,
    record.recurrenceInterval,
    record.recurrenceUntilMs,
    record.recurrenceCount,
    JSON.stringify(record.recurrenceExceptions),
    record.revision,
    record.updatedAtMs,
    record.id,
  );
  return getCalendarEventById(record.id)!;
}

export function deleteCalendarEventById(eventId: string): boolean {
  const db = getSqliteDatabase();
  const result = db.prepare(`DELETE FROM calendar_events WHERE event_id = ?`).run(eventId);
  return Number(result.changes) > 0;
}

export function getCalendarEventById(eventId: string): CalendarEvent | null {
  const db = getSqliteDatabase();
  const row = db
    .prepare(`SELECT * FROM calendar_events WHERE event_id = ?`)
    .get(eventId) as CalendarEventRow | undefined;
  return row ? rowToCalendarEvent(row) : null;
}

export function getCalendarEventByExternalKey(source: string, externalKey: string): CalendarEvent | null {
  const db = getSqliteDatabase();
  const row = db
    .prepare(`SELECT * FROM calendar_events WHERE source = ? AND external_key = ?`)
    .get(source, externalKey) as CalendarEventRow | undefined;
  return row ? rowToCalendarEvent(row) : null;
}

export function findExactTimeDuplicate(
  title: string,
  startAtMs: number,
  endAtMs: number,
): CalendarEvent | null {
  const db = getSqliteDatabase();
  const normalized = title.trim().toLowerCase();
  const rows = db
    .prepare(
      `SELECT * FROM calendar_events
       WHERE start_at_ms = ? AND end_at_ms = ? AND status != 'cancelled'`,
    )
    .all(startAtMs, endAtMs) as CalendarEventRow[];
  const matched = rows.find((row) => row.title.trim().toLowerCase() === normalized);
  return matched ? rowToCalendarEvent(matched) : null;
}

export function listCandidateEventsForRange(
  rangeStartMs: number,
  rangeEndMs: number,
  options?: { includeCancelled?: boolean },
): CalendarEvent[] {
  const db = getSqliteDatabase();
  const statusClause = options?.includeCancelled ? '' : `AND status != 'cancelled'`;
  const rows = db
    .prepare(
      `SELECT * FROM calendar_events
       WHERE (
         (recurrence_freq IS NULL AND start_at_ms < ? AND (end_at_ms > ? OR (start_at_ms = end_at_ms AND start_at_ms >= ?)))
         OR
         (recurrence_freq IS NOT NULL AND start_at_ms < ? AND (recurrence_until_ms IS NULL OR recurrence_until_ms >= ?))
       )
       ${statusClause}
       ORDER BY start_at_ms ASC`,
    )
    .all(rangeEndMs, rangeStartMs, rangeStartMs, rangeEndMs, rangeStartMs) as CalendarEventRow[];
  return rows.map(rowToCalendarEvent);
}

export function listAllCalendarEvents(options?: {
  includeCancelled?: boolean;
  limit?: number;
  offset?: number;
}): CalendarEvent[] {
  const db = getSqliteDatabase();
  const statusClause = options?.includeCancelled ? '' : `WHERE status != 'cancelled'`;
  const limit = Math.max(1, Math.min(500, options?.limit ?? 200));
  const offset = Math.max(0, options?.offset ?? 0);
  const rows = db
    .prepare(
      `SELECT * FROM calendar_events
       ${statusClause}
       ORDER BY start_at_ms ASC, updated_at_ms DESC
       LIMIT ? OFFSET ?`,
    )
    .all(limit, offset) as CalendarEventRow[];
  return rows.map(rowToCalendarEvent);
}

export function listDistinctCalendarSources(): string[] {
  const db = getSqliteDatabase();
  const rows = db
    .prepare(`SELECT DISTINCT source FROM calendar_events WHERE status != 'cancelled' ORDER BY source ASC`)
    .all() as Array<{ source: string }>;
  return rows.map((row) => row.source);
}
