import type { AgentTool } from '@earendil-works/pi-agent-core';

import { getExternalToolRegistry } from '../external-tools/tool-registry.js';
import { getXopcToolMetadata } from './tool-metadata.js';

/** Shared by prompt composition and the embedded runner. Deferred schemas require discovery. */
export function resolveDiscovery(tools: readonly AgentTool[], enabled = true, hasMcp = false) {
  const registry = getExternalToolRegistry(tools);
  const nativeDiscovery = enabled && registry?.discovery?.native !== false;
  const externalDiscovery = registry?.discovery?.connectors !== false;
  const discovery = nativeDiscovery && (hasMcp || (externalDiscovery && Boolean(registry))
    || tools.some(tool => getXopcToolMetadata(tool)?.exposure === 'deferred'));
  return { registry, nativeDiscovery, externalDiscovery, discovery };
}

export function promptToolNames(tools: readonly AgentTool[], registered: readonly string[],
  policy: { discovery: boolean; codemode: boolean }, codemode?: { enabled: boolean }): string[] {
  const { discovery } = resolveDiscovery(tools, policy.discovery);
  const names = new Set(registered);
  for (const tool of tools) {
    const exposure = getXopcToolMetadata(tool)?.exposure;
    if (exposure === 'hidden' || (!discovery && exposure === 'deferred')) names.delete(tool.name);
  }
  if (discovery) names.add('tool_search');
  if (policy.codemode && codemode?.enabled) names.add('codemode');
  return [...names];
}
