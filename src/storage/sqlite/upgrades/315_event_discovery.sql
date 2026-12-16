ALTER TABLE conversation_subscriptions ADD COLUMN discovery TEXT;
ALTER TABLE conversation_subscriptions ADD COLUMN parent_id TEXT REFERENCES conversation_subscriptions(id) ON DELETE CASCADE;
ALTER TABLE conversation_subscriptions ADD COLUMN single_event TEXT;
CREATE UNIQUE INDEX subscription_binding ON conversation_subscriptions(parent_id,resource,purpose)
 WHERE parent_id IS NOT NULL AND single_event IS NULL AND state='active';
CREATE TABLE subscription_exclusions (
 parent_id TEXT PRIMARY KEY REFERENCES conversation_subscriptions(id) ON DELETE CASCADE,
 reason TEXT NOT NULL
);
CREATE TABLE subscription_choices (
 id TEXT PRIMARY KEY, parent_id TEXT NOT NULL REFERENCES conversation_subscriptions(id) ON DELETE CASCADE,
 revision INTEGER NOT NULL, event_id TEXT NOT NULL, partition_id TEXT NOT NULL,
 received INTEGER NOT NULL, state TEXT NOT NULL DEFAULT 'pending', observed TEXT, UNIQUE(parent_id,event_id)
);
CREATE INDEX choices_pending ON subscription_choices(state,received);
CREATE TABLE resource_index_jobs (
 transcript_id TEXT PRIMARY KEY REFERENCES transcripts(transcript_id) ON DELETE CASCADE,
 cursor INTEGER NOT NULL DEFAULT -1, upper_seq INTEGER NOT NULL DEFAULT -1,
 version INTEGER NOT NULL DEFAULT 1, dirty INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE conversation_resource_refs (
 transcript_id TEXT NOT NULL REFERENCES transcripts(transcript_id) ON DELETE CASCADE,
 locator TEXT NOT NULL, evidence TEXT NOT NULL, relation TEXT NOT NULL,
 PRIMARY KEY(transcript_id,locator,evidence)
);
CREATE INDEX refs_by_resource ON conversation_resource_refs(locator,transcript_id);
CREATE TABLE event_resource_receipts (
 id TEXT PRIMARY KEY, transcript_id TEXT NOT NULL REFERENCES transcripts(transcript_id) ON DELETE CASCADE,
 resource TEXT NOT NULL, purpose TEXT NOT NULL, revision TEXT NOT NULL, relation TEXT NOT NULL,
 anchor TEXT REFERENCES transcript_entries(entry_id) ON DELETE CASCADE, created INTEGER NOT NULL
);
CREATE INDEX event_receipt_lookup ON event_resource_receipts(resource,purpose,transcript_id);
CREATE TABLE subscription_reviews (
 id TEXT PRIMARY KEY, batch_id TEXT NOT NULL UNIQUE REFERENCES subscription_batches(id) ON DELETE CASCADE,
 task_id TEXT NOT NULL UNIQUE REFERENCES tasks(task_id) ON DELETE CASCADE,
 head TEXT NOT NULL, base TEXT NOT NULL, ancestor TEXT, scope TEXT NOT NULL,
 result TEXT, completed INTEGER
);
CREATE TABLE subscription_drafts (
 batch_id TEXT PRIMARY KEY REFERENCES subscription_batches(id) ON DELETE CASCADE,
 resource TEXT NOT NULL, target TEXT NOT NULL, version TEXT NOT NULL, state TEXT NOT NULL
);
CREATE TRIGGER review_cancelled AFTER UPDATE OF state ON subscription_batches
WHEN NEW.state IN ('cancelled','stale','failed')
BEGIN
 UPDATE tasks SET phase='closed',resolution='cancelled',closed_at=unixepoch()*1000,version=version+1
   WHERE phase='backlog' AND task_id IN (SELECT task_id FROM subscription_reviews WHERE batch_id=NEW.id);
END;
CREATE TRIGGER review_retried AFTER UPDATE OF state ON subscription_batches
WHEN OLD.state='failed' AND NEW.state='retry'
BEGIN
 UPDATE tasks SET phase='backlog',resolution=NULL,closed_at=NULL,version=version+1
   WHERE resolution='cancelled' AND task_id IN (SELECT task_id FROM subscription_reviews WHERE batch_id=NEW.id);
END;
CREATE TRIGGER event_rule_invalidated AFTER UPDATE OF revision ON conversation_subscriptions
WHEN OLD.revision<>NEW.revision
BEGIN
 UPDATE subscription_batches SET state='cancelled',lease=NULL WHERE subscription_id=OLD.id AND state='waiting_task';
 UPDATE subscription_choices SET state='blocked' WHERE parent_id=OLD.id AND state='pending';
 UPDATE conversation_subscriptions SET state='cancelled',revision=revision+1
   WHERE parent_id=OLD.id AND state IN ('active','paused');
 INSERT OR IGNORE INTO subscription_exclusions SELECT OLD.parent_id,'scope_changed'
   WHERE OLD.parent_id IS NOT NULL AND OLD.single_event IS NULL;
 UPDATE subscription_drafts SET state='stale' WHERE batch_id IN (SELECT id FROM subscription_batches WHERE subscription_id=OLD.id);
END;
CREATE TRIGGER event_index_append AFTER INSERT ON transcript_entries
WHEN EXISTS(SELECT 1 FROM resource_index_jobs WHERE transcript_id=NEW.transcript_id)
BEGIN
 UPDATE resource_index_jobs SET dirty=1,cursor=min(cursor,NEW.seq-1)
   WHERE transcript_id=NEW.transcript_id;
END;
CREATE TRIGGER event_index_edit AFTER UPDATE ON transcript_entries
BEGIN
 DELETE FROM conversation_resource_refs WHERE transcript_id=OLD.transcript_id AND evidence=OLD.entry_id;
 DELETE FROM event_resource_receipts WHERE anchor=OLD.entry_id;
 UPDATE resource_index_jobs SET dirty=1,cursor=-1 WHERE transcript_id IN (NEW.transcript_id,OLD.transcript_id);
END;
CREATE TRIGGER event_index_delete AFTER DELETE ON transcript_entries
BEGIN
 DELETE FROM conversation_resource_refs WHERE transcript_id=OLD.transcript_id AND evidence=OLD.entry_id;
 UPDATE resource_index_jobs SET dirty=1,cursor=-1 WHERE transcript_id=OLD.transcript_id;
END;
CREATE TRIGGER event_index_context AFTER UPDATE OF custom_data_json ON sessions
WHEN OLD.custom_data_json IS NOT NEW.custom_data_json AND
  (CASE WHEN json_valid(OLD.custom_data_json) THEN json_extract(OLD.custom_data_json,'$.contextItems') END)
  IS NOT (CASE WHEN json_valid(NEW.custom_data_json) THEN json_extract(NEW.custom_data_json,'$.contextItems') END)
BEGIN
 DELETE FROM conversation_resource_refs WHERE transcript_id=NEW.active_transcript_id AND relation='pinned';
 UPDATE resource_index_jobs SET dirty=1 WHERE transcript_id=NEW.active_transcript_id;
END;
CREATE TRIGGER event_index_scope BEFORE DELETE ON sessions
BEGIN
 INSERT OR IGNORE INTO subscription_exclusions SELECT parent_id,'deleted' FROM conversation_subscriptions
    WHERE conversation_id=OLD.conversation_id AND parent_id IS NOT NULL AND single_event IS NULL;
 DELETE FROM resource_index_jobs WHERE transcript_id=OLD.active_transcript_id;
 DELETE FROM conversation_resource_refs WHERE transcript_id=OLD.active_transcript_id;
 DELETE FROM event_resource_receipts WHERE transcript_id=OLD.active_transcript_id;
END;

CREATE TABLE event_slack_messages (
 source TEXT NOT NULL, message_key TEXT NOT NULL,version TEXT NOT NULL,event_id TEXT NOT NULL,
 PRIMARY KEY(source,message_key)
);
