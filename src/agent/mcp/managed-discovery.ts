import { storeConnectorCandidateRef } from '../../capabilities/store-connector.js';
import type { Config } from '../../config/schema.js';
import { getConnectorDefinition, listConnectorCatalog } from '../../connectors/catalog.js';
import { connectionCandidates } from '../../connectors/connection-candidates.js';
import { listConnectorInstances } from '../../connectors/instances.js';
import { listIntegrationPackages, resolveSkillsStoreBaseUrl } from '../skills/marketplace/adapters/store/store-api-client.js';

export type ManagedMatch = { label: string; kind: 'connector'; managementPath: string; candidateRef?: string };

function matches(serviceName: string, ...names: Array<string | undefined>) {
  const normalize = (name: string) => name.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
  const target = normalize(serviceName);
  return Boolean(target) && names.some(name => name && normalize(name) === target);
}

export async function findManagedMcpIntegrations(config: Config, serviceName: string, signal?: AbortSignal, includeInstalled = true): Promise<ManagedMatch[]> {
  const instances = includeInstalled ? listConnectorInstances(config) : [];
  const connected = instances.filter(instance => matches(serviceName, instance.connectorId, instance.displayName,
    getConnectorDefinition(instance.connectorId, config)?.displayName));
  if (connected.length) return connected.map(instance => ({
    kind: 'connector', label: instance.displayName ?? instance.connectorId,
    managementPath: `/capabilities/connectors?tab=connected&instance=${encodeURIComponent(instance.instanceId)}`,
  }));

  const localCatalog = listConnectorCatalog(config).filter(entry =>
    matches(serviceName, entry.id, entry.displayName, entry.runtime.type === 'composio' ? entry.runtime.toolkit : undefined));
  if (localCatalog.length) {
    const supported = new Set(connectionCandidates(serviceName, { config }).map(candidate => candidate.candidateRef));
    return localCatalog.map(entry => ({
      kind: 'connector', label: entry.displayName, ...(supported.has(entry.id) ? { candidateRef: entry.id } : {}),
      managementPath: `/capabilities/connectors?tab=discover&connector=${encodeURIComponent(entry.id)}`,
    }));
  }

  const catalogSignal = signal ? AbortSignal.any([signal, AbortSignal.timeout(6000)]) : AbortSignal.timeout(6000);
  try {
    const base = resolveSkillsStoreBaseUrl(config);
    const { items } = await listIntegrationPackages(base, { q: serviceName, page: 1, pageSize: 20 }, { type: 'connector', signal: catalogSignal });
    signal?.throwIfAborted();
    return items.flatMap((item): ManagedMatch[] => {
      if (item.type !== 'connector' || !item.latestVersion) return [];
      const manifest = item.connectorManifest as { displayName?: unknown; runtime?: { toolkit?: unknown } } | undefined;
      const label = typeof manifest?.displayName === 'string' ? manifest.displayName : item.localizations?.en?.displayName ?? item.name;
      const toolkit = typeof manifest?.runtime?.toolkit === 'string' ? manifest.runtime.toolkit : undefined;
      if (!matches(serviceName, item.name, label, toolkit, item.localizations?.['zh-CN']?.displayName)) return [];
      return [{
        kind: 'connector',
        label,
        managementPath: `/capabilities/connectors?tab=discover&storeConnector=${encodeURIComponent(item.name)}`,
        candidateRef: storeConnectorCandidateRef(item.name, item.latestVersion),
      }];
    });
  } catch (error) {
    if (signal?.aborted) throw error;
    return [];
  }
}
