export const COMPOSIO_CONNECTOR_SOURCE = 'composio';
export const STORE_CONNECTOR_SOURCE = 'xopc-store';

export type ConnectorDiscoverySource = typeof STORE_CONNECTOR_SOURCE | typeof COMPOSIO_CONNECTOR_SOURCE;
