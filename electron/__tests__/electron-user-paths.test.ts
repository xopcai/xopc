import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({
  app: {
    getPath: (name: string) => {
      if (name === 'userData') return join('electron', 'user-data');
      return name;
    },
  },
}));

import { ConfigSchema } from '../../src/config/schema.js';
import { initializeTestAgentCatalog } from '../../src/agent-catalog/test-support.js';

import { xopcDeepLinkTarget } from '../deep-link.js';
import {
  ensureGatewayConfigForElectron,
  getElectronUserPaths,
  resolveElectronFileIpcRoots,
} from '../ensure-gateway-config.js';
import { LidAwakeManager } from '../power/lid-awake-manager.js';

const originalStateDir = process.env.XOPC_STATE_DIR;
const originalConfigPath = process.env.XOPC_CONFIG_PATH;

afterEach(() => {
  if (originalStateDir === undefined) {
    delete process.env.XOPC_STATE_DIR;
  } else {
    process.env.XOPC_STATE_DIR = originalStateDir;
  }
  if (originalConfigPath === undefined) {
    delete process.env.XOPC_CONFIG_PATH;
  } else {
    process.env.XOPC_CONFIG_PATH = originalConfigPath;
  }
});

describe('getElectronUserPaths', () => {
  it('uses shared xopc state for config and workspace while keeping Electron userData separate', () => {
    process.env.XOPC_STATE_DIR = join('home', '.xopc');
    process.env.XOPC_CONFIG_PATH = join('home', '.xopc', 'xopc.json');

    expect(getElectronUserPaths()).toEqual({
      stateDir: join('home', '.xopc'),
      electronUserData: join('electron', 'user-data'),
      configPath: join('home', '.xopc', 'xopc.json'),
      workspacePath: join('home', '.xopc', 'workspace', 'main'),
    });
  });
});

describe('resolveElectronFileIpcRoots', () => {
  it('does not expose the entire shared state directory to file IPC', () => {
    const stateDir = resolve(join('home', '.xopc'));
    const paths = {
      stateDir,
      electronUserData: resolve(join('electron', 'user-data')),
      configPath: join(stateDir, 'xopc.json'),
      workspacePath: join(stateDir, 'workspace', 'main'),
    };
    process.env.XOPC_STATE_DIR = stateDir;
    const config = ConfigSchema.parse({});
    initializeTestAgentCatalog({
      agents: [{ id: 'main', enabled: true, workspace: paths.workspacePath }],
    });

    expect(resolveElectronFileIpcRoots(config, paths)).toEqual([
      paths.electronUserData,
      paths.workspacePath,
      join(stateDir, 'agents', 'main', 'profile'),
    ]);
  });
});

describe('Electron dev isolation guards', () => {
  const savedEnv = {
    XOPC_ENV: process.env.XOPC_ENV,
    XOPC_ALLOW_GATEWAY_FALLBACK: process.env.XOPC_ALLOW_GATEWAY_FALLBACK,
    XOPC_ELECTRON_DISABLE_SLEEP_HELPER: process.env.XOPC_ELECTRON_DISABLE_SLEEP_HELPER,
  };

  afterEach(() => {
    for (const [key, value] of Object.entries(savedEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  it('refuses missing config or port 18790 in dev mode', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'xopc-electron-dev-'));
    try {
      process.env.XOPC_ENV = 'dev';
      process.env.XOPC_ALLOW_GATEWAY_FALLBACK = '0';
      const paths = {
        stateDir: dir,
        electronUserData: join(dir, 'electron'),
        configPath: join(dir, 'xopc.json'),
        workspacePath: join(dir, 'workspace', 'main'),
      };

      await expect(ensureGatewayConfigForElectron(paths)).rejects.toThrow(/dev:init/);

      writeFileSync(paths.configPath, JSON.stringify({ gateway: { port: 18790 } }));
      await expect(ensureGatewayConfigForElectron(paths)).rejects.toThrow(/18790/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('accepts xopc-dev:// deep links only when running in dev mode', () => {
    delete process.env.XOPC_ENV;
    expect(xopcDeepLinkTarget('xopc-dev://settings/overview')).toBeNull();
    expect(xopcDeepLinkTarget('xopc://settings/overview')).toEqual({ route: '/settings/overview' });

    process.env.XOPC_ENV = 'dev';
    expect(xopcDeepLinkTarget('xopc-dev://settings/overview')).toEqual({ route: '/settings/overview' });
  });

  it('disables macOS sleep helper when XOPC_ELECTRON_DISABLE_SLEEP_HELPER=1', () => {
    process.env.XOPC_ELECTRON_DISABLE_SLEEP_HELPER = '1';
    const manager = new LidAwakeManager({ platform: 'darwin' });
    expect(manager.getState().supported).toBe(false);
    expect(manager.getState().reason).toBe('unsupported');
  });
});
