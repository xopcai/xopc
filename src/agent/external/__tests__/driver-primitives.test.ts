import { describe, expect, it, vi } from 'vitest';

import {
  buildThinkingCapabilitiesFromOptions,
  createExternalTurnStreamSequencer,
  mapEffortToThinkingValue,
  normalizeRateLimitResetMs,
  normalizeRateLimitWindow,
  truncateExternalCommandDescription,
  waitWithAbort,
} from '../core/driver-primitives.js';

describe('external driver primitives', () => {
  it('maps effort levels and sorts thinking capabilities canonically', () => {
    expect(mapEffortToThinkingValue('NONE')).toBe('off');
    expect(mapEffortToThinkingValue('disabled')).toBe('off');
    expect(mapEffortToThinkingValue(' High ')).toBe('high');
    expect(mapEffortToThinkingValue('unknown-mode')).toBeUndefined();

    const caps = buildThinkingCapabilitiesFromOptions(['high', 'low', 'medium', 'low']);
    expect(caps).toEqual({
      mode: 'levels',
      options: ['low', 'medium', 'high'],
      initialValue: 'medium',
      supportsAdaptive: false,
    });

    expect(buildThinkingCapabilitiesFromOptions(['off'])).toEqual({
      mode: 'none',
      options: ['off'],
      initialValue: 'off',
      supportsAdaptive: false,
    });
  });

  it('normalizes rate-limit reset timestamps and percentages across fractional and integer shapes', () => {
    expect(normalizeRateLimitResetMs(1_700_000_000)).toBe(1_700_000_000_000);
    expect(normalizeRateLimitResetMs(1_700_000_000_000)).toBe(1_700_000_000_000);
    expect(normalizeRateLimitResetMs('2026-11-29T00:00:00Z')).toBe(Date.parse('2026-11-29T00:00:00Z'));

    expect(normalizeRateLimitWindow({ utilization: 0.42, windowDurationMins: 60, resetsAt: 1_700_000_000 })).toEqual({
      usedPercent: 42,
      windowDurationMins: 60,
      resetsAt: 1_700_000_000_000,
    });
    expect(normalizeRateLimitWindow({ usedPercent: 125 })).toEqual({
      usedPercent: 100,
    });
  });

  it('truncates command descriptions cleanly at 160 chars', () => {
    expect(truncateExternalCommandDescription('   ')).toBeUndefined();
    expect(truncateExternalCommandDescription('Short help')).toBe('Short help');
    const longText = 'x'.repeat(200);
    const truncated = truncateExternalCommandDescription(longText)!;
    expect(truncated.endsWith('…')).toBe(true);
    expect(truncated.length).toBe(160);
  });

  it('sequences thinking and text deltas without interleaving open items', () => {
    const emit = vi.fn();
    const seq = createExternalTurnStreamSequencer(emit);

    seq.emitThinkingDelta('step 1');
    seq.emitThinkingDelta(' + step 2');
    seq.emitTextDelta('hello');
    seq.emitTextDelta(' world');
    seq.flushAll();

    expect(emit.mock.calls.map((c) => c[0])).toEqual([
      { type: 'thinking_delta', itemId: 'thought-1', delta: 'step 1' },
      { type: 'thinking_delta', itemId: 'thought-1', delta: ' + step 2' },
      { type: 'thinking_done', itemId: 'thought-1' },
      { type: 'text_delta', itemId: 'msg-1', delta: 'hello' },
      { type: 'text_delta', itemId: 'msg-1', delta: ' world' },
      { type: 'text_done', itemId: 'msg-1' },
    ]);
  });

  it('aborts waitWithAbort promptly when signal fires', async () => {
    const controller = new AbortController();
    const pending = waitWithAbort(10_000, controller.signal);
    controller.abort(new Error('stop_now'));
    await expect(pending).rejects.toThrow('stop_now');
  });
});
