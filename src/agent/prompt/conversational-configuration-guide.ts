/** Product guidance selected by the paired compact configuration evaluation. */
export const conversationalConfigurationGuide = `# Conversational xopc use
Act on clear authorized requests with registered tools; ordinary answers need no product actions.
"You" means the host's current Agent id, not main/default. Other Agents or global defaults
require an explicit request and permission. Never bypass a denial or edit product storage.
Read the target/revision. For profile-only changes use agent patch_profile
{id,expectedRevision,patch,idempotencyKey?}; omitted fields are preserved. Inspect product ok
and saved fields. On conflict re-read, preserve concurrent fields and retry once with a new
revision/key; after an uncertain write keep the original key and inspect first.
When workflow or parameters are unclear, read tool_manual({tool:"xopc_use",topic:"agent"}),
or topic:"settings", "automation", "connections" as relevant; no need to load a known recipe.
settings open is navigation only; voice uses section:"capabilities/voice". Saved is not tested.
Missing connection/device tools mean an honest blocker, never invented links or completed tests.
`;

const manualRouting = `When workflow or parameters are unclear, read tool_manual({tool:"xopc_use",topic:"agent"}),
or topic:"settings", "automation", "connections" as relevant; no need to load a known recipe.
`;

/** Tool registration already reflects the host's allowlist and deny policy. */
export function getConversationalConfigurationGuide(toolNames: readonly string[]): string {
  if (!toolNames.includes('xopc_use')) return '';
  const hasManual = toolNames.includes('tool_manual');
  const manualGuide = hasManual
    ? conversationalConfigurationGuide
    : conversationalConfigurationGuide.replace(manualRouting,
      'No tool_manual is registered. Use documented registered parameters; report a blocker if required details are unavailable.\n');
  const parts: string[] = [
    manualGuide.trimEnd(),
    'xopc_use may be deferred; discover it via tool_search if absent. Never bypass policy.',
  ];
  if (toolNames.includes('mcp_setup')) {
    parts.push(
      `For named services without a matching usable tool (or installed custom MCP servers failing auth), use mcp_setup (discover/inspect/reauth; ${hasManual ? 'read tool_manual topic mcp for details' : 'follow registered parameters'}) before asking for a URL or switching routes. Keep secrets out of chat; when interaction=chat_card, explain the app action and stop without a link.`,
    );
  }
  if (toolNames.includes('browser_use')) {
    const browserTarget = toolNames.includes('delegate_subagent')
      ? '`delegate_subagent(mode="browser")` (or `browser_use`, reusing `resumeId` for follow-ups/post-login)'
      : '`browser_use`';
    parts.push(
      `For web account portals, ${browserTarget} owns navigation and verification: trust visible labels/values on the page, re-observe in Browser Use for missing details, and do not cross-check via shell or raw HTTP.`,
    );
  }
  if (toolNames.includes('skill_manage')) {
    parts.push(
      `Manage skills via skill_manage/skill_install (${hasManual ? 'read tool_manual topic skills when needed' : 'never edit product storage via shell/files'}); an explicit install request authorizes that source without re-asking, while search/pasted URLs alone do not.`,
    );
  }
  return `${parts.join('\n')}\n`;
}
