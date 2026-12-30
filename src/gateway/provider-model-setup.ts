import { getOAuthProviderCloudSupport, isOAuthProviderSupportedInRuntime } from '../auth/oauth/registry.js';
import { getAllModels, getModelsByProvider, getAllProviders, getProviderDisplayName, providerSupportsOAuth, isProviderConfigured, isProviderConfiguredSync, PROVIDER_META } from '../providers/index.js';
import { isCloudCellMode } from './security/cloud-edge-assertion.js';
import { getRecommendedModelsForProvider } from '../providers/presentation.js';
import { refreshUnboundCatalog } from '../providers/unbound-catalog.js';
import { getModelCatalogStore } from '../providers/model-catalog-store.js';
import { getImageGenerationProvider } from '../agent/image/generation/provider-registry.js';
import { listGlobalDefaults } from './global-defaults-admin.js';
import { getProviderSetupProfile, isInteractiveOnlyProvider } from '../providers/setup/profiles.js';
import type { SetupSnapshot } from '../providers/setup/engine.js';
import type { Config } from '../config/schema.js';
import { listSttProvidersForApi } from '../voice/stt/list-providers.js';
import { listTtsProvidersForApi } from '../voice/tts/list-providers.js';
import { readSetupVoiceState } from '../providers/setup/voice.js';

export async function loadProviderSetupSnapshot(provider: string, config?: Config): Promise<SetupSnapshot> {
  if (
    isCloudCellMode()
    && PROVIDER_META[provider]?.supportsOAuth
    && PROVIDER_META[provider]?.supportsApiKey === false
    && getOAuthProviderCloudSupport(provider) === 'unsupported'
  ) {
    throw new Error(`Provider "${provider}" is not available in XOPC Cloud.`);
  }
  const languageProvider = getAllProviders().includes(provider);
  const mediaProvider = getImageGenerationProvider(provider)
    || listSttProvidersForApi(config).providers.some(entry => entry.id === provider)
    || listTtsProvidersForApi(config).providers.some(entry => entry.id === provider);
  if (!languageProvider && !mediaProvider) throw new Error(`Unknown model provider: ${provider}`);
  const configured = languageProvider && await isProviderConfigured(provider);
  if (provider === 'unbound' && configured && !getModelsByProvider(provider).length) {
    await refreshUnboundCatalog();
  }
  return readProviderSetupSnapshot(provider, configured, config);
}

export function readProviderSetupSnapshot(provider: string, configured: boolean, config?: Config): SetupSnapshot {
  const languageProvider = getAllProviders().includes(provider);
  const models = languageProvider ? getModelsByProvider(provider) : [];
  const recommended = new Set((languageProvider ? getRecommendedModelsForProvider(provider) : []).map(model => model.ref));
  const source = getModelCatalogStore().getSource(provider);
  const image = getImageGenerationProvider(provider);
  const images = image?.models.filter(id => provider !== 'xopc-cloud' || source?.models.some(model => model.id === id && model.availability === 'available')) ?? [];
  const configuredProviders = new Set(getAllProviders().filter(isProviderConfiguredSync));
  const backgroundRestrictedModels = new Set(getAllModels().filter(model => isInteractiveOnlyProvider(model.provider, model.baseUrl)).map(model => `${model.provider}/${model.id}`));
  for (const model of models) {
    if (/^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(?=[:/]|$)/.test(model.baseUrl)) configuredProviders.add(provider);
  }
  const voice = config ? readSetupVoiceState(provider, config) : undefined;
  const imageConfigured = image?.isConfigured({ cfg: config }) ?? false;
  const nativeVoiceConfigured = Boolean(!['qwen-token-plan-cn', 'xopc-cloud'].includes(provider) && voice && Object.values(voice.choices).some(choices => choices.length));
  const supportsOAuth = providerSupportsOAuth(provider)
    && (!isCloudCellMode() || isOAuthProviderSupportedInRuntime(provider));
  return {
    ...(config ? { voice: voice! } : {}),
    configured: configured || configuredProviders.has(provider) || imageConfigured || nativeVoiceConfigured, configuredProviders, backgroundRestrictedModels, defaults: listGlobalDefaults().defaults,
    profile: getProviderSetupProfile(provider, getProviderDisplayName(provider), supportsOAuth, models[0]?.baseUrl),
    models: (!configured && !configuredProviders.has(provider) && (nativeVoiceConfigured || imageConfigured) ? [] : models).map(model => ({ ref: `${provider}/${model.id}`, name: model.name, vision: model.input.includes('image'), reasoning: model.reasoning, baseUrl: model.baseUrl, api: model.api, recommended: recommended.has(`${provider}/${model.id}`) })),
    images: (nativeVoiceConfigured && !imageConfigured && !configured ? [] : images).map(id => ({ ref: `${provider}/${id}`, name: id })),
  };
}
