-- Retire unused tables that have no remaining runtime readers or writers.
-- Child tables are dropped before parent tables to satisfy foreign keys.

DROP TABLE IF EXISTS local_app_decision_packs;
DROP TABLE IF EXISTS local_app_recipe_runs;
DROP TABLE IF EXISTS local_app_recipes;
DROP TABLE IF EXISTS local_app_feeds;
DROP TABLE IF EXISTS rsi_skill_invocations;
DROP TABLE IF EXISTS rsi_capability_telemetry;
DROP TABLE IF EXISTS rsi_capability_candidates;
DROP TABLE IF EXISTS memory_source_learning_jobs;
