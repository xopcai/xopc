-- Unify legacy assistant_task automations into standard user agent automations.

UPDATE automations
SET
  action_json = json_object(
    'kind', 'agent',
    'agentId', json_extract(action_json, '$.agentId'),
    'instruction', json_extract(action_json, '$.instruction')
  ),
  management_json = CASE
    WHEN json_extract(management_json, '$.owner') = 'assistant' THEN NULL
    ELSE management_json
  END
WHERE json_extract(action_json, '$.kind') = 'assistant_task';

UPDATE automations
SET management_json = NULL
WHERE json_extract(management_json, '$.owner') = 'assistant';

UPDATE automation_runs
SET action_snapshot_json = json_object(
  'kind', 'agent',
  'agentId', json_extract(action_snapshot_json, '$.agentId'),
  'instruction', json_extract(action_snapshot_json, '$.instruction')
)
WHERE json_extract(action_snapshot_json, '$.kind') = 'assistant_task';

UPDATE automation_run_requests
SET automation_json = CASE
  WHEN json_extract(automation_json, '$.management.owner') = 'assistant' THEN
    json_remove(
      json_set(
        automation_json,
        '$.action',
        json_object(
          'kind', 'agent',
          'agentId', json_extract(automation_json, '$.action.agentId'),
          'instruction', json_extract(automation_json, '$.action.instruction')
        )
      ),
      '$.management'
    )
  ELSE
    json_set(
      automation_json,
      '$.action',
      json_object(
        'kind', 'agent',
        'agentId', json_extract(automation_json, '$.action.agentId'),
        'instruction', json_extract(automation_json, '$.action.instruction')
      )
    )
END
WHERE json_extract(automation_json, '$.action.kind') = 'assistant_task';

UPDATE sessions
SET custom_data_json = json_remove(custom_data_json, '$.automationSetup.personal')
WHERE custom_data_json IS NOT NULL
  AND json_valid(custom_data_json)
  AND json_extract(custom_data_json, '$.automationSetup.personal') IS NOT NULL;
