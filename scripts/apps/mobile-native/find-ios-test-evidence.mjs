import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

import { canReuseIosTests } from './native-ci-scope.mjs';

export const ACTIVE_RUN_STATUSES = new Set([
  'queued',
  'in_progress',
  'waiting',
  'pending',
  'requested',
]);
export const DEFAULT_MAX_WAIT_MS = 20 * 60_000;
export const DEFAULT_POLL_INTERVAL_MS = 20_000;

function parseDurationMs(raw, fallback) {
  if (raw === undefined || raw === '') return fallback;
  const value = Number(raw);
  return Number.isFinite(value) && value >= 0 ? value : fallback;
}

export async function findIosTestEvidence(
  {
    repository,
    sha,
    maxWaitMs = DEFAULT_MAX_WAIT_MS,
    pollIntervalMs = DEFAULT_POLL_INTERVAL_MS,
  },
  {
    api,
    canReuse = canReuseIosTests,
    wait = delay,
    now = Date.now,
    log = console.log,
  },
) {
  const isEligibleRun = (run) => {
    if (run.head_repository?.full_name !== repository) return false;
    if (!['push', 'workflow_dispatch'].includes(run.event)) return false;
    try {
      return canReuse(run.head_sha, sha);
    } catch {
      return false;
    }
  };

  const hasVerifiedTestStep = (run) => {
    const { jobs = [] } = api(
      `actions/runs/${run.id}/attempts/${run.run_attempt}/jobs?per_page=100`,
    );
    return jobs.some(
      (job) =>
        job.name === 'quality' &&
        job.conclusion === 'success' &&
        Array.isArray(job.steps) &&
        job.steps.some(
          (step) =>
            step.name === 'Run simulator tests for release reuse' &&
            step.conclusion === 'success',
        ),
    );
  };

  const findReusableSuccessRun = () => {
    const { workflow_runs: runs = [] } = api(
      'actions/workflows/mobile-ios-ci.yml/runs?branch=main&status=success&per_page=10',
    );
    for (const run of runs) {
      if (!isEligibleRun(run)) continue;
      if (hasVerifiedTestStep(run)) return run.id;
    }
    return null;
  };

  const immediateMatch = findReusableSuccessRun();
  if (immediateMatch !== null) return immediateMatch;

  if (maxWaitMs <= 0) return null;

  const { workflow_runs: recentRuns = [] } = api(
    'actions/workflows/mobile-ios-ci.yml/runs?branch=main&per_page=10',
  );
  const activeRun = recentRuns.find(
    (run) => ACTIVE_RUN_STATUSES.has(run.status) && isEligibleRun(run),
  );
  if (!activeRun) return null;

  const deadline = now() + maxWaitMs;
  const shortSha = String(activeRun.head_sha ?? '').slice(0, 12);
  log(
    `Waiting up to ${Math.ceil(maxWaitMs / 60_000)}m for active iOS CI run ${activeRun.id} (${activeRun.status}) at ${shortSha} to avoid duplicate simulator tests.`,
  );

  while (now() < deadline) {
    const sleepMs = Math.min(pollIntervalMs, Math.max(0, deadline - now()));
    if (sleepMs > 0) await wait(sleepMs);
    const current = api(`actions/runs/${activeRun.id}`);
    if (current.status === 'completed') {
      if (current.conclusion === 'success' && hasVerifiedTestStep(current)) {
        log(`Reusing completed iOS CI run ${current.id} for simulator test evidence.`);
        return current.id;
      }
      log(
        `Active iOS CI run ${current.id} completed without reusable simulator test evidence (conclusion=${current.conclusion ?? 'unknown'}).`,
      );
      return findReusableSuccessRun();
    }
  }

  log(
    `Timed out waiting for active iOS CI run ${activeRun.id}; candidate build will run simulator tests.`,
  );
  return findReusableSuccessRun();
}

async function main() {
  const { GITHUB_REPOSITORY, GITHUB_SHA, GITHUB_OUTPUT } = process.env;
  const api = (path) =>
    JSON.parse(
      execFileSync('gh', ['api', `repos/${GITHUB_REPOSITORY}/${path}`], {
        encoding: 'utf8',
        timeout: 15_000,
      }),
    );

  try {
    const runId = await findIosTestEvidence(
      {
        repository: GITHUB_REPOSITORY,
        sha: GITHUB_SHA,
        maxWaitMs: parseDurationMs(
          process.env.IOS_TEST_EVIDENCE_WAIT_MS,
          DEFAULT_MAX_WAIT_MS,
        ),
        pollIntervalMs: parseDurationMs(
          process.env.IOS_TEST_EVIDENCE_POLL_MS,
          DEFAULT_POLL_INTERVAL_MS,
        ),
      },
      { api },
    );
    if (runId !== null) {
      appendFileSync(GITHUB_OUTPUT, `run_id=${runId}\n`);
    }
  } catch (error) {
    console.log(
      `Could not verify reusable iOS tests. The candidate will run its simulator tests. ${error.message}`,
    );
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
