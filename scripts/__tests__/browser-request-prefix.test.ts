import { expect, it, vi } from 'vitest';

import { summarizeRequestDiffs } from '../browser-benchmark/cache-metrics.js';
import { currentRequestDiffs, RequestPrefixTrace, traceBenchmarkRequests } from '../browser-benchmark/request-prefix.js';

it('classifies the first serialized difference, routing change and fold without exporting sensitive data', () => {
  const trace = new RequestPrefixTrace();
  const send = (input: unknown[], extra = {}) => trace.observe(JSON.stringify({ model: 'private', input, ...extra }));
  const call = { type: 'function_call_output', call_id: 'sensitive', output: 'secret' };
  send([]);
  send([call]);
  send([call]);
  send([{ ...call, output: '[Earlier browser observation folded to save context]' }]);
  send([]);
  send([], { tools: [{}] });
  send([], { instructions: 'private', prompt_cache_key: 'sensitive' });
  send([], { model: 'secret' });
  expect(trace.diffs.map(d => d.firstChange)).toEqual([
    'initial', 'append', 'same', 'tool', 'shorter', 'tools', 'instructions', 'model',
  ]);
  expect(trace.diffs[3]).toMatchObject({ folded: true, commonParts: 3, previousParts: 4 });
  expect(trace.diffs[6]?.routingKeyChanged).toBe(true);
  expect(JSON.stringify(trace.diffs)).not.toMatch(/sensitive|private|secret/);
});

it('isolates concurrent tasks, passes through unrelated requests and restores fetch', async () => {
  const original = vi.fn(async () => new Response());
  vi.stubGlobal('fetch', original);
  const trace = traceBenchmarkRequests();
  try {
    await Promise.all(['one', 'two'].map(model => trace.run(async () => {
      const send = (content: string) => fetch('https://example.org', { body: JSON.stringify({
        model, messages: [{ role: 'system', content }],
      }) });
      await send('original');
      await fetch('https://example.org', { body: 'unrelated' });
      await send('changed');
      expect(currentRequestDiffs()?.map(d => d.firstChange)).toEqual(['initial', 'system']);
    })));
    expect(original).toHaveBeenCalledTimes(6);
    expect(currentRequestDiffs()).toBeUndefined();
  } finally {
    trace.close();
    const restored = globalThis.fetch;
    vi.unstubAllGlobals();
    expect(restored).toBe(original);
  }
});

it('excludes misaligned retry samples instead of attributing misses to the wrong changes', () => {
  const trace = new RequestPrefixTrace();
  trace.observe(JSON.stringify({ model: 'm', messages: [] }));
  trace.observe(JSON.stringify({ model: 'm', messages: [{ role: 'user' }] }));
  const timing = { durationMs: 200, inputTokens: 800, cacheRead: 600 };
  expect(summarizeRequestDiffs([
    { requestDiffs: trace.diffs, modelTimings: [timing, timing] },
    { requestDiffs: trace.diffs, modelTimings: [timing] },
  ])).toMatchObject({ captured: 4, paired: 2, byFirstChange: { append: { reported: 1, hitRate: 0.75 } } });
});
