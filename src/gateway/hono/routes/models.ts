import { TENCENT_MPS_MUSIC_PROVIDER } from '@xopcai/gateway-contract';
import { withModelUsageOrigin } from '../../../providers/model-usage.js';
import { getProviderSetupProfile } from '../../../providers/setup/profiles.js';
import { registerProviderSetupRoutes } from './provider-setup.js';
import { getModelThinking } from '../../../providers/model-thinking.js';
import { resolveEffectiveAgentConfigForAgent } from '../../../config/agent-profile.js';
import { getExternalAgent, resolveExternalRuntimeModelsPayload } from '../../../agent/external/index.js';
import { computerModelProfile, isDedicatedComputerModel } from '../../../computer/model-policy.js';
import type { Hono } from 'hono';

import {
  getModelsJsonPath,
  loadModelsJson,
  saveModelsJson,
  validateModelsConfig,
  type ProviderConfig,
} from '../../../config/models-json.js';
import type { Config } from '../../../config/schema.js';
import {
  getImageGenerationProvider,
  reloadImageGenerationProviders,
  resolveImageGenerationCredentialMode,
} from '../../../agent/image/generation/provider-registry.js';
import { testApiKeyResolution } from '../../../config/resolve-config-value.js';
import {
  EXTENSION_PROVIDER_BASE_URL,
  getAllModels,
  getAvailableModels,
  getModelRegistry,
  getAllProviders,
  getProviderAuthState,
  isProviderConfigured,
  isProviderConfiguredSync,
  PROVIDER_META,
} from '../../../providers/index.js';
import {
  getProviderHint,
  getOnboardingFeaturedProviders,
  getRecommendedModelsForProvider,
  isRecommendedModel,
  sortModelsForPicker,
  sortProvidersForPicker,
} from '../../../providers/presentation.js';
import {
  getDomesticProviderPreset,
  getDomesticProviderPresetIds,
} from '../../../providers/domestic-presets.js';
import { discoverProviderModels, isProviderApiDiscoverable } from '../../../providers/model-discovery.js';
import { CredentialResolver } from '../../../auth/credentials.js';
import { SessionConfigStore } from '../../../session/config-store.js';
import { getModelCatalogStore } from '../../../providers/model-catalog-store.js';
import {
  XopcCloudAccountError,
  XopcCloudAccountService,
} from '../../../providers/xopc-cloud-account-service.js';
import { auditModelReferences } from '../../../providers/model-reference-auditor.js';
import { getProviderRegistry } from '../../../providers/plugin-registry.js';
import type { ProviderModelDefinition } from '../../../extensions/types/providers.js';
import type { GatewayService } from '../../service.js';
import {
  deleteCustomImageProvider,
  listCustomImageProviders,
  upsertCustomImageProvider,
} from '../../custom-image-providers.js';
import {
  applyImageGenerationCatalogUpdate,
  getAgentImageGenerationConfig,
  getDefaultImageGenerationConfig,
  getImageGenerationCatalog,
  prepareDefaultImageGenerationSetup,
  prepareImageGenerationSetup,
  verifyImageGenerationCredential,
} from '../../image-generation-setup.js';
import type { AuthenticatedRouteDeps } from './deps.js';
import { respondStartupUnavailable } from '../lib/startup-unavailable.js';
import { buildCapabilityPlansForConfig } from '../../../capabilities/readiness/index.js';
import { getXopcCloudCatalogCoordinator } from '../../../providers/xopc-cloud-catalog-coordinator.js';
import { dismissXopcCloudOnboarding, getXopcCloudOnboardingStatus } from '../../xopc-cloud-onboarding.js';
import { createLogger } from '../../../utils/logger.js';

const log = createLogger('Hono:Models');

function catalogDisplayNames(providerId: string, modelId: string): { displayNames?: Partial<Record<'zh-CN' | 'en', string>> } {
  const model = getModelCatalogStore().getSource(providerId)?.models.find(item => item.id === modelId);
  return model?.displayNames ? { displayNames: model.displayNames } : {};
}

function readModelsJsonProviderApiKey(providerId: string): string | undefined {
  const { config } = loadModelsJson(getModelsJsonPath());
  const entry = config.providers?.[providerId.trim()];
  const key = entry?.apiKey;
  return typeof key === 'string' && key.trim() ? key.trim() : undefined;
}

function readStringRecord(value: unknown): Record<string, string> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const entries = Object.entries(value as Record<string, unknown>).filter(
    (entry): entry is [string, string] => typeof entry[1] === 'string',
  );
  return entries.length > 0 ? Object.fromEntries(entries) : undefined;
}

/** Extension id from manifest `providers[]` (e.g. provider `demo` → extension `demo-provider`). */
function resolveExtensionIdForProvider(service: GatewayService, providerId: string): string | undefined {
  const loader = service.getExtensionLoader();
  if (!loader) return undefined;
  return loader.buildManifestRegistry().findByProvider(providerId)?.id;
}

/** Effective LLM REST base URL for a provider (models.json overrides included). */
function resolveProviderApiBaseUrl(providerId: string): string | undefined {
  const model = getModelRegistry().getAll().find((m) => m.provider === providerId);
  if (!model?.baseUrl || model.baseUrl === EXTENSION_PROVIDER_BASE_URL) return undefined;
  return model.baseUrl;
}

function mapPluginModel(providerId: string, model: ProviderModelDefinition, available: boolean) {
  return {
    id: `${providerId}/${model.id}`,
    name: model.name,
    provider: providerId,
    contextWindow: model.contextWindow ?? 128000,
    maxTokens: model.maxOutputTokens ?? 4096,
    reasoning: false,
    vision: model.supportsImages ?? false,
    thinking: { mode: 'none' as const, options: ['off' as const], initialValue: 'off' as const, supportsAdaptive: false as const },
    cost: { input: model.pricing?.input ?? 0, output: model.pricing?.output ?? 0 },
    available,
    recommended: isRecommendedModel(providerId, model.id),
    source: 'extension' as const,
  };
}

export function registerModelsRoutes(authenticated: Hono, deps: AuthenticatedRouteDeps): void {
  registerProviderSetupRoutes(authenticated, deps);
  const { service, strictRateLimitMiddleware } = deps;
  const catalogSync = service.getModelCatalogSync();
  const xopcCloudAccount = new XopcCloudAccountService();
  const refreshDiscoveredModels = () => {
    void catalogSync.refreshProviders().catch((err: unknown) => {
      const message = err instanceof Error ? err.message : String(err);
      log.warn({ err }, `Failed to refresh discovered models: ${message}`);
    });
  };

  authenticated.get('/api/models/cloud-onboarding', async (c) => {
    const [status, auth] = await Promise.all([
      getXopcCloudOnboardingStatus(),
      getProviderAuthState('xopc-cloud'),
    ]);
    return c.json({ ok: true, payload: { status, hasGrant: auth.authMode === 'oauth' } });
  });

  authenticated.put('/api/models/cloud-onboarding', strictRateLimitMiddleware, async (c) => {
    await dismissXopcCloudOnboarding();
    return c.json({ ok: true, payload: { status: 'dismissed' } });
  });

  authenticated.get('/api/models/catalog/status', (c) => {
    const readiness = getXopcCloudCatalogCoordinator().snapshot();
    return c.json({
      ok: true,
      payload: {
        ...catalogSync.getStatus(),
        hydratedFromDisk: readiness.source === 'disk',
        stale: readiness.state === 'stale',
        fetchedAt: readiness.fetchedAt,
        catalogVersion: readiness.catalogVersion,
        lastRefreshError: readiness.error,
      },
    });
  });

  authenticated.get('/api/capabilities/readiness', async (c) => {
    const auth = await getProviderAuthState('xopc-cloud');
    const catalog = getXopcCloudCatalogCoordinator().snapshot();
    const authorized = auth.authStatus === 'connected';
    const capabilities = buildCapabilityPlansForConfig(service.currentConfig, {
      providerReady: (providerId) => providerId === 'xopc-cloud'
        ? authorized
        : isProviderConfiguredSync(providerId),
    });
    const issues = [
      ...(auth.authStatus === 'not_connected' ? [{ code: 'oauth_not_connected', capability: null }] : []),
      ...(auth.authStatus === 'expired' ? [{ code: 'oauth_expired_refresh_failed', capability: null }] : []),
      ...(catalog.state === 'unavailable' ? [{ code: 'catalog_never_loaded', capability: null }] : []),
      ...(catalog.state === 'stale' ? [{ code: 'catalog_stale', capability: null }] : []),
      ...Object.values(capabilities)
        .filter((plan) => authorized && catalog.modelCount > 0 && plan.status === 'unavailable' && plan.capability !== 'computer-use')
        .map((plan) => ({ code: 'capability_not_published', capability: plan.capability })),
    ];
    return c.json({
      ok: true,
      payload: {
        provider: {
          id: 'xopc-cloud',
          authorized,
          authStatus: auth.authStatus,
          catalog,
        },
        capabilities,
        issues,
      },
    });
  });

  authenticated.get('/api/models/catalog', async (c) => {
    const catalog = getModelCatalogStore().load();
    const sessionConfigs = await new SessionConfigStore('').getAll();
    const references = auditModelReferences(sessionConfigs, { catalog });
    return c.json({
      ok: true,
      payload: {
        sources: catalog.sources,
        sync: catalogSync.getStatus(),
        references,
      },
    });
  });

  authenticated.post('/api/models/catalog/refresh', strictRateLimitMiddleware, async (c) => {
    const result = await catalogSync.refreshAll();
    return c.json({ ok: true, payload: result });
  });

  authenticated.get('/api/models/xopc-cloud/account-summary', async (c) => {
    try {
      const summary = await xopcCloudAccount.getSummary();
      if (!summary) {
        return c.json({ ok: false, error: { message: 'XOPC Cloud is not configured' } }, 404);
      }
      return c.json({ ok: true, payload: summary });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return c.json({
        ok: false,
        error: {
          message,
          ...(error instanceof XopcCloudAccountError && error.code ? { code: error.code } : {}),
        },
      }, 502);
    }
  });

  // GET /api/models-json - Get models.json configuration
  authenticated.get('/api/models-json', async (c) => {
    const path = getModelsJsonPath();
    const { config, error } = loadModelsJson(path);
    const registry = getModelRegistry();
    
    return c.json({
      ok: true,
      payload: {
        config,
        path,
        exists: error === undefined,
        loadError: error || registry.getError(),
      },
    });
  });

  // POST /api/models-json/validate - Validate models.json configuration
  authenticated.post('/api/models-json/validate', async (c) => {
    const body = await c.req.json();
    const { config } = body;
    
    const result = validateModelsConfig(config);
    
    return c.json({
      ok: true,
      payload: result,
    });
  });

  // PATCH /api/models-json - Save models.json configuration
  authenticated.patch('/api/models-json', async (c) => {
    const body = await c.req.json();
    const { config } = body;
    
    const path = getModelsJsonPath();
    const result = saveModelsJson(path, config);
    
    if (!result.success) {
      return c.json({ ok: false, error: result.error }, 400);
    }
    
    // Refresh registry
    const registry = getModelRegistry();
    registry.refresh();
    reloadImageGenerationProviders(config);
    
    // Emit event
    service.emit('models-json.updated', { 
      modelCount: registry.getAll().length,
    });
    refreshDiscoveredModels();
    
    return c.json({ 
      ok: true, 
      payload: { 
        saved: true,
        modelCount: registry.getAll().length,
      },
    });
  });

  // POST /api/models-json/reload - Hot reload models.json
  authenticated.post('/api/models-json/reload', async (c) => {
    const registry = getModelRegistry();
    registry.refresh();
    reloadImageGenerationProviders();
    
    const error = registry.getError();
    const models = registry.getAll();
    
    service.emit('models-json.reloaded', { 
      modelCount: models.length,
      error: error || undefined,
    });
    if (!error) refreshDiscoveredModels();
    
    return c.json({
      ok: true,
      payload: {
        modelCount: models.length,
        error,
      },
    });
  });

  // POST /api/models-json/test-api-key - Test API key resolution
  authenticated.post('/api/models-json/test-api-key', async (c) => {
    const body = await c.req.json();
    const { value } = body;
    
    const result = testApiKeyResolution(value);
    
    return c.json({
      ok: true,
      payload: result,
    });
  });

  // POST /api/models-json/discover-models - Best-effort /models discovery for OpenAI-compatible providers
  authenticated.post('/api/models-json/discover-models', strictRateLimitMiddleware, async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const rawProviderId = typeof body.providerId === 'string' ? body.providerId.trim() : '';
    const rawBaseUrl = typeof body.baseUrl === 'string' ? body.baseUrl.trim() : '';
    const rawApiKey = typeof body.apiKey === 'string' ? body.apiKey.trim() : undefined;
    const api = typeof body.api === 'string' ? body.api : undefined;
    const headers = readStringRecord(body.headers);

    if (!rawProviderId) {
      return c.json({ ok: false, error: { message: 'Missing providerId' } }, 400);
    }
    if (!rawBaseUrl || !URL.canParse(rawBaseUrl)) {
      return c.json({ ok: false, error: { message: 'Missing or invalid baseUrl' } }, 400);
    }
    const providerApi = api as ProviderConfig['api'];
    if (!isProviderApiDiscoverable(providerApi)) {
      return c.json({ ok: false, error: { message: 'Model discovery requires an OpenAI-compatible API type' } }, 400);
    }

    try {
      const models = await discoverProviderModels({
        providerId: rawProviderId,
        baseUrl: rawBaseUrl,
        apiKey: rawApiKey,
        api: providerApi,
        headers,
      });
      return c.json({
        ok: true,
        payload: {
          models: models.map((model) => ({
            id: model.id,
            name: model.name ?? model.id,
            input: model.input ?? ['text'],
            source: model.source,
          })),
        },
      });
    } catch (error) {
      return c.json(
        { ok: false, error: { message: error instanceof Error ? error.message : String(error) } },
        502,
      );
    }
  });

  // GET /api/models - Get available models (only configured providers)
  authenticated.get('/api/models', async (c) => {
    if (!service.isGatewayReady()) {
      return respondStartupUnavailable(c, 'models.list');
    }
    const agentId = c.req.query('agentId')?.trim();
    if (agentId) {
      const externalAgent = getExternalAgent(agentId);
      if (externalAgent) {
        const runtimePayload = await resolveExternalRuntimeModelsPayload(externalAgent.execution);
        const externalModels = runtimePayload.models.map((m) => ({
          id: m.id,
          name: m.name,
          provider: m.provider,
          contextWindow: m.contextWindow ?? 128000,
          maxTokens: 16384,
          reasoning: m.reasoning ?? false,
          ...(m.thinking ? { thinking: m.thinking } : {}),
          ...(m.serviceTiers?.length ? { serviceTiers: m.serviceTiers } : {}),
          vision: true,
          recommended: Boolean(m.isDefault),
          cost: { input: 0, output: 0 },
        }));
        return c.json({
          ok: true,
          payload: {
            models: externalModels,
            ...(runtimePayload.defaultModel ? { defaultId: runtimePayload.defaultModel } : {}),
          },
        });
      }
    }
    const pluginRegistry = getProviderRegistry();
    const models = sortModelsForPicker(await getAvailableModels()).map(m => ({
      id: `${m.provider}/${m.id}`,
      name: m.name,
      ...catalogDisplayNames(m.provider, m.id),
      provider: m.provider,
      ...(computerModelProfile(m) ? { computerUse: { profile: computerModelProfile(m)!, dedicated: isDedicatedComputerModel(m) } } : {}),
      contextWindow: m.contextWindow ?? 128000,
      maxTokens: m.maxTokens ?? 4096,
      reasoning: m.reasoning ?? false,
      thinking: getModelThinking(m),
      vision: m.input?.includes('image') ?? false,
      recommended: !isDedicatedComputerModel(m) && isRecommendedModel(m.provider, m.id),
      cost: {
        input: m.cost?.input ?? 0,
        output: m.cost?.output ?? 0,
      },
      ...(pluginRegistry.has(m.provider) ? { source: 'extension' as const } : {}),
    }));

    const existingIds = new Set(models.map(m => m.id));
    for (const plugin of pluginRegistry.listAll()) {
      for (const model of plugin.models) {
        const compositeId = `${plugin.id}/${model.id}`;
        if (!existingIds.has(compositeId)) {
          models.push(mapPluginModel(plugin.id, model, true));
          existingIds.add(compositeId);
        }
      }
    }

    models.sort((a, b) => {
      if (a.recommended !== b.recommended) return a.recommended ? -1 : 1;
      if (a.provider !== b.provider) return a.provider.localeCompare(b.provider);
      return a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });
    });

    let defaultId: string | undefined;
    if (agentId) {
      try {
        const configured = resolveEffectiveAgentConfigForAgent(agentId).config.models.chat.primary;
        const matches = models.filter(model => model.id === configured || model.id.endsWith(`/${configured}`));
        defaultId = models.find(model => model.id === configured)?.id ?? (matches.length === 1 ? matches[0].id : configured);
      } catch {
        // Historical sessions can reference a disabled or deleted agent; still return the catalog.
        defaultId = undefined;
      }
    }
    return c.json({ ok: true, payload: { models, ...(defaultId ? { defaultId } : {}) } });
  });

  authenticated.get('/api/image-generation/catalog', (c) => {
    return c.json({
      ok: true,
      payload: { providers: getImageGenerationCatalog(service.currentConfig as Config) },
    });
  });

  authenticated.get('/api/image-generation/custom-providers', (c) => {
    const loaded = loadModelsJson(getModelsJsonPath());
    if (loaded.error) {
      return c.json({ ok: false, error: { message: loaded.error } }, 409);
    }
    return c.json({
      ok: true,
      payload: { providers: listCustomImageProviders(loaded.config) },
    });
  });

  authenticated.put(
    '/api/image-generation/custom-providers/:providerId',
    strictRateLimitMiddleware,
    async (c) => {
      const loaded = loadModelsJson(getModelsJsonPath());
      if (loaded.error) {
        return c.json({ ok: false, error: { message: loaded.error } }, 409);
      }
      try {
        const body = await c.req.json();
        const next = upsertCustomImageProvider(
          loaded.config,
          c.req.param('providerId'),
          body,
        );
        const saved = saveModelsJson(getModelsJsonPath(), next);
        if (!saved.success) {
          return c.json({ ok: false, error: { message: saved.error } }, 400);
        }
        getModelRegistry().refresh();
        reloadImageGenerationProviders(next);
        service.emit('models-json.updated', { modelCount: getModelRegistry().getAll().length });
        return c.json({
          ok: true,
          payload: {
            provider: listCustomImageProviders(next).find(
              (entry) => entry.providerId === c.req.param('providerId'),
            ),
            providers: getImageGenerationCatalog(service.currentConfig as Config),
          },
        });
      } catch (error) {
        return c.json(
          { ok: false, error: { message: error instanceof Error ? error.message : String(error) } },
          400,
        );
      }
    },
  );

  authenticated.delete(
    '/api/image-generation/custom-providers/:providerId',
    strictRateLimitMiddleware,
    (c) => {
      const loaded = loadModelsJson(getModelsJsonPath());
      if (loaded.error) {
        return c.json({ ok: false, error: { message: loaded.error } }, 409);
      }
      try {
        const next = deleteCustomImageProvider(loaded.config, c.req.param('providerId'));
        const saved = saveModelsJson(getModelsJsonPath(), next);
        if (!saved.success) {
          return c.json({ ok: false, error: { message: saved.error } }, 400);
        }
        getModelRegistry().refresh();
        reloadImageGenerationProviders(next);
        service.emit('models-json.updated', { modelCount: getModelRegistry().getAll().length });
        return c.json({
          ok: true,
          payload: {
            deleted: c.req.param('providerId'),
            providers: getImageGenerationCatalog(service.currentConfig as Config),
          },
        });
      } catch (error) {
        return c.json(
          { ok: false, error: { message: error instanceof Error ? error.message : String(error) } },
          400,
        );
      }
    },
  );

  authenticated.put(
    '/api/image-generation/providers/:providerId/credential',
    strictRateLimitMiddleware,
    async (c) => {
      const providerId = c.req.param('providerId').trim();
      const provider = getImageGenerationProvider(providerId);
      if (!provider) {
        return c.json({ ok: false, error: { message: `Unknown image provider: ${providerId}` } }, 404);
      }
      if (resolveImageGenerationCredentialMode(provider) !== 'api-key') {
        return c.json({ ok: false, error: { message: 'This provider does not use an API key' } }, 400);
      }
      const body = await c.req.json().catch(() => null) as Record<string, unknown> | null;
      const apiKey = typeof body?.apiKey === 'string' ? body.apiKey.trim() : '';
      if (!apiKey) {
        return c.json({ ok: false, error: { message: 'API key is required' } }, 400);
      }
      await new CredentialResolver().saveApiKey(providerId, apiKey, { profileName: 'default' });
      return c.json({ ok: true, payload: { providerId, saved: true } });
    },
  );

  authenticated.post(
    '/api/image-generation/providers/:providerId/reveal-api-key',
    strictRateLimitMiddleware,
    async (c) => {
      const providerId = c.req.param('providerId').trim();
      if (!getImageGenerationProvider(providerId)) {
        return c.json({ ok: false, error: { message: `Unknown image provider: ${providerId}` } }, 404);
      }
      const apiKey = await new CredentialResolver().revealGatewayStoredApiKey(providerId);
      return c.json({
        ok: true,
        payload: { providerId, apiKey: apiKey ?? null, source: apiKey ? 'credential' : 'none' },
      });
    },
  );

  authenticated.delete(
    '/api/image-generation/providers/:providerId/credential',
    strictRateLimitMiddleware,
    async (c) => {
      const providerId = c.req.param('providerId').trim();
      if (!getImageGenerationProvider(providerId)) {
        return c.json({ ok: false, error: { message: `Unknown image provider: ${providerId}` } }, 404);
      }
      await new CredentialResolver().deleteProviderCredential(providerId);
      return c.json({ ok: true, payload: { providerId, deleted: true } });
    },
  );

  authenticated.post(
    '/api/image-generation/providers/:providerId/test',
    strictRateLimitMiddleware,
    async (c) => {
      const providerId = c.req.param('providerId').trim();
      const provider = getImageGenerationProvider(providerId);
      if (!provider) {
        return c.json({ ok: false, error: { message: `Unknown image provider: ${providerId}` } }, 404);
      }
      if (!provider.isConfigured({ cfg: service.currentConfig as Config })) {
        return c.json({ ok: false, error: { message: 'Provider credential is not configured' } }, 400);
      }
      const body = await c.req.json().catch(() => ({})) as Record<string, unknown>;
      const modelId = typeof body.modelId === 'string' && body.modelId.trim()
        ? body.modelId.trim()
        : provider.defaultModel;
      if (!provider.models.includes(modelId)) {
        return c.json({ ok: false, error: { message: `Unknown ${providerId} image model: ${modelId}` } }, 400);
      }
      const prompt = typeof body.prompt === 'string' && body.prompt.trim()
        ? body.prompt.trim()
        : 'A simple blue circle centered on a white background.';
      try {
        const result = await withModelUsageOrigin('interactive', () => provider.generateImage({
          provider: providerId,
          model: modelId,
          prompt,
          count: 1,
          cfg: service.currentConfig as Config,
          timeoutMs: 120_000,
        }));
        return c.json({
          ok: true,
          payload: {
            providerId,
            modelId: result.model ?? modelId,
            images: result.images.map((image) => ({
              mimeType: image.mimeType,
              fileName: image.fileName,
              dataUrl: `data:${image.mimeType};base64,${image.buffer.toString('base64')}`,
              ...(image.revisedPrompt ? { revisedPrompt: image.revisedPrompt } : {}),
            })),
          },
        });
      } catch (error) {
        return c.json(
          { ok: false, error: { message: error instanceof Error ? error.message : String(error) } },
          502,
        );
      }
    },
  );

  authenticated.get('/api/image-generation/default', (c) => c.json({
    ok: true,
    payload: getDefaultImageGenerationConfig(),
  }));

  authenticated.post(
    '/api/image-generation/default/setup',
    strictRateLimitMiddleware,
    async (c) => {
      const body = await c.req.json().catch(() => null) as Record<string, unknown> | null;
      if (!body || typeof body.providerId !== 'string') {
        return c.json({ ok: false, error: { message: 'providerId is required' } }, 400);
      }
      const prepared = prepareDefaultImageGenerationSetup(
        service.currentConfig as Config,
        {
          providerId: body.providerId,
          ...(typeof body.modelId === 'string' ? { modelId: body.modelId } : {}),
          ...(body.providerConfig && typeof body.providerConfig === 'object' && !Array.isArray(body.providerConfig)
            ? { providerConfig: body.providerConfig as Record<string, unknown> }
            : {}),
        },
      );
      if (prepared.ok === false) {
        return c.json({ ok: false, error: { message: prepared.error } }, 400);
      }

      const resolver = new CredentialResolver();
      const imageProvider = getImageGenerationProvider(prepared.providerId)!;
      const usesApiKey = resolveImageGenerationCredentialMode(imageProvider) === 'api-key';
      const previousKey = usesApiKey
        ? await resolver.revealGatewayStoredApiKey(prepared.providerId)
        : undefined;
      const suppliedKey = typeof body.apiKey === 'string' ? body.apiKey.trim() : '';
      const effectiveKey = usesApiKey
        ? suppliedKey || await resolver.resolveApiKey(prepared.providerId)
        : undefined;
      if (usesApiKey && !effectiveKey) {
        return c.json({ ok: false, error: { message: 'API key is required' } }, 400);
      }

      const verification = usesApiKey && suppliedKey
        ? await verifyImageGenerationCredential({
            providerId: prepared.providerId,
            apiKey: suppliedKey,
            baseUrl: typeof (body.providerConfig as Record<string, unknown> | undefined)?.baseUrl === 'string'
              ? (body.providerConfig as Record<string, string>).baseUrl
              : undefined,
          })
        : { verified: false, supported: false };
      if (verification.supported && !verification.verified) {
        return c.json({ ok: false, error: { message: verification.message ?? 'Credential verification failed' } }, 400);
      }

      if (usesApiKey && suppliedKey) {
        await resolver.saveApiKey(prepared.providerId, suppliedKey, { profileName: 'default' });
      }
      const saved = await service.saveConfig(prepared.config);
      if (!saved.saved) {
        if (usesApiKey && suppliedKey) {
          if (previousKey) {
            await resolver.saveApiKey(prepared.providerId, previousKey, { profileName: 'default' });
          } else {
            await resolver.deleteProfile(`${prepared.providerId}:default`);
          }
        }
        return c.json({ ok: false, error: { message: saved.error ?? 'Failed to save configuration' } }, 500);
      }
      await applyImageGenerationCatalogUpdate(prepared.catalogUpdate);
      return c.json({
        ok: true,
        payload: {
          default: getDefaultImageGenerationConfig(),
          providers: getImageGenerationCatalog(service.currentConfig as Config),
          verification,
        },
      });
    },
  );

  authenticated.get('/api/agents/:agentId/image-generation', (c) => {
    try {
      return c.json({
        ok: true,
        payload: getAgentImageGenerationConfig(c.req.param('agentId')),
      });
    } catch (error) {
      return c.json(
        { ok: false, error: { message: error instanceof Error ? error.message : String(error) } },
        404,
      );
    }
  });

  authenticated.post(
    '/api/agents/:agentId/image-generation/setup',
    strictRateLimitMiddleware,
    async (c) => {
      const body = await c.req.json().catch(() => null) as Record<string, unknown> | null;
      if (!body || typeof body.providerId !== 'string') {
        return c.json({ ok: false, error: { message: 'providerId is required' } }, 400);
      }
      const prepared = prepareImageGenerationSetup(
        service.currentConfig as Config,
        c.req.param('agentId'),
        {
          providerId: body.providerId,
          ...(typeof body.modelId === 'string' ? { modelId: body.modelId } : {}),
          ...(body.providerConfig && typeof body.providerConfig === 'object' && !Array.isArray(body.providerConfig)
            ? { providerConfig: body.providerConfig as Record<string, unknown> }
            : {}),
        },
      );
      if (prepared.ok === false) {
        return c.json({ ok: false, error: { message: prepared.error } }, 400);
      }

      const resolver = new CredentialResolver();
      const imageProvider = getImageGenerationProvider(prepared.providerId)!;
      const usesApiKey = resolveImageGenerationCredentialMode(imageProvider) === 'api-key';
      const previousKey = usesApiKey
        ? await resolver.revealGatewayStoredApiKey(prepared.providerId)
        : undefined;
      const suppliedKey = typeof body.apiKey === 'string' ? body.apiKey.trim() : '';
      const effectiveKey = usesApiKey
        ? suppliedKey || await resolver.resolveApiKey(prepared.providerId)
        : undefined;
      if (usesApiKey && !effectiveKey) {
        return c.json({ ok: false, error: { message: 'API key is required' } }, 400);
      }

      const verification = usesApiKey && suppliedKey
        ? await verifyImageGenerationCredential({
            providerId: prepared.providerId,
            apiKey: suppliedKey,
            baseUrl: typeof (body.providerConfig as Record<string, unknown> | undefined)?.baseUrl === 'string'
              ? (body.providerConfig as Record<string, string>).baseUrl
              : undefined,
          })
        : { verified: false, supported: false };
      if (verification.supported && !verification.verified) {
        return c.json({ ok: false, error: { message: verification.message ?? 'Credential verification failed' } }, 400);
      }

      if (usesApiKey && suppliedKey) {
        await resolver.saveApiKey(prepared.providerId, suppliedKey, { profileName: 'default' });
      }
      const saved = await service.saveConfig(prepared.config);
      if (!saved.saved) {
        if (usesApiKey && suppliedKey) {
          if (previousKey) {
            await resolver.saveApiKey(prepared.providerId, previousKey, { profileName: 'default' });
          } else {
            await resolver.deleteProfile(`${prepared.providerId}:default`);
          }
        }
        return c.json({ ok: false, error: { message: saved.error ?? 'Failed to save configuration' } }, 500);
      }
      await applyImageGenerationCatalogUpdate(prepared.catalogUpdate);
      return c.json({
        ok: true,
        payload: {
          agent: getAgentImageGenerationConfig(c.req.param('agentId')),
          providers: getImageGenerationCatalog(service.currentConfig as Config),
          verification,
        },
      });
    },
  );

  authenticated.post(
    '/api/image-generation/providers/:providerId/verify',
    strictRateLimitMiddleware,
    async (c) => {
      const body = await c.req.json().catch(() => null) as Record<string, unknown> | null;
      if (!body || typeof body.apiKey !== 'string') {
        return c.json({ ok: false, error: { message: 'apiKey is required' } }, 400);
      }
      const result = await verifyImageGenerationCredential({
        providerId: c.req.param('providerId'),
        apiKey: body.apiKey,
        baseUrl: typeof body.baseUrl === 'string' ? body.baseUrl : undefined,
      });
      return c.json({ ok: true, payload: result });
    },
  );

  // GET /api/providers - Get ALL available providers and models
  authenticated.get('/api/providers', async (c) => {
    const pluginRegistry = getProviderRegistry();
    const allModels = getAllModels();
    const availableModels = await getAvailableModels();
    const configured = new Set(availableModels.map(m => `${m.provider}/${m.id}`));

    const models = sortModelsForPicker(allModels).map(m => ({
      id: `${m.provider}/${m.id}`,
      name: m.name,
      ...catalogDisplayNames(m.provider, m.id),
      provider: m.provider,
      contextWindow: m.contextWindow ?? 128000,
      maxTokens: m.maxTokens ?? 4096,
      reasoning: m.reasoning ?? false,
      thinking: getModelThinking(m),
      vision: m.input?.includes('image') ?? false,
      recommended: isRecommendedModel(m.provider, m.id),
      cost: {
        input: m.cost?.input ?? 0,
        output: m.cost?.output ?? 0,
      },
      available: configured.has(`${m.provider}/${m.id}`),
      ...(pluginRegistry.has(m.provider) ? { source: 'extension' as const } : {}),
    }));

    const existingIds = new Set(models.map(m => m.id));
    for (const plugin of pluginRegistry.listAll()) {
      for (const model of plugin.models) {
        const compositeId = `${plugin.id}/${model.id}`;
        if (!existingIds.has(compositeId)) {
          models.push(mapPluginModel(plugin.id, model, configured.has(compositeId)));
          existingIds.add(compositeId);
        }
      }
    }

    models.sort((a, b) => {
      if (a.recommended !== b.recommended) return a.recommended ? -1 : 1;
      if (a.provider !== b.provider) return a.provider.localeCompare(b.provider);
      return a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });
    });

    return c.json({ ok: true, payload: { models } });
  });

  // GET /api/providers/meta - Get provider metadata (categories, display names)
  authenticated.get('/api/providers/meta', async (c) => {
    const providers = sortProvidersForPicker([...new Set([...getAllProviders(), ...getDomesticProviderPresetIds()])]);
    const pluginRegistry = getProviderRegistry();
    const modelCounts = new Map<string, number>();
    for (const model of getAllModels()) modelCounts.set(model.provider, (modelCounts.get(model.provider) ?? 0) + 1);
    const featuredProviders = new Set(getOnboardingFeaturedProviders());

    const meta = await Promise.all(
      providers.map(async (provider) => {
        const plugin = pluginRegistry.get(provider);
        const domesticPreset = getDomesticProviderPreset(provider);
        const extensionId = plugin
          ? resolveExtensionIdForProvider(service, provider)
          : undefined;
        const authState = await getProviderAuthState(provider);
        const configured = authState.authMode !== 'none' || (await isProviderConfigured(provider));
        const registryModelCount = modelCounts.get(provider) ?? 0;
        return {
          id: provider,
          setupProfile: getProviderSetupProfile(provider, PROVIDER_META[provider]?.name ?? domesticPreset?.displayName ?? provider, PROVIDER_META[provider]?.supportsOAuth, resolveProviderApiBaseUrl(provider)),
          name: plugin?.name ?? domesticPreset?.displayName ?? PROVIDER_META[provider]?.name ?? provider,
          category: plugin ? ('extension' as const) : PROVIDER_META[provider]?.category || (domesticPreset ? 'domestic' : 'specialty'),
          supportsOAuth: plugin ? false : (PROVIDER_META[provider]?.supportsOAuth ?? false),
          supportsApiKey: plugin ? false : (PROVIDER_META[provider]?.supportsApiKey ?? true),
          configured,
          onboardingFeatured: featuredProviders.has(provider),
          recommendedModels: getRecommendedModelsForProvider(provider),
          modelCount: registryModelCount || domesticPreset?.models.length || 0,
          ...(getProviderHint(provider) ? { hint: getProviderHint(provider) } : {}),
          activeKeySource: authState.authMode,
          authMode: authState.authMode,
          authStatus: authState.authStatus,
          ...(authState.expiresAt ? { expiresAt: authState.expiresAt } : {}),
          baseUrl: resolveProviderApiBaseUrl(provider),
          ...(extensionId ? { extensionId } : {}),
        };
      }),
    );

    const knownProviderIds = new Set(providers);
    for (const plugin of pluginRegistry.listAll()) {
      if (!knownProviderIds.has(plugin.id)) {
        const extensionId = resolveExtensionIdForProvider(service, plugin.id);
        meta.push({
          id: plugin.id,
          setupProfile: getProviderSetupProfile(plugin.id, plugin.name),
          name: plugin.name,
          category: 'extension',
          supportsOAuth: false,
          supportsApiKey: false,
          configured: true,
          onboardingFeatured: false,
          recommendedModels: getRecommendedModelsForProvider(plugin.id),
          modelCount: plugin.models.length,
          activeKeySource: 'extension',
          authMode: 'extension',
          authStatus: 'connected',
          baseUrl: resolveProviderApiBaseUrl(plugin.id),
          ...(extensionId ? { extensionId } : {}),
        });
      }
    }

    return c.json({ ok: true, payload: { providers: meta } });
  });

  /**
   * POST /api/providers/:providerId/reveal-api-key — plaintext key when stored in the
   * gateway credential store or models.json (not env vars or OAuth tokens).
   */
  authenticated.post(
    '/api/providers/:providerId/reveal-api-key',
    strictRateLimitMiddleware,
    async (c) => {
      const rawId = c.req.param('providerId')?.trim();
      if (!rawId) {
        return c.json({ ok: false, error: { message: 'Missing providerId' } }, 400);
      }
      const providerId = rawId.toLowerCase();
      if (providerId === 'boson') return c.json({ ok: false, error: { message: 'Manage Boson credentials in voice settings' } }, 403);
      if (providerId === TENCENT_MPS_MUSIC_PROVIDER) {
        return c.json({ ok: false, error: { message: 'Manage Tencent Cloud MPS credentials in music settings' } }, 403);
      }
      const resolver = new CredentialResolver();
      const stored = await resolver.revealGatewayStoredApiKey(providerId);
      if (stored) {
        return c.json({
          ok: true,
          payload: { id: providerId, apiKey: stored, source: 'credential' as const },
        });
      }
      const fromModelsJson = readModelsJsonProviderApiKey(providerId);
      if (fromModelsJson) {
        return c.json({
          ok: true,
          payload: { id: providerId, apiKey: fromModelsJson, source: 'models_json' as const },
        });
      }
      return c.json({
        ok: true,
        payload: { id: providerId, apiKey: null, source: 'none' as const },
      });
    },
  );

  // DELETE /api/providers/:providerId/key - Remove a provider's stored API key
  authenticated.delete('/api/providers/:providerId/key', strictRateLimitMiddleware, async (c) => {
    const providerId = c.req.param('providerId');
    if (!providerId) {
      return c.json({ ok: false, error: { message: 'Missing providerId' } }, 400);
    }

    const normalizedProvider = providerId.toLowerCase();
    const resolver = new CredentialResolver();

    try {
      await resolver.deleteProviderCredential(normalizedProvider);
      service.emit('provider.auth.changed', { provider: normalizedProvider, connected: false });
      if (loadModelsJson().config.providers?.[normalizedProvider]?.modelDiscovery?.enabled) refreshDiscoveredModels();
      return c.json({ ok: true, payload: { deleted: normalizedProvider } });
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      return c.json({ ok: false, error: { message: `Failed to delete key: ${errorMessage}` } }, 500);
    }
  });
}
