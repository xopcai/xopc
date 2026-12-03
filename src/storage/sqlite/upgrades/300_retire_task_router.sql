-- Retire the hidden task-router agent and remove retired task_dispatcher purpose values
-- (Personal Agent selects specialists directly; allocation is deterministic).
UPDATE agents
SET enabled = 0,
    deleted_at = COALESCE(deleted_at, CAST(strftime('%s', 'now') AS INTEGER) * 1000),
    overrides_json = json_remove(overrides_json, '$.purpose'),
    revision = revision + 1
WHERE id = 'task-router'
  AND (deleted_at IS NULL OR json_extract(overrides_json, '$.purpose') = 'task_dispatcher');

UPDATE agents
SET overrides_json = json_remove(overrides_json, '$.purpose'),
    revision = revision + 1
WHERE json_extract(overrides_json, '$.purpose') = 'task_dispatcher';
