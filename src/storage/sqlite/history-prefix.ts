import type { DatabaseSync } from 'node:sqlite';

type Prefix = {
  version: number;
  revision: number;
  total: number;
  // Map the public visible row offset to the first seq of a previously read page.
  boundaries: Map<number, number>;
};

const caches = new WeakMap<DatabaseSync, Map<string, Prefix>>();

function initialize(db: DatabaseSync) {
  // Temp triggers participate in rollback. A plain append leaves earlier page
  // boundaries intact. INSERT OR REPLACE can also remove a row by entry_id.
  db.exec(`
    CREATE TEMP TABLE history_prefix (
      transcript_id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL, seq INTEGER NOT NULL
    );
    CREATE TEMP TRIGGER history_prefix_insert BEFORE INSERT ON main.transcript_entries BEGIN
      DELETE FROM history_prefix WHERE (transcript_id = NEW.transcript_id AND seq >= NEW.seq)
        OR transcript_id = (SELECT transcript_id FROM transcript_entries WHERE entry_id = NEW.entry_id);
    END;
    CREATE TEMP TRIGGER history_prefix_edit BEFORE UPDATE ON main.transcript_entries BEGIN
      DELETE FROM history_prefix WHERE transcript_id IN (OLD.transcript_id, NEW.transcript_id)
        OR transcript_id = (SELECT transcript_id FROM transcript_entries WHERE entry_id = NEW.entry_id);
    END;
    CREATE TEMP TRIGGER history_prefix_remove BEFORE DELETE ON main.transcript_entries BEGIN
      DELETE FROM history_prefix WHERE transcript_id = OLD.transcript_id;
    END;
    CREATE TEMP TRIGGER history_input_insert BEFORE INSERT ON main.session_inputs BEGIN
      DELETE FROM history_prefix WHERE conversation_id IN (
        SELECT conversation_id FROM session_inputs WHERE id = NEW.id
          OR (conversation_id = NEW.conversation_id AND client_message_id = NEW.client_message_id)
      ) OR (conversation_id = NEW.conversation_id AND NEW.run_id IS NOT NULL);
    END;
    CREATE TEMP TRIGGER history_input_edit BEFORE UPDATE OF id, conversation_id, client_message_id, run_id, origin_json
    ON main.session_inputs BEGIN
      DELETE FROM history_prefix WHERE conversation_id IN (OLD.conversation_id, NEW.conversation_id)
        OR conversation_id = (SELECT conversation_id FROM session_inputs WHERE id = NEW.id);
    END;
    CREATE TEMP TRIGGER history_input_remove BEFORE DELETE ON main.session_inputs BEGIN
      DELETE FROM history_prefix WHERE conversation_id = OLD.conversation_id;
    END;
  `);
  const cache = new Map<string, Prefix>();
  caches.set(db, cache);
  return cache;
}

/** Only used for the active web history filter. Other connections invalidate via data_version. */
export function visibleHistoryPrefix(
  db: DatabaseSync, conversationId: string, transcriptId: string, version: number, revision: number,
  count: (after?: number) => number,
): Prefix {
  const cache = caches.get(db) ?? initialize(db);
  const old = cache.get(transcriptId);
  const valid = old && old.version === version && old.revision <= revision &&
    db.prepare('SELECT 1 FROM temp.history_prefix WHERE transcript_id = ? AND conversation_id = ? AND seq = ?')
      .get(transcriptId, conversationId, old.revision);
  if (valid && old.revision === revision) return old;
  const total = valid ? old.total + count(old.revision) : count();
  const prefix = { version, revision, total, boundaries: valid ? old.boundaries : new Map<number, number>() };
  if (!old && cache.size >= 8) {
    const oldest = cache.keys().next().value!;
    db.prepare('DELETE FROM temp.history_prefix WHERE transcript_id = ?').run(oldest);
    cache.delete(oldest);
  }
  db.prepare('INSERT OR REPLACE INTO temp.history_prefix VALUES (?, ?, ?)').run(transcriptId, conversationId, revision);
  cache.set(transcriptId, prefix);
  return prefix;
}
