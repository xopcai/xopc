import { readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';

/**
 * Shared exclusion rules for state-directory backup (`xopc backup`) and
 * Cloud Cell file synchronization (`restic` -> Tigris/S3).
 *
 * Keeping one source of truth prevents Local backup and Cloud Cell sync
 * from drifting when new transient directories or runtime files are added.
 */

/** Top-level directories omitted in both offline and online state backups. */
export const STATE_OMIT_TOP_LEVEL_DIRS = ['logs', 'cache', 'tools'] as const;

/** Additional top-level directories omitted during online backup and Cloud Cell sync. */
export const STATE_OMIT_ONLINE_TOP_LEVEL_DIRS = [
  'chrome-profiles',
  'browser-downloads',
  'browser-staging',
  '.cache',
  '.config',
  'tmp',
] as const;

/** Top-level transient runtime files omitted in backup and Cloud Cell sync. */
export const STATE_OMIT_TOP_LEVEL_FILES = [
  'pid',
  'status.json',
  'agent.sock',
  'update.lock',
  '.xopc-cell-initialized',
  '.xopc-cell-last-prune',
] as const;

export const STATE_OMIT_TOP_LEVEL_DIR_SET: ReadonlySet<string> = new Set(STATE_OMIT_TOP_LEVEL_DIRS);
export const STATE_OMIT_ONLINE_TOP_LEVEL_DIR_SET: ReadonlySet<string> = new Set(STATE_OMIT_ONLINE_TOP_LEVEL_DIRS);
export const STATE_OMIT_TOP_LEVEL_FILE_SET: ReadonlySet<string> = new Set(STATE_OMIT_TOP_LEVEL_FILES);

/**
 * Extra patterns excluded exclusively by Cloud Cell `restic` file sync:
 * - `xopc.db*` and `.xopc.db-litestream` are owned by Litestream (never duplicated into restic).
 * - `locks` and `lost+found` are runtime/filesystem-local directories that should not be snapshotted.
 * - `extensions/*\/node_modules` is platform-specific and rebuilt on startup if absent.
 * - Staging/trash temporary folders created mid-install.
 */
export const CLOUD_STATE_SYNC_EXTRA_EXCLUDES = [
  'xopc.db',
  'xopc.db-wal',
  'xopc.db-shm',
  'xopc.db-journal',
  'xopc.db.pre-upgrade-*.bak',
  '.xopc.db-litestream',
  'locks',
  'lost+found',
  'extensions/*/node_modules',
  'extensions/*/.local-app-*',
  'skills/.tmp-*',
  'skills/.trash-*',
] as const;

/**
 * Rebuildable language/build cache directories excluded strictly under `workspace/`
 * (both directly under `workspace` and at nested subdirectories) during Cloud Cell
 * `restic` file sync so user coding sessions do not blow up quiesce latency, local
 * Volume space, or object storage usage.
 */
const WORKSPACE_REBUILDABLE_CACHE_NAMES = [
  'node_modules',
  '.pnpm-store',
  '.venv',
  'venv',
  '__pycache__',
  '.pytest_cache',
  '.mypy_cache',
  '.ruff_cache',
  'target/debug',
  'target/release',
  '.next/cache',
  '.nuxt',
  '.turbo',
  '.parcel-cache',
  '.gradle',
  '.cache',
  'dist/.cache',
] as const;

export const WORKSPACE_REBUILDABLE_CACHE_EXCLUDES: readonly string[] = WORKSPACE_REBUILDABLE_CACHE_NAMES.flatMap(
  (rel) => [`workspace/${rel}`, `workspace/**/${rel}`],
);

/** Optional tenant-editable ignore file located inside `<stateDir>/workspace/`. */
export const WORKSPACE_SYNC_IGNORE_FILENAME = '.xopc-sync-ignore';

const MAX_WORKSPACE_IGNORE_BYTES = 32 * 1024;
const MAX_WORKSPACE_IGNORE_RULES = 500;

/** Sentinel filename written inside `XOPC_STATE_DIR` once cold-start restore or fresh init succeeds. */
export const CLOUD_CELL_STATE_INITIALIZED_MARKER = '.xopc-cell-initialized';

/** Local volume timestamp file tracking last successful `restic forget --prune` across hibernations. */
export const CLOUD_CELL_STATE_LAST_PRUNE_MARKER = '.xopc-cell-last-prune';

function normalizeStateDirPrefix(stateDir: string): string {
  return resolve(stateDir).replace(/\\/g, '/').replace(/\/+$/, '');
}

/**
 * Parse a tenant-provided `.xopc-sync-ignore` file into restic exclude patterns
 * strictly anchored under `<stateDir>/workspace/`.
 *
 * Lines with comments (`#`), empty lines, negation (`!`), NUL bytes, or `..` path
 * traversal segments are ignored so tenant rules cannot escape `workspace/`.
 */
export function parseTenantWorkspaceIgnorePatterns(raw: string, stateDir: string): string[] {
  const prefix = normalizeStateDirPrefix(stateDir);
  const bounded = raw.length > MAX_WORKSPACE_IGNORE_BYTES ? raw.slice(0, MAX_WORKSPACE_IGNORE_BYTES) : raw;
  const patterns: string[] = [];
  const seen = new Set<string>();

  for (const rawLine of bounded.split(/\r?\n/)) {
    if (patterns.length >= MAX_WORKSPACE_IGNORE_RULES) break;
    const line = rawLine.trim();
    if (!line || line.startsWith('#') || line.startsWith('!') || line.includes('\0')) continue;

    const normalized = line
      .replace(/\\/g, '/')
      .replace(/^(\.\/|\/)+/, '')
      .replace(/\/+$/, '');
    if (!normalized) continue;

    const segments = normalized.split('/');
    if (segments.some((seg) => seg === '..' || seg === '.')) continue;

    const anchored = `${prefix}/workspace/${normalized}`;
    if (!seen.has(anchored)) {
      seen.add(anchored);
      patterns.push(anchored);
    }
  }

  return patterns;
}

/**
 * Read `<stateDir>/workspace/.xopc-sync-ignore` when present.
 * Returns both parsed anchored patterns and the file mtimeMs for change detection.
 */
export function readTenantWorkspaceIgnorePatterns(stateDir: string): {
  patterns: string[];
  mtimeMs: number | null;
} {
  const ignorePath = join(resolve(stateDir), 'workspace', WORKSPACE_SYNC_IGNORE_FILENAME);
  try {
    const stat = statSync(ignorePath);
    if (!stat.isFile() || stat.size > MAX_WORKSPACE_IGNORE_BYTES) {
      return { patterns: [], mtimeMs: stat.isFile() ? Math.trunc(stat.mtimeMs) : null };
    }
    const raw = readFileSync(ignorePath, 'utf8');
    return {
      patterns: parseTenantWorkspaceIgnorePatterns(raw, stateDir),
      mtimeMs: Math.trunc(stat.mtimeMs),
    };
  } catch {
    return { patterns: [], mtimeMs: null };
  }
}

/**
 * Build a restic `--exclude-file` pattern list anchored to the absolute `stateDir` path.
 *
 * Restic always normalizes backup targets to absolute paths and anchors leading `/`
 * exclude patterns against the filesystem root. Prefixing every pattern with the
 * resolved `stateDir` guarantees that only top-level stateDir artifacts (such as
 * `/home/node/.xopc/logs`) are excluded while nested user workspace paths (such as
 * `/home/node/.xopc/workspace/my-project/logs`) are preserved.
 */
export function buildResticExcludePatterns(
  stateDir: string,
  extraWorkspaceIgnorePatterns: readonly string[] = [],
): string[] {
  const prefix = normalizeStateDirPrefix(stateDir);
  const patterns: string[] = [];
  const seen = new Set<string>();
  const push = (pattern: string) => {
    if (!seen.has(pattern)) {
      seen.add(pattern);
      patterns.push(pattern);
    }
  };

  for (const dir of STATE_OMIT_TOP_LEVEL_DIRS) {
    push(`${prefix}/${dir}`);
  }
  for (const dir of STATE_OMIT_ONLINE_TOP_LEVEL_DIRS) {
    push(`${prefix}/${dir}`);
  }
  for (const file of STATE_OMIT_TOP_LEVEL_FILES) {
    push(`${prefix}/${file}`);
  }
  for (const extra of CLOUD_STATE_SYNC_EXTRA_EXCLUDES) {
    push(`${prefix}/${extra}`);
  }
  for (const cachePattern of WORKSPACE_REBUILDABLE_CACHE_EXCLUDES) {
    push(`${prefix}/${cachePattern}`);
  }
  for (const custom of extraWorkspaceIgnorePatterns) {
    if (custom.startsWith(`${prefix}/workspace/`)) {
      push(custom);
    }
  }
  return patterns;
}

export function buildResticExcludeFileContent(
  stateDir: string,
  extraWorkspaceIgnorePatterns: readonly string[] = [],
): string {
  return `${buildResticExcludePatterns(stateDir, extraWorkspaceIgnorePatterns).join('\n')}\n`;
}
