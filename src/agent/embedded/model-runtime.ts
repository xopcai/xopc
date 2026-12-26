import { InMemoryCredentialStore, InMemoryModelsStore } from '@earendil-works/pi-ai';
import type { ModelRuntime } from '@earendil-works/pi-coding-agent';

import { CredentialResolver } from '../../auth/credentials.js';
import { XopcModelCredentialStore } from '../../auth/model-credential-store.js';
import { resolveProviderApiKeySync } from '../../auth/sync-provider-auth.js';
import { resolveModelsJsonPath } from '../../config/paths.js';
import { getApiKeySync } from '../../providers/index.js';
import { registerBundledOAuthFlows } from '../../providers/register-bundled-oauth-flows.js';
import { registerRuntimeModelProvider, registerRuntimeProviders } from '../../providers/register-runtime-providers.js';
import { getDomesticProviderPreset } from '../../providers/domestic-presets.js';
import { assertCurrentModelProvider } from '../../providers/provider-policy.js';

export interface CreateEmbeddedModelRuntimeOptions {
  /** Skip reading local ~/.xopc/models.json and credential files from disk (ADR 0004). */
  diskless?: boolean;
  /** Optional per-request API key resolver (e.g. tenant token in Cloud Brain workers). */
  resolveApiKey?: (providerId: string) => Promise<string | undefined>;
}

export function resolveEmbeddedProviderApiKeySync(providerId: string): string | undefined {
  return resolveProviderApiKeySync(providerId) ?? getApiKeySync(providerId);
}

export async function createEmbeddedModelRuntime(
  providerId: string,
  options: CreateEmbeddedModelRuntimeOptions = {},
): Promise<ModelRuntime> {
  assertCurrentModelProvider(providerId);
  const { ModelRuntime } = await import('@earendil-works/pi-coding-agent');

  if (options.diskless) {
    const modelRuntime = await ModelRuntime.create({
      credentials: new InMemoryCredentialStore(),
      modelsPath: null,
      modelsStore: new InMemoryModelsStore(),
      refreshOnCreate: false,
    });
    registerRuntimeProviders(modelRuntime);
    if (getDomesticProviderPreset(providerId)) {
      registerRuntimeModelProvider(modelRuntime, providerId);
    }
    const key = await options.resolveApiKey?.(providerId);
    if (key && key !== 'extension-managed') {
      await modelRuntime.setRuntimeApiKey(providerId, key);
    }
    return modelRuntime;
  }

  await registerBundledOAuthFlows();
  const resolver = new CredentialResolver();
  const credentials = new XopcModelCredentialStore(resolver);

  const modelRuntime = await ModelRuntime.create({
    credentials,
    modelsPath: resolveModelsJsonPath(),
    modelsStore: new InMemoryModelsStore(),
  });

  registerRuntimeProviders(modelRuntime);
  if (getDomesticProviderPreset(providerId)) {
    registerRuntimeModelProvider(modelRuntime, providerId);
  }

  const runtimeProvider = modelRuntime.getProvider(providerId);
  const storedCredential = await credentials.read(providerId);
  const source = await resolver.resolveApiKeySource(providerId);
  if (options.resolveApiKey) {
    const injectedKey = await options.resolveApiKey(providerId);
    if (injectedKey && injectedKey !== 'extension-managed') {
      await modelRuntime.setRuntimeApiKey(providerId, injectedKey);
      return modelRuntime;
    }
  }
  if (source !== 'oauth' || !(runtimeProvider?.auth.oauth && storedCredential?.type === 'oauth')) {
    const key = await resolver.resolveApiKey(providerId) ?? getApiKeySync(providerId);
    if (key && key !== 'extension-managed') {
      await modelRuntime.setRuntimeApiKey(providerId, key);
    }
  }

  return modelRuntime;
}
