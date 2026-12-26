import type { Config } from '../config/schema.js';
import { listConnectorAccounts } from '../storage/sqlite/connector-account-repository.js';
import { listConnectorConnections } from '../storage/sqlite/connector-repository.js';
import { listConnectorInstances } from './instances.js';
import { projectComposioConnectionStatus } from './runtime-status.js';
import type { ConnectorAccount, ConnectorConnection, ConnectorInstance } from './types.js';

/**
 * Projects live SQLite connection/account state onto materialized connector instances.
 * Shared by desktop (`GET /api/connectors/installed`) and mobile (`listCapabilities('connections')`)
 * so both surfaces derive identical status from a single batched read.
 */
export function projectConnectorInstances(
  instances: ConnectorInstance[],
  connections: ConnectorConnection[],
  accounts: ConnectorAccount[],
): ConnectorInstance[] {
  const activeCliConnectionsById = new Map<string, ConnectorConnection>();
  for (const connection of connections) {
    if (connection.provider === 'cli' && connection.status === 'active') {
      activeCliConnectionsById.set(connection.id, connection);
    }
  }

  const connectedCliInstances = new Set<string>();
  for (const account of accounts) {
    if (!account.enabled || !account.currentConnectionId) continue;
    const connection = activeCliConnectionsById.get(account.currentConnectionId);
    if (!connection || connection.connectorId !== account.connectorId) continue;
    const runtimeInstanceId = connection.metadata.runtimeInstanceId;
    if (typeof runtimeInstanceId === 'string') {
      connectedCliInstances.add(`${account.connectorId}\0${runtimeInstanceId}`);
    }
  }

  const withCli = instances.map((instance): ConnectorInstance => {
    if (instance.enabled && instance.materialized.type === 'cli') {
      const connected = connectedCliInstances.has(`${instance.connectorId}\0${instance.instanceId}`);
      return {
        ...instance,
        status: connected ? 'connected' : 'installed',
        authStatus: connected ? 'connected' : 'missing',
        connectionStatus: connected ? 'connected' : 'disconnected',
      };
    }
    return instance;
  });

  return projectComposioConnectionStatus(withCli, connections);
}

export function listProjectedConnectorInstances(
  config: Config,
  principalId = 'local-owner',
): ConnectorInstance[] {
  const instances = listConnectorInstances(config);
  if (instances.length === 0) return [];
  const hasCli = instances.some((instance) => instance.enabled && instance.materialized.type === 'cli');
  const hasComposio = instances.some((instance) => instance.enabled && instance.materialized.type === 'composio' && instance.materialized.role === 'toolkit');
  if (!hasCli && !hasComposio) return instances;
  const connections = listConnectorConnections({ principalId });
  const accounts = hasCli ? listConnectorAccounts({ principalId }) : [];
  return projectConnectorInstances(instances, connections, accounts);
}
