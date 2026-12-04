-- Finish retiring persisted `personal.*` automation capabilities, system automation IDs,
-- durable_state namespaces, automation run snapshots, and handoff/result metadata.
-- Idempotent for databases upgrading from both v300 and v301.

-- 1. Automations: capability, kind, agentId, management owner, and system automation ID
UPDATE automations
SET action_json = json_set(action_json, '$.capability', 'proactivity.tick')
WHERE json_valid(action_json)
  AND json_extract(action_json, '$.capability') = 'personal.proactivity.tick';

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
SET action_json = json_set(action_json, '$.agentId', 'assistant-' || substr(json_extract(action_json, '$.agentId'), 10))
WHERE json_valid(action_json)
  AND json_extract(action_json, '$.agentId') GLOB 'personal-[0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f]';

UPDATE automations
SET management_json = json_set(management_json, '$.owner', 'assistant')
WHERE management_json IS NOT NULL
  AND json_valid(management_json)
  AND json_extract(management_json, '$.owner') = 'personal-agent';

UPDATE automations
SET management_json = json_set(management_json, '$.owner', 'proactivity')
WHERE management_json IS NOT NULL
  AND json_valid(management_json)
  AND json_extract(management_json, '$.owner') = 'personal-proactivity';

UPDATE automations
SET automation_id = 'system-proactivity'
WHERE automation_id = 'system-personal-proactivity'
  AND NOT EXISTS (SELECT 1 FROM automations WHERE automation_id = 'system-proactivity');

DELETE FROM automations
WHERE automation_id = 'system-personal-proactivity'
  AND EXISTS (SELECT 1 FROM automations WHERE automation_id = 'system-proactivity');

-- 2. Automation runs, events, requests, deliveries, and routines
UPDATE automation_runs
SET automation_id = 'system-proactivity'
WHERE automation_id = 'system-personal-proactivity';

UPDATE automation_runs
SET action_snapshot_json = json_set(action_snapshot_json, '$.capability', 'proactivity.tick')
WHERE json_valid(action_snapshot_json)
  AND json_extract(action_snapshot_json, '$.capability') = 'personal.proactivity.tick';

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
SET action_snapshot_json = json_set(action_snapshot_json, '$.agentId', 'assistant-' || substr(json_extract(action_snapshot_json, '$.agentId'), 10))
WHERE json_valid(action_snapshot_json)
  AND json_extract(action_snapshot_json, '$.agentId') GLOB 'personal-[0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f]';

UPDATE automation_run_events
SET automation_id = 'system-proactivity'
WHERE automation_id = 'system-personal-proactivity';

UPDATE OR IGNORE automation_event_deliveries
SET automation_id = 'system-proactivity'
WHERE automation_id = 'system-personal-proactivity';

DELETE FROM automation_event_deliveries
WHERE automation_id = 'system-personal-proactivity';

UPDATE OR IGNORE automation_deleted_revisions
SET automation_id = 'system-proactivity'
WHERE automation_id = 'system-personal-proactivity';

DELETE FROM automation_deleted_revisions
WHERE automation_id = 'system-personal-proactivity';

UPDATE observation_routines
SET automation_id = 'system-proactivity'
WHERE automation_id = 'system-personal-proactivity';

UPDATE automation_run_requests
SET automation_json = json_set(automation_json, '$.id', 'system-proactivity')
WHERE json_valid(automation_json)
  AND json_extract(automation_json, '$.id') = 'system-personal-proactivity';

UPDATE automation_run_requests
SET automation_json = json_set(automation_json, '$.action.capability', 'proactivity.tick')
WHERE json_valid(automation_json)
  AND json_extract(automation_json, '$.action.capability') = 'personal.proactivity.tick';

UPDATE automation_run_requests
SET automation_json = json_set(automation_json, '$.action.kind', 'assistant_task')
WHERE json_valid(automation_json)
  AND json_extract(automation_json, '$.action.kind') = 'personal_task';

UPDATE automation_run_requests
SET automation_json = json_set(automation_json, '$.action.agentId', 'assistant-' || substr(json_extract(automation_json, '$.action.agentId'), 10))
WHERE json_valid(automation_json)
  AND json_extract(automation_json, '$.action.agentId') GLOB 'personal-[0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f]';

UPDATE automation_run_requests
SET automation_json = json_set(automation_json, '$.management.owner', 'assistant')
WHERE json_valid(automation_json)
  AND json_extract(automation_json, '$.management.owner') = 'personal-agent';

UPDATE automation_run_requests
SET automation_json = json_set(automation_json, '$.management.owner', 'proactivity')
WHERE json_valid(automation_json)
  AND json_extract(automation_json, '$.management.owner') = 'personal-proactivity';

-- 3. Durable state namespaces
UPDATE OR IGNORE durable_state SET namespace = 'proactivity' WHERE namespace = 'personal-proactivity';
DELETE FROM durable_state WHERE namespace = 'personal-proactivity';

UPDATE OR IGNORE durable_state SET namespace = 'proactivity-budget' WHERE namespace = 'personal-proactivity-budget';
DELETE FROM durable_state WHERE namespace = 'personal-proactivity-budget';

UPDATE OR IGNORE durable_state SET namespace = 'proactivity-messages' WHERE namespace = 'personal-proactivity-messages';
DELETE FROM durable_state WHERE namespace = 'personal-proactivity-messages';

-- 4. Context handoffs & task outcome hashes
UPDATE context_snapshots
SET relationship_policy_json = json_set(relationship_policy_json, '$.kind', 'assistant_task_handoff')
WHERE json_valid(relationship_policy_json)
  AND json_extract(relationship_policy_json, '$.kind') = 'personal_task_handoff';

UPDATE task_run_outcomes
SET outcome_json = json_set(
  json_remove(outcome_json, '$.personalResultHash'),
  '$.taskResultHash',
  json_extract(outcome_json, '$.personalResultHash')
)
WHERE json_valid(outcome_json)
  AND json_type(outcome_json, '$.personalResultHash') IS NOT NULL;
