CREATE TABLE IF NOT EXISTS conversation_ui_surfaces (
  surface_id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL REFERENCES sessions(conversation_id) ON DELETE CASCADE,
  transcript_id TEXT NOT NULL,
  message_id TEXT,
  kind TEXT NOT NULL CHECK(kind IN ('a2ui_surface', 'mcp_app')),
  protocol_version TEXT NOT NULL,
  catalog_or_server TEXT NOT NULL,
  title TEXT NOT NULL,
  preferred_display_mode TEXT NOT NULL DEFAULT 'inline'
    CHECK(preferred_display_mode IN ('inline', 'sidepane', 'modal')),
  status TEXT NOT NULL DEFAULT 'active'
    CHECK(status IN ('active', 'submitted', 'closed')),
  spec_json TEXT NOT NULL,
  data_patches_json TEXT NOT NULL DEFAULT '[]',
  ui_meta_json TEXT,
  action_bindings_json TEXT NOT NULL DEFAULT '{}',
  fallback_markdown TEXT NOT NULL,
  revision INTEGER NOT NULL DEFAULT 1 CHECK(revision >= 1),
  created_at_ms INTEGER NOT NULL,
  updated_at_ms INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_ui_surfaces_conv_transcript
  ON conversation_ui_surfaces(conversation_id, transcript_id, created_at_ms ASC);

CREATE INDEX IF NOT EXISTS idx_ui_surfaces_conversation_updated
  ON conversation_ui_surfaces(conversation_id, updated_at_ms DESC);

CREATE TABLE IF NOT EXISTS conversation_hidden_contexts (
  id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL REFERENCES sessions(conversation_id) ON DELETE CASCADE,
  transcript_id TEXT NOT NULL,
  source_surface_id TEXT REFERENCES conversation_ui_surfaces(surface_id) ON DELETE SET NULL,
  source_kind TEXT NOT NULL
    CHECK(source_kind IN ('a2ui_action', 'mcp_app_context', 'clarification')),
  summary_text TEXT NOT NULL,
  payload_json TEXT,
  consumed_by_run_id TEXT,
  created_at_ms INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_hidden_contexts_pending
  ON conversation_hidden_contexts(conversation_id, transcript_id, created_at_ms ASC)
  WHERE consumed_by_run_id IS NULL;

CREATE INDEX IF NOT EXISTS idx_hidden_contexts_conv_transcript
  ON conversation_hidden_contexts(conversation_id, transcript_id, created_at_ms ASC);
