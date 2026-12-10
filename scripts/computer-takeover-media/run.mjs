import { spawn, execFileSync } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import electron from 'electron';
import { build } from 'esbuild';

const root = fileURLToPath(new URL('../..', import.meta.url));
const identity = process.env.XOPC_MEDIA_PROBE_SIGN_IDENTITY;
if (process.platform !== 'darwin' || !identity) {
  throw new Error('Set XOPC_MEDIA_PROBE_SIGN_IDENTITY to a macOS Developer ID Application identity.');
}
if (process.env.XOPC_MEDIA_PROBE_MODE === 'relay' &&
    !['TURN', 'TURN_USER', 'TURN_PASSWORD'].every(key => process.env['XOPC_MEDIA_PROBE_' + key])) {
  throw new Error('Forced relay requires XOPC_MEDIA_PROBE_TURN, _TURN_USER, and _TURN_PASSWORD.');
}

const temp = await mkdtemp(join(tmpdir(), 'xopc-takeover-media-'));
let cleaning = false;
const cleanupTemp = () => {
  if (cleaning) return Promise.resolve();
  cleaning = true;
  return rm(temp, { recursive: true, force: true }).catch(() => {});
};
try {
  const bundle = join(temp, 'xopc Media Probe.app');
  const fixture = join(temp, 'fixture');
  execFileSync('swiftc', [join(root, 'scripts/computer-takeover-media/fixture.swift'), '-o', fixture], { stdio: 'inherit' });
  execFileSync('ditto', [resolve(electron, '../../..'), bundle]);
  const contents = join(bundle, 'Contents');
  const bundleId = process.env.XOPC_MEDIA_PROBE_BUNDLE_ID ?? 'ai.xopc.xopc.media-probe';
  if (!/^[A-Za-z0-9.-]+$/.test(bundleId)) {
    throw new Error(`Invalid XOPC_MEDIA_PROBE_BUNDLE_ID: ${bundleId}`);
  }
  execFileSync('/usr/libexec/PlistBuddy', ['-c', 'Set :CFBundleIdentifier ' + bundleId, join(contents, 'Info.plist')]);
  const packagePath = join(contents, 'Resources', 'app');
  const main = join(packagePath, 'main', 'index.mjs');
  const preload = join(packagePath, 'preload', 'computer-takeover-media.cjs');
  await mkdir(dirname(main), { recursive: true });
  await mkdir(dirname(preload), { recursive: true });
  await mkdir(join(temp, 'data'));
  await Promise.all([
    build({ entryPoints: [join(root, 'scripts/computer-takeover-media/desktop.ts')], outfile: main, bundle: true,
      platform: 'node', format: 'esm', external: ['electron', 'bufferutil', 'utf-8-validate'],
      banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" } }),
    build({ entryPoints: [join(root, 'electron/computer/takeover-media-worker.ts')], outfile: preload, bundle: true,
      platform: 'node', format: 'cjs', external: ['electron'] }),
    copyFile(join(root, 'electron/computer/preview-worker.html'), join(dirname(preload), 'computer-takeover-media.html')),
    copyFile(join(root, 'scripts/computer-takeover-media/viewer.html'), join(dirname(preload), 'computer-takeover-viewer.html')),
    writeFile(join(packagePath, 'package.json'), JSON.stringify({ name: 'xopc-media-probe', type: 'module', main: 'main/index.mjs' })),
  ]);

  execFileSync('codesign', ['--force', '--deep', '--timestamp=none', '--preserve-metadata=entitlements,flags', '--sign', identity, bundle], { stdio: 'inherit' });
  execFileSync('codesign', ['--verify', '--deep', '--strict', bundle], { stdio: 'inherit' });
  const child = spawn(join(contents, 'MacOS', 'Electron'), [], {
    env: { ...process.env, XOPC_MEDIA_PROBE_DATA: join(temp, 'data'), XOPC_MEDIA_PROBE_FIXTURE: fixture },
    stdio: 'inherit',
  });
  process.once('SIGTERM', () => child.kill('SIGTERM'));
  process.once('SIGINT', () => child.kill('SIGINT'));
  child.on('exit', code => {
    process.exitCode = code ?? 1;
    void cleanupTemp();
  });
} catch (error) {
  await cleanupTemp();
  throw error;
}
