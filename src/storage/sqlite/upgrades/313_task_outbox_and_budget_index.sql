ALTER TABLE task_contracts ADD COLUMN delegation_policy_json TEXT;

CREATE TABLE task_outbox_items (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL,
  task_run_id TEXT NOT NULL,
  conversation_id TEXT,
  category TEXT NOT NULL CHECK (category IN ('message', 'email', 'external_doc', 'browser_action', 'other')),
  tool_name TEXT NOT NULL,
  args_json TEXT NOT NULL,
  target_summary TEXT NOT NULL,
  draft_preview TEXT NOT NULL,
  rationale TEXT NOT NULL,
  idempotency_key TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL CHECK (status IN ('pending', 'approved', 'executing', 'executed', 'failed', 'discarded')),
  edited_args_json TEXT,
  decision_note TEXT,
  execution_result_json TEXT,
  error_message TEXT,
  created_at INTEGER NOT NULL,
  decided_at INTEGER,
  executed_at INTEGER,
  FOREIGN KEY (task_id) REFERENCES tasks(task_id) ON DELETE CASCADE
);

CREATE INDEX idx_task_outbox_task_status
  ON task_outbox_items(task_id, status, created_at DESC);

CREATE INDEX idx_task_outbox_status_created
  ON task_outbox_items(status, created_at DESC);

CREATE INDEX idx_ai_usage_events_run
  ON ai_usage_events(run_id, started_at DESC);
