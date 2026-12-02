import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { discoverExtensionsFromDisk } from '../discover-extensions.js';

const tempDirs: string[] = [];

function writeExtension(dir: string, id: string, version: string): string {
  const extDir = join(dir, id);
  mkdirSync(extDir, { recursive: true });
  writeFileSync(join(extDir, 'index.js'), 'export default {};\n');
  writeFileSync(
    join(extDir, 'xopc.extension.json'),
    JSON.stringify({
      id,
      name: id,
      version,
      kind: 'utility',
      main: 'index.js',
    }),
  );
  return extDir;
}

afterEach(() => {
  vi.unstubAllEnvs();
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('discoverExtensionsFromDisk', () => {
  it('discovers global and workspace extensions while preserving packaged bundled extensions under XOPC_BUNDLED_EXTENSIONS_ROOT', () => {
    const root = mkdtempSync(join(tmpdir(), 'xopc-discover-electron-'));
    tempDirs.push(root);

    const bundledDir = join(root, 'bundled');
    const globalDir = join(root, 'global');
    const workspaceDir = join(root, 'workspace');

    const bundledFeishu = writeExtension(bundledDir, 'feishu', '2.0.0');
    writeExtension(globalDir, 'feishu', '1.0.0');
    writeExtension(workspaceDir, 'feishu', '1.5.0');
    const localApp = writeExtension(globalDir, 'local-morning-brief-12345678', '1.0.0');
    writeExtension(globalDir, 'custom-tool', '1.0.0');
    const workspaceCustomTool = writeExtension(workspaceDir, 'custom-tool', '1.1.0');

    vi.stubEnv('XOPC_BUNDLED_EXTENSIONS_ROOT', bundledDir);

    const discovered = discoverExtensionsFromDisk({
      bundledExtensionsDir: bundledDir,
      extensionsDir: globalDir,
      workspaceExtensionsDir: workspaceDir,
    });

    const byId = new Map(discovered.map((ext) => [ext.id, ext]));
    expect(byId.get('feishu')).toMatchObject({
      source: 'bundled',
      path: bundledFeishu,
      manifest: { version: '2.0.0' },
    });
    expect(byId.get('local-morning-brief-12345678')).toMatchObject({
      source: 'global',
      path: localApp,
    });
    expect(byId.get('custom-tool')).toMatchObject({
      source: 'workspace',
      path: workspaceCustomTool,
      manifest: { version: '1.1.0' },
    });
  });

  it('discovers global local apps when bundledExtensionsDir points to dist/electron/extensions', () => {
    const root = mkdtempSync(join(tmpdir(), 'xopc-discover-electron-dir-'));
    tempDirs.push(root);

    const bundledDir = join(root, 'dist', 'electron', 'extensions');
    const globalDir = join(root, 'global');

    const bundledChannel = writeExtension(bundledDir, 'dingtalk', '2.0.0');
    writeExtension(globalDir, 'dingtalk', '1.0.0');
    const localApp = writeExtension(globalDir, 'local-habit-streak-abcdef12', '1.0.0');

    const discovered = discoverExtensionsFromDisk({
      bundledExtensionsDir: bundledDir,
      extensionsDir: globalDir,
      workspaceExtensionsDir: join(root, 'workspace'),
    });

    const byId = new Map(discovered.map((ext) => [ext.id, ext]));
    expect(byId.get('dingtalk')).toMatchObject({ source: 'bundled', path: bundledChannel });
    expect(byId.get('local-habit-streak-abcdef12')).toMatchObject({ source: 'global', path: localApp });
  });

  it('allows global overrides of bundled extensions outside packaged Electron', () => {
    const root = mkdtempSync(join(tmpdir(), 'xopc-discover-node-'));
    tempDirs.push(root);

    const bundledDir = join(root, 'bundled');
    const globalDir = join(root, 'global');

    writeExtension(bundledDir, 'feishu', '1.0.0');
    const globalFeishu = writeExtension(globalDir, 'feishu', '2.0.0');

    vi.stubEnv('XOPC_BUNDLED_EXTENSIONS_ROOT', '');

    const discovered = discoverExtensionsFromDisk({
      bundledExtensionsDir: bundledDir,
      extensionsDir: globalDir,
      workspaceExtensionsDir: join(root, 'workspace'),
    });

    expect(discovered).toContainEqual(
      expect.objectContaining({
        id: 'feishu',
        source: 'global',
        path: globalFeishu,
      }),
    );
  });
});
