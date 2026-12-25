-- Keep the existing fingerprint for uninterrupted grants. A reused connection id
-- must never make an old draft, in-flight read, or approval valid again.
CREATE TABLE event_connection_epochs (
  connection_id TEXT PRIMARY KEY,
  epoch TEXT NOT NULL
);
CREATE TRIGGER event_connection_revoked AFTER UPDATE ON connector_connections
WHEN OLD.status='active' AND (NEW.status!='active' OR OLD.account_id IS NOT NEW.account_id
  OR OLD.installation_id IS NOT NEW.installation_id OR OLD.provider_connection_id IS NOT NEW.provider_connection_id
  OR OLD.principal_id IS NOT NEW.principal_id
  OR json_extract(OLD.metadata_json,'$.providerPrincipalId') IS NOT json_extract(NEW.metadata_json,'$.providerPrincipalId')
  OR json_extract(OLD.metadata_json,'$.authConfigId') IS NOT json_extract(NEW.metadata_json,'$.authConfigId'))
BEGIN
  INSERT INTO event_connection_epochs VALUES(OLD.id,hex(randomblob(16)))
    ON CONFLICT(connection_id) DO UPDATE SET epoch=excluded.epoch;
END;
CREATE TRIGGER event_connection_removed AFTER DELETE ON connector_connections
BEGIN
  INSERT INTO event_connection_epochs VALUES(OLD.id,hex(randomblob(16)))
    ON CONFLICT(connection_id) DO UPDATE SET epoch=excluded.epoch;
END;
CREATE TRIGGER event_account_revoked AFTER UPDATE ON connector_accounts
WHEN OLD.current_connection_id IS NOT NULL AND (OLD.current_connection_id IS NOT NEW.current_connection_id
  OR OLD.backend_id IS NOT NEW.backend_id OR OLD.identity_key IS NOT NEW.identity_key
  OR (OLD.enabled=1 AND NEW.enabled=0))
BEGIN
  INSERT INTO event_connection_epochs VALUES(OLD.current_connection_id,hex(randomblob(16)))
    ON CONFLICT(connection_id) DO UPDATE SET epoch=excluded.epoch;
END;
CREATE TRIGGER event_installation_disabled AFTER UPDATE OF enabled ON connector_installations
WHEN OLD.enabled=1 AND NEW.enabled=0
BEGIN
  INSERT INTO event_connection_epochs SELECT id,hex(randomblob(16)) FROM connector_connections WHERE installation_id=OLD.id
    ON CONFLICT(connection_id) DO UPDATE SET epoch=excluded.epoch;
END;
ALTER TABLE subscription_watch_bindings ADD COLUMN started_at INTEGER;

CREATE TABLE subscription_restore_baselines (
  subscription_id TEXT NOT NULL REFERENCES conversation_subscriptions(id) ON DELETE CASCADE,
  source TEXT NOT NULL,
  revision INTEGER NOT NULL,
  PRIMARY KEY(subscription_id, source)
);
