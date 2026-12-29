-- P2: Durable task live activity & stall telemetry across Gateway restarts.
CREATE TABLE IF NOT EXISTS task_run_live_state (
  task_id TEXT PRIMARY KEY,
  task_run_id TEXT NOT NULL,
  executor_kind TEXT NOT NULL DEFAULT 'internal',
  stage TEXT NOT NULL,
  current_tool TEXT,
  activity_summary TEXT NOT NULL,
  recent_actions_json TEXT NOT NULL DEFAULT '[]',
  step_count INTEGER NOT NULL DEFAULT 0,
  plan_completed INTEGER NOT NULL DEFAULT 0,
  plan_total INTEGER NOT NULL DEFAULT 0,
  modified_files_count INTEGER NOT NULL DEFAULT 0,
  last_activity_at INTEGER NOT NULL,
  last_progress_at INTEGER NOT NULL,
  possibly_stalled INTEGER NOT NULL DEFAULT 0,
  budget_json TEXT,
  updated_at INTEGER NOT NULL,
  FOREIGN KEY (task_id) REFERENCES tasks(task_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_task_run_live_state_run
  ON task_run_live_state(task_run_id);
