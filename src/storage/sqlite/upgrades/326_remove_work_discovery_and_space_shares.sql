-- Retire Work Discovery (/onboarding/workspace, project understanding, manual scan runs)
-- and Living Spaces guest sharing (local_app_shares).

-- 1. Drop retired work-discovery & space-share tables (child tables first)
DROP TABLE IF EXISTS work_understanding_evidence;
DROP TABLE IF EXISTS work_understanding_investigations;
DROP TABLE IF EXISTS work_discovery_feedback;
DROP TABLE IF EXISTS work_discovery_runs;
DROP TABLE IF EXISTS work_discovery_onboarding;

DROP TABLE IF EXISTS local_app_shares;

-- 2. Remove retired work_discovery notification events & deliveries
DELETE FROM notification_deliveries
WHERE event_id IN (
  SELECT event_id FROM notification_events
  WHERE event_type IN ('work_discovery.completed', 'work_discovery.failed')
     OR (json_valid(target_json) AND json_extract(target_json, '$.kind') = 'work_discovery')
);

DELETE FROM notification_acknowledgements
WHERE event_id IN (
  SELECT event_id FROM notification_events
  WHERE event_type IN ('work_discovery.completed', 'work_discovery.failed')
     OR (json_valid(target_json) AND json_extract(target_json, '$.kind') = 'work_discovery')
);

DELETE FROM notification_events
WHERE event_type IN ('work_discovery.completed', 'work_discovery.failed')
   OR (json_valid(target_json) AND json_extract(target_json, '$.kind') = 'work_discovery');
