import { getImageProviderSpec, validateImageRequest } from '@xopcai/image-providers';
import { describe, expect, it } from 'vitest';

import {
  adaptImageOptionsForCapabilities,
  formatImageCapabilitiesSummary,
  formatImageCapabilityError,
} from '../option-adapter.js';

describe('adaptImageOptionsForCapabilities', () => {
  it('omits unsupported quality values (high / auto) for models without quality tiers', () => {
    const googleCaps = getImageProviderSpec('google').models[0]!.capabilities;
    for (const quality of ['high', 'auto', 'medium'] as const) {
      const adapted = adaptImageOptionsForCapabilities(
        { aspectRatio: '16:9', quality },
        googleCaps,
      );
      expect(adapted.aspectRatio).toBe('16:9');
      expect(adapted.quality).toBeUndefined();
      expect(() => validateImageRequest({ model: 'gemini-nano-banana-2.1', prompt: 'draw', ...adapted }, googleCaps)).not.toThrow();
    }
  });

  it('omits quality="auto" and clamps out-of-range quality tiers when a subset is supported', () => {
    const ideogramCaps = getImageProviderSpec('ideogram').models[0]!.capabilities;

    const autoAdapted = adaptImageOptionsForCapabilities({ quality: 'auto' }, ideogramCaps);
    expect(autoAdapted.quality).toBeUndefined();

    const maxAdapted = adaptImageOptionsForCapabilities({ quality: 'max' }, ideogramCaps);
    expect(maxAdapted.quality).toBe('high');

    const highAdapted = adaptImageOptionsForCapabilities({ quality: 'high' }, ideogramCaps);
    expect(highAdapted.quality).toBe('high');
  });

  it('preserves supported quality values on OpenAI', () => {
    const openaiCaps = getImageProviderSpec('openai').models[0]!.capabilities;
    expect(adaptImageOptionsForCapabilities({ quality: 'high' }, openaiCaps).quality).toBe('high');
    expect(adaptImageOptionsForCapabilities({ quality: 'auto' }, openaiCaps).quality).toBe('auto');
  });

  it('omits auto/opaque background when unsupported, but preserves transparent for strict rejection', () => {
    const googleCaps = getImageProviderSpec('google').models[0]!.capabilities;
    expect(adaptImageOptionsForCapabilities({ background: 'auto' }, googleCaps).background).toBeUndefined();
    expect(adaptImageOptionsForCapabilities({ background: 'opaque' }, googleCaps).background).toBeUndefined();
    const transparent = adaptImageOptionsForCapabilities({ background: 'transparent' }, googleCaps);
    expect(transparent.background).toBe('transparent');
    expect(() => validateImageRequest({ model: 'gemini-nano-banana-2.1', prompt: 'draw', ...transparent }, googleCaps)).toThrow(/background/);
  });

  it('translates resolution to size for size-tier models and omits resolution when unsupported', () => {
    const seedreamCaps = getImageProviderSpec('seedream').models[0]!.capabilities;
    const seedreamAdapted = adaptImageOptionsForCapabilities({ resolution: '2K', quality: 'high' }, seedreamCaps);
    expect(seedreamAdapted.size).toBe('2K');
    expect(seedreamAdapted.resolution).toBeUndefined();
    expect(seedreamAdapted.quality).toBeUndefined();
    expect(() => validateImageRequest({ model: 'doubao-seedream-5-0-flash-260915', prompt: 'draw', ...seedreamAdapted }, seedreamCaps)).not.toThrow();

    const minimaxCaps = getImageProviderSpec('minimax').models[0]!.capabilities;
    const minimaxAdapted = adaptImageOptionsForCapabilities({ aspectRatio: '16:9', resolution: '2K' }, minimaxCaps);
    expect(minimaxAdapted.resolution).toBeUndefined();
    expect(minimaxAdapted.aspectRatio).toBe('16:9');

    const liteCaps = getImageProviderSpec('google').models.find(m => m.id === 'gemini-3.1-flash-lite-image')!.capabilities;
    const liteAdapted = adaptImageOptionsForCapabilities({ resolution: '4K' }, liteCaps);
    expect(liteAdapted.resolution).toBe('4K');
    expect(() => validateImageRequest({ model: 'gemini-3.1-flash-lite-image', prompt: 'draw', ...liteAdapted }, liteCaps)).toThrow(/resolution/);
  });

  it('resolves exact 16:9 pixel sizes for pixel-bounded models while keeping fixed-size models strict', () => {
    for (const providerId of ['openai', 'dashscope', 'bfl', 'zhipu-cn', 'tokenhub'] as const) {
      const spec = getImageProviderSpec(providerId);
      const model = spec.models[0]!;
      const adapted = adaptImageOptionsForCapabilities({ aspectRatio: '16:9' }, model.capabilities);
      expect(adapted.aspectRatio).toBeUndefined();
      expect(adapted.size).toMatch(/^\d+x\d+$/);
      const [w, h] = adapted.size!.split('x').map(Number);
      expect(w! * 9).toBe(h! * 16);
      expect(() => validateImageRequest({ model: model.id, prompt: 'draw', ...adapted }, model.capabilities)).not.toThrow();
    }

    const fixedCaps = getImageProviderSpec('qwen-token-plan-cn').models[0]!.capabilities;
    const fixedAdapted = adaptImageOptionsForCapabilities({ aspectRatio: '16:9' }, fixedCaps);
    expect(fixedAdapted.aspectRatio).toBe('16:9');
    expect(fixedAdapted.size).toBeUndefined();
    expect(() => validateImageRequest({ model: 'qwen-image-3.0-pro', prompt: 'draw', ...fixedAdapted }, fixedCaps)).toThrow(/aspect ratio/i);
  });

  it('formats concise capability summaries and actionable errors', () => {
    const googleCaps = getImageProviderSpec('google').models[0]!.capabilities;
    const summary = formatImageCapabilitiesSummary(googleCaps);
    expect(summary).toContain('aspectRatios=[');
    expect(summary).toContain('resolutions=[1K, 2K, 4K]');
    expect(summary).not.toContain('qualities=');

    const err = formatImageCapabilityError('Unsupported image background: transparent', 'xopc-cloud/gemini-nano-banana-2.1', googleCaps);
    expect(err).toContain('xopc-cloud/gemini-nano-banana-2.1');
    expect(err).toContain('Omit unsupported optional parameters');
  });
});
