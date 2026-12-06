import { afterEach, describe, expect, it, vi } from 'vitest';

import { discoverProviderModels, isProviderApiDiscoverable } from '../model-discovery.js';

describe('provider model discovery', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('reads OpenAI-compatible /models responses', async () => {
    const fetchMock = vi.fn(async () => ({
      ok: true,
      json: async () => ({
        data: [{ id: 'qwen-plus' }, { id: 'qwen-max' }, { id: 'qwen-plus' }],
      }),
    }));
    vi.stubGlobal('fetch', fetchMock);

    await expect(
      discoverProviderModels({
        providerId: 'dashscope',
        baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
        apiKey: 'test-key',
        api: 'openai-completions',
      }),
    ).resolves.toEqual([
      { id: 'qwen-max', name: 'qwen-max', input: ['text'], source: 'live' },
      { id: 'qwen-plus', name: 'qwen-plus', input: ['text'], source: 'live' },
    ]);

    expect(fetchMock).toHaveBeenCalledWith(
      'https://dashscope.aliyuncs.com/compatible-mode/v1/models',
      expect.objectContaining({
        method: 'GET',
        headers: expect.objectContaining({ authorization: 'Bearer test-key' }),
      }),
    );
  });

  it('does not advertise discovery for Anthropic-compatible providers', () => {
    expect(isProviderApiDiscoverable('anthropic-messages')).toBe(false);
    expect(isProviderApiDiscoverable('openai-completions')).toBe(true);
    expect(isProviderApiDiscoverable(undefined)).toBe(true);
  });

  it('reads per-model llama.cpp properties without loading an idle model', async () => {
    const fetchMock = vi.fn(async (url: string) => {
      if (url.endsWith('/v1/models')) {
        return Response.json({ data: ['a', 'b'].map(id => ({ id, owned_by: 'llamacpp' })) });
      }
      const endpoint = new URL(url);
      expect(endpoint.pathname).toBe('/llama/props');
      expect(endpoint.searchParams.get('autoload')).toBe('false');
      if (endpoint.searchParams.get('model') === 'a') {
        return Response.json({ chat_template_caps: { reasoning_effort_levels: ['low', 'high', 'xhigh'] } });
      }
      return Response.json({ error: { message: 'Model is not loaded' } }, { status: 503 });
    });
    vi.stubGlobal('fetch', fetchMock);

    const [first, second] = await discoverProviderModels({ providerId: 'local', baseUrl: 'http://127.0.0.1:8686/llama/v1' });
    expect(first).toMatchObject({
      id: 'a', reasoning: true, thinkingLevelMap: { off: null, minimal: null, low: 'low', medium: null, high: 'high', xhigh: 'xhigh', max: null },
    });
    expect(second).not.toHaveProperty('thinkingLevelMap');
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('uses the older llama.cpp template diagnostic without requesting a completion', async () => {
    const id = 'C:\\models\\qwen.gguf';
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      const endpoint = new URL(url);
      if (endpoint.pathname === '/v1/models') return Response.json({ data: [{ id, owned_by: 'llamacpp' }] });
      expect(endpoint.searchParams.get('model')).toBe(id);
      if (endpoint.pathname === '/props') return Response.json({ chat_template_caps: { supports_reasoning_effort: true } });
      expect(endpoint.pathname).toBe('/apply-template');
      expect(init?.method).toBe('POST');
      const body = JSON.parse(init?.body as string);
      expect(body.model).toBe(id);
      expect(body.reasoning_effort).toBe('minimal');
      return Response.json({ error: {
        message: 'reasoning_effort "minimal" is not supported by the chat template, supported levels: low, high, xhigh',
      } }, { status: 400 });
    });
    vi.stubGlobal('fetch', fetchMock);

    const [model] = await discoverProviderModels({ providerId: 'local', baseUrl: 'http://localhost:8686/v1' });
    expect(model.thinkingLevelMap).toEqual({ off: null, minimal: null, low: 'low', medium: null, high: 'high', xhigh: 'xhigh', max: null });
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });
});
