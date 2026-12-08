import { accessSync, chmodSync, constants, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { load } from 'js-yaml';
import { afterEach, describe, expect, it } from 'vitest';

import { computerDriverRustTarget, stageComputerDriver } from '../prepare-electron-pack-dir.mjs';

const roots: string[] = [];
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'xopc-driver-pack-test-'));
  roots.push(root);
  return { root, pack: join(root, 'pack') };
}
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

describe('packaged computer driver', () => {
  it.each([
    ['darwin', 'arm64', 'aarch64-apple-darwin', 'xopc-desktop-driver', 'arm64'],
    ['darwin', 'x64', 'x86_64-apple-darwin', 'xopc-desktop-driver', 'x86_64'],
    ['win32', 'x64', 'x86_64-pc-windows-msvc', 'xopc-desktop-driver.exe', ''],
    ['win32', 'arm64', 'aarch64-pc-windows-msvc', 'xopc-desktop-driver.exe', ''],
    ['linux', 'x64', 'x86_64-unknown-linux-gnu', 'xopc-desktop-driver', ''],
    ['linux', 'arm64', 'aarch64-unknown-linux-gnu', 'xopc-desktop-driver', ''],
  ])('stages target-specific Rust binary for %s-%s', (platform, arch, rustTarget, binName, expectedSlice) => {
    expect(computerDriverRustTarget(platform, arch)).toBe(rustTarget);
    const { root, pack } = fixture();
    const source = join(root, 'native/xopc-desktop-driver/target', rustTarget, 'release', binName);
    mkdirSync(join(source, '..'), { recursive: true });
    writeFileSync(source, `driver:${rustTarget}`);
    if (platform !== 'win32') chmodSync(source, 0o755);

    const verifyMacArch = () => ({ status: 0, stdout: `${expectedSlice}\n` });
    stageComputerDriver(root, pack, { platform, arch }, verifyMacArch);

    const staged = join(pack, '_pack-resources/computer-driver', binName);
    expect(readFileSync(staged, 'utf8')).toBe(`driver:${rustTarget}`);
    if (platform !== 'win32') accessSync(staged, constants.X_OK);
  });

  it('rejects a macOS driver with mismatched Mach-O architecture', () => {
    if (process.platform !== 'darwin') return;
    const { root, pack } = fixture();
    const source = join(root, 'native/xopc-desktop-driver/target/x86_64-apple-darwin/release/xopc-desktop-driver');
    mkdirSync(join(source, '..'), { recursive: true });
    writeFileSync(source, 'wrong-slice');
    expect(() =>
      stageComputerDriver(root, pack, { platform: 'darwin', arch: 'x64' }, () => ({ status: 0, stdout: 'arm64\n' })),
    ).toThrow('slice mismatch');
  });

  it.each([
    ['darwin', 'arm64'],
    ['win32', 'x64'],
    ['win32', 'arm64'],
    ['linux', 'x64'],
  ])('fails packaging when %s-%s xopc-desktop-driver is missing', (platform, arch) => {
    const { root, pack } = fixture();
    expect(() => stageComputerDriver(root, pack, { platform, arch })).toThrow('computer:driver:build');
    expect(existsSync(join(pack, '_pack-resources/computer-driver/xopc-desktop-driver'))).toBe(false);
    expect(existsSync(join(pack, '_pack-resources/computer-driver/xopc-desktop-driver.exe'))).toBe(false);
  });

  it('copies the self-owned Rust driver outside app.asar into the runtime bin directory', () => {
    const config = load(readFileSync(new URL('../electron-builder.pack.yml', import.meta.url), 'utf8')) as {
      extraResources: Array<{ from: string; to: string; filter: string[] }>;
    };
    expect(config.extraResources.find(resource => resource.from === '_pack-resources/computer-driver'))
      .toEqual({ from: '_pack-resources/computer-driver', to: 'bin', filter: ['xopc-desktop-driver', 'xopc-desktop-driver.exe'] });
  });
});
