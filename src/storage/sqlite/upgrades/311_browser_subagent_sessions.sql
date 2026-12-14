CREATE TABLE browser_subagent_sessions (
  resume_id TEXT PRIMARY KEY,
  parent_conversation_id TEXT,
  browser_target TEXT CHECK (browser_target IS NULL OR browser_target IN ('builtin', 'chrome')),
  workspace TEXT NOT NULL,
  browser_session_id TEXT,
  last_url TEXT,
  summary TEXT,
  transcript_json TEXT NOT NULL DEFAULT '[]',
  updated_at_ms INTEGER NOT NULL,
  expires_at_ms INTEGER NOT NULL
);

CREATE INDEX idx_browser_subagent_sessions_parent
  ON browser_subagent_sessions(parent_conversation_id, updated_at_ms DESC);

CREATE INDEX idx_browser_subagent_sessions_expires
  ON browser_subagent_sessions(expires_at_ms);
