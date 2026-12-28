-- Retire legacy SQLite assertion and knowledge-item tables after unifying runtime memory onto `memory-store`
-- (`memory_docs` / `memory_entries`) and structured profile storage (`user_profile_fields`).

DROP TRIGGER IF EXISTS assertion_evidence_snapshot_insert;
DROP TRIGGER IF EXISTS assertion_evidence_snapshot_update;
DROP TRIGGER IF EXISTS knowledge_search_insert;
DROP TRIGGER IF EXISTS knowledge_search_update;
DROP TRIGGER IF EXISTS knowledge_search_delete;

DROP TABLE IF EXISTS knowledge_search_fts;

DROP TABLE IF EXISTS user_assertion_edges;
DROP TABLE IF EXISTS user_assertion_status_events;
DROP TABLE IF EXISTS user_assertion_evidence;
DROP TABLE IF EXISTS user_assertions;
DROP TABLE IF EXISTS user_assertion_slots;

DROP TABLE IF EXISTS knowledge_evidence_links;
DROP TABLE IF EXISTS knowledge_revisions;
DROP TABLE IF EXISTS knowledge_item_status_events;
DROP TABLE IF EXISTS knowledge_items;
