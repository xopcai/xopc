import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { captureTurnCheckpoint } from '../../agent/external/checkpoint.js';
import { ProjectStore } from '../../projects/project-store.js';
import {
  closeXopcDatabase,
  openXopcDatabase,
  resetXopcDatabaseSingletonForTest,
} from '../../storage/sqlite/index.js';
import { LocalWorktreeManager } from '../local-worktree-manager.js';
import { resolveExecutionWorktreesRoot } from '../paths.js';
import { ExecutionEnvironmentStore } from '../store.js';
import { sweepStaleWorktrees } from '../worktree-gc.js';

function git(cwd: string, args: string[]): string {
  return String(execFileSync('git', args, { cwd, encoding: 'utf8' }));
}

describe('worktree-gc', () => {
  let stateDir: string;
  let repositoryRoot: string;
  let projectId: string;
  let store: ExecutionEnvironmentStore;
  let manager: LocalWorktreeManager;

  beforeEach(() => {
    stateDir = mkdtempSync(join(tmpdir(), 'xopc-wt-gc-'));
    repositoryRoot = join(stateDir, 'repo');
    mkdirSync(repositoryRoot, { recursive: true });
    git(repositoryRoot, ['init', '-b', 'main']);
    git(repositoryRoot, ['config', 'user.email', 'test@xopc.local']);
    git(repositoryRoot, ['config', 'user.name', 'xopc test']);
    writeFileSync(join(repositoryRoot, 'README.md'), '# gc\n');
    git(repositoryRoot, ['add', 'README.md']);
    git(repositoryRoot, ['commit', '-m', 'init']);

    resetXopcDatabaseSingletonForTest();
    openXopcDatabase({ path: join(stateDir, 'xopc.db') });
    projectId = new ProjectStore().create({ name: 'GC Test', workspaceRoot: repositoryRoot }).id;
    store = new ExecutionEnvironmentStore();
    manager = new LocalWorktreeManager({ store, stateDir });
  });

  afterEach(() => {
    closeXopcDatabase();
    resetXopcDatabaseSingletonForTest();
    rmSync(stateDir, { recursive: true, force: true });
  });

  it('reclaims only clean unbound stale worktrees while preserving bound, dirty, and unmerged ones', async () => {
    const cleanStale = await manager.provisionManagedWorktree({
      projectId,
      repositoryPath: repositoryRoot,
      environmentId: 'env-clean-stale',
      skipHydration: true,
    });
    const bound = await manager.provisionManagedWorktree({
      projectId,
      repositoryPath: repositoryRoot,
      environmentId: 'env-bound',
      skipHydration: true,
    });
    store.bind({ conversationId: 'conv-active', environmentId: bound.id });

    const dirty = await manager.provisionManagedWorktree({
      projectId,
      repositoryPath: repositoryRoot,
      environmentId: 'env-dirty',
      skipHydration: true,
    });
    writeFileSync(join(dirty.rootPath, 'WIP.txt'), 'do not lose me\n');

    const unmerged = await manager.provisionManagedWorktree({
      projectId,
      repositoryPath: repositoryRoot,
      environmentId: 'env-unmerged',
      skipHydration: true,
    });
    writeFileSync(join(unmerged.rootPath, 'README.md'), '# committed on detached head\n');
    git(unmerged.rootPath, ['add', 'README.md']);
    git(unmerged.rootPath, ['commit', '-m', 'unmerged work']);

    // Add an orphan directory on disk not tracked in SQLite.
    const orphanDir = join(resolveExecutionWorktreesRoot(stateDir), projectId, 'orphan-env');
    mkdirSync(orphanDir, { recursive: true });
    const oldDate = new Date(Date.now() - 3 * 60 * 60 * 1_000);
    utimesSync(orphanDir, oldDate, oldDate);

    // Capture a checkpoint ref and verify future sweep prunes it once expired.
    await captureTurnCheckpoint({
      cwd: repositoryRoot,
      conversationId: 'conv-ckpt',
      turnId: 'turn-1',
      stage: 'before',
    });

    const futureNow = Date.now() + 35 * 24 * 60 * 60 * 1_000;

    // Dry run reports without deleting anything.
    const dry = await sweepStaleWorktrees({
      store,
      manager,
      stateDir,
      nowMs: futureNow,
      dryRun: true,
    });
    expect(dry.swept.map((item) => item.environmentId)).toEqual([cleanStale.id]);
    expect(dry.prunedOrphanDirs).toContain(orphanDir);
    expect(dry.prunedCheckpointRefs).toBe(1);
    expect(existsSync(cleanStale.rootPath)).toBe(true);
    expect(existsSync(orphanDir)).toBe(true);

    // Real sweep reclaims cleanStale, orphanDir, and expired checkpoint ref; keeps bound, dirty, unmerged.
    const real = await sweepStaleWorktrees({
      store,
      manager,
      stateDir,
      nowMs: futureNow,
      dryRun: false,
    });
    expect(real.swept.map((item) => item.environmentId)).toEqual([cleanStale.id]);
    expect(real.prunedOrphanDirs).toContain(orphanDir);
    expect(real.prunedCheckpointRefs).toBe(1);
    expect(real.skipped).toEqual(expect.arrayContaining([
      expect.objectContaining({ environmentId: bound.id, reason: 'active_binding' }),
      expect.objectContaining({ environmentId: dirty.id, reason: 'dirty' }),
      expect.objectContaining({ environmentId: unmerged.id, reason: 'unmerged_commits' }),
    ]));

    expect(existsSync(cleanStale.rootPath)).toBe(false);
    expect(store.get(cleanStale.id)?.status).toBe('deleted');
    expect(existsSync(orphanDir)).toBe(false);
    expect(existsSync(bound.rootPath)).toBe(true);
    expect(existsSync(dirty.rootPath)).toBe(true);
    expect(existsSync(unmerged.rootPath)).toBe(true);
    expect(git(repositoryRoot, ['for-each-ref', 'refs/xopc/checkpoints']).trim()).toBe('');
  });
});
