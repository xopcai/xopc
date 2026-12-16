CREATE TABLE conversation_subscriptions (
  id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL REFERENCES sessions(conversation_id) ON DELETE CASCADE,
  transcript_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  purpose TEXT NOT NULL,
  resource TEXT NOT NULL,
  pending_action TEXT,
  requires_delivery INTEGER NOT NULL DEFAULT 0,
  mode TEXT NOT NULL CHECK(mode IN ('immediate','collect','digest','latest')),
  digest_at TEXT,
  timezone TEXT,
  notification TEXT NOT NULL CHECK(notification IN ('always','on_change','history_only')),
  state TEXT NOT NULL CHECK(state IN ('draft','active','paused','cancelled')),
  revision INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL
);
CREATE INDEX idx_subscriptions_session ON conversation_subscriptions(conversation_id, transcript_id, state);

CREATE TABLE subscription_selectors (
  subscription_id TEXT NOT NULL REFERENCES conversation_subscriptions(id) ON DELETE CASCADE,
  source TEXT NOT NULL,
  event_type TEXT NOT NULL,
  grant_id TEXT NOT NULL,
  PRIMARY KEY(subscription_id,source,event_type)
);
CREATE INDEX idx_subscription_lookup ON subscription_selectors(source,event_type,grant_id);

CREATE TABLE event_receipts (
  source TEXT NOT NULL,
  partition_id TEXT NOT NULL,
  native_id TEXT NOT NULL,
  digest TEXT NOT NULL,
  event_id TEXT NOT NULL,
  PRIMARY KEY(source,partition_id,native_id)
);
CREATE TABLE event_source_cursors (
  source TEXT PRIMARY KEY,
  cursor TEXT NOT NULL
);

CREATE TABLE subscription_batches (
  id TEXT PRIMARY KEY,
  subscription_id TEXT NOT NULL REFERENCES conversation_subscriptions(id) ON DELETE CASCADE,
  revision INTEGER NOT NULL,
  partition_id TEXT NOT NULL,
  original_batch TEXT REFERENCES subscription_batches(id) ON DELETE CASCADE,
  opened INTEGER NOT NULL,
  due INTEGER NOT NULL,
  state TEXT NOT NULL,
  attempt INTEGER NOT NULL DEFAULT 0,
  lease TEXT,
  lease_until INTEGER,
  context_version TEXT,
  error TEXT
);
CREATE INDEX idx_subscription_rechecks ON subscription_batches(original_batch);
CREATE INDEX idx_subscription_due ON subscription_batches(state,due);
CREATE INDEX idx_subscription_batch_owner ON subscription_batches(subscription_id,revision,state);

CREATE TABLE subscription_deliveries (
  batch_id TEXT NOT NULL REFERENCES subscription_batches(id) ON DELETE CASCADE,
  subscription_id TEXT NOT NULL REFERENCES conversation_subscriptions(id) ON DELETE CASCADE,
  event_id TEXT NOT NULL,
  native_order INTEGER,
  superseded_by TEXT,
  PRIMARY KEY(subscription_id,event_id)
);
CREATE INDEX idx_subscription_members ON subscription_deliveries(batch_id);
CREATE INDEX idx_subscription_event ON subscription_deliveries(event_id);
CREATE TABLE subscription_run_items (
  batch_id TEXT NOT NULL REFERENCES subscription_batches(id) ON DELETE CASCADE,
  event_id TEXT NOT NULL,
  decision TEXT NOT NULL,
  reason TEXT,
  evidence TEXT NOT NULL,
  completed INTEGER NOT NULL,
  PRIMARY KEY(batch_id,event_id)
);
CREATE TABLE subscription_publications (
  batch_id TEXT PRIMARY KEY REFERENCES subscription_batches(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  body TEXT NOT NULL,
  entry_id TEXT NOT NULL UNIQUE,
  notified INTEGER NOT NULL DEFAULT 0
);

CREATE TRIGGER subscription_scope_changed
AFTER UPDATE OF active_transcript_id, agent_id, project_id, status, hidden_from_session_list, source_channel, parent_conversation_id ON sessions
WHEN OLD.active_transcript_id <> NEW.active_transcript_id OR OLD.agent_id <> NEW.agent_id
  OR NEW.project_id IS NOT NULL OR NEW.status NOT IN ('active','pinned')
  OR NEW.hidden_from_session_list=1 OR NEW.source_channel <> 'webchat' OR NEW.parent_conversation_id IS NOT NULL
BEGIN
  UPDATE conversation_subscriptions SET state=CASE state WHEN 'draft' THEN 'cancelled' ELSE 'paused' END,
    revision=revision+1,pending_action=NULL
    WHERE conversation_id=NEW.conversation_id AND state IN ('draft','active');
END;

CREATE TRIGGER subscription_invalidate
AFTER UPDATE OF revision ON conversation_subscriptions
WHEN OLD.revision <> NEW.revision
BEGIN
  UPDATE subscription_batches SET state='cancelled',lease=NULL
    WHERE subscription_id=OLD.id AND state IN ('open','retry','running','ready','waiting_user','failed');
  UPDATE proactive_items SET state='stale'
    WHERE state='ready' AND idempotency_key IN (SELECT 'event-question:'||id FROM subscription_batches WHERE subscription_id=OLD.id);
END;

CREATE TRIGGER subscription_inbox_cleanup
BEFORE DELETE ON subscription_batches
WHEN OLD.state='inbox'
BEGIN
  UPDATE proactive_items SET state='stale' WHERE state='ready' AND idempotency_key='event-question:'||OLD.id;
END;
