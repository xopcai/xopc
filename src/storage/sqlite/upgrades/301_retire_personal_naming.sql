-- Retire overloaded `personal_*` schema names, `personal-<12hex>` agent IDs,
-- `$.personalAgent` session flags, and `personal_*` persisted payload enums.

-- 1. Assistant onboarding & requests
ALTER TABLE personal_agent_onboarding RENAME TO assistant_onboarding;

DROP INDEX IF EXISTS idx_personal_requests_conversation;
ALTER TABLE personal_requests RENAME TO assistant_requests;
CREATE INDEX idx_assistant_requests_conversation ON assistant_requests(conversation_id, created_at);

DROP INDEX IF EXISTS agent_selection_request;
ALTER TABLE agent_selection_records RENAME COLUMN personal_request_id TO assistant_request_id;
CREATE INDEX agent_selection_request ON agent_selection_records(assistant_request_id);

-- 2. Proactivity tables (rebuild tables with CHECK/FK changes so sqlite_master matches schema.sql)
CREATE TABLE proactive_attention_threads (
  id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, agent_id TEXT NOT NULL,
  conversation_id TEXT NOT NULL REFERENCES sessions(conversation_id) ON DELETE CASCADE,
  subject TEXT NOT NULL, summary TEXT NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('outcome','discussion','interest')),
  status TEXT NOT NULL CHECK(status IN ('candidate','active','paused','completed','expired')),
  authority TEXT NOT NULL CHECK(authority IN ('user_explicit','inferred')),
  task_id TEXT, project_id TEXT, next_check_at INTEGER, pause_until INTEGER, expires_at INTEGER NOT NULL,
  last_meaningful_at INTEGER NOT NULL, revision INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
  follow_up_mode TEXT NOT NULL DEFAULT 'recurring' CHECK(follow_up_mode IN ('recurring','one_shot')),
  wait_id TEXT,
  destination TEXT CHECK(destination IS NULL OR destination IN ('assistant','workbench')),
  check_at INTEGER,
  valid_until INTEGER,
  timezone TEXT,
  contract_key TEXT,
  session_input_id TEXT,
  last_checked_at INTEGER,
  last_check_error TEXT,
  terminal_reason TEXT CHECK(terminal_reason IS NULL OR terminal_reason IN ('delivered','resolved_before_check','stopped','expired','task_closed','task_deleted','access_revoked','conversation_reset'))
);

INSERT INTO proactive_attention_threads (
  id, owner_id, agent_id, conversation_id, subject, summary, kind, status, authority,
  task_id, project_id, next_check_at, pause_until, expires_at, last_meaningful_at, revision,
  created_at, updated_at, follow_up_mode, wait_id, destination, check_at, valid_until, timezone,
  contract_key, session_input_id, last_checked_at, last_check_error, terminal_reason
)
SELECT
  id,
  owner_id,
  CASE WHEN agent_id GLOB 'personal-[0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f]'
    THEN 'assistant-' || substr(agent_id, 10) ELSE agent_id END,
  conversation_id, subject, summary, kind, status, authority,
  task_id, project_id, next_check_at, pause_until, expires_at, last_meaningful_at, revision,
  created_at, updated_at, follow_up_mode, wait_id,
  CASE WHEN destination = 'personal' THEN 'assistant' ELSE destination END,
  check_at, valid_until, timezone, contract_key, session_input_id, last_checked_at, last_check_error, terminal_reason
FROM personal_attention_threads;

CREATE TABLE proactive_attention_sources (
  thread_id TEXT NOT NULL REFERENCES proactive_attention_threads(id) ON DELETE CASCADE,
  evidence_id TEXT REFERENCES context_evidence(evidence_id) ON DELETE CASCADE,
  entry_id TEXT NOT NULL REFERENCES transcript_entries(entry_id) ON DELETE CASCADE,
  transcript_id TEXT NOT NULL, conversation_id TEXT NOT NULL,
  PRIMARY KEY(thread_id, entry_id)
);
INSERT INTO proactive_attention_sources (thread_id, evidence_id, entry_id, transcript_id, conversation_id)
SELECT thread_id, evidence_id, entry_id, transcript_id, conversation_id FROM personal_attention_sources;

CREATE TABLE proactive_wakeups (
  id TEXT PRIMARY KEY, thread_id TEXT NOT NULL REFERENCES proactive_attention_threads(id) ON DELETE CASCADE,
  dedupe_key TEXT NOT NULL UNIQUE, trigger_kind TEXT NOT NULL, source_event_id TEXT,
  thread_revision INTEGER NOT NULL, not_before INTEGER NOT NULL, expires_at INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','evaluating','done','cancelled','dead_letter')),
  lease_token TEXT, lease_until INTEGER NOT NULL DEFAULT 0, attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at INTEGER NOT NULL DEFAULT 0, last_error TEXT, created_at INTEGER NOT NULL
);
INSERT INTO proactive_wakeups (
  id, thread_id, dedupe_key, trigger_kind, source_event_id, thread_revision, not_before, expires_at,
  status, lease_token, lease_until, attempts, next_attempt_at, last_error, created_at
)
SELECT
  id, thread_id, dedupe_key, trigger_kind, source_event_id, thread_revision, not_before, expires_at,
  status, lease_token, lease_until, attempts, next_attempt_at, last_error, created_at
FROM personal_wakeups;

CREATE TABLE proactive_outreach (
  id TEXT PRIMARY KEY, wakeup_id TEXT NOT NULL UNIQUE REFERENCES proactive_wakeups(id) ON DELETE CASCADE,
  thread_id TEXT NOT NULL REFERENCES proactive_attention_threads(id) ON DELETE CASCADE,
  conversation_id TEXT NOT NULL REFERENCES sessions(conversation_id) ON DELETE CASCADE,
  origin_transcript_id TEXT NOT NULL, thread_revision INTEGER NOT NULL, context_revision INTEGER NOT NULL,
  policy_revision INTEGER NOT NULL, decision TEXT NOT NULL, reason TEXT NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('decided','ready','published','stale','cancelled')),
  text TEXT, provenance_json TEXT NOT NULL CHECK(json_valid(provenance_json)),
  valid_until INTEGER NOT NULL, message_entry_id TEXT, notified_at INTEGER,
  created_at INTEGER NOT NULL, published_at INTEGER,
  destination TEXT NOT NULL DEFAULT 'assistant' CHECK(destination IN ('assistant','workbench')),
  acknowledged_at INTEGER
);
INSERT INTO proactive_outreach (
  id, wakeup_id, thread_id, conversation_id, origin_transcript_id, thread_revision, context_revision,
  policy_revision, decision, reason, state, text, provenance_json, valid_until, message_entry_id,
  notified_at, created_at, published_at, destination, acknowledged_at
)
SELECT
  id, wakeup_id, thread_id, conversation_id, origin_transcript_id, thread_revision, context_revision,
  policy_revision, decision, reason, state, text, provenance_json, valid_until, message_entry_id,
  notified_at, created_at, published_at,
  CASE WHEN destination = 'personal' THEN 'assistant' ELSE destination END,
  acknowledged_at
FROM personal_outreach;

CREATE TABLE proactive_feedback (
  id TEXT PRIMARY KEY, outreach_id TEXT NOT NULL REFERENCES proactive_outreach(id) ON DELETE CASCADE,
  thread_id TEXT NOT NULL REFERENCES proactive_attention_threads(id) ON DELETE CASCADE,
  owner_id TEXT NOT NULL, kind TEXT NOT NULL, scope TEXT NOT NULL,
  payload_json TEXT NOT NULL CHECK(json_valid(payload_json)), created_at INTEGER NOT NULL,
  dedupe_key TEXT NOT NULL, UNIQUE(owner_id, dedupe_key)
);
INSERT INTO proactive_feedback (id, outreach_id, thread_id, owner_id, kind, scope, payload_json, created_at, dedupe_key)
SELECT id, outreach_id, thread_id, owner_id, kind, scope, payload_json, created_at, dedupe_key FROM personal_feedback;

CREATE TABLE proactive_adaptive_strategies (
  id TEXT PRIMARY KEY, thread_id TEXT NOT NULL REFERENCES proactive_attention_threads(id) ON DELETE CASCADE,
  feedback_id TEXT NOT NULL UNIQUE REFERENCES proactive_feedback(id) ON DELETE CASCADE,
  dimension TEXT NOT NULL CHECK(dimension = 'preparation'), value TEXT NOT NULL,
  authority TEXT NOT NULL CHECK(authority = 'explicit'), revision INTEGER NOT NULL,
  created_at INTEGER NOT NULL, review_at INTEGER NOT NULL
);
INSERT INTO proactive_adaptive_strategies (id, thread_id, feedback_id, dimension, value, authority, revision, created_at, review_at)
SELECT id, thread_id, feedback_id, dimension, value, authority, revision, created_at, review_at FROM personal_adaptive_strategies;

CREATE TABLE proactive_strategy_versions (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  thread_id TEXT NOT NULL REFERENCES proactive_attention_threads(id) ON DELETE CASCADE,
  revision INTEGER NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('stop', 'defer', 'adjust', 'rollback')),
  before_json TEXT NOT NULL CHECK(json_valid(before_json)),
  after_json TEXT NOT NULL CHECK(json_valid(after_json)),
  input_json TEXT NOT NULL CHECK(json_valid(input_json)),
  source_entry_id TEXT REFERENCES transcript_entries(entry_id) ON DELETE SET NULL,
  feedback_id TEXT REFERENCES proactive_feedback(id) ON DELETE SET NULL,
  restored_version_id TEXT REFERENCES proactive_strategy_versions(id),
  dedupe_key TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  UNIQUE(owner_id, dedupe_key),
  UNIQUE(thread_id, revision)
);
INSERT INTO proactive_strategy_versions (
  id, owner_id, thread_id, revision, kind, before_json, after_json, input_json,
  source_entry_id, feedback_id, restored_version_id, dedupe_key, created_at
)
SELECT
  id, owner_id, thread_id, revision, kind, before_json, after_json, input_json,
  source_entry_id, feedback_id, restored_version_id, dedupe_key, created_at
FROM personal_strategy_versions;

DROP TABLE personal_strategy_versions;
DROP TABLE personal_adaptive_strategies;
DROP TABLE personal_feedback;
DROP TABLE personal_outreach;
DROP TABLE personal_wakeups;
DROP TABLE personal_attention_sources;
DROP TABLE personal_attention_threads;

CREATE INDEX proactive_attention_due ON proactive_attention_threads(status, next_check_at);
CREATE INDEX proactive_wakeups_due ON proactive_wakeups(status, next_attempt_at, not_before);
CREATE INDEX proactive_outreach_pending ON proactive_outreach(state, created_at);
CREATE UNIQUE INDEX proactive_one_shot_active_contract
  ON proactive_attention_threads(owner_id, contract_key)
  WHERE follow_up_mode = 'one_shot' AND status = 'active' AND contract_key IS NOT NULL;
CREATE UNIQUE INDEX proactive_one_shot_session_input
  ON proactive_attention_threads(owner_id, session_input_id)
  WHERE follow_up_mode = 'one_shot' AND session_input_id IS NOT NULL;
CREATE INDEX proactive_one_shot_task_wait
  ON proactive_attention_threads(task_id, wait_id, status)
  WHERE follow_up_mode = 'one_shot';
CREATE INDEX proactive_strategy_versions_thread ON proactive_strategy_versions(thread_id, revision DESC);

-- 3. Task result reader tables & FTS5 search index
DROP TRIGGER IF EXISTS personal_result_documents_delete;
ALTER TABLE personal_result_documents RENAME TO task_result_documents;

CREATE VIRTUAL TABLE task_result_search USING fts5(
  document_id UNINDEXED, start_offset UNINDEXED, text, tokenize='trigram'
);
INSERT INTO task_result_search(document_id, start_offset, text)
SELECT document_id, start_offset, text FROM personal_result_search;
DROP TABLE personal_result_search;

DROP INDEX IF EXISTS idx_personal_result_sections_order;
ALTER TABLE personal_result_sections RENAME TO task_result_sections;
CREATE INDEX idx_task_result_sections_order ON task_result_sections(document_id, ordinal);

ALTER TABLE personal_result_read_waits RENAME TO task_result_read_waits;

CREATE TRIGGER task_result_documents_delete AFTER DELETE ON task_result_documents BEGIN
  DELETE FROM task_result_search WHERE document_id = old.document_id;
END;

-- 4. Rewrite personal-<12hex> agent IDs to assistant-<12hex> across agents and all referencing tables
UPDATE agents
SET id = 'assistant-' || substr(id, 10)
WHERE id GLOB 'personal-[0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f]';

UPDATE agent_catalog_settings
SET default_agent_id = 'assistant-' || substr(default_agent_id, 10)
WHERE default_agent_id GLOB 'personal-[0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f]';

UPDATE agent_bindings
SET agent_id = 'assistant-' || substr(agent_id, 10)
WHERE agent_id GLOB 'personal-[0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f]';

UPDATE agent_surface_defaults
SET agent_id = 'assistant-' || substr(agent_id, 10)
WHERE agent_id GLOB 'personal-[0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f]';

UPDATE agent_provisioning_jobs
SET agent_id = 'assistant-' || substr(agent_id, 10)
WHERE agent_id GLOB 'personal-[0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f]';

UPDATE projects
SET default_agent_id = 'assistant-' || substr(default_agent_id, 10)
WHERE default_agent_id GLOB 'personal-[0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f]';

UPDATE sessions
SET agent_id = 'assistant-' || substr(agent_id, 10)
WHERE agent_id GLOB 'personal-[0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f]';

UPDATE external_agent_session_bindings
SET agent_id = 'assistant-' || substr(agent_id, 10)
WHERE agent_id GLOB 'personal-[0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f]';

UPDATE browser_setup_runs
SET agent_id = 'assistant-' || substr(agent_id, 10)
WHERE agent_id GLOB 'personal-[0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f]';

UPDATE tasks
SET delegate_agent_id = 'assistant-' || substr(delegate_agent_id, 10)
WHERE delegate_agent_id GLOB 'personal-[0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f]';

UPDATE task_sessions
SET agent_id = 'assistant-' || substr(agent_id, 10)
WHERE agent_id GLOB 'personal-[0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f]';

UPDATE task_conversation_state
SET current_executor_agent_id = 'assistant-' || substr(current_executor_agent_id, 10)
WHERE current_executor_agent_id GLOB 'personal-[0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f]';

UPDATE task_handoff_snapshots
SET from_agent_id = 'assistant-' || substr(from_agent_id, 10)
WHERE from_agent_id GLOB 'personal-[0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f]';

UPDATE task_handoff_snapshots
SET to_agent_id = 'assistant-' || substr(to_agent_id, 10)
WHERE to_agent_id GLOB 'personal-[0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f]';

UPDATE task_main_agent_links
SET agent_id = 'assistant-' || substr(agent_id, 10)
WHERE agent_id GLOB 'personal-[0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f]';

UPDATE task_allocations
SET selected_agent_id = 'assistant-' || substr(selected_agent_id, 10)
WHERE selected_agent_id GLOB 'personal-[0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f]';

UPDATE agent_selection_records
SET selected_agent_id = 'assistant-' || substr(selected_agent_id, 10)
WHERE selected_agent_id GLOB 'personal-[0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f]';

UPDATE assistant_requests
SET executor_agent_id = 'assistant-' || substr(executor_agent_id, 10)
WHERE executor_agent_id GLOB 'personal-[0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f]';

UPDATE observation_routines
SET agent_id = 'assistant-' || substr(agent_id, 10)
WHERE agent_id GLOB 'personal-[0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f]';

UPDATE home_followups
SET agent_id = 'assistant-' || substr(agent_id, 10)
WHERE agent_id GLOB 'personal-[0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f]';

UPDATE work_discovery_runs
SET agent_id = 'assistant-' || substr(agent_id, 10)
WHERE agent_id GLOB 'personal-[0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f]';

UPDATE knowledge_items
SET source_agent_id = 'assistant-' || substr(source_agent_id, 10)
WHERE source_agent_id GLOB 'personal-[0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f]';

UPDATE connector_learning_jobs
SET agent_id = 'assistant-' || substr(agent_id, 10)
WHERE agent_id GLOB 'personal-[0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f]';

UPDATE memory_source_learning_jobs
SET agent_id = 'assistant-' || substr(agent_id, 10)
WHERE agent_id GLOB 'personal-[0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f]';

UPDATE connector_execution_audit
SET agent_id = 'assistant-' || substr(agent_id, 10)
WHERE agent_id GLOB 'personal-[0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f]';

UPDATE connector_approvals
SET agent_id = 'assistant-' || substr(agent_id, 10)
WHERE agent_id GLOB 'personal-[0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f]';

UPDATE ai_usage_events
SET agent_id = 'assistant-' || substr(agent_id, 10)
WHERE agent_id GLOB 'personal-[0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f]';

-- Rewrite personal-<12hex> inside allowed_agent_ids_json arrays
UPDATE user_assertions
SET allowed_agent_ids_json = (
  SELECT json_group_array(
    CASE WHEN value GLOB 'personal-[0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f]'
      THEN 'assistant-' || substr(value, 10) ELSE value END
  )
  FROM json_each(user_assertions.allowed_agent_ids_json)
)
WHERE allowed_agent_ids_json LIKE '%"personal-%';

UPDATE understanding_consent_receipts
SET allowed_agent_ids_json = (
  SELECT json_group_array(
    CASE WHEN value GLOB 'personal-[0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f]'
      THEN 'assistant-' || substr(value, 10) ELSE value END
  )
  FROM json_each(understanding_consent_receipts.allowed_agent_ids_json)
)
WHERE allowed_agent_ids_json LIKE '%"personal-%';

UPDATE connector_installations
SET allowed_agent_ids_json = (
  SELECT json_group_array(
    CASE WHEN value GLOB 'personal-[0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f]'
      THEN 'assistant-' || substr(value, 10) ELSE value END
  )
  FROM json_each(connector_installations.allowed_agent_ids_json)
)
WHERE allowed_agent_ids_json LIKE '%"personal-%';

UPDATE connector_accounts
SET allowed_agent_ids_json = (
  SELECT json_group_array(
    CASE WHEN value GLOB 'personal-[0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f]'
      THEN 'assistant-' || substr(value, 10) ELSE value END
  )
  FROM json_each(connector_accounts.allowed_agent_ids_json)
)
WHERE allowed_agent_ids_json LIKE '%"personal-%';

-- 5. Rewrite persisted JSON flags and enum values
UPDATE sessions
SET custom_data_json = json_remove(custom_data_json, '$.personalRead')
WHERE json_valid(custom_data_json)
  AND json_type(custom_data_json, '$.personalRead') IS NOT NULL;

UPDATE sessions
SET custom_data_json = json_set(
  json_remove(custom_data_json, '$.personalAgent'),
  '$.assistant',
  CASE WHEN json_extract(custom_data_json, '$.personalAgent') = 1 THEN json('true') ELSE json('false') END
)
WHERE json_valid(custom_data_json)
  AND json_type(custom_data_json, '$.personalAgent') IS NOT NULL;

UPDATE automations
SET action_json = json_set(
  action_json,
  '$.kind', 'assistant_task',
  '$.agentId',
  CASE WHEN json_extract(action_json, '$.agentId') GLOB 'personal-[0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f]'
    THEN 'assistant-' || substr(json_extract(action_json, '$.agentId'), 10)
    ELSE json_extract(action_json, '$.agentId') END
)
WHERE json_valid(action_json)
  AND json_extract(action_json, '$.kind') = 'personal_task';

UPDATE automations
SET action_json = json_set(action_json, '$.capability', 'proactivity.tick')
WHERE json_valid(action_json)
  AND json_extract(action_json, '$.capability') = 'personal.proactivity.tick';

UPDATE automations
SET management_json = json_set(management_json, '$.owner', 'assistant')
WHERE management_json IS NOT NULL
  AND json_valid(management_json)
  AND json_extract(management_json, '$.owner') = 'personal-agent';

UPDATE automations
SET action_json = json_set(action_json, '$.agentId', 'assistant-' || substr(json_extract(action_json, '$.agentId'), 10))
WHERE json_valid(action_json)
  AND json_extract(action_json, '$.agentId') GLOB 'personal-[0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f]';

UPDATE automation_runs
SET action_snapshot_json = json_set(
  action_snapshot_json,
  '$.kind', 'assistant_task',
  '$.agentId',
  CASE WHEN json_extract(action_snapshot_json, '$.agentId') GLOB 'personal-[0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f]'
    THEN 'assistant-' || substr(json_extract(action_snapshot_json, '$.agentId'), 10)
    ELSE json_extract(action_snapshot_json, '$.agentId') END
)
WHERE json_valid(action_snapshot_json)
  AND json_extract(action_snapshot_json, '$.kind') = 'personal_task';

UPDATE automation_runs
SET action_snapshot_json = json_set(action_snapshot_json, '$.capability', 'proactivity.tick')
WHERE json_valid(action_snapshot_json)
  AND json_extract(action_snapshot_json, '$.capability') = 'personal.proactivity.tick';

UPDATE automation_runs
SET action_snapshot_json = json_set(action_snapshot_json, '$.agentId', 'assistant-' || substr(json_extract(action_snapshot_json, '$.agentId'), 10))
WHERE json_valid(action_snapshot_json)
  AND json_extract(action_snapshot_json, '$.agentId') GLOB 'personal-[0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f]';

UPDATE context_snapshots
SET relationship_policy_json = json_set(relationship_policy_json, '$.kind', 'assistant_task_handoff')
WHERE json_valid(relationship_policy_json)
  AND json_extract(relationship_policy_json, '$.kind') = 'personal_task_handoff';

UPDATE transcript_entries
SET payload_json = json_set(payload_json, '$.customType', 'proactive_message')
WHERE json_valid(payload_json)
  AND json_extract(payload_json, '$.customType') = 'personal_proactive_message';

UPDATE notification_events
SET target_json = json_set(
  json_remove(target_json, '$.personal'),
  '$.assistant',
  CASE WHEN json_extract(target_json, '$.personal') = 1 THEN json('true') ELSE json('false') END
)
WHERE json_valid(target_json)
  AND json_type(target_json, '$.personal') IS NOT NULL;
