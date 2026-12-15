import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';

import { buildSessionTimeline, startTimeline, type SessionTimelineItem, type TimelineContinuation } from '../../session/transcript-outline.js';
import type { TranscriptStoredRow } from '../../session/session-context-for-llm.js';
import { transcriptEntryRowToStoredRow, type TranscriptEntryRow } from './row-mappers.js';
import { getCurrentTranscriptId } from './session-repository.js';
import { getSqliteDatabase } from './transaction.js';
import { loadTranscriptHistoryRowsForSession } from './transcript-repository.js';

interface Checkpoint {
  cursor: string;
  version: number;
  layout: string;
  seq: number;
  state: TimelineContinuation;
}

const caches = new WeakMap<DatabaseSync, Map<string, Checkpoint>>();

function checkpoints(db: DatabaseSync) {
  let cache = caches.get(db);
  if (cache) return cache;
  // data_version covers other connections. These transactional, connection-local guards
  // cover edits on this connection, including a rewrite that preserves the row count.
  db.exec(`
    CREATE TEMP TABLE timeline_prefix (transcript_id TEXT PRIMARY KEY, seq INTEGER, cursor TEXT);
    CREATE TEMP TRIGGER timeline_edit BEFORE UPDATE ON main.transcript_entries BEGIN
      DELETE FROM timeline_prefix WHERE (transcript_id = OLD.transcript_id AND seq >= OLD.seq)
        OR (transcript_id = NEW.transcript_id AND seq >= NEW.seq);
    END;
    CREATE TEMP TRIGGER timeline_remove BEFORE DELETE ON main.transcript_entries BEGIN
      DELETE FROM timeline_prefix WHERE transcript_id = OLD.transcript_id AND seq >= OLD.seq;
    END;
    CREATE TEMP TRIGGER timeline_insert BEFORE INSERT ON main.transcript_entries BEGIN
      DELETE FROM timeline_prefix WHERE (transcript_id = NEW.transcript_id AND seq >= NEW.seq)
        OR transcript_id = (SELECT transcript_id FROM transcript_entries WHERE entry_id = NEW.entry_id);
    END;
  `);
  cache = new Map();
  caches.set(db, cache);
  return cache;
}

type Layout = Array<{ id: string; seq: number; cursor?: string }>;

function project(db: DatabaseSync, layout: Layout, state: TimelineContinuation, after?: number) {
  // Scan the ordered index per transcript. Never materialize all JSON bodies alongside the outline.
  const read = db.prepare(`
    SELECT entry_id, transcript_id, seq, entry_kind, role, payload_json, created_at
    FROM transcript_entries WHERE transcript_id = ? AND seq > ? AND seq <= ? ORDER BY seq
  `);
  const items: SessionTimelineItem[] = [];
  const batch: TranscriptStoredRow[] = [];
  let needsReplay = false;
  function flush() {
    if (!batch.length) return;
    const oldRows = state.rowOffset;
    const knownVoice = state.voiceTurnIds.size;
    items.push(...buildSessionTimeline(batch, state));
    // A voice row may retroactively hide an outcome in an earlier chunk.
    if (oldRows && state.voiceTurnIds.size > knownVoice) needsReplay = true;
    batch.length = 0;
  }
  for (const { id, seq } of layout) {
    for (const row of read.iterate(id, after ?? Number.MIN_SAFE_INTEGER, seq)) {
      batch.push(transcriptEntryRowToStoredRow(row as TranscriptEntryRow));
      if (batch.length === 256) flush();
    }
  }
  flush();
  return { items, needsReplay };
}

/** Only retain counters and bounded tool metadata, never transcript bodies or projected items. */
export function syncSessionTimeline(key: string, since?: string): { items: SessionTimelineItem[]; append: boolean; cursor?: string } {
  const db = getSqliteDatabase();
  const full = () => ({ items: buildSessionTimeline(loadTranscriptHistoryRowsForSession(key)), append: false });
  if (db.isTransaction) return full();
  const cache = checkpoints(db);
  const version = Number(db.prepare('PRAGMA data_version').get()?.data_version);
  const active = getCurrentTranscriptId(key);
  if (!active) return full();
  const layout = db.prepare(`
    SELECT t.transcript_id AS id, COALESCE((SELECT MAX(seq) FROM transcript_entries e
      WHERE e.transcript_id = t.transcript_id), 0) AS seq, p.cursor
    FROM transcripts t LEFT JOIN temp.timeline_prefix p ON p.transcript_id = t.transcript_id
    WHERE t.conversation_id = ? AND (t.status = 'active' OR t.archive_reason IN ('reset', 'stale'))
    ORDER BY t.created_at, t.rowid
  `).all(key) as Layout;
  const tail = layout.at(-1);
  if (!tail || tail.id !== active || layout.length > 128) return full();
  const signature = JSON.stringify(layout.map(row => [row.id, row.id === active ? null : row.seq]));
  const prior = cache.get(key);
  const reusable = prior && prior.cursor === since && prior.version === version && prior.layout === signature
    && layout.every(row => row.cursor === since) && tail.seq >= prior.seq;
  if (reusable && prior.seq === tail.seq) return { append: true, cursor: since, items: [] };

  let append = Boolean(reusable);
  let state = reusable ? prior.state : startTimeline();
  const forget = (id: string) => {
    const old = cache.get(id);
    if (old) db.prepare('DELETE FROM temp.timeline_prefix WHERE cursor = ?').run(old.cursor);
    cache.delete(id);
  };
  forget(key);
  let { items, needsReplay } = project(db, append ? [tail] : layout, state, reusable ? prior.seq : undefined);
  if (needsReplay) {
    append = false;
    state = { ...startTimeline(), voiceTurnIds: state.voiceTurnIds };
    items = project(db, layout, state).items;
  }
  if (state.toolCallsById.size > 4096 || state.voiceTurnIds.size > 4096) return { items, append };
  if (cache.size >= 8) forget(cache.keys().next().value!);
  const cursor = randomUUID();
  const save = db.prepare('INSERT OR REPLACE INTO temp.timeline_prefix VALUES (?, ?, ?)');
  for (const row of layout) save.run(row.id, row.seq, cursor);
  cache.set(key, { cursor, version, layout: signature, seq: tail.seq, state });
  return { items, append, cursor };
}
