import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { resolveTagCandidate } from '../release-candidate.mjs';

const tempDirs: string[] = [];

function createTempRepo() {
  const base = mkdtempSync(join(tmpdir(), 'xopc-release-candidate-test-'));
  tempDirs.push(base);
  const origin = join(base, 'origin.git');
  const work = join(base, 'work');
  execFileSync('git', ['init', '--bare', origin]);
  execFileSync('git', ['clone', origin, work]);
  const git = (...args: string[]) => execFileSync('git', ['-C', work, ...args], { encoding: 'utf8' }).trim();
  git('config', 'user.email', 'test@example.com');
  git('config', 'user.name', 'Test User');

  writeFileSync(join(work, 'README.md'), 'first\n');
  git('add', 'README.md');
  git('commit', '-m', 'first');
  const firstSha = git('rev-parse', 'HEAD');
  git('tag', 'v1.0.0', firstSha);
  git('push', 'origin', 'HEAD', '--tags');

  writeFileSync(join(work, 'README.md'), 'second\n');
  git('add', 'README.md');
  git('commit', '-m', 'second');
  const secondSha = git('rev-parse', 'HEAD');

  return { work, firstSha, secondSha, outputPath: join(base, 'github-output.txt') };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('resolveTagCandidate', () => {
  it('rejects workflow_dispatch when an unmarked release tag points to a different commit SHA', () => {
    const { work, secondSha, outputPath } = createTempRepo();
    const prevCwd = process.cwd();
    process.chdir(work);
    try {
      expect(() =>
        resolveTagCandidate({
          tag: 'v1.0.0',
          version: '1.0.0',
          sha: secondSha,
          repository: 'xopcai/xopc',
          output: outputPath,
          event: 'workflow_dispatch',
        }),
      ).toThrow(`Tag v1.0.0 does not point to ${secondSha}`);
    } finally {
      process.chdir(prevCwd);
    }
  });

  it('accepts workflow_dispatch when an unmarked release tag points to the exact commit SHA', () => {
    const { work, firstSha, outputPath } = createTempRepo();
    const prevCwd = process.cwd();
    process.chdir(work);
    try {
      resolveTagCandidate({
        tag: 'v1.0.0',
        version: '1.0.0',
        sha: firstSha,
        repository: 'xopcai/xopc',
        output: outputPath,
        event: 'workflow_dispatch',
      });
      expect(readFileSync(outputPath, 'utf8')).toContain(`source_sha=${firstSha}`);
    } finally {
      process.chdir(prevCwd);
    }
  });
});
