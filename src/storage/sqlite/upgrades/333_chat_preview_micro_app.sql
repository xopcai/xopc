ALTER TABLE chat_previews
  ADD COLUMN open_in_sidepane INTEGER NOT NULL DEFAULT 0 CHECK (open_in_sidepane IN (0, 1));

ALTER TABLE chat_previews
  ADD COLUMN status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'done'));

ALTER TABLE chat_previews
  ADD COLUMN state_json TEXT;

ALTER TABLE chat_previews
  ADD COLUMN finalized_summary TEXT;

ALTER TABLE chat_previews
  ADD COLUMN finalized_data_json TEXT;

ALTER TABLE chat_previews
  ADD COLUMN finalized_at INTEGER;
