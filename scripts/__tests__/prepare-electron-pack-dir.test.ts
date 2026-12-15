import { execFileSync } from 'node:child_process';
import { accessSync, constants, existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { ELECTRON_PACKAGED_DEPENDENCIES } from '../electron-runtime-externals.mjs';
import { prepareElectronPackDir } from '../prepare-electron-pack-dir.mjs';

describe('prepare-electron-pack-dir', () => {
  const tempRoots: string[] = [];

  afterEach(() => {
    for (const root of tempRoots.splice(0)) {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('stages minimal runtime node_modules when app artifacts exist', () => {
    const repoRoot = process.cwd();
    if (
      !existsSync(join(repoRoot, 'out/main/index.js')) ||
      !existsSync(join(repoRoot, 'out/server/index.js')) ||
      !existsSync(join(repoRoot, 'dist/electron/extensions')) ||
      !existsSync(join(repoRoot, 'dist/gateway/static/root/index.html'))
    ) {
      return;
    }

    const packDir = prepareElectronPackDir(repoRoot);
    tempRoots.push(packDir);

    const pkg = JSON.parse(readFileSync(join(packDir, 'package.json'), 'utf8'));
    expect(Object.keys(pkg.dependencies).sort()).toEqual([...ELECTRON_PACKAGED_DEPENDENCIES].sort());
    expect(existsSync(join(packDir, 'out/main/index.js'))).toBe(true);
    expect(existsSync(join(packDir, 'dist/electron/extensions'))).toBe(true);
    expect(existsSync(join(packDir, 'dist/src'))).toBe(false);
    expect(existsSync(join(packDir, 'dist/extensions'))).toBe(false);
    expect(existsSync(join(packDir, 'dist/gateway/static/root/index.html'))).toBe(true);
    expect(existsSync(join(packDir, 'skills/tools/find-skills/SKILL.md'))).toBe(true);
    expect(existsSync(join(packDir, 'node_modules/sharp'))).toBe(true);
    expect(
      existsSync(join(packDir, 'node_modules/@img', `sharp-${process.platform}-${process.arch}`)),
    ).toBe(true);
    expect(existsSync(join(packDir, 'node_modules/silk-wasm'))).toBe(true);
    expect(existsSync(join(packDir, 'node_modules/@univerjs/engine-formula/lib/cjs/index.js'))).toBe(true);
    expect(existsSync(join(packDir, 'node_modules/@univerjs/engine-formula/lib/es'))).toBe(false);
    expect(existsSync(join(packDir, 'node_modules/tar'))).toBe(false);
    expect(existsSync(join(packDir, 'node_modules/@huggingface/transformers'))).toBe(false);
    expect(existsSync(join(packDir, 'node_modules/onnxruntime-node'))).toBe(false);
    expect(existsSync(join(packDir, 'node_modules/sherpa-onnx-node'))).toBe(false);
    expect(existsSync(join(packDir, 'node_modules/node-pty'))).toBe(true);
    expect(existsSync(join(packDir, 'node_modules/playwright-core'))).toBe(false);
    expect(existsSync(join(packDir, 'node_modules/@larksuiteoapi'))).toBe(false);
    expect(
      existsSync(
        join(packDir, 'node_modules/node-pty/prebuilds', `${process.platform}-${process.arch}`),
      ),
    ).toBe(true);
    for (const platformArch of ['darwin-arm64', 'darwin-x64', 'win32-arm64', 'win32-x64']) {
      if (platformArch !== `${process.platform}-${process.arch}`) {
        expect(existsSync(join(packDir, 'node_modules/node-pty/prebuilds', platformArch))).toBe(false);
      }
    }
    if (process.platform === 'darwin') {
      const driver = join(packDir, '_pack-resources/computer-driver/xopc-desktop-driver');
      expect(existsSync(driver)).toBe(true);
      expect(execFileSync('lipo', ['-archs', driver], { encoding: 'utf8' }).trim())
        .toBe(process.arch === 'x64' ? 'x86_64' : process.arch);
      const p2pDaemon = join(packDir, '_pack-resources/p2p-link/xopc-link-daemon');
      expect(existsSync(p2pDaemon)).toBe(true);
      expect(execFileSync('lipo', ['-archs', p2pDaemon], { encoding: 'utf8' }).trim())
        .toBe(process.arch === 'x64' ? 'x86_64' : process.arch);
      accessSync(
        join(packDir, 'node_modules/node-pty/prebuilds', `darwin-${process.arch}`, 'spawn-helper'),
        constants.X_OK,
      );
    }
    expect(existsSync(join(packDir, 'node_modules/@vscode/ripgrep'))).toBe(false);
    expect(existsSync(join(packDir, '_pack-resources/rg'))).toBe(true);
    if (process.platform === 'darwin' || process.platform === 'win32') {
      const helperName = process.platform === 'win32' ? 'voice-hotkey-helper.exe' : 'voice-hotkey-helper';
      expect(existsSync(join(packDir, '_pack-resources/voice-hotkey', helperName))).toBe(true);
      const sleepHelperName = process.platform === 'win32' ? 'xopc-sleep-helper.exe' : 'xopc-sleep-helper';
      expect(existsSync(join(packDir, '_pack-resources/sleep-helper', sleepHelperName))).toBe(true);
    }
    expect(existsSync(join(packDir, 'node_modules/@earendil-works/pi-ai'))).toBe(false);
    // Pack dir lives outside the repo so `pnpm --workspace-root` (run by electron-builder)
    // returns nothing and the dep collector stays scoped to pack dir.
    expect(packDir.startsWith(repoRoot)).toBe(false);
    // Build inputs are staged so pack.yml can reference them via relative `_pack-resources/...`.
    expect(existsSync(join(packDir, '_pack-resources/electron-before-build.cjs'))).toBe(true);
    expect(existsSync(join(packDir, '_pack-resources/build-resources'))).toBe(true);
    expect(existsSync(join(packDir, '_pack-resources/playwright-core'))).toBe(true);
    expect(existsSync(join(packDir, '_pack-resources/browser-ext'))).toBe(true);
  }, 60_000);
});
