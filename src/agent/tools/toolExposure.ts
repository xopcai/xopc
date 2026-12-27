import type { AgentTool } from '@earendil-works/pi-agent-core';

import { getXopcToolMetadata, setXopcToolMetadata } from '../embedded/tool-metadata.js';
import { BUILTIN_TOOL_CATALOG, type BuiltinToolCatalogEntry } from './builtin-catalog.js';

// Keep hot file/exec/research/memory/delegation loops eager so routine turns never mutate `tools[]`
// and bust the KV prompt cache, while deferring lower-frequency admin/setup/async-wait schemas to `tool_search`.
export const EAGER_CORE_TOOLS: ReadonlySet<string> = new Set(
  BUILTIN_TOOL_CATALOG
    .filter((entry) => entry.exposure === 'eager')
    .map((entry) => entry.id),
);

const AGENT_EAGER_TOOLS: Readonly<Record<string, ReadonlySet<string>>> = (() => {
  const byAgent = new Map<string, Set<string>>();
  for (const entry of BUILTIN_TOOL_CATALOG as readonly BuiltinToolCatalogEntry[]) {
    for (const agentId of entry.eagerForAgents ?? []) {
      const key = agentId.trim().toLowerCase();
      if (!byAgent.has(key)) byAgent.set(key, new Set());
      byAgent.get(key)!.add(entry.id);
    }
  }
  return Object.fromEntries(byAgent.entries());
})();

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
