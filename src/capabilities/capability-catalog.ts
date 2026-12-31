import { listAgentEntries, resolveDefaultAgentId } from '../agent/agent-scope.js';
import { getCachedExternalRuntimeProbe, getExternalAgentDriver } from '../agent/external/index.js';
import { getMcpConnectionCheck } from '../agent/mcp/connection-drafts.js';
import { listStoreConnectorCatalog, storeConnectorCategoryLabels } from '../capabilities/store-connector.js';
import { isBundledChannelExtension } from '../channels/bundled-channel-extensions.js';
import { buildChannelCatalogForConfig, buildChannelCatalogFromSnapshot, getChannelSetupStatus } from '../channels/catalog/channel-catalog-service.js';
import { getConnectorDefinition, listConnectorCatalog } from '../connectors/catalog.js';
import { listProjectedConnectorInstances } from '../connectors/status-projection.js';
import { assistantAgentId } from '../assistant/repository.js';
import type { Config } from '../config/schema.js';
import type { ExtensionMetadataSnapshot } from '../extensions/extension-metadata-snapshot.js';
import { isManagedConnectorServer } from '../connectors/materialize.js';

export const mobileCapabilityCategories = ['skills', 'connections', 'agents', 'channels'] as const;
export type MobileCapabilityCategory = typeof mobileCapabilityCategories[number];

type Group = 'installed' | 'available' | 'connected' | 'configured' | 'disabled' | 'attention' | 'assistant' | 'expert';

export type CapabilityHealthStatus =
  | 'ready'
  | 'not_installed'
  | 'account_missing'
  | 'auth_expired'
  | 'device_offline'
  | 'disabled';

export type MobileCapabilityRow = {
  id: string;
  name: string;
  description?: string;
  group: Group;
  status?: CapabilityHealthStatus;
  storeCategory?: string;
  storeCategoryLabel?: string;
  avatar?: string;
  iconUrl?: string;
  version?: string;
  targetId?: string;
  issue?: string;
};

export type CapabilityCatalogPage = {
  items: MobileCapabilityRow[];
  incomplete?: boolean;
};

type Locale = 'en' | 'zh-CN';

const channelIcons = new Map([
  ['dingtalk', '/connector-icons/dingtalk-mark.svg'],
  ['discord', '/connector-icons/discord.svg'],
  ['feishu', '/channel-icons/feishu.svg'],
  ['lark', '/channel-icons/lark.svg'],
  ['slack', '/connector-icons/slack.svg'],
  ['telegram', '/channel-icons/telegram.svg'],
  ['wechat', '/channel-icons/wechat.svg'],
  ['wecom', '/connector-icons/wecom.svg'],
  ['weixin', '/channel-icons/weixin.svg'],
]);

export type CapabilityCatalogSource = {
  config: Config;
  skills: ReadonlyArray<{ directoryId: string; name: string; description?: string; enabled?: boolean;
    localizations?: Partial<Record<Locale, { displayName?: string; description?: string }>> }>;
  channelSnapshot?: ExtensionMetadataSnapshot;
  runningChannels?: ReadonlySet<string>;
};

export type CapabilityChannelState = Pick<CapabilityCatalogSource, 'channelSnapshot' | 'runningChannels'>;

async function connections(config: Config, locale: Locale): Promise<CapabilityCatalogPage> {
  const definitions = listConnectorCatalog(config);
  const instances = listProjectedConnectorInstances(config);
  const rows = new Map<string, MobileCapabilityRow>();
  for (const instance of instances) {
    const id = instance.connectorId;
    const connected = instance.enabled && (instance.status === 'connected' || instance.connectionStatus === 'connected');
    const authExpired = instance.authStatus === 'expired'
      || instance.authStatus === 'unauthorized'
      || instance.connectionStatus === 'unauthorized'
      || instance.status === 'unauthorized';
    const accountMissing = instance.authStatus === 'missing' || instance.status === 'not_configured';
    const offlineOrError = instance.connectionStatus === 'error'
      || instance.status === 'failed'
      || instance.status === 'degraded';
    const group: Group = connected ? 'connected' : !instance.enabled ? 'disabled'
      : authExpired || accountMissing || offlineOrError ? 'attention' : 'configured';
    const status: CapabilityHealthStatus = connected ? 'ready'
      : !instance.enabled ? 'disabled'
      : authExpired ? 'auth_expired'
      : accountMissing ? 'account_missing'
      : offlineOrError ? 'device_offline'
      : 'account_missing';
    const priority = ['disabled', 'attention', 'configured', 'connected'];
    if (priority.indexOf(rows.get(id)?.group ?? '') >= priority.indexOf(group)) continue;
    const definition = getConnectorDefinition(id, config);
    rows.set(id, { id, name: instance.displayName, description: definition?.description, group, status, iconUrl: definition?.branding?.logoUrl });
  }
  for (const entry of definitions) {
    if (!rows.has(entry.id)) rows.set(entry.id, {
      id: entry.id, name: entry.displayName, description: entry.description, group: 'available', status: 'account_missing', iconUrl: entry.branding?.logoUrl,
    });
  }

  for (const [targetId, server] of Object.entries(config.mcp?.servers ?? {})) {
    if (isManagedConnectorServer(server)) continue;
    const id = targetId === 'setup' ? 'mcp:server:setup' : 'mcp:' + targetId;
    const isConnected = Boolean(server.url && getMcpConnectionCheck(server));
    rows.set(id, { id, targetId, name: server.displayName ?? targetId,
      group: server.enabled === false ? 'disabled' : isConnected ? 'connected' : 'configured',
      status: server.enabled === false ? 'disabled' : isConnected ? 'ready' : 'account_missing' });
  }

  const [store, categoryLabels] = await Promise.all([
    listStoreConnectorCatalog(config, { sort: 'downloads' }).catch(() => undefined),
    storeConnectorCategoryLabels(config, locale),
  ]);
  // Installation normalizes market ids to runtime types. Only built-ins use those types as categories.
  const categories = new Map<string, string>();
  for (const definition of definitions) {
    if (definition.source === 'builtin') categories.set(definition.id, definition.category);
  }
  for (const entry of store ?? []) {
    if (typeof entry.category === 'string' && entry.category.trim()) {
      categories.set(entry.name, entry.category.trim());
    }
    const local = rows.get(entry.name);
    if (local) {
      local.iconUrl ??= entry.branding?.iconUrl;
      continue;
    }
    const labels = entry.localizations?.[locale];
    rows.set(entry.name, {
      id: entry.name, name: labels?.displayName ?? entry.name, description: labels?.description ?? entry.description,
      group: 'available', status: 'not_installed', iconUrl: entry.branding?.iconUrl,
    });
  }
  for (const row of rows.values()) {
    const category = categories.get(row.id) ?? (row.id.startsWith('mcp:') ? 'custom' : undefined);
    if (category) {
      row.storeCategory = category;
      row.storeCategoryLabel = categoryLabels.get(category) ?? category;
    }
  }
  return { items: [...rows.values()], ...(!store ? { incomplete: true } : {}) };
}

export async function listCapabilities(source: CapabilityCatalogSource, category: MobileCapabilityCategory, language: string): Promise<CapabilityCatalogPage> {
  const locale = language.toLowerCase().startsWith('zh') ? 'zh-CN' : 'en';
  switch (category) {
    case 'skills': {
      return { items: source.skills.map(entry => ({
        id: entry.directoryId, name: entry.localizations?.[locale]?.displayName ?? entry.name,
        description: entry.localizations?.[locale]?.description ?? entry.description,
        group: entry.enabled === false ? 'disabled' : 'installed',
        status: entry.enabled === false ? 'disabled' : 'ready',
      })) };
    }
    case 'connections':
      return connections(source.config, locale);
    case 'agents': {
      const defaultId = resolveDefaultAgentId();
      const personalId = assistantAgentId('local-owner');
      const items = listAgentEntries().filter(agent => agent.id !== personalId)
        .sort((first, second) => first.id.localeCompare(second.id))
        .map((agent): MobileCapabilityRow => {
          const externalDriver = agent.execution ? getExternalAgentDriver(agent.execution.kind) : undefined;
          const cachedProbe = agent.execution ? getCachedExternalRuntimeProbe(agent.execution) : undefined;
          const externalAttention = Boolean(agent.execution && agent.enabled !== false && cachedProbe && cachedProbe.status !== 'ready');
          const fallbackDesc = externalDriver
            ? (locale === 'zh-CN' ? `${externalDriver.label} 宿主机编程运行时` : `${externalDriver.label} host coding runtime`)
            : undefined;
          return {
            id: agent.id,
            name: agent.profile?.name ?? agent.id,
            description: agent.profile?.description?.trim() || fallbackDesc,
            avatar: agent.profile?.avatar,
            group: agent.enabled === false
              ? 'disabled'
              : externalAttention
                ? 'attention'
                : agent.id === defaultId ? 'assistant' : 'expert',
            ...(externalAttention && cachedProbe?.message ? { issue: cachedProbe.message } : {}),
          };
        });
      return { items };
    }
    case 'channels': {
      const { config, channelSnapshot, runningChannels } = source;
      const { entries } = channelSnapshot
        ? buildChannelCatalogFromSnapshot(channelSnapshot, { locale })
        : buildChannelCatalogForConfig(config, { locale });
      return { items: entries.map(entry => {
        const status = getChannelSetupStatus(config, entry.id, entry);
        const running = runningChannels?.has(entry.id) ?? false;
        const { code } = status.issues[0] ?? {};
        const group: Group = running && status.enabled ? 'connected' : status.enabled
          ? status.ready ? (runningChannels ? 'attention' : 'configured') : 'attention'
          : status.ready ? 'disabled' : 'available';
        const healthStatus: CapabilityHealthStatus = running && status.enabled ? 'ready'
          : status.enabled ? (status.ready ? (runningChannels ? 'device_offline' : 'ready') : 'account_missing')
          : status.ready ? 'disabled' : 'account_missing';
        return { id: entry.id, name: entry.label, description: entry.description,
          group,
          status: healthStatus,
          issue: code,
          iconUrl: channelIcons.get(entry.id),
        };
      }) };
    }
  }
}
