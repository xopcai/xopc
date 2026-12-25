import { join } from 'node:path';

import { expect, it } from 'vitest';

import { installedApplicationPids, installedBundleProcesses, packagedAcceptanceEnvironment, packagedGatewayEnvironment } from '../electron-packaged-acceptance.mjs';

it('removes developer resource mappings while preserving isolated state and the normal certificate trust chain', () => {
  const env = packagedAcceptanceEnvironment({ XOPC_UI_STATIC_ROOT: '/repo/dist', XOPC_SQLITE_ASSET_ROOT: '/repo/src',
    XOPC_TEMPLATE_PATH: '/repo/templates', NODE_PATH: '/repo/node_modules', NODE_OPTIONS: '--import tsx', ELECTRON_RUN_AS_NODE: '1',
    ELECTRON_RENDERER_URL: 'http://localhost:5173', XOPC_STATE_DIR: '/isolated', NODE_EXTRA_CA_CERTS: '/trusted/cert' });
  expect(env).toEqual({ XOPC_STATE_DIR: '/isolated', NODE_EXTRA_CA_CERTS: '/trusted/cert' });
});

it('resolves bundled Gateway dependencies and helpers from the application resources', () => {
  const resources = join('/tmp', 'Acceptance Apps', 'xopc.app', 'Contents', 'Resources');
  const suffix = process.platform === 'win32' ? '.exe' : '';
  const env = packagedGatewayEnvironment({
    XOPC_STATE_DIR: '/isolated', NODE_PATH: '/repo/node_modules', NODE_OPTIONS: '--import tsx',
    XOPC_PLAYWRIGHT_CORE_ROOT: '/repo/node_modules/playwright-core',
  }, { resources });
  expect(env).toMatchObject({
    XOPC_STATE_DIR: '/isolated', ELECTRON_RUN_AS_NODE: '1', NODE_PATH: resources,
    XOPC_PLAYWRIGHT_CORE_ROOT: join(resources, 'playwright-core'),
    XOPC_BROWSER_EXT_BUNDLED_ROOT: join(resources, 'browser-ext'),
    XOPC_RIPGREP_BIN: join(resources, 'bin', `rg${suffix}`),
    XOPC_LINK_DAEMON_BIN: join(resources, 'bin', `xopc-link-daemon${suffix}`),
    XOPC_SQLITE_ASSET_ROOT: join(resources, 'app.asar.unpacked', 'out', 'server'),
  });
  expect(env).not.toHaveProperty('NODE_OPTIONS');
});

it('detects orphaned helpers and bundled servers without matching neighboring or user applications', () => {
  const root = '/Users/test/Acceptance Apps/xopc.app';
  const rows = `10 ${root}/Contents/MacOS/xopc
11 ${root}/Contents/Frameworks/xopc Helper.app/Contents/MacOS/xopc Helper
12 ${root}/Contents/Resources/bin/voice-hotkey-helper
13 ${root}-other/Contents/MacOS/xopc
14 /Applications/xopc.app/Contents/MacOS/xopc
15 /private/tmp/Test.app/Contents/MacOS/xopc`;
  expect(installedBundleProcesses(rows, [root, '/private/tmp/Test.app'])).toMatchObject([
    { pid: 10 }, { pid: 11 }, { pid: 12 }, { pid: 15 },
  ]);
});

it('tracks only the exact installed executable outside tmp and excludes external Gateway owners', () => {
  const executable = '/Users/test/Acceptance Apps/xopc.app/Contents/MacOS/xopc';
  const rows = `12 ${executable}
13 ${executable} /Users/test/out/server/index.js gateway
14 /Applications/xopc.app/Contents/MacOS/xopc
15 /bin/zsh -c ${executable}
16 ${executable}-other
17 ${executable}
invalid`;
  expect(installedApplicationPids(rows, [executable])).toEqual([12, 17]);
});
