import { describe, expect, it } from 'vitest';

import { getAllProviders, getModelsByProvider, PROVIDER_META } from '../index.js';
import { getOnboardingFeaturedProviders, getRecommendedModelsForProvider, modelToCatalogView, sortModelsForPicker } from '../presentation.js';
import { getDomesticProviderPreset } from '../domestic-presets.js';
import { getModels as getPiModels } from '@earendil-works/pi-ai/compat';

describe('provider presentation catalog', () => {
  it('preserves recommendation order and limits when filtering before sorting', () => {
    for (const provider of getAllProviders()) {
      const previousOrder = sortModelsForPicker(getModelsByProvider(provider)).map(modelToCatalogView).filter(model => model.recommended);
      if (!previousOrder.length) continue;
      for (const limit of [1, 4, 20]) expect(getRecommendedModelsForProvider(provider, limit)).toEqual(previousOrder.slice(0, limit));
    }
  });
  it.each(['xiaomi', 'xiaomi-token-plan-cn', 'xiaomi-token-plan-ams', 'xiaomi-token-plan-sgp'])('uses pi models and keeps %s recommendations in the current catalog', provider => {
    const ids = new Set(getModelsByProvider(provider).map(model => model.id));
    expect(getDomesticProviderPreset(provider)).toBeUndefined();
    for (const model of getPiModels(provider as never)) expect(ids.has(model.id)).toBe(true);
    const recommendations = getRecommendedModelsForProvider(provider);
    expect(recommendations.length).toBeGreaterThan(0);
    expect(recommendations[0]).toMatchObject({ id: 'mimo-v2.6-pro', vision: true });
  });

  it('exposes the pi China subscription provider and recommends its vision models', () => {
    const provider = 'qwen-token-plan-cn';
    expect(getAllProviders()).toContain(provider);
    expect(PROVIDER_META[provider]).toMatchObject({ category: 'domestic', supportsApiKey: true });
    expect(getOnboardingFeaturedProviders()).toContain(provider);
    const recommendations = getRecommendedModelsForProvider(provider);
    expect(recommendations[0]).toMatchObject({ id: 'qwen3.8-flash', vision: true });
    expect(recommendations.some(model => model.id === 'qwen3.8-max')).toBe(true);
  });

  it('exposes google-ai-ultra with Gemini Helium, Gemini 4, and Gemini 3.5 Flash-Lite recommendations', () => {
    const provider = 'google-ai-ultra';
    expect(getAllProviders()).toContain(provider);
    expect(PROVIDER_META[provider]).toMatchObject({ category: 'oauth', supportsOAuth: true, supportsApiKey: false });
    const recommendedIds = getRecommendedModelsForProvider(provider, 5).map(model => model.id);
    expect(recommendedIds).toEqual(['gemini-helium', 'gemini-4-hydrogen', 'gemini-4-neon', 'gemini-4-carbon', 'gemini-3.5-flash-lite']);
  });

  it('recommends claude-sonnet-5-6 and claude-opus-5-6 first for anthropic', () => {
    const recommendedIds = getRecommendedModelsForProvider('anthropic').map(model => model.id);
    expect(recommendedIds.slice(0, 2)).toEqual(['claude-sonnet-5-6', 'claude-opus-5-6']);
  });

  it('recommends gemini-helium first for google', () => {
    const recommendedIds = getRecommendedModelsForProvider('google').map(model => model.id);
    expect(recommendedIds[0]).toBe('gemini-helium');
  });

  it('recommends gpt-6.3-astra first for openai', () => {
    const recommendedIds = getRecommendedModelsForProvider('openai').map(model => model.id);
    expect(recommendedIds[0]).toBe('gpt-6.3-astra');
  });

  it('recommends deepseek-flash first with vision support for deepseek', () => {
    const recommendations = getRecommendedModelsForProvider('deepseek');
    expect(recommendations[0]).toMatchObject({ id: 'deepseek-flash', vision: true });
  });

  it('does not expose tunnel authorization as a model provider', () => {
    expect(getAllProviders()).not.toContain('xopc-tunnel');
  });

  it('only recommends models from the provider catalog or its onboarding preset', () => {
    for (const provider of getAllProviders()) {
      const ids = new Set([
        ...getModelsByProvider(provider).map((model) => model.id),
        ...(getDomesticProviderPreset(provider)?.models.map((model) => model.id) ?? []),
      ]);
      for (const model of getRecommendedModelsForProvider(provider, 20)) {
        expect(ids.has(model.id), `${provider}/${model.id}`).toBe(true);
      }
    }
    expect(getRecommendedModelsForProvider('volcengine-ark').map(model => model.id)).not.toContain('ep-your-endpoint-id');
  });
});
