-- v330: Unified low-latency global search indexes (CJK bigram + English prefix + trigram)

CREATE TABLE global_search_docs (
  doc_id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL CHECK (kind IN ('session', 'project', 'task', 'note', 'calendar_event', 'automation', 'local_app', 'agent')),
  entity_id TEXT NOT NULL,
  title TEXT NOT NULL DEFAULT '',
  content TEXT NOT NULL DEFAULT '',
  search_title TEXT NOT NULL DEFAULT '',
  search_content TEXT NOT NULL DEFAULT '',
  UNIQUE(kind, entity_id)
);

CREATE VIRTUAL TABLE global_search_fts USING fts5(
  search_title,
  search_content,
  content='global_search_docs',
  content_rowid='doc_id',
  tokenize='unicode61'
);

CREATE VIRTUAL TABLE global_search_trigram USING fts5(
  title,
  content,
  content='global_search_docs',
  content_rowid='doc_id',
  tokenize='trigram'
);

CREATE TRIGGER global_search_docs_ai AFTER INSERT ON global_search_docs BEGIN
  INSERT INTO global_search_fts(rowid, search_title, search_content)
    VALUES (NEW.doc_id, NEW.search_title, NEW.search_content);
  INSERT INTO global_search_trigram(rowid, title, content)
    VALUES (NEW.doc_id, NEW.title, NEW.content);
END;

CREATE TRIGGER global_search_docs_ad AFTER DELETE ON global_search_docs BEGIN
  INSERT INTO global_search_fts(global_search_fts, rowid, search_title, search_content)
    VALUES ('delete', OLD.doc_id, OLD.search_title, OLD.search_content);
  INSERT INTO global_search_trigram(global_search_trigram, rowid, title, content)
    VALUES ('delete', OLD.doc_id, OLD.title, OLD.content);
END;

CREATE TRIGGER global_search_docs_au AFTER UPDATE ON global_search_docs BEGIN
  INSERT INTO global_search_fts(global_search_fts, rowid, search_title, search_content)
    VALUES ('delete', OLD.doc_id, OLD.search_title, OLD.search_content);
  INSERT INTO global_search_fts(rowid, search_title, search_content)
    VALUES (NEW.doc_id, NEW.search_title, NEW.search_content);
  INSERT INTO global_search_trigram(global_search_trigram, rowid, title, content)
    VALUES ('delete', OLD.doc_id, OLD.title, OLD.content);
  INSERT INTO global_search_trigram(rowid, title, content)
    VALUES (NEW.doc_id, NEW.title, NEW.content);
END;

CREATE VIRTUAL TABLE transcript_search_fts USING fts5(
  search_text,
  conversation_id UNINDEXED,
  transcript_id UNINDEXED,
  entry_id UNINDEXED,
  tokenize='unicode61'
);

-- Entity sync triggers: sessions
CREATE TRIGGER global_search_session_ai AFTER INSERT ON sessions BEGIN
  INSERT INTO global_search_docs(kind, entity_id, title, content, search_title, search_content)
  VALUES (
    'session',
    NEW.conversation_id,
    COALESCE(NEW.name, ''),
    TRIM(COALESCE(NEW.tags_json, '') || ' ' || COALESCE(NEW.source_channel, '') || ' ' || COALESCE(NEW.source_chat_id, '') || ' ' || NEW.conversation_id),
    xopc_memory_search_text(COALESCE(NEW.name, '')),
    xopc_memory_search_text(TRIM(COALESCE(NEW.tags_json, '') || ' ' || COALESCE(NEW.source_channel, '') || ' ' || COALESCE(NEW.source_chat_id, '') || ' ' || NEW.conversation_id))
  )
  ON CONFLICT(kind, entity_id) DO UPDATE SET
    title = excluded.title,
    content = excluded.content,
    search_title = excluded.search_title,
    search_content = excluded.search_content;
END;

CREATE TRIGGER global_search_session_au AFTER UPDATE OF name, tags_json, source_channel, source_chat_id ON sessions BEGIN
  INSERT INTO global_search_docs(kind, entity_id, title, content, search_title, search_content)
  VALUES (
    'session',
    NEW.conversation_id,
    COALESCE(NEW.name, ''),
    TRIM(COALESCE(NEW.tags_json, '') || ' ' || COALESCE(NEW.source_channel, '') || ' ' || COALESCE(NEW.source_chat_id, '') || ' ' || NEW.conversation_id),
    xopc_memory_search_text(COALESCE(NEW.name, '')),
    xopc_memory_search_text(TRIM(COALESCE(NEW.tags_json, '') || ' ' || COALESCE(NEW.source_channel, '') || ' ' || COALESCE(NEW.source_chat_id, '') || ' ' || NEW.conversation_id))
  )
  ON CONFLICT(kind, entity_id) DO UPDATE SET
    title = excluded.title,
    content = excluded.content,
    search_title = excluded.search_title,
    search_content = excluded.search_content;
END;

CREATE TRIGGER global_search_session_ad AFTER DELETE ON sessions BEGIN
  DELETE FROM global_search_docs WHERE kind = 'session' AND entity_id = OLD.conversation_id;
END;

-- Entity sync triggers: projects
CREATE TRIGGER global_search_project_ai AFTER INSERT ON projects BEGIN
  INSERT INTO global_search_docs(kind, entity_id, title, content, search_title, search_content)
  VALUES (
    'project',
    NEW.project_id,
    COALESCE(NEW.name, ''),
    TRIM(COALESCE(NEW.description, '') || ' ' || COALESCE(NEW.brief, '') || ' ' || COALESCE(NEW.instructions, '') || ' ' || COALESCE(NEW.outcome, '') || ' ' || COALESCE(NEW.slug, '') || ' ' || COALESCE(NEW.workspace_root, '') || ' ' || COALESCE(NEW.success_criteria_json, '') || ' ' || COALESCE(NEW.non_goals_json, '')),
    xopc_memory_search_text(COALESCE(NEW.name, '')),
    xopc_memory_search_text(TRIM(COALESCE(NEW.description, '') || ' ' || COALESCE(NEW.brief, '') || ' ' || COALESCE(NEW.instructions, '') || ' ' || COALESCE(NEW.outcome, '') || ' ' || COALESCE(NEW.slug, '') || ' ' || COALESCE(NEW.workspace_root, '') || ' ' || COALESCE(NEW.success_criteria_json, '') || ' ' || COALESCE(NEW.non_goals_json, '')))
  )
  ON CONFLICT(kind, entity_id) DO UPDATE SET
    title = excluded.title,
    content = excluded.content,
    search_title = excluded.search_title,
    search_content = excluded.search_content;
END;

CREATE TRIGGER global_search_project_au AFTER UPDATE OF name, description, brief, instructions, outcome, slug, workspace_root, success_criteria_json, non_goals_json ON projects BEGIN
  INSERT INTO global_search_docs(kind, entity_id, title, content, search_title, search_content)
  VALUES (
    'project',
    NEW.project_id,
    COALESCE(NEW.name, ''),
    TRIM(COALESCE(NEW.description, '') || ' ' || COALESCE(NEW.brief, '') || ' ' || COALESCE(NEW.instructions, '') || ' ' || COALESCE(NEW.outcome, '') || ' ' || COALESCE(NEW.slug, '') || ' ' || COALESCE(NEW.workspace_root, '') || ' ' || COALESCE(NEW.success_criteria_json, '') || ' ' || COALESCE(NEW.non_goals_json, '')),
    xopc_memory_search_text(COALESCE(NEW.name, '')),
    xopc_memory_search_text(TRIM(COALESCE(NEW.description, '') || ' ' || COALESCE(NEW.brief, '') || ' ' || COALESCE(NEW.instructions, '') || ' ' || COALESCE(NEW.outcome, '') || ' ' || COALESCE(NEW.slug, '') || ' ' || COALESCE(NEW.workspace_root, '') || ' ' || COALESCE(NEW.success_criteria_json, '') || ' ' || COALESCE(NEW.non_goals_json, '')))
  )
  ON CONFLICT(kind, entity_id) DO UPDATE SET
    title = excluded.title,
    content = excluded.content,
    search_title = excluded.search_title,
    search_content = excluded.search_content;
END;

CREATE TRIGGER global_search_project_ad AFTER DELETE ON projects BEGIN
  DELETE FROM global_search_docs WHERE kind = 'project' AND entity_id = OLD.project_id;
END;

-- Entity sync triggers: tasks & task_contracts
CREATE TRIGGER global_search_task_ai AFTER INSERT ON tasks BEGIN
  INSERT INTO global_search_docs(kind, entity_id, title, content, search_title, search_content)
  VALUES (
    'task',
    NEW.task_id,
    COALESCE(NEW.title, ''),
    COALESCE(NEW.body, ''),
    xopc_memory_search_text(COALESCE(NEW.title, '')),
    xopc_memory_search_text(COALESCE(NEW.body, ''))
  )
  ON CONFLICT(kind, entity_id) DO UPDATE SET
    title = excluded.title,
    content = excluded.content,
    search_title = excluded.search_title,
    search_content = excluded.search_content;
END;

CREATE TRIGGER global_search_task_au AFTER UPDATE OF title, body, latest_contract_version ON tasks BEGIN
  INSERT INTO global_search_docs(kind, entity_id, title, content, search_title, search_content)
  VALUES (
    'task',
    NEW.task_id,
    COALESCE(NEW.title, ''),
    COALESCE(
      (SELECT TRIM(COALESCE(c.objective, '') || ' ' || COALESCE(c.brief, ''))
         FROM task_contracts c
        WHERE c.task_id = NEW.task_id AND c.version = NEW.latest_contract_version
        LIMIT 1),
      COALESCE(NEW.body, '')
    ),
    xopc_memory_search_text(COALESCE(NEW.title, '')),
    xopc_memory_search_text(COALESCE(
      (SELECT TRIM(COALESCE(c.objective, '') || ' ' || COALESCE(c.brief, ''))
         FROM task_contracts c
        WHERE c.task_id = NEW.task_id AND c.version = NEW.latest_contract_version
        LIMIT 1),
      COALESCE(NEW.body, '')
    ))
  )
  ON CONFLICT(kind, entity_id) DO UPDATE SET
    title = excluded.title,
    content = excluded.content,
    search_title = excluded.search_title,
    search_content = excluded.search_content;
END;

CREATE TRIGGER global_search_task_ad AFTER DELETE ON tasks BEGIN
  DELETE FROM global_search_docs WHERE kind = 'task' AND entity_id = OLD.task_id;
END;

CREATE TRIGGER global_search_task_contract_ai AFTER INSERT ON task_contracts
WHEN NEW.version >= COALESCE((SELECT latest_contract_version FROM tasks WHERE task_id = NEW.task_id), 0)
BEGIN
  INSERT INTO global_search_docs(kind, entity_id, title, content, search_title, search_content)
  SELECT
    'task',
    t.task_id,
    COALESCE(t.title, ''),
    TRIM(COALESCE(NEW.objective, '') || ' ' || COALESCE(NEW.brief, '')),
    xopc_memory_search_text(COALESCE(t.title, '')),
    xopc_memory_search_text(TRIM(COALESCE(NEW.objective, '') || ' ' || COALESCE(NEW.brief, '')))
  FROM tasks t
  WHERE t.task_id = NEW.task_id
  ON CONFLICT(kind, entity_id) DO UPDATE SET
    title = excluded.title,
    content = excluded.content,
    search_title = excluded.search_title,
    search_content = excluded.search_content;
END;

CREATE TRIGGER global_search_task_contract_au AFTER UPDATE OF objective, brief ON task_contracts
WHEN NEW.version = COALESCE((SELECT latest_contract_version FROM tasks WHERE task_id = NEW.task_id), 0)
BEGIN
  INSERT INTO global_search_docs(kind, entity_id, title, content, search_title, search_content)
  SELECT
    'task',
    t.task_id,
    COALESCE(t.title, ''),
    TRIM(COALESCE(NEW.objective, '') || ' ' || COALESCE(NEW.brief, '')),
    xopc_memory_search_text(COALESCE(t.title, '')),
    xopc_memory_search_text(TRIM(COALESCE(NEW.objective, '') || ' ' || COALESCE(NEW.brief, '')))
  FROM tasks t
  WHERE t.task_id = NEW.task_id
  ON CONFLICT(kind, entity_id) DO UPDATE SET
    title = excluded.title,
    content = excluded.content,
    search_title = excluded.search_title,
    search_content = excluded.search_content;
END;

-- Entity sync triggers: calendar_events
CREATE TRIGGER global_search_calendar_ai AFTER INSERT ON calendar_events BEGIN
  INSERT INTO global_search_docs(kind, entity_id, title, content, search_title, search_content)
  VALUES (
    'calendar_event',
    NEW.event_id,
    COALESCE(NEW.title, ''),
    TRIM(COALESCE(NEW.notes, '') || ' ' || COALESCE(NEW.location, '') || ' ' || COALESCE(NEW.source, '') || ' ' || COALESCE(NEW.source_url, '')),
    xopc_memory_search_text(COALESCE(NEW.title, '')),
    xopc_memory_search_text(TRIM(COALESCE(NEW.notes, '') || ' ' || COALESCE(NEW.location, '') || ' ' || COALESCE(NEW.source, '') || ' ' || COALESCE(NEW.source_url, '')))
  )
  ON CONFLICT(kind, entity_id) DO UPDATE SET
    title = excluded.title,
    content = excluded.content,
    search_title = excluded.search_title,
    search_content = excluded.search_content;
END;

CREATE TRIGGER global_search_calendar_au AFTER UPDATE OF title, notes, location, source, source_url ON calendar_events BEGIN
  INSERT INTO global_search_docs(kind, entity_id, title, content, search_title, search_content)
  VALUES (
    'calendar_event',
    NEW.event_id,
    COALESCE(NEW.title, ''),
    TRIM(COALESCE(NEW.notes, '') || ' ' || COALESCE(NEW.location, '') || ' ' || COALESCE(NEW.source, '') || ' ' || COALESCE(NEW.source_url, '')),
    xopc_memory_search_text(COALESCE(NEW.title, '')),
    xopc_memory_search_text(TRIM(COALESCE(NEW.notes, '') || ' ' || COALESCE(NEW.location, '') || ' ' || COALESCE(NEW.source, '') || ' ' || COALESCE(NEW.source_url, '')))
  )
  ON CONFLICT(kind, entity_id) DO UPDATE SET
    title = excluded.title,
    content = excluded.content,
    search_title = excluded.search_title,
    search_content = excluded.search_content;
END;

CREATE TRIGGER global_search_calendar_ad AFTER DELETE ON calendar_events BEGIN
  DELETE FROM global_search_docs WHERE kind = 'calendar_event' AND entity_id = OLD.event_id;
END;

-- Entity sync triggers: notes (enriched with full body by upsertNoteFts on application writes)
CREATE TRIGGER global_search_note_ai AFTER INSERT ON notes BEGIN
  INSERT INTO global_search_docs(kind, entity_id, title, content, search_title, search_content)
  VALUES (
    'note',
    NEW.note_id,
    COALESCE(NEW.title, ''),
    TRIM(COALESCE(NEW.snippet, '') || ' ' || COALESCE(NEW.tags_json, '') || ' ' || COALESCE(NEW.attachment_names_json, '')),
    xopc_memory_search_text(COALESCE(NEW.title, '')),
    xopc_memory_search_text(TRIM(COALESCE(NEW.snippet, '') || ' ' || COALESCE(NEW.tags_json, '') || ' ' || COALESCE(NEW.attachment_names_json, '')))
  )
  ON CONFLICT(kind, entity_id) DO UPDATE SET
    title = excluded.title,
    content = excluded.content,
    search_title = excluded.search_title,
    search_content = excluded.search_content;
END;

CREATE TRIGGER global_search_note_au AFTER UPDATE OF title, snippet, tags_json, attachment_names_json ON notes BEGIN
  INSERT INTO global_search_docs(kind, entity_id, title, content, search_title, search_content)
  VALUES (
    'note',
    NEW.note_id,
    COALESCE(NEW.title, ''),
    TRIM(COALESCE(NEW.snippet, '') || ' ' || COALESCE(NEW.tags_json, '') || ' ' || COALESCE(NEW.attachment_names_json, '')),
    xopc_memory_search_text(COALESCE(NEW.title, '')),
    xopc_memory_search_text(TRIM(COALESCE(NEW.snippet, '') || ' ' || COALESCE(NEW.tags_json, '') || ' ' || COALESCE(NEW.attachment_names_json, '')))
  )
  ON CONFLICT(kind, entity_id) DO UPDATE SET
    title = excluded.title,
    content = excluded.content,
    search_title = excluded.search_title,
    search_content = excluded.search_content;
END;

CREATE TRIGGER global_search_note_ad AFTER DELETE ON notes BEGIN
  DELETE FROM global_search_docs WHERE kind = 'note' AND entity_id = OLD.note_id;
END;

-- Entity sync triggers: automations
CREATE TRIGGER global_search_automation_ai AFTER INSERT ON automations BEGIN
  INSERT INTO global_search_docs(kind, entity_id, title, content, search_title, search_content)
  VALUES (
    'automation',
    NEW.automation_id,
    COALESCE(NEW.name, ''),
    COALESCE(NEW.description, ''),
    xopc_memory_search_text(COALESCE(NEW.name, '')),
    xopc_memory_search_text(COALESCE(NEW.description, ''))
  )
  ON CONFLICT(kind, entity_id) DO UPDATE SET
    title = excluded.title,
    content = excluded.content,
    search_title = excluded.search_title,
    search_content = excluded.search_content;
END;

CREATE TRIGGER global_search_automation_au AFTER UPDATE OF name, description ON automations BEGIN
  INSERT INTO global_search_docs(kind, entity_id, title, content, search_title, search_content)
  VALUES (
    'automation',
    NEW.automation_id,
    COALESCE(NEW.name, ''),
    COALESCE(NEW.description, ''),
    xopc_memory_search_text(COALESCE(NEW.name, '')),
    xopc_memory_search_text(COALESCE(NEW.description, ''))
  )
  ON CONFLICT(kind, entity_id) DO UPDATE SET
    title = excluded.title,
    content = excluded.content,
    search_title = excluded.search_title,
    search_content = excluded.search_content;
END;

CREATE TRIGGER global_search_automation_ad AFTER DELETE ON automations BEGIN
  DELETE FROM global_search_docs WHERE kind = 'automation' AND entity_id = OLD.automation_id;
END;

-- Entity sync triggers: local_apps
CREATE TRIGGER global_search_local_app_ai AFTER INSERT ON local_apps BEGIN
  INSERT INTO global_search_docs(kind, entity_id, title, content, search_title, search_content)
  VALUES (
    'local_app',
    NEW.app_id,
    COALESCE(NEW.name, ''),
    TRIM(COALESCE(NEW.description, '') || ' ' || COALESCE(NEW.idea, '') || ' ' || COALESCE(NEW.extension_id, '')),
    xopc_memory_search_text(COALESCE(NEW.name, '')),
    xopc_memory_search_text(TRIM(COALESCE(NEW.description, '') || ' ' || COALESCE(NEW.idea, '') || ' ' || COALESCE(NEW.extension_id, '')))
  )
  ON CONFLICT(kind, entity_id) DO UPDATE SET
    title = excluded.title,
    content = excluded.content,
    search_title = excluded.search_title,
    search_content = excluded.search_content;
END;

CREATE TRIGGER global_search_local_app_au AFTER UPDATE OF name, description, idea ON local_apps BEGIN
  INSERT INTO global_search_docs(kind, entity_id, title, content, search_title, search_content)
  VALUES (
    'local_app',
    NEW.app_id,
    COALESCE(NEW.name, ''),
    TRIM(COALESCE(NEW.description, '') || ' ' || COALESCE(NEW.idea, '') || ' ' || COALESCE(NEW.extension_id, '')),
    xopc_memory_search_text(COALESCE(NEW.name, '')),
    xopc_memory_search_text(TRIM(COALESCE(NEW.description, '') || ' ' || COALESCE(NEW.idea, '') || ' ' || COALESCE(NEW.extension_id, '')))
  )
  ON CONFLICT(kind, entity_id) DO UPDATE SET
    title = excluded.title,
    content = excluded.content,
    search_title = excluded.search_title,
    search_content = excluded.search_content;
END;

CREATE TRIGGER global_search_local_app_ad AFTER DELETE ON local_apps BEGIN
  DELETE FROM global_search_docs WHERE kind = 'local_app' AND entity_id = OLD.app_id;
END;

-- Entity sync triggers: agents
CREATE TRIGGER global_search_agent_ai AFTER INSERT ON agents BEGIN
  INSERT INTO global_search_docs(kind, entity_id, title, content, search_title, search_content)
  VALUES (
    'agent',
    NEW.id,
    COALESCE(NULLIF(TRIM(json_extract(NEW.profile_json, '$.name')), ''), NEW.id),
    TRIM(NEW.id || ' ' || COALESCE(json_extract(NEW.profile_json, '$.description'), '') || ' ' || COALESCE(json_extract(NEW.profile_json, '$.role'), '')),
    xopc_memory_search_text(COALESCE(NULLIF(TRIM(json_extract(NEW.profile_json, '$.name')), ''), NEW.id)),
    xopc_memory_search_text(TRIM(NEW.id || ' ' || COALESCE(json_extract(NEW.profile_json, '$.description'), '') || ' ' || COALESCE(json_extract(NEW.profile_json, '$.role'), '')))
  )
  ON CONFLICT(kind, entity_id) DO UPDATE SET
    title = excluded.title,
    content = excluded.content,
    search_title = excluded.search_title,
    search_content = excluded.search_content;
END;

CREATE TRIGGER global_search_agent_au AFTER UPDATE OF profile_json, deleted_at, enabled ON agents BEGIN
  INSERT INTO global_search_docs(kind, entity_id, title, content, search_title, search_content)
  VALUES (
    'agent',
    NEW.id,
    COALESCE(NULLIF(TRIM(json_extract(NEW.profile_json, '$.name')), ''), NEW.id),
    TRIM(NEW.id || ' ' || COALESCE(json_extract(NEW.profile_json, '$.description'), '') || ' ' || COALESCE(json_extract(NEW.profile_json, '$.role'), '')),
    xopc_memory_search_text(COALESCE(NULLIF(TRIM(json_extract(NEW.profile_json, '$.name')), ''), NEW.id)),
    xopc_memory_search_text(TRIM(NEW.id || ' ' || COALESCE(json_extract(NEW.profile_json, '$.description'), '') || ' ' || COALESCE(json_extract(NEW.profile_json, '$.role'), '')))
  )
  ON CONFLICT(kind, entity_id) DO UPDATE SET
    title = excluded.title,
    content = excluded.content,
    search_title = excluded.search_title,
    search_content = excluded.search_content;
END;

CREATE TRIGGER global_search_agent_ad AFTER DELETE ON agents BEGIN
  DELETE FROM global_search_docs WHERE kind = 'agent' AND entity_id = OLD.id;
END;

-- Backfill existing records
INSERT OR IGNORE INTO global_search_docs(kind, entity_id, title, content, search_title, search_content)
SELECT
  'session',
  s.conversation_id,
  COALESCE(s.name, ''),
  TRIM(COALESCE(s.tags_json, '') || ' ' || COALESCE(s.source_channel, '') || ' ' || COALESCE(s.source_chat_id, '') || ' ' || s.conversation_id),
  xopc_memory_search_text(COALESCE(s.name, '')),
  xopc_memory_search_text(TRIM(COALESCE(s.tags_json, '') || ' ' || COALESCE(s.source_channel, '') || ' ' || COALESCE(s.source_chat_id, '') || ' ' || s.conversation_id))
FROM sessions s;

INSERT OR IGNORE INTO global_search_docs(kind, entity_id, title, content, search_title, search_content)
SELECT
  'project',
  p.project_id,
  COALESCE(p.name, ''),
  TRIM(COALESCE(p.description, '') || ' ' || COALESCE(p.brief, '') || ' ' || COALESCE(p.instructions, '') || ' ' || COALESCE(p.outcome, '') || ' ' || COALESCE(p.slug, '') || ' ' || COALESCE(p.workspace_root, '') || ' ' || COALESCE(p.success_criteria_json, '') || ' ' || COALESCE(p.non_goals_json, '')),
  xopc_memory_search_text(COALESCE(p.name, '')),
  xopc_memory_search_text(TRIM(COALESCE(p.description, '') || ' ' || COALESCE(p.brief, '') || ' ' || COALESCE(p.instructions, '') || ' ' || COALESCE(p.outcome, '') || ' ' || COALESCE(p.slug, '') || ' ' || COALESCE(p.workspace_root, '') || ' ' || COALESCE(p.success_criteria_json, '') || ' ' || COALESCE(p.non_goals_json, '')))
FROM projects p;

INSERT OR IGNORE INTO global_search_docs(kind, entity_id, title, content, search_title, search_content)
SELECT
  'task',
  t.task_id,
  COALESCE(t.title, ''),
  COALESCE(
    (SELECT TRIM(COALESCE(c.objective, '') || ' ' || COALESCE(c.brief, ''))
       FROM task_contracts c
      WHERE c.task_id = t.task_id AND c.version = t.latest_contract_version
      LIMIT 1),
    COALESCE(t.body, '')
  ),
  xopc_memory_search_text(COALESCE(t.title, '')),
  xopc_memory_search_text(COALESCE(
    (SELECT TRIM(COALESCE(c.objective, '') || ' ' || COALESCE(c.brief, ''))
       FROM task_contracts c
      WHERE c.task_id = t.task_id AND c.version = t.latest_contract_version
      LIMIT 1),
    COALESCE(t.body, '')
  ))
FROM tasks t;

INSERT OR IGNORE INTO global_search_docs(kind, entity_id, title, content, search_title, search_content)
SELECT
  'calendar_event',
  e.event_id,
  COALESCE(e.title, ''),
  TRIM(COALESCE(e.notes, '') || ' ' || COALESCE(e.location, '') || ' ' || COALESCE(e.source, '') || ' ' || COALESCE(e.source_url, '')),
  xopc_memory_search_text(COALESCE(e.title, '')),
  xopc_memory_search_text(TRIM(COALESCE(e.notes, '') || ' ' || COALESCE(e.location, '') || ' ' || COALESCE(e.source, '') || ' ' || COALESCE(e.source_url, '')))
FROM calendar_events e;

INSERT OR IGNORE INTO global_search_docs(kind, entity_id, title, content, search_title, search_content)
SELECT
  'note',
  n.note_id,
  COALESCE(n.title, ''),
  COALESCE(
    (SELECT f.content FROM notes_fts f WHERE f.note_id = n.note_id LIMIT 1),
    TRIM(COALESCE(n.snippet, '') || ' ' || COALESCE(n.tags_json, '') || ' ' || COALESCE(n.attachment_names_json, ''))
  ),
  xopc_memory_search_text(COALESCE(n.title, '')),
  xopc_memory_search_text(COALESCE(
    (SELECT f.content FROM notes_fts f WHERE f.note_id = n.note_id LIMIT 1),
    TRIM(COALESCE(n.snippet, '') || ' ' || COALESCE(n.tags_json, '') || ' ' || COALESCE(n.attachment_names_json, ''))
  ))
FROM notes n;

INSERT OR IGNORE INTO global_search_docs(kind, entity_id, title, content, search_title, search_content)
SELECT
  'automation',
  a.automation_id,
  COALESCE(a.name, ''),
  COALESCE(a.description, ''),
  xopc_memory_search_text(COALESCE(a.name, '')),
  xopc_memory_search_text(COALESCE(a.description, ''))
FROM automations a;

INSERT OR IGNORE INTO global_search_docs(kind, entity_id, title, content, search_title, search_content)
SELECT
  'local_app',
  la.app_id,
  COALESCE(la.name, ''),
  TRIM(COALESCE(la.description, '') || ' ' || COALESCE(la.idea, '') || ' ' || COALESCE(la.extension_id, '')),
  xopc_memory_search_text(COALESCE(la.name, '')),
  xopc_memory_search_text(TRIM(COALESCE(la.description, '') || ' ' || COALESCE(la.idea, '') || ' ' || COALESCE(la.extension_id, '')))
FROM local_apps la;

INSERT OR IGNORE INTO global_search_docs(kind, entity_id, title, content, search_title, search_content)
SELECT
  'agent',
  ag.id,
  COALESCE(NULLIF(TRIM(json_extract(ag.profile_json, '$.name')), ''), ag.id),
  TRIM(ag.id || ' ' || COALESCE(json_extract(ag.profile_json, '$.description'), '') || ' ' || COALESCE(json_extract(ag.profile_json, '$.role'), '')),
  xopc_memory_search_text(COALESCE(NULLIF(TRIM(json_extract(ag.profile_json, '$.name')), ''), ag.id)),
  xopc_memory_search_text(TRIM(ag.id || ' ' || COALESCE(json_extract(ag.profile_json, '$.description'), '') || ' ' || COALESCE(json_extract(ag.profile_json, '$.role'), '')))
FROM agents ag;

INSERT INTO transcript_search_fts(search_text, conversation_id, transcript_id, entry_id)
SELECT xopc_memory_search_text(content), conversation_id, transcript_id, entry_id
FROM transcript_fts;
