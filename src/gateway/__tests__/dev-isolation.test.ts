import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { resolveBrowserNativeHostName } from '../../browser/extension-identity.js';
import { resolveGatewayUrl } from '../../cli/utils/gateway-client.js';
import { loadDotenvIfAllowed } from '../../config/loader.js';
import { resolveGatewayLockPath } from '../lock.js';

const tempDirs: string[] = [];
const savedEnv = { ...process.env };
const savedCwd = process.cwd();

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  process.chdir(savedCwd);
  for (const key of Object.keys(process.env)) {
    if (!(key in savedEnv)) delete process.env[key];
  }
  Object.assign(process.env, savedEnv);
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('dev environment runtime isolation', () => {
  it('stores gateway lock files under XOPC_STATE_DIR instead of ~/.xopc', () => {
    const devState = makeTempDir('xopc-lock-dev-');
    process.env.XOPC_STATE_DIR = devState;
    const configPath = path.join(devState, 'xopc.json');
    const lockPath = resolveGatewayLockPath(configPath);
    expect(path.dirname(lockPath)).toBe(path.join(devState, 'locks'));
  });

  it('prevents dotenv from re-injecting repo root .env when XOPC_DISABLE_DOTENV=1', () => {
    const workDir = makeTempDir('xopc-dotenv-');
    fs.writeFileSync(path.join(workDir, '.env'), 'XOPC_TEST_DOTENV_LEAK=leaked-from-prod-dotenv\n');
    delete process.env.XOPC_TEST_DOTENV_LEAK;

    process.chdir(workDir);
    process.env.XOPC_DISABLE_DOTENV = '1';

    loadDotenvIfAllowed();
    expect(process.env.XOPC_TEST_DOTENV_LEAK).toBeUndefined();

    // When not disabled, explicit XOPC_ENV_FILE works.
    delete process.env.XOPC_DISABLE_DOTENV;
    const customEnv = path.join(workDir, '.env.dev');
    fs.writeFileSync(customEnv, 'XOPC_TEST_DOTENV_DEV=from-dev-env\n');
    process.env.XOPC_ENV_FILE = customEnv;
    loadDotenvIfAllowed();
    expect(process.env.XOPC_TEST_DOTENV_DEV).toBe('from-dev-env');
    expect(process.env.XOPC_TEST_DOTENV_LEAK).toBeUndefined();
  });

  it('refuses silent fallback to port 18790 in dev mode', () => {
    const devState = makeTempDir('xopc-client-dev-');
    process.env.XOPC_ENV = 'dev';
    process.env.XOPC_ALLOW_GATEWAY_FALLBACK = '0';
    process.env.XOPC_STATE_DIR = devState;
    delete process.env.XOPC_GATEWAY_URL;

    // Missing config defaults schema port to 18790, which dev mode rejects.
    expect(() => resolveGatewayUrl({ configPath: path.join(devState, 'xopc.json') })).toThrow(/dev:init/);

    // Explicit dev port succeeds.
    const cfgPath = path.join(devState, 'xopc.json');
    fs.writeFileSync(cfgPath, JSON.stringify({ gateway: { port: 18791 } }));
    expect(resolveGatewayUrl({ configPath: cfgPath })).toBe('http://127.0.0.1:18791');
  });

  it('resolves distinct browser native host names for dev vs prod', () => {
    expect(resolveBrowserNativeHostName({ XOPC_ENV: 'dev' })).toBe('ai.xopc.browser.dev');
    expect(resolveBrowserNativeHostName({})).toBe('ai.xopc.browser');
  });
});
