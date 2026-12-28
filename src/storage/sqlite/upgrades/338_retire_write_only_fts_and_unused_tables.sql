-- Retire write-only FTS5 tables (`projects_fts`, `user_assertions_fts`) and orphaned `image_generation_daily_usage` table.
-- Project search is served by `global_search_fts` / `global_search_trigram`; `user_assertions_fts` had zero readers.

DROP TABLE IF EXISTS projects_fts;
DROP TABLE IF EXISTS user_assertions_fts;
DROP TABLE IF EXISTS image_generation_daily_usage;
