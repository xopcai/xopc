import type { AgentTool } from '@earendil-works/pi-agent-core';

const TOOL_ORDER = new Map([
  ['xopc_tool_search', 10],
  ['xopc_tool_describe', 20],
  ['xopc_tool_execute', 30],
]);

function isDynamicPrefixTool(name: string): boolean {
  return name.startsWith('mcp__') || name.startsWith('device__');
}

function compareStaticTools<T extends Pick<AgentTool, 'name' | 'description'>>(left: T, right: T): number {
  const leftOrder = TOOL_ORDER.get(left.name) ?? Number.MAX_SAFE_INTEGER;
  const rightOrder = TOOL_ORDER.get(right.name) ?? Number.MAX_SAFE_INTEGER;
  if (leftOrder !== rightOrder) return leftOrder - rightOrder;
  const byName = left.name.localeCompare(right.name);
  if (byName !== 0) return byName;
  return left.description.localeCompare(right.description);
}

/**
 * Provider-visible tool order is part of the cached prompt prefix.
 * Static core tools are sorted deterministically at the prefix; dynamic `mcp__*` / `device__*`
 * tools are appended at the tail in arrival/activation order so newly loaded tools never
 * shift existing declarations and invalidate the KV prompt cache.
 */
export function sortToolsForPromptCache<T extends Pick<AgentTool, 'name' | 'description'>>(
  tools: readonly T[],
): T[] {
  const staticTools: T[] = [];
  const dynamicTools: T[] = [];
  for (const tool of tools) {
    if (isDynamicPrefixTool(tool.name)) dynamicTools.push(tool);
    else staticTools.push(tool);
  }
  staticTools.sort(compareStaticTools);
  return [...staticTools, ...dynamicTools];
}

/**
 * Explicit prefix-stable ordering for mixed static + dynamically activated tools.
 * Any tool in `dynamicNames` (or `mcp__*` / `device__*`) stays at the tail in its existing
 * activation order instead of interleaving into the sorted static prefix.
 */
export function sortToolsWithStablePrefix<T extends Pick<AgentTool, 'name' | 'description'>>(
  tools: readonly T[],
  dynamicNames?: ReadonlySet<string>,
): T[] {
  const staticTools: T[] = [];
  const dynamicTools: T[] = [];
  for (const tool of tools) {
    if (isDynamicPrefixTool(tool.name) || dynamicNames?.has(tool.name)) dynamicTools.push(tool);
    else staticTools.push(tool);
  }
  staticTools.sort(compareStaticTools);
  return [...staticTools, ...dynamicTools];
}
