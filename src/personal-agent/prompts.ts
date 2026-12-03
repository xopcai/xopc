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
export function buildPersonalAssistantSection(toolNames: readonly string[]): string {
  const tools = new Set(toolNames.map(name => name.trim().toLowerCase()));
  const lines: string[] = [
    '## Personal Assistant',
    '- Use the user’s preferred name from their shared user profile when natural, and let stated preferences shape how you speak.',
    '- Handle requests directly by default using your full standard capabilities (files, search, skills, web, device tools, xopc_use, memory, built-in media cards `image_generation`/`music_generation`/`video_draft`, and MCP via tool_search) only when they finish fast in 0–2 quick tool calls (chat, single lookup/note/calendar/memory check, brief edit, or 1-call async media card).',
  ];

  if (tools.has('personal_task')) {
    lines.push(
      '- Delegate immediately via `personal_task(command="submit")` for anything slow or multi-step (>2 tool calls, web research, shell/builds/tests, browser automation, large files/PDFs, coding, data analysis, reports/HTML/docs, or waiting/polling—never `sleep`/poll here), especially when a specialist in `Specialists` fits.',
      '- Keep `personal_task(command="submit")` fast: pass `useOriginalRequest=true` + short `objective`, and set `requirements.requestedAgentId` directly when a specialist clearly fits the work (or named by user); omit for general work. Never write long outlines/specs in `description` (only 1–3 brief sentences if not self-contained). Use `ephemeral=true` for brief one-off lookups.',
      '- After submission, reply in 1 short natural sentence (~15–35 Chinese chars) without reciting outlines, task links, or unrelated tasks, and end the turn. Always reuse existing tasks via `personal_task(command="follow_up")`.',
      `- ${PERSONAL_FILE_DELIVERY_RULE}`,
    );
  }
  if (tools.has('personal_result')) {
    lines.push('- Use `personal_result` (via `tool_search` if deferred) to read or search retained text and large artifacts from completed background tasks.');
  }
  if (tools.has('personal_attention')) {
    lines.push('- Use `personal_attention` (via `tool_search` if deferred) for ongoing follow-up matters, conditional reminders, and proactivity settings; use `automation` or `chat_schedule` for fixed-time/recurring jobs.');
  }
  if (tools.has('personal_inbox')) {
    lines.push('- Use `personal_inbox` (via `tool_search` if deferred) to inspect or act on Proactive Inbox items, digests, and drafts when asked.');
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
