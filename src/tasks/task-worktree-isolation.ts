import { createLogger } from '../utils/logger.js';
import { getExternalAgent } from '../agent/external/session-binding.js';
import { inspectGitRepository, runGit } from '../execution-environments/git.js';
import { LocalWorktreeManager } from '../execution-environments/local-worktree-manager.js';
import { ExecutionEnvironmentStore } from '../execution-environments/store.js';
import { getSqliteDatabase } from '../storage/sqlite/transaction.js';
import { TaskRepository } from './task-repository.js';
import { TaskRunRepository } from './task-run-repository.js';

const log = createLogger('TaskWorktreeIsolation');

export type WorktreeIsolationPolicy = 'auto' | 'always' | 'off';

export interface ProvisionedTaskWorktree {
  environmentId: string;
  rootPath: string;
  branchRef: string;
  baseSha?: string;
  repositoryRoot: string;
}

/**
 * Count other active TaskRuns targeting the same Git repository (`gitCommonDir`)
 * so concurrent coding workers automatically receive isolated worktrees.
 */
function hasConcurrentActiveRunOnRepo(gitCommonDir: string, excludeTaskId: string): boolean {
  try {
    const db = getSqliteDatabase();
    const rows = db.prepare(`
      SELECT run.task_id AS taskId, run.executor_ref_json AS executorRefJson
      FROM task_runs run
      WHERE run.parent_run_id IS NULL
        AND run.status IN ('queued', 'running', 'waiting', 'verifying')
        AND run.task_id <> ?
    `).all(excludeTaskId) as Array<{ taskId: string; executorRefJson: string }>;
    if (rows.length === 0) return false;
    const store = new ExecutionEnvironmentStore();
    for (const row of rows) {
      let ref: Record<string, unknown> = {};
      try {
        ref = JSON.parse(row.executorRefJson) as Record<string, unknown>;
      } catch {
        continue;
      }
      if (typeof ref.gitCommonDir === 'string' && ref.gitCommonDir === gitCommonDir) {
        return true;
      }
      if (typeof ref.worktreeEnvironmentId === 'string') {
        const env = store.get(ref.worktreeEnvironmentId);
        if (env?.gitCommonDir === gitCommonDir) return true;
      }
    }
    return false;
  } catch {
    return false;
  }
}

function normalizeTaskBranchName(taskId: string): string | undefined {
  const cleaned = taskId.trim().toLowerCase();
  if (/^[a-f0-9-]{36}$/.test(cleaned)) {
    return `xopc/task-${cleaned}`;
  }
  return undefined;
}

/**
 * Provision an isolated Git worktree for a TaskRun when policy requires it (`always` / `overnight`)
 * or when `auto` detects another active TaskRun on the same repository.
 */
export async function maybeProvisionTaskWorktree(input: {
  taskId: string;
  runId: string;
  agentId: string;
  projectId?: string;
  repositoryPath?: string;
  policy?: WorktreeIsolationPolicy;
  executionMode?: 'standard' | 'overnight';
  stateDir?: string;
}): Promise<ProvisionedTaskWorktree | undefined> {
  const policy = input.policy ?? 'auto';
  if (policy === 'off' || !input.repositoryPath?.trim()) return undefined;
  const external = getExternalAgent(input.agentId);
  if (!external && policy === 'auto' && input.executionMode !== 'overnight') {
    return undefined;
  }

  let repo: Awaited<ReturnType<typeof inspectGitRepository>>;
  try {
    repo = await inspectGitRepository(input.repositoryPath);
  } catch {
    // Not a Git repository — skip worktree isolation gracefully.
    return undefined;
  }

  const shouldIsolate =
    policy === 'always'
    || input.executionMode === 'overnight'
    || hasConcurrentActiveRunOnRepo(repo.gitCommonDir, input.taskId);

  if (!shouldIsolate) return undefined;

  // Managed worktrees require a real persisted project row (FK on execution_environments.project_id).
  const db = getSqliteDatabase();
  let resolvedProjectId = input.projectId?.trim();
  if (resolvedProjectId) {
    const exists = db.prepare('SELECT project_id FROM projects WHERE project_id = ?').get(resolvedProjectId) as
      { project_id: string } | undefined;
    if (!exists) resolvedProjectId = undefined;
  }
  if (!resolvedProjectId) {
    const byRoot = db.prepare('SELECT project_id FROM projects WHERE workspace_root = ? LIMIT 1')
      .get(repo.repositoryRoot) as { project_id: string } | undefined;
    resolvedProjectId = byRoot?.project_id;
  }
  if (!resolvedProjectId) return undefined;

  const branchRef = normalizeTaskBranchName(input.taskId);
  const manager = new LocalWorktreeManager(input.stateDir ? { stateDir: input.stateDir } : undefined);
  try {
    const env = await manager.provisionManagedWorktree({
      projectId: resolvedProjectId,
      repositoryPath: repo.repositoryRoot,
      baseRef: 'HEAD',
      ...(branchRef ? { branchRef } : {}),
      allowDirtyBase: true,
    });
    log.info(
      { taskId: input.taskId, runId: input.runId, agentId: input.agentId, rootPath: env.rootPath, branchRef: env.branchRef },
      'Provisioned isolated Git worktree for delegated task run',
    );
    return {
      environmentId: env.id,
      rootPath: env.rootPath,
      branchRef: env.branchRef ?? branchRef ?? 'HEAD',
      baseSha: env.baseSha,
      repositoryRoot: repo.repositoryRoot,
    };
  } catch (err) {
    log.warn(
      { err, taskId: input.taskId, runId: input.runId, repositoryPath: input.repositoryPath },
      'Failed to provision isolated task worktree; continuing in primary workspace',
    );
    return undefined;
  }
}

export interface MergeTaskWorktreeResult {
  ok: boolean;
  branchRef?: string;
  mergedInto?: string;
  error?: string;
}

/** Merge a task's isolated worktree branch back into its primary repository checkout cleanly. */
export async function mergeTaskWorktreeBranch(taskId: string): Promise<MergeTaskWorktreeResult> {
  const task = new TaskRepository().get(taskId);
  if (!task) return { ok: false, error: 'Task not found' };
  const latestRun = new TaskRunRepository().getLatestRoot(taskId);
  const envId = typeof latestRun?.executorRef?.worktreeEnvironmentId === 'string'
    ? latestRun.executorRef.worktreeEnvironmentId
    : undefined;
  if (!envId) return { ok: false, error: 'Task has no isolated worktree environment' };
  const env = new ExecutionEnvironmentStore().get(envId);
  if (!env || !env.repositoryRoot || !env.branchRef) {
    return { ok: false, error: 'Worktree environment metadata is incomplete' };
  }
  const primary = await inspectGitRepository(env.repositoryRoot);
  if (primary.dirty) {
    return { ok: false, error: 'Primary repository has uncommitted changes; commit or stash before merging task branch.' };
  }
  if (env.rootPath) {
    const worktreeState = await inspectGitRepository(env.rootPath).catch(() => undefined);
    if (worktreeState?.dirty) {
      return {
        ok: false,
        branchRef: env.branchRef,
        error: 'Isolated task worktree has uncommitted changes; commit or discard them before merging.',
      };
    }
  }
  try {
    await runGit(env.repositoryRoot, ['merge', '--no-ff', env.branchRef, '-m', `Merge task ${task.title}`]);
    return { ok: true, branchRef: env.branchRef, mergedInto: primary.branchRef ?? 'HEAD' };
  } catch (err) {
    // Always abort a conflicted merge so the primary checkout is never left in a dirty MERGING state.
    await runGit(env.repositoryRoot, ['merge', '--abort']).catch(() => undefined);
    const detail = err instanceof Error ? err.message : String(err);
    log.warn({ err, taskId, branchRef: env.branchRef }, `Worktree merge failed and was aborted cleanly: ${detail}`);
    return {
      ok: false,
      branchRef: env.branchRef,
      error: `Merge conflicted and was aborted cleanly: ${detail}`,
    };
  }
}
