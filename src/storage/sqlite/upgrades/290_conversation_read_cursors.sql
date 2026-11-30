CREATE TABLE conversation_read_cursors (
  conversation_id TEXT PRIMARY KEY REFERENCES sessions(conversation_id) ON DELETE CASCADE,
  transcript_id TEXT NOT NULL,
  last_read_seq INTEGER NOT NULL DEFAULT 0 CHECK (last_read_seq >= 0),
  updated_at INTEGER NOT NULL
);
CREATE INDEX idx_conversation_read_cursors_transcript
  ON conversation_read_cursors(transcript_id);

INSERT OR IGNORE INTO conversation_read_cursors (conversation_id, transcript_id, last_read_seq, updated_at)
SELECT
  s.conversation_id,
  json_extract(s.custom_data_json, '$.personalRead.transcriptId'),
  MAX(0, CAST(COALESCE(json_extract(s.custom_data_json, '$.personalRead.lastSeq'), 0) AS INTEGER)),
  COALESCE(s.updated_at, 0)
FROM sessions s
WHERE s.custom_data_json IS NOT NULL
  AND json_valid(s.custom_data_json)
  AND COALESCE(json_extract(s.custom_data_json, '$.personalAgent'), 0) = 1
  AND typeof(json_extract(s.custom_data_json, '$.personalRead.transcriptId')) = 'text'
  AND length(trim(json_extract(s.custom_data_json, '$.personalRead.transcriptId'))) > 0;

INSERT OR IGNORE INTO conversation_read_cursors (conversation_id, transcript_id, last_read_seq, updated_at)
SELECT
  s.conversation_id,
  s.active_transcript_id,
  COALESCE((SELECT MAX(e.seq) FROM transcript_entries e WHERE e.transcript_id = s.active_transcript_id), 0),
  COALESCE(s.updated_at, 0)
FROM sessions s
WHERE COALESCE(CASE WHEN json_valid(s.custom_data_json) THEN json_extract(s.custom_data_json, '$.personalAgent') END, 0) != 1;
