CREATE TABLE session_inputs_new (
  id TEXT PRIMARY KEY,
  "conversation_id" TEXT NOT NULL,
  client_message_id TEXT NOT NULL,
  requested_delivery TEXT NOT NULL CHECK (requested_delivery IN ('next', 'steer')),
  effective_delivery TEXT NOT NULL CHECK (effective_delivery IN ('next', 'steer')),
  status TEXT NOT NULL CHECK (status IN (
    'queued', 'running', 'injecting',
    'completed', 'cancelled', 'failed', 'interrupted', 'suspended'
  )),
  content TEXT NOT NULL,
  attachments_json TEXT,
  thinking TEXT,
  origin_json TEXT NOT NULL,
  position INTEGER NOT NULL,
  target_run_id TEXT,
  run_id TEXT,
  version INTEGER NOT NULL DEFAULT 1,
  error TEXT,
  created_at_ms INTEGER NOT NULL,
  updated_at_ms INTEGER NOT NULL,
  "expected_transcript_id" TEXT,
  context_refs_json TEXT,
  context_snapshots_json TEXT,
  kind TEXT NOT NULL DEFAULT 'message' CHECK (
    kind IN ('message', 'connection_resume', 'clarification_resume', 'secret_resume', 'browser_resume')
  ),
  payload_json TEXT,
  task_run_id TEXT,
  interrupt_requested INTEGER NOT NULL DEFAULT 0 CHECK(interrupt_requested IN (0, 1)),
  UNIQUE("conversation_id", client_message_id)
);

INSERT INTO session_inputs_new (
  id, "conversation_id", client_message_id, requested_delivery, effective_delivery,
  status, content, attachments_json, thinking, origin_json, position,
  target_run_id, run_id, version, error, created_at_ms, updated_at_ms,
  "expected_transcript_id", context_refs_json, context_snapshots_json,
  kind, payload_json, task_run_id, interrupt_requested
)
SELECT
  id, "conversation_id", client_message_id, requested_delivery, effective_delivery,
  status, content, attachments_json, thinking, origin_json, position,
  target_run_id, run_id, version, error, created_at_ms, updated_at_ms,
  "expected_transcript_id", context_refs_json, context_snapshots_json,
  CASE
    WHEN kind = 'message'
      AND client_message_id LIKE 'browser-assistance:%'
      AND json_extract(origin_json, '$.type') = 'system'
      AND json_extract(origin_json, '$.source') = 'internal'
    THEN 'browser_resume'
    ELSE kind
  END,
  payload_json, task_run_id, interrupt_requested
FROM session_inputs;

DROP TABLE session_inputs;
ALTER TABLE session_inputs_new RENAME TO session_inputs;

CREATE INDEX idx_session_inputs_pending
  ON session_inputs("conversation_id",status,position,created_at_ms);
