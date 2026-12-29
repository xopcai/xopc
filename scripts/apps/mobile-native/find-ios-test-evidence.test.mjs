import assert from 'node:assert/strict';
import { test } from 'node:test';

import { findIosTestEvidence } from './find-ios-test-evidence.mjs';

const REPO = 'xopcai/xopc';
const HEAD_SHA = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';

function makeRun(overrides = {}) {
  return {
    id: 1001,
    run_attempt: 1,
    event: 'push',
    status: 'completed',
    conclusion: 'success',
    head_sha: HEAD_SHA,
    head_repository: { full_name: REPO },
    ...overrides,
  };
}

function makeVerifiedJobs() {
  return {
    jobs: [
      {
        name: 'quality',
        conclusion: 'success',
        steps: [
          {
            name: 'Run simulator tests for release reuse',
            conclusion: 'success',
          },
        ],
      },
    ],
  };
}

test('returns an existing verified success run immediately without waiting', async () => {
  const waits = [];
  const api = (path) => {
    if (path === 'actions/workflows/mobile-ios-ci.yml/runs?branch=main&status=success&per_page=10') {
      return { workflow_runs: [makeRun({ id: 501 })] };
    }
    if (path === 'actions/runs/501/attempts/1/jobs?per_page=100') {
      return makeVerifiedJobs();
    }
    throw new Error(`Unexpected API call: ${path}`);
  };

  const result = await findIosTestEvidence(
    { repository: REPO, sha: HEAD_SHA, maxWaitMs: 60_000, pollIntervalMs: 1_000 },
    {
      api,
      canReuse: () => true,
      wait: async (ms) => {
        waits.push(ms);
      },
      log: () => {},
    },
  );

  assert.equal(result, 501);
  assert.deepEqual(waits, []);
});

test('waits for an active reusable iOS CI run and reuses it once verified', async () => {
  let clock = 0;
  let polls = 0;
  const waits = [];

  const api = (path) => {
    if (path === 'actions/workflows/mobile-ios-ci.yml/runs?branch=main&status=success&per_page=10') {
      return { workflow_runs: [] };
    }
    if (path === 'actions/workflows/mobile-ios-ci.yml/runs?branch=main&per_page=10') {
      return { workflow_runs: [makeRun({ id: 702, status: 'in_progress', conclusion: null })] };
    }
    if (path === 'actions/runs/702') {
      polls += 1;
      return polls < 2
        ? makeRun({ id: 702, status: 'in_progress', conclusion: null })
        : makeRun({ id: 702, status: 'completed', conclusion: 'success' });
    }
    if (path === 'actions/runs/702/attempts/1/jobs?per_page=100') {
      return makeVerifiedJobs();
    }
    throw new Error(`Unexpected API call: ${path}`);
  };

  const result = await findIosTestEvidence(
    { repository: REPO, sha: HEAD_SHA, maxWaitMs: 60_000, pollIntervalMs: 5_000 },
    {
      api,
      canReuse: () => true,
      now: () => clock,
      wait: async (ms) => {
        waits.push(ms);
        clock += ms;
      },
      log: () => {},
    },
  );

  assert.equal(result, 702);
  assert.deepEqual(waits, [5_000, 5_000]);
});

test('falls back cleanly when active iOS CI run completes without running simulator tests', async () => {
  let clock = 0;
  const api = (path) => {
    if (path === 'actions/workflows/mobile-ios-ci.yml/runs?branch=main&status=success&per_page=10') {
      return { workflow_runs: [] };
    }
    if (path === 'actions/workflows/mobile-ios-ci.yml/runs?branch=main&per_page=10') {
      return { workflow_runs: [makeRun({ id: 803, status: 'queued', conclusion: null })] };
    }
    if (path === 'actions/runs/803') {
      return makeRun({ id: 803, status: 'completed', conclusion: 'success' });
    }
    if (path === 'actions/runs/803/attempts/1/jobs?per_page=100') {
      return {
        jobs: [{ name: 'quality', conclusion: 'skipped', steps: [] }],
      };
    }
    throw new Error(`Unexpected API call: ${path}`);
  };

  const result = await findIosTestEvidence(
    { repository: REPO, sha: HEAD_SHA, maxWaitMs: 60_000, pollIntervalMs: 5_000 },
    {
      api,
      canReuse: () => true,
      now: () => clock,
      wait: async (ms) => {
        clock += ms;
      },
      log: () => {},
    },
  );

  assert.equal(result, null);
});

test('stops waiting after timeout and ignores ineligible active runs', async () => {
  let clock = 0;
  const waits = [];
  const api = (path) => {
    if (path === 'actions/workflows/mobile-ios-ci.yml/runs?branch=main&status=success&per_page=10') {
      return { workflow_runs: [] };
    }
    if (path === 'actions/workflows/mobile-ios-ci.yml/runs?branch=main&per_page=10') {
      return {
        workflow_runs: [
          makeRun({ id: 901, status: 'in_progress', event: 'pull_request', conclusion: null }),
          makeRun({ id: 902, status: 'in_progress', head_repository: { full_name: 'fork/xopc' }, conclusion: null }),
          makeRun({ id: 903, status: 'in_progress', conclusion: null }),
        ],
      };
    }
    if (path === 'actions/runs/903') {
      return makeRun({ id: 903, status: 'in_progress', conclusion: null });
    }
    throw new Error(`Unexpected API call: ${path}`);
  };

  const result = await findIosTestEvidence(
    { repository: REPO, sha: HEAD_SHA, maxWaitMs: 12_000, pollIntervalMs: 5_000 },
    {
      api,
      canReuse: () => true,
      now: () => clock,
      wait: async (ms) => {
        waits.push(ms);
        clock += ms;
      },
      log: () => {},
    },
  );

  assert.equal(result, null);
  assert.deepEqual(waits, [5_000, 5_000, 2_000]);
});
