export function buildMemorySection(params: {
  availableTools: Set<string>;
  hasProfileMemory?: boolean;
  includeMemorySection?: boolean;
}): string {
  if (params.includeMemorySection === false) return '';
  const names = params.availableTools;
  const hasRecall = ['memory_write', 'memory_read', 'memory_search', 'session_search'].some((name) => names.has(name));
  if (!hasRecall && !params.hasProfileMemory) return '';

  const hasMarkdownMemory = ['memory_write', 'memory_read', 'memory_search'].some((name) => names.has(name));
  const lines = [
    '## Context and memory',
    ...(hasMarkdownMemory || params.hasProfileMemory
      ? ['Persistent user profile and memory index (`PROFILE.md`, `INDEX.md`) appear in `<user_memory_profile>` when available—use them naturally without announcing recall unless asked.']
      : []),
    'Retrieve prior decisions, commitments, dates, people, or preferences with memory/history tools instead of guessing. Never claim a memory was saved, corrected, or forgotten without a successful tool receipt.',
  ];
  const toolHints = [
    names.has('memory_write') ? '`memory_write` (call immediately when asked to remember, update, pin, or forget)' : '',
    names.has('memory_read') ? '`memory_read` (load full notes listed in `INDEX.md`)' : '',
    names.has('memory_search') ? '`memory_search` (search `~/.xopc/memory/` notes)' : '',
    names.has('session_search') ? '`session_search` (exact raw turns in `scope="current"` or other sessions)' : '',
  ].filter(Boolean);
  if (toolHints.length > 0) {
    lines.push(`- Tools: ${toolHints.join('; ')}.`);
  }
  if (hasMarkdownMemory || params.hasProfileMemory) {
    lines.push('Store durable user/project facts in Markdown memory; store reusable multi-step procedures in skills.');
  }
  return lines.join('\n');
}

export function buildSkillsSection(toolNames: string[]): string {
  const view = toolNames.find(name => name.trim().toLowerCase() === 'skill_view')?.trim();
  if (!view) return '';
  const list = toolNames.find(name => name.trim().toLowerCase() === 'skills_list')?.trim();
  const discoveryLine = list
    ? `Scan <available_skills> before replying. Load the most specific applicable skill with ${view}(name); if <more_skills> omits skills and none shown fits, search with ${list}(query) first. Load at most one up front, or none if inapplicable.`
    : `Scan <available_skills> before replying. Load the most specific applicable skill with ${view}(name); load at most one up front, or none if inapplicable.`;
  return [
    '## Skills (mandatory)',
    discoveryLine,
    'Follow loaded skill procedures within the authorized task; for external writes, batch requests and respect 429/Retry-After.',
  ].join('\n');
}
