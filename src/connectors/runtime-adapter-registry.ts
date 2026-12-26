import { isDeepStrictEqual } from 'node:util';

import { getCliAdapter } from './cli/adapterRegistry.js';
import { installCli } from './cli/installer.js';
import { stopCliInstance } from './cli/lifecycle.js';
import { CredentialResolver } from '../auth/credentials.js';
import type { Config } from '../config/schema.js';
import {
  deleteConnectorInstallation,
  getConnectorInstallation,
  isXopcDatabaseOpen,
  upsertConnectorInstallation,
} from '../storage/sqlite/index.js';
import { assertComposioAccessConfigured } from './composio-sessions.js';
import { listConnectorInstances } from './instances.js';
import {
  isManagedConnectorServer,
  materializeConnectorMcpServer,
} from './materialize.js';
import { connectorSecretProviderId, saveConnectorSecrets } from './secret-store.js';
import { appendConnectorAuditRecord } from './usage.js';
import type {
  ConnectorDefinition,
  ConnectorInstallInput,
  ConnectorInstance,
  ConnectorRuntimeDefinition,
} from './types.js';

export type ConnectorRuntimeInstallContext = {
  config: Config;
  definition: ConnectorDefinition;
  input: ConnectorInstallInput;
  resolver: CredentialResolver;
};

export type ConnectorRuntimeUninstallContext = {
  config: Config;
  definition: ConnectorDefinition;
  instance: ConnectorInstance;
};

export type ConnectorRuntimeUpdateContext = ConnectorRuntimeInstallContext & { instanceId: string };

export type ConnectorRuntimeAdapter = {
  type: ConnectorRuntimeDefinition['type'];
  install(context: ConnectorRuntimeInstallContext): Promise<ConnectorInstance>;
  uninstall(context: ConnectorRuntimeUninstallContext): void;
  update?(context: ConnectorRuntimeUpdateContext): ConnectorInstance;
};

const adapters = new Map<ConnectorRuntimeDefinition['type'], ConnectorRuntimeAdapter>();

export function registerConnectorRuntimeAdapter(adapter: ConnectorRuntimeAdapter): void {
  if (adapters.has(adapter.type)) throw new Error(`Connector runtime adapter is already registered: ${adapter.type}`);
  adapters.set(adapter.type, adapter);
}

function installedInstance(config: Config, instanceId: string, connectorId: string): ConnectorInstance {
  const instance = listConnectorInstances(config).find((candidate) => candidate.instanceId === instanceId);
  if (!instance) throw new Error(`Connector "${connectorId}" was installed but could not be resolved.`);
  return instance;
}

function installRecord(
  config: Config,
  definition: ConnectorDefinition,
  extra: Record<string, unknown> = {},
  markerExtra: Record<string, unknown> = {},
): ConnectorInstance {
  const instanceId = definition.id;
  config.connectors = config.connectors ?? {};
  config.connectors.instances = {
    ...(config.connectors.instances ?? {}),
    [instanceId]: {
      xopcConnector: {
        managed: true,
        connectorId: definition.id,
        version: definition.version,
        enabled: true,
        displayName: definition.displayName,
        source: definition.source,
        artifactSha256: definition.provenance?.sha256,
        definition,
        ...markerExtra,
      },
      runtime: definition.runtime,
      ...extra,
    },
  };
  return installedInstance(config, instanceId, definition.id);
}

function uninstallRecord(config: Config, instanceId: string): void {
  const record = config.connectors?.instances?.[instanceId];
  if (!record) throw new Error(`Connector instance not found: ${instanceId}`);
  const nextInstances = { ...(config.connectors?.instances ?? {}) };
  delete nextInstances[instanceId];
  config.connectors = { ...(config.connectors ?? {}), instances: nextInstances };
}

function retainMcpOAuthSettings(existing: unknown, replacement: Record<string, unknown>): void {
  if (!isManagedConnectorServer(existing) || !isManagedConnectorServer(replacement)) return;
  if (existing.oauth && replacement.oauth && isDeepStrictEqual(existing.url, replacement.url)
    && existing.xopcConnector.connectorId === replacement.xopcConnector.connectorId
    && isDeepStrictEqual(existing.xopcConnector.definition?.runtime, replacement.xopcConnector.definition?.runtime)) {
    replacement.oauth = existing.oauth;
  }
}

registerConnectorRuntimeAdapter({
  type: 'cli',
  async install({ config, definition }) {
    if (definition.runtime.type !== 'cli') throw new Error('Invalid CLI runtime.');
    const adapter = getCliAdapter(definition.runtime.adapterId);
    if (definition.runtime.binaryVersion !== adapter.binaryVersion || definition.runtime.adapterVersion !== adapter.version) {
      throw new Error('CLI version does not match its registered adapter.');
    }
    await installCli(adapter);
    const instance = installRecord(config, definition);
    if (isXopcDatabaseOpen()) {
      const id = `${definition.id}-local-owner`;
      if (!getConnectorInstallation(id)) upsertConnectorInstallation({ id, connectorId: definition.id,
        principalId: 'local-owner', enabled: true, allowedAgentIds: [], maxScope: 'read', confirmationPolicy: 'writes', selectedAccountIds: null });
    }
    return instance;
  },
  uninstall({ config, instance }) {
    stopCliInstance(instance.instanceId, true);
    uninstallRecord(config, instance.instanceId);
  },
});

registerConnectorRuntimeAdapter({
  type: 'mcp',
  async install({ config, definition, input, resolver }) {
    if (definition.runtime.type !== 'mcp') throw new Error(`Invalid MCP connector definition: ${definition.id}`);
    const { serverId, server } = materializeConnectorMcpServer(definition, input);
    const existingServer = config.mcp?.servers?.[serverId];
    if (existingServer && !isManagedConnectorServer(existingServer)) {
      throw new Error(`MCP server "${serverId}" already exists and is not managed by Connectors.`);
    }
    retainMcpOAuthSettings(existingServer, server);
    await saveConnectorSecrets(definition, input, resolver);
    config.mcp = config.mcp ?? {};
    config.mcp.servers = { ...(config.mcp.servers ?? {}), [serverId]: server };
    const instance = installedInstance(config, serverId, definition.id);
    appendConnectorAuditRecord(config, serverId, { action: 'installed' });
    return instance;
  },
  uninstall({ config, definition, instance }) {
    const server = config.mcp?.servers?.[instance.instanceId];
    if (!server || !isManagedConnectorServer(server)) {
      throw new Error(`MCP server "${instance.instanceId}" is not managed by Connectors.`);
    }
    appendConnectorAuditRecord(config, instance.instanceId, { action: 'removed' });
    const nextServers = { ...(config.mcp?.servers ?? {}) };
    delete nextServers[instance.instanceId];
    config.mcp = { ...(config.mcp ?? {}), servers: nextServers };
    const stillUsed = Object.values(nextServers).some(
      (candidate) => isManagedConnectorServer(candidate) && candidate.xopcConnector.connectorId === definition.id,
    );
    if (!stillUsed && (definition.setup.secrets ?? []).length > 0) {
      const resolver = new CredentialResolver();
      for (const secret of definition.setup.secrets ?? []) {
        const provider = connectorSecretProviderId(definition.id, secret.key);
        void resolver.deleteProfile(`${provider}:default`).catch(() => undefined);
      }
    }
  },
  update({ config, definition, input, instanceId }) {
    if (definition.runtime.type !== 'mcp') throw new Error(`Invalid MCP connector definition: ${definition.id}`);
    const existingServer = config.mcp?.servers?.[instanceId];
    if (!existingServer || !isManagedConnectorServer(existingServer)) {
      throw new Error(`MCP server "${instanceId}" is not managed by Connectors.`);
    }
    // Preserve existing stored secrets when updating non-secret config fields.
    const effectiveSecrets: Record<string, string> = {};
    for (const [key, value] of Object.entries(input.secrets ?? {})) {
      if (typeof value === 'string') effectiveSecrets[key] = value;
    }
    for (const secret of definition.setup.secrets ?? []) {
      if (secret.required && !effectiveSecrets[secret.key]) {
        effectiveSecrets[secret.key] = `secret://retained/${secret.key}`;
      }
    }
    const { serverId, server } = materializeConnectorMcpServer(definition, {
      ...input,
      secrets: effectiveSecrets,
    });
    if (serverId !== instanceId) {
      throw new Error(`Connector config update cannot change server id from "${instanceId}" to "${serverId}".`);
    }
    retainMcpOAuthSettings(existingServer, server);
    const changed = ['url', 'type', 'oauth', 'auth', 'headers', 'command', 'args', 'cwd', 'env']
      .some(key => !isDeepStrictEqual(existingServer[key], server[key]));
    const { usage, lastConnectedAt, lastError, ...previousMarker } = existingServer.xopcConnector as Record<string, unknown>;
    config.mcp = config.mcp ?? {};
    config.mcp.servers = {
      ...(config.mcp.servers ?? {}),
      [serverId]: {
        ...server,
        ...(!changed ? {
          xopcOAuthCredentialId: typeof existingServer.xopcOAuthCredentialId === 'string' ? existingServer.xopcOAuthCredentialId : undefined,
          xopcConnectionCheck: existingServer.xopcConnectionCheck,
        } : {}),
        xopcConnector: {
          ...previousMarker,
          ...(server.xopcConnector as Record<string, unknown>),
          enabled: existingServer.xopcConnector.enabled,
          ...(!changed ? { usage, lastConnectedAt, lastError } : {}),
        },
      },
    };
    return installedInstance(config, serverId, definition.id);
  },
});

registerConnectorRuntimeAdapter({
  type: 'composio',
  async install({ config, definition, input, resolver }) {
    if (definition.runtime.type !== 'composio') throw new Error(`Invalid Composio connector definition: ${definition.id}`);
    if (definition.runtime.role !== 'toolkit') throw new Error('Configure Composio in connection service settings.');
    if (definition.runtime.role === 'toolkit') await assertComposioAccessConfigured(resolver);
    const existingInstallation = definition.runtime.role === 'toolkit' && isXopcDatabaseOpen()
      ? getConnectorInstallation(`${definition.id}-local-owner`)
      : undefined;
    const preservedScope = existingInstallation?.maxScope ?? 'read';
    const instance = installRecord(
      config,
      definition,
      definition.runtime.role === 'toolkit' ? { scope: preservedScope } : {},
      definition.runtime.role === 'toolkit' ? { config: input.config ?? {} } : {},
    );
    if (definition.runtime.role === 'toolkit' && isXopcDatabaseOpen()) {
      const installationId = `${definition.id}-local-owner`;
      upsertConnectorInstallation({
        id: installationId,
        connectorId: definition.id,
        principalId: 'local-owner',
        enabled: true,
        allowedAgentIds: existingInstallation?.allowedAgentIds ?? [],
        maxScope: preservedScope,
        confirmationPolicy: existingInstallation?.confirmationPolicy ?? 'writes',
        selectedAccountIds: existingInstallation?.selectedAccountIds ?? null,
        createdAt: existingInstallation?.createdAt,
      });
    }
    return instance;
  },
  uninstall({ config, definition, instance }) {
    if (definition.runtime.type !== 'composio') throw new Error(`Invalid Composio connector definition: ${definition.id}`);
    uninstallRecord(config, instance.instanceId);
    if (definition.runtime.role === 'toolkit' && isXopcDatabaseOpen()) {
      deleteConnectorInstallation(`${definition.id}-local-owner`);
    }
  },
  update({ config, definition, input, instanceId }) {
    if (definition.runtime.type !== 'composio' || definition.runtime.role !== 'toolkit') {
      throw new Error(`Invalid Composio toolkit definition: ${definition.id}`);
    }
    const record = config.connectors?.instances?.[instanceId];
    const marker = record?.xopcConnector;
    if (!marker || typeof marker !== 'object' || Array.isArray(marker)) {
      throw new Error(`Connector instance not found: ${instanceId}`);
    }
    const markerRecord = marker as Record<string, unknown>;
    if (markerRecord.managed !== true) throw new Error(`Connector instance not found: ${instanceId}`);
    record.xopcConnector = { ...markerRecord, config: input.config ?? {} };
    return installedInstance(config, instanceId, definition.id);
  },
});

registerConnectorRuntimeAdapter({
  type: 'memorySource',
  async install({ config, definition, input }) {
    return installRecord(config, definition, {}, { config: input.config ?? {} });
  },
  uninstall({ config, instance }) {
    uninstallRecord(config, instance.instanceId);
  },
  update({ config, definition, input, instanceId }) {
    const record = config.connectors?.instances?.[instanceId];
    const marker = record?.xopcConnector;
    if (!marker || typeof marker !== 'object' || Array.isArray(marker)) {
      throw new Error(`Connector instance not found: ${instanceId}`);
    }
    const markerRecord = marker as Record<string, unknown>;
    if (markerRecord.managed !== true) throw new Error(`Connector instance not found: ${instanceId}`);
    record.xopcConnector = { ...markerRecord, config: input.config ?? {} };
    return installedInstance(config, instanceId, definition.id);
  },
});

export function getConnectorRuntimeAdapter(type: ConnectorRuntimeDefinition['type']): ConnectorRuntimeAdapter {
  const adapter = adapters.get(type);
  if (!adapter) throw new Error(`Unknown connector runtime adapter: ${type}`);
  return adapter;
}
