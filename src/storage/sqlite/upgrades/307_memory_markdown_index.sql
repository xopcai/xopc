-- v307: Memory 2.0 Markdown-first shadow index, revisions, and recall stats.

CREATE TABLE memory_docs (
  doc_id TEXT PRIMARY KEY,
  rel_path TEXT NOT NULL UNIQUE,
  kind TEXT NOT NULL CHECK (kind IN ('profile', 'project', 'topic', 'agent', 'journal', 'archive')),
  title TEXT NOT NULL,
  scope_type TEXT NOT NULL CHECK (scope_type IN ('global', 'project', 'agent')),
  scope_id TEXT NOT NULL DEFAULT '',
  project_id TEXT,
  summary TEXT NOT NULL DEFAULT '',
  content_hash TEXT NOT NULL,
  line_count INTEGER NOT NULL DEFAULT 0,
  char_count INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL,
  indexed_at INTEGER NOT NULL
);

CREATE INDEX idx_memory_docs_kind_updated
  ON memory_docs(kind, updated_at DESC);

CREATE INDEX idx_memory_docs_scope
  ON memory_docs(scope_type, scope_id);

CREATE INDEX idx_memory_docs_project
  ON memory_docs(project_id)
  WHERE project_id IS NOT NULL;

CREATE TABLE memory_entries (
  entry_key TEXT PRIMARY KEY,
  doc_id TEXT NOT NULL REFERENCES memory_docs(doc_id) ON DELETE CASCADE,
  section_title TEXT NOT NULL,
  line_start INTEGER NOT NULL,
  line_end INTEGER NOT NULL,
  entry_date TEXT,
  pinned INTEGER NOT NULL DEFAULT 0 CHECK (pinned IN (0, 1)),
  is_hard_rule INTEGER NOT NULL DEFAULT 0 CHECK (is_hard_rule IN (0, 1)),
  checked INTEGER CHECK (checked IS NULL OR checked IN (0, 1)),
  origin TEXT NOT NULL DEFAULT 'explicit'
    CHECK (origin IN ('explicit', 'learned', 'verified', 'manual', 'migrated')),
  source_ref TEXT,
  raw_text TEXT NOT NULL,
  clean_text TEXT NOT NULL,
  normalized_hash TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX idx_memory_entries_doc
  ON memory_entries(doc_id, line_start ASC);

CREATE INDEX idx_memory_entries_date
  ON memory_entries(entry_date DESC)
  WHERE entry_date IS NOT NULL;

CREATE VIRTUAL TABLE memory_entries_fts USING fts5(
  search_text,
  entry_key UNINDEXED,
  doc_id UNINDEXED,
  tokenize='unicode61'
);

CREATE TABLE memory_revisions (
  revision_id TEXT PRIMARY KEY,
  batch_id TEXT NOT NULL,
  doc_id TEXT NOT NULL,
  rel_path TEXT NOT NULL,
  doc_title TEXT NOT NULL,
  actor TEXT NOT NULL
    CHECK (actor IN ('user', 'agent_tool', 'background_learn', 'dreaming', 'external_edit', 'migration')),
  action TEXT NOT NULL
    CHECK (action IN ('create', 'update', 'delete', 'consolidate', 'revert', 'migrate')),
  summary TEXT NOT NULL,
  diff_unified TEXT NOT NULL,
  before_content TEXT,
  after_content TEXT,
  created_at INTEGER NOT NULL,
  reverted_at INTEGER
);

CREATE INDEX idx_memory_revisions_created
  ON memory_revisions(created_at DESC, revision_id DESC);

CREATE INDEX idx_memory_revisions_batch
  ON memory_revisions(batch_id, created_at DESC);

CREATE INDEX idx_memory_revisions_doc
  ON memory_revisions(doc_id, created_at DESC);

CREATE TABLE memory_recall_stats (
  entry_key TEXT PRIMARY KEY,
  doc_id TEXT NOT NULL REFERENCES memory_docs(doc_id) ON DELETE CASCADE,
  recall_count INTEGER NOT NULL DEFAULT 0,
  last_recalled_at INTEGER,
  helpful_count INTEGER NOT NULL DEFAULT 0,
  irrelevant_count INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);

CREATE INDEX idx_memory_recall_stats_doc
  ON memory_recall_stats(doc_id);

CREATE TABLE memory_store_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
