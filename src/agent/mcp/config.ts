import { normalizeConfiguredMcpServers } from '../../config/mcp-config-normalize.js';
import type { Config } from '../../config/schema.js';
import { inspectExtensionConnectorDependencies } from '../../extensions/connector-dependencies.js';

export type HostMcpServerConfig = Record<string, unknown>;
export type HostMcpDiagnostic = { extensionId: string; connectorId: string; message: string };
export type HostMcpConfig = { mcpServers: Record<string, HostMcpServerConfig> };

export type MergedMcpConfig = {
  config: HostMcpConfig;
  diagnostics: HostMcpDiagnostic[];
};

export function loadMergedMcpConfig(params: {
  workspaceDir: string;
  agentId?: string;
  scope?: 'runtime' | 'management';
  cfg?: Config;
}): MergedMcpConfig {
  const configured = Object.fromEntries(Object.entries(normalizeConfiguredMcpServers(params.cfg?.mcp?.servers))
    .filter(([, server]) => (server.xopcConnector as { enabled?: boolean } | undefined)?.enabled !== false));
  const diagnostics = inspectExtensionConnectorDependencies({ cfg: params.cfg });

  return {
    config: {
      mcpServers: {
        ...configured,
      },
    },
    diagnostics,
  };
}
