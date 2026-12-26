import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { LOCAL_APP_RUNTIME_ENTRY, LOCAL_APP_RUNTIME_SOURCE } from '../../local-apps/runtime-entry.js';
import { ExtensionLoader } from '../loader.js';
import { checkExtensionDirSafety } from '../security.js';
import type { ResolvedExtensionConfig } from '../types/index.js';

const tempDirs: string[] = [];

function createExtension(): ResolvedExtensionConfig {
  const path = mkdtempSync(join(tmpdir(), 'xopc-loader-security-'));
  tempDirs.push(path);
  writeFileSync(join(path, 'index.mjs'), 'export default () => {};\n');
  writeFileSync(join(path, 'xopc.extension.json'), JSON.stringify({
    id: 'third-party-test',
    name: 'Third Party Test',
    version: '1.0.0',
    kind: 'utility',
    main: 'index.mjs',
    engines: { xopc: '>=0.0.0' },
  }));
  return {
    id: 'third-party-test',
    name: 'Third Party Test',
    path,
    enabled: true,
    config: {},
    source: 'global',
  };
}

afterEach(() => {
  for (const path of tempDirs.splice(0)) {
    rmSync(path, { recursive: true, force: true });
  }
});

describe('ExtensionLoader security policy', () => {
  it.skipIf(process.platform === 'win32')('checks nested directory permissions', () => {
    const root = mkdtempSync(join(tmpdir(), 'xopc-loader-nested-security-'));
    tempDirs.push(root);
    const nested = join(root, 'nested');
    mkdirSync(nested);
    chmodSync(nested, 0o777);

    const result = checkExtensionDirSafety(root, root, 'global');

    expect(result.safe).toBe(false);
    expect(result.issues.some((issue) => issue.reason === 'world_writable')).toBe(true);
  });

  it('blocks a safely-owned non-bundled extension unless it is trusted', async () => {
    const extension = createExtension();
    const blockedLoader = new ExtensionLoader({
      workspaceDir: extension.path,
      extensionsDir: extension.path,
    });
    blockedLoader.setSecurityConfig({ allowUntrusted: false, allow: [] });

    await expect(blockedLoader.loadExtension(extension)).resolves.toBeNull();

    const trustedLoader = new ExtensionLoader({
      workspaceDir: extension.path,
      extensionsDir: extension.path,
    });
    trustedLoader.setSecurityConfig({
      allowUntrusted: false,
      allow: [extension.id],
    });

    await expect(trustedLoader.loadExtension(extension)).resolves.not.toBeNull();

    trustedLoader.setSecurityConfig({ allowUntrusted: false, allow: [] });
    await expect(trustedLoader.loadExtension(extension)).resolves.toBeNull();
  });

  it.skipIf(process.platform === 'win32')(
    'blocks an unsafe extension path even when its id is trusted',
    async () => {
      const extension = createExtension();
      chmodSync(extension.path, 0o777);
      const loader = new ExtensionLoader({
        workspaceDir: extension.path,
        extensionsDir: extension.path,
      });
      loader.setSecurityConfig({ allow: [extension.id] });

      await expect(loader.loadExtension(extension)).resolves.toBeNull();
    },
  );

  it.skipIf(process.platform === 'win32')(
    'allows pnpm node_modules package symlinks inside bundled extensions while blocking non-bundled symlink escapes',
    () => {
      const outside = mkdtempSync(join(tmpdir(), 'xopc-pnpm-store-'));
      const bundledRoot = mkdtempSync(join(tmpdir(), 'xopc-bundled-ext-'));
      const globalRoot = mkdtempSync(join(tmpdir(), 'xopc-global-ext-'));
      tempDirs.push(outside, bundledRoot, globalRoot);

      writeFileSync(join(outside, 'pkg.js'), 'export default {};\n');
      mkdirSync(join(bundledRoot, 'node_modules'), { recursive: true });
      symlinkSync(outside, join(bundledRoot, 'node_modules', 'dep'));
      mkdirSync(join(globalRoot, 'node_modules'), { recursive: true });
      symlinkSync(outside, join(globalRoot, 'node_modules', 'dep'));

      expect(checkExtensionDirSafety(bundledRoot, bundledRoot, 'bundled').safe).toBe(true);
      const untrustedResult = checkExtensionDirSafety(globalRoot, globalRoot, 'global');
      expect(untrustedResult.safe).toBe(false);
      expect(untrustedResult.issues.some((issue) => issue.reason === 'symlink_escape')).toBe(true);
    },
  );

  it('loads host-scaffolded Unicode Local UI Apps with intact runtime stub and blocks tampered stubs', async () => {
    const appDir = mkdtempSync(join(tmpdir(), 'xopc-local-ui-app-'));
    tempDirs.push(appDir);
    const id = 'local-阅读清单-8e453558';
    mkdirSync(join(appDir, '.xopc/runtime'), { recursive: true });
    mkdirSync(join(appDir, 'ui'), { recursive: true });
    writeFileSync(join(appDir, LOCAL_APP_RUNTIME_ENTRY), LOCAL_APP_RUNTIME_SOURCE);
    writeFileSync(join(appDir, 'ui/index.html'), '<!doctype html><html><body>ok</body></html>\n');
    writeFileSync(
      join(appDir, 'xopc.extension.json'),
      JSON.stringify({
        id,
        name: '阅读清单',
        version: '0.1.0',
        kind: 'utility',
        main: LOCAL_APP_RUNTIME_ENTRY,
        engines: { xopc: '>=0.0.0' },
        ui: { main: 'ui/index.html', permissions: ['theme'] },
      }),
    );

    const loader = new ExtensionLoader({ workspaceDir: appDir, extensionsDir: appDir });
    loader.setSecurityConfig({ allowUntrusted: false, allow: [] });
    const config: ResolvedExtensionConfig = {
      id,
      name: '阅读清单',
      path: appDir,
      enabled: true,
      config: {},
      source: 'global',
    };

    await expect(loader.loadExtension(config)).resolves.not.toBeNull();

    // Tampering with `.xopc/runtime/local-ui.js` revokes host stub trust immediately.
    writeFileSync(join(appDir, LOCAL_APP_RUNTIME_ENTRY), 'export default { register() {} };\n');
    const tamperedLoader = new ExtensionLoader({ workspaceDir: appDir, extensionsDir: appDir });
    tamperedLoader.setSecurityConfig({ allowUntrusted: false, allow: [] });
    await expect(tamperedLoader.loadExtension(config)).resolves.toBeNull();
  });

  it.skipIf(process.platform === 'win32')(
    'blocks a top-level symlinked extension directory escaping its tier root',
    async () => {
      const tierRoot = mkdtempSync(join(tmpdir(), 'xopc-tier-root-'));
      const outside = mkdtempSync(join(tmpdir(), 'xopc-outside-ext-'));
      tempDirs.push(tierRoot, outside);

      writeFileSync(join(outside, 'index.mjs'), 'export default () => {};\n');
      writeFileSync(
        join(outside, 'xopc.extension.json'),
        JSON.stringify({
          id: 'symlinked-ext',
          name: 'Symlinked Ext',
          version: '1.0.0',
          kind: 'utility',
          main: 'index.mjs',
          engines: { xopc: '>=0.0.0' },
        }),
      );
      const linkPath = join(tierRoot, 'symlinked-ext');
      symlinkSync(outside, linkPath);

      const loader = new ExtensionLoader({ workspaceDir: tierRoot, extensionsDir: tierRoot });
      loader.setSecurityConfig({ allowUntrusted: false, allow: ['symlinked-ext'] });

      await expect(
        loader.loadExtension({
          id: 'symlinked-ext',
          name: 'Symlinked Ext',
          path: linkPath,
          enabled: true,
          config: {},
          source: 'global',
        }),
      ).resolves.toBeNull();
    },
  );
});
