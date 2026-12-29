-- v342: Extend tasks into unified recurring workspaces, add native task_triggers and Report Mode outbox.

ALTER TABLE tasks
  ADD COLUMN mode TEXT NOT NULL DEFAULT 'one_shot'
    CHECK (mode IN ('one_shot', 'recurring'));

ALTER TABLE tasks
  ADD COLUMN delegated INTEGER NOT NULL DEFAULT 1
    CHECK (delegated IN (0, 1));

ALTER TABLE tasks
  ADD COLUMN expires_at INTEGER;

ALTER TABLE tasks
  ADD COLUMN resume_after INTEGER;

ALTER TABLE tasks
  ADD COLUMN attention_status TEXT NOT NULL DEFAULT 'none'
    CHECK (attention_status IN ('none', 'needs_user'));

ALTER TABLE tasks
  ADD COLUMN ended_reason TEXT
    CHECK (ended_reason IS NULL OR ended_reason IN ('goal_achieved', 'user_stopped', 'agreed_expiry'));

CREATE INDEX idx_tasks_recurring_audience
  ON tasks(owner_id, delegated, phase, updated_at DESC)
  WHERE mode = 'recurring';

CREATE INDEX idx_tasks_recurring_expiry
  ON tasks(expires_at)
  WHERE mode = 'recurring' AND phase <> 'closed' AND expires_at IS NOT NULL;

CREATE TABLE task_triggers (
  trigger_id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES tasks(task_id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('schedule', 'event')),
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  repeat INTEGER NOT NULL DEFAULT 1 CHECK (repeat IN (0, 1)),
  consumed INTEGER NOT NULL DEFAULT 0 CHECK (consumed IN (0, 1)),
  schedule_json TEXT,
  next_run_at_ms INTEGER,
  condition_text TEXT,
  sources_json TEXT NOT NULL DEFAULT '["*"]',
  armed_at_ms INTEGER NOT NULL,
  watcher_prompt TEXT,
  watcher_state_json TEXT,
  last_triggered_at_ms INTEGER,
  consecutive_failures INTEGER NOT NULL DEFAULT 0,
  version INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  CHECK (
    (kind = 'schedule' AND schedule_json IS NOT NULL)
    OR (kind = 'event' AND condition_text IS NOT NULL)
  )
);

CREATE INDEX idx_task_triggers_due
  ON task_triggers(next_run_at_ms)
  WHERE kind = 'schedule' AND enabled = 1 AND consumed = 0 AND next_run_at_ms IS NOT NULL;

CREATE INDEX idx_task_triggers_active_events
  ON task_triggers(task_id, armed_at_ms)
  WHERE kind = 'event' AND enabled = 1 AND consumed = 0;

CREATE TABLE task_proactive_reports (
  report_id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES tasks(task_id) ON DELETE CASCADE,
  task_run_id TEXT NOT NULL,
  owner_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('result', 'failure', 'ended')),
  source_event_ids_json TEXT NOT NULL DEFAULT '[]',
  source_item_ids_json TEXT NOT NULL DEFAULT '[]',
  summary TEXT NOT NULL,
  payload_json TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'ingested', 'dropped_source_disabled', 'dropped_user_stopped')),
  created_at INTEGER NOT NULL,
  settled_at INTEGER,
  UNIQUE (task_id, task_run_id)
);

CREATE INDEX idx_task_proactive_reports_pending
  ON task_proactive_reports(owner_id, created_at ASC)
  WHERE status = 'pending';
