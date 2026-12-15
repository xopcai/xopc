/** Stage the minimal Electron app directory consumed by electron-builder. */
import { spawnSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  ELECTRON_PACKAGED_OVERRIDES,
  buildMinimalElectronPackageJson,
} from './electron-runtime-externals.mjs';
import { prepareNodePtyPackage, resolveNodePtyPackage } from './prepare-node-pty.mjs';
import { pruneElectronPdfjsRuntime } from './prune-electron-pdfjs-runtime.mjs';
import { createDesktopInventory } from './electron-dependency-inventory.mjs';
import { verifyStagedDesktopPackage } from './electron-package-layout.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const packDir = mkdtempSync(join(tmpdir(), 'xopc-electron-pack-'));

const APP_COPY_PATHS = [
  { from: 'out/main', to: 'out/main' },
  { from: 'out/preload', to: 'out/preload' },
  { from: 'out/server', to: 'out/server' },
  { from: 'dist/electron/extensions', to: 'dist/electron/extensions' },
  { from: 'dist/gateway/static/root', to: 'dist/gateway/static/root' },
  { from: 'skills', to: 'skills' },
];

const PACK_RESOURCE_COPIES = [
  { from: 'electron/resources/entitlements.mac.plist', to: '_pack-resources/entitlements.mac.plist' },
  { from: 'scripts/electron-before-build.cjs', to: '_pack-resources/electron-before-build.cjs' },
  { from: 'electron/resources', to: '_pack-resources/build-resources' },
  { from: 'node_modules/playwright-core', to: '_pack-resources/playwright-core' },
  { from: 'dist/browser-ext', to: '_pack-resources/browser-ext' },
];

function copyRequired(repoRoot, from, to) {
  const src = join(repoRoot, from);
  if (!existsSync(src)) {
    throw new Error(`[prepare-electron-pack-dir] Missing ${src}. Build prerequisites not met.`);
  }
  const dest = join(packDir, to);
  mkdirSync(dirname(dest), { recursive: true });
  cpSync(src, dest, { recursive: true, dereference: true });
}

function installRuntimeDeps(packDirPath, target) {
  const workspaceConfig = [
    'overrides:',
    ...Object.entries(ELECTRON_PACKAGED_OVERRIDES).map(
      ([name, version]) => `  ${JSON.stringify(name)}: ${JSON.stringify(version)}`,
    ),
    '',
  ].join('\n');
  writeFileSync(join(packDirPath, 'pnpm-workspace.yaml'), workspaceConfig);
  const r = spawnSync(
    'pnpm',
    [
      'install',
      '--ignore-workspace',
      '--prod',
      '--node-linker=hoisted',
      '--no-frozen-lockfile',
      '--ignore-scripts',
      '--prefer-offline',
      `--cpu=${target.arch}`,
      `--os=${target.platform}`,
    ],
    { cwd: packDirPath, stdio: 'inherit', shell: process.platform === 'win32' },
  );
  if ((r.status ?? 1) !== 0) {
    throw new Error(`[prepare-electron-pack-dir] pnpm install failed in ${packDirPath}`);
  }
  rmSync(join(packDirPath, 'pnpm-workspace.yaml'));
}

function stageNodePtyRuntime(repoRoot, packDirPath, target) {
  const destination = join(packDirPath, 'node_modules', 'node-pty');
  if (target.platform === process.platform && target.arch === process.arch) {
    rmSync(destination, { recursive: true, force: true });
    cpSync(resolveNodePtyPackage(repoRoot), destination, { recursive: true, dereference: true });
  }
  prepareNodePtyPackage(destination, target);
}

function stageRipgrepBinary(packDirPath, target) {
  const { platform, arch } = target;
  const rgName = platform === 'win32' ? 'rg.exe' : 'rg';
  const platformPkg = `@vscode/ripgrep-${platform}-${arch}`;
  const rgPath = join(packDirPath, 'node_modules', '@vscode', `ripgrep-${platform}-${arch}`, 'bin', rgName);
  if (!existsSync(rgPath)) {
    throw new Error(`[prepare-electron-pack-dir] Missing ripgrep binary for ${platformPkg}`);
  }
  const destDir = join(packDirPath, '_pack-resources/rg');
  mkdirSync(destDir, { recursive: true });
  cpSync(rgPath, join(destDir, rgName));
}

function stageVoiceHotkeyHelper(repoRoot, packDirPath, target) {
  const destDir = join(packDirPath, '_pack-resources', 'voice-hotkey');
  mkdirSync(destDir, { recursive: true });
  if (target.platform !== 'darwin' && target.platform !== 'win32') return;
  const name = target.platform === 'win32' ? 'voice-hotkey-helper.exe' : 'voice-hotkey-helper';
  const source = join(repoRoot, 'dist', 'electron', 'native', name);
  if (!existsSync(source)) {
    throw new Error(`[prepare-electron-pack-dir] Missing native voice hotkey helper: ${source}`);
  }
  cpSync(source, join(destDir, name));
}

function stageSleepHelper(repoRoot, packDirPath, target) {
  const destDir = join(packDirPath, '_pack-resources', 'sleep-helper');
  mkdirSync(destDir, { recursive: true });
  if (target.platform !== 'darwin' && target.platform !== 'win32') return;
  const name = target.platform === 'win32' ? 'xopc-sleep-helper.exe' : 'xopc-sleep-helper';
  const source = join(repoRoot, 'dist', 'electron', 'native', name);
  if (!existsSync(source)) {
    throw new Error(`[prepare-electron-pack-dir] Missing native sleep helper: ${source}`);
  }
  const dest = join(destDir, name);
  cpSync(source, dest);
  if (target.platform !== 'win32') {
    chmodSync(dest, 0o755);
  }
}

export function stageP2pLinkDaemon(repoRoot, packDirPath, target, verifyMacArch = spawnSync) {
  const destDir = join(packDirPath, '_pack-resources', 'p2p-link');
  mkdirSync(destDir, { recursive: true });
  const rustTarget = computerDriverRustTarget(target.platform, target.arch);
  const name = target.platform === 'win32' ? 'xopc-link-daemon.exe' : 'xopc-link-daemon';
  const explicit = process.env.XOPC_LINK_DAEMON_BIN?.trim();
  const matchesHost = target.platform === process.platform && target.arch === process.arch;
  const candidates = [
    ...(explicit ? [explicit] : []),
    join(repoRoot, 'native', 'xopc-link', 'target', rustTarget, 'release', name),
    ...(matchesHost
      ? [
          join(repoRoot, 'native', 'xopc-link', 'target', 'release', name),
          join(repoRoot, 'dist', 'electron', 'native', name),
          join(repoRoot, 'electron', 'resources', 'bin', name),
        ]
      : []),
  ];
  const source = candidates.find((candidate) => existsSync(candidate));
  if (!source) {
    if (process.env.XOPC_LINK_ALLOW_MISSING === '1') {
      console.warn(`[prepare-electron-pack-dir] xopc-link-daemon not found for ${target.platform}-${target.arch}; skipping P2P sidecar staging (XOPC_LINK_ALLOW_MISSING=1)`);
      return false;
    }
    throw new Error(
      `[prepare-electron-pack-dir] Missing ${name} for ${target.platform}-${target.arch} (${rustTarget}). Run pnpm run p2p:daemon:build -- --target ${rustTarget} before packaging.`,
    );
  }
  const dest = join(destDir, name);
  cpSync(source, dest);
  if (target.platform !== 'win32') {
    chmodSync(dest, 0o755);
  }
  if (target.platform === 'darwin' && process.platform === 'darwin') {
    const expectedSlice = target.arch === 'x64' ? 'x86_64' : target.arch;
    const probe = verifyMacArch('lipo', ['-archs', dest], { encoding: 'utf8' });
    if ((probe.status ?? 1) === 0) {
      const slices = String(probe.stdout ?? '').trim().split(/\s+/).filter(Boolean);
      if (!slices.includes(expectedSlice)) {
        throw new Error(
          `[prepare-electron-pack-dir] ${name} slice mismatch for ${target.arch}: expected ${expectedSlice}, got ${slices.join(' ') || 'unknown'}`,
        );
      }
    }
  }
  return true;
}

export function computerDriverRustTarget(platform, arch) {
  if (platform === 'darwin') {
    if (arch === 'arm64') return 'aarch64-apple-darwin';
    if (arch === 'x64') return 'x86_64-apple-darwin';
  }
  if (platform === 'win32') {
    if (arch === 'x64') return 'x86_64-pc-windows-msvc';
    if (arch === 'arm64') return 'aarch64-pc-windows-msvc';
  }
  if (platform === 'linux') {
    if (arch === 'x64') return 'x86_64-unknown-linux-gnu';
    if (arch === 'arm64') return 'aarch64-unknown-linux-gnu';
  }
  throw new Error(`[prepare-electron-pack-dir] Unsupported Computer Use target: ${platform}-${arch}`);
}

export function stageComputerDriver(repoRoot, packDirPath, target, verifyMacArch = spawnSync) {
  const computerDriverDir = join(packDirPath, '_pack-resources', 'computer-driver');
  mkdirSync(computerDriverDir, { recursive: true });
  const rustTarget = computerDriverRustTarget(target.platform, target.arch);
  const binName = target.platform === 'win32' ? 'xopc-desktop-driver.exe' : 'xopc-desktop-driver';
  const explicit = process.env.XOPC_DESKTOP_DRIVER_BIN?.trim();
  const matchesHost = target.platform === process.platform && target.arch === process.arch;
  const candidates = [
    ...(explicit ? [explicit] : []),
    join(repoRoot, 'native', 'xopc-desktop-driver', 'target', rustTarget, 'release', binName),
    ...(matchesHost
      ? [
          join(repoRoot, 'native', 'xopc-desktop-driver', 'target', 'release', binName),
          join(repoRoot, 'dist', 'electron', 'native', binName),
        ]
      : []),
  ];
  const source = candidates.find((candidate) => existsSync(candidate));
  if (!source) {
    throw new Error(
      `[prepare-electron-pack-dir] Missing ${binName} for ${target.platform}-${target.arch} (${rustTarget}). Run pnpm run computer:driver:build -- --target ${rustTarget} before packaging.`,
    );
  }
  const dest = join(computerDriverDir, binName);
  cpSync(source, dest);
  if (target.platform !== 'win32') {
    chmodSync(dest, 0o755);
  }
  if (target.platform === 'darwin' && process.platform === 'darwin') {
    const expectedSlice = target.arch === 'x64' ? 'x86_64' : target.arch;
    const probe = verifyMacArch('lipo', ['-archs', dest], { encoding: 'utf8' });
    if ((probe.status ?? 1) === 0) {
      const slices = String(probe.stdout ?? '').trim().split(/\s+/).filter(Boolean);
      if (!slices.includes(expectedSlice)) {
        throw new Error(
          `[prepare-electron-pack-dir] ${binName} slice mismatch for ${target.arch}: expected ${expectedSlice}, got ${slices.join(' ') || 'unknown'}`,
        );
      }
    }
  }
}

export function prepareElectronPackDir(
  repoRoot = root,
  target = { platform: process.platform, arch: process.arch },
) {
  rmSync(packDir, { recursive: true, force: true });
  mkdirSync(packDir, { recursive: true });

  for (const { from, to } of APP_COPY_PATHS) copyRequired(repoRoot, from, to);
  for (const { from, to } of PACK_RESOURCE_COPIES) copyRequired(repoRoot, from, to);
  verifyStagedDesktopPackage(packDir, repoRoot);

  const rootPkg = JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8'));
  const minimalPkg = buildMinimalElectronPackageJson(rootPkg, repoRoot);
  const ripgrepVersion = rootPkg.dependencies?.['@vscode/ripgrep'];
  if (typeof ripgrepVersion !== 'string') {
    throw new Error('[prepare-electron-pack-dir] Missing @vscode/ripgrep dependency');
  }
  const ripgrepPlatformPackage = `@vscode/ripgrep-${target.platform}-${target.arch}`;
  minimalPkg.dependencies[ripgrepPlatformPackage] = ripgrepVersion;
  writeFileSync(join(packDir, 'package.json'), `${JSON.stringify(minimalPkg, null, 2)}\n`);

  installRuntimeDeps(packDir, target);
  pruneElectronPdfjsRuntime(packDir);
  // The packaged workbook engine loads Univer through CommonJS. The renderer already bundles its own modules.
  const univerRoot = join(packDir, 'node_modules', '@univerjs');
  for (const name of readdirSync(univerRoot)) {
    const lib = join(univerRoot, name, 'lib');
    if (!existsSync(join(lib, 'cjs'))) continue;
    for (const format of ['es', 'umd']) rmSync(join(lib, format), { recursive: true, force: true });
  }
  stageNodePtyRuntime(repoRoot, packDir, target);
  stageRipgrepBinary(packDir, target);
  stageVoiceHotkeyHelper(repoRoot, packDir, target);
  stageSleepHelper(repoRoot, packDir, target);
  stageP2pLinkDaemon(repoRoot, packDir, target);
  stageComputerDriver(repoRoot, packDir, target);
  rmSync(join(packDir, 'node_modules', '@vscode', `ripgrep-${target.platform}-${target.arch}`), {
    recursive: true,
    force: true,
  });
  delete minimalPkg.dependencies[ripgrepPlatformPackage];
  writeFileSync(join(packDir, 'package.json'), `${JSON.stringify(minimalPkg, null, 2)}\n`);

  writeFileSync(join(packDir, '_pack-resources/build-resources/desktop-privacy.utf16.txt'), '\ufeff' + readFileSync(join(repoRoot, 'electron/resources/desktop-privacy.txt'), 'utf8'), 'utf16le');
  createDesktopInventory(packDir, repoRoot, target);
  console.log(`[prepare-electron-pack-dir] Staged ${packDir}`);
  return packDir;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  prepareElectronPackDir();
}
