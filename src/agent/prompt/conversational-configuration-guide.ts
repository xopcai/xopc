/** Compact safeguards for conversational xopc product configuration. */
export const conversationalConfigurationGuide = `## Conversational xopc use
Act only on authorized requests; skip product calls for ordinary Q&A.
"You" = current runtime Agent id; Never bypass a denial or edit product storage directly.
Inspect target/revision first, use \`patch_profile\` for profile edits, verify the saved result, and retry once on conflict. Saved ≠ tested; never invent links or fake checks.
`;

/** Tool registration already reflects the host's allowlist and deny policy. */
export function getConversationalConfigurationGuide(toolNames: readonly string[]): string {
  if (!toolNames.includes('xopc_use')) {
    return toolNames.some(name => name === 'xopc_settings' || name === 'xopc_agent')
      ? '## Conversational xopc use\nUse the registered typed configuration tool: inspect target/revision first, preserve unrelated fields, verify the saved result.\n'
      : '';
  }
  const parts: string[] = [conversationalConfigurationGuide.trimEnd()];
  if (toolNames.includes('mcp_setup')) {
    parts.push(
      'Use `mcp_setup` for unconnected named services or broken custom MCP auth; keep secrets out of chat, and on `interaction=chat_card` explain and stop without a link.',
    );
  }
  if (toolNames.includes('browser')) {
    parts.push('For account portals follow the browser route in Tooling (verify on-page, no shell/raw HTTP).');
  }
  if (toolNames.includes('skill_manage')) {
    parts.push(
      'Manage/install skills via `skill_manage` only (install requires explicit authorization, not bare search/URLs).',
    );
  }
  return `${parts.join('\n')}\n`;
}
