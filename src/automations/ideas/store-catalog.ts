import {
  listStoreAutomationIdeas,
  resolveSkillsStoreBaseUrl,
  type StoreAutomationIdeaEntry,
} from '../../agent/skills/marketplace/adapters/store/store-api-client.js';
import type { Config } from '../../config/schema.js';
import { DurableState } from '../../storage/sqlite/durable-state.js';
import { createLogger } from '../../utils/logger.js';
import { listBuiltinAutomationIdeaEntries } from './catalog.js';
import type { AutomationIdeaCatalogEntry, AutomationIdeaLocale } from './types.js';

const log = createLogger('AutomationIdeas:StoreCatalog');

const STORE_CATALOG_TTL_MS = 6 * 60 * 60_000;
const STORE_NEGATIVE_COOLDOWN_MS = 10 * 60_000;

interface CachedStoreCatalog {
  storeBaseUrl: string;
  locale: AutomationIdeaLocale;
  fetchedAt: number;
  version?: string;
  items: AutomationIdeaCatalogEntry[];
}

const persistedStoreCatalog = new DurableState<CachedStoreCatalog>('automations.ideas-store-catalog');
const memoryCache = new Map<string, CachedStoreCatalog>();
const failureCooldown = new Map<string, number>();

function cacheKey(storeBaseUrl: string, locale: AutomationIdeaLocale): string {
  return `${storeBaseUrl}::${locale}`;
}

function toCatalogEntry(item: StoreAutomationIdeaEntry): AutomationIdeaCatalogEntry {
  return {
    id: item.id.startsWith('store:') || item.id.startsWith('builtin:') ? item.id : `store:${item.id}`,
    intentKey: item.intentKey,
    source: 'store',
    category: item.category,
    icon: item.icon,
    scope: item.scope,
    title: item.title,
    summary: item.summary,
    cadenceLabel: item.cadenceLabel,
    prompt: item.prompt,
    activationMode: item.activationMode,
    ...(item.draft ? { draft: { ...item.draft } } : {}),
    requiredCapabilities: item.requiredCapabilities,
    audienceTags: item.audienceTags,
    dedupKeywords: item.dedupKeywords,
    priority: item.priority,
  };
}

function readPersistedCache(key: string): CachedStoreCatalog | undefined {
  try {
    return persistedStoreCatalog.get(key);
  } catch {
    return undefined;
  }
}

function writePersistedCache(key: string, entry: CachedStoreCatalog): void {
  try {
    persistedStoreCatalog.set(key, entry);
  } catch (err) {
    log.debug({ err, key }, 'Failed to persist automation ideas store catalog cache');
  }
}

export function mergeCatalogEntries(
  builtin: readonly AutomationIdeaCatalogEntry[],
  remote: readonly AutomationIdeaCatalogEntry[],
): AutomationIdeaCatalogEntry[] {
  if (remote.length === 0) return [...builtin];
  const byIntent = new Map<string, AutomationIdeaCatalogEntry>();
  const byId = new Map<string, AutomationIdeaCatalogEntry>();
  for (const item of builtin) {
    byIntent.set(item.intentKey, item);
    byId.set(item.id, item);
  }
  const merged: AutomationIdeaCatalogEntry[] = [];
  const consumedBuiltinIds = new Set<string>();
  for (const remoteItem of remote) {
    const matchingBuiltin = byId.get(remoteItem.id) ?? byIntent.get(remoteItem.intentKey);
    if (matchingBuiltin) {
      consumedBuiltinIds.add(matchingBuiltin.id);
      merged.push({
        ...remoteItem,
        dedupKeywords: Array.from(new Set([...matchingBuiltin.dedupKeywords, ...remoteItem.dedupKeywords])),
      });
    } else {
      merged.push(remoteItem);
    }
  }
  for (const item of builtin) {
    if (!consumedBuiltinIds.has(item.id)) {
      merged.push(item);
    }
  }
  return merged;
}

export interface LoadedAutomationIdeaCatalog {
  catalogSource: 'store' | 'cache' | 'builtin';
  entries: AutomationIdeaCatalogEntry[];
  fetchedAt?: number;
}

export async function loadAutomationIdeaCatalog(options: {
  config: Config;
  locale: AutomationIdeaLocale;
  forceRefresh?: boolean;
  now?: number;
  fetcher?: typeof listStoreAutomationIdeas;
}): Promise<LoadedAutomationIdeaCatalog> {
  const now = options.now ?? Date.now();
  const builtin = listBuiltinAutomationIdeaEntries(options.locale);
  const storeBaseUrl = resolveSkillsStoreBaseUrl(options.config);
  const key = cacheKey(storeBaseUrl, options.locale);

  const cached = memoryCache.get(key) ?? readPersistedCache(key);
  if (cached && !memoryCache.has(key)) {
    memoryCache.set(key, cached);
  }

  const cacheFresh = Boolean(cached && now - cached.fetchedAt < STORE_CATALOG_TTL_MS);
  if (!options.forceRefresh && cacheFresh && cached) {
    return {
      catalogSource: 'cache',
      entries: mergeCatalogEntries(builtin, cached.items),
      fetchedAt: cached.fetchedAt,
    };
  }

  const lastFailureAt = failureCooldown.get(key) ?? 0;
  if (!options.forceRefresh && lastFailureAt > 0 && now - lastFailureAt < STORE_NEGATIVE_COOLDOWN_MS) {
    if (cached) {
      return {
        catalogSource: 'cache',
        entries: mergeCatalogEntries(builtin, cached.items),
        fetchedAt: cached.fetchedAt,
      };
    }
    return { catalogSource: 'builtin', entries: builtin };
  }

  const fetchCatalog = options.fetcher ?? listStoreAutomationIdeas;
  try {
    const response = await fetchCatalog(options.config, options.locale);
    const remoteEntries = response.items.map(toCatalogEntry);
    const nextCache: CachedStoreCatalog = {
      storeBaseUrl,
      locale: options.locale,
      fetchedAt: now,
      ...(response.version ? { version: response.version } : {}),
      items: remoteEntries,
    };
    memoryCache.set(key, nextCache);
    failureCooldown.delete(key);
    writePersistedCache(key, nextCache);
    return {
      catalogSource: remoteEntries.length > 0 ? 'store' : 'builtin',
      entries: mergeCatalogEntries(builtin, remoteEntries),
      fetchedAt: now,
    };
  } catch (err) {
    failureCooldown.set(key, now);
    const errorMessage = err instanceof Error ? err.message : String(err);
    log.debug({ storeBaseUrl, locale: options.locale, errorMessage }, `Automation ideas store catalog unavailable; falling back locally: ${errorMessage}`);
    if (cached) {
      return {
        catalogSource: 'cache',
        entries: mergeCatalogEntries(builtin, cached.items),
        fetchedAt: cached.fetchedAt,
      };
    }
    return { catalogSource: 'builtin', entries: builtin };
  }
}

export function resetAutomationIdeasStoreCatalogCacheForTest(): void {
  memoryCache.clear();
  failureCooldown.clear();
}
