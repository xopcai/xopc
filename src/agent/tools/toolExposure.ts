import type { AgentTool } from '@earendil-works/pi-agent-core';

import { getXopcToolMetadata, setXopcToolMetadata } from '../embedded/tool-metadata.js';

// Keep hot file/exec/memory/delegation loops eager so routine turns never mutate `tools[]`
// and bust the KV prompt cache, while deferring heavy low-frequency schemas to `tool_search`.
export const EAGER_CORE_TOOLS: ReadonlySet<string> = new Set([
  'read_file', 'write_file', 'apply_patch', 'grep', 'find', 'list_dir', 'exec_command',
  'review_workspace',
  // High-frequency lightweight web & clarification tools stay eager to avoid mid-turn tool_search KV cache busts.
  'web_search', 'web_fetch', 'clarify',
  // Instruction readers & direct setup bootstrap on-demand discovery without loading all schemas.
  'skill_view', 'skills_list', 'tool_manual', 'mcp_setup',
  // Hot, lightweight memory recall stays eager to avoid mid-conversation tool_search cache busts.
  'user_context_search', 'knowledge_search',
  'delegate_task', 'delegate_subagent', 'wait_async',
  'event_subscribe', 'publish_artifacts', 'task_collaboration', 'publish_task_result',
]);

export function isEagerCoreTool(name: string): boolean {
  return EAGER_CORE_TOOLS.has(name.trim().toLowerCase());
}

/** Defer declarations, not permissions. pi tool_search loads the unchanged contract on demand. */
export function withCoreToolExposure(tool: AgentTool): AgentTool {
  if (EAGER_CORE_TOOLS.has(tool.name) || getXopcToolMetadata(tool)?.exposure !== undefined) return tool;
  return setXopcToolMetadata(tool, { ...getXopcToolMetadata(tool), exposure: 'deferred' });
}
