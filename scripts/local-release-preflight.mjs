#!/usr/bin/env node
/**
 * Local pre-release preflight runner optimized for multi-core developer machines
 * (e.g. Apple Silicon Macs). Catches lint, architecture, type, streaming-contract,
 * Swift style, and version-manifest regressions locally before consuming scarce
 * GitHub Actions macOS runner capacity.
 */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));

function commandExists(cmd) {
  const res = spawnSync('which', [cmd], { stdio: 'ignore' });
  return res.status === 0;
}

export function checkReleaseManifests(repoRoot = root) {
  const read = (rel) => readFileSync(resolve(repoRoot, rel), 'utf8');
  const rootPkg = JSON.parse(read('package.json'));
  const webPkg = JSON.parse(read('web/package.json'));
  const harmony = JSON.parse(read('apps/mobile-harmony/AppScope/app.json5')).app;
  const androidGradle = read('apps/mobile-android/app/build.gradle.kts');
  const androidVersionName = /versionName\s*=\s*"([^"]+)"/.exec(androidGradle)?.[1] ?? '';
  const androidVersionCode = /versionCode\s*=\s*(\d+)/.exec(androidGradle)?.[1] ?? '';

  const iosProjectYml = read('apps/mobile-ios/project.yml');
  const iosYmlVersions = [...iosProjectYml.matchAll(/^\s+MARKETING_VERSION:\s*(\d+\.\d+\.\d+)\s*$/gm)].map((m) => m[1]);
  const iosPbxproj = read('apps/mobile-ios/XopcMobile.xcodeproj/project.pbxproj');
  const iosPbxVersions = [...iosPbxproj.matchAll(/^\t+MARKETING_VERSION = (\d+\.\d+\.\d+);$/gm)].map((m) => m[1]);

  const errors = [];
  if (rootPkg.version !== webPkg.version) {
    errors.push(`package.json (${rootPkg.version}) != web/package.json (${webPkg.version})`);
  }
  if (iosYmlVersions.length !== 2 || new Set(iosYmlVersions).size !== 1) {
    errors.push(`apps/mobile-ios/project.yml expected 2 matching MARKETING_VERSION entries, got ${JSON.stringify(iosYmlVersions)}`);
  }
  if (iosPbxVersions.length === 0 || new Set([...iosYmlVersions, ...iosPbxVersions]).size !== 1) {
    errors.push(`iOS MARKETING_VERSION mismatch between project.yml (${[...new Set(iosYmlVersions)].join(',')}) and project.pbxproj (${[...new Set(iosPbxVersions)].join(',')}). Run pnpm run mobile:ios:generate.`);
  }
  if (!/^\d+\.\d+\.\d+$/.test(androidVersionName) || !/^[1-9]\d*$/.test(androidVersionCode)) {
    errors.push(`Invalid Android versionName/versionCode: ${androidVersionName} (${androidVersionCode})`);
  }
  if (!/^\d+\.\d+\.\d+$/.test(harmony?.versionName ?? '') || !Number.isInteger(harmony?.versionCode)) {
    errors.push(`Invalid HarmonyOS versionName/versionCode: ${harmony?.versionName} (${harmony?.versionCode})`);
  }

  return {
    ok: errors.length === 0,
    errors,
    versions: {
      npm: rootPkg.version,
      web: webPkg.version,
      ios: iosYmlVersions[0] ?? 'unknown',
      android: `${androidVersionName} (${androidVersionCode})`,
      harmony: `${harmony?.versionName ?? 'unknown'} (${harmony?.versionCode ?? 'unknown'})`,
    },
  };
}

function runCheck(check) {
  return new Promise((resolvePromise) => {
    const start = Date.now();
    const child = spawn(check.cmd, check.args, {
      cwd: check.cwd ?? root,
      env: { ...process.env, XOPC_LOG_LEVEL: 'fatal', ...(check.env ?? {}) },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let output = '';
    child.stdout.on('data', (chunk) => { output += chunk; });
    child.stderr.on('data', (chunk) => { output += chunk; });
    child.on('error', (error) => {
      resolvePromise({
        name: check.name,
        ok: false,
        durationMs: Date.now() - start,
        output: `${output}\n${error.message}`.trim(),
      });
    });
    child.on('close', (code) => {
      resolvePromise({
        name: check.name,
        ok: code === 0,
        durationMs: Date.now() - start,
        output: output.trim(),
      });
    });
  });
}

async function runPool(checks, concurrency) {
  const results = new Array(checks.length);
  let cursor = 0;
  async function worker() {
    while (cursor < checks.length) {
      const index = cursor++;
      results[index] = await runCheck(checks[index]);
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, checks.length) }, worker));
  return results;
}

async function main() {
  const rawArgs = process.argv.slice(2);
  const args = rawArgs[0] === '--' ? rawArgs.slice(1) : rawArgs;
  const { values } = parseArgs({
    args,
    allowNegative: true,
    options: {
      quick: { type: 'boolean', default: false },
      'harmony-native': { type: 'boolean' },
      json: { type: 'boolean', default: false },
      concurrency: { type: 'string' },
    },
  });

  const startedAt = Date.now();
  const manifest = checkReleaseManifests(root);

  const checks = [
    { name: 'lint', cmd: 'pnpm', args: ['run', 'lint'] },
    { name: 'depcheck', cmd: 'pnpm', args: ['run', 'depcheck'] },
    { name: 'react-doctor', cmd: 'pnpm', args: ['-C', 'web', 'run', 'react-doctor'] },
    { name: 'mobile:test:stream', cmd: 'pnpm', args: ['run', 'mobile:test:stream'] },
    { name: 'startup:imports', cmd: 'pnpm', args: ['run', 'test:startup:imports'] },
  ];
  if (!values.quick) {
    checks.push({ name: 'typecheck', cmd: 'pnpm', args: ['run', 'typecheck'] });
  }
  const iosDir = resolve(root, 'apps/mobile-ios');
  if (commandExists('swiftformat')) {
    checks.push({
      name: 'ios:swiftformat',
      cmd: 'swiftformat',
      args: ['XopcMobile', 'XopcMobileTests', 'XopcMobileUITests', '--lint'],
      cwd: iosDir,
    });
  }
  if (commandExists('swiftlint')) {
    checks.push({
      name: 'ios:swiftlint',
      cmd: 'swiftlint',
      args: ['lint', '--strict', '--config', '.swiftlint.yml'],
      cwd: iosDir,
    });
  }
  const harmonyDir = resolve(root, 'apps/mobile-harmony');
  const hvigor = process.env.HARMONY_TOOLS_DIR ? resolve(process.env.HARMONY_TOOLS_DIR, 'bin/hvigorw') : 'hvigorw';
  const harmonyAvailable = commandExists(hvigor) && existsSync(resolve(harmonyDir, 'oh_modules'));
  if (values['harmony-native'] ?? harmonyAvailable) {
    checks.push({
      name: 'harmony:assemble-hap',
      cmd: hvigor,
      args: ['assembleHap', '--mode', 'module', '-p', 'module=entry@default', '-p', 'product=default',
        '-p', 'buildMode=debug', '--no-daemon'],
      cwd: harmonyDir,
    });
  }

  const defaultConcurrency = Math.max(2, Math.min(6, Math.floor(availableParallelism() / 2)));
  const concurrency = values.concurrency ? Math.max(1, Number(values.concurrency)) : defaultConcurrency;

  if (!values.json) {
    console.log(`Running ${checks.length} local pre-release checks (concurrency=${concurrency}, cores=${availableParallelism()})...`);
    console.log('Manifests:', manifest.versions);
    if (!manifest.ok) {
      for (const err of manifest.errors) console.error(`  ✗ manifest: ${err}`);
    }
  }

  const results = await runPool(checks, concurrency);
  const allOk = manifest.ok && results.every((r) => r.ok);
  const totalMs = Date.now() - startedAt;

  if (values.json) {
    console.log(JSON.stringify({ ok: allOk, totalMs, manifest, results }, null, 2));
  } else {
    for (const r of results) {
      const sec = (r.durationMs / 1000).toFixed(1);
      console.log(`  ${r.ok ? '✓' : '✗'} ${r.name} (${sec}s)`);
      if (!r.ok && r.output) {
        const lines = r.output.split('\n').slice(-40).join('\n');
        console.error(lines);
      }
    }
    console.log(`\nLocal release preflight ${allOk ? 'PASSED' : 'FAILED'} in ${(totalMs / 1000).toFixed(1)}s.`);
  }

  if (!allOk) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
