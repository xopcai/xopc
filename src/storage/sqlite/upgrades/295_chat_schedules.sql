CREATE TABLE chat_schedules (
  schedule_id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL REFERENCES sessions(conversation_id) ON DELETE CASCADE,
  transcript_id TEXT NOT NULL,
  mode TEXT NOT NULL DEFAULT 'watch' CHECK(mode IN ('watch', 'direct')),
  status TEXT NOT NULL DEFAULT 'draft'
    CHECK(status IN ('draft', 'active', 'paused', 'completed', 'expired', 'failed', 'cancelled')),
  prompt TEXT NOT NULL,
  watch_prompt TEXT,
  watcher_state TEXT,
  schedule_json TEXT NOT NULL,
  stop_condition TEXT,
  busy_policy TEXT NOT NULL DEFAULT 'skip' CHECK(busy_policy IN ('skip')),
  max_runs INTEGER,
  run_count INTEGER NOT NULL DEFAULT 0,
  skip_count INTEGER NOT NULL DEFAULT 0,
  consecutive_failures INTEGER NOT NULL DEFAULT 0,
  max_consecutive_failures INTEGER NOT NULL DEFAULT 3,
  expires_at_ms INTEGER,
  next_run_at_ms INTEGER,
  last_run_at_ms INTEGER,
  last_run_status TEXT CHECK(last_run_status IS NULL OR last_run_status IN ('running', 'succeeded', 'noop', 'skipped', 'failed', 'cancelled')),
  stopped_reason TEXT,
  stopped_evidence TEXT,
  stopped_by TEXT CHECK(stopped_by IS NULL OR stopped_by IN (
    'user', 'agent_tool', 'watcher', 'max_runs', 'expired', 'consecutive_failures', 'transcript_reset'
  )),
  stopped_at_ms INTEGER,
  created_at_ms INTEGER NOT NULL,
  updated_at_ms INTEGER NOT NULL
);

CREATE INDEX idx_chat_schedules_due
  ON chat_schedules(status, next_run_at_ms)
  WHERE status = 'active' AND next_run_at_ms IS NOT NULL;

CREATE INDEX idx_chat_schedules_conversation
  ON chat_schedules(conversation_id, updated_at_ms DESC);

CREATE TABLE chat_schedule_runs (
  run_id TEXT PRIMARY KEY,
  schedule_id TEXT NOT NULL REFERENCES chat_schedules(schedule_id) ON DELETE CASCADE,
  conversation_id TEXT NOT NULL REFERENCES sessions(conversation_id) ON DELETE CASCADE,
  round_number INTEGER NOT NULL,
  status TEXT NOT NULL
    CHECK(status IN ('running', 'succeeded', 'noop', 'skipped', 'failed', 'cancelled')),
  decision TEXT CHECK(decision IS NULL OR decision IN ('noop', 'dispatch', 'stop')),
  skip_reason TEXT CHECK(skip_reason IS NULL OR skip_reason IN (
    'active_run', 'queued_inputs', 'awaiting_clarification', 'awaiting_secret', 'session_blocked'
  )),
  session_input_id TEXT,
  agent_run_id TEXT,
  stopped_schedule INTEGER NOT NULL DEFAULT 0,
  stop_reason TEXT,
  stop_evidence TEXT,
  watcher_summary TEXT,
  summary TEXT,
  error TEXT,
  triggered_at_ms INTEGER NOT NULL,
  finished_at_ms INTEGER
);

CREATE INDEX idx_chat_schedule_runs_schedule
  ON chat_schedule_runs(schedule_id, triggered_at_ms DESC);
