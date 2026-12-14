ALTER TABLE task_runs ADD COLUMN owner_boot_id TEXT;
ALTER TABLE session_input_runtime ADD COLUMN owner_boot_id TEXT;

CREATE TABLE restart_sentinels (
  conversation_id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL,
  input_id TEXT,
  transcript_id TEXT,
  boot_id TEXT NOT NULL,
  reason TEXT NOT NULL CHECK (reason IN ('graceful_restart', 'update', 'crash')),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'resumed', 'paused_for_review', 'skipped', 'expired')),
  detail_json TEXT,
  created_at_ms INTEGER NOT NULL,
  expires_at_ms INTEGER NOT NULL,
  updated_at_ms INTEGER NOT NULL
);

CREATE INDEX idx_restart_sentinels_status
  ON restart_sentinels(status, expires_at_ms);

CREATE TABLE tool_execution_journal (
  id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL,
  transcript_id TEXT NOT NULL,
  run_id TEXT NOT NULL,
  tool_call_id TEXT NOT NULL,
  tool_name TEXT NOT NULL,
  args_hash TEXT NOT NULL,
  args_json TEXT NOT NULL,
  side_effect_level TEXT NOT NULL CHECK (side_effect_level IN ('read_only', 'idempotent', 'reconcilable', 'irreversible')),
  idempotency_key TEXT NOT NULL,
  pre_workspace_rev TEXT,
  status TEXT NOT NULL CHECK (status IN ('started', 'completed', 'failed', 'skipped_by_user')),
  result_json TEXT,
  error TEXT,
  created_at_ms INTEGER NOT NULL,
  updated_at_ms INTEGER NOT NULL,
  UNIQUE(conversation_id, transcript_id, tool_call_id)
);

CREATE INDEX idx_tool_journal_lookup
  ON tool_execution_journal(conversation_id, transcript_id, tool_name, args_hash, status);

CREATE INDEX idx_tool_journal_run
  ON tool_execution_journal(run_id, status);

CREATE TABLE run_stream_checkpoints (
  run_id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL,
  transcript_id TEXT,
  last_seq INTEGER NOT NULL DEFAULT 0,
  snapshot_json TEXT NOT NULL,
  updated_at_ms INTEGER NOT NULL
);

CREATE INDEX idx_run_stream_checkpoints_conv
  ON run_stream_checkpoints(conversation_id, updated_at_ms DESC);
