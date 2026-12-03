import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { closeXopcDatabase, openXopcDatabase } from '../../storage/sqlite/connection.js';
import { getSqliteDatabase } from '../../storage/sqlite/transaction.js';
import {
  CalendarNotFoundError,
  CalendarRevisionConflictError,
  CalendarService,
} from '../service.js';

describe('CalendarService', () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), 'xopc-calendar-'));
    openXopcDatabase(join(tempDir, 'xopc.db'));
    getSqliteDatabase().exec('DELETE FROM calendar_events');
  });

  afterEach(() => {
    closeXopcDatabase();
    rmSync(tempDir, { recursive: true, force: true });
  });

  it('creates, updates with optimistic locking, and deletes events', () => {
    const onUpdated = vi.fn();
    const service = new CalendarService({ onCalendarUpdated: onUpdated });

    const created = service.createEvent({
      title: 'Product Design Review',
      startAt: '2026-12-03T14:00:00+08:00',
      endAt: '2026-12-03T15:00:00+08:00',
      timezone: 'Asia/Shanghai',
      category: 'meeting',
      source: 'feishu',
      sourceUrl: 'https://feishu.cn/calendar/123',
      location: 'Room 4A',
    });

    expect(created.event.id).toMatch(/^cal_/);
    expect(created.event.revision).toBe(1);
    expect(created.event.source).toBe('feishu');
    expect(created.conflicts).toHaveLength(0);
    expect(onUpdated).toHaveBeenCalledWith(expect.objectContaining({ action: 'created', eventId: created.event.id }));

    const updated = service.updateEvent(created.event.id, {
      title: 'Product Design Review (Final)',
      expectedRevision: 1,
    });
    expect(updated.event.revision).toBe(2);
    expect(updated.event.title).toBe('Product Design Review (Final)');

    expect(() =>
      service.updateEvent(created.event.id, {
        title: 'Stale write',
        expectedRevision: 1,
      }),
    ).toThrow(CalendarRevisionConflictError);

    const deleted = service.deleteEvent(created.event.id, { expectedRevision: 2 });
    expect(deleted.deleted).toBe(true);
    expect(service.getEvent(created.event.id)).toBeNull();
    expect(() => service.deleteEvent(created.event.id)).toThrow(CalendarNotFoundError);
  });

  it('idempotently upserts scraped events by externalKey and by content dedupe', () => {
    const service = new CalendarService();

    const first = service.upsertEvent({
      title: 'Weekly Architecture Sync',
      startAt: '2026-12-04T10:00:00+08:00',
      endAt: '2026-12-04T11:00:00+08:00',
      timezone: 'Asia/Shanghai',
      source: 'dingtalk',
      externalKey: 'dt-evt-99',
      sourceUrl: 'https://dingtalk.com/event/99',
    }, { createdBy: 'agent' });
    expect(first.action).toBe('created');
    expect(first.event.createdBy).toBe('agent');

    // Exact same scrape -> unchanged
    const same = service.upsertEvent({
      title: 'Weekly Architecture Sync',
      startAt: '2026-12-04T10:00:00+08:00',
      endAt: '2026-12-04T11:00:00+08:00',
      timezone: 'Asia/Shanghai',
      source: 'dingtalk',
      externalKey: 'dt-evt-99',
      sourceUrl: 'https://dingtalk.com/event/99',
    }, { createdBy: 'agent' });
    expect(same.action).toBe('unchanged');
    expect(same.event.id).toBe(first.event.id);
    expect(same.event.revision).toBe(1);

    // Rescheduled on source page -> updated in-place
    const rescheduled = service.upsertEvent({
      title: 'Weekly Architecture Sync',
      startAt: '2026-12-04T10:30:00+08:00',
      endAt: '2026-12-04T11:30:00+08:00',
      timezone: 'Asia/Shanghai',
      source: 'dingtalk',
      externalKey: 'dt-evt-99',
      location: 'Zoom',
    }, { createdBy: 'agent' });
    expect(rescheduled.action).toBe('updated');
    expect(rescheduled.event.id).toBe(first.event.id);
    expect(rescheduled.event.revision).toBe(2);
    expect(rescheduled.event.location).toBe('Zoom');

    // Batch upsert without externalKey deduplicates by exact title + time
    const batch = service.batchUpsertEvents([
      {
        title: 'Lunch with Alice',
        startAt: '2026-12-04T12:00:00+08:00',
        endAt: '2026-12-04T13:00:00+08:00',
        timezone: 'Asia/Shanghai',
        source: 'web',
      },
      {
        title: 'lunch with alice',
        startAt: '2026-12-04T12:00:00+08:00',
        endAt: '2026-12-04T13:00:00+08:00',
        timezone: 'Asia/Shanghai',
        source: 'web',
      },
    ]);
    expect(batch.created).toBe(1);
    expect(batch.updated + batch.unchanged).toBe(1);
  });

  it('expands weekdays and monthly recurrences and supports single-occurrence edit/delete', () => {
    const service = new CalendarService();

    // Dec 4 2026 is Friday -> weekdays expansion skips Sat Dec 5 & Sun Dec 6
    const standup = service.createEvent({
      title: 'Daily Standup',
      startAt: '2026-12-04T09:30:00+08:00',
      endAt: '2026-12-04T09:45:00+08:00',
      timezone: 'Asia/Shanghai',
      recurrence: { freq: 'weekdays', interval: 1 },
    });

    const expanded = service.listOccurrences({
      start: '2026-12-04T00:00:00+08:00',
      end: '2026-12-10T00:00:00+08:00',
      timezone: 'Asia/Shanghai',
    });
    expect(expanded.occurrences.map((o) => o.occurrenceDate)).toEqual([
      '2026-12-04',
      '2026-12-07',
      '2026-12-08',
      '2026-12-09',
    ]);

    // Cancel only Monday Dec 7
    service.deleteEvent(standup.event.id, {
      scope: 'occurrence',
      occurrenceDate: '2026-12-07',
    });
    const afterSkip = service.listOccurrences({
      start: '2026-12-04T00:00:00+08:00',
      end: '2026-12-10T00:00:00+08:00',
      timezone: 'Asia/Shanghai',
    });
    expect(afterSkip.occurrences.map((o) => o.occurrenceDate)).toEqual([
      '2026-12-04',
      '2026-12-08',
      '2026-12-09',
    ]);

    // Edit only Tuesday Dec 8 -> detaches into standalone event at 10:00
    const detached = service.updateEvent(standup.event.id, {
      scope: 'occurrence',
      occurrenceDate: '2026-12-08',
      title: 'Extended Standup',
      startAt: '2026-12-08T10:00:00+08:00',
      endAt: '2026-12-08T10:30:00+08:00',
    });
    expect(detached.event.id).not.toBe(standup.event.id);
    expect(detached.event.recurrence).toBeNull();

    const afterDetach = service.listOccurrences({
      start: '2026-12-08T00:00:00+08:00',
      end: '2026-12-09T00:00:00+08:00',
      timezone: 'Asia/Shanghai',
    });
    expect(afterDetach.occurrences).toHaveLength(1);
    expect(afterDetach.occurrences[0]?.title).toBe('Extended Standup');
  });

  it('detects conflicts and computes free slots within work hours', () => {
    const service = new CalendarService();
    service.createEvent({
      title: 'Morning Sync',
      startAt: '2026-12-03T10:00:00+08:00',
      endAt: '2026-12-03T11:00:00+08:00',
      timezone: 'Asia/Shanghai',
    });
    const overlap = service.createEvent({
      title: '1:1 Chat',
      startAt: '2026-12-03T10:30:00+08:00',
      endAt: '2026-12-03T11:30:00+08:00',
      timezone: 'Asia/Shanghai',
    });
    expect(overlap.conflicts).toHaveLength(1);
    expect(overlap.conflicts[0]?.title).toBe('Morning Sync');

    const free = service.findFreeSlots({
      start: '2026-12-03T00:00:00+08:00',
      end: '2026-12-04T00:00:00+08:00',
      timezone: 'Asia/Shanghai',
      workHoursStart: '09:00',
      workHoursEnd: '18:00',
      minDurationMinutes: 30,
    });
    // Expected free slots: 09:00-10:00 (60m) and 11:30-18:00 (390m)
    expect(free.slots).toHaveLength(2);
    expect(free.slots[0]?.durationMinutes).toBe(60);
    expect(free.slots[1]?.durationMinutes).toBe(390);

    const agenda = service.getAgenda({
      start: '2026-12-03',
      end: '2026-12-03',
      timezone: 'Asia/Shanghai',
    });
    expect(agenda.total).toBe(2);
    expect(agenda.conflicts).toHaveLength(1);
  });
});
