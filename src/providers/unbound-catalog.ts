import { CredentialResolver } from '../auth/credentials.js';
import { loadModelsJson } from '../config/models-json.js';

import { getModelCatalogStore } from './model-catalog-store.js';
import { getModelRegistry } from './model-registry.js';
import { UNBOUND_BASE_URL, unboundModels } from './unbound.js';

export function clearUnboundCatalog(): void {
  if (getModelCatalogStore().removeSource('unbound')) getModelRegistry().refresh();
}

/** Keep the key-scoped catalog in memory. Never probe a chat endpoint during setup. */
export async function refreshUnboundCatalog(): Promise<boolean> {
  const resolver = new CredentialResolver();
  const readKey = async () => {
    const { config, error } = loadModelsJson();
    if (error || config.providers.unbound) return null;
    return resolver.resolveApiKey('unbound');
  };
  const apiKey = await readKey();
  if (!apiKey) {
    clearUnboundCatalog();
    return false;
  }

  const response = await fetch(`${UNBOUND_BASE_URL}/models`, {
    headers: { accept: 'application/json', authorization: `Bearer ${apiKey}` },
    redirect: 'error',
    signal: AbortSignal.timeout(10_000),
  }).catch(() => { throw new Error('Could not reach the Unbound AI model catalog.'); });
  // A provider error can echo a credential. Never forward the body to the UI or logs.
  if (!response.ok) {
    if ([401, 403].includes(response.status) && await readKey() === apiKey) clearUnboundCatalog();
    throw new Error(`Unbound AI model discovery failed (HTTP ${response.status}).`);
  }
  const body = await response.json().catch(() => null) as { data?: unknown } | null;
  const models = unboundModels(body?.data);
  if (await readKey() !== apiKey) return false;
  getModelCatalogStore().replaceSourceModels('unbound', {
    providerId: 'unbound',
    baseUrl: UNBOUND_BASE_URL,
    api: 'openai-completions',
    etag: null,
    recommendedModel: null,
    lastSuccessAt: Date.now(),
  }, models, 'network');
  getModelRegistry().refresh();
  if (!models.length) throw new Error('Unbound AI returned no eligible streaming chat models with tool support.');
  return true;
}
