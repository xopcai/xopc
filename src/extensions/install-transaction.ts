import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
} from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';

import { containedPath } from './agent-plugins/contained-path.js';
import {
  installExtensionFromStoreZip,
  installFromLocal,
  installFromNpm,
  isSafeExtensionId,
  type InstallResult,
} from './install.js';

interface ExtensionManifestEntry {
  id?: string;
  main?: string;
}

export interface StagedExtensionInstall {
  extensionId: string;
  stagingRoot: string;
  stagedExtensionDir: string;
  targetDir: string;
  backupDir?: string;
  committed: boolean;
}

const STATIC_IMPORT_SPECIFIER_RE =
  /(?:^|[\s;{}()])(?:import|export)\s+(?:[^'"]*?\s+from\s+)?(['"])([^'"\n]+)\1|(?:^|[^\w$.])(?:import|require)\s*\(\s*(['"])([^'"\n]+)\3\s*\)/gm;

function stripJsComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/(^|[^:\\])\/\/[^\n]*/g, '$1');
}

function resolveRelativeModuleFile(baseDir: string, rootDir: string, specifier: string): string | null {
  const candidates = [
    resolve(baseDir, specifier),
    resolve(baseDir, `${specifier}.js`),
    resolve(baseDir, `${specifier}.mjs`),
    resolve(baseDir, `${specifier}.cjs`),
    resolve(baseDir, specifier, 'index.js'),
    resolve(baseDir, specifier, 'index.mjs'),
    resolve(baseDir, specifier, 'index.cjs'),
  ];
  for (const candidate of candidates) {
    let safePath: string;
    try {
      safePath = containedPath(rootDir, candidate);
    } catch {
      throw new Error(`Relative import escapes extension root: ${specifier}`);
    }
    if (existsSync(safePath) && statSync(safePath).isFile()) {
      return safePath;
    }
  }
  return null;
}

/**
 * Statically validate that the extension entrypoint and its relative JS imports exist
 * inside the staged package directory without executing untrusted module code.
 */
function verifyStaticRelativeImports(rootDir: string, entryFile: string): void {
  const visited = new Set<string>();
  const queue = [entryFile];
  const maxFiles = 500;

  while (queue.length > 0 && visited.size < maxFiles) {
    const current = queue.shift()!;
    if (visited.has(current)) continue;
    visited.add(current);

    if (!/\.(?:js|mjs|cjs)$/i.test(current)) continue;
    const raw = readFileSync(current, 'utf8');
    const cleaned = stripJsComments(raw);
    const currentDir = dirname(current);
    const relCurrent = relative(rootDir, current) || current;

    STATIC_IMPORT_SPECIFIER_RE.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = STATIC_IMPORT_SPECIFIER_RE.exec(cleaned)) !== null) {
      const specifier = match[2] ?? match[4];
      if (!specifier || (!specifier.startsWith('./') && !specifier.startsWith('../'))) {
        continue;
      }
      const cleanSpec = specifier.split(/[?#]/, 1)[0];
      const resolved = resolveRelativeModuleFile(currentDir, rootDir, cleanSpec);
      if (!resolved) {
        throw new Error(`Cannot find module '${specifier}' imported from ${relCurrent}`);
      }
      if (!visited.has(resolved)) {
        queue.push(resolved);
      }
    }
  }
}

async function validateStagedInstall(
  result: InstallResult,
  stagingRoot: string,
  extensionsDir: string,
): Promise<StagedExtensionInstall> {
  if (!result.ok || !result.extensionId || !result.targetDir) {
    throw new Error(result.error ?? 'Extension staging failed');
  }
  if (!isSafeExtensionId(result.extensionId)) {
    throw new Error(`Invalid extension ID: ${result.extensionId}`);
  }

  const manifestPath = containedPath(result.targetDir, join(result.targetDir, 'xopc.extension.json'));
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as ExtensionManifestEntry;
  if (!manifest.main) throw new Error('Extension manifest must declare main');
  if (isAbsolute(manifest.main)) {
    throw new Error(`Extension manifest main must be a relative path: ${manifest.main}`);
  }

  const mainFile = containedPath(result.targetDir, resolve(result.targetDir, manifest.main));
  if (!existsSync(mainFile) || !statSync(mainFile).isFile()) {
    throw new Error(`Main entry not found: ${manifest.main}`);
  }

  verifyStaticRelativeImports(result.targetDir, mainFile);

  const targetDir = containedPath(extensionsDir, join(extensionsDir, result.extensionId));

  return {
    extensionId: result.extensionId,
    stagingRoot,
    stagedExtensionDir: result.targetDir,
    targetDir,
    committed: false,
  };
}

async function stageExtensionInstall(
  extensionsDir: string,
  install: (stagingRoot: string) => Promise<InstallResult>,
): Promise<StagedExtensionInstall> {
  mkdirSync(extensionsDir, { recursive: true });
  const stagingRoot = mkdtempSync(join(extensionsDir, '.xopc-install-'));
  try {
    return await validateStagedInstall(await install(stagingRoot), stagingRoot, extensionsDir);
  } catch (error) {
    rmSync(stagingRoot, { recursive: true, force: true });
    throw error;
  }
}

/** Extract, validate, install dependencies, and import-check an extension away from its live path. */
export async function stageExtensionStoreZip(
  buffer: Buffer,
  extensionsDir: string,
): Promise<StagedExtensionInstall> {
  return stageExtensionInstall(
    extensionsDir,
    (stagingRoot) => installExtensionFromStoreZip(buffer, stagingRoot),
  );
}

export async function stageExtensionNpm(
  packageSpec: string,
  extensionsDir: string,
  timeoutMs?: number,
): Promise<StagedExtensionInstall> {
  return stageExtensionInstall(
    extensionsDir,
    (stagingRoot) => installFromNpm(packageSpec, stagingRoot, timeoutMs),
  );
}

export async function stageExtensionLocal(
  localPath: string,
  extensionsDir: string,
): Promise<StagedExtensionInstall> {
  return stageExtensionInstall(
    extensionsDir,
    (stagingRoot) => installFromLocal(localPath, stagingRoot),
  );
}

/** Move a staged extension into its live path, preserving the previous version for rollback. */
export function commitStagedExtensionInstall(
  state: StagedExtensionInstall,
  overwrite: boolean,
): void {
  if (existsSync(state.targetDir)) {
    if (!overwrite) {
      throw new Error(`Extension already exists at ${state.targetDir}. Use overwrite to replace it.`);
    }
    state.backupDir = join(state.stagingRoot, 'previous');
    renameSync(state.targetDir, state.backupDir);
  }

  try {
    renameSync(state.stagedExtensionDir, state.targetDir);
    state.committed = true;
  } catch (err) {
    if (state.backupDir && existsSync(state.backupDir) && !existsSync(state.targetDir)) {
      renameSync(state.backupDir, state.targetDir);
      state.backupDir = undefined;
    }
    throw err;
  }
}

/** Restore the previous live extension, or remove a newly committed install. */
export function rollbackStagedExtensionInstall(state: StagedExtensionInstall): void {
  if (state.committed && existsSync(state.targetDir)) {
    rmSync(state.targetDir, { recursive: true, force: true });
  }
  if (state.backupDir && existsSync(state.backupDir)) {
    renameSync(state.backupDir, state.targetDir);
  }
  state.committed = false;
  rmSync(state.stagingRoot, { recursive: true, force: true });
}

/** Delete the preserved previous version after every durable metadata write succeeds. */
export function finalizeStagedExtensionInstall(state: StagedExtensionInstall): void {
  rmSync(state.stagingRoot, { recursive: true, force: true });
  state.backupDir = undefined;
}
