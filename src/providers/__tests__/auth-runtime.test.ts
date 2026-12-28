import { describe, expect, it } from 'vitest';

import type { Config } from '../../config/schema.js';
import {
  isProviderApiKeyConfigured,
  resolveApiKeyForProvider,
  type AuthProfileStore,
} from '../auth-runtime.js';

function cfgWith(providers: Record<string, unknown>): Config {
  return { providers } as unknown as Config;
}

describe('resolveApiKeyForProvider', () => {
  it('returns undefined when nothing is configured', () => {
    expect(
      resolveApiKeyForProvider({ providerId: 'whatever', envReader: () => undefined }),
    ).toBeUndefined();
  });

  it('does not read credentials from config fields', () => {
    const cfg = cfgWith({ openai: { apiKey: 'sk-test' }, minimax: { apiKey: 42 } });
    expect(
      resolveApiKeyForProvider({ providerId: 'openai', cfg, envReader: () => undefined }),
    ).toBeUndefined();
    expect(
      resolveApiKeyForProvider({ providerId: 'minimax', cfg, envReader: () => undefined }),
    ).toBeUndefined();
  });

  it('reads environment credentials and lets injected store win', () => {
    expect(
      resolveApiKeyForProvider({
        providerId: 'dashscope',
        envReader: (name) => (name === 'DASHSCOPE_API_KEY' ? 'env-key' : undefined),
      }),
    ).toBe('env-key');

    const store: AuthProfileStore = { get: () => ({ apiKey: 'from-store' }) };
    expect(
      resolveApiKeyForProvider({ providerId: 'openai', store, envReader: () => 'from-env' }),
    ).toBe('from-store');
  });

  it('ignores a throwing store and falls through to env', () => {
    const store: AuthProfileStore = {
      get: () => {
        throw new Error('store boom');
      },
    };
    expect(
      resolveApiKeyForProvider({ providerId: 'openai', store, envReader: () => 'from-env' }),
    ).toBe('from-env');
  });
});

describe('isProviderApiKeyConfigured', () => {
  it('reflects whether a key resolves', () => {
    expect(isProviderApiKeyConfigured({ providerId: 'openai', envReader: () => 'sk-1' })).toBe(true);
    expect(isProviderApiKeyConfigured({ providerId: 'unknown', envReader: () => undefined })).toBe(false);
  });
});
