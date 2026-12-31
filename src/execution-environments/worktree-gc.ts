import { lstat, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';

import { runProcess } from '../process/run-process.js';
import { getSqliteDatabase } from '../storage/sqlite/transaction.js';
import { createLogger } from '../utils/logger.js';
import { runGit } from './git.js';
import { LocalWorktreeManager } from './local-worktree-manager.js';
import { resolveExecutionWorktreesRoot } from './paths.js';
import { ExecutionEnvironmentStore } from './store.js';
import type { ExecutionEnvironment } from './types.js';
import { assertManagedWorktreePath } from './worktree-safety.js';

const log = createLogger('ExecutionEnvironment:GC');

export const DEFAULT_IDLE_WORKTREE_TTL_MS = 24 * 60 * 60 * 1_000;
export const DEFAULT_ERROR_WORKTREE_TTL_MS = 60 * 60 * 1_000;
export const DEFAULT_CHECKPOINT_REF_TTL_MS = 30 * 24 * 60 * 60 * 1_000;
const CHECKPOINT_REF_PREFIX = 'refs/xopc/checkpoints';

export interface WorktreeGcOptions {
  store?: ExecutionEnvironmentStore;
  manager?: LocalWorktreeManager;
  stateDir?: string;
  nowMs?: number;
  idleTtlMs?: number;
  errorTtlMs?: number;
  checkpointRefTtlMs?: number;
  dryRun?: boolean;
  projectId?: string;
  isConversationActive?: (conversationId: string) => boolean;
}

export interface WorktreeGcSweptItem {
  environmentId: string;
  rootPath: string;
  reason: 'idle_clean' | 'stale_error' | 'interrupted_deleting';
}

export interface WorktreeGcSkippedItem {
  environmentId: string;
  rootPath: string;
  reason: 'active_binding' | 'active_task' | 'dirty' | 'unmerged_commits' | 'recent';
}

export interface WorktreeGcResult {
  dryRun: boolean;
  swept: WorktreeGcSweptItem[];
  prunedOrphanDirs: string[];
  skipped: WorktreeGcSkippedItem[];
  prunedCheckpointRefs: number;
  errors: string[];
}

function getActiveTaskWorktreeIds(): Set<string> {
  const ids = new Set<string>();
  try {
    const db = getSqliteDatabase();
    const rows = db.prepare(`
      SELECT executor_ref_json AS executorRefJson
      FROM task_runs
      WHERE status IN ('queued', 'running', 'waiting', 'verifying')
        AND executor_ref_json LIKE '%worktreeEnvironmentId%'
    `).all() as Array<{ executorRefJson: string }>;
    for (const row of rows) {
      try {
        const ref = JSON.parse(row.executorRefJson) as { worktreeEnvironmentId?: unknown };
        if (typeof ref.worktreeEnvironmentId === 'string' && ref.worktreeEnvironmentId) {
          ids.add(ref.worktreeEnvironmentId);
        }
      } catch {
        // Ignore malformed executor_ref_json
      }
    }
  } catch {
    // task_runs table may not be initialized in narrow unit tests
  }
  return ids;
}

async function hasUnmergedWorktreeCommits(
  environment: ExecutionEnvironment,
  headSha: string | undefined,
): Promise<boolean> {
  if (!headSha || !environment.baseSha || !environment.repositoryRoot) return false;
  if (headSha === environment.baseSha) return false;
  try {
    const refsRaw = await runGit(environment.repositoryRoot, [
      'for-each-ref',
      `--contains=${headSha}`,
      '--format=%(refname)',
      'refs/heads',
      'refs/remotes',
    ]);
    const ownBranchRef = environment.branchRef ? `refs/heads/${environment.branchRef}` : null;
    const otherBranches = refsRaw
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((ref) => Boolean(ref) && ref !== ownBranchRef);
    return otherBranches.length === 0;
  } catch {
    // Fail safe: if Git cannot confirm reachability, keep the worktree.
    return true;
  }
}

export async function pruneStaleCheckpointRefs(
  repositoryRoot: string,
  options: { nowMs?: number; ttlMs?: number; dryRun?: boolean } = {},
): Promise<number> {
  const nowMs = options.nowMs ?? Date.now();
  const ttlMs = options.ttlMs ?? DEFAULT_CHECKPOINT_REF_TTL_MS;
  const cutoffSec = Math.floor((nowMs - ttlMs) / 1_000);

  let raw = '';
  try {
    raw = await runGit(repositoryRoot, [
      'for-each-ref',
      '--format=%(refname)\t%(committerdate:unix)',
      CHECKPOINT_REF_PREFIX,
    ]);
  } catch {
    return 0;
  }

  const staleRefs: string[] = [];
  for (const line of raw.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const [refName, tsRaw] = line.split('\t');
    const ts = Number.parseInt(tsRaw ?? '', 10);
    if (refName && refName.startsWith(`${CHECKPOINT_REF_PREFIX}/`) && Number.isFinite(ts) && ts > 0 && ts < cutoffSec) {
      staleRefs.push(refName);
    }
  }
  if (staleRefs.length === 0 || options.dryRun) {
    return staleRefs.length;
  }

  const stdinPayload = `${staleRefs.map((ref) => `delete ${ref}`).join('\n')}\n`;
  const result = await runProcess({
    program: 'git',
    args: ['update-ref', '--stdin'],
    cwd: repositoryRoot,
    input: stdinPayload,
    timeoutMs: 15_000,
    maxOutputBytes: 2 * 1024 * 1024,
    terminationPolicy: 'tree',
  });
  if (result.exitCode !== 0) {
    throw new Error(`git update-ref --stdin failed: ${result.stderr.trim()}`);
  }
  return staleRefs.length;
}

async function sweepOrphanWorktreeDirs(input: {
  stateDir?: string;
  knownIds: Set<string>;
  projectId?: string;
  nowMs: number;
  errorTtlMs: number;
  dryRun: boolean;
}): Promise<string[]> {
  const root = resolveExecutionWorktreesRoot(input.stateDir);
  const projectDirs = await readdir(root, { withFileTypes: true }).catch(() => []);
  const pruned: string[] = [];

  for (const projectEntry of projectDirs) {
    if (!projectEntry.isDirectory()) continue;
    if (input.projectId && projectEntry.name !== input.projectId) continue;
    const projectDir = join(root, projectEntry.name);
    const envDirs = await readdir(projectDir, { withFileTypes: true }).catch(() => []);
    for (const envEntry of envDirs) {
      if (!envEntry.isDirectory()) continue;
      if (input.knownIds.has(envEntry.name)) continue;
      const candidate = join(projectDir, envEntry.name);
      try {
        assertManagedWorktreePath(candidate, input.stateDir);
        const info = await lstat(candidate);
        if (info.isSymbolicLink() || !info.isDirectory()) continue;
        if (input.nowMs - info.mtimeMs < input.errorTtlMs) continue;

        // Never delete an orphan directory that has uncommitted Git changes.
        const dirty = await runGit(candidate, ['status', '--porcelain=v1', '-z', '--untracked-files=all'])
          .then((out) => out.length > 0)
          .catch(() => false);
        if (dirty) continue;

        if (!input.dryRun) {
          await rm(candidate, { recursive: true, force: true });
        }
        pruned.push(candidate);
      } catch {
        // Ignore entries failing safety validation or concurrent mutations.
      }
    }
  }
  return pruned;
}

/**
 * Conservatively reclaim stale, unbound, clean managed worktrees and expired checkpoint refs.
 * Never removes worktrees with active bindings, running tasks, uncommitted changes, or unmerged commits.
 */
export async function sweepStaleWorktrees(options: WorktreeGcOptions = {}): Promise<WorktreeGcResult> {
  const store = options.store ?? new ExecutionEnvironmentStore();
  const manager = options.manager ?? new LocalWorktreeManager({ store, stateDir: options.stateDir });
  const nowMs = options.nowMs ?? Date.now();
  const idleTtlMs = options.idleTtlMs ?? DEFAULT_IDLE_WORKTREE_TTL_MS;
  const errorTtlMs = options.errorTtlMs ?? DEFAULT_ERROR_WORKTREE_TTL_MS;
  const checkpointRefTtlMs = options.checkpointRefTtlMs ?? DEFAULT_CHECKPOINT_REF_TTL_MS;
  const dryRun = options.dryRun === true;

  const environments = store.list({
    ...(options.projectId ? { projectId: options.projectId } : {}),
    limit: 500,
  });
  const managedWorktrees = environments.filter((env) => env.kind === 'managed_worktree' && env.ownership === 'xopc_created');
  const activeTaskWorktreeIds = getActiveTaskWorktreeIds();

  const swept: WorktreeGcSweptItem[] = [];
  const skipped: WorktreeGcSkippedItem[] = [];
  const errors: string[] = [];
  const repositoryRoots = new Set<string>();
  const knownIds = new Set<string>();

  for (const env of environments) {
    knownIds.add(env.id);
    if (env.repositoryRoot) repositoryRoots.add(env.repositoryRoot);
  }

  for (const env of managedWorktrees) {
    const bindings = store.listBindings(env.id);
    if (bindings.length > 0) {
      skipped.push({ environmentId: env.id, rootPath: env.rootPath, reason: 'active_binding' });
      continue;
    }
    if (activeTaskWorktreeIds.has(env.id)) {
      skipped.push({ environmentId: env.id, rootPath: env.rootPath, reason: 'active_task' });
      continue;
    }

    const lastActivity = env.lastUsedAt ?? env.updatedAt ?? env.createdAt;
    const ageMs = nowMs - lastActivity;

    try {
      const inspection = await manager.inspect(env.id);
      if (inspection.dirty) {
        skipped.push({ environmentId: env.id, rootPath: env.rootPath, reason: 'dirty' });
        continue;
      }

      if (env.status === 'deleting') {
        if (ageMs < errorTtlMs) {
          skipped.push({ environmentId: env.id, rootPath: env.rootPath, reason: 'recent' });
          continue;
        }
        if (await hasUnmergedWorktreeCommits(env, inspection.headSha)) {
          skipped.push({ environmentId: env.id, rootPath: env.rootPath, reason: 'unmerged_commits' });
          continue;
        }
        if (!dryRun) {
          if (!inspection.rootExists && !inspection.registered) {
            store.transition({
              environmentId: env.id,
              expectedVersion: env.version,
              toStatus: 'deleted',
              reason: 'interrupted deletion retired',
            });
          } else {
            await manager.remove(env.id);
          }
        }
        swept.push({ environmentId: env.id, rootPath: env.rootPath, reason: 'interrupted_deleting' });
        continue;
      }

      if (env.status === 'error' || env.status === 'degraded') {
        if (ageMs < errorTtlMs) {
          skipped.push({ environmentId: env.id, rootPath: env.rootPath, reason: 'recent' });
          continue;
        }
        if (await hasUnmergedWorktreeCommits(env, inspection.headSha)) {
          skipped.push({ environmentId: env.id, rootPath: env.rootPath, reason: 'unmerged_commits' });
          continue;
        }
        if (!dryRun) {
          if (!inspection.rootExists && !inspection.registered) {
            const deleting = store.transition({
              environmentId: env.id,
              expectedVersion: env.version,
              toStatus: 'deleting',
              reason: 'stale error/degraded worktree cleanup',
            });
            store.transition({
              environmentId: env.id,
              expectedVersion: deleting.version,
              toStatus: 'deleted',
              reason: 'stale error/degraded worktree retired',
            });
          } else {
            await manager.remove(env.id);
          }
        }
        swept.push({ environmentId: env.id, rootPath: env.rootPath, reason: 'stale_error' });
        continue;
      }

      if (env.status !== 'ready') {
        skipped.push({ environmentId: env.id, rootPath: env.rootPath, reason: 'recent' });
        continue;
      }

      if (ageMs < idleTtlMs) {
        skipped.push({ environmentId: env.id, rootPath: env.rootPath, reason: 'recent' });
        continue;
      }
      if (await hasUnmergedWorktreeCommits(env, inspection.headSha)) {
        skipped.push({ environmentId: env.id, rootPath: env.rootPath, reason: 'unmerged_commits' });
        continue;
      }

      if (!dryRun) {
        await manager.remove(env.id);
      }
      swept.push({ environmentId: env.id, rootPath: env.rootPath, reason: 'idle_clean' });
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      errors.push(`${env.id}: ${msg}`);
      log.debug({ err: error, environmentId: env.id, path: env.rootPath }, `Worktree GC skipped ${env.id}: ${msg}`);
    }
  }

  const prunedOrphanDirs = await sweepOrphanWorktreeDirs({
    stateDir: options.stateDir,
    knownIds,
    projectId: options.projectId,
    nowMs,
    errorTtlMs,
    dryRun,
  });

  if (!dryRun && (swept.length > 0 || prunedOrphanDirs.length > 0)) {
    for (const repoRoot of repositoryRoots) {
      await runGit(repoRoot, ['worktree', 'prune']).catch(() => undefined);
    }
  }

  let prunedCheckpointRefs = 0;
  for (const repoRoot of repositoryRoots) {
    try {
      prunedCheckpointRefs += await pruneStaleCheckpointRefs(repoRoot, {
        nowMs,
        ttlMs: checkpointRefTtlMs,
        dryRun,
      });
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      errors.push(`checkpoint-prune(${repoRoot}): ${msg}`);
    }
  }

  if (!dryRun && (swept.length > 0 || prunedOrphanDirs.length > 0 || prunedCheckpointRefs > 0)) {
    log.info(
      {
        sweptCount: swept.length,
        prunedOrphanCount: prunedOrphanDirs.length,
        prunedCheckpointRefs,
        skippedCount: skipped.length,
      },
      `Worktree GC completed (swept=${swept.length}, orphans=${prunedOrphanDirs.length}, checkpoints=${prunedCheckpointRefs})`,
    );
  }

  return {
    dryRun,
    swept,
    prunedOrphanDirs,
    skipped,
    prunedCheckpointRefs,
    errors,
  };
}
