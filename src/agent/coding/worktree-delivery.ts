import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { LocalWorktreeManager } from '../../execution-environments/local-worktree-manager.js';
import { ExecutionEnvironmentStore } from '../../execution-environments/store.js';
import { inspectGitRepository } from '../../execution-environments/git.js';
import type { ExecutionEnvironment } from '../../execution-environments/types.js';
import { runProcessChecked } from '../../process/run-process.js';
import { prepareSafeToolEnv } from '../sandbox/sanitize-env-vars.js';
import { analyzeDiffTestIntegrity, type TestIntegrityReport } from './test-integrity.js';
import { createWorkspaceCheckpoint, type WorkspaceCheckpointRecord } from './workspace-checkpoint.js';

const GIT_TIMEOUT_MS = 30_000;

export interface WorktreeDeliveryInspectResult {
  environmentId: string;
  worktreePath: string;
  repositoryRoot: string;
  baseSha: string;
  changedFiles: string[];
  diff: string;
  truncated: boolean;
  testIntegrity: TestIntegrityReport;
}

export interface WorktreeDeliveryApplyResult {
  environmentId: string;
  applied: boolean;
  changedFiles: string[];
  safetyCheckpoint?: WorkspaceCheckpointRecord;
  cleanedUp: boolean;
  testIntegrity: TestIntegrityReport;
  conflictDetail?: string;
}

export interface WorktreeDeliveryDiscardResult {
  environmentId: string;
  discarded: boolean;
}

export interface WorktreeDeliveryOptions {
  store?: ExecutionEnvironmentStore;
  stateDir?: string;
  maxDiffChars?: number;
}

async function runGitEnv(cwd: string, args: string[], extraEnv: Record<string, string> = {}): Promise<string> {
  const result = await runProcessChecked({
    program: 'git',
    args: ['-c', 'core.fsmonitor=false', ...args],
    cwd,
    env: { ...prepareSafeToolEnv(process.env), ...extraEnv },
    timeoutMs: GIT_TIMEOUT_MS,
    maxOutputBytes: 16 * 1024 * 1024,
    terminationPolicy: 'tree',
  });
  if (result.outputTruncated) throw new Error('Git delivery output exceeded 16 MiB');
  return result.stdout;
}

async function canonical(path: string): Promise<string> {
  return realpath(path).catch(() => resolve(path));
}

async function resolveOwnedWorktree(
  workspace: string,
  environmentId: string,
  options: WorktreeDeliveryOptions = {},
): Promise<{ environment: ExecutionEnvironment; repositoryRoot: string; baseSha: string }> {
  const store = options.store ?? new ExecutionEnvironmentStore();
  const environment = store.getRequired(environmentId.trim());
  if (environment.kind !== 'managed_worktree' || !environment.repositoryRoot || !environment.baseSha) {
    throw new Error(`Environment ${environmentId} is not a managed Git worktree.`);
  }
  if (environment.ownership !== 'xopc_created') {
    throw new Error(`Environment ${environmentId} is not owned by xopc.`);
  }
  if (environment.status === 'deleted') {
    throw new Error(`Worktree ${environmentId} has already been deleted.`);
  }
  const currentRepo = await inspectGitRepository(workspace);
  const envRoot = await canonical(environment.repositoryRoot);
  if (currentRepo.repositoryRoot !== envRoot) {
    throw new Error(`Worktree ${environmentId} belongs to a different repository than the current workspace.`);
  }
  return { environment, repositoryRoot: envRoot, baseSha: environment.baseSha };
}

/**
 * Capture the complete unified patch from `baseSha` to the worktree's current state
 * (including tracked edits, new untracked files, deletions, and renames) using an
 * isolated temp GIT_INDEX_FILE so the worktree's real index is never mutated.
 */
async function captureWorktreePatch(worktreePath: string, baseSha: string): Promise<{
  patch: string;
  changedFiles: string[];
}> {
  const tempDir = await mkdtemp(join(tmpdir(), 'xopc-wt-diff-'));
  const indexFile = join(tempDir, 'index');
  try {
    await runGitEnv(worktreePath, ['add', '-A'], { GIT_INDEX_FILE: indexFile });
    const treeSha = (await runGitEnv(worktreePath, ['write-tree'], { GIT_INDEX_FILE: indexFile })).trim();
    const namesOut = await runGitEnv(worktreePath, ['diff', '--name-only', '-z', baseSha, treeSha]);
    const changedFiles = namesOut.split('\0').filter(Boolean);
    if (changedFiles.length === 0) {
      return { patch: '', changedFiles: [] };
    }
    const patch = await runGitEnv(worktreePath, [
      'diff', '--no-ext-diff', '--no-textconv', '--binary', baseSha, treeSha,
    ]);
    return { patch, changedFiles };
  } finally {
    await rm(tempDir, { recursive: true, force: true }).catch(() => {});
  }
}

export async function inspectWorktreeDelivery(
  workspace: string,
  environmentId: string,
  options: WorktreeDeliveryOptions = {},
): Promise<WorktreeDeliveryInspectResult> {
  const { environment, repositoryRoot, baseSha } = await resolveOwnedWorktree(workspace, environmentId, options);
  const { patch, changedFiles } = await captureWorktreePatch(environment.rootPath, baseSha);
  const maxChars = options.maxDiffChars ?? 80_000;
  const testIntegrity = analyzeDiffTestIntegrity(patch);
  return {
    environmentId: environment.id,
    worktreePath: environment.rootPath,
    repositoryRoot,
    baseSha,
    changedFiles,
    diff: patch.slice(0, maxChars),
    truncated: patch.length > maxChars,
    testIntegrity,
  };
}

export async function applyWorktreeDelivery(
  workspace: string,
  environmentId: string,
  options: WorktreeDeliveryOptions & { cleanup?: boolean } = {},
): Promise<WorktreeDeliveryApplyResult> {
  const { environment, repositoryRoot, baseSha } = await resolveOwnedWorktree(workspace, environmentId, options);
  const { patch, changedFiles } = await captureWorktreePatch(environment.rootPath, baseSha);
  const testIntegrity = analyzeDiffTestIntegrity(patch);

  if (!patch || changedFiles.length === 0) {
    let cleanedUp = false;
    if (options.cleanup !== false) {
      const manager = new LocalWorktreeManager({ store: options.store, stateDir: options.stateDir });
      await manager.remove(environment.id, { force: true });
      cleanedUp = true;
    }
    return {
      environmentId: environment.id,
      applied: false,
      changedFiles: [],
      cleanedUp,
      testIntegrity,
    };
  }

  const tempDir = await mkdtemp(join(tmpdir(), 'xopc-wt-apply-'));
  const patchFile = join(tempDir, 'worktree.patch');
  try {
    await writeFile(patchFile, patch, 'utf8');

    // Dry-run conflict check before mutating a single file in the parent workspace.
    try {
      await runGitEnv(repositoryRoot, ['apply', '--check', '--3way', patchFile]);
    } catch (error) {
      const err = error as { stderr?: string; message?: string };
      const detail = (err.stderr || err.message || 'Patch does not apply cleanly').trim().slice(0, 2_000);
      return {
        environmentId: environment.id,
        applied: false,
        changedFiles,
        cleanedUp: false,
        testIntegrity,
        conflictDetail: detail,
      };
    }

    // Auto-create a rollback checkpoint in the parent workspace before applying.
    const safetyCheckpoint = await createWorkspaceCheckpoint(
      repositoryRoot,
      `pre-worktree-apply(${environment.id.slice(0, 8)})`,
    );

    await runGitEnv(repositoryRoot, ['apply', '--3way', patchFile]);

    let cleanedUp = false;
    if (options.cleanup !== false) {
      const manager = new LocalWorktreeManager({ store: options.store, stateDir: options.stateDir });
      await manager.remove(environment.id, { force: true });
      cleanedUp = true;
    }

    return {
      environmentId: environment.id,
      applied: true,
      changedFiles,
      safetyCheckpoint,
      cleanedUp,
      testIntegrity,
    };
  } finally {
    await rm(tempDir, { recursive: true, force: true }).catch(() => {});
  }
}

export async function discardWorktreeDelivery(
  workspace: string,
  environmentId: string,
  options: WorktreeDeliveryOptions = {},
): Promise<WorktreeDeliveryDiscardResult> {
  const { environment } = await resolveOwnedWorktree(workspace, environmentId, options);
  const manager = new LocalWorktreeManager({ store: options.store, stateDir: options.stateDir });
  await manager.remove(environment.id, { force: true });
  return { environmentId: environment.id, discarded: true };
}
