-- Retire built-in generic specialist agents (conductor, researcher, writer, data-analyst, creative).
-- Generic research, data analysis, writing, and creative workflows are now shared core capabilities
-- available directly to `main` (and any user/store-installed agent).
-- Store-installed agents (source_kind = 'store') are untouched.

-- 1. Repoint operational and foreign-key references to `main` whenever `main` exists.
UPDATE agent_catalog_settings
SET default_agent_id = 'main',
    revision = revision + 1
WHERE default_agent_id IN (
  SELECT id FROM agents
  WHERE id IN ('conductor', 'researcher', 'writer', 'data-analyst', 'creative')
    AND source_kind != 'store'
)
  AND EXISTS (SELECT 1 FROM agents WHERE id = 'main');

UPDATE agent_bindings
SET agent_id = 'main',
    revision = revision + 1
WHERE agent_id IN (
  SELECT id FROM agents
  WHERE id IN ('conductor', 'researcher', 'writer', 'data-analyst', 'creative')
    AND source_kind != 'store'
)
  AND EXISTS (SELECT 1 FROM agents WHERE id = 'main');

UPDATE agent_surface_defaults
SET agent_id = 'main',
    revision = revision + 1
WHERE agent_id IN (
  SELECT id FROM agents
  WHERE id IN ('conductor', 'researcher', 'writer', 'data-analyst', 'creative')
    AND source_kind != 'store'
)
  AND EXISTS (SELECT 1 FROM agents WHERE id = 'main');

UPDATE sessions
SET agent_id = 'main'
WHERE agent_id IN (
  SELECT id FROM agents
  WHERE id IN ('conductor', 'researcher', 'writer', 'data-analyst', 'creative')
    AND source_kind != 'store'
)
  AND EXISTS (SELECT 1 FROM agents WHERE id = 'main');

UPDATE projects
SET default_agent_id = 'main'
WHERE default_agent_id IN (
  SELECT id FROM agents
  WHERE id IN ('conductor', 'researcher', 'writer', 'data-analyst', 'creative')
    AND source_kind != 'store'
)
  AND EXISTS (SELECT 1 FROM agents WHERE id = 'main');

UPDATE tasks
SET delegate_agent_id = 'main'
WHERE phase != 'closed'
  AND delegate_agent_id IN (
    SELECT id FROM agents
    WHERE id IN ('conductor', 'researcher', 'writer', 'data-analyst', 'creative')
      AND source_kind != 'store'
  )
  AND EXISTS (SELECT 1 FROM agents WHERE id = 'main');

UPDATE automations
SET action_json = json_set(action_json, '$.agentId', 'main')
WHERE json_valid(action_json)
  AND json_extract(action_json, '$.agentId') IN (
    SELECT id FROM agents
    WHERE id IN ('conductor', 'researcher', 'writer', 'data-analyst', 'creative')
      AND source_kind != 'store'
  )
  AND EXISTS (SELECT 1 FROM agents WHERE id = 'main');

-- 2. Remove retired built-in agent rows that are no longer referenced by FK tables.
DELETE FROM agent_provisioning_jobs
WHERE agent_id IN (
  SELECT id FROM agents
  WHERE id IN ('conductor', 'researcher', 'writer', 'data-analyst', 'creative')
    AND source_kind != 'store'
)
  AND agent_id NOT IN (SELECT default_agent_id FROM agent_catalog_settings)
  AND agent_id NOT IN (SELECT agent_id FROM agent_bindings)
  AND agent_id NOT IN (SELECT agent_id FROM agent_surface_defaults);

DELETE FROM agents
WHERE id IN ('conductor', 'researcher', 'writer', 'data-analyst', 'creative')
  AND source_kind != 'store'
  AND id NOT IN (SELECT default_agent_id FROM agent_catalog_settings)
  AND id NOT IN (SELECT agent_id FROM agent_bindings)
  AND id NOT IN (SELECT agent_id FROM agent_surface_defaults);
