-- Clear legacy Personal Agent lockdowns (toolAllowlist, empty skills override, shipped instructions)
-- so existing Personal Agents run with the unified standard Agent runtime.
UPDATE agents
SET overrides_json = json_remove(overrides_json, '$.toolAllowlist', '$.skills'),
    profile_json = CASE
      WHEN profile_json IS NOT NULL THEN json_remove(profile_json, '$.instructions')
      ELSE profile_json
    END,
    revision = revision + 1
WHERE id LIKE 'personal-%'
  AND deleted_at IS NULL;
