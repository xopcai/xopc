import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { ProjectStore } from '../../projects/project-store.js';
import {
  closeXopcDatabase,
  openXopcDatabase,
  resetXopcDatabaseSingletonForTest,
} from '../../storage/sqlite/index.js';
import { LocalWorktreeManager } from '../local-worktree-manager.js';
import { ExecutionEnvironmentStore } from '../store.js';
import { hydrateManagedWorktree, parseWorktreeIncludePatterns } from '../worktree-hydration.js';

function git(cwd: string, args: string[]): string {
  return String(execFileSync('git', args, { cwd, encoding: 'utf8' }));
}

describe('worktree-hydration', () => {
  let stateDir: string;
  let repositoryRoot: string;
  let projectId: string;
  let manager: LocalWorktreeManager;

  beforeEach(() => {
    stateDir = mkdtempSync(join(tmpdir(), 'xopc-wt-hydrate-'));
    repositoryRoot = join(stateDir, 'repo');
    mkdirSync(repositoryRoot, { recursive: true });
    git(repositoryRoot, ['init', '-b', 'main']);
    git(repositoryRoot, ['config', 'user.email', 'test@xopc.local']);
    git(repositoryRoot, ['config', 'user.name', 'xopc test']);
    writeFileSync(join(repositoryRoot, '.gitignore'), '.env\n.env.local\napps/*/.env\nnode_modules/\noutside-link\n');
    writeFileSync(join(repositoryRoot, 'README.md'), '# hello\n');
    writeFileSync(join(repositoryRoot, 'tracked.txt'), 'tracked\n');
    git(repositoryRoot, ['add', '.gitignore', 'README.md', 'tracked.txt']);
    git(repositoryRoot, ['commit', '-m', 'init']);

    resetXopcDatabaseSingletonForTest();
    openXopcDatabase({ path: join(stateDir, 'xopc.db') });
    projectId = new ProjectStore().create({ name: 'Hydrate Test', workspaceRoot: repositoryRoot }).id;
    manager = new LocalWorktreeManager({ store: new ExecutionEnvironmentStore(), stateDir });
  });

  afterEach(() => {
    closeXopcDatabase();
    resetXopcDatabaseSingletonForTest();
    rmSync(stateDir, { recursive: true, force: true });
  });

  it('parses .worktreeinclude patterns ignoring comments, blanks, and traversal', () => {
    expect(parseWorktreeIncludePatterns(`
      # local env files
      .env
      .env.local

      ../secret.txt
      .git/config
      !negation
      apps/*/.env/
    `)).toEqual(['.env', '.env.local', 'apps/*/.env']);
  });

  it('copies only Git-ignored .worktreeinclude files, blocks symlink escapes, and CoW-clones node_modules', async () => {
    const outsideSecret = join(stateDir, 'outside-secret.txt');
    writeFileSync(outsideSecret, 'TOP_SECRET=1\n');
    symlinkSync(outsideSecret, join(repositoryRoot, 'outside-link'));

    writeFileSync(join(repositoryRoot, '.env.local'), 'API_KEY=local-dev\n');
    mkdirSync(join(repositoryRoot, 'apps', 'api'), { recursive: true });
    writeFileSync(join(repositoryRoot, 'apps', 'api', '.env'), 'PORT=4000\n');
    writeFileSync(join(repositoryRoot, '.worktreeinclude'), [
      '.env.local',
      'apps/*/.env',
      'tracked.txt',
      'outside-link',
    ].join('\n'));
    git(repositoryRoot, ['add', '.worktreeinclude']);
    git(repositoryRoot, ['commit', '-m', 'add worktreeinclude']);

    mkdirSync(join(repositoryRoot, 'node_modules', 'pkg-a'), { recursive: true });
    writeFileSync(join(repositoryRoot, 'node_modules', 'pkg-a', 'index.js'), 'module.exports = 42;\n');

    const env = await manager.provisionManagedWorktree({
      projectId,
      repositoryPath: repositoryRoot,
      environmentId: 'env-hydrated',
    });

    expect(readFileSync(join(env.rootPath, '.env.local'), 'utf8')).toBe('API_KEY=local-dev\n');
    expect(readFileSync(join(env.rootPath, 'apps', 'api', '.env'), 'utf8')).toBe('PORT=4000\n');
    expect(existsSync(join(env.rootPath, 'outside-link'))).toBe(false);

    // Git working tree remains completely clean because hydrated files are ignored.
    expect(git(env.rootPath, ['status', '--porcelain']).trim()).toBe('');

    // On macOS APFS (same volume), root node_modules is CoW-cloned.
    if (process.platform === 'darwin') {
      expect(readFileSync(join(env.rootPath, 'node_modules', 'pkg-a', 'index.js'), 'utf8')).toBe('module.exports = 42;\n');
    }

    // Tracked file listed in .worktreeinclude was NOT treated as an ignored include.
    const direct = await hydrateManagedWorktree({ repositoryRoot, worktreePath: env.rootPath });
    expect(direct.includedFiles).not.toContain('tracked.txt');
  });
});
