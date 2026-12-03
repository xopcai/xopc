ALTER TABLE agents ADD COLUMN source_kind TEXT NOT NULL DEFAULT 'authored' CHECK (source_kind IN ('authored', 'starter', 'store'));
ALTER TABLE agents ADD COLUMN store_package_name TEXT;
ALTER TABLE agents ADD COLUMN store_version TEXT;
ALTER TABLE agents ADD COLUMN store_source_hash TEXT;
ALTER TABLE agents ADD COLUMN store_manifest_json TEXT CHECK (store_manifest_json IS NULL OR json_valid(store_manifest_json));
ALTER TABLE agents ADD COLUMN customized INTEGER NOT NULL DEFAULT 0 CHECK (customized IN (0, 1));

CREATE INDEX idx_agents_store_package ON agents(store_package_name);
