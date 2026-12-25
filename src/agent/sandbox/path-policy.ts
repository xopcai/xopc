/**
 * Path safety validation for sandbox isolation.
 *
 * Prevents path traversal to sensitive directories and detects symlink escape attempts.
 * Aligned with OpenClaw's validate-sandbox-security.ts blocked-path approach.
 */

import { lstatSync, realpathSync } from 'node:fs';
import { basename, dirname, isAbsolute, normalize, posix, resolve } from 'node:path';
import { homedir } from 'node:os';

import type { PathValidationResult } from './types.js';

// ---------------------------------------------------------------------------
// Blocked paths — system directories and credential stores
// ---------------------------------------------------------------------------

const BLOCKED_ABSOLUTE_PATHS: readonly string[] = [
  '/etc',
  '/proc',
  '/sys',
  '/dev',
  '/boot',
  '/root',
  '/run',
  '/var/run',
  // macOS equivalents
  '/private/etc',
  '/private/var/run',
  // Docker socket
  '/var/run/docker.sock',
  '/private/var/run/docker.sock',
  '/run/docker.sock',
];

const BLOCKED_HOME_SUBPATHS: readonly string[] = [
  '.ssh',
  '.aws',
  '.gnupg',
  '.docker',
  '.config',
  '.netrc',
  '.npmrc',
  '.cargo/credentials',
  '.kube',
  '.claude.json',
  'Library/Keychains',
];

const SAFE_ENV_TEMPLATE_RE = /(?:^|\/)\.env\.(?:example|sample|template|dist)$/i;
const BLOCKED_CREDENTIAL_FILE_RE = /(?:^|\/)(?:id_rsa|id_ed25519|id_ecdsa|id_dsa|auth\.json|credentials\.json|service-account[^/]*\.json|[^/]+\.(?:pem|key|p12|pfx))$/i;

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

function normalizePosixPath(raw: string): string {
  if (process.platform === 'win32' && /^[\\/]{2}[^\\/]/.test(raw)) {
    return normalize(raw).replace(/\\/g, '/');
  }
  const slashPath = raw.replace(/\\/g, '/');
  if (slashPath.startsWith('/')) {
    return posix.normalize(slashPath);
  }
  return normalize(raw).replace(/\\/g, '/');
}

function resolvePolicyPath(raw: string): string {
  if (process.platform === 'win32' && /^[\\/]{2}[^\\/]/.test(raw)) return resolve(raw);
  const slashPath = raw.replace(/\\/g, '/');
  if (slashPath.startsWith('/')) {
    return posix.normalize(slashPath);
  }
  return resolve(raw);
}

export function getBlockedPaths(): string[] {
  const blocked = new Set(BLOCKED_ABSOLUTE_PATHS.map(normalizePosixPath));

  const homes = new Set([
    homedir(),
    process.env.HOME,
    process.env.USERPROFILE,
  ].filter((home): home is string => Boolean(home && home !== '/')));
  for (const home of homes) {
    for (const sub of BLOCKED_HOME_SUBPATHS) {
      blocked.add(normalizePosixPath(resolvePolicyPath(`${home}/${sub}`)));
    }
  }

  for (const path of [process.env.XOPC_CONFIG_PATH, process.env.XOPC_CONFIG,
    ...['', '-wal', '-shm', '-journal'].map(suffix => process.env.XOPC_STATE_DIR
      ? resolve(process.env.XOPC_STATE_DIR, `xopc.db${suffix}`) : undefined)]) {
    if (!path) continue;
    const resolved = resolvePolicyPath(path);
    blocked.add(normalizePosixPath(resolved));
    try { blocked.add(normalizePosixPath(realpathSync(resolved))); } catch { /* Missing files remain lexically protected. */ }
  }
  return [...blocked];
}

/**
 * Check if `target` equals or is a descendant of `root`.
 */
function isPathInsideOrEqual(root: string, target: string, ignoreCase = false): boolean {
  const normalizedRoot = ignoreCase ? normalizePosixPath(root).toLowerCase() : normalizePosixPath(root);
  const normalizedTarget = ignoreCase ? normalizePosixPath(target).toLowerCase() : normalizePosixPath(target);
  if (normalizedTarget === normalizedRoot) return true;
  const prefix = normalizedRoot.endsWith('/') ? normalizedRoot : `${normalizedRoot}/`;
  return normalizedTarget.startsWith(prefix);
}

export function containsBlockedCredentialSegment(target: string): string | null {
  const path = normalizePosixPath(target);
  const normalized = process.platform === 'win32'
    ? path.toLowerCase().split('/').map(segment => segment.split(':', 1)[0].replace(/[. ]+$/, '')).join('/')
    : path;
  const lowerNormalized = normalized.toLowerCase();
  for (const sub of BLOCKED_HOME_SUBPATHS) {
    const prefix = `/${sub.replace(/\\/g, '/').toLowerCase()}`;
    if (lowerNormalized.endsWith(prefix) || lowerNormalized.includes(`${prefix}/`)) {
      return sub;
    }
  }
  if (/(?:^|\/)\.xopc(?:-dev)?\/(?:xopc\.json|xopc\.db(?:-[^/]*)?)(?:\/|$)/.test(lowerNormalized)) return '.xopc config/state';
  if (/(?:^|\/)\.env(?:\.[^/]*)?(?:\/|$)/.test(lowerNormalized) && !SAFE_ENV_TEMPLATE_RE.test(lowerNormalized)) return '.env';
  if (BLOCKED_CREDENTIAL_FILE_RE.test(normalized)) return 'credential/private key file';
  return null;
}

/**
 * Resolve symlinks by walking from the existing ancestor downward.
 * If the full path does not exist, resolve the deepest existing ancestor
 * and append the remaining segments — mirrors OpenClaw's approach.
 */
function resolveCanonicalPath(targetPath: string): string {
  try {
    return realpathSync(targetPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    // An existing dangling link must not be treated as a new regular file.
    try {
      if (lstatSync(targetPath).isSymbolicLink()) throw new Error('Unresolvable symbolic link');
    } catch (statError) {
      if ((statError as NodeJS.ErrnoException).code !== 'ENOENT') throw statError;
    }
    const parent = dirname(targetPath);
    if (parent === targetPath) throw error;
    return resolve(resolveCanonicalPath(parent), basename(targetPath));
  }
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Validate that a path does not escape into blocked system/credential directories.
 *
 * The check runs in two passes:
 *  1. Lexical: normalize the path and check against blocked prefixes.
 *  2. Canonical: resolve symlinks (or deepest existing ancestor) and re-check.
 *
 * When `allowedRoots` are provided, the path must additionally be inside at
 * least one of them (after canonical resolution).
 */
export function validatePath(
  rawPath: string,
  options?: {
    allowedRoots?: string[];
    extraBlockedPaths?: string[];
  },
): PathValidationResult {
  if (process.platform === 'win32' && /^[\\/]{2}[?.][\\/]/.test(rawPath)) {
    return { allowed: false, reason: 'Cannot operate on Windows device paths' };
  }
  if (!rawPath || !rawPath.trim()) {
    return { allowed: false, reason: 'Empty path' };
  }

  const resolved = resolvePolicyPath(rawPath);
  const target = normalizePosixPath(resolved);
  const blockedCredentialSegment = containsBlockedCredentialSegment(target);
  if (blockedCredentialSegment) {
    return { allowed: false, reason: `Path targets blocked directory: ${blockedCredentialSegment}` };
  }

  // Reject root mount
  if (target === '/' || target === '\\') {
    return { allowed: false, reason: 'Cannot operate on filesystem root' };
  }

  // --- Pass 1: lexical check ---
  const blockedPaths = [
    ...getBlockedPaths(),
    ...(options?.extraBlockedPaths?.map(normalizePosixPath) ?? []),
  ];

  const ignoreCase = process.platform === 'win32' || process.platform === 'darwin';
  for (const blocked of blockedPaths) {
    if (isPathInsideOrEqual(blocked, target, ignoreCase)) {
      return { allowed: false, reason: `Path targets blocked directory: ${blocked}` };
    }
    // Also block if the target *covers* a blocked path (e.g. mounting "/" covers "/etc")
    if (isPathInsideOrEqual(target, blocked, ignoreCase) && target !== blocked) {
      // Only block covering for very sensitive roots
      if (target === '/' || target === '/private') {
        return { allowed: false, reason: `Path covers blocked directory: ${blocked}` };
      }
    }
  }

  // --- Pass 2: canonical (symlink-resolved) check ---
  let canonical: string;
  try { canonical = resolveCanonicalPath(resolved); }
  catch { return { allowed: false, reason: 'Cannot safely resolve path' }; }
  const canonicalNormalized = normalizePosixPath(canonical);

  const canonicalCredential = containsBlockedCredentialSegment(canonicalNormalized);
  if (canonicalCredential) return { allowed: false, reason: `Path resolves to protected credential path: ${canonicalCredential}` };

  if (canonicalNormalized !== target) {
    for (const blocked of blockedPaths) {
      if (isPathInsideOrEqual(blocked, canonicalNormalized, ignoreCase)) {
        return {
          allowed: false,
          reason: `Path resolves (via symlink) to blocked directory: ${blocked}`,
        };
      }
    }
  }

  // --- Pass 3: allowed-roots enforcement ---
  if (options?.allowedRoots && options.allowedRoots.length > 0) {
    // Resolve roots the same way as the target so symlink prefixes (e.g. /home on macOS) match.
    let normalizedRoots: string[];
    try {
      normalizedRoots = options.allowedRoots.map((r) => normalizePosixPath(resolveCanonicalPath(resolvePolicyPath(r))));
    } catch { return { allowed: false, reason: 'Cannot safely resolve allowed roots' }; }
    const insideAllowedRoot = normalizedRoots.some((root) =>
      isPathInsideOrEqual(root, canonicalNormalized),
    );
    if (!insideAllowedRoot) {
      return {
        allowed: false,
        reason: `Path is outside allowed roots: ${normalizedRoots.join(', ')}`,
      };
    }
  }

  return { allowed: true, canonicalPath: canonicalNormalized };
}

/**
 * Validate a path specifically for file write/edit operations.
 * Adds protection for config files and profile system files.
 */
export function validateWritePath(
  rawPath: string,
  workspaceRoot: string,
  options?: { allowedRoots?: string[]; extraBlockedPaths?: string[] },
): PathValidationResult {
  // Resolve relative paths under workspace
  const resolvedPath = isAbsolute(rawPath) || rawPath.replace(/\\/g, '/').startsWith('/')
    ? rawPath
    : resolve(workspaceRoot, rawPath);

  // Config & Git hook/config write protection (blocks host-side Git hook execution escape)
  const configProtectedPatterns = [
    /\/\.xopc(?:-dev)?\/xopc\.json$/,
    /\/\.env$/,
    /\/\.env\.local$/,
    /\/\.env\.production$/,
    /\/\.git\/hooks(?:\/|$)/,
    /\/\.git\/config$/,
  ];

  const normalized = normalizePosixPath(resolvedPath);
  for (const pattern of configProtectedPatterns) {
    if (pattern.test(normalized)) {
      return { allowed: false, reason: `Cannot write to protected config file: ${normalized}` };
    }
  }

  const base = validatePath(resolvedPath, options);
  if (base.allowed && base.canonicalPath) {
    for (const pattern of configProtectedPatterns) {
      if (pattern.test(base.canonicalPath)) {
        return { allowed: false, reason: `Cannot write (via symlink) to protected config file: ${base.canonicalPath}` };
      }
    }
  }
  return base;
}
