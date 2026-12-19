import type { AgentTool } from '@earendil-works/pi-agent-core';

import { getXopcToolMetadata, setXopcToolMetadata } from '../embedded/tool-metadata.js';

// Keep hot file/exec/research/data/memory/delegation loops eager so routine turns never mutate `tools[]`
// and bust the KV prompt cache, while deferring low-frequency schemas to `tool_search`.
export const EAGER_CORE_TOOLS: ReadonlySet<string> = new Set([
  'read_file', 'write_file', 'apply_patch', 'grep', 'find', 'list_dir', 'exec_command',
  'review_workspace',
  // High-frequency web, document, and clarification tools stay eager.
  'web_search', 'web_fetch', 'web_extract', 'read_media', 'clarify',
  // Instruction readers & direct setup bootstrap on-demand discovery without loading all schemas.
  'skill_view', 'skills_list', 'tool_manual', 'mcp_setup',
  // Hot, lightweight memory recall stays eager to avoid mid-conversation tool_search cache busts.
  'user_context_search', 'knowledge_search',
  'delegate_task', 'delegate_subagent', 'wait_async',
  'event_subscribe', 'publish_artifacts', 'task_collaboration', 'publish_task_result',
]);

const AGENT_EAGER_TOOLS: Readonly<Record<string, ReadonlySet<string>>> = {
  coder: new Set(['language_diagnostics', 'code_intelligence', 'workspace_checkpoint', 'worktree_delivery']),
};

export function isEagerCoreTool(name: string, agentId?: string): boolean {
  const normalized = name.trim().toLowerCase();
  if (EAGER_CORE_TOOLS.has(normalized)) return true;
  const roleKey = agentId?.trim().toLowerCase();
  return Boolean(roleKey && AGENT_EAGER_TOOLS[roleKey]?.has(normalized));
}

/** Defer declarations, not permissions. pi tool_search loads the unchanged contract on demand. */
export function withCoreToolExposure(tool: AgentTool, agentId?: string): AgentTool {
  if (isEagerCoreTool(tool.name, agentId) || getXopcToolMetadata(tool)?.exposure !== undefined) return tool;
  return setXopcToolMetadata(tool, { ...getXopcToolMetadata(tool), exposure: 'deferred' });
}
