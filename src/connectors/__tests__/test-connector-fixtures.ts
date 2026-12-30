import type { Config } from '../../config/schema.js';
import type { ConnectorDefinition } from '../types.js';

export function makeStoreComposioDefinition(
  id: string,
  toolkit: string,
  overrides: Partial<ConnectorDefinition> = {},
): ConnectorDefinition {
  const displayName = overrides.displayName ?? id
    .split(/[-_]+/)
    .map(part => part.slice(0, 1).toUpperCase() + part.slice(1))
    .join(' ');
  return {
    id,
    version: '1.0.0',
    displayName,
    description: `Connect ${displayName} via Store.`,
    category: 'automation',
    kind: 'composio',
    source: 'store',
    capabilities: ['tools', 'auth.oauth', 'events'],
    tags: ['composio', toolkit],
    auth: { mode: 'oauth', provider: 'composio' },
    setup: {},
    runtime: { type: 'composio', toolkit, role: 'toolkit' },
    sourceMeta: { provider: 'composio', label: 'Composio', official: false },
    ...overrides,
  };
}

export function attachStoreComposioToConfig(
  config: Config,
  definitions: readonly ConnectorDefinition[],
): Config {
  config.connectors = config.connectors ?? {};
  config.connectors.instances = { ...(config.connectors.instances ?? {}) };
  for (const definition of definitions) {
    config.connectors.instances[definition.id] = {
      xopcConnector: {
        managed: true,
        connectorId: definition.id,
        version: definition.version,
        enabled: true,
        displayName: definition.displayName,
        source: definition.source,
        definition,
      },
      runtime: definition.runtime,
      scope: 'read',
    };
  }
  return config;
}
