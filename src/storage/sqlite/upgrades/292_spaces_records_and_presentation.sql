CREATE TABLE local_app_records (
  extension_id TEXT NOT NULL,
  collection TEXT NOT NULL,
  record_id TEXT NOT NULL,
  data_json TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  updated_at_ms INTEGER NOT NULL,
  updated_by TEXT NOT NULL CHECK (updated_by IN ('user', 'agent', 'automation')),
  deleted_at_ms INTEGER,
  PRIMARY KEY (extension_id, collection, record_id)
);

CREATE INDEX idx_local_app_records_sync
  ON local_app_records(extension_id, collection, updated_at_ms);

CREATE TABLE local_app_record_mutations (
  extension_id TEXT NOT NULL,
  client_mutation_id TEXT NOT NULL,
  collection TEXT NOT NULL,
  record_id TEXT NOT NULL,
  applied_version INTEGER NOT NULL CHECK (applied_version >= 1),
  created_at_ms INTEGER NOT NULL,
  PRIMARY KEY (extension_id, client_mutation_id)
);

CREATE INDEX idx_local_app_record_mutations_created
  ON local_app_record_mutations(extension_id, created_at_ms);

CREATE TABLE local_app_presentation (
  extension_id TEXT PRIMARY KEY,
  desktop_pin_order INTEGER,
  mobile_pin_slot INTEGER CHECK (mobile_pin_slot IS NULL OR mobile_pin_slot IN (0, 1)),
  mobile_pin_mode TEXT NOT NULL DEFAULT 'fixed' CHECK (mobile_pin_mode IN ('fixed', 'scheduled')),
  schedule_json TEXT NOT NULL DEFAULT '[]',
  widget_projection_json TEXT,
  updated_at_ms INTEGER NOT NULL
);

CREATE TABLE space_layout_settings (
  scope TEXT PRIMARY KEY,
  replaced_mobile_tabs_json TEXT NOT NULL DEFAULT '[]',
  dynamic_slot_index INTEGER CHECK (dynamic_slot_index IS NULL OR dynamic_slot_index IN (0, 1)),
  updated_at_ms INTEGER NOT NULL
);
