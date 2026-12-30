-- Retire legacy `connector_catalog_entries` table; all discoverable connectors are now served from xopc Store.

DROP INDEX IF EXISTS idx_connector_catalog_provider;
DROP TABLE IF EXISTS connector_catalog_entries;
