import { describe, expect, it } from 'vitest';

import {
  computeNextScheduleRunAtMs,
  normalizeAndValidateScheduleRule,
  ScheduleValidationError,
} from '../schedule-rule.js';

describe('schedule-rule shared core', () => {
  it('normalizes interval anchors and computes deterministic next runs', () => {
    const now = Date.UTC(2026, 0, 1, 10, 0, 0);
    const normalized = normalizeAndValidateScheduleRule(
      { kind: 'interval', everyMs: 60_000 },
      now,
    );
    expect(normalized.anchorMs).toBe(now);
    expect(computeNextScheduleRunAtMs(normalized, now)).toBe(now + 60_000);
    expect(computeNextScheduleRunAtMs(normalized, now + 90_000)).toBe(now + 120_000);
  });

  it('normalizes cron expressions and rejects invalid timezone or syntax', () => {
    const now = Date.UTC(2026, 0, 1, 10, 0, 0);
    const cron = normalizeAndValidateScheduleRule(
      { kind: 'cron', expr: '  0 9 * * *  ', tz: 'Asia/Shanghai' },
      now,
    );
    expect(cron.expr).toBe('0 9 * * *');
    expect(cron.tz).toBe('Asia/Shanghai');

    expect(() => normalizeAndValidateScheduleRule(
      { kind: 'cron', expr: '0 9 * * *', tz: 'Mars/Olympus' },
      now,
    )).toThrowError(ScheduleValidationError);

    expect(() => normalizeAndValidateScheduleRule(
      { kind: 'cron', expr: 'not a cron', tz: 'UTC' },
      now,
    )).toThrowError(ScheduleValidationError);
  });

  it('rejects past once timestamps and accepts future timestamps', () => {
    const now = Date.UTC(2026, 0, 1, 10, 0, 0);
    expect(() => normalizeAndValidateScheduleRule(
      { kind: 'once', at: new Date(now - 1_000).toISOString() },
      now,
    )).toThrowError(ScheduleValidationError);

    const future = new Date(now + 60_000).toISOString();
    expect(normalizeAndValidateScheduleRule({ kind: 'once', at: future }, now)).toEqual({
      kind: 'once',
      at: future,
    });
  });
});
