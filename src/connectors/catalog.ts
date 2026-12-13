import type { Config } from '../config/schema.js';
import { getCachedConnectorCatalogEntry, listCachedConnectorCatalogEntries } from '../storage/sqlite/connector-repository.js';
import { isXopcDatabaseOpen } from '../storage/sqlite/connection.js';

import { BUILTIN_CONNECTORS } from './builtin-catalog.js';
import { connectorDefinitionFromManagedMarker } from './materialize.js';
import type { ConnectorDefinition } from './types.js';

export function listLocalConnectors(): ConnectorDefinition[] {
  return [...BUILTIN_CONNECTORS].sort((left, right) => left.displayName.localeCompare(right.displayName));
}

/** The discovery index uses verified entries cached from the configured Composio catalog. */
export function listConnectorCatalog(): ConnectorDefinition[] {
  const composio = isXopcDatabaseOpen() ? listCachedConnectorCatalogEntries('composio')
    .map(entry => entry.definition)
    .filter(definition => definition.verificationLevel === 'verified' && definition.integrationStrategy?.preferred !== false) : [];
  return [...BUILTIN_CONNECTORS, ...composio].sort((left, right) => left.displayName.localeCompare(right.displayName));
}

export function getConnectorDefinition(connectorId: string, config?: Config): ConnectorDefinition | undefined {
  if (config) {
    const records = [...Object.values(config.connectors?.instances ?? {}), ...Object.values(config.mcp?.servers ?? {})];
    for (const record of records) {
      const definition = connectorDefinitionFromManagedMarker(record?.xopcConnector);
      if (definition?.id === connectorId) return definition;
    }
  }
  return BUILTIN_CONNECTORS.find(definition => definition.id === connectorId)
    ?? (isXopcDatabaseOpen() ? getCachedConnectorCatalogEntry(connectorId)?.definition : undefined);
}
