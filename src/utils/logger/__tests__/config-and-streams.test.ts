import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { loadConfig, resolveLogDir } from '../config.js';

describe('logger config and stream initialization', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.resetModules();
  });

  it('resolves logDir under os.homedir() when HOME is unset (Windows protocol launch)', () => {
    const dir = resolveLogDir({});
    expect(path.isAbsolute(dir)).toBe(true);
    expect(dir).toBe(path.join(homedir(), '.xopc', 'logs'));
  });

  it('respects XOPC_LOG_DIR > XOPC_STATE_DIR > XOPC_HOME precedence', () => {
    expect(
      resolveLogDir({
        XOPC_LOG_DIR: '/explicit/logs',
        XOPC_STATE_DIR: '/state',
        XOPC_HOME: '/home',
      }),
    ).toBe('/explicit/logs');

    expect(
      resolveLogDir({
        XOPC_STATE_DIR: '/state',
        XOPC_HOME: '/home',
      }),
    ).toBe(path.join('/state', 'logs'));

    expect(
      resolveLogDir({
        XOPC_HOME: '/home',
      }),
    ).toBe(path.join('/home', '.xopc', 'logs'));
  });

  it('loads config using resolved logDir from provided env', () => {
    const cfg = loadConfig({
      XOPC_STATE_DIR: '/custom/state',
      XOPC_LOG_LEVEL: 'debug',
      XOPC_LOG_CONSOLE: 'false',
    });
    expect(cfg.logDir).toBe(path.join('/custom/state', 'logs'));
    expect(cfg.level).toBe('debug');
    expect(cfg.consoleOutput).toBe(false);
  });

  it('falls back to os.tmpdir() if home directory lookup throws', async () => {
    vi.doMock('node:os', async (importOriginal) => {
      const actual = await importOriginal<typeof import('node:os')>();
      return {
        ...actual,
        homedir: () => {
          throw new Error('no home dir');
        },
      };
    });

    const { resolveLogDir: resolveWithBrokenHome } = await import('../config.js');
    expect(resolveWithBrokenHome({})).toBe(path.join(tmpdir(), 'xopc', 'logs'));
  });

  it('degrades to console/live streams instead of throwing when logDir cannot be created', async () => {
    const stderrSpy = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);

    vi.doMock('fs', async (importOriginal) => {
      const actual = await importOriginal<typeof import('fs')>();
      return {
        ...actual,
        existsSync: () => false,
        mkdirSync: () => {
          const err = new Error("EPERM: operation not permitted, mkdir 'C:\\Windows\\system32\\.xopc\\logs'");
          (err as NodeJS.ErrnoException).code = 'EPERM';
          throw err;
        },
      };
    });

    const { initializeStreams, getFileStreams } = await import('../streams.js');
    const streams = initializeStreams();

    expect(streams.length).toBeGreaterThanOrEqual(2);
    expect(getFileStreams()).toHaveLength(0);
    expect(stderrSpy).toHaveBeenCalledWith(expect.stringContaining('Failed to initialize log directory'));
  });
});
