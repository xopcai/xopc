/** Measure cold and cached result reads without opening an installed database. */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { setTimeout as delay } from 'node:timers/promises';

import { readPublishedDocument } from '../../src/tasks/result-reader/result-reader.js';

const root = mkdtempSync(join(tmpdir(), 'xopc-read-'));
try {
  for (const sizeMiB of [1, 10]) {
    const title = sizeMiB + '.txt';
    const file = join(root, title);
    const content = 'keyword '.repeat(sizeMiB * 131072 - 1) + 'end-marker';
    writeFileSync(file, content);
    for (const phase of ['cold', 'cached']) {
      const lag = monitorEventLoopDelay({ resolution: 5 });
      lag.enable();
      await delay(10);
      const start = performance.now();
      const results = await Promise.all(Array.from({ length: 8 }, () => readPublishedDocument({ title, file })));
      const elapsedMs = performance.now() - start;
      await delay(10);
      lag.disable();
      for (const result of results) assert.ok(result.text === content);
      console.log(JSON.stringify({ sizeMiB, phase, concurrency: results.length, elapsedMs, maxDelayMs: lag.max / 1e6 }));
    }
  }
} finally {
  rmSync(root, { recursive: true, force: true });
}
