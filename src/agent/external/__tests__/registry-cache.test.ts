import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  getCachedExternalRuntimeProbe,
  getExternalAgentDriver,
  invalidateExternalRuntimeProbeCache,
  probeExternalAgentRuntime,
  probeExternalAgentRuntimeCached,
  setExternalRuntimeProbeDiskCachePathForTests,
} from '../registry.js';
import type { ExternalRuntimeProbeResult } from '../types.js';

const tempDirs: string[] = [];

function makeTempCachePath(): string {
  const dir = mkdtempSync(join(tmpdir(), 'xopc-probe-cache-'));
  tempDirs.push(dir);
  return join(dir, 'external-runtime-probe-cache.json');
}

afterEach(() => {
  vi.restoreAllMocks();
  setExternalRuntimeProbeDiskCachePathForTests(null);
  invalidateExternalRuntimeProbeCache();
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('external runtime probe persistent SWR cache', () => {
  it('hydrates ready models from disk immediately and refreshes in the background', async () => {
    const cacheFile = makeTempCachePath();
    setExternalRuntimeProbeDiskCachePathForTests(cacheFile);

    const execution = { kind: 'codex' as const, binaryPath: '/fake/codex' };
    const driver = getExternalAgentDriver('codex');
    const firstResult: ExternalRuntimeProbeResult = {
      kind: 'codex',
      label: 'Codex',
      installed: true,
      status: 'ready',
      executablePath: '/fake/codex',
      models: [{ id: 'gpt-6.1-sol', label: 'GPT-6.1 Sol', isDefault: true }],
      checkedAt: Date.now(),
    };
    const refreshedResult: ExternalRuntimeProbeResult = {
      ...firstResult,
      models: [{ id: 'gpt-6.2-sol', label: 'GPT-6.2 Sol', isDefault: true }],
      checkedAt: Date.now() + 1_000,
    };

    const probeSpy = vi.spyOn(driver, 'probe').mockResolvedValueOnce(firstResult);
    await probeExternalAgentRuntime(execution);
    expect(probeSpy).toHaveBeenCalledTimes(1);

    // Simulate a fresh Gateway process by resetting in-memory cache while pointing at the same disk file.
    setExternalRuntimeProbeDiskCachePathForTests(cacheFile);

    let resolveRefresh!: (value: ExternalRuntimeProbeResult) => void;
    probeSpy.mockImplementationOnce(() => new Promise<ExternalRuntimeProbeResult>((resolve) => {
      resolveRefresh = resolve;
    }));

    const immediate = await probeExternalAgentRuntimeCached(execution, false);
    expect(immediate.models[0]?.id).toBe('gpt-6.1-sol');
    expect(probeSpy).toHaveBeenCalledTimes(2);

    resolveRefresh(refreshedResult);
    await vi.waitFor(() => {
      expect(getCachedExternalRuntimeProbe(execution)?.models[0]?.id).toBe('gpt-6.2-sol');
    });

    invalidateExternalRuntimeProbeCache('codex');
    setExternalRuntimeProbeDiskCachePathForTests(cacheFile);
    expect(getCachedExternalRuntimeProbe(execution)).toBeUndefined();
  });
});
