import type { AgentTool } from '@earendil-works/pi-agent-core';

import type { Config } from '../../config/schema.js';
import { getExternalToolRegistry } from '../external-tools/tool-registry.js';
import { getXopcToolMetadata } from './tool-metadata.js';

export type McpAvailability = { hasMcp: boolean; usesMcpCodemode: boolean };

type ServerExposure = { enabled?: boolean; exposure?: string; toolExposure?: Record<string, string> };

function summarizeMcp(servers: readonly ServerExposure[]): McpAvailability {
  let hasMcp = false;
  for (const server of servers) {
    if (server.enabled === false) continue;
    const exposures = [server.exposure ?? 'codemode', ...Object.values(server.toolExposure ?? {})];
    if (exposures.includes('codemode')) return { hasMcp: true, usesMcpCodemode: true };
    if (exposures.some(value => value !== 'hidden')) hasMcp = true;
  }
  return { hasMcp, usesMcpCodemode: false };
}

/** Pre-turn estimate only. Plugin resolution and credential checks belong to turn preparation. */
export function resolveConfiguredMcpAvailability(params: { config?: Config; enabled?: boolean }): McpAvailability {
  const servers = params.enabled === false ? [] : Object.values(params.config?.mcp?.servers ?? {});
  return summarizeMcp(servers.filter(server => (server.xopcConnector as { enabled?: boolean } | undefined)?.enabled !== false));
}

export function resolveLoadedMcpAvailability(servers?: readonly { config: ServerExposure }[]): McpAvailability {
  return summarizeMcp(servers?.map(server => server.config) ?? []);
}

/** Shared by prompt composition and the embedded runner. Deferred schemas require discovery. */
export function resolveDiscovery(tools: readonly AgentTool[], enabled = true, hasMcp = false) {
  const registry = getExternalToolRegistry(tools);
  const nativeDiscovery = enabled && registry?.discovery?.native !== false;
  const externalDiscovery = registry?.discovery?.connectors !== false;
  const discovery = nativeDiscovery && (hasMcp || (externalDiscovery && Boolean(registry))
    || tools.some(tool => getXopcToolMetadata(tool)?.exposure === 'deferred'));
  return { registry, nativeDiscovery, externalDiscovery, discovery };
}

export function promptToolNames(
  tools: readonly AgentTool[],
  registered: readonly string[],
  policy: { discovery: boolean; codemode: boolean },
  codemode?: { enabled: boolean },
  mcp?: McpAvailability,
): string[] {
  const { discovery } = resolveDiscovery(tools, policy.discovery, mcp?.hasMcp ?? false);
  const names = new Set(registered);
  for (const tool of tools) {
    const exposure = getXopcToolMetadata(tool)?.exposure;
    if (exposure === 'hidden' || (!discovery && exposure === 'deferred')) names.delete(tool.name);
  }
  if (discovery) names.add('tool_search');
  if (policy.codemode && (codemode?.enabled || mcp?.usesMcpCodemode)) names.add('codemode');
  return [...names];
}
