import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

import { afterEach, describe, expect, it } from 'vitest';

import {
  clearWorkspaceCheckpoints,
  createWorkspaceCheckpoint,
  diffWorkspaceCheckpoint,
  listWorkspaceCheckpoints,
  restoreWorkspaceCheckpoint,
} from '../workspace-checkpoint.js';
import { createWorkspaceCheckpointTool } from '../../tools/workspace-checkpoint-tool.js';

const exec = promisify(execFile);
const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await clearWorkspaceCheckpoints();
  while (tempDirs.length > 0) {
    await rm(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('workspace_checkpoint', () => {
  it('snapshots and restores tracked + untracked files via Git trees without mutating HEAD or git index', async () => {
    const repo = await makeTempDir('xopc-cp-git-');
    await exec('git', ['init'], { cwd: repo });
    await exec('git', ['config', 'user.email', 'test@example.com'], { cwd: repo });
    await exec('git', ['config', 'user.name', 'Test'], { cwd: repo });
    await writeFile(join(repo, 'app.ts'), 'export const v = 1;\n');
    await exec('git', ['add', 'app.ts'], { cwd: repo });
    await exec('git', ['commit', '-m', 'init'], { cwd: repo });
    const headBefore = (await exec('git', ['rev-parse', 'HEAD'], { cwd: repo })).stdout.trim();

    // Uncommitted edit + untracked file before checkpoint
    await writeFile(join(repo, 'app.ts'), 'export const v = 2;\n');
    await writeFile(join(repo, 'draft.txt'), 'keep me\n');

    const cp = await createWorkspaceCheckpoint(repo, 'before-refactor');
    expect(cp.kind).toBe('git-tree');
    expect(cp.treeSha).toBeTruthy();

    // Perform a bad refactor: overwrite app.ts, delete draft.txt, add extra.ts
    await writeFile(join(repo, 'app.ts'), 'export const v = 999;\n');
    await rm(join(repo, 'draft.txt'));
    await writeFile(join(repo, 'extra.ts'), 'export const junk = true;\n');

    const { diff } = await diffWorkspaceCheckpoint(repo, cp.id);
    expect(diff).toContain('export const v = 999;');
    expect(diff).toContain('extra.ts');

    // Restore cleanly
    const restored = await restoreWorkspaceCheckpoint(repo, cp.id);
    expect(await readFile(join(repo, 'app.ts'), 'utf8')).toBe('export const v = 2;\n');
    expect(await readFile(join(repo, 'draft.txt'), 'utf8')).toBe('keep me\n');
    expect(existsSync(join(repo, 'extra.ts'))).toBe(false);
    expect(restored.removedFiles).toContain('extra.ts');

    // Git HEAD and staged index remain untouched
    expect((await exec('git', ['rev-parse', 'HEAD'], { cwd: repo })).stdout.trim()).toBe(headBefore);
    expect((await exec('git', ['diff', '--cached', '--name-only'], { cwd: repo })).stdout.trim()).toBe('');

    // Undo the restore via the auto-created safety checkpoint!
    await restoreWorkspaceCheckpoint(repo, restored.safetyCheckpoint.id);
    expect(await readFile(join(repo, 'app.ts'), 'utf8')).toBe('export const v = 999;\n');
    expect(existsSync(join(repo, 'extra.ts'))).toBe(true);
    expect((await listWorkspaceCheckpoints(repo)).length).toBeGreaterThanOrEqual(2);
  });

  it('supports directory snapshot fallback in non-Git workspaces via tool', async () => {
    const dir = await makeTempDir('xopc-cp-nogit-');
    await writeFile(join(dir, 'notes.txt'), 'original\n');
    const tool = createWorkspaceCheckpointTool(dir);

    const created = await tool.execute('c1', { action: 'create', label: 'initial' });
    const cpId = (created.details as { checkpoint: { id: string } }).checkpoint.id;

    await writeFile(join(dir, 'notes.txt'), 'broken\n');
    await writeFile(join(dir, 'temp.txt'), 'unwanted\n');

    await tool.execute('c2', { action: 'restore', checkpointId: cpId });
    expect(await readFile(join(dir, 'notes.txt'), 'utf8')).toBe('original\n');
    expect(existsSync(join(dir, 'temp.txt'))).toBe(false);
  });

  it('scopes Git checkpoints strictly to a monorepo subdirectory without touching sibling packages', async () => {
    const repo = await makeTempDir('xopc-cp-monorepo-');
    await exec('git', ['init'], { cwd: repo });
    await exec('git', ['config', 'user.email', 'test@example.com'], { cwd: repo });
    await exec('git', ['config', 'user.name', 'Test'], { cwd: repo });
    await mkdir(join(repo, 'packages/app'), { recursive: true });
    await mkdir(join(repo, 'packages/other'), { recursive: true });
    await writeFile(join(repo, 'packages/app/index.ts'), 'export const app = 1;\n');
    await writeFile(join(repo, 'packages/other/index.ts'), 'export const other = 1;\n');
    await exec('git', ['add', '.'], { cwd: repo });
    await exec('git', ['commit', '-m', 'init'], { cwd: repo });

    const appDir = join(repo, 'packages/app');
    const cp = await createWorkspaceCheckpoint(appDir, 'app-only');
    expect(cp.gitSubdir).toBe('packages/app');

    // Mutate BOTH packages/app and sibling packages/other
    await writeFile(join(repo, 'packages/app/index.ts'), 'export const app = 999;\n');
    await writeFile(join(repo, 'packages/app/extra.ts'), 'export const x = 1;\n');
    await writeFile(join(repo, 'packages/other/index.ts'), 'export const other = 222;\n');
    await writeFile(join(repo, 'packages/other/keep.ts'), 'export const keep = true;\n');

    await restoreWorkspaceCheckpoint(appDir, cp.id);
    // packages/app is restored cleanly
    expect(await readFile(join(repo, 'packages/app/index.ts'), 'utf8')).toBe('export const app = 1;\n');
    expect(existsSync(join(repo, 'packages/app/extra.ts'))).toBe(false);
    // sibling packages/other is completely untouched!
    expect(await readFile(join(repo, 'packages/other/index.ts'), 'utf8')).toBe('export const other = 222;\n');
    expect(await readFile(join(repo, 'packages/other/keep.ts'), 'utf8')).toBe('export const keep = true;\n');
  });
});
