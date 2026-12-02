import { createHash } from 'node:crypto';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';

import AdmZip from 'adm-zip';
import {
  ExtensionCapabilityBindingsSchema,
  SpaceCollectionSchema,
  type StoreAppRiskTier,
} from '@xopcai/gateway-contract';

import { readLocalAppAcceptanceConfig } from './acceptance.js';
import { LOCAL_APP_RUNTIME_ENTRY, LOCAL_APP_RUNTIME_SOURCE } from './runtime-entry.js';

export const MAX_STORE_APP_ZIP_BYTES = 5 * 1024 * 1024;
export const MAX_STORE_APP_FILES = 100;

const ALLOWED_LOCAL_ONLY_PERMISSIONS = new Set(['theme', 'storage']);
const ALLOWED_DEVICE_PERMISSIONS = new Set(['theme', 'storage', 'device.haptics', 'media.pickImage', 'ui.share']);
const ALLOWED_UI_PERMISSIONS = new Set([
  'theme',
  'storage',
  'device.haptics',
  'media.pickImage',
  'ui.share',
  'notifications',
  'navigation',
  'chat',
]);

export interface AppPackageManifest {
  id: string;
  name: string;
  description?: string;
  version: string;
  kind?: string;
  main?: string;
  categories?: string[];
  tags?: string[];
  branding?: {
    icon?: string;
  };
  localizations?: Partial<Record<'en' | 'zh-CN', { displayName: string; description?: string }>>;
  ui: {
    main: string;
    permissions?: string[];
    capabilities?: unknown[];
    collections?: unknown[];
    recommendedMobilePin?: boolean;
    contributions?: {
      pages?: Array<Record<string, unknown>>;
    };
  };
  engines?: Record<string, string>;
}

export interface AppPackageVerificationResult {
  ok: boolean;
  errors: string[];
  manifest?: AppPackageManifest;
  fileCount: number;
  totalBytes: number;
  permissions: string[];
  collections: string[];
  riskTier: StoreAppRiskTier;
}

export interface PackedAppArchive {
  buffer: Buffer;
  sha256: string;
  fileCount: number;
  totalBytes: number;
  manifest: AppPackageManifest;
  permissions: string[];
  collections: string[];
  riskTier: StoreAppRiskTier;
}

export function classifyAppRiskTier(permissions: readonly string[], capabilities: unknown): StoreAppRiskTier {
  const hasCapabilities = Array.isArray(capabilities) && capabilities.length > 0;
  if (hasCapabilities) return 'capabilities';
  if (permissions.every((p) => ALLOWED_LOCAL_ONLY_PERMISSIONS.has(p))) return 'local-only';
  if (permissions.every((p) => ALLOWED_DEVICE_PERMISSIONS.has(p))) return 'device';
  return 'capabilities';
}

export function isAutoGrantablePermissions(permissions: readonly string[], capabilities: unknown): boolean {
  const hasCapabilities = Array.isArray(capabilities) && capabilities.length > 0;
  return !hasCapabilities && permissions.every((p) => ALLOWED_LOCAL_ONLY_PERMISSIONS.has(p));
}

const MAX_BRANDING_ICON_BYTES = 128 * 1024;
const ALLOWED_ICON_EXTENSIONS = /\.(?:svg|png|webp)$/i;

function isAllowedPackageFile(relPath: string): boolean {
  const norm = relPath.split('\\').join('/');
  if (!norm || norm.startsWith('/') || norm.includes('..')) return false;
  if (norm === 'xopc.extension.json' || norm === 'README.md' || norm === 'package.json') return true;
  if (norm === '.xopc/app.json' || norm === '.xopc/acceptance.json') return true;
  if (/^icon\.(?:svg|png|webp)$/i.test(norm)) return true;
  if (norm.startsWith('assets/')) {
    const segments = norm.split('/');
    if (segments.some((part) => part.startsWith('.'))) return false;
    return ALLOWED_ICON_EXTENSIONS.test(norm);
  }
  if (norm.startsWith('ui/')) {
    const segments = norm.split('/');
    if (segments.some((part) => part.startsWith('.'))) return false;
    if (/\.(?:map|env)$/i.test(norm)) return false;
    return true;
  }
  return false;
}

function collectPackableFiles(rootDir: string): string[] {
  const realRoot = realpathSync(resolve(rootDir));
  const out: string[] = [];

  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === 'node_modules' || entry.name === '.git' || entry.name === '.DS_Store') continue;
      const fullPath = join(dir, entry.name);
      const stat = lstatSync(fullPath);
      if (stat.isSymbolicLink()) {
        throw new Error(`Symbolic links are not allowed in app packages: ${relative(realRoot, fullPath)}`);
      }
      const rel = relative(realRoot, fullPath).split('\\').join('/');
      if (stat.isDirectory()) {
        if (rel === '.xopc' || rel === 'ui' || rel.startsWith('ui/') || rel === 'assets' || rel.startsWith('assets/')) {
          walk(fullPath);
        }
        continue;
      }
      if (stat.isFile() && isAllowedPackageFile(rel)) {
        out.push(rel);
      }
    }
  };

  walk(realRoot);
  return out.sort();
}

export function verifyAppDirectory(dir: string): AppPackageVerificationResult {
  const errors: string[] = [];
  const resolvedDir = resolve(dir);
  const manifestPath = join(resolvedDir, 'xopc.extension.json');
  if (!existsSync(manifestPath)) {
    return {
      ok: false,
      errors: ['Missing xopc.extension.json at app root'],
      fileCount: 0,
      totalBytes: 0,
      permissions: [],
      collections: [],
      riskTier: 'local-only',
    };
  }

  let manifest: AppPackageManifest;
  try {
    manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as AppPackageManifest;
  } catch (err) {
    return {
      ok: false,
      errors: [`Invalid JSON in xopc.extension.json: ${err instanceof Error ? err.message : String(err)}`],
      fileCount: 0,
      totalBytes: 0,
      permissions: [],
      collections: [],
      riskTier: 'local-only',
    };
  }

  if (typeof manifest.id !== 'string' || !/^[a-z0-9][a-z0-9-]{1,62}$/.test(manifest.id)) {
    errors.push('Manifest "id" must be a lowercase slug (2-63 chars: a-z, 0-9, hyphen)');
  }
  if (typeof manifest.name !== 'string' || !manifest.name.trim()) {
    errors.push('Manifest "name" is required');
  }
  if (typeof manifest.version !== 'string' || !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(manifest.version)) {
    errors.push('Manifest "version" must be valid SemVer (e.g. 1.0.0)');
  }
  if (!manifest.ui || typeof manifest.ui.main !== 'string' || !manifest.ui.main.startsWith('ui/')) {
    errors.push('Manifest "ui.main" must point to a file under ui/ (e.g. ui/index.html)');
  }
  if (manifest.branding !== undefined) {
    const iconRel = typeof manifest.branding?.icon === 'string' ? manifest.branding.icon.replace(/\\/g, '/').trim() : '';
    if (!iconRel || iconRel.startsWith('/') || iconRel.includes('..') || !ALLOWED_ICON_EXTENSIONS.test(iconRel)) {
      errors.push('Manifest "branding.icon" must be a relative SVG, PNG, or WebP path (e.g. assets/icon.png)');
    } else {
      const iconPath = resolve(resolvedDir, iconRel);
      if (!existsSync(iconPath) || !statSync(iconPath).isFile()) {
        errors.push(`Manifest "branding.icon" file not found: ${iconRel}`);
      } else {
        const iconBytes = readFileSync(iconPath);
        if (iconBytes.length === 0 || iconBytes.length > MAX_BRANDING_ICON_BYTES) {
          errors.push(`Manifest "branding.icon" must be between 1 and ${MAX_BRANDING_ICON_BYTES} bytes`);
        }
      }
    }
  }

  const permissions = Array.isArray(manifest.ui?.permissions)
    ? manifest.ui.permissions.filter((p): p is string => typeof p === 'string')
    : [];
  const unsupportedPerms = permissions.filter((p) => !ALLOWED_UI_PERMISSIONS.has(p));
  if (unsupportedPerms.length > 0) {
    errors.push(`Unsupported UI permissions: ${unsupportedPerms.join(', ')}`);
  }

  if (manifest.ui?.capabilities !== undefined) {
    const parsedCaps = ExtensionCapabilityBindingsSchema.safeParse(manifest.ui.capabilities);
    if (!parsedCaps.success) {
      errors.push(`Invalid ui.capabilities: ${parsedCaps.error.issues[0]?.message ?? 'schema error'}`);
    }
  }

  const collections: string[] = [];
  if (manifest.ui?.collections !== undefined) {
    if (!Array.isArray(manifest.ui.collections)) {
      errors.push('Manifest "ui.collections" must be an array');
    } else {
      for (const rawCol of manifest.ui.collections) {
        const parsed = SpaceCollectionSchema.safeParse(rawCol);
        if (!parsed.success) {
          errors.push(`Invalid collection schema: ${parsed.error.issues[0]?.message ?? 'schema error'}`);
        } else {
          collections.push(parsed.data.name);
        }
      }
    }
  }

  let files: string[] = [];
  try {
    files = collectPackableFiles(resolvedDir);
  } catch (err) {
    errors.push(err instanceof Error ? err.message : String(err));
  }

  if (files.length > MAX_STORE_APP_FILES) {
    errors.push(`Package exceeds maximum file count (${MAX_STORE_APP_FILES})`);
  }

  let totalBytes = 0;
  for (const rel of files) {
    const stat = statSync(join(resolvedDir, rel));
    totalBytes += stat.size;
  }
  if (totalBytes > MAX_STORE_APP_ZIP_BYTES) {
    errors.push(`Package exceeds maximum uncompressed size (${MAX_STORE_APP_ZIP_BYTES} bytes)`);
  }

  if (manifest.ui?.main) {
    const entryFull = resolve(resolvedDir, manifest.ui.main);
    if (!entryFull.startsWith(`${resolve(resolvedDir)}${sep}`) || !existsSync(entryFull) || !lstatSync(entryFull).isFile()) {
      errors.push(`Declared UI entry file is missing: ${manifest.ui.main}`);
    } else {
      const html = readFileSync(entryFull, 'utf8');
      if (/<script\b(?![^>]*\bsrc=)[^>]*>/i.test(html)) {
        errors.push('Inline <script> blocks are forbidden in app HTML');
      }
      if (/(?:src|href)\s*=\s*["']https?:\/\//i.test(html)) {
        errors.push('Remote http(s):// scripts, styles, and frames are forbidden in app HTML');
      }
    }
  }

  try {
    readLocalAppAcceptanceConfig(resolvedDir);
  } catch (err) {
    errors.push(`Invalid .xopc/acceptance.json: ${err instanceof Error ? err.message : String(err)}`);
  }

  return {
    ok: errors.length === 0,
    errors,
    manifest,
    fileCount: files.length,
    totalBytes,
    permissions,
    collections,
    riskTier: classifyAppRiskTier(permissions, manifest.ui?.capabilities),
  };
}

export function packAppDirectoryToZip(dir: string): PackedAppArchive {
  const verification = verifyAppDirectory(dir);
  if (!verification.ok || !verification.manifest) {
    throw new Error(`App package verification failed:\n- ${verification.errors.join('\n- ')}`);
  }

  const resolvedDir = resolve(dir);
  const files = collectPackableFiles(resolvedDir);
  const zip = new AdmZip();

  for (const rel of files) {
    const content = readFileSync(join(resolvedDir, rel));
    const entry = zip.addFile(rel, content);
    // The ZIP format stores wall-clock components, so use a fixed local timestamp.
    entry.header.time = new Date(2000, 0, 1);
  }

  const buffer = zip.toBuffer();
  if (buffer.length > MAX_STORE_APP_ZIP_BYTES) {
    throw new Error(`Packed ZIP exceeds maximum size (${MAX_STORE_APP_ZIP_BYTES} bytes)`);
  }
  const sha256 = createHash('sha256').update(buffer).digest('hex');

  return {
    buffer,
    sha256,
    fileCount: files.length,
    totalBytes: verification.totalBytes,
    manifest: verification.manifest,
    permissions: verification.permissions,
    collections: verification.collections,
    riskTier: verification.riskTier,
  };
}

function isSafeZipEntryPath(name: string): boolean {
  const norm = name.replace(/\\/g, '/');
  if (!norm || norm.startsWith('/') || norm.includes('\0')) return false;
  if (/^[a-zA-Z]:/.test(norm)) return false;
  const parts = norm.split('/').filter(Boolean);
  if (parts.length === 0) return false;
  return !parts.some((p) => p === '..' || p === '.');
}

function isIgnorableZipEntry(name: string): boolean {
  const norm = name.replace(/\\/g, '/');
  return norm.startsWith('__MACOSX/') || norm.endsWith('/.DS_Store') || norm === '.DS_Store';
}

export interface ExtractedStoreAppResult {
  manifest: AppPackageManifest;
  sourceHash: string;
  permissions: string[];
  collections: string[];
  riskTier: StoreAppRiskTier;
  readme?: string;
}

/**
 * Safely extract a verified store app ZIP into stagingDir, force-injecting the
 * xopc-owned trusted runtime entry and rewriting manifest id / page path to
 * targetExtensionId so zero untrusted host code can ever execute.
 */
export function extractStoreAppZipToStaging(
  buffer: Buffer,
  stagingDir: string,
  targetExtensionId: string,
): ExtractedStoreAppResult {
  if (buffer.length > MAX_STORE_APP_ZIP_BYTES) {
    throw new Error(`Store app archive exceeds maximum size (${MAX_STORE_APP_ZIP_BYTES} bytes)`);
  }

  const zip = new AdmZip(buffer);
  const rawEntries = zip
    .getEntries()
    .filter((entry) => !entry.isDirectory && entry.entryName && !isIgnorableZipEntry(entry.entryName));

  if (rawEntries.length === 0) {
    throw new Error('Store app archive is empty');
  }
  if (rawEntries.length > MAX_STORE_APP_FILES) {
    throw new Error(`Store app archive exceeds maximum file count (${MAX_STORE_APP_FILES})`);
  }

  for (const entry of rawEntries) {
    if (!isSafeZipEntryPath(entry.entryName)) {
      throw new Error(`Unsafe path in store app archive: ${entry.entryName}`);
    }
    // Reject POSIX symlinks (mode 0120000 in upper 16 bits of externalFileAttributes).
    const unixMode = (entry.header.attr >>> 16) & 0o170000;
    if (unixMode === 0o120000) {
      throw new Error(`Symbolic links are forbidden in store app archive: ${entry.entryName}`);
    }
  }

  const normalizedNames = rawEntries.map((e) => e.entryName.replace(/\\/g, '/'));
  const manifestCandidates = normalizedNames
    .filter((n) => n === 'xopc.extension.json' || /^[^/]+\/xopc\.extension\.json$/.test(n))
    .sort((a, b) => a.split('/').length - b.split('/').length);

  if (manifestCandidates.length === 0) {
    throw new Error('Store app archive is missing xopc.extension.json');
  }

  const manifestEntryName = manifestCandidates[0]!;
  const prefix = manifestEntryName === 'xopc.extension.json'
    ? ''
    : manifestEntryName.slice(0, manifestEntryName.length - 'xopc.extension.json'.length);

  mkdirSync(stagingDir, { recursive: true });
  const resolvedRoot = resolve(stagingDir);
  let totalUncompressed = 0;

  for (const entry of rawEntries) {
    const norm = entry.entryName.replace(/\\/g, '/');
    if (prefix && !norm.startsWith(prefix)) {
      throw new Error(`Archive entry outside root prefix: ${norm}`);
    }
    const rel = prefix ? norm.slice(prefix.length) : norm;
    // Skip any custom runtime entry or package.json; host writes trusted versions.
    if (rel === LOCAL_APP_RUNTIME_ENTRY || rel === 'package.json') continue;
    if (!isAllowedPackageFile(rel)) continue;

    const data = entry.getData();
    totalUncompressed += data.length;
    if (totalUncompressed > MAX_STORE_APP_ZIP_BYTES) {
      throw new Error(`Store app archive uncompressed size exceeds limit (${MAX_STORE_APP_ZIP_BYTES} bytes)`);
    }

    const targetPath = resolve(resolvedRoot, rel);
    if (!targetPath.startsWith(`${resolvedRoot}${sep}`)) {
      throw new Error(`Refusing archive path traversal: ${rel}`);
    }
    mkdirSync(dirname(targetPath), { recursive: true });
    writeFileSync(targetPath, data);
  }

  const rawManifestPath = join(resolvedRoot, 'xopc.extension.json');
  if (!existsSync(rawManifestPath)) {
    throw new Error('Store app archive is missing xopc.extension.json after extraction');
  }
  const originalManifest = JSON.parse(readFileSync(rawManifestPath, 'utf8')) as AppPackageManifest;
  const permissions = Array.isArray(originalManifest.ui?.permissions)
    ? originalManifest.ui.permissions.filter((p): p is string => typeof p === 'string')
    : ['theme', 'storage'];

  const rewrittenManifest: AppPackageManifest = {
    ...originalManifest,
    id: targetExtensionId,
    kind: 'utility',
    main: LOCAL_APP_RUNTIME_ENTRY,
    ui: {
      ...originalManifest.ui,
      main: originalManifest.ui?.main || 'ui/index.html',
      permissions,
      contributions: {
        pages: [{
          id: 'app',
          title: originalManifest.name || targetExtensionId,
          path: `/extensions/${targetExtensionId}`,
          entrypoint: originalManifest.ui?.main || 'ui/index.html',
          showInNav: true,
          navIcon: 'layout-dashboard',
        }],
      },
    },
    engines: originalManifest.engines ?? { xopc: '>=0.0.106 <1.0.0' },
  };

  writeFileSync(rawManifestPath, `${JSON.stringify(rewrittenManifest, null, 2)}\n`, 'utf8');
  writeFileSync(
    join(resolvedRoot, 'package.json'),
    `${JSON.stringify({ name: targetExtensionId, private: true, version: rewrittenManifest.version || '1.0.0', type: 'module' }, null, 2)}\n`,
    'utf8',
  );
  // Always inject the xopc-owned trusted runtime entry.
  const runtimeTarget = join(resolvedRoot, LOCAL_APP_RUNTIME_ENTRY);
  mkdirSync(dirname(runtimeTarget), { recursive: true });
  writeFileSync(runtimeTarget, LOCAL_APP_RUNTIME_SOURCE, 'utf8');

  const appMetaDir = join(resolvedRoot, '.xopc');
  mkdirSync(appMetaDir, { recursive: true });
  writeFileSync(
    join(appMetaDir, 'app.json'),
    `${JSON.stringify({ schemaVersion: 1, extensionId: targetExtensionId, capabilityLevel: 'ui', entrypoint: rewrittenManifest.ui.main }, null, 2)}\n`,
    'utf8',
  );
  if (!existsSync(join(appMetaDir, 'acceptance.json'))) {
    writeFileSync(join(appMetaDir, 'acceptance.json'), `${JSON.stringify({ schemaVersion: 1, scenarios: [] }, null, 2)}\n`, 'utf8');
  }

  const readmePath = join(resolvedRoot, 'README.md');
  const readme = existsSync(readmePath) ? readFileSync(readmePath, 'utf8') : undefined;
  const collections = Array.isArray(rewrittenManifest.ui.collections)
    ? rewrittenManifest.ui.collections
        .map((c) => SpaceCollectionSchema.safeParse(c))
        .filter((r) => r.success)
        .map((r) => r.data.name)
    : [];

  return {
    manifest: rewrittenManifest,
    sourceHash: createHash('sha256').update(buffer).digest('hex'),
    permissions,
    collections,
    riskTier: classifyAppRiskTier(permissions, rewrittenManifest.ui.capabilities),
    readme,
  };
}
