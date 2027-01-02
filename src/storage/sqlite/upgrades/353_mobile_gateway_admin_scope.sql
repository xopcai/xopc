-- Grant gateway.admin to active paired mobile devices (iOS, Android, HarmonyOS).
UPDATE devices
SET scopes_json = json_insert(scopes_json, '$[#]', 'gateway.admin')
WHERE platform IN ('ios', 'android', 'harmonyos')
  AND revoked_at IS NULL
  AND json_valid(scopes_json)
  AND NOT EXISTS (
    SELECT 1 FROM json_each(devices.scopes_json) WHERE value = 'gateway.admin'
  );
