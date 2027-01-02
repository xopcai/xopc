import { SESSION_SOURCE_CHANNELS, SIDEBAR_CHANNEL_IDS } from '@xopcai/gateway-contract';

// Keep these CASE expressions aligned with resolveSessionIdentity; repository tests
// verify the same fixtures through both paths. Values here are static, never query input.
const custom = (key: string) => `json_extract(CASE WHEN json_valid(s.custom_data_json) THEN s.custom_data_json ELSE '{}' END, '$.${key}')`;
const channel = 'LOWER(TRIM(s.source_channel))';

export const SESSION_SOURCE_SQL = `(CASE
  WHEN s.session_type = 'heartbeat' THEN 'system'
  WHEN ${custom('origin')} = 'automation' OR ${custom('triggerSource')} = 'automation' OR s.session_type = 'cron' THEN 'automation'
  WHEN ${custom('createdSurface')} = 'browser_extension' THEN 'browser'
  ${Object.entries(SESSION_SOURCE_CHANNELS).map(([name, aliases]) =>
    `WHEN ${channel} IN (${aliases.map((alias) => `'${alias}'`).join(',')}) THEN '${name}'`).join('\n  ')}
  ELSE 'other' END)`;

export const SESSION_PURPOSE_SQL = `(CASE
  WHEN ${SESSION_SOURCE_SQL} = 'system' THEN 'system'
  WHEN s.session_type = 'subagent' THEN 'subagent'
  WHEN ${SESSION_SOURCE_SQL} = 'automation' THEN 'automation'
  ELSE 'chat' END)`;

export const SESSION_IS_AUTOMATION_SETUP_SQL = `(CASE WHEN json_valid(s.custom_data_json) THEN json_type(s.custom_data_json, '$.automationSetup') = 'object' ELSE 0 END)`;

export const SESSION_HAS_ACTIVE_SCHEDULE_SQL = `EXISTS (
  SELECT 1 FROM chat_schedules cs
  WHERE cs.conversation_id = s.conversation_id AND cs.status = 'active'
)`;

export const SESSION_IS_AUTOMATION_OR_SCHEDULED_SQL = `(${SESSION_SOURCE_SQL} = 'automation' OR ${SESSION_IS_AUTOMATION_SETUP_SQL} OR ${SESSION_HAS_ACTIVE_SCHEDULE_SQL})`;

export const SESSION_IS_CHAT_ONLY_SQL = `(${SESSION_SOURCE_SQL} != 'automation' AND NOT ${SESSION_IS_AUTOMATION_SETUP_SQL})`;

export const SESSION_IS_CHANNEL_CHAT_SQL = `(${channel} IN (${SIDEBAR_CHANNEL_IDS.map(id => `'${id}'`).join(',')})
  AND ${SESSION_PURPOSE_SQL} = 'chat' AND ${SESSION_SOURCE_SQL} != 'browser' AND NOT COALESCE(${SESSION_IS_AUTOMATION_SETUP_SQL}, 0))`;
