ALTER TABLE conversation_read_cursors
  ADD COLUMN manual_unread INTEGER NOT NULL DEFAULT 0 CHECK (manual_unread IN (0, 1));
