#!/usr/bin/env node
/**
 * Build and stage the minimal self-contained Cloud Cell runtime directory.
 *
 * Unlike the full npm CLI package (which ships unbundled `dist/src/**`, `packages/`,
 * `extensions/` TypeScript sources, `dist/browser-ext/`, and all ~53 prod npm trees),
 * a Cloud Cell only runs the bundled Gateway server + lazy workers + external native/WASM
 * packages. Keeping the runtime tree minimal dramatically reduces container image size,
 * Fly.io cold-pull latency, and overlayfs inode pressure.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { buildGatewayBundle } from './build-gateway-bundle.mjs';
import {
  ELECTRON_PACKAGED_OVERRIDES,
  resolveInstalledPackageVersion,
} from './electron-runtime-externals.mjs';
import { pruneElectronPdfjsRuntime } from './prune-electron-pdfjs-runtime.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

/**
 * Exact node_modules packages required at runtime by the self-contained Cloud Cell
 * Gateway bundle (`dist/gateway/server/`), workers (`result-extraction.js`, `worker.js`),
 * and dynamic `createRequire` calls (`ws`, `playwright-core`, `pdfjs-dist`).
 */
export const CLOUD_CELL_RUNTIME_DEPENDENCIES = [
  'ws',
  'sharp',
  '@vscode/ripgrep',
  'silk-wasm',
  'playwright-core',
  'pdfjs-dist',
  'quickjs-wasi',
];

export function buildMinimalCloudCellPackageJson(rootPkg, repoRoot = root) {
  const dependencies = {};
  for (const name of CLOUD_CELL_RUNTIME_DEPENDENCIES) {
    const version =
      rootPkg.dependencies?.[name] ??
      rootPkg.optionalDependencies?.[name] ??
      rootPkg.peerDependencies?.[name] ??
      rootPkg.devDependencies?.[name];
    if (typeof version !== 'string') {
      throw new Error(`[prepare-cloud-cell-runtime] Missing root dependency declaration for ${name}`);
    }
    dependencies[name] = resolveInstalledPackageVersion(repoRoot, name);
  }

  return {
    name: rootPkg.name,
    version: rootPkg.version,
    description: rootPkg.description,
    type: rootPkg.type ?? 'module',
    license: rootPkg.license,
    engines: rootPkg.engines,
    bin: {
      xopc: './dist/gateway/server/index.js',
    },
    dependencies,
  };
}

function parseArgs(argv) {
  const opts = {
    outDir: join(root, 'dist', 'cloud-cell-runtime'),
    os: process.platform,
    cpu: process.arch,
    libc: process.platform === 'linux' ? 'glibc' : undefined,
    storeDir: process.env.PNPM_STORE_DIR || undefined,
    offline: false,
    skipBundle: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--out' && argv[i + 1]) opts.outDir = resolve(argv[++i]);
    else if (arg === '--os' && argv[i + 1]) opts.os = argv[++i];
    else if (arg === '--cpu' && argv[i + 1]) opts.cpu = argv[++i];
    else if (arg === '--libc' && argv[i + 1]) opts.libc = argv[++i];
    else if (arg === '--store-dir' && argv[i + 1]) opts.storeDir = argv[++i];
    else if (arg === '--offline') opts.offline = true;
    else if (arg === '--skip-bundle') opts.skipBundle = true;
  }
  return opts;
}

function copyBundledExtensionManifests(repoRoot, outDir) {
  const extensionsRoot = join(repoRoot, 'extensions');
  const destExtensionsRoot = join(outDir, 'dist', 'extensions');
  mkdirSync(destExtensionsRoot, { recursive: true });
  let count = 0;
  for (const dirent of readdirSync(extensionsRoot, { withFileTypes: true })) {
    if (!dirent.isDirectory() || dirent.name.startsWith('.')) continue;
    const srcManifest = join(extensionsRoot, dirent.name, 'xopc.extension.json');
    if (!existsSync(srcManifest)) continue;
    const destDir = join(destExtensionsRoot, dirent.name);
    mkdirSync(destDir, { recursive: true });
    cpSync(srcManifest, join(destDir, 'xopc.extension.json'));
    count++;
  }
  assert(count > 0, '[prepare-cloud-cell-runtime] No bundled extension manifests copied');
  return count;
}

function installMinimalRuntimeDeps(outDir, opts) {
  const workspaceConfig = [
    'overrides:',
    ...Object.entries(ELECTRON_PACKAGED_OVERRIDES).map(
      ([name, version]) => `  ${JSON.stringify(name)}: ${JSON.stringify(version)}`,
    ),
    '',
  ].join('\n');
  writeFileSync(join(outDir, 'pnpm-workspace.yaml'), workspaceConfig);

  const pnpmArgs = [
    'install',
    '--ignore-workspace',
    '--prod',
    '--node-linker=hoisted',
    '--no-frozen-lockfile',
    '--ignore-scripts',
    opts.offline ? '--offline' : '--prefer-offline',
    `--config.supportedArchitectures.os=${opts.os}`,
    `--config.supportedArchitectures.cpu=${opts.cpu}`,
  ];
  if (opts.libc) {
    pnpmArgs.push(`--config.supportedArchitectures.libc=${opts.libc}`);
  }
  if (opts.storeDir) {
    pnpmArgs.push(`--config.store-dir=${opts.storeDir}`);
  }

  const r = spawnSync('pnpm', pnpmArgs, {
    cwd: outDir,
    stdio: 'inherit',
    shell: process.platform === 'win32',
  });
  rmSync(join(outDir, 'pnpm-workspace.yaml'), { force: true });
  rmSync(join(outDir, 'pnpm-lock.yaml'), { force: true });
  if ((r.status ?? 1) !== 0) {
    throw new Error(`[prepare-cloud-cell-runtime] pnpm install failed in ${outDir}`);
  }
}

export function verifyCloudCellRuntimeLayout(outDir) {
  const requiredPaths = [
    'package.json',
    'dist/gateway/server/index.js',
    'dist/gateway/server/chunks.bin',
    'dist/gateway/server/chunks.json',
    'dist/gateway/server/runtime-files.json',
    'dist/gateway/server/preview-worker.js',
    'dist/gateway/server/result-extraction.js',
    'dist/gateway/server/codemode-worker.js',
    'dist/gateway/server/worker.js',
    'dist/gateway/server/schema.sql',
    'dist/gateway/server/workspace-templates/AGENTS.md',
    'dist/src/cli/bin.js',
    'skills',
  ];
  for (const rel of requiredPaths) {
    assert(existsSync(join(outDir, rel)), `[prepare-cloud-cell-runtime] Missing staged path: ${rel}`);
  }

  const runtimeFiles = JSON.parse(
    readFileSync(join(outDir, 'dist/gateway/server/runtime-files.json'), 'utf8'),
  );
  assert(Array.isArray(runtimeFiles) && runtimeFiles.length > 0, 'Empty runtime-files.json');
  for (const file of runtimeFiles) {
    assert(
      existsSync(join(outDir, 'dist/gateway/server/runtime', file)),
      `[prepare-cloud-cell-runtime] Missing runtime sidecar: ${file}`,
    );
  }

  // Ensure preview-worker.js and result-extraction.js are self-contained (not ../../src stubs).
  for (const workerFile of ['preview-worker.js', 'result-extraction.js']) {
    const content = readFileSync(join(outDir, 'dist/gateway/server', workerFile), 'utf8');
    assert(
      !content.includes('../../src/'),
      `[prepare-cloud-cell-runtime] ${workerFile} still references unbundled ../../src/`,
    );
  }

  // Verify every external package resolves cleanly from the staged gateway entrypoint.
  const req = createRequire(join(outDir, 'dist/gateway/server/index.js'));
  for (const dep of CLOUD_CELL_RUNTIME_DEPENDENCIES) {
    const resolved = dep === 'pdfjs-dist'
      ? req.resolve('pdfjs-dist/legacy/build/pdf.mjs')
      : req.resolve(dep);
    assert(existsSync(resolved), `[prepare-cloud-cell-runtime] Could not resolve ${dep} from staged runtime`);
  }
}

export async function prepareCloudCellRuntime(opts = parseArgs(process.argv.slice(2))) {
  if (!opts.skipBundle) {
    console.log('[prepare-cloud-cell-runtime] Building self-contained Cloud Cell Gateway bundle...');
    await buildGatewayBundle({ cliBuild: true, cloudCell: true });
  }

  rmSync(opts.outDir, { recursive: true, force: true });
  mkdirSync(opts.outDir, { recursive: true });

  // Copy bundled Gateway server (chunks.bin, runtime/*, workers, sqlite SQL, workspace-templates).
  cpSync(join(root, 'dist/gateway/server'), join(opts.outDir, 'dist/gateway/server'), {
    recursive: true,
    dereference: true,
  });

  // Remove build-only dependency inventory metadata not needed at runtime.
  rmSync(join(opts.outDir, 'dist/gateway/server/dependency-records.json'), { force: true });

  // Copy bundled skills.
  cpSync(join(root, 'skills'), join(opts.outDir, 'skills'), {
    recursive: true,
    dereference: true,
  });

  // Copy ONLY bundled extension manifests (the 7 channel implementations are lazy chunks in chunks.bin).
  const manifestCount = copyBundledExtensionManifests(root, opts.outDir);

  // Backwards-compatible shim for any caller invoking `node dist/src/cli/bin.js gateway ...`.
  const legacyShimPath = join(opts.outDir, 'dist/src/cli/bin.js');
  mkdirSync(dirname(legacyShimPath), { recursive: true });
  writeFileSync(legacyShimPath, "#!/usr/bin/env node\nimport '../../gateway/server/index.js';\n");
  chmodSync(legacyShimPath, 0o755);

  // Write minimal package.json with only true external runtime dependencies.
  const rootPkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  const minimalPkg = buildMinimalCloudCellPackageJson(rootPkg, root);
  writeFileSync(join(opts.outDir, 'package.json'), `${JSON.stringify(minimalPkg, null, 2)}\n`);

  console.log(
    `[prepare-cloud-cell-runtime] Installing ${CLOUD_CELL_RUNTIME_DEPENDENCIES.length} minimal runtime deps ` +
    `(os=${opts.os}, cpu=${opts.cpu}${opts.libc ? `, libc=${opts.libc}` : ''})...`,
  );
  installMinimalRuntimeDeps(opts.outDir, opts);

  // Prune pdfjs-dist viewers/source maps/alternate builds and @napi-rs/canvas.
  pruneElectronPdfjsRuntime(opts.outDir);

  verifyCloudCellRuntimeLayout(opts.outDir);
  console.log(
    `[prepare-cloud-cell-runtime] Staged & verified ${opts.outDir} ` +
    `(${manifestCount} bundled extension manifests, ${CLOUD_CELL_RUNTIME_DEPENDENCIES.length} external deps)`,
  );
  return opts.outDir;
}

if (process.argv[1] && resolve(fileURLToPath(import.meta.url)) === resolve(process.argv[1])) {
  await prepareCloudCellRuntime();
}
