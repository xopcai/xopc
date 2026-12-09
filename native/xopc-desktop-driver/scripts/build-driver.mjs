#!/usr/bin/env node
/**
 * Cross-platform builder for native/xopc-desktop-driver (macOS arm64/x64, Windows x64/arm64, Linux x64/arm64).
 * Builds the single self-owned Rust binary with zero .NET/Python/Cua runtime dependencies.
 *
 * Flags / env:
 *   --debug                 Build debug profile instead of release
 *   --target <triple>       Build a specific Rust target triple
 *   --targets <t1,t2,...>   Build multiple Rust target triples sequentially
 *   --no-stage              Skip copying the host binary to dist/electron/native/
 *   XOPC_DESKTOP_DRIVER_TARGETS  Comma-separated Rust target triples (e.g. x86_64-apple-darwin,aarch64-apple-darwin)
 */
import { execFileSync } from 'node:child_process';
import { copyFileSync, chmodSync, mkdirSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const driverRoot = resolve(__dirname, '..');
const repoRoot = resolve(driverRoot, '..', '..');

const argv = process.argv.slice(2);
const argSet = new Set(argv);
const profile = argSet.has('--debug') ? 'debug' : 'release';
const noStage = argSet.has('--no-stage');

function readFlag(name) {
  const idx = argv.indexOf(name);
  return idx >= 0 && idx + 1 < argv.length ? argv[idx + 1] : undefined;
}

function hostRustTarget() {
  if (process.platform === 'darwin') {
    return process.arch === 'arm64' ? 'aarch64-apple-darwin' : 'x86_64-apple-darwin';
  }
  if (process.platform === 'win32') {
    return process.arch === 'arm64' ? 'aarch64-pc-windows-msvc' : 'x86_64-pc-windows-msvc';
  }
  if (process.platform === 'linux') {
    return process.arch === 'arm64' ? 'aarch64-unknown-linux-gnu' : 'x86_64-unknown-linux-gnu';
  }
  return undefined;
}

const singleTarget = readFlag('--target');
const multiTargetsRaw = readFlag('--targets') ?? process.env.XOPC_DESKTOP_DRIVER_TARGETS;
// The Electron packer prefers the target-specific build over the implicit host output.
const hostTriple = hostRustTarget();
const targets = singleTarget
  ? [singleTarget.trim()]
  : multiTargetsRaw
    ? multiTargetsRaw.split(',').map((t) => t.trim()).filter(Boolean)
    : [hostTriple];

let hostBuiltPath;
let hostIsWin = process.platform === 'win32';

for (const target of targets) {
  const cargoArgs = ['build', '--bin', 'xopc-desktop-driver'];
  if (profile === 'release') cargoArgs.push('--release');
  if (target) cargoArgs.push('--target', target);

  console.log(`[xopc-desktop-driver] Running: cargo ${cargoArgs.join(' ')}`);
  execFileSync('cargo', cargoArgs, { cwd: driverRoot, stdio: 'inherit' });

  const isWin = target ? target.includes('windows') : process.platform === 'win32';
  const binName = isWin ? 'xopc-desktop-driver.exe' : 'xopc-desktop-driver';
  const builtPath = target
    ? join(driverRoot, 'target', target, profile, binName)
    : join(driverRoot, 'target', profile, binName);
  const sizeMb = (statSync(builtPath).size / (1024 * 1024)).toFixed(2);
  console.log(`[xopc-desktop-driver] Built ${builtPath} (${sizeMb} MiB)`);

  if (!target || target === hostTriple) {
    hostBuiltPath = builtPath;
    hostIsWin = isWin;
  }
}

if (hostBuiltPath) {
  const binName = hostIsWin ? 'xopc-desktop-driver.exe' : 'xopc-desktop-driver';
  const defaultProfileDir = join(driverRoot, 'target', profile);
  const defaultProfilePath = join(defaultProfileDir, binName);
  if (hostBuiltPath !== defaultProfilePath) {
    mkdirSync(defaultProfileDir, { recursive: true });
    copyFileSync(hostBuiltPath, defaultProfilePath);
    if (!hostIsWin) chmodSync(defaultProfilePath, 0o755);
  }
  if (!noStage) {
    const stageDir = join(repoRoot, 'dist', 'electron', 'native');
    mkdirSync(stageDir, { recursive: true });
    const stagedPath = join(stageDir, binName);
    copyFileSync(hostBuiltPath, stagedPath);
    if (!hostIsWin) chmodSync(stagedPath, 0o755);
    console.log(`[xopc-desktop-driver] Staged host binary at ${stagedPath}`);
  }
}
