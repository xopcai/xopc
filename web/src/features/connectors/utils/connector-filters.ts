import type { ConnectorDefinition, ConnectorInstance } from '../connectors-api';
import type { McpServerRow } from '../mcp/mcp-config-api';

export function isProductConnector(connector: ConnectorDefinition): boolean {
  return !(connector.runtime.type === 'composio' && connector.runtime.role === 'credential');
}

export function installedConnectorMatchesQuery(instance: ConnectorInstance, query: string): boolean {
  const normalized = query.trim().toLowerCase();
  if (!normalized) return true;
  return [
    instance.displayName,
    instance.connectorId,
    instance.instanceId,
    instance.status,
    instance.connectionStatus ?? '',
    instance.materialized.type,
    instance.materialized.type === 'mcp' ? instance.materialized.serverId : instance.materialized.id,
  ].some((value) => value.toLowerCase().includes(normalized));
}

export function customServerMatchesQuery(row: McpServerRow, query: string): boolean {
  const normalized = query.trim().toLowerCase();
  if (!normalized) return true;
  return [row.displayName ?? '', row.id, row.command ?? '', row.url ?? '', row.transport].some((value) => value.toLowerCase().includes(normalized));
}
