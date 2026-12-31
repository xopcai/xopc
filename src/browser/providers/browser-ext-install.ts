/**
 * Install bundled Chrome extension artifacts into {resolveBinDir()}/browser-ext/.
 * Fixed path — gateway upgrades overwrite in place so Chrome sideload paths stay stable.
 */

import {
  accessSync,
  constants,
  existsSync,
  chmodSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFile, readdir, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import AdmZip from 'adm-zip';

import type { Config } from '../../config/schema.js';
import { PACKAGE_VERSION } from '../../package-version.js';
import { resolveBinDir, resolveConfigPath, resolveStateDir } from '../../config/paths.js';
import { resolvePackageRoot } from '../../infra/update-check.js';
import { writeTextAtomic } from '../../infra/write-file-atomic.js';
import { createLogger } from '../../utils/logger.js';
import { assertCacheDir } from '../cache-dir-policy.js';
import {
  resolveBrowserExtensionId,
  resolveBrowserNativeHostName,
} from '../native-messaging-host.js';

const log = createLogger('BrowserExtInstall');

const META_FILENAME = '.meta.json';
const STAGING_MAX_AGE_MS = 60 * 60 * 1000;
const INSTALLED_ARTIFACT_NAMES = ['manifest.json', 'dist', 'icons', '_locales'] as const;

export const BROWSER_EXT_REQUIRED_FILES = [
  'manifest.json',
  'dist/background.js',
  'dist/sidepanel.html',
  '_locales/en/messages.json',
  '_locales/zh_CN/messages.json',
] as const;

export type BrowserExtBundledFrom = 'npm-dist' | 'git-dev' | 'electron-asar' | 'env-override';

export interface BrowserExtInstallMeta {
  xopcVersion: string;
  manifestVersion: string;
  contentHash: string;
  source: 'bundled';
  bundledFrom: BrowserExtBundledFrom;
  installedAt: string;
  installPath: string;
}

export interface BrowserExtDoctor {
  bundledAvailable: boolean;
  installed: boolean;
  xopcVersion: string;
  installedVersion?: string;
  manifestVersion?: string;
  extensionDir?: string;
  cacheDir: string;
  needsRefresh: boolean;
  needsChromeReload?: boolean;
  bundledFrom?: BrowserExtBundledFrom;
  runtimeExtensionVersion?: string;
  nativeHost: BrowserNativeHostInstallResult;
}

export interface EnsureBrowserExtResult {
  extensionDir: string;
  xopcVersion: string;
  copied: boolean;
}

export interface BrowserExtensionArchive {
  filename: string;
  data: Buffer;
}

export interface BrowserNativeHostInstallResult {
  installed: boolean;
  manifestPaths: string[];
  reason?: string;
}

function moduleDir(): string {
  return dirname(fileURLToPath(import.meta.url));
}

/** Validate a directory contains a loadable extension tree. */
export function validateBrowserExtLayout(dir: string): boolean {
  return BROWSER_EXT_REQUIRED_FILES.every((rel) => existsSync(join(dir, rel)));
}

export function browserExtContentHash(dir: string): string {
  const hash = createHash('sha256');
  const collectFiles = (relativeDir: string): string[] => readdirSync(join(dir, relativeDir), { withFileTypes: true })
    .flatMap((entry) => {
      const relativePath = join(relativeDir, entry.name);
      return entry.isDirectory() ? collectFiles(relativePath) : [relativePath];
    });
  const relativePaths = [
    'manifest.json',
    ...collectFiles('dist'),
    ...collectFiles('icons'),
    ...collectFiles('_locales'),
  ].sort();
  for (const relativePath of relativePaths) {
    hash.update(relativePath);
    hash.update(readFileSync(join(dir, relativePath)));
  }
  return hash.digest('hex');
}

function readManifestVersion(dir: string): string | undefined {
  try {
    const raw = readFileSync(join(dir, 'manifest.json'), 'utf8');
    const parsed = JSON.parse(raw) as { version?: unknown };
    return typeof parsed.version === 'string' ? parsed.version : undefined;
  } catch {
    return undefined;
  }
}

async function readMeta(metaPath: string): Promise<BrowserExtInstallMeta | null> {
  try {
    const raw = await readFile(metaPath, 'utf8');
    const parsed = JSON.parse(raw) as BrowserExtInstallMeta;
    if (
      parsed
      && typeof parsed === 'object'
      && typeof parsed.xopcVersion === 'string'
      && typeof parsed.manifestVersion === 'string'
      && typeof parsed.contentHash === 'string'
      && parsed.source === 'bundled'
      && typeof parsed.installPath === 'string'
    ) {
      return parsed;
    }
    return null;
  } catch {
    return null;
  }
}

function browserExtRoot(cacheDir: string): string {
  return join(cacheDir, 'browser-ext');
}

function resolveMetaPath(cacheDir: string): string {
  return join(browserExtRoot(cacheDir), META_FILENAME);
}

/** Resolve the installed extension directory (fixed `browser-ext/` root). */
export function resolveInstalledExtensionPath(
  cacheDir: string,
  _meta: BrowserExtInstallMeta | null,
): string | null {
  const root = browserExtRoot(cacheDir);
  if (validateBrowserExtLayout(root)) {
    return root;
  }

  return null;
}

function walkAncestorsForGitDevBundled(start: string): string | null {
  let dir = start;
  for (let i = 0; i < 12; i++) {
    const candidate = join(dir, 'packages/browser-ext');
    if (validateBrowserExtLayout(candidate)) {
      return candidate;
    }
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}

/**
 * Resolve the bundled extension source directory (read-only).
 */
export async function resolveBundledBrowserExtDir(): Promise<{
  dir: string;
  bundledFrom: BrowserExtBundledFrom;
} | null> {
  const envOverride = process.env.XOPC_BROWSER_EXT_BUNDLED_ROOT?.trim();
  if (envOverride && validateBrowserExtLayout(envOverride)) {
    return { dir: envOverride, bundledFrom: 'env-override' };
  }

  const fromModule = join(moduleDir(), '../../../browser-ext');
  if (validateBrowserExtLayout(fromModule)) {
    const root = await resolvePackageRoot();
    const bundledFrom: BrowserExtBundledFrom =
      process.versions.electron && root && root.includes('app.asar') ? 'electron-asar' : 'npm-dist';
    return { dir: fromModule, bundledFrom };
  }

  const gitDev = walkAncestorsForGitDevBundled(moduleDir());
  if (gitDev) {
    return { dir: gitDev, bundledFrom: 'git-dev' };
  }

  const root = await resolvePackageRoot();
  if (root) {
    const distBundled = join(root, 'dist/browser-ext');
    if (validateBrowserExtLayout(distBundled)) {
      const bundledFrom: BrowserExtBundledFrom =
        process.versions.electron && root.includes('app.asar') ? 'electron-asar' : 'npm-dist';
      return { dir: distBundled, bundledFrom };
    }
  }

  return null;
}

/** Build a portable archive for installing the bundled extension on another computer. */
export async function createBrowserExtensionArchive(): Promise<BrowserExtensionArchive> {
  const bundled = await resolveBundledBrowserExtDir();
  if (!bundled) {
    throw new Error('Bundled browser extension not found. Reinstall or rebuild xopc.');
  }
  const root = 'xopc-browser-extension';
  const zip = new AdmZip();
  zip.addLocalFile(join(bundled.dir, 'manifest.json'), root);
  zip.addLocalFolder(join(bundled.dir, 'dist'), `${root}/dist`);
  zip.addLocalFolder(join(bundled.dir, 'icons'), `${root}/icons`);
  return {
    filename: `xopc-browser-extension-${PACKAGE_VERSION}.zip`,
    data: zip.toBuffer(),
  };
}

export function computeNeedsRefresh(params: {
  force?: boolean;
  bundledManifestVersion: string;
  bundledContentHash: string;
  installedPath: string | null;
  meta: BrowserExtInstallMeta | null;
}): boolean {
  if (params.force) return true;
  if (!params.installedPath || !validateBrowserExtLayout(params.installedPath)) return true;

  const installedManifest = readManifestVersion(params.installedPath);
  if (!installedManifest || installedManifest !== params.bundledManifestVersion) return true;

  if (browserExtContentHash(params.installedPath) !== params.bundledContentHash) return true;

  if (!params.meta || params.meta.xopcVersion !== PACKAGE_VERSION || params.meta.contentHash !== params.bundledContentHash) return true;

  return false;
}

async function cleanupStaleStaging(root: string): Promise<void> {
  if (!existsSync(root)) return;
  let entries: string[];
  try {
    entries = await readdir(root);
  } catch {
    return;
  }
  const now = Date.now();
  for (const name of entries) {
    if (!name.startsWith('.staging-')) continue;
    const full = join(root, name);
    try {
      const st = statSync(full);
      if (now - st.mtimeMs > STAGING_MAX_AGE_MS) {
        await rm(full, { recursive: true, force: true });
      }
    } catch {
      /* */
    }
  }
}

function removeInstalledArtifacts(root: string): void {
  for (const name of INSTALLED_ARTIFACT_NAMES) {
    const full = join(root, name);
    if (existsSync(full)) {
      rmSync(full, { recursive: true, force: true });
    }
  }
}

function promoteStagingToRoot(stagingDir: string, root: string): void {
  removeInstalledArtifacts(root);
  for (const name of readdirSync(stagingDir)) {
    renameSync(join(stagingDir, name), join(root, name));
  }
  rmSync(stagingDir, { recursive: true, force: true });
  if (!validateBrowserExtLayout(root)) {
    throw new Error('Bundled browser extension copy failed validation');
  }
}

/** Copy one bundled file (read/write works when src is inside Electron app.asar). */
function copyBundledFile(src: string, dest: string): void {
  mkdirSync(dirname(dest), { recursive: true });
  writeFileSync(dest, readFileSync(src));
}

const BROWSER_EXT_ICON_FILES = ['icon-16.png', 'icon-32.png', 'icon-48.png', 'icon-128.png'] as const;

function copyBundledDirectory(src: string, dest: string): void {
  mkdirSync(dest, { recursive: true });
  for (const entry of readdirSync(src, { withFileTypes: true })) {
    const sourcePath = join(src, entry.name);
    const destinationPath = join(dest, entry.name);
    if (entry.isDirectory()) copyBundledDirectory(sourcePath, destinationPath);
    else copyBundledFile(sourcePath, destinationPath);
  }
}

function copyBundledTree(src: string, dest: string): void {
  mkdirSync(dest, { recursive: true });
  copyBundledFile(join(src, 'manifest.json'), join(dest, 'manifest.json'));
  copyBundledDirectory(join(src, 'dist'), join(dest, 'dist'));
  copyBundledDirectory(join(src, '_locales'), join(dest, '_locales'));
  for (const icon of BROWSER_EXT_ICON_FILES) {
    const iconSrc = join(src, 'icons', icon);
    if (existsSync(iconSrc)) {
      copyBundledFile(iconSrc, join(dest, 'icons', icon));
    }
  }
  if (!validateBrowserExtLayout(dest)) {
    throw new Error('Bundled browser extension copy failed validation');
  }
}

export async function browserExtDoctor(opts?: {
  cacheDir?: string;
  runtimeExtensionVersion?: string;
}): Promise<BrowserExtDoctor> {
  const resolvedCache = opts?.cacheDir?.trim()
    ? assertCacheDir(opts.cacheDir)
    : resolveBinDir();
  const cacheDir = resolvedCache || resolveBinDir();

  const bundled = await resolveBundledBrowserExtDir();
  const bundledManifestVersion = bundled ? readManifestVersion(bundled.dir) : undefined;
  const bundledContentHash = bundled ? browserExtContentHash(bundled.dir) : undefined;
  const meta = await readMeta(resolveMetaPath(cacheDir));
  const installedPath = resolveInstalledExtensionPath(cacheDir, meta);

  const needsRefresh = bundled
    ? computeNeedsRefresh({
        force: false,
        bundledManifestVersion: bundledManifestVersion ?? PACKAGE_VERSION,
        bundledContentHash: bundledContentHash!,
        installedPath,
        meta,
      })
    : false;

  const installed = Boolean(installedPath) && !needsRefresh;
  const manifestVersion = installedPath ? readManifestVersion(installedPath) : undefined;

  let needsChromeReload: boolean | undefined;
  const runtimeVer = opts?.runtimeExtensionVersion?.trim();
  if (runtimeVer && manifestVersion && runtimeVer !== manifestVersion) {
    needsChromeReload = true;
  }

  return {
    bundledAvailable: Boolean(bundled),
    installed,
    xopcVersion: PACKAGE_VERSION,
    installedVersion: meta?.xopcVersion,
    manifestVersion,
    extensionDir: installedPath ?? undefined,
    cacheDir,
    needsRefresh,
    needsChromeReload,
    bundledFrom: bundled?.bundledFrom,
    runtimeExtensionVersion: runtimeVer,
    nativeHost: browserNativeHostDoctor(),
  };
}

export async function ensureBrowserExtensionArtifacts(opts?: {
  force?: boolean;
  cacheDir?: string;
}): Promise<EnsureBrowserExtResult> {
  const resolvedCache = opts?.cacheDir?.trim()
    ? assertCacheDir(opts.cacheDir)
    : resolveBinDir();
  const cacheDir = resolvedCache || resolveBinDir();

  const bundled = await resolveBundledBrowserExtDir();
  if (!bundled) {
    throw new Error(
      'Bundled browser extension not found. Reinstall xopc or run from a built checkout (pnpm run build).',
    );
  }

  const bundledManifestVersion = readManifestVersion(bundled.dir) ?? PACKAGE_VERSION;
  const bundledContentHash = browserExtContentHash(bundled.dir);
  const root = browserExtRoot(cacheDir);
  mkdirSync(root, { recursive: true });
  await cleanupStaleStaging(root);

  const meta = await readMeta(resolveMetaPath(cacheDir));
  const installedPath = resolveInstalledExtensionPath(cacheDir, meta);
  const needsRefresh = computeNeedsRefresh({
    force: opts?.force,
    bundledManifestVersion,
    bundledContentHash,
    installedPath,
    meta,
  });

  const extensionDir = root;

  if (!needsRefresh && installedPath) {
    return {
      extensionDir: installedPath,
      xopcVersion: PACKAGE_VERSION,
      copied: false,
    };
  }

  const stagingDir = join(root, `.staging-${process.pid}`);

  if (existsSync(stagingDir)) {
    rmSync(stagingDir, { recursive: true, force: true });
  }
  copyBundledTree(bundled.dir, stagingDir);
  promoteStagingToRoot(stagingDir, root);

  const nextMeta: BrowserExtInstallMeta = {
    xopcVersion: PACKAGE_VERSION,
    manifestVersion: bundledManifestVersion,
    contentHash: bundledContentHash,
    source: 'bundled',
    bundledFrom: bundled.bundledFrom,
    installedAt: new Date().toISOString(),
    installPath: extensionDir,
  };
  await writeTextAtomic(resolveMetaPath(cacheDir), JSON.stringify(nextMeta, null, 2));

  log.info(
    { extensionDir, xopcVersion: PACKAGE_VERSION, bundledFrom: bundled.bundledFrom },
    'Browser extension artifacts installed',
  );

  return {
    extensionDir,
    xopcVersion: PACKAGE_VERSION,
    copied: true,
  };
}

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

const WINDOWS_NATIVE_HOST_BROWSERS = [
  'Google\\Chrome',
  'Chromium',
  'Microsoft\\Edge',
  'BraveSoftware\\Brave-Browser',
] as const;

function windowsNativeHostKeys(hostName: string): string[] {
  return WINDOWS_NATIVE_HOST_BROWSERS.map(
    (browser) => `HKCU\\Software\\${browser}\\NativeMessagingHosts\\${hostName}`,
  );
}

function runNativeHostRegistry(args: string[]): string {
  return execFileSync('reg.exe', args, { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
}

function windowsRegisteredNativeManifests(hostName: string): string[] {
  return [...new Set(windowsNativeHostKeys(hostName).flatMap((key) => {
    try {
      const output = runNativeHostRegistry(['query', key, '/ve', '/reg:32']);
      const path = output.match(/REG_SZ\s+([^\r\n]+)/)?.[1]?.trim();
      return path ? [path] : [];
    } catch {
      return [];
    }
  }))];
}

function batchQuote(value: string): string {
  if (/["\r\n\0]/.test(value)) throw new Error('Invalid path in Windows native host launcher');
  return `"${value.replaceAll('%', '%%')}"`;
}

export function browserNativeManifestDirectories(
  platform: NodeJS.Platform = process.platform,
  home = process.env.HOME || process.env.USERPROFILE || '',
): string[] {
  if (!home) return [];
  if (platform === 'darwin') {
    return [
      join(home, 'Library/Application Support/Google/Chrome/NativeMessagingHosts'),
      join(home, 'Library/Application Support/Google/ChromeForTesting/NativeMessagingHosts'),
      join(home, 'Library/Application Support/Chromium/NativeMessagingHosts'),
      join(home, 'Library/Application Support/Microsoft Edge/NativeMessagingHosts'),
      join(home, 'Library/Application Support/BraveSoftware/Brave-Browser/NativeMessagingHosts'),
    ];
  }
  if (platform === 'linux') {
    return [
      join(home, '.config/google-chrome/NativeMessagingHosts'),
      join(home, '.config/google-chrome-for-testing/NativeMessagingHosts'),
      join(home, '.config/chromium/NativeMessagingHosts'),
      join(home, '.config/microsoft-edge/NativeMessagingHosts'),
      join(home, '.config/BraveSoftware/Brave-Browser/NativeMessagingHosts'),
    ];
  }
  return [];
}

export function browserNativeHostDoctor(
  platform: NodeJS.Platform = process.platform,
  home = process.env.HOME || process.env.USERPROFILE || '',
): BrowserNativeHostInstallResult {
  const hostName = resolveBrowserNativeHostName();
  const extensionId = resolveBrowserExtensionId();
  const directories = browserNativeManifestDirectories(platform, home);
  if (platform !== 'win32' && directories.length === 0) {
    return {
      installed: false,
      manifestPaths: [],
      reason: 'Automatic local Gateway discovery is supported on Windows, macOS and Linux',
    };
  }
  const candidates = platform === 'win32'
    ? windowsRegisteredNativeManifests(hostName)
    : directories.map((directory) => join(directory, `${hostName}.json`));
  const manifestPaths = candidates
    .filter((manifestPath) => {
      try {
        const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as {
          name?: unknown;
          path?: unknown;
          allowed_origins?: unknown;
        };
        if (typeof manifest.path === 'string' && platform !== 'win32') accessSync(manifest.path, constants.X_OK);
        return manifest.name === hostName
          && typeof manifest.path === 'string'
          && existsSync(manifest.path)
          && Array.isArray(manifest.allowed_origins)
          && manifest.allowed_origins.includes(`chrome-extension://${extensionId}/`);
      } catch {
        return false;
      }
    });
  return {
    installed: manifestPaths.length > 0,
    manifestPaths,
    ...(manifestPaths.length === 0 ? { reason: 'Browser native enrollment host is not installed' } : {}),
  };
}

/** Install the local-only bootstrap host used to discover and pair with a Gateway. */
export async function installBrowserNativeMessagingHost(opts?: {
  cacheDir?: string;
  cliPath?: string;
  nodePath?: string;
  tsxCliPath?: string;
  platform?: NodeJS.Platform;
  home?: string;
  configPath?: string;
  stateDir?: string;
}): Promise<BrowserNativeHostInstallResult> {
  const platform = opts?.platform ?? process.platform;
  const directories = browserNativeManifestDirectories(platform, opts?.home);
  if (platform !== 'win32' && directories.length === 0) {
    return { installed: false, manifestPaths: [], reason: 'Automatic local Gateway discovery is supported on Windows, macOS and Linux' };
  }

  const cliPath = opts?.cliPath ?? process.argv[1];
  if (!cliPath) throw new Error('Unable to resolve the xopc CLI entry point');
  const executablePath = opts?.nodePath ?? process.execPath;
  let executableArgs = [cliPath, 'browser', 'extension', 'native-host'];
  if (cliPath.endsWith('.ts')) {
    const tsxPath = opts?.tsxCliPath ?? join(process.cwd(), 'node_modules', 'tsx', 'dist', 'cli.mjs');
    if (!existsSync(tsxPath)) {
      throw new Error('Unable to install the browser native host in development: the tsx CLI entry was not found');
    }
    // Chrome starts native hosts with a minimal PATH. Invoke the real tsx CLI
    // module through the absolute Node executable instead of relying on the
    // package-manager shim or its `#!/usr/bin/env node` fallback.
    executableArgs = [realpathSync(tsxPath), ...executableArgs];
  }
  const cacheDir = opts?.cacheDir?.trim() ? assertCacheDir(opts.cacheDir) : resolveBinDir();
  const hostPath = join(cacheDir || resolveBinDir(), platform === 'win32' ? 'browser-native-host.cmd' : 'browser-native-host');
  mkdirSync(dirname(hostPath), { recursive: true });
  const stateDir = opts?.stateDir ?? resolveStateDir();
  const configPath = opts?.configPath ?? resolveConfigPath();
  const wrapper = platform === 'win32'
    ? [
      '@echo off',
      'setlocal DisableDelayedExpansion',
      'chcp 65001 >nul',
      'set "ELECTRON_RUN_AS_NODE=1"',
      `set ${batchQuote(`XOPC_STATE_DIR=${stateDir}`)}`,
      `set ${batchQuote(`XOPC_CONFIG_PATH=${configPath}`)}`,
      'set "XOPC_LOG_CONSOLE=false"',
      `${batchQuote(executablePath)} ${executableArgs.map(batchQuote).join(' ')}`,
      'exit /b %errorlevel%',
      '',
    ].join('\r\n')
    : `#!/bin/sh\nexec env ELECTRON_RUN_AS_NODE=1 XOPC_STATE_DIR=${shellQuote(stateDir)} XOPC_CONFIG_PATH=${shellQuote(configPath)} XOPC_LOG_CONSOLE=false ${shellQuote(executablePath)} ${executableArgs.map(shellQuote).join(' ')}\n`;
  await writeTextAtomic(hostPath, wrapper);
  if (platform !== 'win32') chmodSync(hostPath, 0o755);

  const hostName = resolveBrowserNativeHostName();
  const extensionId = resolveBrowserExtensionId();
  const manifest = JSON.stringify({
    name: hostName,
    description: 'xopc local browser pairing bootstrap',
    path: hostPath,
    type: 'stdio',
    allowed_origins: [`chrome-extension://${extensionId}/`],
  }, null, 2);
  const manifestPaths: string[] = [];
  for (const directory of platform === 'win32' ? [dirname(hostPath)] : directories) {
    mkdirSync(directory, { recursive: true });
    const manifestPath = join(directory, `${hostName}.json`);
    await writeTextAtomic(manifestPath, manifest);
    manifestPaths.push(manifestPath);
  }
  if (platform === 'win32') {
    try {
      for (const key of windowsNativeHostKeys(hostName)) {
        runNativeHostRegistry(['add', key, '/ve', '/t', 'REG_SZ', '/d', manifestPaths[0]!, '/f', '/reg:32']);
      }
    } catch (error) {
      return { installed: false, manifestPaths, reason: `Windows native host registration failed: ${error instanceof Error ? error.message : String(error)}` };
    }
  }
  return { installed: true, manifestPaths };
}

/** Gateway startup hook: install/repair extension artifacts and its local enrollment host. */
export async function ensureBrowserExtensionOnStartup(config: Config | undefined): Promise<void> {
  if (config?.browser.enabled === false || config?.browser.driver.kind !== 'extension') return;
  await ensureBrowserExtensionArtifacts();
  if (
    process.env.XOPC_SKIP_BROWSER_NATIVE_HOST_INSTALL === '1'
    || (process.env.XOPC_ENV === 'dev' && process.env.XOPC_DEV_ENABLE_BROWSER_NATIVE_HOST !== '1')
  ) {
    log.info('Skipping browser native enrollment host registration in dev mode');
    return;
  }
  const nativeHost = await installBrowserNativeMessagingHost();
  if (!nativeHost.installed) {
    log.warn({ reason: nativeHost.reason }, 'Browser native enrollment host was not installed');
  }
}

export async function readInstalledExtensionDir(cacheDir?: string): Promise<string | null> {
  const dir = cacheDir?.trim() ? assertCacheDir(cacheDir) : resolveBinDir();
  const resolved = dir || resolveBinDir();
  const meta = await readMeta(resolveMetaPath(resolved));
  return resolveInstalledExtensionPath(resolved, meta);
}

export type BrowserExtensionOpenAction = 'chrome' | 'folder' | 'both';

type ExtensionManagerBrowser = 'chrome' | 'edge';

interface ExtensionManagerTarget {
  browser: ExtensionManagerBrowser;
  executablePath: string;
  url: string;
}

function spawnDetached(command: string, args: readonly string[]): void {
  const child = spawn(command, [...args], { stdio: 'ignore', detached: true });
  child.on('error', (err) => {
    log.error({ err, command, phase: 'open_browser_install_ui' }, `Unable to open browser setup: ${err.message}`);
  });
  child.unref();
}

function windowsExtensionManagerCandidates(env: NodeJS.ProcessEnv): ExtensionManagerTarget[] {
  const programFiles = [env.PROGRAMFILES, env['PROGRAMFILES(X86)'], env.LOCALAPPDATA].filter(
    (path): path is string => Boolean(path?.trim()),
  );
  const candidates: ExtensionManagerTarget[] = [];

  for (const root of programFiles) {
    candidates.push({
      browser: 'chrome',
      executablePath: join(root, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      url: 'chrome://extensions/',
    });
  }
  for (const root of programFiles) {
    candidates.push({
      browser: 'edge',
      executablePath: join(root, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      url: 'edge://extensions/',
    });
  }

  return candidates;
}

export function resolveWindowsExtensionManager(
  env: NodeJS.ProcessEnv = process.env,
): ExtensionManagerTarget | null {
  return windowsExtensionManagerCandidates(env).find(({ executablePath }) => existsSync(executablePath)) ?? null;
}

async function openBrowserExtensionManager(): Promise<{
  browser: ExtensionManagerBrowser;
  url: string;
  openedDirectly: boolean;
}> {
  const { openBrowserInternalPage } = await import('../managed-chrome/native-chrome-attach.js');
  const opened = await openBrowserInternalPage({ pagePath: 'extensions/' });
  return {
    browser: opened.brand === 'edge' ? 'edge' : 'chrome',
    url: opened.url,
    openedDirectly: opened.openedDirectly,
  };
}

function revealFolderInFileManager(dir: string): void {
  if (process.platform === 'darwin') {
    spawnDetached('open', [dir]);
    return;
  }
  if (process.platform === 'win32') {
    spawnDetached('explorer', [dir]);
    return;
  }
  spawnDetached('xdg-open', [dir]);
}

/**
 * Open the compatible browser's extension manager and/or reveal the installed extension folder
 * on the gateway host.
 */
export async function openBrowserExtensionInstallUi(opts: {
  action: BrowserExtensionOpenAction;
  cacheDir?: string;
}): Promise<{
  extensionDir: string;
  browser?: ExtensionManagerBrowser;
  url?: string;
  openedDirectly?: boolean;
}> {
  const doctor = await browserExtDoctor({ cacheDir: opts.cacheDir });
  const dir = doctor.extensionDir;
  if (!dir) {
    throw new Error('Extension not installed. Run xopc browser extension install first.');
  }

  let browser: ExtensionManagerBrowser | undefined;
  let url: string | undefined;
  let openedDirectly: boolean | undefined;
  if (opts.action === 'chrome' || opts.action === 'both') {
    const opened = await openBrowserExtensionManager();
    browser = opened.browser;
    url = opened.url;
    openedDirectly = opened.openedDirectly;
  }
  if (opts.action === 'folder' || opts.action === 'both') {
    revealFolderInFileManager(dir);
  }

  return { extensionDir: dir, browser, url, openedDirectly };
}
