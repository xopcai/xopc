import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import {
  computeBoundedNextCheckAt,
  executeBoundedProactiveModelCall,
  parseProactiveJsonDecision,
} from '../periodic-check-runner.js';

describe('periodic-check-runner shared proactive core', () => {
  it('parses fenced JSON decisions with Zod validation', () => {
    const Schema = z.object({ decision: z.enum(['silent', 'contact']), reason: z.string() });
    const parsed = parseProactiveJsonDecision('```json\n{"decision":"silent","reason":"no change"}\n```', Schema);
    expect(parsed).toEqual({ decision: 'silent', reason: 'no change' });
  });

  it('bounds next check timestamps against min, max, and deadline', () => {
    const now = 1_000_000;
    expect(computeBoundedNextCheckAt({
      now,
      suggestedIntervalMs: 1_000,
      defaultIntervalMs: 60_000,
      minIntervalMs: 15_000,
      maxIntervalMs: 300_000,
    })).toBe(now + 15_000);

    expect(computeBoundedNextCheckAt({
      now,
      suggestedIntervalMs: 999_999,
      defaultIntervalMs: 60_000,
      minIntervalMs: 15_000,
      maxIntervalMs: 300_000,
      deadlineAt: now + 50_000,
    })).toBe(now + 50_000);
  });

  it('aborts promptly when shutdown signal fires', async () => {
    const shutdown = new AbortController();
    const promise = executeBoundedProactiveModelCall({
      operation: 'test.check',
      prompt: 'hi',
      now: Date.now(),
      timeoutMs: 10_000,
      maxTokens: 100,
      shutdownSignal: shutdown.signal,
      resolveModelRef: () => 'test/model',
      customCall: (signal) => new Promise((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      }),
    });
    shutdown.abort(new Error('shutdown-now'));
    await expect(promise).rejects.toThrow('shutdown-now');
  });

  it('uses custom missingModelError when no model ref resolves', async () => {
    await expect(executeBoundedProactiveModelCall({
      operation: 'proactive.fast_triage',
      prompt: 'hi',
      now: Date.now(),
      timeoutMs: 10_000,
      maxTokens: 100,
      missingModelError: 'Proactive model is unavailable',
      resolveModelRef: () => undefined,
    })).rejects.toThrow('Proactive model is unavailable');
  });
});
