-- Dedicated structured table for explicit owner profile fields, decoupled from legacy `user_assertions`.

CREATE TABLE user_profile_fields (
  principal_id TEXT NOT NULL DEFAULT 'local-owner',
  field TEXT NOT NULL CHECK (field IN ('callName', 'role', 'pronouns', 'timezone', 'locale')),
  value TEXT NOT NULL,
  observed_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (principal_id, field)
);

INSERT OR IGNORE INTO user_profile_fields (principal_id, field, value, observed_at, updated_at)
SELECT
  s.principal_id,
  CASE s.predicate
    WHEN 'identity.call_name' THEN 'callName'
    WHEN 'identity.role' THEN 'role'
    WHEN 'identity.pronouns' THEN 'pronouns'
    WHEN 'preference.timezone' THEN 'timezone'
    WHEN 'preference.locale' THEN 'locale'
  END AS field,
  TRIM(json_extract(a.value_json, '$')) AS value,
  a.observed_at,
  a.recorded_at
FROM user_assertions a
JOIN user_assertion_slots s ON s.slot_id = a.slot_id
WHERE s.subject_type = 'user'
  AND s.subject_id = 'self'
  AND s.scope_type = 'global'
  AND s.scope_id IS NULL
  AND s.predicate IN ('identity.call_name', 'identity.role', 'identity.pronouns', 'preference.timezone', 'preference.locale')
  AND a.status = 'active'
  AND a.authority = 'user_explicit'
  AND json_type(a.value_json) = 'text'
  AND TRIM(json_extract(a.value_json, '$')) <> ''
ORDER BY a.recorded_at DESC;
