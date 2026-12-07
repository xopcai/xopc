ALTER TABLE conversation_ui_surfaces ADD COLUMN close_reason TEXT
  CHECK(close_reason IS NULL OR close_reason IN ('superseded', 'agent_closed'));
ALTER TABLE conversation_ui_surfaces ADD COLUMN last_submission_json TEXT;

CREATE TABLE IF NOT EXISTS conversation_ui_surface_actions (
  action_id TEXT NOT NULL,
  surface_id TEXT NOT NULL REFERENCES conversation_ui_surfaces(surface_id) ON DELETE CASCADE,
  conversation_id TEXT NOT NULL,
  action_name TEXT NOT NULL,
  source_component_id TEXT NOT NULL,
  submission_policy TEXT NOT NULL
    CHECK(submission_policy IN ('once_per_surface', 'once_per_action', 'repeatable')),
  context_json TEXT NOT NULL DEFAULT '{}',
  response_json TEXT NOT NULL,
  created_at_ms INTEGER NOT NULL,
  PRIMARY KEY (surface_id, action_id)
);

CREATE INDEX IF NOT EXISTS idx_ui_surface_actions_component
  ON conversation_ui_surface_actions(surface_id, action_name, source_component_id);
