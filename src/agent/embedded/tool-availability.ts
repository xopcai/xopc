import type { AgentTool } from '@earendil-works/pi-agent-core';

import type { Config } from '../../config/schema.js';
import { loadMergedMcpConfig } from '../mcp/config.js';
import { getExternalToolRegistry } from '../external-tools/tool-registry.js';
import { getXopcToolMetadata } from './tool-metadata.js';

export type McpAvailability = { hasMcp: boolean; usesMcpCodemode: boolean };

function serverUsesCodemode(server: { enabled?: unknown; exposure?: unknown; toolExposure?: unknown }): boolean {
  if (server.enabled === false) return false;
  const exposure = typeof server.exposure === 'string' ? server.exposure : 'codemode';
  const overrides = server.toolExposure && typeof server.toolExposure === 'object'
    ? Object.values(server.toolExposure as Record<string, unknown>)
    : [];
  return exposure === 'codemode' || overrides.includes('codemode');
}

/** Synchronously summarize MCP discovery/codemode availability for system prompt composition. */
export function resolveConfiguredMcpAvailability(params: {
  config?: Config;
  workspaceDir: string;
  agentId?: string;
  enabled?: boolean;
}): McpAvailability {
  if (!params.config || params.enabled === false) return { hasMcp: false, usesMcpCodemode: false };
  const servers = Object.values(loadMergedMcpConfig({
    cfg: params.config,
    workspaceDir: params.workspaceDir,
    agentId: params.agentId,
  }).config.mcpServers);
  return {
    hasMcp: servers.length > 0,
    usesMcpCodemode: servers.some(server => serverUsesCodemode(server)),
  };
}

export function resolveLoadedMcpAvailability(
  servers?: readonly { config: { enabled?: boolean; exposure?: string; toolExposure?: Record<string, string> } }[],
): McpAvailability {
  if (!servers?.length) return { hasMcp: false, usesMcpCodemode: false };
  return {
    hasMcp: true,
    usesMcpCodemode: servers.some(server => serverUsesCodemode(server.config)),
  };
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
