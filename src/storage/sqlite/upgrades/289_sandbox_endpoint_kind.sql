CREATE TABLE endpoint_principals_next (
  id           TEXT PRIMARY KEY,
  kind         TEXT NOT NULL CHECK(kind IN ('sandbox', 'web', 'desktop', 'mobile', 'browser', 'bridge')),
  display_name TEXT NOT NULL,
  platform     TEXT NOT NULL,
  public_key   TEXT NOT NULL,
  created_at   INTEGER NOT NULL,
  last_seen_at INTEGER,
  revoked_at   INTEGER
);

INSERT INTO endpoint_principals_next SELECT * FROM endpoint_principals;
DROP TABLE endpoint_principals;
ALTER TABLE endpoint_principals_next RENAME TO endpoint_principals;

CREATE INDEX idx_endpoint_principals_active
  ON endpoint_principals(kind, last_seen_at DESC)
  WHERE revoked_at IS NULL;
