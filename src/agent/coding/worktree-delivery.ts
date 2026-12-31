import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { LocalWorktreeManager } from '../../execution-environments/local-worktree-manager.js';
import { ExecutionEnvironmentStore } from '../../execution-environments/store.js';
import { inspectGitRepository } from '../../execution-environments/git.js';
import type { ExecutionEnvironment } from '../../execution-environments/types.js';
import { runProcessChecked } from '../../process/run-process.js';
import { prepareSafeToolEnv } from '../sandbox/sanitize-env-vars.js';

const GIT_TIMEOUT_MS = 30_000;

export type WorktreeDeliveryFileStatus = 'added' | 'modified' | 'deleted' | 'renamed';

export interface WorktreeDeliveryFileEntry {
  path: string;
  status: WorktreeDeliveryFileStatus;
  added: number;
  removed: number;
}

export interface WorktreeDeliveryApplyCheck {
  clean: boolean;
  alreadyApplied?: boolean;
  conflictDetail?: string;
}

export interface WorktreeDeliveryInspectResult {
  environmentId: string;
  worktreePath: string;
  repositoryRoot: string;
  baseSha: string;
  changedFiles: string[];
  files: WorktreeDeliveryFileEntry[];
  added: number;
  removed: number;
  diff: string;
  truncated: boolean;
  applyCheck?: WorktreeDeliveryApplyCheck;
}

export interface WorktreeDeliveryApplyResult {
  environmentId: string;
  applied: boolean;
  alreadyApplied?: boolean;
  changedFiles: string[];
  cleanedUp: boolean;
  retainedBecauseBound?: boolean;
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
  includeApplyCheck?: boolean;
  releaseConversationId?: string;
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

function mapFileStatus(code: string): WorktreeDeliveryFileStatus {
  const normalized = code.trim().toUpperCase();
  if (normalized.startsWith('A')) return 'added';
  if (normalized.startsWith('D')) return 'deleted';
  if (normalized.startsWith('R') || normalized.startsWith('C')) return 'renamed';
  return 'modified';
}

/**
 * Capture the complete unified patch from `baseSha` to the worktree's current state
 * (including tracked edits, new untracked files, deletions, and renames) using an
 * isolated temp GIT_INDEX_FILE so the worktree's real index is never mutated.
 */
async function captureWorktreePatch(worktreePath: string, baseSha: string): Promise<{
  patch: string;
  changedFiles: string[];
  files: WorktreeDeliveryFileEntry[];
  added: number;
  removed: number;
}> {
  const tempDir = await mkdtemp(join(tmpdir(), 'xopc-wt-diff-'));
  const indexFile = join(tempDir, 'index');
  try {
    await runGitEnv(worktreePath, ['add', '-A'], { GIT_INDEX_FILE: indexFile });
    const treeSha = (await runGitEnv(worktreePath, ['write-tree'], { GIT_INDEX_FILE: indexFile })).trim();
    const namesOut = await runGitEnv(worktreePath, ['diff', '--name-only', '-z', baseSha, treeSha]);
    const changedFiles = namesOut.split('\0').filter(Boolean);
    if (changedFiles.length === 0) {
      return { patch: '', changedFiles: [], files: [], added: 0, removed: 0 };
    }
    const [nameStatusRaw, numstatRaw, patch] = await Promise.all([
      runGitEnv(worktreePath, ['diff', '--name-status', '--no-renames', baseSha, treeSha]),
      runGitEnv(worktreePath, ['diff', '--numstat', '--no-renames', baseSha, treeSha]),
      runGitEnv(worktreePath, ['diff', '--no-ext-diff', '--no-textconv', '--binary', baseSha, treeSha]),
    ]);

    const statusByPath = new Map<string, WorktreeDeliveryFileStatus>();
    for (const line of nameStatusRaw.split(/\r?\n/)) {
      if (!line.trim()) continue;
      const [code, ...rest] = line.split('\t');
      const path = rest.join('\t').trim();
      if (code && path) statusByPath.set(path, mapFileStatus(code));
    }

    const statsByPath = new Map<string, { added: number; removed: number }>();
    let totalAdded = 0;
    let totalRemoved = 0;
    for (const line of numstatRaw.split(/\r?\n/)) {
      if (!line.trim()) continue;
      const [addRaw, delRaw, ...rest] = line.split('\t');
      const path = rest.join('\t').trim();
      const added = Number.parseInt(addRaw ?? '', 10);
      const removed = Number.parseInt(delRaw ?? '', 10);
      const a = Number.isFinite(added) ? added : 0;
      const r = Number.isFinite(removed) ? removed : 0;
      totalAdded += a;
      totalRemoved += r;
      if (path) statsByPath.set(path, { added: a, removed: r });
    }

    const files: WorktreeDeliveryFileEntry[] = changedFiles.map((path) => {
      const stat = statsByPath.get(path);
      return {
        path,
        status: statusByPath.get(path) ?? 'modified',
        added: stat?.added ?? 0,
        removed: stat?.removed ?? 0,
      };
    });

    return { patch, changedFiles, files, added: totalAdded, removed: totalRemoved };
  } finally {
    await rm(tempDir, { recursive: true, force: true }).catch(() => {});
  }
}

async function isPatchAlreadyApplied(repositoryRoot: string, patchFile: string): Promise<boolean> {
  try {
    await runGitEnv(repositoryRoot, ['apply', '--check', '--reverse', patchFile]);
    return true;
  } catch {
    return false;
  }
}

async function dryRunApplyCheck(repositoryRoot: string, patch: string): Promise<WorktreeDeliveryApplyCheck> {
  if (!patch) return { clean: true };
  const tempDir = await mkdtemp(join(tmpdir(), 'xopc-wt-check-'));
  const patchFile = join(tempDir, 'worktree.patch');
  try {
    await writeFile(patchFile, patch, 'utf8');
    if (await isPatchAlreadyApplied(repositoryRoot, patchFile)) {
      return { clean: true, alreadyApplied: true };
    }
    await runGitEnv(repositoryRoot, ['apply', '--check', '--3way', patchFile]);
    return { clean: true };
  } catch (error) {
    const err = error as { stderr?: string; message?: string };
    const detail = (err.stderr || err.message || 'Patch does not apply cleanly').trim().slice(0, 2_000);
    return { clean: false, conflictDetail: detail };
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
  const { patch, changedFiles, files, added, removed } = await captureWorktreePatch(environment.rootPath, baseSha);
  const maxChars = options.maxDiffChars ?? 80_000;
  const applyCheck = options.includeApplyCheck
    ? await dryRunApplyCheck(repositoryRoot, patch)
    : undefined;
  return {
    environmentId: environment.id,
    worktreePath: environment.rootPath,
    repositoryRoot,
    baseSha,
    changedFiles,
    files,
    added,
    removed,
    diff: patch.slice(0, maxChars),
    truncated: patch.length > maxChars,
    ...(applyCheck ? { applyCheck } : {}),
  };
}

export async function applyWorktreeDelivery(
  workspace: string,
  environmentId: string,
  options: WorktreeDeliveryOptions & { cleanup?: boolean } = {},
): Promise<WorktreeDeliveryApplyResult> {
  const store = options.store ?? new ExecutionEnvironmentStore();
  const { environment, repositoryRoot, baseSha } = await resolveOwnedWorktree(workspace, environmentId, {
    ...options,
    store,
  });
  const { patch, changedFiles } = await captureWorktreePatch(environment.rootPath, baseSha);

  const activeBindings = store.listBindings(environment.id);
  const hasOtherBinding = activeBindings.some((b) => b.conversationId !== options.releaseConversationId);
  // Keep bound session worktrees intact by default unless the caller explicitly requests release + cleanup.
  const canCleanup = options.cleanup !== false
    && !hasOtherBinding
    && (activeBindings.length === 0 || Boolean(options.releaseConversationId));
  const retainedBecauseBound = options.cleanup !== false && !canCleanup && activeBindings.length > 0;

  if (!patch || changedFiles.length === 0) {
    let cleanedUp = false;
    if (canCleanup) {
      const manager = new LocalWorktreeManager({ store, stateDir: options.stateDir });
      await manager.remove(environment.id, {
        force: true,
        ...(options.releaseConversationId ? { releaseConversationId: options.releaseConversationId } : {}),
      });
      cleanedUp = true;
    }
    return {
      environmentId: environment.id,
      applied: false,
      changedFiles: [],
      cleanedUp,
      ...(retainedBecauseBound ? { retainedBecauseBound: true } : {}),
    };
  }

  const tempDir = await mkdtemp(join(tmpdir(), 'xopc-wt-apply-'));
  const patchFile = join(tempDir, 'worktree.patch');
  try {
    await writeFile(patchFile, patch, 'utf8');

    if (await isPatchAlreadyApplied(repositoryRoot, patchFile)) {
      let cleanedUp = false;
      if (canCleanup) {
        const manager = new LocalWorktreeManager({ store, stateDir: options.stateDir });
        await manager.remove(environment.id, {
          force: true,
          ...(options.releaseConversationId ? { releaseConversationId: options.releaseConversationId } : {}),
        });
        cleanedUp = true;
      }
      return {
        environmentId: environment.id,
        applied: false,
        alreadyApplied: true,
        changedFiles,
        cleanedUp,
        ...(retainedBecauseBound ? { retainedBecauseBound: true } : {}),
      };
    }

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
        conflictDetail: detail,
      };
    }

    await runGitEnv(repositoryRoot, ['apply', '--3way', patchFile]);

    let cleanedUp = false;
    if (canCleanup) {
      const manager = new LocalWorktreeManager({ store, stateDir: options.stateDir });
      await manager.remove(environment.id, {
        force: true,
        ...(options.releaseConversationId ? { releaseConversationId: options.releaseConversationId } : {}),
      });
      cleanedUp = true;
    }

    return {
      environmentId: environment.id,
      applied: true,
      changedFiles,
      cleanedUp,
      ...(retainedBecauseBound ? { retainedBecauseBound: true } : {}),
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
  const store = options.store ?? new ExecutionEnvironmentStore();
  const { environment } = await resolveOwnedWorktree(workspace, environmentId, { ...options, store });
  const manager = new LocalWorktreeManager({ store, stateDir: options.stateDir });
  await manager.remove(environment.id, {
    force: true,
    ...(options.releaseConversationId ? { releaseConversationId: options.releaseConversationId } : {}),
  });
  return { environmentId: environment.id, discarded: true };
}
