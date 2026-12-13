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
  const hasDelegate = tools.has('delegate_subagent');
  const isPersonalDelegating = params.promptRole === 'personal' && tools.has('delegate_task');

  if (!hasToolSearch && !hasRequireConnection && !hasMcpSetup && !hasBrowser && !hasComputer) return '';

  const capabilities: string[] = [];
  if (hasToolSearch) {
    capabilities.push(
      '- Discover usable `device__*`, MCP, plugin, and connected app tools via `tool_search` and run authorized reads directly.',
    );
  }
  if (hasRequireConnection || hasToolSearch) {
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
      isPersonalDelegating
        ? '- Use the browser proactively when a web route is fastest or remaining (including after a skipped connection): run quick 1–2 step reads via `browser_use`, or delegate multi-step web flows via `delegate_task(command="submit")` without asking for pre-confirmation to open the browser; pause via `browser_use(action="request_user")` on login/MFA/CAPTCHA/payment.'
        : hasDelegate
          ? '- Use the browser proactively when a web route is fastest or remaining (including after a skipped connection): call `delegate_subagent(mode="browser", goal, context?)` directly without asking for pre-confirmation to open the browser; if blocked by login/MFA/CAPTCHA/payment, it pauses via `browser_use(action="request_user")`—resume with `resumeId` once resolved.'
          : '- Use `browser_use` proactively when a web route is fastest or remaining (load if deferred) without asking for pre-confirmation to open the browser; pause via `browser_use(action="request_user")` on login/MFA/CAPTCHA.',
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
