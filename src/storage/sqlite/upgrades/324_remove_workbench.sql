-- Retire Workbench (/work), Home Intelligence (advisor, observation, routines, continuing goals),
-- workbench notification targets, and workbench mobile tab layout entries.

-- 1. Drop retired workbench & home-intelligence tables (child tables first)
DROP TABLE IF EXISTS home_followup_operations;
DROP TABLE IF EXISTS home_followup_steps;
DROP TABLE IF EXISTS home_followups;

DROP TABLE IF EXISTS observation_routine_operations;
DROP TABLE IF EXISTS observation_routine_executions;
DROP TABLE IF EXISTS observation_methods;
DROP TABLE IF EXISTS observation_routines;

DROP TABLE IF EXISTS home_observation_analysis_sources;
DROP TABLE IF EXISTS home_observation_operations;
DROP TABLE IF EXISTS home_observation_trials;
DROP TABLE IF EXISTS home_observation_feedback;
DROP TABLE IF EXISTS home_observation_entries;
DROP TABLE IF EXISTS home_observation_cursors;
DROP TABLE IF EXISTS home_observation_topics;
DROP TABLE IF EXISTS home_observation_sessions;

DROP TABLE IF EXISTS home_opportunity_feedback;
DROP TABLE IF EXISTS home_opportunity_projections;
DROP TABLE IF EXISTS home_advice_generations;

DROP TABLE IF EXISTS home_attention_acknowledgements;

-- 2. Remove retired workbench / home-intelligence automations, deliveries, and run history
DELETE FROM automation_event_deliveries
WHERE automation_id = 'system-home-advisor-refresh'
   OR automation_id IN (
     SELECT automation_id FROM automations
     WHERE automation_id = 'system-home-advisor-refresh'
        OR (json_valid(action_json) AND (
          json_extract(action_json, '$.kind') = 'routine'
          OR json_extract(action_json, '$.capability') = 'home.advisor.refresh'
        ))
   )
   OR run_id IN (
     SELECT run_id FROM automation_runs
     WHERE automation_id = 'system-home-advisor-refresh'
        OR (json_valid(action_snapshot_json) AND (
          json_extract(action_snapshot_json, '$.kind') = 'routine'
          OR json_extract(action_snapshot_json, '$.capability') = 'home.advisor.refresh'
        ))
   );

DELETE FROM automation_result_deliveries
WHERE run_id IN (
  SELECT run_id FROM automation_runs
  WHERE automation_id = 'system-home-advisor-refresh'
     OR automation_id IN (
       SELECT automation_id FROM automations
       WHERE automation_id = 'system-home-advisor-refresh'
          OR (json_valid(action_json) AND (
            json_extract(action_json, '$.kind') = 'routine'
            OR json_extract(action_json, '$.capability') = 'home.advisor.refresh'
          ))
     )
     OR (json_valid(action_snapshot_json) AND (
       json_extract(action_snapshot_json, '$.kind') = 'routine'
       OR json_extract(action_snapshot_json, '$.capability') = 'home.advisor.refresh'
     ))
);

DELETE FROM automation_results
WHERE run_id IN (
  SELECT run_id FROM automation_runs
  WHERE automation_id = 'system-home-advisor-refresh'
     OR automation_id IN (
       SELECT automation_id FROM automations
       WHERE automation_id = 'system-home-advisor-refresh'
          OR (json_valid(action_json) AND (
            json_extract(action_json, '$.kind') = 'routine'
            OR json_extract(action_json, '$.capability') = 'home.advisor.refresh'
          ))
     )
     OR (json_valid(action_snapshot_json) AND (
       json_extract(action_snapshot_json, '$.kind') = 'routine'
       OR json_extract(action_snapshot_json, '$.capability') = 'home.advisor.refresh'
     ))
);

DELETE FROM automation_run_events
WHERE automation_id = 'system-home-advisor-refresh'
   OR automation_id IN (
     SELECT automation_id FROM automations
     WHERE automation_id = 'system-home-advisor-refresh'
        OR (json_valid(action_json) AND (
          json_extract(action_json, '$.kind') = 'routine'
          OR json_extract(action_json, '$.capability') = 'home.advisor.refresh'
        ))
   )
   OR run_id IN (
     SELECT run_id FROM automation_runs
     WHERE automation_id = 'system-home-advisor-refresh'
        OR (json_valid(action_snapshot_json) AND (
          json_extract(action_snapshot_json, '$.kind') = 'routine'
          OR json_extract(action_snapshot_json, '$.capability') = 'home.advisor.refresh'
        ))
   );

DELETE FROM automation_run_requests
WHERE run_id IN (
  SELECT run_id FROM automation_runs
  WHERE automation_id = 'system-home-advisor-refresh'
     OR automation_id IN (
       SELECT automation_id FROM automations
       WHERE automation_id = 'system-home-advisor-refresh'
          OR (json_valid(action_json) AND (
            json_extract(action_json, '$.kind') = 'routine'
            OR json_extract(action_json, '$.capability') = 'home.advisor.refresh'
          ))
     )
     OR (json_valid(action_snapshot_json) AND (
       json_extract(action_snapshot_json, '$.kind') = 'routine'
       OR json_extract(action_snapshot_json, '$.capability') = 'home.advisor.refresh'
     ))
)
   OR (json_valid(automation_json) AND (
     json_extract(automation_json, '$.id') = 'system-home-advisor-refresh'
     OR json_extract(automation_json, '$.action.kind') = 'routine'
     OR json_extract(automation_json, '$.action.capability') = 'home.advisor.refresh'
   ));

DELETE FROM automation_runs
WHERE automation_id = 'system-home-advisor-refresh'
   OR automation_id IN (
     SELECT automation_id FROM automations
     WHERE automation_id = 'system-home-advisor-refresh'
        OR (json_valid(action_json) AND (
          json_extract(action_json, '$.kind') = 'routine'
          OR json_extract(action_json, '$.capability') = 'home.advisor.refresh'
        ))
   )
   OR (json_valid(action_snapshot_json) AND (
     json_extract(action_snapshot_json, '$.kind') = 'routine'
     OR json_extract(action_snapshot_json, '$.capability') = 'home.advisor.refresh'
   ));

DELETE FROM automations
WHERE automation_id = 'system-home-advisor-refresh'
   OR (json_valid(action_json) AND (
     json_extract(action_json, '$.kind') = 'routine'
     OR json_extract(action_json, '$.capability') = 'home.advisor.refresh'
   ));

-- 3. Remove retired home.opportunity / home-target notifications
DELETE FROM notification_deliveries
WHERE event_id IN (
  SELECT event_id FROM notification_events
  WHERE event_type = 'home.opportunity'
     OR (json_valid(target_json) AND json_extract(target_json, '$.kind') = 'home')
);

DELETE FROM notification_acknowledgements
WHERE event_id IN (
  SELECT event_id FROM notification_events
  WHERE event_type = 'home.opportunity'
     OR (json_valid(target_json) AND json_extract(target_json, '$.kind') = 'home')
);

DELETE FROM notification_events
WHERE event_type = 'home.opportunity'
   OR (json_valid(target_json) AND json_extract(target_json, '$.kind') = 'home');

-- 4. Retire workbench follow-ups without delivering them through another surface.
UPDATE proactive_wakeups
SET status = 'cancelled', lease_token = NULL, lease_until = 0
WHERE status IN ('pending', 'evaluating')
  AND thread_id IN (SELECT id FROM proactive_attention_threads WHERE destination = 'workbench');

UPDATE proactive_outreach
SET state = 'cancelled'
WHERE (state IN ('decided', 'ready') OR (state = 'published' AND notified_at IS NULL))
  AND (destination = 'workbench' OR thread_id IN (
    SELECT id FROM proactive_attention_threads WHERE destination = 'workbench'
  ));

UPDATE proactive_attention_threads
SET destination = NULL,
    terminal_reason = CASE WHEN status IN ('candidate', 'active', 'paused') THEN 'stopped' ELSE terminal_reason END,
    status = CASE WHEN status IN ('candidate', 'active', 'paused') THEN 'completed' ELSE status END,
    next_check_at = NULL
WHERE destination = 'workbench';

-- 5. Strip retired 'workbench' tab token from persisted mobile space layout settings
UPDATE space_layout_settings
SET replaced_mobile_tabs_json = COALESCE(
  (
    SELECT json_group_array(value)
    FROM json_each(space_layout_settings.replaced_mobile_tabs_json)
    WHERE value != 'workbench'
  ),
  '[]'
)
WHERE json_valid(replaced_mobile_tabs_json)
  AND json_type(replaced_mobile_tabs_json) = 'array'
  AND replaced_mobile_tabs_json LIKE '%workbench%';

UPDATE space_layout_settings
SET mobile_tab_order_json = COALESCE(
  (
    SELECT json_group_array(value)
    FROM json_each(space_layout_settings.mobile_tab_order_json)
    WHERE value != 'workbench'
  ),
  '[]'
)
WHERE json_valid(mobile_tab_order_json)
  AND json_type(mobile_tab_order_json) = 'array'
  AND mobile_tab_order_json LIKE '%workbench%';

-- Clear retired home widget projections and prune presentation rows that held nothing else
UPDATE local_app_presentation
SET widget_projection_json = NULL
WHERE widget_projection_json IS NOT NULL;

DELETE FROM local_app_presentation
WHERE desktop_pin_order IS NULL
  AND mobile_pin_slot IS NULL
  AND (schedule_json IS NULL OR schedule_json = '[]');

-- 6. Remove retired home-intelligence durable state and its attention receipts.
DELETE FROM durable_state
WHERE namespace = 'home.prepared-drafts';

DELETE FROM durable_state
WHERE namespace = 'proactive.consumed-items'
  AND json_valid(payload)
  AND json_extract(payload, '$.surface') = 'workbench';
