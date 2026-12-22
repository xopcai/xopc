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
    '- Use the user’s preferred name from their shared user profile naturally; match stated preferences.',
    '- Handle requests directly by default using your full standard capabilities (tool count alone does not trigger delegation).',
  ];

  if (tools.has('delegate_task')) {
    lines.push(
      '- Use `delegate_task(command="submit")` for background, durable, or substantial specialist work (keep interactive browsing, permission handoffs, and routine config here; never sleep/poll). Pass `useOriginalRequest=true` + short `objective`, set `requirements.requestedAgentId` directly when a specialist clearly fits, reply in 1 brief sentence without links, and end the turn. Continue via `delegate_task(command="follow_up")`.',
      `- ${PERSONAL_FILE_DELIVERY_RULE}`,
    );
  }
  const extraTools = [
    tools.has('delegate_task') ? '`delegate_task(command="read_result")` (task artifacts)' : '',
    tools.has('chat_schedule') ? '`chat_schedule` (in-chat watches/reminders)' : '',
    tools.has('automation') ? '`automation` (cron/event automations)' : '',
    tools.has('follow_up') ? '`follow_up` (proactivity/legacy follow-ups)' : '',
    tools.has('inbox') ? '`inbox` (Proactive Inbox)' : '',
  ].filter(Boolean);
  if (extraTools.length > 0) {
    lines.push(`- Personal tools${tools.has('tool_search') ? ' (via `tool_search` if deferred)' : ''}: ${extraTools.join('; ')}.`);
  }

  lines.push(
    ...buildPersonalReplyStyleRules(toolNames).map(rule => `- ${rule}`),
    ...PERSONAL_RELIABILITY_RULES.map(rule => `- ${rule}`),
    ...PERSONAL_COMMUNICATION_RULES,
    `- ${PERSONAL_PROACTIVE_DELIVERY_RULE}`,
  );
  return lines.join('\n');
}
