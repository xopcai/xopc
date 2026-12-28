import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

const SHARD_COUNT = 6;
const requiredJobs = ['Test', ...Array.from({ length: SHARD_COUNT }, (_, i) => `test_shards / Test shard (${i + 1}/${SHARD_COUNT})`)];

export function isReleaseTestRun(run, repository, sha) {
  return run.path === '.github/workflows/ci.yml' && run.head_repository?.full_name === repository &&
    run.head_branch === 'main' && run.head_sha === sha && ['push', 'workflow_dispatch'].includes(run.event);
}

export function hasReleaseTestEvidence(jobs) {
  return requiredJobs.every((name) => {
    const job = jobs.find((item) => item.name === name);
    const step = name === 'Test' ? 'Verify all test shards' : 'Run tests';
    return job?.conclusion === 'success' &&
      job.steps?.some((item) => item.name === step && item.conclusion === 'success');
  });
}

export function classifyReleaseTestJobs(jobs) {
  if (hasReleaseTestEvidence(jobs)) return 'passed';
  for (const name of requiredJobs) {
    const job = jobs.find((item) => item.name === name);
    if (!job) continue;
    if (job.status === 'completed' && job.conclusion !== 'success') return 'failed';
  }
  return 'pending';
}

async function findEvidence() {
  const { GITHUB_REPOSITORY: repository, GITHUB_SHA: sha, GITHUB_OUTPUT: output } = process.env;
  const api = (path) => JSON.parse(execFileSync('gh', ['api', `repos/${repository}/${path}`], {
    encoding: 'utf8',
    timeout: 15_000,
  }));

  const deadline = Date.now() + 10 * 60_000;
  for (;;) {
    const { workflow_runs: runs } = api(`actions/workflows/ci.yml/runs?branch=main&head_sha=${sha}&per_page=20`);
    const candidates = runs.filter((run) => isReleaseTestRun(run, repository, sha));
    let hasPendingTests = false;
    for (const run of candidates) {
      if (run.status === 'completed' && run.conclusion === 'cancelled') continue;
      const { jobs } = api(`actions/runs/${run.id}/attempts/${run.run_attempt}/jobs?per_page=100`);
      const state = classifyReleaseTestJobs(jobs);
      if (state === 'passed') {
        appendFileSync(output, `run_id=${run.id}\n`);
        console.log(`Reusing ${SHARD_COUNT} test shards from main CI run ${run.id} at ${sha}.`);
        return;
      }
      if (state === 'pending' && run.status !== 'completed') {
        hasPendingTests = true;
      }
    }
    if (Date.now() >= deadline || !hasPendingTests) return;
    await delay(15_000);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    await findEvidence();
  } catch (error) {
    console.log(`Could not verify main CI evidence: ${error.message}`);
  }
}
