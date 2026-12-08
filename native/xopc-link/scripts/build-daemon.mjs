#!/usr/bin/env node
/**
 * Cross-platform builder for native/xopc-link (`xopc-link-daemon` desktop sidecar).
 * Mirrors native/xopc-desktop-driver/scripts/build-driver.mjs so dev, local packaging,
 * and multi-arch Electron CI always build and stage the exact matching architecture.
 *
 * Flags / env:
 *   --debug                 Build debug profile instead of release
 *   --target <triple>       Build a specific Rust target triple
 *   --targets <t1,t2,...>   Build multiple Rust target triples sequentially
 *   --no-stage              Skip copying the host binary to dist/electron/native/
 *   XOPC_LINK_DAEMON_TARGETS  Comma-separated Rust target triples (e.g. x86_64-apple-darwin,aarch64-apple-darwin)
 */
import { execFileSync } from 'node:child_process';
import { copyFileSync, chmodSync, mkdirSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const linkRoot = resolve(__dirname, '..');
const repoRoot = resolve(linkRoot, '..', '..');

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
const multiTargetsRaw = readFlag('--targets') ?? process.env.XOPC_LINK_DAEMON_TARGETS;
const targets = singleTarget
  ? [singleTarget.trim()]
  : multiTargetsRaw
    ? multiTargetsRaw.split(',').map((t) => t.trim()).filter(Boolean)
    : [undefined];

const hostTriple = hostRustTarget();
let hostBuiltPath;
let hostIsWin = process.platform === 'win32';

for (const target of targets) {
  const cargoArgs = ['build', '--locked', '--bin', 'xopc-link-daemon'];
  if (profile === 'release') cargoArgs.push('--release');
  if (target) cargoArgs.push('--target', target);

  console.log(`[xopc-link-daemon] Running: cargo ${cargoArgs.join(' ')}`);
  execFileSync('cargo', cargoArgs, { cwd: linkRoot, stdio: 'inherit' });

  const isWin = target ? target.includes('windows') : process.platform === 'win32';
  const binName = isWin ? 'xopc-link-daemon.exe' : 'xopc-link-daemon';
  const builtPath = target
    ? join(linkRoot, 'target', target, profile, binName)
    : join(linkRoot, 'target', profile, binName);
  const sizeMb = (statSync(builtPath).size / (1024 * 1024)).toFixed(2);
  console.log(`[xopc-link-daemon] Built ${builtPath} (${sizeMb} MiB)`);

  if (!target || target === hostTriple) {
    hostBuiltPath = builtPath;
    hostIsWin = isWin;
  }
}

if (!noStage && hostBuiltPath) {
  const binName = hostIsWin ? 'xopc-link-daemon.exe' : 'xopc-link-daemon';
  const stageDir = join(repoRoot, 'dist', 'electron', 'native');
  mkdirSync(stageDir, { recursive: true });
  const stagedPath = join(stageDir, binName);
  copyFileSync(hostBuiltPath, stagedPath);
  if (!hostIsWin) chmodSync(stagedPath, 0o755);
  console.log(`[xopc-link-daemon] Staged host binary at ${stagedPath}`);
}
