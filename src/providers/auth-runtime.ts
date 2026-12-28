/**
 * Synchronous API-key resolution for capability providers (image / audio / video).
 *
 * Distinct from `src/auth/credentials.ts` (LLM-side, async) so capability
 * providers can run `isConfigured()` synchronously without touching keychain
 * or triggering OS prompts.
 *
 * Resolution order:
 *   1. Explicit injected `AuthProfileStore` (tests / per-call overrides)
 *   2. Stored provider credentials (`resolveProviderApiKeyForAgentSync`)
 *   3. `PROVIDER_ENV_MAP[providerId]` env vars (or `<PROVIDER>_API_KEY` fallback)
 */

import type { Config } from '../config/schema.js';
import { resolveProviderApiKeyForAgentSync } from '../auth/sync-provider-auth.js';
import { getApiKeyFromEnv } from './env-keys.js';

export interface AuthProfile {
  apiKey?: string;
}

export interface AuthProfileStore {
  get(providerId: string): AuthProfile | undefined;
}

export interface ResolveApiKeyOptions {
  providerId: string;
  cfg?: Config;
  agentId?: string;
  envReader?: (name: string) => string | undefined;
  store?: AuthProfileStore;
}

export function resolveApiKeyForProvider(options: ResolveApiKeyOptions): string | undefined {
  const { providerId } = options;
  if (!providerId) return undefined;

  if (options.store) {
    try {
      const key = options.store.get(providerId)?.apiKey;
      if (typeof key === 'string' && key.length > 0) return key;
    } catch {
      // Fall through to env lookup when an injected store throws.
    }
  } else if (!options.envReader) {
    const storedKey = resolveProviderApiKeyForAgentSync(providerId, options.agentId, options.cfg);
    if (storedKey) return storedKey;
  }

  return options.envReader
    ? readFromCustomEnv(options.envReader, providerId)
    : getApiKeyFromEnv(providerId);
}

export function isProviderApiKeyConfigured(options: ResolveApiKeyOptions): boolean {
  return Boolean(resolveApiKeyForProvider(options));
}

function readFromCustomEnv(
  reader: (name: string) => string | undefined,
  providerId: string,
): string | undefined {
  const fallbackName = providerId.toUpperCase().replace(/-/g, '_') + '_API_KEY';
  const v = reader(fallbackName);
  return typeof v === 'string' && v.length > 0 ? v : undefined;
}
