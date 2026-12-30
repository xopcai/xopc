-- Retire built-in local `calendar_events` table and its global search triggers.
-- Calendar access is delegated to connected external calendars and native device calendar tools.

DROP TRIGGER IF EXISTS global_search_calendar_ai;
DROP TRIGGER IF EXISTS global_search_calendar_au;
DROP TRIGGER IF EXISTS global_search_calendar_ad;

DELETE FROM global_search_docs WHERE kind = 'calendar_event';

DROP INDEX IF EXISTS idx_calendar_events_range;
DROP INDEX IF EXISTS idx_calendar_events_recurrence;
DROP INDEX IF EXISTS idx_calendar_events_source_external_key;
DROP INDEX IF EXISTS idx_calendar_events_updated;
DROP TABLE IF EXISTS calendar_events;
