import { describe, expect, it, vi } from 'vitest';

import { describeDispatch } from '../release-batch-report.mjs';
import { candidateArtifacts, verifyCandidateArtifacts, verifyCandidateMain } from '../release-candidate.mjs';

const candidate = '1'.repeat(40);
const newer = '2'.repeat(40);

function gitAt(main: string, options: { fetched?: string; changes?: string; unrelated?: boolean } = {}) {
  return vi.fn((command: string, ...args: string[]) => {
    switch (command) {
      case 'ls-remote': return `${main}\trefs/heads/main`;
      case 'fetch': return '';
      case 'rev-parse': return options.fetched ?? main;
      case 'merge-base':
        expect(args).toEqual(['--is-ancestor', candidate, main]);
        if (options.unrelated) throw Object.assign(new Error('not an ancestor'), { status: 1 });
        return '';
      case 'diff':
        expect(args.slice(0, 4)).toEqual(['--name-only', candidate, main, '--']);
        expect(args).toContain('.github/workflows/mobile-harmony-ci.yml');
        return options.changes ?? '';
      default: throw new Error(`Unexpected git command: ${command}`);
    }
  });
}

describe('batch candidate source', () => {
  it('does not fetch when the candidate is current main', () => {
    const git = gitAt(candidate);
    verifyCandidateMain(git, candidate);
    expect(git).toHaveBeenCalledTimes(1);
  });

  it('requires explicit opt-in for an ancestor', () => {
    expect(() => verifyCandidateMain(gitAt(newer), candidate)).toThrow('--allow-main-advanced');
    verifyCandidateMain(gitAt(newer), candidate, { allowMainAdvanced: true });
  });

  it.each([
    [{ fetched: '3'.repeat(40) }, 'main moved'],
    [{ unrelated: true }, 'ancestor'],
    [{ changes: 'package.json' }, 'package.json'],
  ])('rejects unsafe drift %o', (gitOptions, error) => {
    expect(() => verifyCandidateMain(gitAt(newer, gitOptions), candidate, { allowMainAdvanced: true })).toThrow(error);
  });

  it('fails closed when the remote branch cannot be resolved', () => {
    expect(() => verifyCandidateMain(gitAt(''), candidate)).toThrow('Could not resolve origin/main');
  });
});

describe('batch candidate artifacts', () => {
  const artifacts = Object.values(candidateArtifacts(candidate)).flat().map((name) => ({ name, expired: false }));

  it('accepts one current artifact per requirement and ignores old copies', () => {
    verifyCandidateArtifacts([...artifacts, { ...artifacts[0], expired: true }], candidate);
  });

  it('rejects expired and ambiguous artifacts before operations start', () => {
    expect(() => verifyCandidateArtifacts([{ ...artifacts[0], expired: true }, ...artifacts.slice(1)], candidate))
      .toThrow(artifacts[0].name);
    expect(() => verifyCandidateArtifacts([...artifacts, artifacts[0]], candidate)).toThrow(artifacts[0].name);
  });
});

describe('release dispatch target', () => {
  const createdAt = '2026-12-27T15:16:00Z';
  const submissions = (completedAt: string) => Array.from({ length: 5 }, () => ({
    state: 'success', createdAt, completedAt,
  }));

  it('counts 25 minutes as meeting the target and exposes a miss separately', () => {
    expect(describeDispatch(submissions('2026-12-27T15:41:00Z'))).toMatchObject({
      dispatchSeconds: 1500, withinTarget: true,
    });
    expect(describeDispatch(submissions('2026-12-27T15:41:00.100Z'))).toMatchObject({
      dispatchSeconds: 1500, withinTarget: false,
    });
  });

  it('does not count an untriggered or unfinished batch as a successful dispatch', () => {
    expect(describeDispatch([])).toMatchObject({ elapsedSeconds: null, dispatchSeconds: null, withinTarget: null });
    expect(describeDispatch([{ state: 'queued', createdAt }], Date.parse('2026-12-27T15:42:00Z'))).toMatchObject({
      elapsedSeconds: 1560, dispatchSeconds: null, withinTarget: null,
    });
  });

  it('stops the timer when every lane is terminal even if the batch failed', () => {
    const completedAt = '2026-12-27T15:35:00Z';
    const failed = { state: 'failure', createdAt, completedAt };
    expect(describeDispatch([...submissions(completedAt).slice(1), failed], Date.parse('2026-12-27T16:00:00Z')))
      .toMatchObject({ elapsedSeconds: 1140, dispatchSeconds: null, withinTarget: null, state: 'failed' });
  });
});
