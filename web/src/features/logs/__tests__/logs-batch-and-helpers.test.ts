import { describe, expect, it } from 'vitest';

import { prependLiveLogs } from '@/features/logs/log-stream-connection';
import { formatTimeCompact, isAbortError, sortLogsByTimeDesc } from '@/features/logs/logs-page-lib';
import type { LogEntry } from '@/features/logs/log.types';

function makeEntry(i: number, overrides: Partial<LogEntry> = {}): LogEntry {
  return {
    timestamp: new Date(Date.parse('2026-12-29T10:00:00.000Z') + i * 1000).toISOString(),
    level: 'info',
    message: `log-${i}`,
    module: 'Gateway',
    ...overrides,
  };
}

describe('logs frontend batching and helpers', () => {
  it('merges a batch of live logs newest-first, deduplicates, and caps at 500', () => {
    const existing = [makeEntry(2), makeEntry(1)];
    const incoming = [makeEntry(2), makeEntry(3), makeEntry(4)];

    const merged = prependLiveLogs(existing, incoming);
    expect(merged.map((e) => e.message)).toEqual(['log-4', 'log-3', 'log-2', 'log-1']);

    const huge = Array.from({ length: 600 }, (_, i) => makeEntry(i));
    const capped = prependLiveLogs([], huge);
    expect(capped).toHaveLength(500);
    expect(capped[0].message).toBe('log-599');
    expect(capped[499].message).toBe('log-100');
  });

  it('sorts logs descending by timestamp with cached numeric timestamps', () => {
    const sorted = sortLogsByTimeDesc([makeEntry(1), makeEntry(5), makeEntry(3)]);
    expect(sorted.map((e) => e.message)).toEqual(['log-5', 'log-3', 'log-1']);
  });

  it('formats compact timestamps consistently and detects AbortError', () => {
    const formatted = formatTimeCompact('2026-12-29T10:15:30.000Z');
    expect(formatted).toMatch(/^\d{2}:\d{2}:\d{2}$/);
    expect(formatTimeCompact('not-a-date')).toBe('not-a-date');

    expect(isAbortError(new DOMException('aborted', 'AbortError'))).toBe(true);
    const err = new Error('aborted');
    err.name = 'AbortError';
    expect(isAbortError(err)).toBe(true);
    expect(isAbortError(new Error('network'))).toBe(false);
  });
});
