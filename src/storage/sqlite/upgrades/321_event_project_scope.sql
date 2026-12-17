-- Allow project conversations to hold event subscriptions while freezing their
-- project_id at creation time and pausing/cancelling whenever project_id changes.
-- Pre-v321 subscriptions could only exist on standalone (project_id IS NULL) sessions,
-- so existing rows keep project_id = NULL.
ALTER TABLE conversation_subscriptions ADD COLUMN project_id TEXT;

DROP TRIGGER IF EXISTS subscription_scope_changed;
CREATE TRIGGER subscription_scope_changed
AFTER UPDATE OF active_transcript_id, agent_id, project_id, status, hidden_from_session_list, source_channel, parent_conversation_id ON sessions
WHEN OLD.active_transcript_id <> NEW.active_transcript_id OR OLD.agent_id <> NEW.agent_id
  OR OLD.project_id IS NOT NEW.project_id OR NEW.status NOT IN ('active','pinned')
  OR NEW.hidden_from_session_list=1 OR NEW.source_channel <> 'webchat' OR NEW.parent_conversation_id IS NOT NULL
BEGIN
  UPDATE conversation_subscriptions SET state=CASE state WHEN 'draft' THEN 'cancelled' ELSE 'paused' END,
    revision=revision+1,pending_action=NULL
    WHERE conversation_id=NEW.conversation_id AND state IN ('draft','active');
END;

-- SQLite ON DELETE SET NULL does not fire AFTER UPDATE triggers on sessions.
DROP TRIGGER IF EXISTS subscription_project_deleted;
CREATE TRIGGER subscription_project_deleted
AFTER DELETE ON projects
BEGIN
  UPDATE conversation_subscriptions SET state=CASE state WHEN 'draft' THEN 'cancelled' ELSE 'paused' END,
    revision=revision+1,pending_action=NULL
    WHERE project_id=OLD.project_id AND state IN ('draft','active');
END;
