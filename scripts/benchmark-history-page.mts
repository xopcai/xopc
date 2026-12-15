import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { syncSessionTimeline } from '../src/storage/sqlite/timeline-sync.js';
import { buildSessionTimeline } from '../src/session/transcript-outline.js';
import {
  appendTranscriptEntry, closeXopcDatabase, ensureSessionRecord, loadTranscriptHistoryRowsForSession,
  openXopcDatabase, paginateTranscriptMessages, replaceTranscriptRows,
} from '../src/storage/sqlite/index.js';
import { seedTestDatabase } from '../test/sqlite-fixture.js';

const dir = mkdtempSync(join(tmpdir(), 'xopc-history-'));
const path = join(dir, 'xopc.db');
const key = 'f3745a3a-cedd-4f7f-8e27-09b81615fea4';
try {
  seedTestDatabase(path);
  openXopcDatabase({ path });
  ensureSessionRecord(key, dir, { agentId: 'main' });
  replaceTranscriptRows(key, Array.from({ length: 10000 }, (_, i) => ({
    role: i % 2 ? 'assistant' as const : 'user' as const,
    content: 'message ' + i + 'x'.repeat(1024), timestamp: 1700000000000 + i,
  })));
  const timelineTimes: number[] = [];
  for (let i = 0; i < 10; i++) {
    const start = performance.now();
    const timeline = buildSessionTimeline(loadTranscriptHistoryRowsForSession(key));
    if (i >= 3) timelineTimes.push(performance.now() - start);
    assert.equal(timeline.length, 10000);
    assert.equal(timeline.at(-1)?.displayIndex, 9999);
  }
  console.log({ timelineMedianMs: timelineTimes.sort((a, b) => a - b)[3] });
  const cold = performance.now();
  let snapshot = syncSessionTimeline(key);
  console.log({ coldSyncMs: performance.now() - cold });
  assert.deepEqual(snapshot.items, buildSessionTimeline(loadTranscriptHistoryRowsForSession(key)));
  const unchanged: number[] = [];
  const appends: number[] = [];
  for (let i = 0; i < 30; i++) {
    let start = performance.now();
    const same = syncSessionTimeline(key, snapshot.cursor);
    unchanged.push(performance.now() - start);
    assert.ok(same.append && !same.items.length);
    appendTranscriptEntry(key, { role: 'user', content: 'next' + i, timestamp: 1700000010000 + i });
    start = performance.now();
    snapshot = syncSessionTimeline(key, snapshot.cursor);
    appends.push(performance.now() - start);
    assert.ok(snapshot.append && snapshot.items.length === 1);
    assert.equal(snapshot.items[0].displayIndex, 10000 + i);
  }
  console.log({ unchangedMedianMs: unchanged.sort((a, b) => a - b)[15], appendMedianMs: appends.sort((a, b) => a - b)[15] });
  replaceTranscriptRows(key, loadTranscriptHistoryRowsForSession(key).slice(0, 10000));
  for (const userTurns of [false, true]) {
    for (const beforeIndex of [undefined, 9900, 500]) {
      const times: number[] = [];
      for (let i = 0; i < 15; i++) {
        const start = performance.now();
        const result = paginateTranscriptMessages(key, {
          beforeIndex, limit: 50, userTurns, maxRows: userTurns ? 400 : undefined,
          includeContext: true, skipLlmMessages: true, excludeVoiceConversation: true,
        });
        if (i >= 2) times.push(performance.now() - start);
        assert.equal(result.rows.length, userTurns ? 100 : 50);
        assert.equal(result.endSeq, beforeIndex ?? 10000);
      }
      console.log({ userTurns, beforeIndex, medianMs: times.sort((a, b) => a - b)[6] });
    }
  }
} finally {
  closeXopcDatabase();
  rmSync(dir, { recursive: true, force: true });
}
