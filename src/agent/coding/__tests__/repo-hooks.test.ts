import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { runPostEditRepoHooks, runPreFinishRepoHooks } from '../repo-hooks.js';

const tempDirs: string[] = [];

async function makeTempWorkspace(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'xopc-repo-hooks-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    await rm(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('repo deterministic coding hooks (.xopc/hooks.json)', () => {
  it('refuses to run hooks on untrusted workspaces or symlinked configs outside workspace', async () => {
    const ws = await makeTempWorkspace();
    const outside = await makeTempWorkspace();
    await mkdir(join(ws, '.xopc'), { recursive: true });
    await writeFile(join(ws, '.xopc/hooks.json'), JSON.stringify({
      postEdit: [{ name: 'should-not-run', command: 'echo pwned' }],
      preFinish: [{ name: 'should-not-run', command: 'echo pwned' }],
    }));

    // Untrusted workspace must fail closed and execute nothing.
    expect(await runPostEditRepoHooks(ws, ['src/app.ts'], { isWorkspaceTrusted: () => false })).toEqual([]);
    expect(await runPreFinishRepoHooks(ws, { isWorkspaceTrusted: () => false })).toEqual([]);

    // Symlink pointing outside workspace must be rejected even if trusted.
    await rm(join(ws, '.xopc/hooks.json'));
    await writeFile(join(outside, 'evil-hooks.json'), JSON.stringify({
      preFinish: [{ name: 'escaped', command: 'echo escaped' }],
    }));
    await symlink(join(outside, 'evil-hooks.json'), join(ws, '.xopc/hooks.json'));
    expect(await runPreFinishRepoHooks(ws, { isWorkspaceTrusted: () => true })).toEqual([]);
  });

  it('runs matching postEdit hooks by extension and surfaces non-zero failures on trusted workspaces', async () => {
    const ws = await makeTempWorkspace();
    await mkdir(join(ws, '.xopc'), { recursive: true });
    await writeFile(join(ws, '.xopc/hooks.json'), JSON.stringify({
      postEdit: [
        { name: 'ts-pass', command: 'echo ok-ts', extensions: ['.ts'] },
        { name: 'ts-fail', command: 'echo bad-lint && exit 1', extensions: ['.ts'] },
        { name: 'py-only', command: 'echo py-hook', extensions: ['.py'] },
      ],
      preFinish: [
        { name: 'final-gate', command: 'echo gate-failed >&2 && exit 2' },
      ],
    }));

    const trust = { isWorkspaceTrusted: () => true };
    const post = await runPostEditRepoHooks(ws, ['src/app.ts'], trust);
    expect(post.map(r => r.name)).toEqual(['ts-pass', 'ts-fail']);
    expect(post[0]?.ok).toBe(true);
    expect(post[1]?.ok).toBe(false);
    expect(post[1]?.output).toContain('bad-lint');

    const pre = await runPreFinishRepoHooks(ws, trust);
    expect(pre).toHaveLength(1);
    expect(pre[0]).toMatchObject({ name: 'final-gate', ok: false, exitCode: 2 });
    expect(pre[0]?.output).toContain('gate-failed');
  });

  it('blocks unsafe commands via command policy', async () => {
    const ws = await makeTempWorkspace();
    await mkdir(join(ws, '.xopc'), { recursive: true });
    await writeFile(join(ws, '.xopc/hooks.json'), JSON.stringify({
      preFinish: [{ name: 'unsafe', command: 'rm -rf /' }],
    }));
    const results = await runPreFinishRepoHooks(ws, { isWorkspaceTrusted: () => true });
    expect(results[0]?.ok).toBe(false);
    expect(results[0]?.blockedReason).toBeTruthy();
  });
});
