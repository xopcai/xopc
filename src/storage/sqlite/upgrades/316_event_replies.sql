-- Retain dispatch evidence even when a subscription or its transient task is removed.
CREATE TABLE event_reply_approvals (
 send_key TEXT PRIMARY KEY,
 batch_id TEXT NOT NULL,
 conversation_id TEXT NOT NULL,
 transcript_id TEXT NOT NULL,
 resource TEXT NOT NULL,
 target_key TEXT NOT NULL,
 approval_json TEXT NOT NULL,
 digest TEXT NOT NULL,
 expires_at INTEGER NOT NULL,
 state TEXT NOT NULL CHECK(state IN ('prepared','void','sending','unknown','sent')),
 outbox_id TEXT UNIQUE,
 started_at INTEGER,
 checked_at INTEGER,
 receipt_json TEXT,
 manual_note TEXT
);
CREATE UNIQUE INDEX event_reply_once ON event_reply_approvals(target_key)
 WHERE state IN ('sending','unknown','sent');
CREATE UNIQUE INDEX event_reply_draft ON event_reply_approvals(batch_id) WHERE state='prepared';
CREATE INDEX event_reply_owner ON event_reply_approvals(conversation_id,transcript_id,state);
CREATE INDEX event_reply_pending ON event_reply_approvals(state,started_at);
CREATE TRIGGER event_reply_invalidate AFTER UPDATE OF state ON subscription_drafts WHEN NEW.state<>'active'
BEGIN
 UPDATE event_reply_approvals SET state='void' WHERE batch_id=NEW.batch_id AND state='prepared';
END;
CREATE TRIGGER event_reply_remove BEFORE DELETE ON subscription_drafts
BEGIN
 UPDATE event_reply_approvals SET state='void' WHERE batch_id=OLD.batch_id AND state='prepared';
END;
CREATE TRIGGER event_reply_edit AFTER UPDATE OF body ON subscription_publications
BEGIN
 UPDATE event_reply_approvals SET state='void' WHERE batch_id=OLD.batch_id AND state='prepared';
END;
