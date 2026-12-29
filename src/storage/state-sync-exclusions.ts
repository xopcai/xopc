import { resolve } from 'node:path';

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
 * - `xopc.db*` is replicated continuously by Litestream (never duplicated into restic).
 * - `extensions/*\/node_modules` is platform-specific and rebuilt on startup if absent.
 * - Staging/trash temporary folders created mid-install.
 */
export const CLOUD_STATE_SYNC_EXTRA_EXCLUDES = [
  'xopc.db',
  'xopc.db-wal',
  'xopc.db-shm',
  'xopc.db-journal',
  'xopc.db.pre-upgrade-*.bak',
  'extensions/*/node_modules',
  'extensions/*/.local-app-*',
  'skills/.tmp-*',
  'skills/.trash-*',
] as const;

/** Sentinel filename written inside `XOPC_STATE_DIR` once cold-start restore or fresh init succeeds. */
export const CLOUD_CELL_STATE_INITIALIZED_MARKER = '.xopc-cell-initialized';

/** Local volume timestamp file tracking last successful `restic forget --prune` across hibernations. */
export const CLOUD_CELL_STATE_LAST_PRUNE_MARKER = '.xopc-cell-last-prune';

/**
 * Build a restic `--exclude-file` pattern list anchored to the absolute `stateDir` path.
 *
 * Restic always normalizes backup targets to absolute paths and anchors leading `/`
 * exclude patterns against the filesystem root. Prefixing every pattern with the
 * resolved `stateDir` guarantees that only top-level stateDir artifacts (such as
 * `/home/node/.xopc/logs`) are excluded while nested user workspace paths (such as
 * `/home/node/.xopc/workspace/my-project/logs`) are preserved.
 */
export function buildResticExcludePatterns(stateDir: string): string[] {
  const normalizedRoot = resolve(stateDir).replace(/\\/g, '/').replace(/\/+$/, '');
  const prefix = normalizedRoot || '';
  const patterns: string[] = [];
  for (const dir of STATE_OMIT_TOP_LEVEL_DIRS) {
    patterns.push(`${prefix}/${dir}`);
  }
  for (const dir of STATE_OMIT_ONLINE_TOP_LEVEL_DIRS) {
    patterns.push(`${prefix}/${dir}`);
  }
  for (const file of STATE_OMIT_TOP_LEVEL_FILES) {
    patterns.push(`${prefix}/${file}`);
  }
  for (const extra of CLOUD_STATE_SYNC_EXTRA_EXCLUDES) {
    patterns.push(`${prefix}/${extra}`);
  }
  return patterns;
}

export function buildResticExcludeFileContent(stateDir: string): string {
  return `${buildResticExcludePatterns(stateDir).join('\n')}\n`;
}
