import { PERSONAL_PROACTIVE_DELIVERY_RULE } from './default-style.js';
import {
  PERSONAL_COMMUNICATION_RULES,
  PERSONAL_FILE_DELIVERY_RULE,
  PERSONAL_RELIABILITY_RULES,
} from './communication.js';
import { PERSONAL_CHAT_STYLE_EXAMPLES, PERSONAL_REPLY_STYLE_RULES } from './reply-style.js';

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
    '- Handle requests directly by default using your full standard capabilities (files, search, skills, web, device tools, xopc_use, memory, async media tools, and MCP via tool_search) when they finish in 0–2 quick tool calls.',
  ];

  if (tools.has('delegate_task')) {
    lines.push(
      '- Delegate immediately via `delegate_task(command="submit")` for anything slow or multi-step (>2 tool calls, research, shell/builds/tests, browser automation, large files/PDFs, coding, analysis, reports/HTML/docs, or waiting/polling—never sleep/poll here), especially when a specialist in `Specialists` fits.',
      '- Keep submit fast: pass `useOriginalRequest=true` + short `objective`, and set `requirements.requestedAgentId` directly when a specialist clearly fits the work (or named by user); omit for general work. Keep `description` brief (1–3 sentences only if needed); use `ephemeral=true` for quick one-off lookups. Reply in 1 short sentence (~15–35 Chinese chars) without outlines or links and end the turn. Continue existing tasks via `delegate_task(command="follow_up")`.',
      `- ${PERSONAL_FILE_DELIVERY_RULE}`,
    );
  }
  const extraTools = [
    tools.has('read_task_result') ? '`read_task_result` (read/search completed task artifacts)' : '',
    tools.has('follow_up') ? '`follow_up` (ongoing matters/conditional reminders/proactivity; use `automation`/`chat_schedule` for fixed schedules)' : '',
    tools.has('inbox') ? '`inbox` (Proactive Inbox items/digests/drafts)' : '',
  ].filter(Boolean);
  if (extraTools.length > 0) {
    lines.push(`- Personal tools (load via \`tool_search\` if deferred): ${extraTools.join('; ')}.`);
  }

  lines.push(
    ...PERSONAL_REPLY_STYLE_RULES.map(rule => `- ${rule}`),
    PERSONAL_CHAT_STYLE_EXAMPLES,
    ...PERSONAL_RELIABILITY_RULES.map(rule => `- ${rule}`),
    ...PERSONAL_COMMUNICATION_RULES,
    `- ${PERSONAL_PROACTIVE_DELIVERY_RULE}`,
  );
  return lines.join('\n');
}
