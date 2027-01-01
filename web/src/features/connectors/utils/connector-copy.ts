import type { ConnectorsSettingsMessages } from '@/i18n/messages';

import type { ConnectorDefinition, ConnectorSourceProvider } from '../connectors-api';

export function connectorDescription(
  connector: ConnectorDefinition,
  t: ConnectorsSettingsMessages,
): string {
  if (connector.description.trim() && (connector.source !== 'store' || /\p{Script=Han}/u.test(connector.description) === /\p{Script=Han}/u.test(t.connect))) return connector.description;
  if (connector.runtime.type !== 'composio') return connector.description;

  const descriptions = t.connectorDescriptions as Record<string, string>;
  return descriptions[connector.runtime.toolkit.toLowerCase()] ?? connector.description;
}

export function connectorSourceProvider(connector: ConnectorDefinition): ConnectorSourceProvider | null {
  if (connector.sourceMeta?.provider) return connector.sourceMeta.provider;
  if (connector.runtime.type === 'composio') return 'composio';
  if (connector.runtime.type === 'cli') return 'cli';
  if (connector.runtime.type === 'mcp') return 'official_mcp';
  return null;
}

export function connectorSourceLabel(
  connector: ConnectorDefinition,
  t: ConnectorsSettingsMessages,
): string | null {
  const provider = connectorSourceProvider(connector);
  if (!provider) return null;
  const labels = t.connectorSourceLabels as Record<string, string> | undefined;
  return labels?.[provider] ?? connector.sourceMeta?.label ?? provider;
}
