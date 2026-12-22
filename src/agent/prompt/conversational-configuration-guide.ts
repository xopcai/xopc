/** Compact safeguards for conversational xopc product configuration. */
export const conversationalConfigurationGuide = `## Conversational xopc use
Act only on clear authorized requests; ordinary answers need no product actions.
"You" means the current runtime Agent id (not main/default); changing other Agents or global defaults requires an explicit request. Never bypass a denial or edit product storage directly.
Read the target and revision before mutating; use atomic \`patch_profile\` for profile-only edits (omitted fields are preserved), inspect the saved result, and on conflict re-read and retry once (keep the original idempotency key after an uncertain write).
Saved is not tested; missing connection or device tools are honest blockers—never invent links or fake checks.
`;

/** Tool registration already reflects the host's allowlist and deny policy. */
export function getConversationalConfigurationGuide(toolNames: readonly string[]): string {
  if (!toolNames.includes('xopc_use')) {
    return toolNames.some(name => name === 'xopc_settings' || name === 'xopc_agent')
      ? '## Conversational xopc use\nUse the registered typed configuration tool: inspect target/revision first, preserve unrelated fields, verify the saved result, then resume.\n'
      : '';
  }
  const parts: string[] = [
    conversationalConfigurationGuide.trimEnd(),
    ...(toolNames.includes('tool_search') ? ['Discover deferred product commands via `tool_search` when needed.'] : []),
  ];
  if (toolNames.includes('mcp_setup')) {
    parts.push(
      'For named services without a usable tool (or failing custom MCP auth), use `mcp_setup` before asking for a URL; keep secrets out of chat, and on `interaction=chat_card` explain the action and stop without a link.',
    );
  }
  if (toolNames.includes('browser')) {
    parts.push('For account portals follow the browser route in Tooling; verify visible values on the page without shell or raw HTTP.');
  }
  if (toolNames.includes('skill_manage')) {
    parts.push(
      'Manage/install skills via `skill_manage` (never edit product storage directly); an explicit install request authorizes that source, whereas search or pasted URLs alone do not.',
    );
  }
  return `${parts.join('\n')}\n`;
}
