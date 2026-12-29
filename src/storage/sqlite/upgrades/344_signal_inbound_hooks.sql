-- Signal Feeds: Inbound push hooks, delivery idempotency ledger, and canonical entity watermarks.
CREATE TABLE IF NOT EXISTS signal_inbound_hooks (
  hook_id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  name TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  provider_preset TEXT NOT NULL DEFAULT 'generic',
  auth_mode TEXT NOT NULL DEFAULT 'bearer_secret',
  secret_value TEXT NOT NULL,
  secret_hint TEXT NOT NULL,
  previous_secret_value TEXT,
  previous_secret_expires_at INTEGER,
  project_id TEXT,
  default_route TEXT NOT NULL DEFAULT 'triage',
  fold_window_ms INTEGER NOT NULL DEFAULT 180000,
  rate_limit_per_min INTEGER NOT NULL DEFAULT 60,
  allowed_event_types_json TEXT,
  last_received_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_signal_inbound_hooks_owner
  ON signal_inbound_hooks(owner_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS signal_hook_deliveries (
  hook_id TEXT NOT NULL,
  delivery_id TEXT NOT NULL,
  payload_hash TEXT NOT NULL,
  status TEXT NOT NULL,
  signal_id TEXT,
  error TEXT,
  received_at INTEGER NOT NULL,
  completed_at INTEGER,
  PRIMARY KEY (hook_id, delivery_id),
  FOREIGN KEY (hook_id) REFERENCES signal_inbound_hooks(hook_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_signal_hook_deliveries_received
  ON signal_hook_deliveries(hook_id, received_at DESC);

CREATE TABLE IF NOT EXISTS signal_entity_watermarks (
  owner_id TEXT NOT NULL,
  entity_key TEXT NOT NULL,
  last_channel TEXT NOT NULL,
  last_content_hash TEXT NOT NULL,
  last_event_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (owner_id, entity_key)
);

CREATE INDEX IF NOT EXISTS idx_signal_entity_watermarks_updated
  ON signal_entity_watermarks(owner_id, updated_at DESC);
