import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { cp, mkdtemp, readdir, realpath, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative, resolve, sep } from 'node:path';

import { runProcessChecked } from '../../process/run-process.js';
import { prepareSafeToolEnv } from '../sandbox/sanitize-env-vars.js';

export interface WorkspaceCheckpointRecord {
  id: string;
  workspace: string;
  /** Non-empty when workspace is a subdirectory inside a larger Git repository (scoped checkpoint). */
  gitSubdir?: string;
  label: string;
  createdAt: number;
  kind: 'git-tree' | 'snapshot-dir';
  treeSha?: string;
  snapshotDir?: string;
  fileCount: number;
}

export interface WorkspaceCheckpointRestoreResult {
  restored: WorkspaceCheckpointRecord;
  safetyCheckpoint: WorkspaceCheckpointRecord;
  removedFiles: string[];
}

const MAX_CHECKPOINTS_PER_WORKSPACE = 24;
const GIT_TIMEOUT_MS = 30_000;
const SKIP_SNAPSHOT_DIRS = new Set(['.git', 'node_modules', '.next', '.nuxt', 'dist', 'build', '.venv', 'target']);

const checkpointStore = new Map<string, WorkspaceCheckpointRecord[]>();

async function canonicalWorkspace(workspace: string): Promise<string> {
  return realpath(workspace).catch(() => resolve(workspace));
}

async function runGitWithEnv(
  cwd: string,
  args: string[],
  extraEnv: Record<string, string> = {},
): Promise<string> {
  const result = await runProcessChecked({
    program: 'git',
    args: ['-c', 'core.fsmonitor=false', ...args],
    cwd,
    env: { ...prepareSafeToolEnv(process.env), ...extraEnv },
    timeoutMs: GIT_TIMEOUT_MS,
    maxOutputBytes: 16 * 1024 * 1024,
    terminationPolicy: 'tree',
  });
  if (result.outputTruncated) throw new Error('Git checkpoint output exceeded 16 MiB');
  return result.stdout;
}

async function detectGitRoot(workspace: string): Promise<string | undefined> {
  try {
    const out = await runGitWithEnv(workspace, ['rev-parse', '--show-toplevel']);
    const root = out.trim();
    return root ? await canonicalWorkspace(root) : undefined;
  } catch {
    return undefined;
  }
}

async function captureGitTree(gitRoot: string, subdir?: string): Promise<{ treeSha: string; fileCount: number }> {
  const tempDir = await mkdtemp(join(tmpdir(), 'xopc-cp-idx-'));
  const indexFile = join(tempDir, 'index');
  const pathspec = subdir ? ['--', subdir] : [];
  try {
    await runGitWithEnv(gitRoot, ['add', '-A', ...pathspec], { GIT_INDEX_FILE: indexFile });
    const treeSha = (await runGitWithEnv(gitRoot, ['write-tree'], { GIT_INDEX_FILE: indexFile })).trim();
    const filesOut = await runGitWithEnv(gitRoot, ['ls-tree', '-r', '--name-only', '-z', treeSha, ...pathspec]);
    const fileCount = filesOut.split('\0').filter(Boolean).length;
    return { treeSha, fileCount };
  } finally {
    await rm(tempDir, { recursive: true, force: true }).catch(() => {});
  }
}

async function listTrackedAndUntrackedWorkspaceFiles(gitRoot: string, subdir?: string): Promise<string[]> {
  const pathspec = subdir ? ['--', subdir] : [];
  const out = await runGitWithEnv(gitRoot, ['ls-files', '--cached', '--others', '--exclude-standard', '-z', ...pathspec]);
  return [...new Set(out.split('\0').filter(Boolean))];
}

async function copyWorkspaceSnapshot(srcDir: string, dstDir: string): Promise<number> {
  let count = 0;
  const walk = async (rel: string) => {
    const current = rel ? join(srcDir, rel) : srcDir;
    const entries = await readdir(current, { withFileTypes: true });
    for (const entry of entries) {
      if (SKIP_SNAPSHOT_DIRS.has(entry.name)) continue;
      const entryRel = rel ? join(rel, entry.name) : entry.name;
      const srcPath = join(srcDir, entryRel);
      const dstPath = join(dstDir, entryRel);
      if (entry.isDirectory()) {
        await walk(entryRel);
      } else if (entry.isFile()) {
        const info = await stat(srcPath);
        if (info.size > 5 * 1024 * 1024) continue;
        await cp(srcPath, dstPath, { force: true });
        count += 1;
      }
    }
  };
  await walk('');
  return count;
}

function saveCheckpointRecord(workspaceKey: string, record: WorkspaceCheckpointRecord): void {
  const list = checkpointStore.get(workspaceKey) ?? [];
  list.push(record);
  while (list.length > MAX_CHECKPOINTS_PER_WORKSPACE) {
    const evicted = list.shift();
    if (evicted?.snapshotDir) {
      void rm(evicted.snapshotDir, { recursive: true, force: true }).catch(() => {});
    }
  }
  checkpointStore.set(workspaceKey, list);
}

/**
 * Create a lightweight, zero-history-footprint checkpoint of the current workspace.
 * For Git repos, writes an isolated Git tree object via a temporary GIT_INDEX_FILE
 * (never mutating `.git/index`, `HEAD`, or `git stash`).
 */
export async function createWorkspaceCheckpoint(
  workspace: string,
  label = 'checkpoint',
): Promise<WorkspaceCheckpointRecord> {
  const root = await canonicalWorkspace(workspace);
  const gitRoot = await detectGitRoot(root);
  const id = `cp_${randomUUID().slice(0, 8)}`;
  const cleanLabel = label.trim().slice(0, 120) || 'checkpoint';

  if (gitRoot) {
    const relSubdir = relative(gitRoot, root);
    const gitSubdir = relSubdir && relSubdir !== '.' && !relSubdir.startsWith(`..${sep}`)
      ? relSubdir.split(sep).join('/')
      : undefined;
    const { treeSha, fileCount } = await captureGitTree(gitRoot, gitSubdir);
    const record: WorkspaceCheckpointRecord = {
      id,
      workspace: gitRoot,
      ...(gitSubdir ? { gitSubdir } : {}),
      label: cleanLabel,
      createdAt: Date.now(),
      kind: 'git-tree',
      treeSha,
      fileCount,
    };
    saveCheckpointRecord(root, record);
    return record;
  }

  const snapshotDir = await mkdtemp(join(tmpdir(), 'xopc-cp-dir-'));
  const fileCount = await copyWorkspaceSnapshot(root, snapshotDir);
  const record: WorkspaceCheckpointRecord = {
    id,
    workspace: root,
    label: cleanLabel,
    createdAt: Date.now(),
    kind: 'snapshot-dir',
    snapshotDir,
    fileCount,
  };
  saveCheckpointRecord(root, record);
  return record;
}

export async function listWorkspaceCheckpoints(workspace: string): Promise<WorkspaceCheckpointRecord[]> {
  const root = await canonicalWorkspace(workspace);
  return [...(checkpointStore.get(root) ?? [])];
}

/** Fast synchronous lookup for compaction anchors (no git subprocess or disk I/O). */
export function listWorkspaceCheckpointsSync(workspace: string): WorkspaceCheckpointRecord[] {
  const resolved = resolve(workspace);
  const direct = checkpointStore.get(resolved);
  if (direct) return [...direct];
  for (const [key, list] of checkpointStore) {
    if (key === resolved || key.endsWith(resolved)) return [...list];
  }
  return [];
}

async function resolveCheckpoint(workspace: string, checkpointId: string): Promise<{ key: string; record: WorkspaceCheckpointRecord }> {
  const root = await canonicalWorkspace(workspace);
  const list = checkpointStore.get(root) ?? [];
  const record = list.find(item => item.id === checkpointId.trim());
  if (!record) {
    throw new Error(`Checkpoint not found: ${checkpointId}. Use workspace_checkpoint(action="list") to inspect available checkpoints.`);
  }
  return { key: root, record };
}

export async function diffWorkspaceCheckpoint(
  workspace: string,
  checkpointId: string,
  maxChars = 60_000,
): Promise<{ checkpoint: WorkspaceCheckpointRecord; diff: string; truncated: boolean }> {
  const { record } = await resolveCheckpoint(workspace, checkpointId);
  if (record.kind === 'git-tree' && record.treeSha) {
    const current = await captureGitTree(record.workspace, record.gitSubdir);
    if (current.treeSha === record.treeSha) {
      return { checkpoint: record, diff: '', truncated: false };
    }
    const pathspec = record.gitSubdir ? ['--', record.gitSubdir] : [];
    const raw = await runGitWithEnv(record.workspace, [
      'diff', '--no-ext-diff', '--no-textconv', '--binary', record.treeSha, current.treeSha, ...pathspec,
    ]);
    return {
      checkpoint: record,
      diff: raw.slice(0, maxChars),
      truncated: raw.length > maxChars,
    };
  }
  return {
    checkpoint: record,
    diff: '(Diff preview is only available for Git workspaces; restore is still supported for directory snapshots.)',
    truncated: false,
  };
}

/**
 * Restore the workspace to a previously saved checkpoint.
 * Automatically creates a `pre-restore` safety checkpoint first so any restore can be undone.
 */
export async function restoreWorkspaceCheckpoint(
  workspace: string,
  checkpointId: string,
): Promise<WorkspaceCheckpointRestoreResult> {
  const { key, record } = await resolveCheckpoint(workspace, checkpointId);
  const safetyCheckpoint = await createWorkspaceCheckpoint(
    key,
    `pre-restore(${record.id})`,
  );

  if (record.kind === 'git-tree' && record.treeSha) {
    const pathspec = record.gitSubdir ? ['--', record.gitSubdir] : [];
    const targetFilesOut = await runGitWithEnv(record.workspace, ['ls-tree', '-r', '--name-only', '-z', record.treeSha, ...pathspec]);
    const targetFiles = new Set(targetFilesOut.split('\0').filter(Boolean));
    const currentFiles = await listTrackedAndUntrackedWorkspaceFiles(record.workspace, record.gitSubdir);

    const removedFiles: string[] = [];
    for (const relFile of currentFiles) {
      if (targetFiles.has(relFile)) continue;
      const abs = resolve(record.workspace, relFile);
      const relCheck = relative(key, abs);
      if (relCheck === '..' || relCheck.startsWith(`..${sep}`)) continue;
      if (existsSync(abs)) {
        await rm(abs, { force: true });
        removedFiles.push(relFile);
      }
    }

    const tempDir = await mkdtemp(join(tmpdir(), 'xopc-cp-restore-'));
    const indexFile = join(tempDir, 'index');
    try {
      await runGitWithEnv(record.workspace, ['read-tree', record.treeSha], { GIT_INDEX_FILE: indexFile });
      // `record.treeSha` was written from a temp index scoped to `record.gitSubdir` (when set),
      // so `-a -f` restores strictly the files captured in that tree without touching sibling paths.
      await runGitWithEnv(record.workspace, ['checkout-index', '-a', '-f'], { GIT_INDEX_FILE: indexFile });
    } finally {
      await rm(tempDir, { recursive: true, force: true }).catch(() => {});
    }

    return { restored: record, safetyCheckpoint, removedFiles };
  }

  if (record.kind === 'snapshot-dir' && record.snapshotDir && existsSync(record.snapshotDir)) {
    // Non-Git fallback: remove current non-skipped files and copy back snapshot.
    const removedFiles: string[] = [];
    const currentEntries = await readdir(record.workspace, { withFileTypes: true });
    for (const entry of currentEntries) {
      if (SKIP_SNAPSHOT_DIRS.has(entry.name)) continue;
      await rm(join(record.workspace, entry.name), { recursive: true, force: true });
      removedFiles.push(entry.name);
    }
    await copyWorkspaceSnapshot(record.snapshotDir, record.workspace);
    return { restored: record, safetyCheckpoint, removedFiles };
  }

  throw new Error(`Checkpoint data for ${record.id} is no longer available.`);
}

export async function clearWorkspaceCheckpoints(workspace?: string): Promise<void> {
  const keys = workspace
    ? [await canonicalWorkspace(workspace)]
    : [...checkpointStore.keys()];
  for (const key of keys) {
    const list = checkpointStore.get(key) ?? [];
    for (const item of list) {
      if (item.snapshotDir) {
        await rm(item.snapshotDir, { recursive: true, force: true }).catch(() => {});
      }
    }
    checkpointStore.delete(key);
  }
}
