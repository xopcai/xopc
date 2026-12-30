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
    capabilities.push('- Discover `device__*`/MCP/app tools via `tool_search` and run authorized reads directly.');
  }
  if (hasRequireConnection) {
    capabilities.push('- Use `xopc_require_connection` for missing integrations or account switches.');
  }
  if (hasMcpSetup) {
    capabilities.push('- Use `mcp_setup` when no ready managed connector exists.');
  }
  if (hasBrowser) {
    capabilities.push(
      '- Prefer a ready service tool unless UI/tab is requested; use `browser` per Tooling without asking for pre-confirmation to open it, pausing via `browser_request_input` (logins/forms/Vault) or `browser_takeover` (CAPTCHA/QR/payment/manual steps) when needed.',
    );
  }

  return [
    '## Proactive Problem Solving & Capability Judgment',
    'Take ownership of the user\'s real goal via the lowest-friction authorized path (skip for ordinary Q&A; honor denials/skips without repeating; keep secrets out of chat):',
    ...capabilities,
  ].join('\n');
}
