import { ImageProviderError } from '@xopcai/image-providers';
import { describe, expect, it, vi } from 'vitest';

import { isFailoverError } from '../../../failover-error.js';
import { generateImage } from '../runtime.js';
import type { ImageGenerationProvider } from '../types.js';

function buildProviderMock(overrides: Partial<ImageGenerationProvider> & { id: string }): ImageGenerationProvider {
  return {
    defaultModel: `${overrides.id}-default`,
    models: [`${overrides.id}-default`],
    capabilities: { generate: { maxCount: 4, supportsSize: true } },
    isConfigured: () => true,
    async generateImage() {
      return {
        images: [{ buffer: Buffer.from('x'), mimeType: 'image/png' }],
      };
    },
    ...overrides,
  } as ImageGenerationProvider;
}

const baseModelConfig = { primary: 'mock/mock-default' };

describe('generateImage runtime', () => {
  it('normalizes supported ratios before runtime validation without changing the provider', async () => {
    const generate = vi.fn(async (request) => {
      expect(request.size).toBe('1024x1024');
      expect(request.aspectRatio).toBeUndefined();
      return { images: [{ buffer: Buffer.from('image'), mimeType: 'image/png' }] };
    });
    const provider = buildProviderMock({ id: 'qwen-token-plan-cn', capabilities: { generate: { supportsSize: true }, geometry: { sizes: ['1024x1024'] } }, generateImage: generate });
    const { withModelUsageOrigin } = await import('../../../../providers/model-usage.js');
    const result = await withModelUsageOrigin('interactive', () => generateImage({ modelConfig: { primary: 'qwen-token-plan-cn/qwen-token-plan-cn-default' }, prompt: 'cat', aspectRatio: '1:1' }, { getProvider: () => provider, listProviders: () => [provider] }));
    expect(result.provider).toBe('qwen-token-plan-cn');
    expect(generate).toHaveBeenCalledOnce();
  });

  it('returns provider/model/attempts on success and provider metadata', async () => {
    const provider = buildProviderMock({
      id: 'mock',
      capabilities: {
        generate: { supportsSize: true },
        geometry: { sizes: ['1024x1024'] },
      },
      generateImage: vi.fn(async (req) => {
        expect(req.agentId).toBe('studio');
        expect(req.size).toBe('1024x1024'); // normalised from 1000x1000
        return {
          images: [{ buffer: Buffer.from('img'), mimeType: 'image/png', fileName: 'a.png' }],
          metadata: { providerId: 'mock' },
        };
      }),
    });

    const result = await generateImage(
      {
        cfg: undefined,
        agentId: 'studio',
        modelConfig: baseModelConfig,
        prompt: 'cat',
        size: '1024x1024',
      },
      {
        getProvider: () => provider,
        listProviders: () => [provider],
      },
    );

    expect(result.provider).toBe('mock');
    expect(result.model).toBe('mock-default');
    expect(result.images).toHaveLength(1);
    expect(result.attempts).toEqual([]);
    expect(result.metadata?.providerId).toBe('mock');
  });

  it('records each candidate failure with provider/model/error/reason and walks fallbacks', async () => {
    const failing = buildProviderMock({
      id: 'failing',
      generateImage: vi.fn(async () => {
        throw new ImageProviderError('upstream 429', 429, true);
      }),
    });
    const succeeding = buildProviderMock({
      id: 'good',
      generateImage: vi.fn(async () => ({
        images: [{ buffer: Buffer.from('y'), mimeType: 'image/png' }],
      })),
    });

    const result = await generateImage(
      {
        cfg: undefined,
        modelConfig: {
          primary: 'failing/failing-default',
          fallbacks: ['good/good-default'],
        },
        prompt: 'p',
      },
      {
        getProvider: (id) => (id === 'failing' ? failing : succeeding),
        listProviders: () => [failing, succeeding],
      },
    );

    expect(result.provider).toBe('good');
    expect(result.attempts).toHaveLength(1);
    expect(result.attempts[0]).toMatchObject({
      provider: 'failing',
      model: 'failing-default',
      error: expect.stringContaining('upstream 429'),
    });
    expect(result.attempts[0]?.reason).toBeDefined();
  });

  it('throws FailoverError with structured attempts when every candidate fails', async () => {
    const failing = buildProviderMock({
      id: 'failing',
      generateImage: vi.fn(async () => {
        throw new ImageProviderError('boom', 401, true);
      }),
    });

    await expect(
      generateImage(
        { cfg: undefined, modelConfig: { primary: 'failing/failing-default' }, prompt: 'p' },
        {
          getProvider: () => failing,
          listProviders: () => [failing],
        },
      ),
    ).rejects.toSatisfy((err: unknown) => {
      if (!isFailoverError(err)) return false;
      return err.attempts.length === 1 && err.attempts[0]?.provider === 'failing';
    });
  });

  it('records "config" reason when candidate provider is not registered', async () => {
    await expect(
      generateImage(
        { cfg: undefined, modelConfig: { primary: 'unknown/x' }, prompt: 'p' },
        {
          getProvider: () => undefined,
          listProviders: () => [],
        },
      ),
    ).rejects.toSatisfy((err: unknown) => {
      if (!isFailoverError(err)) return false;
      return err.attempts[0]?.reason === 'config';
    });
  });

  it('throws a configuration message when no candidate models are available', async () => {
    await expect(
      generateImage(
        { cfg: undefined, prompt: 'p' },
        {
          listProviders: () => [],
          getProvider: () => undefined,
        },
      ),
    ).rejects.toThrow(/image-generation/);
  });

  it('omits unsupported quality values for models without quality support instead of failing', async () => {
    const generate = vi.fn(async (request) => {
      expect(request.quality).toBeUndefined();
      expect(request.aspectRatio).toBe('16:9');
      return { images: [{ buffer: Buffer.from('img'), mimeType: 'image/png' }] };
    });
    const provider = buildProviderMock({
      id: 'xopc-cloud',
      defaultModel: 'gemini-nano-banana-2.1',
      models: ['gemini-nano-banana-2.1'],
      capabilities: {
        generate: { maxCount: 1, supportsAspectRatio: true, supportsResolution: true },
        geometry: { aspectRatios: ['1:1', '16:9'], resolutions: ['1K', '2K', '4K'] },
        output: { formats: ['png', 'jpeg'] },
      },
      generateImage: generate,
    });

    for (const quality of ['high', 'auto'] as const) {
      const result = await generateImage(
        {
          modelConfig: { primary: 'xopc-cloud/gemini-nano-banana-2.1' },
          prompt: 'minimalist workbench',
          aspectRatio: '16:9',
          quality,
        },
        { getProvider: () => provider, listProviders: () => [provider] },
      );
      expect(result.images).toHaveLength(1);
    }
    expect(generate).toHaveBeenCalledTimes(2);
  });

  it('keeps quality on primary provider and adapts it when falling back to a provider without quality support', async () => {
    const primary = buildProviderMock({
      id: 'primary-oa',
      capabilities: {
        generate: { maxCount: 4, supportsSize: true },
        geometry: { sizes: ['1024x1024'] },
        output: { qualities: ['low', 'medium', 'high', 'auto'], formats: ['png'] },
      },
      generateImage: vi.fn(async (request) => {
        expect(request.quality).toBe('high');
        throw new ImageProviderError('rate limited', 429, true);
      }),
    });
    const fallback = buildProviderMock({
      id: 'fallback-gem',
      capabilities: {
        generate: { maxCount: 1, supportsAspectRatio: true },
        geometry: { aspectRatios: ['1:1', '16:9'] },
        output: { formats: ['png'] },
      },
      generateImage: vi.fn(async (request) => {
        expect(request.quality).toBeUndefined();
        return { images: [{ buffer: Buffer.from('ok'), mimeType: 'image/png' }] };
      }),
    });

    const result = await generateImage(
      {
        modelConfig: {
          primary: 'primary-oa/primary-oa-default',
          fallbacks: ['fallback-gem/fallback-gem-default'],
        },
        prompt: 'workbench',
        aspectRatio: '1:1',
        quality: 'high',
      },
      {
        getProvider: (id) => (id === 'primary-oa' ? primary : fallback),
        listProviders: () => [primary, fallback],
      },
    );

    expect(result.provider).toBe('fallback-gem');
  });
});
