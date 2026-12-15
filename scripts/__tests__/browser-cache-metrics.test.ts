import { describe, expect, it } from 'vitest';

import { summarizeBrowserCache, summarizePromptCache } from '../browser-benchmark/cache-metrics.js';

describe('browser prompt cache usage', () => {
  it('weights by input tokens, separates first requests, and excludes missing counters', () => {
    const usage = summarizeBrowserCache([
      { modelTimings: [
        { durationMs: 1, inputTokens: 100, cacheRead: 0, cacheWrite: 80 },
        { durationMs: 2, inputTokens: 900, cacheRead: 800, outputTokens: 1500 },
      ] },
      { modelTimings: [{ durationMs: 9, inputTokens: 5000 }] },
      {},
    ]);
    expect(usage).toMatchObject({
      tasks: 3, trackedTasks: 2,
      all: { requests: 3, reported: 2, inputTokens: 1000, cacheRead: 800, nonCachedInputTokens: 200,
        writeReports: 1, cacheWrite: 80, hitRate: 0.8 },
      first: { requests: 2, reported: 1, hitRate: 0 },
      continuation: { requests: 1, reported: 1, hitRate: 800 / 900, cacheWrite: null },
    });
  });

  it('does not turn absent or inconsistent data into measured misses', () => {
    expect(summarizePromptCache([
      { durationMs: 2, inputTokens: 10, cacheRead: 11 },
      { durationMs: 3, cacheRead: 0 },
      { durationMs: 4, inputTokens: 20, cacheRead: -1 },
    ])).toMatchObject({ reported: 0, cacheRead: null, hitRate: null, nonCachedInputTokens: null });
    expect(summarizePromptCache([{ durationMs: 1, inputTokens: 0, cacheRead: 0 }]).hitRate).toBeNull();
  });
});
