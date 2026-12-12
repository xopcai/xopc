import type { CalendarOccurrence } from '@xopcai/gateway-contract';

import type { AutomationEvent } from '../automations/domain/types.js';
import { CalendarService } from '../calendar/index.js';
import { DurableState } from '../storage/sqlite/durable-state.js';
import { createLogger } from '../utils/logger.js';

const log = createLogger('ProactiveHub:CalendarSignals');

const DEFAULT_LEAD_WINDOW_MS = 20 * 60_000;
const MIN_LEAD_MS = 60_000;
const PRUNE_AGE_MS = 24 * 60 * 60_000;

export interface CalendarTemporalSignalProducerDeps {
  ingestEvent: (event: AutomationEvent) => void;
  listUpcomingOccurrences?: (rangeStartMs: number, rangeEndMs: number) => readonly CalendarOccurrence[];
  leadWindowMs?: number;
  now?: () => number;
}

/**
 * Scans upcoming authorized calendar occurrences in the pre-meeting window and emits
 * idempotent `temporal.meeting.upcoming` signals so ProactiveHub can run pre-meeting prep.
 */
export class CalendarTemporalSignalProducer {
  private readonly notified = new DurableState<number>('proactive.calendar-notified-occurrences');
  private readonly calendarService = new CalendarService();

  constructor(private readonly deps: CalendarTemporalSignalProducerDeps) {}

  scanOnce(): number {
    const now = this.deps.now?.() ?? Date.now();
    const leadWindowMs = Math.max(5 * 60_000, this.deps.leadWindowMs ?? DEFAULT_LEAD_WINDOW_MS);
    const windowStart = now + MIN_LEAD_MS;
    const windowEnd = now + leadWindowMs;

    let occurrences: readonly CalendarOccurrence[];
    try {
      occurrences = this.deps.listUpcomingOccurrences
        ? this.deps.listUpcomingOccurrences(windowStart, windowEnd)
        : this.calendarService.listOccurrences({
            start: new Date(windowStart).toISOString(),
            end: new Date(windowEnd).toISOString(),
            includeCancelled: false,
            limit: 20,
          }).occurrences;
    } catch (err) {
      log.debug({ err, phase: 'calendar_temporal_scan' }, 'Skipped calendar upcoming-meeting scan');
      return 0;
    }

    let emitted = 0;
    for (const occurrence of occurrences) {
      if (occurrence.allDay) continue;
      if (occurrence.status === 'cancelled') continue;
      if (occurrence.startAtMs < windowStart || occurrence.startAtMs > windowEnd) continue;

      const occurrenceKey = `${occurrence.eventId}:${occurrence.startAtMs}`;
      if (this.notified.get(occurrenceKey) !== undefined) continue;

      this.notified.set(occurrenceKey, occurrence.startAtMs);
      const minutesUntilStart = Math.max(1, Math.round((occurrence.startAtMs - now) / 60_000));

      this.deps.ingestEvent({
        id: `temporal:calendar:${occurrence.eventId}:${occurrence.startAtMs}`,
        type: 'temporal.meeting.upcoming',
        source: 'temporal:calendar',
        schemaVersion: 1,
        subject: { kind: 'calendar_event', id: occurrence.eventId },
        occurredAtMs: now,
        dedupeKey: `meeting-upcoming:${occurrenceKey}`,
        trust: 'system',
        payload: {
          eventId: occurrence.eventId,
          title: occurrence.title,
          summary: `${occurrence.title} starts in ${minutesUntilStart}m`,
          startAt: occurrence.startAt,
          endAt: occurrence.endAt,
          startAtMs: occurrence.startAtMs,
          endAtMs: occurrence.endAtMs,
          minutesUntilStart,
          ...(occurrence.location ? { location: occurrence.location } : {}),
          ...(occurrence.meetingUrl ? { meetingUrl: occurrence.meetingUrl } : {}),
          ...(occurrence.notes ? { notes: occurrence.notes.slice(0, 600) } : {}),
          category: occurrence.category,
          calendarSource: occurrence.source,
        },
      });
      emitted += 1;
    }

    for (const [key, startAtMs] of this.notified.entries()) {
      if (typeof startAtMs === 'number' && startAtMs < now - PRUNE_AGE_MS) {
        this.notified.delete(key);
      }
    }

    return emitted;
  }
}
