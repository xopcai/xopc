import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { CalendarOccurrence } from '@xopcai/gateway-contract';

import type { AutomationEvent } from '../../automations/domain/types.js';
import { closeXopcDatabase, openXopcDatabase, resetXopcDatabaseSingletonForTest } from '../../storage/sqlite/index.js';
import { CalendarTemporalSignalProducer } from '../calendar-signals.js';

const NOW = 1_797_100_000_000;

function makeOccurrence(overrides: Partial<CalendarOccurrence> = {}): CalendarOccurrence {
  const startAtMs = overrides.startAtMs ?? NOW + 15 * 60_000;
  const endAtMs = overrides.endAtMs ?? startAtMs + 30 * 60_000;
  return {
    eventId: 'evt-arch-sync',
    title: 'XOPC Runtime Fleet 评审',
    startAt: new Date(startAtMs).toISOString(),
    endAt: new Date(endAtMs).toISOString(),
    startAtMs,
    endAtMs,
    allDay: false,
    status: 'confirmed',
    category: 'meeting',
    source: 'google_calendar',
    location: 'Zoom',
    meetingUrl: 'https://zoom.example.test/j/123',
    notes: '讨论 Kimi 托管 Agent 接入方案',
    ...overrides,
  } as CalendarOccurrence;
}

describe('CalendarTemporalSignalProducer', () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'xopc-calendar-signals-'));
    resetXopcDatabaseSingletonForTest();
    openXopcDatabase({ path: join(dir, 'xopc.db') });
  });

  afterEach(() => {
    closeXopcDatabase();
    resetXopcDatabaseSingletonForTest();
    rmSync(dir, { recursive: true, force: true });
  });

  it('retries failed admission and records success only once', () => {
    let attempts = 0;
    const producer = new CalendarTemporalSignalProducer({
      listUpcomingOccurrences: () => [makeOccurrence()], now: () => NOW,
      ingestEvent() { if (!attempts++) throw new Error('storage failure'); },
    });
    expect(() => producer.scanOnce()).toThrow('storage failure');
    expect(producer.scanOnce()).toBe(1);
    expect(producer.scanOnce()).toBe(0);
    expect(attempts).toBe(2);
  });

  it('emits temporal.meeting.upcoming once per occurrence within the lead window and skips all-day/cancelled/far events', () => {
    const events: AutomationEvent[] = [];
    const occurrences: CalendarOccurrence[] = [
      makeOccurrence({ eventId: 'evt-due', startAtMs: NOW + 12 * 60_000 }),
      makeOccurrence({ eventId: 'evt-all-day', allDay: true, startAtMs: NOW + 10 * 60_000 }),
      makeOccurrence({ eventId: 'evt-cancelled', status: 'cancelled', startAtMs: NOW + 10 * 60_000 }),
      makeOccurrence({ eventId: 'evt-too-far', startAtMs: NOW + 45 * 60_000 }),
      makeOccurrence({ eventId: 'evt-started', startAtMs: NOW - 60_000 }),
    ];

    const producer = new CalendarTemporalSignalProducer({
      ingestEvent: (event) => events.push(event),
      listUpcomingOccurrences: () => occurrences,
      leadWindowMs: 20 * 60_000,
      now: () => NOW,
    });

    expect(producer.scanOnce()).toBe(1);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      type: 'temporal.meeting.upcoming',
      source: 'temporal:calendar',
      subject: { kind: 'meeting', id: 'evt-due' },
      payload: {
        eventId: 'evt-due',
        title: 'XOPC Runtime Fleet 评审',
        minutesUntilStart: 12,
      },
    });

    // Scanning again in the same window must not duplicate the notification.
    expect(producer.scanOnce()).toBe(0);
    expect(events).toHaveLength(1);
  });
});
