import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';

import { canReuseIosTests } from './native-ci-scope.mjs';

const { GITHUB_REPOSITORY, GITHUB_SHA, GITHUB_OUTPUT } = process.env;
const api = (path) => JSON.parse(execFileSync('gh', ['api', `repos/${GITHUB_REPOSITORY}/${path}`], {
  encoding: 'utf8',
  timeout: 15_000,
}));

try {
  const { workflow_runs: runs } = api(
    'actions/workflows/mobile-ios-ci.yml/runs?branch=main&status=success&per_page=10',
  );
  for (const run of runs) {
    if (run.head_repository?.full_name !== GITHUB_REPOSITORY ||
        !['push', 'workflow_dispatch'].includes(run.event)) continue;
    try {
      if (!canReuseIosTests(run.head_sha, GITHUB_SHA)) continue;
    } catch {
      continue;
    }
    const { jobs } = api(`actions/runs/${run.id}/attempts/${run.run_attempt}/jobs?per_page=100`);
    if (jobs.some((job) => job.name === 'quality' && job.conclusion === 'success' &&
        job.steps.some((step) => step.name === 'Run simulator tests for release reuse' && step.conclusion === 'success'))) {
      appendFileSync(GITHUB_OUTPUT, `run_id=${run.id}\n`);
      break;
    }
  }
} catch (error) {
  console.log(`Could not verify reusable iOS tests. The candidate will run its simulator tests. ${error.message}`);
}
