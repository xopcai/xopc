ALTER TABLE discussion_transcript_segments ADD COLUMN track TEXT NOT NULL DEFAULT 'mix';
ALTER TABLE discussion_transcript_segments ADD COLUMN words_json TEXT;
ALTER TABLE discussion_transcript_segments ADD COLUMN is_gap_placeholder INTEGER NOT NULL DEFAULT 0;

ALTER TABLE discussion_transcription_checkpoints ADD COLUMN status TEXT NOT NULL DEFAULT 'confirmed';
ALTER TABLE discussion_transcription_checkpoints ADD COLUMN attempt_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE discussion_transcription_checkpoints ADD COLUMN next_attempt_at INTEGER;
ALTER TABLE discussion_transcription_checkpoints ADD COLUMN last_error TEXT;

CREATE TABLE discussion_audio_waveform (
  discussion_id TEXT PRIMARY KEY REFERENCES discussion_captures(id) ON DELETE CASCADE,
  audio_sha256 TEXT NOT NULL,
  duration_ms INTEGER NOT NULL,
  peaks_json TEXT NOT NULL,
  silence_ranges_json TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE discussion_rolling_chapters (
  discussion_id TEXT NOT NULL REFERENCES discussion_captures(id) ON DELETE CASCADE,
  chapter_index INTEGER NOT NULL,
  started_at_ms INTEGER NOT NULL,
  ended_at_ms INTEGER NOT NULL,
  input_hash TEXT NOT NULL,
  chapter_json TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (discussion_id, chapter_index)
);

CREATE INDEX idx_discussion_segments_pending
  ON discussion_transcript_segments(status, next_attempt_at, discussion_id, sequence)
  WHERE status IN ('uploaded', 'transcribing');
