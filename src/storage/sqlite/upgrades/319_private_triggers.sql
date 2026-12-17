DROP INDEX idx_subscription_watch_source;
ALTER TABLE subscription_watch_bindings RENAME TO watch_bindings_v318;
CREATE TABLE subscription_watch_bindings (
  subscription_id TEXT NOT NULL REFERENCES conversation_subscriptions(id) ON DELETE CASCADE,
  source TEXT NOT NULL REFERENCES event_watches(source),
  plan TEXT NOT NULL,
  digest TEXT NOT NULL,
  ready INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY(subscription_id, source)
);
CREATE INDEX idx_subscription_watch_source ON subscription_watch_bindings(source);
INSERT INTO subscription_watch_bindings SELECT * FROM watch_bindings_v318;
DROP TABLE watch_bindings_v318;
ALTER TABLE event_watches ADD COLUMN wake INTEGER NOT NULL DEFAULT 0;
CREATE TABLE event_trigger_retired (
  trigger_id TEXT PRIMARY KEY,
  until_ms INTEGER NOT NULL
);
CREATE TABLE event_trigger_leases (
  source TEXT PRIMARY KEY,
  watch_key TEXT NOT NULL UNIQUE,
  account TEXT NOT NULL,
  channel TEXT NOT NULL,
  trigger_id TEXT,
  expires INTEGER NOT NULL DEFAULT 0,
  cursor INTEGER NOT NULL DEFAULT 0,
  due INTEGER NOT NULL DEFAULT 0,
  state TEXT NOT NULL DEFAULT 'pending',
  gap INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE subscription_origins (
  id TEXT PRIMARY KEY REFERENCES conversation_subscriptions(id) ON DELETE CASCADE,
  origin TEXT NOT NULL REFERENCES conversation_subscriptions(id) ON DELETE CASCADE,
  resource TEXT NOT NULL,
  expires INTEGER NOT NULL,
  UNIQUE(origin,resource)
);
CREATE TABLE subscription_match_candidates (
  origin TEXT NOT NULL REFERENCES conversation_subscriptions(id) ON DELETE CASCADE,
  revision INTEGER NOT NULL,
  event_id TEXT NOT NULL,
  url TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'pending',
  due INTEGER NOT NULL DEFAULT 0,
  attempts INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY(origin,revision,event_id,url)
);
CREATE INDEX idx_match_pending ON subscription_match_candidates(state,due);
CREATE TABLE subscription_migrations (
  draft TEXT PRIMARY KEY REFERENCES conversation_subscriptions(id) ON DELETE CASCADE,
  previous TEXT NOT NULL REFERENCES conversation_subscriptions(id) ON DELETE CASCADE,
  revision INTEGER NOT NULL,
  phase TEXT NOT NULL DEFAULT 'preview'
);
CREATE UNIQUE INDEX idx_subscription_migrated ON subscription_migrations(previous) WHERE phase='switched';
CREATE TRIGGER subscription_scope_revision AFTER UPDATE OF revision ON conversation_subscriptions
WHEN NEW.revision<>OLD.revision
BEGIN
  UPDATE subscription_match_candidates SET state='blocked' WHERE origin=OLD.id AND state='pending';
  UPDATE conversation_subscriptions SET state='cancelled',revision=revision+1 WHERE id IN
    (SELECT id FROM subscription_origins WHERE origin=OLD.id) AND state IN ('active','paused');
END;
