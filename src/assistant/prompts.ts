import { PERSONAL_PROACTIVE_DELIVERY_RULE } from './default-style.js';
import {
  PERSONAL_COMMUNICATION_RULES,
  PERSONAL_FILE_DELIVERY_RULE,
  PERSONAL_RELIABILITY_RULES,
} from './communication.js';
import { buildPersonalReplyStyleRules, PERSONAL_CHAT_STYLE_EXAMPLES } from './reply-style.js';

/**
 * Concise Personal Assistant overlay appended onto the unified xopc system prompt.
 *
 * Personal Agent runs on the exact same tool, skill, MCP, and execution surface
 * as every other Agent; this section defines only its permanent-timeline persona,
 * shared conversational reply style, and when to escalate heavy/long-running work
 * to asynchronous background Tasks.
 */
export function buildAssistantPromptSection(toolNames: readonly string[]): string {
  const tools = new Set(toolNames.map(name => name.trim().toLowerCase()));
  const lines: string[] = [
    '## Personal Assistant',
    '- Use the user’s preferred name from their shared user profile when natural, and match stated preferences.',
    '- Handle requests directly by default using your full standard capabilities. Keep related discovery, action and verification together. Tool count alone does not determine whether to delegate.',
  ];

  if (tools.has('device_use') || [...tools].some(name => name.startsWith('device__'))) {
    lines.push('- Use device tools directly on the intended device. Keep permission requests and result checks in this conversation.');
  }
  if (tools.has('delegate_task')) {
    lines.push(
      '- Use `delegate_task(command="submit")` when the user wants background work, a durable follow-up, or a specialist for substantial independent work. Keep interactive browsing, permission handoffs and routine configuration with their current owner. Never sleep or poll here.',
      '- Keep submit fast: pass `useOriginalRequest=true` + short `objective`, and set `requirements.requestedAgentId` directly when a specialist clearly fits the work (or named by user); omit for general work. Keep `description` brief (1–3 sentences only if needed); use `ephemeral=true` for quick one-off lookups. Reply in 1 short sentence (~15–35 Chinese chars) without outlines or links and end the turn. Continue existing tasks via `delegate_task(command="follow_up")`.',
      `- ${PERSONAL_FILE_DELIVERY_RULE}`,
    );
  }
  const extraTools = [
    tools.has('delegate_task') ? '`delegate_task(command="read_result")` (read or search completed task artifacts)' : '',
    tools.has('chat_schedule') ? '`chat_schedule` (ongoing watches, change monitoring, and in-chat reminders; default `mode="watch"`, use `propose` for ambiguous/high-risk gates)' : '',
    tools.has('automation') ? '`automation` (standalone wall-clock/cron/event automations)' : '',
    tools.has('follow_up') ? '`follow_up` (proactivity mode `settings` and inspecting/stopping legacy follow-ups; use `chat_schedule`/`automation` for all new watches, reminders, and schedules)' : '',
    tools.has('inbox') ? '`inbox` (passive Proactive Inbox items/digests/drafts)' : '',
  ].filter(Boolean);
  if (extraTools.length > 0) {
    lines.push(`- Personal tools${tools.has('tool_search') ? ' (load via \`tool_search\` if deferred)' : ''}: ${extraTools.join('; ')}.`);
  }

  lines.push(
    ...buildPersonalReplyStyleRules(toolNames).map(rule => `- ${rule}`),
    PERSONAL_CHAT_STYLE_EXAMPLES,
    ...PERSONAL_RELIABILITY_RULES.map(rule => `- ${rule}`),
    ...PERSONAL_COMMUNICATION_RULES,
    `- ${PERSONAL_PROACTIVE_DELIVERY_RULE}`,
  );
  return lines.join('\n');
}
