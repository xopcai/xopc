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
      ? ['Use `<user_memory_profile>` (`PROFILE.md`, `INDEX.md`) silently when present; store durable facts in memory and reusable procedures in skills.']
      : []),
    'Look up prior decisions, dates, or preferences via tools instead of guessing; never claim a memory change without a tool receipt.',
  ];
  const toolHints = [
    names.has('memory_write') ? '`memory_write` (remember/update/pin/forget)' : '',
    names.has('memory_read') ? '`memory_read` (load `INDEX.md` notes)' : '',
    names.has('memory_search') ? '`memory_search` (search `~/.xopc/memory/`)' : '',
    names.has('session_search') ? '`session_search` (exact raw turns in `scope="current"` or other sessions)' : '',
  ].filter(Boolean);
  if (toolHints.length > 0) {
    lines.push(`- Tools: ${toolHints.join('; ')}.`);
  }
  return lines.join('\n');
}

export function buildSkillsSection(toolNames: string[]): string {
  const view = toolNames.find(name => name.trim().toLowerCase() === 'skill_view')?.trim();
  if (!view) return '';
  const list = toolNames.find(name => name.trim().toLowerCase() === 'skills_list')?.trim();
  const discoveryLine = list
    ? `Scan <available_skills> first; load at most one matching skill via ${view}(name) (or search via ${list}(query) if omitted).`
    : `Scan <available_skills> first; load at most one matching skill via ${view}(name).`;
  return [
    '## Skills (mandatory)',
    discoveryLine,
    'Stay within the authorized task; batch external writes and respect 429/Retry-After.',
  ].join('\n');
}
