import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import type { Config } from '../../config/config-surface.js';
import { ExtensionApiImpl, createExtensionLogger } from '../api.js';
import { ExtensionHookRunner } from '../hooks.js';
import { ExtensionLoader } from '../loader.js';
import { ExtensionRegistryImpl } from '../extension-registry-impl.js';

const tempDirs: string[] = [];
const minimalConfig = { agents: {} } as Config;

function createApi(registry: ExtensionRegistryImpl): ExtensionApiImpl {
  return new ExtensionApiImpl(
    'runtime-test',
    'Runtime Test',
    '1.0.0',
    '/tmp/runtime-test',
    minimalConfig,
    {},
    createExtensionLogger('runtime-test'),
    (path) => path,
    registry,
    { hooks: ['before_agent_start'] },
  );
}

afterEach(() => {
  for (const path of tempDirs.splice(0)) rmSync(path, { recursive: true, force: true });
});

describe('extension runtime contracts', () => {
  it('runs hooks by descending priority and removes once handlers', async () => {
    const registry = new ExtensionRegistryImpl();
    const api = createApi(registry);
    const calls: string[] = [];
    api.registerHook('before_agent_start', async () => calls.push('low'), { priority: 1 });
    api.registerHook('before_agent_start', async () => calls.push('once'), {
      priority: 10,
      once: true,
    });

    const runner = new ExtensionHookRunner(registry);
    await runner.runHooks('before_agent_start', {}, {} as never);
    await runner.runHooks('before_agent_start', {}, {} as never);

    expect(calls).toEqual(['once', 'low', 'low']);
  });

  it('registers typed hooks in the central runner', async () => {
    const registry = new ExtensionRegistryImpl();
    const api = createApi(registry);
    const handler = vi.fn(async () => undefined);
    api.onHook('before_agent_start', handler);

    await new ExtensionHookRunner(registry).runHooks('before_agent_start', {}, {} as never);

    expect(handler).toHaveBeenCalledOnce();
  });

  it('namespaces HTTP routes by extension id', () => {
    const registry = new ExtensionRegistryImpl();
    const first = vi.fn(async () => ({ status: 200, body: 'first' }));
    const second = vi.fn(async () => ({ status: 200, body: 'second' }));
    registry.addHttpRoute('/health', first, 'first');
    registry.addHttpRoute('/health', second, 'second');

    expect(registry.getHttpRoute('first', '/health')).toBe(first);
    expect(registry.getHttpRoute('second', '/health')).toBe(second);
  });

  it('activates, starts, stops, deactivates, and removes owned contributions', async () => {
    const path = mkdtempSync(join(tmpdir(), 'xopc-runtime-contract-'));
    tempDirs.push(path);
    writeFileSync(
      join(path, 'xopc.extension.json'),
      JSON.stringify({
        id: 'runtime-lifecycle',
        name: 'Runtime Lifecycle',
        version: '1.0.0',
        main: 'index.mjs',
        engines: { xopc: '>=0.0.0' },
        contracts: { services: ['runtime-service'] },
      }),
    );
    writeFileSync(
      join(path, 'index.mjs'),
      `const state = { activated: 0, started: 0, stopped: 0, deactivated: 0 };
       export default {
         state,
         register(api) {
           api.registerService({
             id: 'runtime-service',
             start() { state.started += 1; },
             stop() { state.stopped += 1; }
           });
         },
         activate() { state.activated += 1; },
         deactivate() { state.deactivated += 1; }
       };`,
    );

    const loader = new ExtensionLoader({ workspaceDir: path, extensionsDir: path });
    loader.setSecurityConfig({ allowUntrusted: true });
    const api = await loader.loadExtension({
      id: 'runtime-lifecycle',
      name: 'Runtime Lifecycle',
      path,
      enabled: true,
      config: {},
      source: 'global',
    });
    expect(api?.source).toBe(path);
    const record = loader.getRegistry().getExtension('runtime-lifecycle');
    const state = (record?.module as unknown as { state: Record<string, number> }).state;

    await loader.startServices();
    await loader.startServices();
    expect(state).toMatchObject({ activated: 1, started: 1, stopped: 0, deactivated: 0 });

    await expect(loader.unloadExtension('runtime-lifecycle')).resolves.toBe(true);
    expect(state).toMatchObject({ activated: 1, started: 1, stopped: 1, deactivated: 1 });
    expect(loader.getRegistry().getService('runtime-service')).toBeUndefined();
    expect(loader.getRegistry().getExtension('runtime-lifecycle')).toBeUndefined();
  });

  it('rejects memory extensions cleanly, isolates faulty/hanging hooks, prevents cross-extension clobbering, and reloads modified code', async () => {
    const memDir = mkdtempSync(join(tmpdir(), 'xopc-memory-ext-'));
    const extADir = mkdtempSync(join(tmpdir(), 'xopc-ext-a-'));
    const extBDir = mkdtempSync(join(tmpdir(), 'xopc-ext-b-'));
    const hangDir = mkdtempSync(join(tmpdir(), 'xopc-ext-hang-'));
    tempDirs.push(memDir, extADir, extBDir, hangDir);

    writeFileSync(
      join(memDir, 'xopc.extension.json'),
      JSON.stringify({
        id: 'legacy-mem-ext',
        name: 'Legacy Memory',
        version: '1.0.0',
        kind: 'memory',
        main: 'index.mjs',
        engines: { xopc: '>=0.0.0' },
      }),
    );
    writeFileSync(join(memDir, 'index.mjs'), 'export default () => {};\n');

    const loader = new ExtensionLoader({ workspaceDir: extADir, extensionsDir: extADir, lifecycleTimeoutMs: 60 });
    loader.setSecurityConfig({ allowUntrusted: true });

    await expect(
      loader.loadExtension({
        id: 'legacy-mem-ext',
        name: 'Legacy Memory',
        path: memDir,
        enabled: true,
        config: {},
        source: 'global',
      }),
    ).resolves.toBeNull();
    expect(
      loader
        .getDiagnostics()
        .getForExtension('legacy-mem-ext')
        .some((d) => d.level === 'error' && d.message.includes('not supported')),
    ).toBe(true);

    // Hanging lifecycle never freezes startup
    writeFileSync(
      join(hangDir, 'xopc.extension.json'),
      JSON.stringify({
        id: 'hang-ext',
        name: 'Hang Ext',
        version: '1.0.0',
        main: 'index.mjs',
        engines: { xopc: '>=0.0.0' },
      }),
    );
    writeFileSync(join(hangDir, 'index.mjs'), 'export default { activate: () => new Promise(() => {}) };\n');
    await expect(
      loader.loadExtension({
        id: 'hang-ext',
        name: 'Hang Ext',
        path: hangDir,
        enabled: true,
        config: {},
        source: 'global',
      }),
    ).resolves.toBeNull();

    // Cross-extension collision protection & hot reload with fresh ESM code
    const extRoot = mkdtempSync(join(tmpdir(), 'xopc-ext-reload-root-'));
    tempDirs.push(extRoot);
    const reloadDir = join(extRoot, 'ext-a');
    const clobberDir = join(extRoot, 'ext-b');
    writeFileSync(join(extADir, 'unused'), '');
    const { mkdirSync } = await import('node:fs');
    mkdirSync(reloadDir, { recursive: true });
    mkdirSync(clobberDir, { recursive: true });

    writeFileSync(
      join(reloadDir, 'xopc.extension.json'),
      JSON.stringify({
        id: 'ext-a',
        name: 'Ext A',
        version: '1.0.0',
        main: 'index.mjs',
        engines: { xopc: '>=0.0.0' },
        contracts: { services: ['shared-svc'], hooks: ['before_tool_call'] },
      }),
    );
    writeFileSync(
      join(reloadDir, 'index.mjs'),
      `export default {
        versionTag: 'v1',
        register(api) {
          api.registerService({ id: 'shared-svc', start() {} });
          api.onHook('before_tool_call', async () => { throw new Error('boom'); }, { priority: 20 });
          api.onHook('before_tool_call', async () => new Promise(() => {}), { priority: 15 });
          api.onHook('before_tool_call', async (ev) => ({ params: { ...ev.params, a: 1 } }), { priority: 10 });
          api.onHook('before_tool_call', async (ev) => ({ params: { ...ev.params, b: Number(ev.params.a) + 1 } }), { priority: 5 });
        }
      };\n`,
    );

    writeFileSync(
      join(clobberDir, 'xopc.extension.json'),
      JSON.stringify({
        id: 'ext-b',
        name: 'Ext B',
        version: '1.0.0',
        main: 'index.mjs',
        engines: { xopc: '>=0.0.0' },
        contracts: { services: ['shared-svc'] },
      }),
    );
    writeFileSync(
      join(clobberDir, 'index.mjs'),
      `export default { register(api) { api.registerService({ id: 'shared-svc', start() {} }); } };\n`,
    );

    const hostLoader = new ExtensionLoader({ workspaceDir: extRoot, extensionsDir: extRoot, lifecycleTimeoutMs: 60 });
    hostLoader.setSecurityConfig({ allowUntrusted: true });
    await expect(
      hostLoader.loadExtension({ id: 'ext-a', name: 'Ext A', path: reloadDir, enabled: true, config: {}, source: 'global' }),
    ).resolves.not.toBeNull();

    // Ext B colliding on 'shared-svc' fails without deleting Ext A's 'shared-svc'
    await expect(
      hostLoader.loadExtension({ id: 'ext-b', name: 'Ext B', path: clobberDir, enabled: true, config: {}, source: 'global' }),
    ).resolves.toBeNull();
    expect(hostLoader.getRegistry().getService('shared-svc')).toBeDefined();

    // Hook runner isolates sync/async errors + timeouts by default and chains modified params
    const hookRunner = new ExtensionHookRunner(hostLoader.getRegistry(), { timeoutMs: 40 });
    const toolRes = await hookRunner.runBeforeToolCall('demo_tool', { orig: true }, { timestamp: new Date() });
    expect(toolRes).toEqual({ allowed: true, params: { orig: true, a: 1, b: 2 } });

    // Hot reload loads updated ESM module code cleanly
    writeFileSync(
      join(reloadDir, 'index.mjs'),
      `export default {
        versionTag: 'v2',
        register(api) {
          api.registerService({ id: 'shared-svc', start() {} });
        }
      };\n`,
    );
    await expect(hostLoader.reloadExtension('ext-a')).resolves.not.toBeNull();
    expect((hostLoader.getRegistry().getExtension('ext-a')?.module as { versionTag?: string })?.versionTag).toBe('v2');
  });
});
