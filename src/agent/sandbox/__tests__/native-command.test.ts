import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

import { afterEach, describe, expect, it } from 'vitest';

import { isNativeSandboxAvailable, sandboxCommand } from '../native-command.js';
import { validateWritePath } from '../path-policy.js';

const execFileAsync = promisify(execFile);
const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'xopc-sandbox-git-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    await rm(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('OS sandbox and path-policy .git/hooks & .git/config protection', () => {
  it('blocks direct and symlinked file writes to .git/hooks and .git/config', async () => {
    const ws = await makeTempDir();
    await mkdir(join(ws, '.git/hooks'), { recursive: true });
    await writeFile(join(ws, '.git/config'), '[core]\n');
    await symlink(join(ws, '.git/hooks'), join(ws, 'hooks-link'));

    expect(validateWritePath('.git/hooks/pre-commit', ws, { allowedRoots: [ws] }).allowed).toBe(false);
    expect(validateWritePath('.git/config', ws, { allowedRoots: [ws] }).allowed).toBe(false);
    expect(validateWritePath('hooks-link/pre-commit', ws, { allowedRoots: [ws] }).allowed).toBe(false);
    expect(validateWritePath('src/index.ts', ws, { allowedRoots: [ws] }).allowed).toBe(true);
  });

  it('enforces .git/hooks and .git/config write denial inside the real OS sandbox when available', async () => {
    if (!await isNativeSandboxAvailable()) return;
    const ws = await makeTempDir();
    await mkdir(join(ws, '.git/hooks'), { recursive: true });
    await writeFile(join(ws, '.git/config'), '[core]\n');

    // Normal workspace write succeeds
    const okLaunch = await sandboxCommand(
      { executable: 'echo ok > ok.txt', args: [], shell: true },
      { access: 'workspace-write', network: false, workspace: ws },
    );
    await execFileAsync(okLaunch.executable, okLaunch.args, { cwd: ws });
    expect((await readFile(join(ws, 'ok.txt'), 'utf8')).trim()).toBe('ok');

    // Writing to .git/hooks is denied by the OS kernel
    const hookLaunch = await sandboxCommand(
      { executable: 'echo evil > .git/hooks/pre-commit', args: [], shell: true },
      { access: 'workspace-write', network: false, workspace: ws },
    );
    await expect(execFileAsync(hookLaunch.executable, hookLaunch.args, { cwd: ws })).rejects.toThrow();

    // Writing to .git/config is denied by the OS kernel
    const cfgLaunch = await sandboxCommand(
      { executable: 'echo evil >> .git/config', args: [], shell: true },
      { access: 'workspace-write', network: false, workspace: ws },
    );
    await expect(execFileAsync(cfgLaunch.executable, cfgLaunch.args, { cwd: ws })).rejects.toThrow();
    expect(await readFile(join(ws, '.git/config'), 'utf8')).toBe('[core]\n');
  });
});
