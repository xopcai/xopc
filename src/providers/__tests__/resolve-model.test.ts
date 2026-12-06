import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getModel as getPiModel } from '@earendil-works/pi-ai/compat';
import { describe, expect, it, vi } from 'vitest';

import { computerModelProfile } from '../../computer/model-policy.js';
import { validateModelsConfig } from '../../config/models-json.js';
import { getAllModels, getAllProviders, getAvailableModels, isProviderConfigured, isProviderConfiguredSync, providerSupportsApiKey, providerSupportsOAuth, resolveModel } from '../index.js';
import { ModelRegistry } from '../model-registry.js';

describe('resolveModel', () => {
  it('throws a setup-oriented error for an empty model ref', () => {
    expect(() => resolveModel('')).toThrow('No default model configured. Choose a model in onboarding');
    expect(() => resolveModel('   ')).toThrow('No default model configured. Choose a model in onboarding');
  });

  it('uses current upstream names and metadata without local aliases', () => {
    for (const id of ['gpt-6-sol', 'gpt-6-luna', 'gpt-6-astra']) {
      const expected = getPiModel('openai', id as never);
      expect(resolveModel(`openai/${id}`)).toMatchObject(expected);
      expect(getAllModels().find(model => model.provider === 'openai' && model.id === id)).toMatchObject(expected);
    }
    expect(() => resolveModel('openai/gpt-5.6')).toThrow('Model not found');
  });

  it('rejects retired providers instead of resolving or displaying them', async () => {
    expect(getAllProviders()).not.toContain('openai-codex');
    expect(getAllProviders()).not.toContain('azure-openai-responses');
    expect(getAllProviders()).toContain('azure');
    expect(providerSupportsOAuth('openai')).toBe(true);
    expect(() => resolveModel('openai-codex/gpt-6-sol')).toThrow('sign in with ChatGPT again');
    expect(() => resolveModel('azure-openai-responses/gpt-5')).toThrow('Update the provider ID');
    for (const provider of ['openai-codex', 'azure-openai-responses']) {
      expect(() => isProviderConfiguredSync(provider)).toThrow();
      await expect(isProviderConfigured(provider)).rejects.toThrow();
      const result = validateModelsConfig({ providers: { [provider]: { baseUrl: 'https://example.com/v1' } } });
      expect(result.valid).toBe(false);
      expect(result.errors).toContainEqual(expect.objectContaining({ path: `providers.${provider}`, severity: 'error' }));
    }
    expect(validateModelsConfig({ providers: { azure: { baseUrl: 'https://example.com/v1', api: 'azure-openai-responses' } } }).valid).toBe(true);
  });

  it('infers visual function tools without a GPT model allowlist', () => {
    for (const id of ['gpt-6-astra', 'gpt-6-sol', 'gpt-6-luna']) {
      const model = resolveModel(`openai/${id}`);
      expect(computerModelProfile(model)).toBe('structured-tools-v1');
    }
  });

  it('ignores Antigravity in installed model configs and still loads other providers', async () => {
    const provider = 'google-antigravity';
    const config = {
      providers: {
        [provider]: { baseUrl: 'https://example.com/old', api: 'openai-completions', models: [{ id: 'old' }] },
        'custom-models': { baseUrl: 'https://example.com/v1', api: 'openai-completions', models: [{ id: 'custom' }] },
      },
    };
    expect(validateModelsConfig(config)).toMatchObject({
      valid: true,
      errors: [expect.objectContaining({ path: `providers.${provider}`, severity: 'warning' })],
    });
    expect(getAllProviders()).not.toContain(provider);
    expect(providerSupportsOAuth(provider)).toBe(false);
    expect(providerSupportsApiKey(provider)).toBe(false);
    expect(() => resolveModel(`${provider}/old`)).toThrow('Antigravity OAuth has been removed');

    const dir = await mkdtemp(join(tmpdir(), 'xopc-retired-provider-'));
    try {
      const file = join(dir, 'models.json');
      await writeFile(file, JSON.stringify(config));
      const registry = new ModelRegistry(file);
      expect(registry.resolve('custom-models/custom')).toMatchObject({ id: 'custom' });
      expect(registry.getAll().some((model) => model.provider === provider)).toBe(false);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('prefers configured providers when resolving an unqualified model ID', () => {
    const registry = new ModelRegistry();
    const unconfigured = registry.resolve('gemini-4-neon', () => false);
    expect(unconfigured?.id).toBe('gemini-4-neon');

    const resolvedGoogle = registry.resolve('gemini-4-neon', (provider) => provider === 'google');
    expect(resolvedGoogle).toMatchObject({ provider: 'google', id: 'gemini-4-neon' });
  });

  it('exposes preset models for BYOK credentials without a models.json entry', async () => {
    vi.stubEnv('DASHSCOPE_INTL_API_KEY', 'fixture-key');
    try {
      const model = resolveModel('dashscope-intl/qwen3.7-plus');
      expect(model).toMatchObject({ provider: 'dashscope-intl', id: 'qwen3.7-plus', input: ['text', 'image'] });
      expect(await getAvailableModels()).toContainEqual(model);
      expect(resolveModel('modelscope/Qwen/Qwen3.5-35B-A3B').id).toBe('Qwen/Qwen3.5-35B-A3B');
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('preserves explicit preset models and only resolves a set provider variable as a key', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'xopc-explicit-preset-'));
    vi.stubEnv('DASHSCOPE_INTL_API_KEY', undefined);
    vi.stubEnv('DASHSCOPE_API_KEY', undefined);
    vi.stubEnv('QWEN_API_KEY', undefined);
    try {
      const file = join(dir, 'models.json');
      const provider = 'dashscope-intl';
      await writeFile(file, JSON.stringify({ providers: {
        [provider]: {
          baseUrl: 'https://example.test/v1', api: 'openai-completions', apiKey: 'DASHSCOPE_API_KEY',
          models: [{ id: 'org/custom' }],
        },
        'volcengine-ark': {
          baseUrl: 'https://ark.cn-beijing.volces.com/api/v3', api: 'openai-completions',
          models: [{ id: 'ep-your-endpoint-id' }],
        },
      } }));
      const registry = new ModelRegistry(file);
      expect(registry.getAll().filter(model => model.provider === provider).map(model => model.id)).toEqual(['org/custom']);
      expect(registry.resolve(`${provider}/org/custom`)?.baseUrl).toBe('https://example.test/v1');
      expect(registry.getApiKey(provider)).toBeUndefined();
      expect(registry.resolve('volcengine-ark/ep-your-endpoint-id')).toBeUndefined();
      expect(registry.resolve('volcengine-ark/doubao-seed-2-1-pro-260915')).toBeDefined();
    } finally {
      vi.unstubAllEnvs();
      await rm(dir, { recursive: true, force: true });
    }
  });
});
