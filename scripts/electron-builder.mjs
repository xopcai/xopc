#!/usr/bin/env node
/**
 * Spawn electron-builder with env cleaned of *localhost* HTTP proxies.
 * Stale `HTTP_PROXY=http://127.0.0.1:7899` (Clash/V2Ray off) makes downloads fail with
 * "proxyconnect tcp: dial tcp 127.0.0.1:7899: connect: connection refused".
 * Set ELECTRON_BUILDER_KEEP_PROXY=1 to pass the parent environment through unchanged.
 * Electron/electron-builder downloads default to npmmirror for reliability in China;
 * set ELECTRON_MIRROR / ELECTRON_BUILDER_BINARIES_MIRROR to override.
 *
 * Packaging flow:
 * 1. prepare-electron-pack-dir.mjs — stage an isolated pack dir under os.tmpdir() with
 *    app files + a real `pnpm install --ignore-workspace --prod`. Pack dir lives outside
 *    the repo so electron-builder's `pnpm --workspace-root` lookup returns nothing and
 *    the dep collector stays scoped to pack dir.
 * 2. electron-builder --project <packDir> with beforeBuild=false — no auto node_modules
 *    from monorepo root.
 * 3. verify-electron-asar-deps.mjs — fail if asar node_modules exceeds budget.
 *
 * Extra CLI args (e.g. `--mac --x64 --arm64`) are forwarded for CI matrix builds.
 */

import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { prepareElectronPackDir } from './prepare-electron-pack-dir.mjs';
import { loadElectronSigningEnv } from './electron-signing-env.mjs';

const root = join(fileURLToPath(new URL('..', import.meta.url)));
const requireRoot = createRequire(join(root, 'package.json'));
const cli = requireRoot.resolve('electron-builder/cli.js');
const packConfig = join(root, 'scripts/electron-builder.pack.yml');

const LOCAL_PROXY = /127\.0\.0\.1|localhost|\[::1\]/i;
const PROXY_KEYS = ['HTTP_PROXY', 'HTTPS_PROXY', 'http_proxy', 'https_proxy', 'ALL_PROXY', 'all_proxy'];

function shouldStripProxy(value) {
  return typeof value === 'string' && LOCAL_PROXY.test(value);
}

const extra = process.argv.slice(2);
const electronPlatform = extra.includes('--mac') ? 'darwin' : extra.includes('--win') ? 'win32' : extra.includes('--linux') ? 'linux' : process.platform;
const electronArch = extra.includes('--arm64') ? 'arm64' : extra.includes('--x64') ? 'x64' : process.arch;
const env = loadElectronSigningEnv(root, process.env, electronPlatform);
const installedMacIdentity = env.XOPC_ELECTRON_MAC_KEYCHAIN_IDENTITY;
if (electronPlatform === 'darwin' && installedMacIdentity) {
  if (!/^[A-Fa-f0-9]{40}$/.test(installedMacIdentity)) throw new Error('Invalid macOS keychain identity fingerprint');
  delete env.CSC_LINK;
  delete env.CSC_KEY_PASSWORD;
  env.CSC_NAME = installedMacIdentity;
}
if (electronPlatform === 'win32' && env.XOPC_WINDOWS_SIGNING_PROVIDER === 'signpath') {
  throw new Error('SignPath production signing is disabled until its artifact allowlist, reviewer approval and credentials are configured; no PFX fallback is allowed');
}
if (electronPlatform === 'win32' && electronArch === 'arm64') {
  // The bundled NSIS extractor supports BCJ2 but skips executables encoded with 7-Zip's ARM64 filter.
  env.ELECTRON_BUILDER_7Z_FILTER = 'BCJ2';
}
const yaml = requireRoot('js-yaml');
const config = yaml.load(readFileSync(packConfig, 'utf8'));
if (electronPlatform === 'win32' && env.WIN_CSC_LINK) {
  config.win.signExts = ['.dll', '.node'];
  config.win.signtoolOptions = { ...config.win.signtoolOptions, signingHashAlgorithms: ['sha256'], rfc3161TimeStampServer: 'http://timestamp.digicert.com' };
}
if (electronPlatform === 'win32' && env.XOPC_WINDOWS_PUBLISHER) {
  config.win.signtoolOptions = { ...config.win.signtoolOptions, publisherName: [env.XOPC_WINDOWS_PUBLISHER] };
}
if (process.env['ELECTRON_BUILDER_KEEP_PROXY'] !== '1') {
  for (const k of PROXY_KEYS) {
    if (shouldStripProxy(env[k])) delete env[k];
  }
}

env.ELECTRON_MIRROR ??= 'https://npmmirror.com/mirrors/electron/';
env.ELECTRON_BUILDER_BINARIES_MIRROR ??= 'https://npmmirror.com/mirrors/electron-builder-binaries/';

// Resolve relative to the repository before running Electron Builder from its temporary pack directory.
env.XOPC_ELECTRON_RELEASE_OUTPUT = resolve(root, env.XOPC_ELECTRON_RELEASE_OUTPUT || 'dist/release');

const hasPublishFlag = extra.some((a) => a === '--publish' || a.startsWith('--publish='));
const publishArgs =
  process.env['ELECTRON_PUBLISH'] === '1' || hasPublishFlag ? [] : ['--publish', 'never'];

if (process.env['XOPC_ELECTRON_SKIP_COMPAT_CHECK'] !== '1') {
  const compatibility = spawnSync(process.execPath, [join(root, 'scripts/verify-electron-gateway-compatibility.mjs')], {
    stdio: 'inherit', cwd: root, env,
  });
  if (compatibility.status !== 0) process.exit(compatibility.status ?? 1);
}
const packDir = prepareElectronPackDir(root, { platform: electronPlatform, arch: electronArch });
const entitlementsPath = join(packDir, '_pack-resources/entitlements.mac.plist').replace(/\\/g, '/');
const effectivePackConfig = join(packDir, 'electron-builder.effective.yml');
writeFileSync(
  effectivePackConfig,
  yaml.dump(config).replaceAll('__XOPC_ELECTRON_ENTITLEMENTS__', entitlementsPath),
);

const r = spawnSync(
  process.execPath,
  [cli, '--project', packDir, '--config', effectivePackConfig, ...publishArgs, ...extra],
  { stdio: 'inherit', env, cwd: packDir },
);
const exitCode = r.status ?? 1;

if (exitCode === 0 && process.env['XOPC_ELECTRON_SKIP_ASAR_VERIFY'] !== '1') {
  const verify = spawnSync(process.execPath, ['scripts/verify-electron-asar-deps.mjs'], {
    stdio: 'inherit',
    cwd: root,
    env,
  });
  if ((verify.status ?? 1) !== 0) {
    process.exit(verify.status ?? 1);
  }
}

process.exit(exitCode);
