CREATE TABLE calendar_events (
  event_id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  start_at_ms INTEGER NOT NULL,
  end_at_ms INTEGER NOT NULL,
  all_day INTEGER NOT NULL DEFAULT 0 CHECK(all_day IN (0, 1)),
  timezone TEXT NOT NULL DEFAULT 'UTC',
  status TEXT NOT NULL DEFAULT 'confirmed'
    CHECK(status IN ('confirmed', 'tentative', 'cancelled')),
  category TEXT NOT NULL DEFAULT 'work'
    CHECK(category IN ('work', 'meeting', 'focus', 'personal', 'deadline', 'other')),
  location TEXT,
  meeting_url TEXT,
  notes TEXT,
  source TEXT NOT NULL DEFAULT 'manual',
  source_url TEXT,
  external_key TEXT,
  recurrence_freq TEXT
    CHECK(recurrence_freq IS NULL OR recurrence_freq IN ('daily', 'weekdays', 'weekly', 'monthly')),
  recurrence_interval INTEGER NOT NULL DEFAULT 1 CHECK(recurrence_interval >= 1),
  recurrence_until_ms INTEGER,
  recurrence_count INTEGER CHECK(recurrence_count IS NULL OR recurrence_count >= 1),
  recurrence_exceptions_json TEXT NOT NULL DEFAULT '[]',
  created_by TEXT NOT NULL DEFAULT 'user' CHECK(created_by IN ('user', 'agent')),
  conversation_id TEXT,
  revision INTEGER NOT NULL DEFAULT 1,
  created_at_ms INTEGER NOT NULL,
  updated_at_ms INTEGER NOT NULL,
  CHECK(end_at_ms >= start_at_ms)
);

CREATE INDEX idx_calendar_events_range
  ON calendar_events(start_at_ms, end_at_ms);

CREATE INDEX idx_calendar_events_recurrence
  ON calendar_events(recurrence_freq, start_at_ms)
  WHERE recurrence_freq IS NOT NULL;

CREATE UNIQUE INDEX idx_calendar_events_source_external_key
  ON calendar_events(source, external_key)
  WHERE external_key IS NOT NULL AND external_key != '';

CREATE INDEX idx_calendar_events_updated
  ON calendar_events(updated_at_ms DESC);
