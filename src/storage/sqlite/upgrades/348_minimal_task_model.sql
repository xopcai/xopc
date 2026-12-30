-- v348: Breaking cutover to the unified 6-state background task model.
-- Drops formal acceptance/review/signoff/board/dependency ceremony tables and
-- replaces legacy phase+resolution+board_rank+milestone_id on `tasks` with a single `status` column.

DROP INDEX IF EXISTS idx_task_finalized_result;
DROP INDEX IF EXISTS idx_task_dependencies_upstream;
DROP INDEX IF EXISTS idx_task_authority_grants_task;
DROP INDEX IF EXISTS idx_task_run_feedback_run;
DROP INDEX IF EXISTS idx_task_main_agent_links_agent_created;
DROP INDEX IF EXISTS idx_task_phase_changes_task;
DROP INDEX IF EXISTS idx_tasks_project_phase_rank;
DROP INDEX IF EXISTS idx_tasks_phase_updated;
DROP INDEX IF EXISTS idx_tasks_recurring_audience;
DROP INDEX IF EXISTS idx_tasks_recurring_expiry;
DROP INDEX IF EXISTS idx_tasks_creation_idempotency;
DROP INDEX IF EXISTS idx_tasks_project_updated;
DROP INDEX IF EXISTS idx_tasks_parent;

DROP TABLE IF EXISTS task_signoffs;
DROP TABLE IF EXISTS task_bound_criterion_reviews;
DROP TABLE IF EXISTS task_results;
DROP TABLE IF EXISTS task_work_revisions;
DROP TABLE IF EXISTS task_phase_changes;
DROP TABLE IF EXISTS task_run_feedback;
DROP TABLE IF EXISTS task_dependencies;
DROP TABLE IF EXISTS task_authority_grants;
DROP TABLE IF EXISTS task_main_agent_links;

DROP TRIGGER IF EXISTS global_search_task_ai;
DROP TRIGGER IF EXISTS global_search_task_au;
DROP TRIGGER IF EXISTS global_search_task_ad;
DROP TRIGGER IF EXISTS global_search_task_contract_ai;
DROP TRIGGER IF EXISTS global_search_task_contract_au;

CREATE TABLE tasks_v348 (
  task_id TEXT PRIMARY KEY,
  creation_idempotency_key TEXT,
  project_id TEXT,
  parent_task_id TEXT,
  title TEXT NOT NULL,
  body TEXT,
  status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'waiting_user', 'completed', 'failed', 'cancelled')),
  priority TEXT NOT NULL CHECK (priority IN ('low', 'normal', 'high', 'critical')),
  due_at INTEGER,
  owner_id TEXT,
  delegate_agent_id TEXT,
  source TEXT NOT NULL,
  locale TEXT CHECK (locale IS NULL OR locale IN ('en', 'zh')),
  latest_contract_version INTEGER NOT NULL DEFAULT 1,
  version INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  closed_at INTEGER,
  mode TEXT NOT NULL DEFAULT 'one_shot' CHECK (mode IN ('one_shot', 'recurring')),
  delegated INTEGER NOT NULL DEFAULT 1 CHECK (delegated IN (0, 1)),
  expires_at INTEGER,
  resume_after INTEGER,
  attention_status TEXT NOT NULL DEFAULT 'none' CHECK (attention_status IN ('none', 'needs_user')),
  ended_reason TEXT CHECK (ended_reason IS NULL OR ended_reason IN ('goal_achieved', 'user_stopped', 'agreed_expiry')),
  CHECK (parent_task_id IS NULL OR parent_task_id <> task_id),
  FOREIGN KEY (project_id) REFERENCES projects(project_id) ON DELETE SET NULL,
  FOREIGN KEY (parent_task_id) REFERENCES tasks(task_id) ON DELETE SET NULL
);

INSERT INTO tasks_v348 (
  task_id,
  creation_idempotency_key,
  project_id,
  parent_task_id,
  title,
  body,
  status,
  priority,
  due_at,
  owner_id,
  delegate_agent_id,
  source,
  locale,
  latest_contract_version,
  version,
  created_at,
  updated_at,
  closed_at,
  mode,
  delegated,
  expires_at,
  resume_after,
  attention_status,
  ended_reason
)
SELECT
  task_id,
  creation_idempotency_key,
  project_id,
  parent_task_id,
  title,
  body,
  CASE
    WHEN phase = 'closed' AND resolution = 'done' THEN 'completed'
    WHEN phase = 'closed' THEN 'cancelled'
    WHEN phase = 'active' THEN 'running'
    WHEN phase = 'review' THEN 'completed'
    ELSE 'queued'
  END,
  priority,
  due_at,
  owner_id,
  delegate_agent_id,
  source,
  locale,
  latest_contract_version,
  version,
  created_at,
  updated_at,
  closed_at,
  mode,
  delegated,
  expires_at,
  resume_after,
  attention_status,
  ended_reason
FROM tasks;

DROP TABLE tasks;
ALTER TABLE tasks_v348 RENAME TO tasks;

CREATE INDEX idx_tasks_recurring_audience
  ON tasks(owner_id, delegated, status, updated_at DESC)
  WHERE mode = 'recurring';

CREATE INDEX idx_tasks_recurring_expiry
  ON tasks(expires_at)
  WHERE mode = 'recurring' AND status NOT IN ('completed', 'failed', 'cancelled') AND expires_at IS NOT NULL;

CREATE UNIQUE INDEX idx_tasks_creation_idempotency
  ON tasks(creation_idempotency_key) WHERE creation_idempotency_key IS NOT NULL;

CREATE INDEX idx_tasks_project_updated ON tasks(project_id, updated_at DESC);

CREATE INDEX idx_tasks_status_updated ON tasks(status, updated_at DESC);

CREATE INDEX idx_tasks_parent ON tasks(parent_task_id, updated_at DESC);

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
