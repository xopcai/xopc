import type { Config } from '../config/schema.js';
import { isCloudCellMode } from '../infra/cloud-cell-mode.js';

import { BUILTIN_CONNECTORS } from './builtin-catalog.js';
import { connectorDefinitionFromManagedMarker } from './materialize.js';
import type { ConnectorDefinition } from './types.js';

const CLOUD_CELL_HIDDEN_BUILTIN_CONNECTORS = new Set(['local-files', 'filesystem']);

function availableBuiltinConnectors(): ConnectorDefinition[] {
  if (!isCloudCellMode()) return [...BUILTIN_CONNECTORS];
  return BUILTIN_CONNECTORS.filter((definition) => !CLOUD_CELL_HIDDEN_BUILTIN_CONNECTORS.has(definition.id));
}

function installedManagedDefinitions(config?: Config): ConnectorDefinition[] {
  if (!config) return [];
  const records = [...Object.values(config.connectors?.instances ?? {}), ...Object.values(config.mcp?.servers ?? {})];
  const definitions = new Map<string, ConnectorDefinition>();
  for (const record of records) {
    const definition = connectorDefinitionFromManagedMarker(record?.xopcConnector);
    if (definition) definitions.set(definition.id, definition);
  }
  return [...definitions.values()];
}

export function listLocalConnectors(): ConnectorDefinition[] {
  return availableBuiltinConnectors().sort((left, right) => left.displayName.localeCompare(right.displayName));
}

/** Return locally available connector definitions (builtins plus any installed managed connectors). */
export function listConnectorCatalog(config?: Config): ConnectorDefinition[] {
  const merged = new Map<string, ConnectorDefinition>();
  for (const definition of availableBuiltinConnectors()) merged.set(definition.id, definition);
  for (const definition of installedManagedDefinitions(config)) merged.set(definition.id, definition);
  return [...merged.values()].sort((left, right) => left.displayName.localeCompare(right.displayName));
}

export function getConnectorDefinition(connectorId: string, config?: Config): ConnectorDefinition | undefined {
  if (config) {
    const installed = installedManagedDefinitions(config).find(definition => definition.id === connectorId);
    if (installed) return installed;
  }
  return availableBuiltinConnectors().find(definition => definition.id === connectorId);
}
