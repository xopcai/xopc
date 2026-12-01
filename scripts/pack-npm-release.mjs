import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const piName = '@earendil-works/pi-coding-agent';
const root = dirname(dirname(fileURLToPath(import.meta.url)));
const readManifest = directory => JSON.parse(readFileSync(join(directory, 'package.json'), 'utf8'));
const writeManifest = (directory, manifest) => writeFileSync(join(directory, 'package.json'), `${JSON.stringify(manifest, null, 2)}\n`);

function runPackageManager(name, args, cwd) {
  if (process.platform !== 'win32') {
    return execFileSync(name, args, { cwd, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024, timeout: 120_000 });
  }
  const entry = name === 'pnpm' ? process.env.npm_execpath : join(dirname(process.execPath), 'node_modules/npm/bin/npm-cli.js');
  assert.ok(entry, `Missing ${name} CLI entry point; run this command through pnpm`);
  return execFileSync(process.execPath, [entry, ...args], { cwd, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024, timeout: 120_000 });
}

function resolveDependency(source, name) {
  const requireFromSource = createRequire(join(source, 'package.json'));
  try {
    return dirname(requireFromSource.resolve(`${name}/package.json`));
  } catch (error) {
    if (error.code !== 'ERR_PACKAGE_PATH_NOT_EXPORTED') throw error;
    let directory = dirname(requireFromSource.resolve(name));
    for (;;) {
      try {
        if (readManifest(directory).name === name) return directory;
      } catch (manifestError) {
        if (manifestError.code !== 'ENOENT') throw manifestError;
      }
      const parent = dirname(directory);
      if (parent === directory) throw new Error(`Cannot find installed package ${name}`);
      directory = parent;
    }
  }
}

// Copy the lockfile-selected dependencies needed by the bundled coding agent.
// Shared Pi APIs continue to resolve to the pinned packages in the outer manifest.
function stageDependency(source, destination, shared, ancestors = new Set()) {
  assert.ok(!ancestors.has(source), `Circular bundled dependency: ${source}`);
  const manifest = readManifest(source);
  assert.ok(
    !manifest.os && !manifest.cpu && !manifest.optionalDependencies && !manifest.peerDependencies &&
      !['preinstall', 'install', 'postinstall'].some(name => manifest.scripts?.[name]),
    `Cannot bundle platform-specific installation requirements for ${manifest.name}`,
  );
  cpSync(source, destination, { recursive: true, filter: path => path !== join(source, 'node_modules') });
  for (const [name, specifier] of Object.entries(manifest.dependencies ?? {})) {
    if (shared[name] === specifier) {
      delete manifest.dependencies[name];
      continue;
    }
    manifest.dependencies[name] = stageDependency(
      resolveDependency(source, name), join(destination, 'node_modules', name), {}, new Set([...ancestors, source]),
    );
  }
  writeManifest(destination, manifest);
  return manifest.version;
}

export function packNpmRelease(archive) {
  const work = mkdtempSync(join(tmpdir(), 'xopc-release-pack-'));
  try {
    const baseArchive = join(work, 'base.tgz');
    runPackageManager('pnpm', ['pack', '--out', baseArchive], root);
    execFileSync('tar', ['-xzf', baseArchive, '-C', work], { timeout: 120_000 });
    const stage = join(work, 'package');
    const manifest = readManifest(stage);
    const source = realpathSync(join(root, 'node_modules', piName));
    const destination = join(stage, 'node_modules', piName);
    // npm ignores dependency-level overrides. Ship the validated Pi copy so its
    // exact upstream minimatch pin cannot reintroduce the vulnerable version.
    const shared = Object.fromEntries(Object.entries(manifest.dependencies).filter(([name]) => name.startsWith('@earendil-works/')));
    stageDependency(source, destination, shared);
    manifest.bundleDependencies = [...new Set([...(manifest.bundleDependencies ?? []), piName])];
    writeManifest(stage, manifest);
    const result = runPackageManager('npm', ['pack', '--ignore-scripts', '--json', '--pack-destination', work], stage);
    const [{ filename }] = JSON.parse(result);
    mkdirSync(dirname(archive), { recursive: true });
    // Copy across filesystems if the workspace and temp directory differ.
    cpSync(join(work, filename), archive);
    console.log(`Packed xopc npm release at ${archive}`);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === realpathSync(process.argv[1])) {
  assert.equal(process.argv.length, 3, 'Usage: node scripts/pack-npm-release.mjs <archive>');
  packNpmRelease(resolve(process.argv[2]));
}
