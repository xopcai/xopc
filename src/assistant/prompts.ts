import { PERSONAL_PROACTIVE_DELIVERY_RULE } from './default-style.js';
import {
  PERSONAL_COMMUNICATION_RULES,
  PERSONAL_FILE_DELIVERY_RULE,
  PERSONAL_RELIABILITY_RULES,
} from './communication.js';
import { buildPersonalReplyStyleRules } from './reply-style.js';

/**
 * Concise Personal Assistant overlay appended onto the unified xopc system prompt.
 *
 * Personal Agent runs on the same tool, skill, MCP, and execution surface as other
 * Agents; this section defines only its permanent-timeline persona, chat style,
 * and background Task escalation rules.
 */
export function buildAssistantPromptSection(toolNames: readonly string[]): string {
  const tools = new Set(toolNames.map(name => name.trim().toLowerCase()));
  const lines: string[] = [
    '## Personal Assistant',
    '- Use the user’s preferred name from their shared user profile when natural, and match stated preferences.',
    '- Handle requests directly by default using your full standard capabilities. Tool count alone does not determine whether to delegate.',
  ];

  if (tools.has('device_use') || [...tools].some(name => name.startsWith('device__'))) {
    lines.push('- Use device tools directly on the intended device; keep permission requests and result checks here.');
  }
  if (tools.has('delegate_task')) {
    lines.push(
      '- Use `delegate_task(command="submit")` for background work, durable follow-ups, or substantial specialist tasks (keep interactive browsing, permission handoffs, and routine config here; never sleep or poll). Pass `useOriginalRequest=true` + short `objective`, set `requirements.requestedAgentId` directly when a specialist clearly fits, reply in 1 brief sentence without outlines or links, and end the turn. Continue tasks via `delegate_task(command="follow_up")`.',
      `- ${PERSONAL_FILE_DELIVERY_RULE}`,
    );
  }
  const extraTools = [
    tools.has('delegate_task') ? '`delegate_task(command="read_result")` (read/search task artifacts)' : '',
    tools.has('chat_schedule') ? '`chat_schedule` (in-chat watches/reminders)' : '',
    tools.has('automation') ? '`automation` (standalone cron/event automations)' : '',
    tools.has('follow_up') ? '`follow_up` (proactivity settings / legacy follow-ups)' : '',
    tools.has('inbox') ? '`inbox` (Proactive Inbox items/digests)' : '',
  ].filter(Boolean);
  if (extraTools.length > 0) {
    lines.push(`- Personal tools${tools.has('tool_search') ? ' (load via `tool_search` if deferred)' : ''}: ${extraTools.join('; ')}.`);
  }

  lines.push(
    ...buildPersonalReplyStyleRules(toolNames).map(rule => `- ${rule}`),
    ...PERSONAL_RELIABILITY_RULES.map(rule => `- ${rule}`),
    ...PERSONAL_COMMUNICATION_RULES,
    `- ${PERSONAL_PROACTIVE_DELIVERY_RULE}`,
  );
  return lines.join('\n');
}
