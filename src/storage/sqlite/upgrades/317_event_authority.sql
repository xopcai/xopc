CREATE INDEX idx_event_choices_fact ON subscription_choices(event_id);
ALTER TABLE event_receipts RENAME TO legacy_event_receipts;
CREATE TABLE event_receipts (
  source TEXT NOT NULL,
  grant_id TEXT NOT NULL,
  partition_id TEXT NOT NULL,
  native_id TEXT NOT NULL,
  digest TEXT NOT NULL,
  event_id TEXT NOT NULL,
  PRIMARY KEY(source,grant_id,partition_id,native_id)
);
INSERT INTO event_receipts
 SELECT r.source,coalesce((
   SELECT x.grant_id FROM subscription_selectors x
   WHERE x.source=r.source AND x.subscription_id IN (
     SELECT subscription_id FROM subscription_deliveries WHERE event_id=r.event_id
     UNION ALL SELECT parent_id FROM subscription_choices WHERE event_id=r.event_id
   ) LIMIT 1
 ),''),r.partition_id,r.native_id,r.digest,r.event_id FROM legacy_event_receipts r;
DROP TABLE legacy_event_receipts;
CREATE INDEX idx_event_receipts_fact ON event_receipts(event_id);

-- Private receipt projection already completed at admission.
UPDATE automation_events SET projection_status='projected',projected_at_ms=ingested_at_ms,
 projection_owner=NULL,projection_lease_until_ms=NULL,projection_error=NULL
 WHERE event_id IN (SELECT event_id FROM event_receipts) AND projection_status!='projected';

-- Preserve the Slack edit watermark under the same recovered authority.
UPDATE event_slack_messages AS m SET message_key='[' || json_quote(r.grant_id) || ',' || substr(m.message_key,2)
 FROM event_receipts AS r WHERE r.source=m.source AND r.event_id=m.event_id AND r.grant_id!=''
 AND CASE WHEN json_valid(m.message_key) THEN json_array_length(m.message_key)=4 ELSE 0 END;

UPDATE conversation_subscriptions SET state=CASE WHEN state='draft' THEN 'cancelled' ELSE 'paused' END,
 revision=revision+1,pending_action=NULL WHERE state IN ('draft','active')
 AND conversation_id IN (SELECT conversation_id FROM session_config WHERE user_context_mode='temporary');

CREATE TRIGGER event_temporary_insert AFTER INSERT ON session_config
WHEN NEW.user_context_mode='temporary'
BEGIN
 UPDATE conversation_subscriptions SET state=CASE WHEN state='draft' THEN 'cancelled' ELSE 'paused' END,
 revision=revision+1,pending_action=NULL WHERE state IN ('draft','active') AND conversation_id=NEW.conversation_id;
END;
CREATE TRIGGER event_temporary_update AFTER UPDATE OF user_context_mode ON session_config
WHEN NEW.user_context_mode='temporary' AND OLD.user_context_mode IS NOT NEW.user_context_mode
BEGIN
 UPDATE conversation_subscriptions SET state=CASE WHEN state='draft' THEN 'cancelled' ELSE 'paused' END,
 revision=revision+1,pending_action=NULL WHERE state IN ('draft','active') AND conversation_id=NEW.conversation_id;
END;

-- The last entry ID alone cannot detect in-place edits, compaction or removed history.
CREATE TRIGGER event_history_edited AFTER UPDATE OF payload_json,role,seq ON transcript_entries
WHEN NEW.payload_json IS NOT OLD.payload_json OR NEW.role IS NOT OLD.role OR NEW.seq IS NOT OLD.seq
BEGIN
 UPDATE subscription_batches SET context_version=NULL
 WHERE state IN ('running','ready') AND subscription_id IN
 (SELECT id FROM conversation_subscriptions WHERE transcript_id=OLD.transcript_id);
END;
CREATE TRIGGER event_history_removed AFTER DELETE ON transcript_entries
BEGIN
 UPDATE subscription_batches SET context_version=NULL
 WHERE state IN ('running','ready') AND subscription_id IN
 (SELECT id FROM conversation_subscriptions WHERE transcript_id=OLD.transcript_id);
END;

CREATE INDEX idx_event_rules_transcript ON conversation_subscriptions(transcript_id,state);
