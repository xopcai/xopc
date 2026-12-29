/**
 * Extension Installation Module
 * Supports installing from npm packages, local directories, and xopc-store zips
 * Supports three-tier storage: workspace, global, bundled
 */

import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import AdmZip from 'adm-zip';

const execFileAsync = promisify(execFile);
import semver from 'semver';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  cpSync,
  rmSync,
  readdirSync,
  mkdtempSync,
  writeFileSync,
} from 'fs';
import { dirname, join, isAbsolute, resolve, sep } from 'path';
import { tmpdir } from 'os';
import {
  resolveExtensionsDir as resolveGlobalExtensionsDir,
  resolveBundledExtensionsDir,
} from '../config/paths.js';
import { PACKAGE_VERSION } from '../package-version.js';
import { prepareSafeToolEnv } from '../agent/sandbox/sanitize-env-vars.js';
import { createLogger } from '../utils/logger.js';
import { checkEngineCompatibility } from './engine-check.js';
import { containedPath } from './agent-plugins/contained-path.js';
import {
  checkExtensionApiCompatibility,
  EXTENSION_API_VERSION,
  EXTENSION_UI_API_VERSION,
} from './api-version.js';
import { collectExtensionPackageDependencyIssues } from './package-contract.js';
import { MAX_EXTENSION_STORE_ZIP_BYTES } from './store-zip-limits.js';

const log = createLogger('ExtensionInstall');

const NPM_INSTALL_ENV = process.env.XOPC_EXTENSION_NPM_INSTALL?.trim().toLowerCase();
const NPM_INSTALL_SCRIPTS_ENV = process.env.XOPC_EXTENSION_NPM_INSTALL_SCRIPTS
  ?.trim()
  .toLowerCase();
const ALLOW_NPM_INSTALL_SCRIPTS = ['1', 'true', 'allow'].includes(
  NPM_INSTALL_SCRIPTS_ENV ?? '',
);
const NPM_PACKAGE_PART_RE = /^(?![._])[a-z0-9][a-z0-9._~-]*$/;

export type ValidatedNpmPackageSpec =
  | { ok: true; packageName: string; version?: string }
  | { ok: false; error: string };

/** Accept registry package names with an optional exact semver; reject URLs, paths, tags, and ranges. */
export function validateNpmPackageSpec(packageSpec: string): ValidatedNpmPackageSpec {
  if (!packageSpec || packageSpec !== packageSpec.trim() || /\s/.test(packageSpec)) {
    return { ok: false, error: 'npm package spec must not be empty or contain whitespace' };
  }

  let packageName = packageSpec;
  let version: string | undefined;
  if (packageSpec.startsWith('@')) {
    const slashIndex = packageSpec.indexOf('/');
    const versionSeparator = packageSpec.lastIndexOf('@');
    if (slashIndex <= 1) {
      return { ok: false, error: 'Invalid scoped npm package name' };
    }
    if (versionSeparator > slashIndex) {
      packageName = packageSpec.slice(0, versionSeparator);
      version = packageSpec.slice(versionSeparator + 1);
    }
  } else {
    const versionSeparator = packageSpec.lastIndexOf('@');
    if (versionSeparator > 0) {
      packageName = packageSpec.slice(0, versionSeparator);
      version = packageSpec.slice(versionSeparator + 1);
    }
  }

  if (packageName.length > 214) {
    return { ok: false, error: 'npm package name exceeds 214 characters' };
  }
  const parts = packageName.startsWith('@')
    ? packageName.slice(1).split('/')
    : [packageName];
  if (
    parts.length !== (packageName.startsWith('@') ? 2 : 1)
    || parts.some((part) => !NPM_PACKAGE_PART_RE.test(part))
  ) {
    return {
      ok: false,
      error: 'Only npm registry package names are allowed (for example pkg or @scope/pkg)',
    };
  }
  if (version !== undefined && !semver.valid(version)) {
    return {
      ok: false,
      error: 'npm package versions must be exact semver values; tags and ranges are not allowed',
    };
  }

  return { ok: true, packageName, ...(version ? { version } : {}) };
}

function extractExecSyncOutput(error: unknown): string {
  if (!error || typeof error !== 'object') return '';
  const o = error as { stderr?: Buffer | string; stdout?: Buffer | string; message?: string };
  const read = (x?: Buffer | string | null) => {
    if (x == null) return '';
    return Buffer.isBuffer(x) ? x.toString('utf8') : x;
  };
  const stderr = read(o.stderr).trim();
  const stdout = read(o.stdout).trim();
  if (stderr) return stderr;
  if (stdout) return stdout;
  return typeof o.message === 'string' ? o.message.trim() : '';
}

function truncateOutput(text: string, max = 4500): string {
  const t = text.trim();
  if (t.length <= max) return t;
  return `…${t.slice(-max)}`;
}

/**
 * Install production `node_modules` for an unpacked extension (package.json dependencies).
 * Uses pnpm when `pnpm-lock.yaml` is present, otherwise npm. Lifecycle scripts are disabled by
 * default; set `XOPC_EXTENSION_NPM_INSTALL_SCRIPTS=allow` only for a reviewed extension that needs
 * them. Set `XOPC_EXTENSION_NPM_INSTALL=skip` to skip dependency installation entirely.
 */
async function installExtensionProdDependencies(
  extensionDir: string,
  options?: { timeoutMs?: number },
): Promise<{ ok: true } | { ok: false; error: string }> {
  if (NPM_INSTALL_ENV === 'skip' || NPM_INSTALL_ENV === '0' || NPM_INSTALL_ENV === 'false') {
    log.warn(
      { extensionDir, XOPC_EXTENSION_NPM_INSTALL: process.env.XOPC_EXTENSION_NPM_INSTALL },
      'Skipping extension dependency install (XOPC_EXTENSION_NPM_INSTALL)',
    );
    return { ok: true };
  }

  const execOpts = {
    cwd: extensionDir,
    timeout: options?.timeoutMs ?? 300_000,
    encoding: 'utf-8' as const,
    maxBuffer: 20 * 1024 * 1024,
    // Strip Cloud Cell / Litestream / Restic / API secrets before invoking package managers.
    env: prepareSafeToolEnv(process.env, {
      allowedVars: ['npm_config_cache', 'npm_config_registry', 'PNPM_HOME', 'XDG_CACHE_HOME'],
    }),
    ...(process.platform === 'win32'
      ? { shell: (process.env.ComSpec && process.env.ComSpec.trim()) || 'cmd.exe' }
      : {}),
  };

  const run = async (
    label: string,
    executable: string,
    args: string[],
  ): Promise<{ ok: true } | { ok: false; error: string }> => {
    try {
      await execFileAsync(executable, args, execOpts);
      return { ok: true };
    } catch (err) {
      const out = truncateOutput(extractExecSyncOutput(err));
      const hint =
        label === 'npm'
          ? ' Check that Node.js/npm is on PATH, the registry is reachable, and peer/engine rules allow install.'
          : ' Check that pnpm is on PATH or remove pnpm-lock.yaml to use npm instead.';
      return {
        ok: false,
        error: `${label} install failed.${hint}${out ? `\n\n${out}` : ''}`,
      };
    }
  };

  const usePnpm = existsSync(join(extensionDir, 'pnpm-lock.yaml'));
  const scriptArgs = ALLOW_NPM_INSTALL_SCRIPTS ? [] : ['--ignore-scripts'];
  const npmExecutable = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  const pnpmExecutable = process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm';
  if (usePnpm) {
    const pnpm = await run(
      'pnpm',
      pnpmExecutable,
      ['install', '--prod', '--no-frozen-lockfile', '--package-import-method=copy', ...scriptArgs],
    );
    if (pnpm.ok) return pnpm;
    const npmFallback = await run(
      'npm',
      npmExecutable,
      ['install', '--omit=dev', '--no-audit', '--no-fund', ...scriptArgs],
    );
    if (npmFallback.ok) {
      log.warn({ extensionDir }, 'pnpm failed; extension dependencies installed with npm instead');
      return { ok: true };
    }
    return npmFallback;
  }

  return await run(
    'npm',
    npmExecutable,
    ['install', '--omit=dev', '--no-audit', '--no-fund', ...scriptArgs],
  );
}

export type EnsureExtensionDepsResult =
  | { ok: true; installed: boolean }
  | { ok: false; error: string };

/**
 * Fast synchronous check for whether an unpacked extension declares production
 * `dependencies` in `package.json` while its `node_modules` directory is absent
 * (for example right after a Cloud Cell cold-volume restore).
 */
export function needsExtensionProdDependencies(extensionDir: string): boolean {
  const pkgPath = join(extensionDir, 'package.json');
  if (!existsSync(pkgPath) || existsSync(join(extensionDir, 'node_modules'))) {
    return false;
  }
  try {
    const raw = JSON.parse(readFileSync(pkgPath, 'utf-8')) as unknown;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      return false;
    }
    const deps = (raw as { dependencies?: unknown }).dependencies;
    return Boolean(deps && typeof deps === 'object' && !Array.isArray(deps) && Object.keys(deps).length > 0);
  } catch {
    return false;
  }
}

/**
 * Self-heal missing production `node_modules` for a restored user extension
 * (for example after Cloud Cell cold-volume restore or cross-machine Local backup restore).
 *
 * No-op when the extension has no `dependencies` or `node_modules` is already present.
 */
export async function ensureExtensionProdDependencies(
  extensionDir: string,
  options?: {
    timeoutMs?: number;
    installer?: (dir: string, opts?: { timeoutMs?: number }) => Promise<{ ok: true } | { ok: false; error: string }>;
  },
): Promise<EnsureExtensionDepsResult> {
  const pkgPath = join(extensionDir, 'package.json');
  if (!existsSync(pkgPath)) {
    return { ok: true, installed: false };
  }

  let pkg: { dependencies?: Record<string, unknown> } | null = null;
  try {
    const raw = JSON.parse(readFileSync(pkgPath, 'utf-8')) as unknown;
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
      pkg = raw as { dependencies?: Record<string, unknown> };
    }
  } catch (err) {
    const em = err instanceof Error ? err.message : String(err);
    return { ok: false, error: `Failed to parse extension package.json: ${em}` };
  }

  const depNames = pkg?.dependencies && typeof pkg.dependencies === 'object'
    ? Object.keys(pkg.dependencies)
    : [];
  if (depNames.length === 0) {
    return { ok: true, installed: false };
  }

  const nodeModulesDir = join(extensionDir, 'node_modules');
  if (existsSync(nodeModulesDir)) {
    return { ok: true, installed: false };
  }

  log.info(
    { extensionDir, dependencyCount: depNames.length },
    'Extension node_modules missing after restore; reinstalling production dependencies',
  );
  const runInstall = options?.installer ?? installExtensionProdDependencies;
  const result = await runInstall(extensionDir, { timeoutMs: options?.timeoutMs ?? 120_000 });
  if (!result.ok) {
    return { ok: false, error: result.error };
  }
  return { ok: true, installed: true };
}

export interface InstallOptions {
  source: 'npm' | 'local';
  targetDir: string;
  timeoutMs?: number;
  global?: boolean;
}

export interface InstallResult {
  ok: boolean;
  extensionId?: string;
  targetDir?: string;
  origin?: 'workspace' | 'global';
  error?: string;
}

export interface ListedExtension {
  id: string;
  name?: string;
  version?: string;
  kind?: string;
  path: string;
  origin: 'workspace' | 'global' | 'bundled';
}

interface ExtensionManifest {
  id: string;
  name?: string;
  version?: string;
  main?: string;
  connectorDependencies?: string[];
  engines?: {
    xopc?: string;
    extensionApi?: string;
    extensionUiApi?: string;
  };
}

function isSafeZipPath(name: string): boolean {
  if (!name) return false;
  const normalized = name.replace(/\\/g, '/');
  if (normalized.includes('..')) return false;
  if (normalized.startsWith('/') || /^\w:/.test(normalized)) return false;
  for (const p of normalized.split('/')) {
    if (p === '..') return false;
  }
  return true;
}

function findEmbeddedMcpConfig(root: string): string | undefined {
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (entry.isSymbolicLink()) continue;
    const path = join(root, entry.name);
    if (entry.isFile() && entry.name.toLowerCase() === '.mcp.json') return path;
    if (entry.isDirectory()) {
      const nested = findEmbeddedMcpConfig(path);
      if (nested) return nested;
    }
  }
  return undefined;
}

function validateConnectorDependencies(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string')) {
    return 'Extension connectorDependencies must be an array of unique Connector ids';
  }
  const dependencies = value as string[];
  const validId = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/;
  if (
    dependencies.some((id) => !validId.test(id))
    || new Set(dependencies).size !== dependencies.length
  ) {
    return 'Extension connectorDependencies must be an array of unique Connector ids';
  }
  return undefined;
}

function isIgnorableZipEntry(name: string): boolean {
  const n = name.replace(/\\/g, '/');
  if (n.startsWith('__MACOSX/')) return true;
  const segments = n.split('/').filter(Boolean);
  for (const s of segments) {
    if (s === '.DS_Store' || s === 'Thumbs.db' || s === 'desktop.ini') return true;
    if (s.startsWith('._')) return true;
  }
  return false;
}

function inferExtensionStripPrefix(primaryManifestPath: string): string {
  const norm = primaryManifestPath.replace(/\\/g, '/');
  const lower = norm.toLowerCase();
  const suff = 'xopc.extension.json';
  if (lower === suff) return '';
  if (!lower.endsWith(suff)) return '';
  return norm.slice(0, norm.length - suff.length);
}

function readShallowestExtensionManifestFromZip(buffer: Buffer): Record<string, unknown> | undefined {
  if (buffer.length > MAX_EXTENSION_STORE_ZIP_BYTES) return undefined;
  let zip: AdmZip;
  try {
    zip = new AdmZip(buffer);
  } catch {
    return undefined;
  }
  const entries = zip
    .getEntries()
    .filter((e) => !e.isDirectory && e.entryName && !isIgnorableZipEntry(e.entryName));
  const safeEntries = entries.filter((e) => isSafeZipPath(e.entryName));
  const names = safeEntries.map((e) => e.entryName.replace(/\\/g, '/'));
  const manifestPaths = names.filter((n) => /(^|\/)xopc\.extension\.json$/i.test(n));
  const shallow = manifestPaths.filter((n) => n.split('/').filter(Boolean).length <= 2);
  if (shallow.length === 0) return undefined;
  shallow.sort((a, b) => a.length - b.length);
  const path = shallow[0];
  const entry = safeEntries.find((e) => e.entryName.replace(/\\/g, '/') === path);
  if (!entry) return undefined;
  try {
    const raw = entry.getData().toString('utf8');
    const parsed = JSON.parse(raw) as unknown;
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

export function peekExtensionManifestFromStoreZip(buffer: Buffer): Record<string, unknown> | undefined {
  return readShallowestExtensionManifestFromZip(buffer);
}

/** Read package.json from the same root as the shallowest extension manifest. */
export function peekExtensionPackageJsonFromStoreZip(
  buffer: Buffer,
): Record<string, unknown> | undefined {
  if (buffer.length > MAX_EXTENSION_STORE_ZIP_BYTES) return undefined;
  let zip: AdmZip;
  try {
    zip = new AdmZip(buffer);
  } catch {
    return undefined;
  }
  const entries = zip
    .getEntries()
    .filter((e) => !e.isDirectory && e.entryName && !isIgnorableZipEntry(e.entryName))
    .filter((e) => isSafeZipPath(e.entryName));
  const manifestPaths = entries
    .map((e) => e.entryName.replace(/\\/g, '/'))
    .filter((name) => /(^|\/)xopc\.extension\.json$/i.test(name))
    .filter((name) => name.split('/').filter(Boolean).length <= 2)
    .sort((a, b) => a.length - b.length);
  if (manifestPaths.length === 0) return undefined;

  const prefix = inferExtensionStripPrefix(manifestPaths[0]);
  const packagePath = `${prefix}package.json`;
  const entry = entries.find((candidate) => candidate.entryName.replace(/\\/g, '/') === packagePath);
  if (!entry) return undefined;
  try {
    const parsed = JSON.parse(entry.getData().toString('utf8')) as unknown;
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

/** Read `id` from the shallowest xopc.extension.json in a store zip (for --force / preflight). */
const MAX_EXTENSION_ZIP_ENTRIES = 10_000;
const MAX_EXTENSION_ZIP_UNCOMPRESSED_BYTES = 100 * 1024 * 1024;

export function isSafeExtensionId(id: string): boolean {
  if (!id || id !== id.trim()) return false;
  if (id === '.' || id === '..') return false;
  if (id.includes('/') || id.includes('\\') || id.includes('\0') || id.includes('..')) return false;
  return true;
}

export function peekExtensionIdFromStoreZip(buffer: Buffer): string | undefined {
  const m = readShallowestExtensionManifestFromZip(buffer) as { id?: string } | undefined;
  const id = typeof m?.id === 'string' ? m.id.trim() : '';
  if (!isSafeExtensionId(id)) return undefined;
  return id;
}

/**
 * Install an extension from an xopc-store zip buffer (layout: manifest at archive root
 * or under a single top-level folder).
 */
export async function installExtensionFromStoreZip(
  buffer: Buffer,
  extensionsDir: string,
): Promise<InstallResult> {
  if (buffer.length > MAX_EXTENSION_STORE_ZIP_BYTES) {
    return {
      ok: false,
      error: `Extension zip exceeds maximum size (${MAX_EXTENSION_STORE_ZIP_BYTES} bytes)`,
    };
  }

  const zip = new AdmZip(buffer);
  const entries = zip
    .getEntries()
    .filter((e) => !e.isDirectory && e.entryName && !isIgnorableZipEntry(e.entryName));
  const safeEntries = entries.filter((e) => isSafeZipPath(e.entryName));
  if (safeEntries.length === 0) {
    return { ok: false, error: 'Zip is empty or invalid' };
  }
  if (safeEntries.length > MAX_EXTENSION_ZIP_ENTRIES) {
    return {
      ok: false,
      error: `Extension zip exceeds maximum entry count (${MAX_EXTENSION_ZIP_ENTRIES})`,
    };
  }

  const names = safeEntries.map((e) => e.entryName.replace(/\\/g, '/'));
  const manifestPaths = names.filter((n) => /(^|\/)xopc\.extension\.json$/i.test(n));
  if (manifestPaths.length === 0) {
    return { ok: false, error: 'Zip must contain xopc.extension.json' };
  }
  const shallow = manifestPaths.filter((n) => n.split('/').filter(Boolean).length <= 2);
  if (shallow.length === 0) {
    return {
      ok: false,
      error:
        'xopc.extension.json is nested too deeply; use a zip with manifest at archive root or one folder (e.g. my-ext/xopc.extension.json)',
    };
  }
  shallow.sort((a, b) => a.length - b.length);
  const stripPrefix = inferExtensionStripPrefix(shallow[0]);
  if (stripPrefix) {
    const prefixNorm = stripPrefix.replace(/\\/g, '/');
    const outside = names.filter((n) => !n.startsWith(prefixNorm) && !isIgnorableZipEntry(n));
    if (outside.length > 0) {
      return {
        ok: false,
        error: `Invalid zip: expected all files under "${prefixNorm.replace(/\/$/, '')}/", but found "${outside[0]}".`,
      };
    }
  }

  const tmpRoot = mkdtempSync(join(tmpdir(), 'xopc-ext-zip-'));
  const destResolved = resolve(tmpRoot);
  let totalUncompressedBytes = 0;
  try {
    for (const e of safeEntries) {
      const norm = e.entryName.replace(/\\/g, '/');
      let rel: string;
      if (stripPrefix) {
        const prefixNorm = stripPrefix.replace(/\\/g, '/');
        if (!norm.startsWith(prefixNorm)) {
          return {
            ok: false,
            error: `Zip entry outside extension prefix "${prefixNorm.replace(/\/$/, '')}": ${norm}`,
          };
        }
        rel = norm.slice(prefixNorm.length).replace(/^\//, '');
      } else {
        rel = norm;
      }
      if (!rel || rel.includes('..')) {
        return { ok: false, error: `Refusing unsafe zip entry path: ${e.entryName}` };
      }
      const targetPath = join(tmpRoot, rel);
      const resolvedTarget = resolve(targetPath);
      if (!resolvedTarget.startsWith(destResolved + sep) && resolvedTarget !== destResolved) {
        return {
          ok: false,
          error: `Refusing unsafe zip path (possible traversal): ${e.entryName}`,
        };
      }
      if (e.header.size > MAX_EXTENSION_ZIP_UNCOMPRESSED_BYTES) {
        return {
          ok: false,
          error: `Extension zip exceeds maximum uncompressed size (${MAX_EXTENSION_ZIP_UNCOMPRESSED_BYTES} bytes)`,
        };
      }
      const data = e.getData();
      totalUncompressedBytes += data.length;
      if (totalUncompressedBytes > MAX_EXTENSION_ZIP_UNCOMPRESSED_BYTES) {
        return {
          ok: false,
          error: `Extension zip exceeds maximum uncompressed size (${MAX_EXTENSION_ZIP_UNCOMPRESSED_BYTES} bytes)`,
        };
      }
      mkdirSync(dirname(targetPath), { recursive: true });
      writeFileSync(targetPath, data);
    }

    if (!existsSync(join(tmpRoot, 'xopc.extension.json'))) {
      return { ok: false, error: 'Extracted content is missing xopc.extension.json' };
    }

    return await installFromDirectory(tmpRoot, extensionsDir);
  } finally {
    try {
      rmSync(tmpRoot, { recursive: true, force: true });
    } catch {
      // ignore
    }
  }
}

/**
 * Resolve target extensions directory based on options
 */
export function resolveExtensionsDir(
  workspaceDir: string,
  global = false,
): string {
  if (global) {
    const globalDir = resolveGlobalExtensionsDir();
    mkdirSync(globalDir, { recursive: true });
    return globalDir;
  }
  return join(workspaceDir, '.extensions');
}

/**
 * Install extension from npm package
 */
export async function installFromNpm(
  packageSpec: string,
  extensionsDir: string,
  timeoutMs = 120000,
): Promise<InstallResult> {
  const validation = validateNpmPackageSpec(packageSpec);
  if (validation.ok === false) {
    return { ok: false, error: `Invalid npm package spec: ${validation.error}` };
  }

  const tmpDir = mkdtempSync(join(tmpdir(), 'xopc-install-'));

  try {
    log.info({ packageSpec }, `Downloading ${packageSpec} from npm`);

    // Use npm pack to download package
    const npmExecutable = process.platform === 'win32' ? 'npm.cmd' : 'npm';
    const { stdout: result } = await execFileAsync(npmExecutable, [
      'pack',
      packageSpec,
      '--pack-destination',
      tmpDir,
    ], {
      timeout: timeoutMs,
      encoding: 'utf-8',
      maxBuffer: 10 * 1024 * 1024,
    });

    const packedFile = result.trim().split('\n').pop()?.trim();
    if (!packedFile) {
      return { ok: false, error: 'Failed to download package from npm' };
    }
    if (packedFile !== packedFile.split(/[\\/]/).pop() || !packedFile.endsWith('.tgz')) {
      return { ok: false, error: 'npm returned an invalid archive filename' };
    }

    const archivePath = join(tmpDir, packedFile);
    if (!existsSync(archivePath)) {
      return { ok: false, error: 'npm package archive was not created' };
    }

    // Extract tarball
    log.info({ packedFile }, `Extracting ${packedFile}`);
    await execFileAsync('tar', ['-xzf', archivePath, '-C', tmpDir], {
      timeout: 30000,
    });

    // npm pack extracts to 'package' directory
    const extractDir = join(tmpDir, 'package');

    // Validate and install
    return await installFromDirectory(extractDir, extensionsDir);
  } catch (error) {
    return {
      ok: false,
      error: `Failed to install from npm: ${error instanceof Error ? error.message : String(error)}`,
    };
  } finally {
    // Cleanup temp directory
    try {
      rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      // Ignore cleanup errors
    }
  }
}

/**
 * Install extension from local directory
 */
export async function installFromLocal(
  localPath: string,
  extensionsDir: string,
): Promise<InstallResult> {
  // Resolve to absolute path
  const sourceDir = isAbsolute(localPath) ? localPath : resolve(process.cwd(), localPath);

  if (!existsSync(sourceDir)) {
    return { ok: false, error: `Directory not found: ${sourceDir}` };
  }

  log.info({ sourceDir }, `Installing extension from local directory`);

  return await installFromDirectory(sourceDir, extensionsDir);
}

/**
 * Install extension from extracted directory
 */
async function installFromDirectory(
  sourceDir: string,
  extensionsDir: string,
): Promise<InstallResult> {
  // Validate manifest
  const manifestPath = join(sourceDir, 'xopc.extension.json');
  const packagePath = join(sourceDir, 'package.json');

  type PackageJsonMeta = { name?: string; version?: string; dependencies?: Record<string, string> };
  let manifest: ExtensionManifest | null = null;
  let packageJson: PackageJsonMeta | null = null;

  // Try to load xopc.extension.json first
  if (existsSync(manifestPath)) {
    try {
      manifest = JSON.parse(readFileSync(manifestPath, 'utf-8')) as ExtensionManifest;
    } catch {
      return { ok: false, error: 'Invalid xopc.extension.json manifest file' };
    }
  }

  // Also try package.json for metadata
  if (existsSync(packagePath)) {
    try {
      packageJson = JSON.parse(readFileSync(packagePath, 'utf-8')) as PackageJsonMeta;
    } catch {
      // Ignore package.json parse errors
    }
  }

  if (packageJson) {
    const packageIssues = collectExtensionPackageDependencyIssues(
      packageJson as Record<string, unknown>,
      { strictRuntimeSdkDeps: true },
    );
    if (packageIssues.length > 0) {
      return {
        ok: false,
        error: `Extension package is not installable as an independent package:\n${packageIssues
          .map((issue) => `- ${issue.message}`)
          .join('\n')}`,
      };
    }
  }

  // Determine extension ID
  const extensionId = manifest?.id || packageJson?.name;
  if (!extensionId) {
    return {
      ok: false,
      error: 'Extension must have an id in xopc.extension.json or name in package.json',
    };
  }

  // Validate extension ID (no path separators or traversal segments)
  if (!isSafeExtensionId(extensionId)) {
    return { ok: false, error: 'Extension ID contains invalid path characters' };
  }

  // Check if already exists
  const targetDir = containedPath(extensionsDir, join(extensionsDir, extensionId));
  if (existsSync(targetDir)) {
    return { ok: false, error: `Extension already exists at ${targetDir}. Use update instead.` };
  }

  if (!manifest) {
    return { ok: false, error: 'Extension must include xopc.extension.json' };
  }

  if ((manifest as { kind?: unknown }).kind === 'memory') {
    return { ok: false, error: 'Memory extensions (kind: "memory") are not supported by xopc' };
  }

  if (findEmbeddedMcpConfig(sourceDir)) {
    return {
      ok: false,
      error: 'Extensions must declare connectorDependencies instead of embedding .mcp.json',
    };
  }

  const connectorDependencyError = validateConnectorDependencies(manifest.connectorDependencies);
  if (connectorDependencyError) return { ok: false, error: connectorDependencyError };

  if (!manifest.engines?.xopc) {
    return { ok: false, error: 'Extension manifest must declare engines.xopc' };
  }
  const engineCheck = checkEngineCompatibility(PACKAGE_VERSION, manifest.engines.xopc);
  if (engineCheck.parseWarning) {
    return {
      ok: false,
      error: engineCheck.reason ?? `Could not parse engines.xopc ${manifest.engines.xopc}`,
    };
  }
  if (!engineCheck.compatible) {
    return {
      ok: false,
      error: engineCheck.reason ?? `xopc ${PACKAGE_VERSION} does not satisfy engines.xopc ${manifest.engines.xopc}`,
    };
  }
  for (const [engineName, requiredRange, currentVersion] of [
    ['extensionApi', manifest.engines.extensionApi, EXTENSION_API_VERSION],
    ['extensionUiApi', manifest.engines.extensionUiApi, EXTENSION_UI_API_VERSION],
  ] as const) {
    const result = checkExtensionApiCompatibility(requiredRange, currentVersion, engineName);
    if (result.parseWarning || !result.compatible) {
      return { ok: false, error: result.reason ?? `Incompatible engines.${engineName}` };
    }
  }

  if (!manifest.main) {
    return { ok: false, error: 'Extension manifest must declare main' };
  }

  if (!/\.(mjs|cjs|js)$/i.test(manifest.main)) {
    return {
      ok: false,
      error: `Extension main must point at built JavaScript (.js/.mjs/.cjs), got: ${manifest.main}`,
    };
  }

  // Validate main entry exists and stays inside the extension directory
  const mainFile = manifest.main;
  if (isAbsolute(mainFile)) {
    return { ok: false, error: `Extension main must be a relative path: ${mainFile}` };
  }
  let mainPath: string;
  try {
    mainPath = containedPath(sourceDir, resolve(sourceDir, mainFile));
  } catch {
    return { ok: false, error: `Main entry escapes extension directory: ${mainFile}` };
  }
  if (!existsSync(mainPath)) {
    return { ok: false, error: `Main entry not found: ${mainFile}` };
  }

  log.info(
    { extensionId, name: manifest?.name || extensionId, version: manifest?.version || packageJson?.version, targetDir },
    `Installing extension ${extensionId}`,
  );

  // Create target directory
  mkdirSync(targetDir, { recursive: true });

  // Copy files
  cpSync(sourceDir, targetDir, { recursive: true, force: true });

  // Install dependencies if package.json exists and has dependencies
  if (packageJson?.dependencies && Object.keys(packageJson.dependencies).length > 0) {
    log.info({ extensionId, targetDir }, 'Installing extension production dependencies');
    const depResult = await installExtensionProdDependencies(targetDir);
    if (depResult.ok === false) {
      rmSync(targetDir, { recursive: true, force: true });
      return { ok: false, error: depResult.error };
    }
  }

  const origin = resolve(extensionsDir) === resolve(resolveGlobalExtensionsDir()) ? 'global' : 'workspace';

  log.info({ extensionId, targetDir, origin }, `Extension ${extensionId} installed successfully`);

  return { ok: true, extensionId, targetDir, origin };
}

/**
 * Remove installed extension from all tiers
 */
export function removeExtension(
  extensionId: string,
  workspaceDir: string,
): { ok: boolean; removedFrom?: string; error?: string } {
  if (!isSafeExtensionId(extensionId)) {
    return { ok: false, error: `Invalid extension ID: ${extensionId}` };
  }

  // Try workspace first
  const workspaceDir_ = join(workspaceDir, '.extensions');
  const workspaceExtension = containedPath(workspaceDir_, join(workspaceDir_, extensionId));

  if (existsSync(workspaceExtension)) {
    try {
      rmSync(workspaceExtension, { recursive: true, force: true });
      return { ok: true, removedFrom: 'workspace' };
    } catch (error) {
      return {
        ok: false,
        error: `Failed to remove from workspace: ${error instanceof Error ? error.message : String(error)}`,
      };
    }
  }

  // Try global
  const globalDir = resolveGlobalExtensionsDir();
  const globalExtension = containedPath(globalDir, join(globalDir, extensionId));

  if (existsSync(globalExtension)) {
    try {
      rmSync(globalExtension, { recursive: true, force: true });
      return { ok: true, removedFrom: 'global' };
    } catch (error) {
      return {
        ok: false,
        error: `Failed to remove from global: ${error instanceof Error ? error.message : String(error)}`,
      };
    }
  }

  return { ok: false, error: `Extension not found: ${extensionId}` };
}

/**
 * List installed extensions from all tiers
 */
export function listAllExtensions(workspaceDir: string): ListedExtension[] {
  const extensions: ListedExtension[] = [];
  const seen = new Set<string>();

  // Priority 1: Workspace (highest)
  const workspaceExtensionsDir = join(workspaceDir, '.extensions');
  if (existsSync(workspaceExtensionsDir)) {
    for (const entry of readdirSync(workspaceExtensionsDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;

      const extensionDir = join(workspaceExtensionsDir, entry.name);
      const manifest = readManifest(extensionDir);

      if (manifest) {
        seen.add(entry.name);
        extensions.push({
          id: entry.name,
          name: manifest.name,
          version: manifest.version,
          path: extensionDir,
          origin: 'workspace',
        });
      }
    }
  }

  // Priority 2: Global
  const globalDir = resolveGlobalExtensionsDir();
  if (existsSync(globalDir)) {
    for (const entry of readdirSync(globalDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      if (seen.has(entry.name)) continue; // Skip if already in workspace

      const extensionDir = join(globalDir, entry.name);
      const manifest = readManifest(extensionDir);

      if (manifest) {
        seen.add(entry.name);
        extensions.push({
          id: entry.name,
          name: manifest.name,
          version: manifest.version,
          path: extensionDir,
          origin: 'global',
        });
      }
    }
  }

  // Priority 3: Bundled (lowest)
  const bundledDir = resolveBundledExtensionsDir();
  if (bundledDir && existsSync(bundledDir)) {
    for (const entry of readdirSync(bundledDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      if (seen.has(entry.name)) continue;

      const extensionDir = join(bundledDir, entry.name);
      const manifest = readManifest(extensionDir);

      if (manifest) {
        extensions.push({
          id: entry.name,
          name: manifest.name,
          version: manifest.version,
          path: extensionDir,
          origin: 'bundled',
        });
      }
    }
  }

  return extensions;
}

function readManifest(extensionDir: string): ExtensionManifest | null {
  const manifestPath = join(extensionDir, 'xopc.extension.json');

  if (!existsSync(manifestPath)) {
    // Try package.json
    const packagePath = join(extensionDir, 'package.json');
    if (existsSync(packagePath)) {
      try {
        const pkg = JSON.parse(readFileSync(packagePath, 'utf-8'));
        return {
          id: pkg.name,
          name: pkg.xopc?.extension?.name || pkg.name,
          version: pkg.version,
        };
      } catch {
        return null;
      }
    }
    return null;
  }

  try {
    return JSON.parse(readFileSync(manifestPath, 'utf-8')) as ExtensionManifest;
  } catch {
    return null;
  }
}
