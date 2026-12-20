/** Product guidance selected by the paired compact configuration evaluation. */
export const conversationalConfigurationGuide = `# Conversational xopc use
Act on clear authorized requests with registered tools; ordinary answers need no product actions.
"You" means the host's current Agent id, not main/default. Other Agents or global defaults
require an explicit request and permission. Never bypass a denial or edit product storage.
Read the target/revision. For profile-only changes use agent patch_profile
{id,expectedRevision,patch,idempotencyKey?}; omitted fields are preserved. Inspect product ok
and saved fields. On conflict re-read, preserve concurrent fields and retry once with a new
revision/key; after an uncertain write keep the original key and inspect first.
settings open is navigation only; voice uses section:"capabilities/voice". Saved is not tested.
Missing connection/device tools mean an honest blocker, never invented links or completed tests.
`;

/** Tool registration already reflects the host's allowlist and deny policy. */
export function getConversationalConfigurationGuide(toolNames: readonly string[]): string {
  if (!toolNames.includes('xopc_use')) {
    return toolNames.some(name => name === 'xopc_settings' || name === 'xopc_agent')
      ? 'Use the registered typed configuration tool. Inspect the target first, preserve unrelated fields, and verify the saved result before resuming the original task.'
      : '';
  }
  const parts: string[] = [
    conversationalConfigurationGuide.trimEnd(),
    ...(toolNames.includes('tool_search') ? ['Discover deferred product commands via tool_search when needed.'] : []),
  ];
  if (toolNames.includes('mcp_setup')) {
    parts.push(
      'For named services without a matching usable tool (or installed custom MCP servers failing auth), use mcp_setup (discover/inspect/reauth; follow registered parameters) before asking for a URL or switching routes. Keep secrets out of chat; when interaction=chat_card, explain the app action and stop without a link.',
    );
  }
  if (toolNames.includes('browser') || toolNames.includes('browser_use')) {
    parts.push('For account portals follow the browser route in Tooling. Verify visible values on the selected page without shell or raw HTTP.');
  }
  if (toolNames.includes('skill_manage')) {
    parts.push(
      'Manage and install skills via skill_manage (never edit product storage via shell/files); an explicit install request authorizes that source without re-asking, while search/pasted URLs alone do not.',
    );
  }
  return `${parts.join('\n')}\n`;
}
