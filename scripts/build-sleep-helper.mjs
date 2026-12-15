#!/usr/bin/env node
import { mkdirSync, rmSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = join(fileURLToPath(new URL('..', import.meta.url)));
const outputDir = join(root, 'dist/electron/native');
mkdirSync(outputDir, { recursive: true });

function run(command, args) {
  const result = spawnSync(command, args, { cwd: root, stdio: 'inherit' });
  if ((result.status ?? 1) !== 0) {
    throw new Error(`[build-sleep-helper] ${command} failed with exit code ${result.status ?? 1}`);
  }
}

if (process.platform === 'darwin') {
  const output = join(outputDir, 'xopc-sleep-helper');
  rmSync(output, { force: true });
  const slices = [];
  for (const arch of ['x86_64', 'arm64']) {
    const slice = `${output}-${arch}`;
    slices.push(slice);
    run('swiftc', [
      '-target', `${arch}-apple-macosx11.0`,
      join(root, 'electron/native/sleep-helper-macos.swift'),
      '-framework', 'Foundation',
      '-framework', 'IOKit',
      '-O',
      '-o', slice,
    ]);
  }
  run('lipo', ['-create', ...slices, '-output', output]);
  for (const slice of slices) rmSync(slice, { force: true });
  console.log(`[build-sleep-helper] Built ${output}`);
} else if (process.platform === 'win32') {
  const output = join(outputDir, 'xopc-sleep-helper.exe');
  rmSync(output, { force: true });
  run('powershell.exe', [
    '-NoProfile',
    '-NonInteractive',
    '-ExecutionPolicy', 'Bypass',
    '-File', join(root, 'scripts/build-sleep-helper.ps1'),
    '-Source', join(root, 'electron/native/sleep-helper-windows.cs'),
    '-Output', output,
    '-Version', JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version,
  ]);
  console.log(`[build-sleep-helper] Built ${output}`);
} else {
  console.log('[build-sleep-helper] No native sleep helper on this platform');
}
