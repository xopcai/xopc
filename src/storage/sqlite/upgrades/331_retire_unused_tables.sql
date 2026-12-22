-- Retire unused tables that have no remaining runtime or test readers/writers.
-- Child tables are dropped before parent tables to satisfy foreign keys.

DROP TABLE IF EXISTS user_person_handles;
DROP TABLE IF EXISTS user_person_source_stats;
DROP TABLE IF EXISTS user_people;
DROP TABLE IF EXISTS user_people_index_state;
DROP TABLE IF EXISTS session_task_plans;
DROP TABLE IF EXISTS understanding_refresh_batches;
DROP TABLE IF EXISTS voice_opening_greetings;
