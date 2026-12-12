-- v306: Replace legacy SaaS discussion tables with AI-Native multi-clip note_recordings.

DROP TABLE IF EXISTS discussion_chapter_progress;
DROP TABLE IF EXISTS discussion_media_timeline;
DROP TABLE IF EXISTS discussion_annotations;
DROP TABLE IF EXISTS discussion_rolling_chapters;
DROP TABLE IF EXISTS discussion_audio_waveform;
DROP TABLE IF EXISTS discussion_transcription_checkpoints;
DROP TABLE IF EXISTS discussion_processing;
DROP TABLE IF EXISTS discussion_recording_jobs;
DROP TABLE IF EXISTS discussion_edits;
DROP TABLE IF EXISTS discussion_action_tasks;
DROP TABLE IF EXISTS discussion_analysis_chunks;
DROP TABLE IF EXISTS discussion_transcript_revisions;
DROP TABLE IF EXISTS discussion_recording_chunks;
DROP TABLE IF EXISTS discussion_organizations;
DROP TABLE IF EXISTS discussion_transcript_segments;
DROP TABLE IF EXISTS discussion_captures;
DROP TABLE IF EXISTS discussion_capture_settings;

CREATE TABLE note_recordings (
  id                  TEXT PRIMARY KEY,
  note_id             TEXT NOT NULL REFERENCES notes(note_id) ON DELETE CASCADE,
  clip_index          INTEGER NOT NULL,
  status              TEXT NOT NULL CHECK (status IN ('recording', 'ready', 'failed')),
  audio_attachment_id TEXT,
  mime_type           TEXT,
  duration_ms         INTEGER NOT NULL DEFAULT 0,
  transcript_text     TEXT NOT NULL DEFAULT '',
  language            TEXT,
  source              TEXT NOT NULL DEFAULT 'web' CHECK (source IN ('web', 'electron', 'mobile')),
  recorded_at         INTEGER NOT NULL,
  finished_at         INTEGER,
  created_at          INTEGER NOT NULL,
  updated_at          INTEGER NOT NULL,
  UNIQUE (note_id, clip_index)
);

CREATE INDEX idx_note_recordings_note_order
  ON note_recordings(note_id, clip_index ASC);

CREATE TABLE note_recording_segments (
  recording_id   TEXT NOT NULL REFERENCES note_recordings(id) ON DELETE CASCADE,
  sequence       INTEGER NOT NULL,
  started_at_ms  INTEGER NOT NULL,
  ended_at_ms    INTEGER NOT NULL,
  text           TEXT NOT NULL,
  speaker_label  TEXT,
  PRIMARY KEY (recording_id, sequence)
);
