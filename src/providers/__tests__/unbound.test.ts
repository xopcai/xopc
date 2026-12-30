import { InMemoryCredentialStore, InMemoryModelsStore } from '@earendil-works/pi-ai';
import { ModelRuntime } from '@earendil-works/pi-coding-agent';
import { Type } from '@sinclair/typebox';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CredentialResolver } from '../../auth/credentials.js';
import { getAllProviders, getModelsByProvider, getProviderDisplayName, resolveModel } from '../index.js';
import { completeWithResolvedCredentials, createResolvedModelStream } from '../model-call.js';
import { getModelCatalogStore } from '../model-catalog-store.js';
import { registerRuntimeProviders } from '../register-runtime-providers.js';
import { clearUnboundCatalog, refreshUnboundCatalog } from '../unbound-catalog.js';
import { UNBOUND_BASE_URL, unboundModels } from '../unbound.js';

const row = {
  id: 'lab/example', name: 'Example', type: 'text', operations: ['chat'],
  context_length: 128000, max_output_tokens: 65536,
  input_modalities: ['text', 'image'], output_modalities: ['text'],
  capabilities: { tools: true, streaming: true, vision: true, reasoning: true },
  pricing: { currency: 'USD', unit: 'per_1m_tokens', input: '0.50', output: '1.50', cached_input: '0.10' },
};
const key = 'test-key-only';
const catalog = () => Response.json({ object: 'list', data: [row] });
const request = vi.fn<typeof fetch>();

beforeEach(() => {
  request.mockReset().mockImplementation(async () => catalog());
  vi.stubGlobal('fetch', request);
  vi.spyOn(CredentialResolver.prototype, 'resolveApiKey').mockResolvedValue(key);
});
afterEach(() => {
  clearUnboundCatalog();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('Unbound AI', () => {
  it('is selectable before authentication and never fetches anonymously', async () => {
    vi.mocked(CredentialResolver.prototype.resolveApiKey).mockResolvedValue(null);
    expect(getAllProviders()).toContain('unbound');
    expect(getProviderDisplayName('unbound')).toBe('Unbound AI');
    expect(await refreshUnboundCatalog()).toBe(false);
    expect(request).not.toHaveBeenCalled();
    expect(getModelsByProvider('unbound')).toEqual([]);
  });

  it('uses only published chat capabilities, native limits and USD token rates', () => {
    const invalid = [
      { type: 'video' }, { operations: ['embedding'] }, { operations: ['chat', 'studio'] },
      { id: 'Spicy/model' }, { name: 'Studio Chat' }, { simulated: true }, { spicy: true }, { studio: true },
      { capabilities: { streaming: true } }, { capabilities: { tools: true } },
      { context_length: null }, { max_output_tokens: null }, { max_output_tokens: 0 },
      { input_modalities: ['image'] }, { output_modalities: ['audio'] },
      { pricing: { ...row.pricing, input: null } }, { pricing: { ...row.pricing, unit: 'per_image' } },
    ];
    expect(unboundModels([null, 'unknown', ...invalid.map(change => ({ ...row, ...change }))])).toEqual([]);
    const models = unboundModels([row, row, { ...row, id: 'text', input_modalities: ['text'] },
      { ...row, id: 'unspecified', capabilities: { tools: true, streaming: true } }]);
    expect(models).toHaveLength(3);
    expect(models[0]).toMatchObject({
      input: ['text', 'image'], reasoning: true, contextWindow: 128000, maxOutputTokens: 65536,
      cost: { input: 0.5, output: 1.5, cacheRead: 0.1 },
    });
    expect(models[1]?.input).toEqual(['text']);
    expect(models[2]?.input).toEqual(['text']);
  });

  it('registers namespaced IDs with pi and clears revoked access without leaking errors or keys', async () => {
    await refreshUnboundCatalog();
    expect(request).toHaveBeenCalledWith(`${UNBOUND_BASE_URL}/models`, expect.objectContaining({
      headers: expect.objectContaining({ authorization: `Bearer ${key}` }), redirect: 'error',
    }));
    const model = resolveModel('unbound/lab/example');
    expect(model).toMatchObject({ api: 'openai-completions', baseUrl: UNBOUND_BASE_URL, maxTokens: 65536 });
    const runtime = await ModelRuntime.create({
      credentials: new InMemoryCredentialStore(), modelsStore: new InMemoryModelsStore(),
      modelsPath: null, refreshOnCreate: false,
    });
    registerRuntimeProviders(runtime);
    expect(runtime.getModel('unbound', row.id)).toMatchObject({
      baseUrl: UNBOUND_BASE_URL, api: 'openai-completions', input: ['text', 'image'],
      contextWindow: 128000, maxTokens: 65536, cost: { input: 0.5, output: 1.5 },
    });
    expect(JSON.stringify(getModelCatalogStore().getSource('unbound'))).not.toContain(key);
    request.mockResolvedValueOnce(new Response(key, { status: 401 }));
    await expect(refreshUnboundCatalog()).rejects.toThrow('Unbound AI model discovery failed (HTTP 401).');
    expect(getModelsByProvider('unbound')).toEqual([]);
  });

  it('removes unavailable models after a successful refresh', async () => {
    await refreshUnboundCatalog();
    request.mockResolvedValueOnce(Response.json({ data: [{ ...row, id: 'replacement' }] }));
    await refreshUnboundCatalog();
    expect(getModelsByProvider('unbound').map(model => model.id)).toEqual(['replacement']);
    expect(() => resolveModel('unbound/lab/example')).toThrow('Model not found');
  });

  it('discards a response if credentials change while loading', async () => {
    vi.mocked(CredentialResolver.prototype.resolveApiKey).mockResolvedValueOnce('old-key');
    expect(await refreshUnboundCatalog()).toBe(false);
    expect(getModelsByProvider('unbound')).toEqual([]);
  });

  it('sends chat, image input and tools through pi and preserves an omitted output maximum', async () => {
    await refreshUnboundCatalog();
    const model = resolveModel('unbound/lab/example');
    const wire = vi.fn<typeof fetch>(async () => sse([
      { tool_calls: [{ index: 0, id: 'call_1', type: 'function', function: { name: 'lookup', arguments: '{}' } }] },
    ], 'tool_calls'));
    const result = await completeWithResolvedCredentials(model, {
      tools: [{ name: 'lookup', description: 'Lookup', parameters: Type.Object({}) }],
      messages: [{ role: 'user', timestamp: 1, content: [
        { type: 'text', text: 'Look up this image' }, { type: 'image', data: 'dGVzdA==', mimeType: 'image/png' },
      ] }],
    }, { apiKey: key, fetch: wire }, undefined, { operation: 'test.complete' });
    expect(result.stopReason, result.errorMessage).toBe('toolUse');
    expect(result.content).toContainEqual(expect.objectContaining({ type: 'toolCall', name: 'lookup' }));
    const body = await readRequest(wire.mock.calls[0]!);
    expect(body).toMatchObject({ model: row.id, stream: true, tools: [{ function: { name: 'lookup' } }] });
    expect(JSON.stringify(body.messages)).toContain('data:image/png;base64,dGVzdA==');
    expect(body).not.toHaveProperty('max_tokens');
    expect(body).not.toHaveProperty('max_completion_tokens');
  });

  it('streams a long turn after switching providers without shortening input or an explicit maximum', async () => {
    await refreshUnboundCatalog();
    const model = resolveModel('unbound/lab/example');
    const previous = resolveModel('openai/gpt-6-sol');
    const text = 'long input '.repeat(18000);
    const wire = vi.fn<typeof fetch>(async () => sse([{ content: 'O' }, { content: 'K' }], 'stop'));
    const stream = await createResolvedModelStream(model, {
      messages: [
        { role: 'user', timestamp: 1, content: 'First turn' },
        {
          role: 'assistant', timestamp: 2, provider: previous.provider, api: previous.api, model: previous.id,
          content: [{ type: 'text', text: 'Earlier reply' }], stopReason: 'stop',
          usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2,
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
        },
        { role: 'user', timestamp: 3, content: text },
      ],
    }, { apiKey: key, fetch: wire, maxTokens: 50000 }, undefined, { operation: 'test.complete' });
    const deltas: string[] = [];
    for await (const event of stream) if (event.type === 'text_delta') deltas.push(event.delta);
    const result = await stream.result();
    expect(result.stopReason, result.errorMessage).toBe('stop');
    expect(deltas.join('')).toBe('OK');
    const body = await readRequest(wire.mock.calls[0]!);
    expect(body.max_tokens).toBe(50000);
    expect(JSON.stringify(body.messages)).toContain('Earlier reply');
    expect(JSON.stringify(body.messages)).toContain(text);
  });
});

function sse(deltas: unknown[], finish: string) {
  const chunks = [...deltas, {}].map((delta, index) => {
    const choice = { index: 0, delta, finish_reason: index === deltas.length ? finish : null };
    return 'data: ' + JSON.stringify({ id: 'test', object: 'chat.completion.chunk', model: row.id, choices: [choice] });
  });
  return new Response([...chunks, 'data: [DONE]', ''].join('\n\n'), { headers: { 'content-type': 'text/event-stream' } });
}

async function readRequest(args: Parameters<typeof fetch>) {
  const req = new Request(...args);
  expect(req.url).toBe(`${UNBOUND_BASE_URL}/chat/completions`);
  expect(req.headers.get('authorization')).toBe(`Bearer ${key}`);
  return await req.json() as Record<string, unknown>;
}
