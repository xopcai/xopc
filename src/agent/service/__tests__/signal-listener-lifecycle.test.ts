import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { AgentCatalogRepository } from '../../../agent-catalog/repository.js';
import { ConfigSchema } from '../../../config/schema.js';
import { MessageBus } from '../../../infra/bus/index.js';
import { closeXopcDatabase, openXopcDatabase, resetXopcDatabaseSingletonForTest } from '../../../storage/sqlite/index.js';
import { AgentService } from '../../service.js';

describe('AgentService signal listener lifecycle', () => {
  let directory = '';
  const services: AgentService[] = [];

  afterEach(async () => {
    for (const service of services.splice(0)) {
      await service.stop();
    }
    closeXopcDatabase();
    resetXopcDatabaseSingletonForTest();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    if (directory) {
      rmSync(directory, { recursive: true, force: true });
      directory = '';
    }
  });

  function setupStateDir(): string {
    directory = mkdtempSync(join(tmpdir(), 'xopc-signal-lifecycle-'));
    vi.stubEnv('XOPC_STATE_DIR', directory);
    vi.stubEnv('ELECTRON_RUN_AS_NODE', '');
    resetXopcDatabaseSingletonForTest();
    openXopcDatabase({ path: join(directory, 'test.db') });
    const catalog = new AgentCatalogRepository();
    catalog.ensureInitialized();
    catalog.markProvisioned('main');
    return directory;
  }

  it('registers once on SIGINT/SIGTERM and restores listener counts idempotently on stop()', async () => {
    const dir = setupStateDir();
    const baseSigint = process.listenerCount('SIGINT');
    const baseSigterm = process.listenerCount('SIGTERM');

    const service = new AgentService(new MessageBus(), {
      workspace: dir,
      config: ConfigSchema.parse({}),
    });
    services.push(service);

    expect(process.listenerCount('SIGINT')).toBe(baseSigint + 1);
    expect(process.listenerCount('SIGTERM')).toBe(baseSigterm + 1);

    await service.stop();
    expect(process.listenerCount('SIGINT')).toBe(baseSigint);
    expect(process.listenerCount('SIGTERM')).toBe(baseSigterm);

    await service.stop();
    expect(process.listenerCount('SIGINT')).toBe(baseSigint);
    expect(process.listenerCount('SIGTERM')).toBe(baseSigterm);
  });

  it('emits zero MaxListenersExceededWarning across 15 sequential AgentService lifecycles', async () => {
    const dir = setupStateDir();
    const warnings: Array<{ name?: string; message?: string }> = [];
    const onWarning = (warning: Error) => {
      warnings.push({ name: warning.name, message: warning.message });
    };
    process.on('warning', onWarning);

    try {
      const baseSigint = process.listenerCount('SIGINT');
      const baseSigterm = process.listenerCount('SIGTERM');

      for (let i = 0; i < 15; i += 1) {
        const service = new AgentService(new MessageBus(), {
          workspace: dir,
          config: ConfigSchema.parse({}),
        });
        await service.stop();
      }

      expect(process.listenerCount('SIGINT')).toBe(baseSigint);
      expect(process.listenerCount('SIGTERM')).toBe(baseSigterm);
      expect(
        warnings.filter((w) => w.name === 'MaxListenersExceededWarning' || w.message?.includes('MaxListenersExceededWarning')),
      ).toEqual([]);
    } finally {
      process.off('warning', onWarning);
    }
  });
});
