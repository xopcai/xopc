-- v345: Session search privacy indexes (memory_entries.source_ref + indexed narrow-session markers)

CREATE INDEX IF NOT EXISTS idx_memory_entries_source_ref
  ON memory_entries(source_ref)
  WHERE source_ref IS NOT NULL;

CREATE TABLE IF NOT EXISTS transcript_narrow_markers (
  entry_id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL,
  transcript_id TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_transcript_narrow_markers_conv
  ON transcript_narrow_markers(conversation_id);

CREATE INDEX IF NOT EXISTS idx_transcript_narrow_markers_transcript
  ON transcript_narrow_markers(transcript_id);

CREATE TRIGGER IF NOT EXISTS transcript_narrow_markers_entry_ad
AFTER DELETE ON transcript_entries BEGIN
  DELETE FROM transcript_narrow_markers WHERE entry_id = OLD.entry_id;
END;

CREATE TRIGGER IF NOT EXISTS transcript_narrow_markers_entry_au_role
AFTER UPDATE OF role ON transcript_entries WHEN NEW.role IS NOT 'user' BEGIN
  DELETE FROM transcript_narrow_markers WHERE entry_id = NEW.entry_id;
END;

CREATE TRIGGER IF NOT EXISTS transcript_narrow_markers_session_ad
AFTER DELETE ON sessions BEGIN
  DELETE FROM transcript_narrow_markers WHERE conversation_id = OLD.conversation_id;
END;

INSERT OR IGNORE INTO transcript_narrow_markers (entry_id, conversation_id, transcript_id)
SELECT f.entry_id, f.conversation_id, f.transcript_id
FROM transcript_fts f
JOIN transcript_entries e ON e.entry_id = f.entry_id
WHERE e.role = 'user'
  AND (
    f.content LIKE '%仅%当前会话%'
    OR f.content LIKE '%只%当前会话%'
    OR f.content LIKE '%仅%本次会话%'
    OR lower(f.content) LIKE '%only%this%chat%'
    OR lower(f.content) LIKE '%only%this%session%'
  );
