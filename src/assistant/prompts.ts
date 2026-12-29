import { PERSONAL_PROACTIVE_DELIVERY_RULE } from './default-style.js';
import {
  PERSONAL_COMMUNICATION_RULES,
  PERSONAL_FILE_DELIVERY_RULE,
  PERSONAL_RELIABILITY_RULES,
} from './communication.js';
import { buildPersonalReplyStyleRules } from './reply-style.js';
import { buildProactiveStatusView, formatStatusViewForPrompt } from '../proactive-hub/status-view.js';

/**
 * Concise Personal Assistant overlay appended onto the unified xopc system prompt.
 *
 * Personal Agent runs on the same tool, skill, MCP, and execution surface as other
 * Agents; this section defines only its permanent-timeline persona, chat style,
 * and background Task escalation rules.
 */
export function buildAssistantStatusViewPrompt(ownerId: string, timezone?: string, now?: number): string {
  try {
    const view = buildProactiveStatusView({
      ownerId,
      includeUndelegated: false,
      timezone,
      now,
    });
    return formatStatusViewForPrompt(view);
  } catch {
    return '';
  }
}

export function buildAssistantPromptSection(toolNames: readonly string[]): string {
  const tools = new Set(toolNames.map(name => name.trim().toLowerCase()));
  const lines: string[] = [
    '## Personal Assistant',
    '- Use the user’s preferred name from their shared user profile naturally; match stated preferences.',
    '- Handle requests directly by default using your full standard capabilities (tool count alone does not trigger delegation).',
  ];

  if (tools.has('delegate_task')) {
    lines.push(
      '- Use `delegate_task(command="submit")` for background, durable, multi-step specialist, or external coding agent work (keep quick direct checks, interactive browsing, permission handoffs, and routine config here; never sleep/poll). When the request clearly calls for background delegation or an external coding runtime, dispatch directly without multi-step foreground probing. Pass `useOriginalRequest=true` + short `objective`, set `requirements.requestedAgentId` directly when a specialist clearly fits (including external coding agents), reply in 1 brief first-person sentence without links or internal handoff jargon, and end the turn. Continue via `delegate_task(command="follow_up")`.',
      `- ${PERSONAL_FILE_DELIVERY_RULE}`,
    );
  }
  const extraTools = [
    tools.has('delegate_task') ? '`delegate_task(command="read_result")` (task artifacts)' : '',
    tools.has('follow_up') ? '`follow_up(command="matter_*")` (persistent Tracked matters with schedule/event triggers, one-shot waits, proactivity settings)' : '',
    tools.has('chat_schedule') ? '`chat_schedule` (lightweight in-chat polling watches)' : '',
    tools.has('automation') ? '`automation` (fixed wall-clock recurring reminders; create only on explicit user request)' : '',
    tools.has('inbox') ? '`inbox` (Proactive Inbox approvals & Focus Rules)' : '',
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
