-- Remove retired local Note and Session snapshot share records from durable_state.
-- Notes and Sessions are now published exclusively via the dedicated xopc-share service.

DELETE FROM durable_state
WHERE namespace = 'shares'
  AND json_extract(payload, '$.kind') IN ('note', 'session');

DELETE FROM note_deletion_cleanup
WHERE kind = 'share';
