import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';
import yaml from 'js-yaml';

import { stageP2pLinkDaemon } from '../prepare-electron-pack-dir.mjs';

describe('xopc-link-daemon desktop packaging', () => {
  const temps: string[] = [];
  const makeTemp = () => {
    const dir = mkdtempSync(join(tmpdir(), 'xopc-p2p-daemon-pack-'));
    temps.push(dir);
    return dir;
  };

  afterEach(() => {
    for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  it.each([
    ['darwin', 'arm64', 'aarch64-apple-darwin', 'xopc-link-daemon', 'arm64'],
    ['darwin', 'x64', 'x86_64-apple-darwin', 'xopc-link-daemon', 'x86_64'],
    ['win32', 'x64', 'x86_64-pc-windows-msvc', 'xopc-link-daemon.exe', ''],
    ['win32', 'arm64', 'aarch64-pc-windows-msvc', 'xopc-link-daemon.exe', ''],
    ['linux', 'x64', 'x86_64-unknown-linux-gnu', 'xopc-link-daemon', ''],
    ['linux', 'arm64', 'aarch64-unknown-linux-gnu', 'xopc-link-daemon', ''],
  ])('stages %s-%s xopc-link-daemon from %s', (platform, arch, rustTarget, binName, lipoSlice) => {
    const root = makeTemp();
    const pack = makeTemp();
    const source = join(root, 'native/xopc-link/target', rustTarget, 'release', binName);
    mkdirSync(join(root, 'native/xopc-link/target', rustTarget, 'release'), { recursive: true });
    writeFileSync(source, `fake-${rustTarget}`);

    const verify = () => ({ status: 0, stdout: `${lipoSlice}\n` });
    expect(stageP2pLinkDaemon(root, pack, { platform, arch }, verify)).toBe(true);
    expect(readFileSync(join(pack, '_pack-resources/p2p-link', binName), 'utf8')).toBe(`fake-${rustTarget}`);
  });

  it('rejects macOS xopc-link-daemon slice mismatch', () => {
    if (process.platform !== 'darwin') return;
    const root = makeTemp();
    const pack = makeTemp();
    const source = join(root, 'native/xopc-link/target/x86_64-apple-darwin/release/xopc-link-daemon');
    mkdirSync(join(root, 'native/xopc-link/target/x86_64-apple-darwin/release'), { recursive: true });
    writeFileSync(source, 'fake-arm64');

    expect(() =>
      stageP2pLinkDaemon(root, pack, { platform: 'darwin', arch: 'x64' }, () => ({
        status: 0,
        stdout: 'arm64\n',
      })),
    ).toThrow('slice mismatch');
  });

  it('fails packaging when xopc-link-daemon is missing for target', () => {
    const root = makeTemp();
    const pack = makeTemp();
    expect(() => stageP2pLinkDaemon(root, pack, { platform: 'darwin', arch: 'arm64' })).toThrow('p2p:daemon:build');
    expect(existsSync(join(pack, '_pack-resources/p2p-link/xopc-link-daemon'))).toBe(false);
  });

  it('includes _pack-resources/p2p-link -> bin in electron-builder.pack.yml', () => {
    const config = yaml.load(
      readFileSync(join(process.cwd(), 'scripts/electron-builder.pack.yml'), 'utf8'),
    ) as { extraResources?: unknown[] };
    expect(config.extraResources).toContainEqual({
      from: '_pack-resources/p2p-link',
      to: 'bin',
      filter: ['xopc-link-daemon', 'xopc-link-daemon.exe'],
    });
  });
});
