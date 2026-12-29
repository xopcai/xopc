-- Retire write-only FTS5 table `knowledge_chunks_fts` and its sync triggers.
-- `knowledge_chunks_fts` has zero readers across the codebase; source rows stay intact in `knowledge_source_chunks`.

DROP TRIGGER IF EXISTS knowledge_chunk_insert;
DROP TRIGGER IF EXISTS knowledge_chunk_delete;
DROP TABLE IF EXISTS knowledge_chunks_fts;
