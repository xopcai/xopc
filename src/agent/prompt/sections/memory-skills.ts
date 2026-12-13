import type { MemoryCitationsMode } from '../types.js';

export function buildMemorySection(params: {
  availableTools: Set<string>;
  citationsMode?: MemoryCitationsMode;
  hasProfileMemory?: boolean;
  includeMemorySection?: boolean;
}): string {
  if (params.includeMemorySection === false) return '';
  const names = params.availableTools;
  const hasRecall = ['memory_write', 'memory_read', 'memory_search', 'user_context_search', 'user_context_get', 'knowledge_search', 'knowledge_get',
    'session_recall', 'session_search'].some((name) => names.has(name));
  if (!hasRecall && !params.hasProfileMemory) return '';

  const hasMarkdownMemory = ['memory_write', 'memory_read', 'memory_search'].some((name) => names.has(name));
  const lines = [
    '## Context and memory',
    ...(hasMarkdownMemory || params.hasProfileMemory
      ? ['Your persistent user profile and memory index (`PROFILE.md` and `INDEX.md`) are provided in `<user_memory_profile>` when available. Use them naturally without announcing you read memory unless asked.']
      : []),
    'Before relying on prior decisions, commitments, dates, people, or preferences not shown in context, retrieve them with memory/history tools—never reconstruct past events by guessing.',
    'Never claim a memory was saved, corrected, or forgotten without a successful tool receipt.',
  ];
  if (names.has('memory_write')) {
    lines.push('- `memory_write`: use IMMEDIATELY when the user asks to remember, update, pin, or forget a preference, rule, goal, or project decision (`target`: `profile`, `project:<name>`, `topic:<name>`, `agent:<id>`, or `journal`).');
  }
  if (names.has('memory_read')) {
    lines.push('- `memory_read`: read a full Markdown memory file listed in `INDEX.md` whenever its summary is semantically relevant to the user question.');
  }
  if (names.has('memory_search')) {
    lines.push('- `memory_search`: full-text BM25 + recency search across `~/.xopc/memory/` Markdown notes.');
  }
  if (!hasMarkdownMemory && (names.has('user_context_search') || names.has('knowledge_search'))) {
    const parts = [
      names.has('user_context_search') ? '`user_context_search` (user facts, preferences, routines)' : '',
      names.has('knowledge_search') ? '`knowledge_search` (project and workspace knowledge)' : '',
    ].filter(Boolean);
    lines.push(`- Use ${parts.join(' and ')} to retrieve stored context.`);
  }
  if (names.has('session_recall')) lines.push('- `session_recall` for exact raw content from the current session.');
  if (names.has('session_search')) lines.push('- `session_search` for other conversations across agents and projects (`since`/`until`/`agentId`/`projectId`, keyword, or `conversationId`).');
  if (hasMarkdownMemory || params.hasProfileMemory) {
    lines.push('User facts and project notes belong in Markdown memory; reusable multi-step procedures belong in skills.');
  }
  return lines.join('\n');
}

export function buildSkillsSection(toolNames: string[]): string {
  const view = toolNames.find(name => name.trim().toLowerCase() === 'skill_view')?.trim();
  if (!view) return '';
  const list = toolNames.find(name => name.trim().toLowerCase() === 'skills_list')?.trim();
  const discoveryLine = list
    ? `Scan <available_skills> descriptions before replying. Load the most specific applicable skill with ${view}(name); if <more_skills> indicates omitted skills and none shown applies, search with ${list}(query) first. Load no skill when none applies, and at most one up front.`
    : `Scan <available_skills> descriptions before replying. Load the most specific applicable skill with ${view}(name); load no skill when none applies, and at most one up front.`;
  return [
    '## Skills (mandatory)',
    discoveryLine,
    'Follow its procedures within the authorized task. For external writes, batch requests, serialize bursts, and respect 429/Retry-After.',
  ].join('\n');
}
