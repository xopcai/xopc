import { readFileSync } from 'node:fs';

import { load } from 'js-yaml';
import { describe, expect, it, vi } from 'vitest';

import { classifyReleaseTestJobs, hasReleaseTestEvidence, isReleaseTestRun } from '../find-release-test-evidence.mjs';
import { checkReleaseManifests } from '../local-release-preflight.mjs';
import { evaluateCandidateRecovery } from '../recover-release-candidate.mjs';
import { applyLocalAppleLaneState, describeDispatch } from '../release-batch-report.mjs';
import {
  candidateArtifacts,
  localAppleMarkerArtifact,
  verifyCandidateArtifacts,
  verifyCandidateMain,
} from '../release-candidate.mjs';
import { canRetryUnassignedCandidate } from '../watch-release-candidate.mjs';

const candidate = '1'.repeat(40);
const newer = '2'.repeat(40);

describe('HarmonyOS dispatch modes', () => {
  const workflow = load(readFileSync(new URL('../../.github/workflows/mobile-harmony-ci.yml', import.meta.url), 'utf8')) as {
    'run-name': string;
    jobs: { 'agc-access': { steps: { if?: string; run?: string }[] } };
  };

  it('gives access checks precedence over the batch title used for release deduplication', () => {
    expect(workflow['run-name']).toMatch(/^\$\{\{ inputs\.check_agc_access && 'Check AppGallery Connect access' \|\|/);
    expect(workflow['run-name']).toContain("inputs.batch_candidate && format('HarmonyOS batch {0}', inputs.batch_candidate)");
  });

  it('rejects mixed access and release inputs before contacting Huawei', () => {
    const guard = workflow.jobs['agc-access'].steps[0];
    expect(guard.if).toContain("inputs.release_channel != 'none'");
    expect(guard.if).toContain("inputs.batch_candidate != ''");
    expect(guard.run).toContain('exit 1');
  });
});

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

  it('supports local-apple candidates and fails closed when --local-apple is omitted', () => {
    const localAppleArtifacts = Object.values(candidateArtifacts(candidate, { localApple: true }))
      .flat()
      .map((name) => ({ name, expired: false }));
    expect(localAppleArtifacts.some((a) => a.name === localAppleMarkerArtifact(candidate))).toBe(true);
    expect(localAppleArtifacts.some((a) => a.name === 'xopc-electron-macos-x64-arm64')).toBe(false);
    expect(localAppleArtifacts.some((a) => a.name === `xopc-native-ios-${candidate}`)).toBe(false);

    verifyCandidateArtifacts(localAppleArtifacts, candidate, { localApple: true });
    expect(() => verifyCandidateArtifacts(localAppleArtifacts, candidate)).toThrow('--local-apple');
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

  it('keeps local-apple Electron and iOS lanes pending until local receipts are recorded', () => {
    const pendingElectron = applyLocalAppleLaneState(
      { name: 'Electron', state: 'success', createdAt, completedAt: '2026-12-27T15:20:00Z' },
      { localApple: true, localReceipt: null, sha: candidate },
    );
    const pendingIos = applyLocalAppleLaneState(
      { name: 'iOS TestFlight', state: 'success', createdAt, completedAt: '2026-12-27T15:17:00Z' },
      { localApple: true, localReceipt: null, sha: candidate },
    );
    expect(pendingElectron.state).toBe('pending_local');
    expect(pendingElectron.completedAt).toBeNull();
    expect(pendingIos.state).toBe('pending_local');
    expect(pendingIos.completedAt).toBeNull();
    expect(describeDispatch([pendingElectron, pendingIos], Date.parse('2026-12-27T15:25:00Z'))).toMatchObject({
      state: 'running',
      withinTarget: null,
    });

    const receipt = {
      sha: candidate,
      macos: { version: '0.0.613', assetCount: 7, publishedAt: '2026-12-27T15:24:00Z' },
      ios: { version: '0.0.248', buildNumber: '2000.0.1', method: 'altool', submittedAt: '2026-12-27T15:22:00Z' },
    };
    const doneElectron = applyLocalAppleLaneState(
      { name: 'Electron', state: 'success', createdAt, completedAt: '2026-12-27T15:20:00Z' },
      { localApple: true, localReceipt: receipt, sha: candidate },
    );
    const doneIos = applyLocalAppleLaneState(
      { name: 'iOS TestFlight', state: 'success', createdAt, completedAt: '2026-12-27T15:17:00Z' },
      { localApple: true, localReceipt: receipt, sha: candidate },
    );
    expect(doneElectron).toMatchObject({ state: 'success', completedAt: '2026-12-27T15:24:00Z' });
    expect(doneIos).toMatchObject({ state: 'success', completedAt: '2026-12-27T15:22:00Z' });
    expect(describeDispatch([doneElectron, doneIos])).toMatchObject({
      state: 'success',
      dispatchSeconds: 480,
      withinTarget: true,
    });
  });
});

describe('candidate infrastructure recovery', () => {
  const run = { status: 'completed', conclusion: 'failure', run_attempt: 1 };
  const job = {
    id: 10, conclusion: 'cancelled', labels: ['macos-latest'], runner_id: null, runner_name: '', steps: [],
  };
  const noRunner = async () => [{ message: 'The job was not acquired by Runner of type hosted even after multiple attempts' }];

  it('retries up to maxRetries when macOS jobs failed to acquire a runner', async () => {
    expect(await canRetryUnassignedCandidate(run, [job], noRunner)).toBe(true);
    expect(await canRetryUnassignedCandidate({ ...run, conclusion: 'cancelled' }, [job], noRunner)).toBe(true);
    expect(await canRetryUnassignedCandidate({ ...run, run_attempt: 2 }, [job], noRunner)).toBe(true);
    expect(await canRetryUnassignedCandidate({ ...run, run_attempt: 3 }, [job], noRunner)).toBe(false);
    expect(await canRetryUnassignedCandidate({ ...run, run_attempt: 2 }, [job], noRunner, { maxRetries: 1 })).toBe(false);
    expect(await canRetryUnassignedCandidate(run, [job], async () => [])).toBe(false);
    expect(await canRetryUnassignedCandidate(run, [job], async () => [
      ...await noRunner(), { message: 'The run was canceled by @maintainer.' },
    ])).toBe(false);
  });

  it('preserves compilation and test failures for investigation', async () => {
    const compileFailure = { ...job, runner_id: 42, conclusion: 'failure' };
    expect(await canRetryUnassignedCandidate(run, [job, compileFailure], noRunner)).toBe(false);
  });

  it('evaluates cloud auto-recovery for unassigned macOS candidate runs', async () => {
    const repository = 'xopcai/xopc';
    const candidateRun = {
      id: 99,
      path: '.github/workflows/release-candidate.yml',
      event: 'workflow_dispatch',
      head_branch: 'main',
      display_title: 'xopc Release Candidate lane: ios',
      head_repository: { full_name: repository },
      head_sha: candidate,
      status: 'completed',
      conclusion: 'cancelled',
      run_attempt: 1,
    };
    const rerun = vi.fn();
    const wait = vi.fn(async () => {});
    const api = (path: string) => {
      if (path === 'actions/runs/99') return candidateRun;
      if (path === 'actions/runs/99/attempts/1/jobs?per_page=100') return { total_count: 1, jobs: [job] };
      if (path === 'check-runs/10/annotations?per_page=100') {
        return [{ message: 'The job was not acquired by Runner of type hosted even after multiple attempts' }];
      }
      throw new Error(`Unexpected path: ${path}`);
    };
    const res = await evaluateCandidateRecovery({ repository, runId: '99', maxRetries: 2 }, { api, rerun, wait });
    expect(res.action).toBe('retried');
    expect(rerun).toHaveBeenCalledWith('99');
    expect(wait).not.toHaveBeenCalled();

    const skipRes = await evaluateCandidateRecovery(
      { repository, runId: '99', maxRetries: 2 },
      { api: (p) => (p === 'actions/runs/99' ? { ...candidateRun, run_attempt: 3 } : api(p)), rerun: vi.fn(), wait },
    );
    expect(skipRes.action).toBe('skip');
  });
});

describe('candidate test reuse', () => {
  const repository = 'xopcai/xopc';
  const trustedRun = {
    path: '.github/workflows/ci.yml', head_repository: { full_name: repository },
    head_branch: 'main', event: 'push', head_sha: candidate,
  };
  const jobs = [
    { name: 'Test', conclusion: 'success', steps: [{ name: 'Verify all test shards', conclusion: 'success' }] },
    ...[1, 2, 3, 4, 5, 6].map((shard) => ({
      name: `test_shards / Test shard (${shard}/6)`,
      conclusion: 'success',
      steps: [{ name: 'Run tests', conclusion: 'success' }],
    })),
  ];

  it('requires all six successful test steps and the aggregate job', () => {
    expect(hasReleaseTestEvidence(jobs)).toBe(true);
    expect(hasReleaseTestEvidence(jobs.slice(1))).toBe(false);
    expect(hasReleaseTestEvidence(jobs.slice(0, 6))).toBe(false);
    expect(hasReleaseTestEvidence([
      ...jobs.slice(0, 6), { ...jobs[6], steps: [{ name: 'Run tests', conclusion: 'skipped' }] },
    ])).toBe(false);
  });

  it('requires the same source in this repository and the trusted CI workflow', () => {
    expect(isReleaseTestRun(trustedRun, repository, candidate)).toBe(true);
    expect(isReleaseTestRun(trustedRun, repository, newer)).toBe(false);
    expect(isReleaseTestRun({ ...trustedRun, event: 'pull_request' }, repository, candidate)).toBe(false);
    expect(isReleaseTestRun({ ...trustedRun, head_repository: { full_name: 'fork/xopc' } }, repository, candidate)).toBe(false);
  });

  it('classifies in-progress, failed, and passed test shards independently of other CI jobs', () => {
    expect(classifyReleaseTestJobs(jobs)).toBe('passed');
    expect(classifyReleaseTestJobs([
      ...jobs.slice(0, 6), { ...jobs[6], status: 'in_progress', conclusion: null },
    ])).toBe('pending');
    expect(classifyReleaseTestJobs([
      ...jobs.slice(0, 6), { ...jobs[6], status: 'completed', conclusion: 'failure' },
    ])).toBe('failed');
  });

  it('verifies local release manifests are consistent', () => {
    expect(checkReleaseManifests().ok).toBe(true);
  });
});
