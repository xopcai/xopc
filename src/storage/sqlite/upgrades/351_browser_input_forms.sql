-- Durable state for `browser_request_input` secure forms (zero plaintext secrets stored in SQLite).

CREATE TABLE IF NOT EXISTS browser_input_forms (
  form_id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL,
  transcript_id TEXT NOT NULL,
  origin_run_id TEXT NOT NULL,
  tool_call_id TEXT NOT NULL,
  browser_session_id TEXT NOT NULL,
  site_origin TEXT NOT NULL,
  site_host TEXT NOT NULL,
  title TEXT NOT NULL,
  message TEXT,
  category TEXT NOT NULL CHECK (category IN ('credential', 'personal_info')),
  mode TEXT NOT NULL CHECK (mode IN ('form', 'selection')),
  save_offered INTEGER NOT NULL DEFAULT 0 CHECK (save_offered IN (0, 1)),
  fields_json TEXT NOT NULL,
  prefer_owner TEXT,
  for_someone_else INTEGER NOT NULL DEFAULT 0 CHECK (for_someone_else IN (0, 1)),
  status TEXT NOT NULL CHECK (status IN ('init', 'submitting', 'filled', 'invalid', 'expired')),
  outcome TEXT CHECK (outcome IS NULL OR outcome IN ('submitted', 'not_filled', 'stale', 'cancelled')),
  picked_summary_json TEXT,
  idempotency_key TEXT,
  revision INTEGER NOT NULL DEFAULT 1,
  expires_at_ms INTEGER NOT NULL,
  created_at_ms INTEGER NOT NULL,
  updated_at_ms INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_browser_input_forms_conv_created
  ON browser_input_forms(conversation_id, created_at_ms DESC);

CREATE INDEX IF NOT EXISTS idx_browser_input_forms_conv_status
  ON browser_input_forms(conversation_id, status);

CREATE INDEX IF NOT EXISTS idx_browser_input_forms_run
  ON browser_input_forms(origin_run_id, status);
