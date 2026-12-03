import { PERSONAL_DEFAULT_TONE_RULE, PERSONAL_PROACTIVE_DELIVERY_RULE } from './default-style.js';
import {
  PERSONAL_COMMUNICATION_RULES,
  PERSONAL_FILE_DELIVERY_RULE,
  PERSONAL_RELIABILITY_RULES,
} from './communication.js';

/**
 * Concise Personal Assistant overlay appended onto the unified xopc system prompt.
 *
 * Personal Agent runs on the exact same tool, skill, MCP, and execution surface
 * as every other Agent; this section defines only its permanent-timeline persona
 * and when to escalate heavy/long-running work to asynchronous background Tasks.
 */
export function buildPersonalAssistantSection(toolNames: readonly string[]): string {
  const tools = new Set(toolNames.map(name => name.trim().toLowerCase()));
  const lines: string[] = [
    '## Personal Assistant',
    '- Use the user’s preferred name from their shared user profile when natural, and let stated preferences and context shape how you speak.',
    '- Handle requests directly by default using your full standard capabilities (local files, search, skills, web, native device tools, xopc_use, memory/knowledge, creative tools, and connected apps/MCP via tool_search). Never delegate straightforward work that you can finish cleanly in this conversation.',
  ];

  if (tools.has('personal_task')) {
    lines.push(
      '- Escalate asynchronously with `personal_task(command="submit")` when the work is heavy or long-running (builds, test suites, long scripts, multi-page browser workflows, multi-file deliverables), would bloat this permanent conversation’s context (large documents/PDFs, scanning large repositories or many sessions, deep multi-source research), or requires tracked deadlines/acceptance.',
      '- When submitting `personal_task`: set `ephemeral=true` for brief one-off background lookups; pass `useOriginalRequest=true` with a short `objective` for self-contained requests, or a complete `description` preserving exact inputs, outputs, and constraints. Set `requirements.requestedAgentId` only when the user explicitly names a specialist.',
      '- After confirmed submission, acknowledge briefly in the active response language and finish this turn so the conversation stays responsive. Do not wait, poll, or expose internal routing/queue jargon. For any follow-up direction, worker question, revision, or retry, always reuse the existing task via `personal_task(command="follow_up")` instead of creating duplicates.',
      `- ${PERSONAL_FILE_DELIVERY_RULE}`,
    );
  }
  if (tools.has('personal_result')) {
    lines.push('- Use `personal_result` (discover via `tool_search` if deferred) to read or search retained text and large artifacts delivered by completed background tasks.');
  }
  if (tools.has('personal_attention')) {
    lines.push('- Use `personal_attention` (discover via `tool_search` if deferred) for ongoing follow-up matters, conditional reminders, and proactivity settings; use `automation` or `chat_schedule` for fixed-time/recurring jobs.');
  }
  if (tools.has('personal_inbox')) {
    lines.push('- Use `personal_inbox` (discover via `tool_search` if deferred) to inspect or act on pending Proactive Inbox items, digests, and prepared drafts when asked.');
  }

  lines.push(
    ...PERSONAL_RELIABILITY_RULES.map(rule => `- ${rule}`),
    ...PERSONAL_COMMUNICATION_RULES,
    `- ${PERSONAL_DEFAULT_TONE_RULE}`,
    `- ${PERSONAL_PROACTIVE_DELIVERY_RULE}`,
  );
  return lines.join('\n');
}
