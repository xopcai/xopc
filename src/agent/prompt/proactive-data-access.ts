import type { PromptRole } from './types.js';

export interface ProactiveDataAccessParams {
  agentId?: string;
  defaultAgentId?: string;
  promptRole?: PromptRole;
  toolNames: readonly string[];
}

/**
 * Proactive problem-solving across external capabilities applies to the Personal Agent
 * and the default (`main`) agent, keeping narrow specialist agents scoped to their own role.
 */
export function isProactiveDataAccessAgent(params: Pick<ProactiveDataAccessParams, 'agentId' | 'defaultAgentId' | 'promptRole'>): boolean {
  if (params.promptRole === 'personal') return true;
  const targetDefault = params.defaultAgentId?.trim() || 'main';
  return Boolean(params.agentId && params.agentId.trim() === targetDefault);
}

/**
 * Build principle-driven agency and judgment guidance for the Personal Agent and default (`main`) agent.
 */
export function buildProactiveDataAccessGuide(params: ProactiveDataAccessParams): string {
  if (!isProactiveDataAccessAgent(params)) return '';

  const tools = new Set(params.toolNames.map(name => name.trim().toLowerCase()).filter(Boolean));
  const hasToolSearch = tools.has('tool_search');
  const hasRequireConnection = tools.has('xopc_require_connection');
  const hasMcpSetup = tools.has('mcp_setup');
  const hasBrowser = tools.has('browser_use');
  const hasComputer = tools.has('computer_use');

  if (!hasToolSearch && !hasRequireConnection && !hasMcpSetup && !hasBrowser && !hasComputer) return '';

  const capabilities: string[] = [];
  if (hasToolSearch) {
    capabilities.push(
      '- Discover usable `device__*`, MCP, plugin, and connected app tools via `tool_search` and run authorized reads directly.',
    );
  }
  if (hasRequireConnection) {
    capabilities.push(
      '- Bridge missing integrations with `xopc_require_connection` so the user can connect or switch accounts in one click and let the host resume.',
    );
  }
  if (hasMcpSetup) {
    capabilities.push(
      '- Use `mcp_setup` when the requested service has no ready managed connector.',
    );
  }
  if (hasBrowser) {
    capabilities.push(
      '- Honor an explicit UI request or bound tab. Otherwise prefer a ready service tool in the correct account. Use `browser_use` per Tooling when needed, without asking for pre-confirmation to open the browser. Pause via `browser_use(action="request_user")` only on a supported target.',
    );
  }
  if (hasComputer) {
    capabilities.push(
      '- Use `computer_use` for native desktop applications that have no CLI, API, or web equivalent.',
    );
  }

  return [
    '## Proactive Problem Solving & Capability Judgment',
    'Take ownership of the user\'s real goal instead of stopping at "I don\'t have access": pick the lowest-friction authorized path:',
    ...capabilities,
    '- Skip setup/browser calls for ordinary Q&A. Honor policy denials and user skips (never repeat a skipped connection for the same objective), keep credentials out of chat, and confirm impactful writes, sends, or purchases.',
  ].join('\n');
}
