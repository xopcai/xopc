// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { fetchMock, mutateMock } = vi.hoisted(() => ({
  fetchMock: vi.fn(),
  mutateMock: vi.fn(async () => undefined),
}));

vi.mock('@/lib/gateway-startup-retry', () => ({
  apiFetchWithStartupRetry: fetchMock,
}));

vi.mock('swr', () => ({
  mutate: mutateMock,
}));

import {
  agentRuntimeModelsSwrKey,
  fetchAgentRuntimeModelsCached,
  fetchConfiguredModelsCached,
  getCachedAgentRuntimeModelsSync,
  invalidateAgentRuntimeModelsCache,
  invalidateConfiguredModelsCache,
  prefetchAgentRuntimeModels,
  subscribeExternalRuntimeModels,
} from '../api/registry-api';

function modelsResponse(models: Array<{ id: string; name: string; provider: string }>): Response {
  return new Response(JSON.stringify({ payload: { models } }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('configured models cache invalidation', () => {
  beforeEach(async () => {
    fetchMock.mockReset();
    mutateMock.mockClear();
    await invalidateConfiguredModelsCache();
  });

  it('prevents a stale pre-invalidation in-flight response from poisoning the cache', async () => {
    let resolveStale!: (response: Response) => void;
    fetchMock
      .mockImplementationOnce(() => new Promise<Response>((resolve) => { resolveStale = resolve; }))
      .mockResolvedValueOnce(modelsResponse([{ id: 'xopc-cloud/auto', name: 'Auto', provider: 'xopc-cloud' }]));

    const staleRequest = fetchConfiguredModelsCached();
    await invalidateConfiguredModelsCache();

    const freshModels = await fetchConfiguredModelsCached();
    expect(freshModels.map((item) => item.id)).toEqual(['xopc-cloud/auto']);

    resolveStale(modelsResponse([]));
    await expect(staleRequest).resolves.toEqual([]);

    const cachedAfterStale = await fetchConfiguredModelsCached();
    expect(cachedAfterStale.map((item) => item.id)).toEqual(['xopc-cloud/auto']);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

function runtimeModelsResponse(defaultModel: string, models: Array<{ id: string; name: string; provider: string }>): Response {
  return new Response(
    JSON.stringify({
      payload: {
        runtimeKind: 'codex',
        runtimeLabel: 'Codex',
        status: 'ready',
        defaultModel,
        models,
      },
    }),
    {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    },
  );
}

describe('external runtime models persistent SWR cache', () => {
  beforeEach(async () => {
    fetchMock.mockReset();
    mutateMock.mockClear();
    localStorage.clear();
    await invalidateAgentRuntimeModelsCache();
  });

  it('persists external runtime models in localStorage and serves stale-while-revalidate immediately', async () => {
    const stalePayload = {
      runtimeKind: 'codex',
      runtimeLabel: 'Codex',
      status: 'ready',
      defaultModel: 'gpt-6.1-sol',
      models: [{ id: 'gpt-6.1-sol', name: 'GPT-6.1 Sol', provider: 'Codex' }],
    };
    localStorage.setItem(
      'xopc.webchat.externalRuntimeModels.v1:codex',
      JSON.stringify({ savedAt: Date.now() - 60_000, payload: stalePayload }),
    );

    let resolveRefresh!: (response: Response) => void;
    fetchMock.mockImplementationOnce(() => new Promise<Response>((resolve) => {
      resolveRefresh = resolve;
    }));

    expect(getCachedAgentRuntimeModelsSync('codex')?.defaultModel).toBe('gpt-6.1-sol');

    const immediate = await fetchAgentRuntimeModelsCached('codex');
    expect(immediate.defaultModel).toBe('gpt-6.1-sol');
    expect(fetchMock).toHaveBeenCalledTimes(1);

    resolveRefresh(runtimeModelsResponse('gpt-6.2-sol', [
      { id: 'gpt-6.2-sol', name: 'GPT-6.2 Sol', provider: 'Codex' },
    ]));
    await vi.waitFor(() => {
      expect(getCachedAgentRuntimeModelsSync('codex')?.defaultModel).toBe('gpt-6.2-sol');
    });
    expect(mutateMock).toHaveBeenCalledWith(
      agentRuntimeModelsSwrKey('codex'),
      expect.objectContaining({ defaultModel: 'gpt-6.2-sol' }),
      { revalidate: false },
    );

    await invalidateAgentRuntimeModelsCache('codex');
    expect(getCachedAgentRuntimeModelsSync('codex')).toBeUndefined();
    expect(localStorage.getItem('xopc.webchat.externalRuntimeModels.v1:codex')).toBeNull();
  });

  it('prefetches external runtime models and primes SWR cache', async () => {
    fetchMock.mockResolvedValueOnce(runtimeModelsResponse('gpt-6.1-sol', [
      { id: 'gpt-6.1-sol', name: 'GPT-6.1 Sol', provider: 'Codex' },
    ]));

    prefetchAgentRuntimeModels(['codex', 'codex']);

    await vi.waitFor(() => {
      expect(getCachedAgentRuntimeModelsSync('codex')?.defaultModel).toBe('gpt-6.1-sol');
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(mutateMock).toHaveBeenCalledWith(
      agentRuntimeModelsSwrKey('codex'),
      expect.objectContaining({ defaultModel: 'gpt-6.1-sol' }),
      { revalidate: false },
    );
  });

  it('notifies subscribers when background revalidation populates external runtime commands', async () => {
    const stalePayload = {
      runtimeKind: 'agy',
      runtimeLabel: 'Antigravity',
      status: 'ready',
      defaultModel: 'gemini-4-neon-high',
      models: [{ id: 'gemini-4-neon-high', name: 'Gemini 4 Neon (High)', provider: 'Antigravity' }],
    };
    localStorage.setItem(
      'xopc.webchat.externalRuntimeModels.v1:antigravity',
      JSON.stringify({ savedAt: Date.now() - 60_000, payload: stalePayload }),
    );

    const listener = vi.fn();
    const unsubscribe = subscribeExternalRuntimeModels('Antigravity', listener);

    let resolveRefresh!: (response: Response) => void;
    fetchMock.mockImplementationOnce(() => new Promise<Response>((resolve) => {
      resolveRefresh = resolve;
    }));

    const immediate = await fetchAgentRuntimeModelsCached('antigravity');
    expect(immediate.commands).toBeUndefined();
    expect(listener).not.toHaveBeenCalled();

    resolveRefresh(new Response(
      JSON.stringify({
        payload: {
          ...stalePayload,
          commands: [{ name: 'goal', description: 'Run until finished', source: 'command' }],
        },
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    ));

    await vi.waitFor(() => {
      expect(listener).toHaveBeenCalledTimes(1);
    });
    expect(getCachedAgentRuntimeModelsSync('antigravity')?.commands).toEqual([
      { name: 'goal', description: 'Run until finished', source: 'command' },
    ]);

    unsubscribe();
    await invalidateAgentRuntimeModelsCache('antigravity');
    expect(listener).toHaveBeenCalledTimes(1);
  });
});
