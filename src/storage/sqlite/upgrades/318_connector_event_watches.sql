CREATE TABLE event_watches (
  source TEXT PRIMARY KEY,
  grant_id TEXT NOT NULL,
  cursor TEXT,
  generation INTEGER NOT NULL DEFAULT 0,
  lease_until INTEGER NOT NULL DEFAULT 0,
  due INTEGER NOT NULL DEFAULT 0,
  last_success INTEGER,
  last_event INTEGER,
  error TEXT,
  failures INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE subscription_watch_bindings (
  subscription_id TEXT PRIMARY KEY REFERENCES conversation_subscriptions(id) ON DELETE CASCADE,
  source TEXT NOT NULL REFERENCES event_watches(source),
  plan TEXT NOT NULL,
  digest TEXT NOT NULL,
  ready INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX idx_subscription_watch_source ON subscription_watch_bindings(source);
