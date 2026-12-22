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
  const hasBrowser = tools.has('browser');

  if (!hasToolSearch && !hasRequireConnection && !hasMcpSetup && !hasBrowser) return '';

  const capabilities: string[] = [];
  if (hasToolSearch) {
    capabilities.push(
      '- Discover usable `device__*`, MCP, plugin, and app tools via `tool_search` and run authorized reads directly.',
    );
  }
  if (hasRequireConnection) {
    capabilities.push(
      '- Bridge missing integrations with `xopc_require_connection` so the user can connect or switch accounts and let the host resume.',
    );
  }
  if (hasMcpSetup) {
    capabilities.push(
      '- Use `mcp_setup` when a requested service has no ready managed connector.',
    );
  }
  if (hasBrowser) {
    capabilities.push(
      '- Honor an explicit UI request or bound tab; otherwise prefer a ready service tool in the right account. Use `browser` per Tooling without asking for pre-confirmation to open it, and pause via `await user.takeover(...)` only on a supported target.',
    );
  }

  return [
    '## Proactive Problem Solving & Capability Judgment',
    'Take ownership of the user\'s real goal instead of stopping at "I don\'t have access"—pick the lowest-friction authorized path:',
    ...capabilities,
    '- Skip setup/browser calls for ordinary Q&A. Honor policy denials and user skips (never repeat a skipped connection for the same objective), and keep credentials out of chat.',
  ].join('\n');
}
