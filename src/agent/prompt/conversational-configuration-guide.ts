/** Compact safeguards for conversational xopc product configuration. */
export const conversationalConfigurationGuide = `## Conversational xopc use
Act only on authorized requests (skip for ordinary Q&A); "You" = current runtime Agent id. Never bypass a denial, edit product storage directly, or invent links/checks (saved ≠ tested).
`;

/** Tool registration already reflects the host's allowlist and deny policy. */
export function getConversationalConfigurationGuide(toolNames: readonly string[]): string {
  if (!toolNames.includes('xopc_use')) {
    return toolNames.some(name => name === 'xopc_settings' || name === 'xopc_agent')
      ? '## Conversational xopc use\nUse the registered typed configuration tool: inspect target/revision first and verify the saved result.\n'
      : '';
  }
  const hints = [
    toolNames.includes('mcp_setup') ? '`mcp_setup` for unconnected services/auth (secrets out of chat; stop on `interaction=chat_card`)' : '',
    toolNames.includes('browser') ? 'browser route in Tooling for account portals (no shell/raw HTTP)' : '',
    toolNames.includes('skill_manage') ? '`skill_manage` for skills (install requires explicit authorization)' : '',
  ].filter(Boolean);
  return [
    conversationalConfigurationGuide.trimEnd(),
    ...(hints.length ? [`Route via: ${hints.join('; ')}.`] : []),
  ].join('\n') + '\n';
}
