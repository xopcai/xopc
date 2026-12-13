-- v308: Living Spaces extensions (feeds, recipes, decision packs, shares, record inbox & provenance).

ALTER TABLE local_app_records
  ADD COLUMN review_state TEXT NOT NULL DEFAULT 'accepted'
    CHECK (review_state IN ('accepted', 'pending', 'dismissed'));
ALTER TABLE local_app_records
  ADD COLUMN source_origin_json TEXT;
ALTER TABLE local_app_records
  ADD COLUMN feed_dedupe_key TEXT;

CREATE INDEX idx_local_app_records_review
  ON local_app_records(extension_id, collection, review_state, updated_at_ms);

CREATE UNIQUE INDEX idx_local_app_records_feed_dedupe
  ON local_app_records(extension_id, collection, feed_dedupe_key)
  WHERE feed_dedupe_key IS NOT NULL;

CREATE TABLE local_app_feeds (
  id TEXT PRIMARY KEY,
  app_id TEXT NOT NULL REFERENCES local_apps(app_id) ON DELETE CASCADE,
  extension_id TEXT NOT NULL,
  feed_id TEXT NOT NULL,
  title TEXT NOT NULL,
  source_kind TEXT NOT NULL CHECK (source_kind IN ('connector_ingestion', 'web_watch', 'local_signal', 'quick_capture')),
  target_collection TEXT NOT NULL,
  config_json TEXT NOT NULL DEFAULT '{}',
  connector_account_id TEXT,
  web_watch_id TEXT,
  proactive_subscription_id TEXT,
  enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0, 1)),
  auto_accept INTEGER NOT NULL DEFAULT 0 CHECK (auto_accept IN (0, 1)),
  grant_revision TEXT,
  cursor_json TEXT,
  last_synced_at_ms INTEGER,
  last_status TEXT NOT NULL DEFAULT 'idle' CHECK (last_status IN ('idle', 'ok', 'error', 'paused')),
  last_error TEXT,
  items_ingested_today INTEGER NOT NULL DEFAULT 0,
  day_bucket TEXT,
  created_at_ms INTEGER NOT NULL,
  updated_at_ms INTEGER NOT NULL,
  UNIQUE (extension_id, feed_id)
);

CREATE INDEX idx_local_app_feeds_app
  ON local_app_feeds(app_id, enabled);

CREATE TABLE local_app_recipes (
  id TEXT PRIMARY KEY,
  app_id TEXT NOT NULL REFERENCES local_apps(app_id) ON DELETE CASCADE,
  extension_id TEXT NOT NULL,
  recipe_id TEXT NOT NULL,
  title TEXT NOT NULL,
  recipe_kind TEXT NOT NULL CHECK (recipe_kind IN (
    'web_research_sync',
    'records_analysis',
    'decision_pack_draft',
    'media_briefing',
    'browser_read_recipe'
  )),
  config_json TEXT NOT NULL DEFAULT '{}',
  enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0, 1)),
  grant_revision TEXT,
  max_cost_micro_usd INTEGER NOT NULL DEFAULT 200000 CHECK (max_cost_micro_usd > 0),
  expires_at_ms INTEGER,
  created_at_ms INTEGER NOT NULL,
  updated_at_ms INTEGER NOT NULL,
  UNIQUE (extension_id, recipe_id)
);

CREATE INDEX idx_local_app_recipes_app
  ON local_app_recipes(app_id, enabled);

CREATE TABLE local_app_recipe_runs (
  run_id TEXT PRIMARY KEY,
  app_id TEXT NOT NULL REFERENCES local_apps(app_id) ON DELETE CASCADE,
  extension_id TEXT NOT NULL,
  recipe_id TEXT NOT NULL,
  trigger_kind TEXT NOT NULL CHECK (trigger_kind IN ('manual', 'schedule', 'feed_threshold', 'agent')),
  status TEXT NOT NULL CHECK (status IN ('queued', 'running', 'succeeded', 'failed', 'cancelled')),
  input_json TEXT NOT NULL DEFAULT '{}',
  summary TEXT,
  affected_records_count INTEGER NOT NULL DEFAULT 0,
  decision_pack_id TEXT,
  reserved_micro_usd INTEGER NOT NULL DEFAULT 0,
  error_code TEXT,
  started_at_ms INTEGER NOT NULL,
  finished_at_ms INTEGER
);

CREATE INDEX idx_local_app_recipe_runs_ext
  ON local_app_recipe_runs(extension_id, started_at_ms DESC);

CREATE TABLE local_app_decision_packs (
  id TEXT PRIMARY KEY,
  app_id TEXT NOT NULL REFERENCES local_apps(app_id) ON DELETE CASCADE,
  extension_id TEXT NOT NULL,
  recipe_run_id TEXT REFERENCES local_app_recipe_runs(run_id) ON DELETE SET NULL,
  title TEXT NOT NULL,
  summary TEXT NOT NULL,
  evidence_json TEXT NOT NULL DEFAULT '[]',
  proposed_actions_json TEXT NOT NULL DEFAULT '[]',
  digest TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'executed', 'partial', 'expired')),
  resource_request_ids_json TEXT NOT NULL DEFAULT '[]',
  reviewer_principal_id TEXT,
  expires_at_ms INTEGER NOT NULL,
  created_at_ms INTEGER NOT NULL,
  resolved_at_ms INTEGER
);

CREATE INDEX idx_local_app_decision_packs_ext
  ON local_app_decision_packs(extension_id, status, created_at_ms DESC);

CREATE TABLE local_app_shares (
  id TEXT PRIMARY KEY,
  app_id TEXT NOT NULL REFERENCES local_apps(app_id) ON DELETE CASCADE,
  extension_id TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  mode TEXT NOT NULL CHECK (mode IN ('readonly_live', 'scoped_contribute')),
  title TEXT NOT NULL,
  allowed_collections_json TEXT NOT NULL DEFAULT '[]',
  field_redactions_json TEXT NOT NULL DEFAULT '{}',
  contribute_mode TEXT NOT NULL DEFAULT 'pending' CHECK (contribute_mode IN ('pending', 'direct')),
  expires_at_ms INTEGER,
  revoked_at_ms INTEGER,
  created_at_ms INTEGER NOT NULL,
  updated_at_ms INTEGER NOT NULL
);

CREATE INDEX idx_local_app_shares_app
  ON local_app_shares(app_id, revoked_at_ms);
