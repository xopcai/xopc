import { createLogger } from '../utils/logger.js';
import type { Config } from '../config/schema.js';
import { loadModelsJson, type ModelsJsonConfig, type ProviderConfig } from '../config/models-json.js';
import { CredentialResolver } from '../auth/credentials.js';
import { refreshUnboundCatalog } from './unbound-catalog.js';
import { getApiKeyFromEnv } from './env-keys.js';
import { getModelCatalogStore, type ModelCatalogStore } from './model-catalog-store.js';
import { isLocalCompletionsProvider } from './local-model.js';
import { discoverProviderModels, isProviderApiDiscoverable } from './model-discovery.js';
import { getModelRegistry } from './model-registry.js';
import { isRetiredModelProvider } from './provider-policy.js';
import {
  getXopcCloudCatalogCoordinator,
  type CatalogReadiness,
  type XopcCloudCatalogCoordinator,
} from './xopc-cloud-catalog-coordinator.js';

const log = createLogger('ModelCatalogSync');
const DEFAULT_INTERVAL_MS = 6 * 60 * 60_000;

function localThinkingModelIds(provider: ProviderConfig): string[] {
  if (!provider.baseUrl || !isLocalCompletionsProvider(provider.baseUrl, provider.api)) return [];
  return (provider.models ?? [])
    .filter(model => model.reasoning !== false && !model.thinkingLevelMap && (!model.api || model.api === 'openai-completions'))
    .map(model => model.id);
}

export interface ModelCatalogSyncStatus {
  running: boolean;
  refreshing: boolean;
  lastAttemptAt?: number;
  lastSuccessAt?: number;
  lastError?: string;
  sourceErrors?: Record<string, string>;
}

export class ModelCatalogSyncService {
  private readonly xopcCloud: Pick<XopcCloudCatalogCoordinator, 'refresh'>;
  private timer: NodeJS.Timeout | null = null;
  private refreshPromise: Promise<CatalogReadiness> | null = null;
  private refreshAllPromise: Promise<{ updatedSources: string[] }> | null = null;
  private providerRefresh: Promise<string[]> | null = null;
  private status: ModelCatalogSyncStatus = { running: false, refreshing: false };

  constructor(
    private readonly options: {
      intervalMs?: number;
      onUpdated?: (modelCount: number) => void;
      xopcCloud?: Pick<XopcCloudCatalogCoordinator, 'refresh'>;
      getConfig?: () => Config;
      catalogStore?: ModelCatalogStore;
      loadProviders?: () => ModelsJsonConfig['providers'];
      discoverModels?: typeof discoverProviderModels;
      resolveStoredApiKey?: (providerId: string) => Promise<string | null>;
      refreshModels?: () => void;
      getModelCount?: () => number;
    } = {},
  ) {
    this.xopcCloud = options.xopcCloud ?? getXopcCloudCatalogCoordinator();
  }

  start(): void {
    if (this.status.running) return;
    const settings = this.options.getConfig?.().modelCatalog;
    if (settings?.enabled === false) return;
    this.status.running = true;
    if (settings?.refreshOnStartup !== false) {
      queueMicrotask(() => void this.refreshAll().catch(() => {}));
    }
    const intervalMs = this.options.intervalMs ?? (settings?.intervalHours ?? 6) * 60 * 60_000;
    this.timer = setInterval(
      () => void this.refreshAll().catch(() => {}),
      intervalMs || DEFAULT_INTERVAL_MS,
    );
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.status.running = false;
  }

  getStatus(): ModelCatalogSyncStatus {
    return { ...this.status, refreshing: this.status.refreshing || this.providerRefresh !== null };
  }

  refreshNow(): Promise<CatalogReadiness> {
    if (this.refreshPromise) return this.refreshPromise;
    this.status.refreshing = true;
    this.status.lastAttemptAt = Date.now();
    this.refreshPromise = this.xopcCloud.refresh('manual')
      .then((result) => {
        if (result.state === 'not-authorized') {
          this.status.lastError = result.error?.message;
          this.options.onUpdated?.(0);
        } else if (result.source === 'network' && !result.error) {
          this.status.lastSuccessAt = Date.now();
          this.status.lastError = undefined;
          this.options.onUpdated?.(result.modelCount);
        } else if (result.error) {
          this.status.lastError = result.error.message;
        }
        return result;
      })
      .catch((err) => {
        const errorMessage = err instanceof Error ? err.message : String(err);
        this.status.lastError = errorMessage;
        log.warn({ err, errorMessage }, `Model catalog refresh failed: ${errorMessage}`);
        throw err;
      })
      .finally(() => {
        this.status.refreshing = false;
        this.refreshPromise = null;
      });
    return this.refreshPromise;
  }

  refreshAll(): Promise<{ updatedSources: string[] }> {
    if (this.refreshAllPromise) return this.refreshAllPromise;
    this.status.refreshing = true;
    this.refreshAllPromise = this.refreshAllSources().finally(() => {
      this.status.refreshing = false;
      this.refreshAllPromise = null;
    });
    return this.refreshAllPromise;
  }

  private async refreshAllSources(): Promise<{ updatedSources: string[] }> {
    const updatedSources: string[] = [];
    const sourceErrors: Record<string, string> = {};
    try {
      const cloud = await this.refreshNow();
      if (cloud.source === 'network' && !cloud.error) updatedSources.push('xopc-cloud');
      if (cloud.error) sourceErrors['xopc-cloud'] = cloud.error.message;
    } catch (err) {
      sourceErrors['xopc-cloud'] = err instanceof Error ? err.message : String(err);
    }

    const providers = await this.refreshProviders(sourceErrors['xopc-cloud'] ?? null);
    try {
      if (await refreshUnboundCatalog()) {
        updatedSources.push('unbound');
        this.options.onUpdated?.(getModelRegistry().getAll().length);
      }
    } catch (err) {
      this.status.sourceErrors = {
        ...this.status.sourceErrors,
        unbound: err instanceof Error ? err.message : 'Unbound AI model discovery failed.',
      };
    }
    return { updatedSources: [...updatedSources, ...providers] };
  }

  refreshProviders(cloudError?: string | null): Promise<string[]> {
    // Re-read configuration after the previous refresh finishes. A save can replace an in-flight endpoint.
    const previous = this.providerRefresh;
    const pending = Promise.resolve(previous).catch(() => {}).then(() => this.refreshProviderSources(cloudError));
    this.providerRefresh = pending;
    return pending.finally(() => {
      if (this.providerRefresh === pending) this.providerRefresh = null;
    });
  }

  private async refreshProviderSources(cloudError?: string | null): Promise<string[]> {
    const loadProviders = this.options.loadProviders ?? (() => {
      const { config, error } = loadModelsJson();
      if (error) throw new Error(error);
      return config.providers;
    });
    const providers = loadProviders();
    const sourceErrors: Record<string, string> = {};
    const lastCloudError = cloudError === undefined ? this.status.sourceErrors?.['xopc-cloud'] : cloudError;
    if (lastCloudError) sourceErrors['xopc-cloud'] = lastCloudError;
    const discoverable = Object.entries(providers).filter(([providerId, provider]) =>
      !isRetiredModelProvider(providerId) &&
      typeof provider.baseUrl === 'string' &&
      isProviderApiDiscoverable(provider.api) && (
        provider.modelDiscovery?.enabled === true ||
        localThinkingModelIds(provider).length > 0
      ),
    );
    const catalogStore = this.options.catalogStore ?? getModelCatalogStore();
    const endpoints = new Map(discoverable);
    const removedSource = Object.entries(catalogStore.load().sources)
      .filter(([sourceId, source]) => sourceId.startsWith('provider:') && (
        endpoints.get(source.providerId)?.baseUrl !== source.baseUrl
        || (endpoints.get(source.providerId)?.api ?? 'openai-completions') !== source.api
      ))
      .map(([sourceId]) => catalogStore.removeSource(sourceId))
      .some(Boolean);
    const credentials = new CredentialResolver();
    const readStoredKey = this.options.resolveStoredApiKey ?? (id => credentials.resolveGatewayStoredApiKey(id));
    const results = await Promise.all(discoverable.map(async ([providerId, provider]) => {
      try {
        const resolvedApiKey = await readStoredKey(providerId) || getApiKeyFromEnv(providerId);
        // Capability refresh can enrich explicitly configured local models without enabling catalog sync.
        const thinkingModelIds = provider.modelDiscovery?.enabled ? undefined : new Set(localThinkingModelIds(provider));
        const models = await (this.options.discoverModels ?? discoverProviderModels)({
          providerId,
          baseUrl: provider.baseUrl!,
          apiKey: provider.apiKey,
          resolvedApiKey,
          api: provider.api,
          headers: provider.headers,
          thinkingModelIds,
        });
        if (JSON.stringify(loadProviders()[providerId]) !== JSON.stringify(provider)) return null;
        catalogStore.replaceSourceModels(`provider:${providerId}`, {
          providerId,
          baseUrl: provider.baseUrl!,
          api: provider.api === 'openai-responses' ? 'openai-responses' : 'openai-completions',
          etag: null,
          recommendedModel: null,
          lastSuccessAt: Date.now(),
        }, models.map((model) => ({
          id: model.id,
          name: model.name ?? model.id,
          kind: 'language',
          input: model.input ?? ['text'],
          output: ['text'],
          operations: provider.api === 'openai-responses' ? ['responses'] : ['chat.completions'],
          reasoning: model.reasoning ?? false,
          ...(model.thinkingLevelMap ? { thinkingLevelMap: model.thinkingLevelMap } : {}),
          contextWindow: model.contextWindow ?? 128_000,
          maxOutputTokens: model.maxTokens ?? null,
        })));
        return providerId;
      } catch (err) {
        sourceErrors[providerId] = err instanceof Error ? err.message : String(err);
        return null;
      }
    }));
    const updatedSources = results.filter(providerId => providerId !== null);
    if (updatedSources.length || removedSource) {
      (this.options.refreshModels ?? (() => getModelRegistry().refresh()))();
      this.status.lastSuccessAt = Date.now();
      this.options.onUpdated?.(
        this.options.getModelCount?.() ?? getModelRegistry().getAll().length,
      );
    }
    this.status.sourceErrors = Object.keys(sourceErrors).length > 0 ? sourceErrors : undefined;
    return updatedSources;
  }
}
