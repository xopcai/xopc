ALTER TABLE local_apps ADD COLUMN source_kind TEXT NOT NULL DEFAULT 'authored' CHECK (source_kind IN ('authored', 'store'));
ALTER TABLE local_apps ADD COLUMN store_package_name TEXT;
ALTER TABLE local_apps ADD COLUMN store_version TEXT;
ALTER TABLE local_apps ADD COLUMN store_source_hash TEXT;
ALTER TABLE local_apps ADD COLUMN customized INTEGER NOT NULL DEFAULT 0 CHECK (customized IN (0, 1));

CREATE INDEX idx_local_apps_store_package ON local_apps(store_package_name);
