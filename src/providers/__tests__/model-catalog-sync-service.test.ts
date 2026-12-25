import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import { ModelCatalogStore } from '../model-catalog-store.js';
import { ModelCatalogSyncService } from '../model-catalog-sync-service.js';
import { ModelRegistry } from '../model-registry.js';
import { getLocalModelThinkingValue, getModelThinking } from '../model-thinking.js';
import type { XopcCloudCatalogCoordinator } from '../xopc-cloud-catalog-coordinator.js';

describe('ModelCatalogSyncService', () => {
  it('applies discovered thinking levels to configured local models without importing the full catalog', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'xopc-local-thinking-'));
    try {
      const providers = { locmodel: {
        baseUrl: 'http://127.0.0.1:8686/v1',
        api: 'openai-completions' as const,
        modelDiscovery: { enabled: false },
        models: [
          { id: 'local-qwen', name: 'My Qwen', input: ['text', 'image'] as ('text' | 'image')[] },
          { id: 'unknown', reasoning: true },
          { id: 'manual', reasoning: true, thinkingLevelMap: { minimal: null } },
          { id: 'thinking-disabled', reasoning: false },
        ],
      } };
      const store = new ModelCatalogStore();
      const path = join(dir, 'models.json');
      writeFileSync(path, JSON.stringify({ providers }));
      const registry = new ModelRegistry(path, store);
      const thinkingLevelMap = { off: null, minimal: null, low: 'low', medium: null, high: 'high', xhigh: 'xhigh', max: null };
      const discoverModels = vi.fn(async () => ['local-qwen', 'manual', 'thinking-disabled', 'other'].map(id => ({
        id, source: 'live' as const, reasoning: true, thinkingLevelMap,
      })));
      const service = new ModelCatalogSyncService({
        catalogStore: store,
        loadProviders: () => providers,
        resolveStoredApiKey: async () => null,
        discoverModels,
        refreshModels: () => registry.refresh(),
        getModelCount: () => registry.getAll().length,
      });

      const getLocalModel = (id: string) => registry.getAll().find(model => model.provider === 'locmodel' && model.id === id);
      await expect(service.refreshProviders()).resolves.toEqual(['locmodel']);
      expect(discoverModels).toHaveBeenCalledWith(expect.objectContaining({ thinkingModelIds: new Set(['local-qwen', 'unknown']) }));
      const qwen = getLocalModel('local-qwen')!;
      expect(qwen).toMatchObject({ name: 'My Qwen', reasoning: true, input: ['text', 'image'] });
      expect(getModelThinking(qwen)).toMatchObject({ options: ['low', 'high', 'xhigh'], initialValue: 'low' });
      expect(getLocalModelThinkingValue(qwen, 'minimal')).toBe('low');
      expect(getLocalModelThinkingValue(qwen, 'xhigh')).toBe('xhigh');
      expect(getLocalModel('unknown')?.compat).toMatchObject({ supportsReasoningEffort: false });
      expect(getModelThinking(getLocalModel('unknown')!).mode).toBe('fixed');
      expect(getLocalModel('manual')?.thinkingLevelMap).toEqual({ minimal: null });
      expect(getModelThinking(getLocalModel('thinking-disabled')!).mode).toBe('none');
      expect(getLocalModel('other')).toBeUndefined();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('coalesces concurrent refreshes and reports success', async () => {
    let release!: () => void;
    const wait = new Promise<void>((resolve) => { release = resolve; });
    const refresh = vi.fn(async () => {
      await wait;
      return { state: 'ready' as const, source: 'network' as const, modelCount: 2 };
    });
    const onUpdated = vi.fn();
    const service = new ModelCatalogSyncService({
      xopcCloud: { refresh } as Pick<XopcCloudCatalogCoordinator, 'refresh'>,
      onUpdated,
    });

    const first = service.refreshNow();
    const second = service.refreshNow();
    expect(refresh).toHaveBeenCalledTimes(1);
    release();
    await Promise.all([first, second]);

    expect(onUpdated).toHaveBeenCalledWith(2);
    expect(service.getStatus()).toMatchObject({ refreshing: false, lastError: undefined });
  });

  it('discovers enabled OpenAI-compatible providers', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'xopc-model-sync-'));
    try {
      const store = new ModelCatalogStore();
      const refreshModels = vi.fn();
      let providers = {
        custom: {
          baseUrl: 'https://models.example/v1',
          api: 'openai-completions' as const,
          modelDiscovery: { enabled: true },
        },
      };
      const service = new ModelCatalogSyncService({
        xopcCloud: {
          refresh: vi.fn(async () => ({ state: 'not-authorized' as const, source: 'none' as const, modelCount: 0 })),
        },
        catalogStore: store,
        loadProviders: () => providers,
        discoverModels: vi.fn(async () => [{ id: 'model-a', name: 'Model A', source: 'live' as const }]),
        refreshModels,
        getModelCount: () => 1,
      });

      await expect(service.refreshAll()).resolves.toEqual({ updatedSources: ['custom'] });
      expect(store.getSource('provider:custom')?.models[0]).toMatchObject({
        id: 'model-a',
        availability: 'available',
      });
      expect(refreshModels).toHaveBeenCalledOnce();

      providers = {} as typeof providers;
      await service.refreshAll();
      expect(store.getSource('provider:custom')).toBeUndefined();
      expect(refreshModels).toHaveBeenCalledTimes(2);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('notifies consumers when permanent auth failure clears the cloud catalog', async () => {
    const onUpdated = vi.fn();
    const service = new ModelCatalogSyncService({
      xopcCloud: {
        refresh: vi.fn(async () => ({
          state: 'not-authorized' as const,
          source: 'none' as const,
          modelCount: 0,
          error: { code: 'invalid_token', message: 'revoked', retryable: false },
        })),
      },
      onUpdated,
    });

    await service.refreshNow();

    expect(onUpdated).toHaveBeenCalledWith(0);
    expect(service.getStatus().lastError).toBe('revoked');
  });

  it('uses the stored BYOK credential and discards a discovery result from a replaced endpoint', async () => {
    const started = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const store = new ModelCatalogStore();
    const onUpdated = vi.fn();
    let baseUrl = 'https://old.example/v1';
    const discoverModels = vi.fn<typeof import('../model-discovery.js').discoverProviderModels>()
      .mockImplementationOnce(async () => {
        started.resolve();
        await release.promise;
        return [{ id: 'old/model', source: 'live' }];
      })
      .mockResolvedValueOnce([{ id: 'org/model', source: 'live' }]);
    const service = new ModelCatalogSyncService({
      catalogStore: store,
      loadProviders: () => ({ custom: { baseUrl, modelDiscovery: { enabled: true } } }),
      resolveStoredApiKey: async () => 'fixture-key',
      discoverModels,
      refreshModels: vi.fn(),
      getModelCount: () => 1,
      onUpdated,
    });

    const oldRefresh = service.refreshProviders();
    await started.promise;
    baseUrl = 'https://new.example/v1';
    const newRefresh = service.refreshProviders();
    release.resolve();

    await expect(oldRefresh).resolves.toEqual([]);
    await expect(newRefresh).resolves.toEqual(['custom']);
    expect(discoverModels).toHaveBeenLastCalledWith(expect.objectContaining({ baseUrl, resolvedApiKey: 'fixture-key' }));
    expect(store.getSource('provider:custom')).toMatchObject({ baseUrl, models: [{ id: 'org/model', availability: 'available' }] });
    expect(onUpdated).toHaveBeenCalledExactlyOnceWith(1);
  });
});
