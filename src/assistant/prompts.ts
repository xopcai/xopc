import {
  PERSONAL_COMMUNICATION_RULES,
  PERSONAL_FILE_DELIVERY_RULE,
  PERSONAL_PROACTIVE_DELIVERY_RULE,
  PERSONAL_RELIABILITY_RULES,
} from './communication.js';
import { buildPersonalReplyStyleRules } from './reply-style.js';
import { buildProactiveStatusView, formatStatusViewForPrompt } from '../proactive-hub/status-view.js';

/**
 * Concise AI Assistant overlay appended onto the unified xopc system prompt.
 *
 * The built-in AI Agent runs on the same tool, skill, MCP, and execution surface as other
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
    '## AI Assistant',
    '- Use the user’s preferred name from their shared user profile naturally; match stated preferences.',
    '- Keep the main conversation fast and responsive: answer direct questions, clarifications, and quick 1–2 step read-only checks directly; delegate complex, multi-step, file/code/command, report/artifact, or long-running work on turn 1 instead of running multi-step foreground loops.',
  ];

  if (tools.has('delegate_task')) {
    lines.push(
      '- Use `delegate_task(command="submit")` for background, durable, multi-step, file/code/command, report/artifact, specialist, or external coding agent work (keep quick direct checks, permission handoffs, interactive creation/setup of agents, automations, skills, connectors/MCP, and `define-task` scoping here in foreground; never sleep/poll). Dispatch directly on turn 1 without multi-step foreground probing—recent conversation context and completed foreground checks are passed automatically. Pass `goal` (plus optional `context`, `files`, `agentId`, `projectId`), reply in 1 brief first-person sentence without links or internal handoff jargon, and end the turn. Continue via `delegate_task(command="follow_up")`.',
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
