CREATE TABLE chat_schedules_new (
  schedule_id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL REFERENCES sessions(conversation_id) ON DELETE CASCADE,
  transcript_id TEXT NOT NULL,
  mode TEXT NOT NULL DEFAULT 'watch' CHECK(mode IN ('watch', 'direct')),
  status TEXT NOT NULL DEFAULT 'draft'
    CHECK(status IN ('draft', 'active', 'paused', 'completed', 'expired', 'failed', 'cancelled')),
  prompt TEXT NOT NULL,
  watch_prompt TEXT,
  watcher_state TEXT,
  watcher_agent_id TEXT,
  watcher_model TEXT,
  schedule_json TEXT NOT NULL,
  stop_condition TEXT,
  busy_policy TEXT NOT NULL DEFAULT 'skip' CHECK(busy_policy IN ('skip', 'queue')),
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

INSERT INTO chat_schedules_new (
  schedule_id, conversation_id, transcript_id, mode, status, prompt, watch_prompt, watcher_state,
  watcher_agent_id, watcher_model, schedule_json, stop_condition, busy_policy, max_runs, run_count,
  skip_count, consecutive_failures, max_consecutive_failures, expires_at_ms, next_run_at_ms,
  last_run_at_ms, last_run_status, stopped_reason, stopped_evidence, stopped_by, stopped_at_ms,
  created_at_ms, updated_at_ms
)
SELECT
  schedule_id, conversation_id, transcript_id, mode, status, prompt, watch_prompt, watcher_state,
  watcher_agent_id, watcher_model, schedule_json, stop_condition, busy_policy, max_runs, run_count,
  skip_count, consecutive_failures, max_consecutive_failures, expires_at_ms, next_run_at_ms,
  last_run_at_ms, last_run_status, stopped_reason, stopped_evidence, stopped_by, stopped_at_ms,
  created_at_ms, updated_at_ms
FROM chat_schedules;

DROP TABLE chat_schedules;
ALTER TABLE chat_schedules_new RENAME TO chat_schedules;

CREATE INDEX idx_chat_schedules_due
  ON chat_schedules(status, next_run_at_ms)
  WHERE status = 'active' AND next_run_at_ms IS NOT NULL;

CREATE INDEX idx_chat_schedules_conversation
  ON chat_schedules(conversation_id, updated_at_ms DESC);
