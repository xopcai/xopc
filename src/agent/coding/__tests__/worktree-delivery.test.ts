import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { LocalWorktreeManager } from '../../../execution-environments/local-worktree-manager.js';
import { ExecutionEnvironmentStore } from '../../../execution-environments/store.js';
import { ProjectStore } from '../../../projects/project-store.js';
import { closeXopcDatabase, openXopcDatabase, resetXopcDatabaseSingletonForTest } from '../../../storage/sqlite/index.js';
import { clearWorkspaceCheckpoints, restoreWorkspaceCheckpoint } from '../workspace-checkpoint.js';
import {
  applyWorktreeDelivery,
  discardWorktreeDelivery,
  inspectWorktreeDelivery,
} from '../worktree-delivery.js';

const exec = promisify(execFile);
const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

async function initGitRepo(dir: string): Promise<void> {
  await exec('git', ['init'], { cwd: dir });
  await exec('git', ['config', 'user.email', 'test@example.com'], { cwd: dir });
  await exec('git', ['config', 'user.name', 'Test'], { cwd: dir });
  await writeFile(join(dir, 'a.ts'), 'export const a = 1;\n');
  await writeFile(join(dir, 'b.ts'), 'export const b = 1;\n');
  await exec('git', ['add', '.'], { cwd: dir });
  await exec('git', ['commit', '-m', 'init'], { cwd: dir });
}

beforeEach(() => {
  resetXopcDatabaseSingletonForTest();
  openXopcDatabase({ path: ':memory:' });
});

afterEach(async () => {
  await clearWorkspaceCheckpoints();
  closeXopcDatabase();
  while (tempDirs.length > 0) {
    await rm(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('worktree_delivery end-to-end loop', () => {
  it('branches from dirty base, inspects diff + test integrity, applies with auto-checkpoint, and cleans up', async () => {
    const repo = await makeTempDir('xopc-wt-repo-');
    const stateDir = await makeTempDir('xopc-wt-state-');
    await initGitRepo(repo);

    // Parent checkout has an unrelated uncommitted edit in b.ts
    await writeFile(join(repo, 'b.ts'), 'export const b = 42;\n');

    const projectId = new ProjectStore().create({ name: 'Delivery Test', workspaceRoot: repo }).id;
    const store = new ExecutionEnvironmentStore();
    const manager = new LocalWorktreeManager({ store, stateDir });
    const env = await manager.provisionManagedWorktree({
      projectId,
      repositoryPath: repo,
      allowDirtyBase: true,
    });
    expect(env.status).toBe('ready');

    // Subagent edits a.ts and creates a new file inside isolated worktree
    await writeFile(join(env.rootPath, 'a.ts'), 'export const a = 100;\n');
    await writeFile(join(env.rootPath, 'feature.ts'), 'export const feature = true;\n');

    const inspected = await inspectWorktreeDelivery(repo, env.id, { store, stateDir });
    expect(inspected.changedFiles).toEqual(expect.arrayContaining(['a.ts', 'feature.ts']));
    expect(inspected.diff).toContain('export const a = 100;');
    expect(inspected.testIntegrity.suspicious).toBe(false);

    // Apply worktree changes back to parent workspace
    const applied = await applyWorktreeDelivery(repo, env.id, { store, stateDir, cleanup: true });
    expect(applied.applied).toBe(true);
    expect(applied.cleanedUp).toBe(true);
    expect(applied.safetyCheckpoint).toBeTruthy();

    // Parent gets worktree changes while preserving unrelated dirty edit in b.ts
    expect(await readFile(join(repo, 'a.ts'), 'utf8')).toBe('export const a = 100;\n');
    expect(await readFile(join(repo, 'feature.ts'), 'utf8')).toBe('export const feature = true;\n');
    expect(await readFile(join(repo, 'b.ts'), 'utf8')).toBe('export const b = 42;\n');
    expect(existsSync(env.rootPath)).toBe(false);

    // Auto-created safety checkpoint can cleanly undo the apply!
    await restoreWorkspaceCheckpoint(repo, applied.safetyCheckpoint!.id);
    expect(await readFile(join(repo, 'a.ts'), 'utf8')).toBe('export const a = 1;\n');
    expect(existsSync(join(repo, 'feature.ts'))).toBe(false);
    expect(await readFile(join(repo, 'b.ts'), 'utf8')).toBe('export const b = 42;\n');
  });

  it('reports conflicts without mutating parent and supports discard', async () => {
    const repo = await makeTempDir('xopc-wt-conflict-');
    const stateDir = await makeTempDir('xopc-wt-state2-');
    await initGitRepo(repo);

    const projectId = new ProjectStore().create({ name: 'Conflict Test', workspaceRoot: repo }).id;
    const store = new ExecutionEnvironmentStore();
    const manager = new LocalWorktreeManager({ store, stateDir });
    const env = await manager.provisionManagedWorktree({
      projectId,
      repositoryPath: repo,
      allowDirtyBase: true,
    });

    // Conflicting edits on the exact same line in parent and worktree
    await writeFile(join(repo, 'a.ts'), 'export const a = 222;\n');
    await writeFile(join(env.rootPath, 'a.ts'), 'export const a = 333;\n');

    const res = await applyWorktreeDelivery(repo, env.id, { store, stateDir });
    expect(res.applied).toBe(false);
    expect(res.conflictDetail).toBeTruthy();
    expect(await readFile(join(repo, 'a.ts'), 'utf8')).toBe('export const a = 222;\n');
    expect(existsSync(env.rootPath)).toBe(true);

    const discarded = await discardWorktreeDelivery(repo, env.id, { store, stateDir });
    expect(discarded.discarded).toBe(true);
    expect(existsSync(env.rootPath)).toBe(false);
  });
});
