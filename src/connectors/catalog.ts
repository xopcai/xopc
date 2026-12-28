import type { Config } from '../config/schema.js';
import { isCloudCellMode } from '../gateway/security/cloud-edge-assertion.js';
import { getCachedConnectorCatalogEntry, listCachedConnectorCatalogEntries } from '../storage/sqlite/connector-repository.js';
import { isXopcDatabaseOpen } from '../storage/sqlite/connection.js';

import { BUILTIN_CONNECTORS } from './builtin-catalog.js';
import { connectorDefinitionFromManagedMarker } from './materialize.js';
import type { ConnectorDefinition } from './types.js';

const CLOUD_CELL_HIDDEN_BUILTIN_CONNECTORS = new Set(['local-files', 'filesystem']);

function availableBuiltinConnectors(): ConnectorDefinition[] {
  if (!isCloudCellMode()) return [...BUILTIN_CONNECTORS];
  return BUILTIN_CONNECTORS.filter((definition) => !CLOUD_CELL_HIDDEN_BUILTIN_CONNECTORS.has(definition.id));
}

export function listLocalConnectors(): ConnectorDefinition[] {
  return availableBuiltinConnectors().sort((left, right) => left.displayName.localeCompare(right.displayName));
}

/** The discovery index uses verified entries cached from the configured Composio catalog. */
export function listConnectorCatalog(): ConnectorDefinition[] {
  const composio = isXopcDatabaseOpen() ? listCachedConnectorCatalogEntries('composio')
    .map(entry => entry.definition)
    .filter(definition => definition.verificationLevel === 'verified' && definition.integrationStrategy?.preferred !== false) : [];
  return [...availableBuiltinConnectors(), ...composio].sort((left, right) => left.displayName.localeCompare(right.displayName));
}

export function getConnectorDefinition(connectorId: string, config?: Config): ConnectorDefinition | undefined {
  if (config) {
    const records = [...Object.values(config.connectors?.instances ?? {}), ...Object.values(config.mcp?.servers ?? {})];
    for (const record of records) {
      const definition = connectorDefinitionFromManagedMarker(record?.xopcConnector);
      if (definition?.id === connectorId) return definition;
    }
  }
  return availableBuiltinConnectors().find(definition => definition.id === connectorId)
    ?? (isXopcDatabaseOpen() ? getCachedConnectorCatalogEntry(connectorId)?.definition : undefined);
}
