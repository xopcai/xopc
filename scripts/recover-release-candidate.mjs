#!/usr/bin/env node
/**
 * One-shot recovery evaluator for GitHub Actions `workflow_run` automation.
 * Retries a completed `xopc Release Candidate` run on `main` only when every
 * unsuccessful job was a macOS job with no runner acquired, zero executed steps,
 * an explicit GitHub runner-acquisition failure annotation, and no human cancel.
 */
import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

import { candidateArtifacts, verifyCandidateRun } from './release-candidate.mjs';
import { canRetryUnassignedCandidate } from './watch-release-candidate.mjs';

export async function evaluateCandidateRecovery(
  { repository, runId, maxRetries = 2 },
  { api, rerun, wait = delay } = {},
) {
  const run = api(`actions/runs/${runId}`);
  const lane = /^xopc Release Candidate lane: (\w+)$/.exec(run.display_title)?.[1];
  if (lane && !Object.hasOwn(candidateArtifacts(run.head_sha), lane)) {
    throw new Error(`Unknown candidate lane: ${lane}`);
  }
  verifyCandidateRun(run, { repository, sha: run.head_sha, lane, allowUnfinished: true });

  if (run.status !== 'completed') {
    return { action: 'skip', reason: `run is ${run.status}`, lane, run };
  }
  if (!['failure', 'cancelled'].includes(run.conclusion)) {
    return { action: 'skip', reason: `conclusion is ${run.conclusion}`, lane, run };
  }
  if (run.run_attempt > maxRetries) {
    return { action: 'skip', reason: `attempt ${run.run_attempt} exceeds maxRetries=${maxRetries}`, lane, run };
  }

  const { total_count: totalCount, jobs } = api(
    `actions/runs/${runId}/attempts/${run.run_attempt}/jobs?per_page=100`,
  );
  if (jobs.length !== totalCount) {
    return { action: 'skip', reason: `incomplete job listing (${jobs.length}/${totalCount})`, lane, run };
  }

  const eligible = await canRetryUnassignedCandidate(
    run,
    jobs,
    (jobId) => api(`check-runs/${jobId}/annotations?per_page=100`),
    { maxRetries },
  );
  if (!eligible) {
    return { action: 'skip', reason: 'not exclusively unassigned macOS runner acquisition failure', lane, run };
  }

  if (run.run_attempt > 1) {
    await wait(run.run_attempt === 2 ? 60_000 : 120_000);
  }
  const current = api(`actions/runs/${runId}`);
  if (current.status !== 'completed' || current.run_attempt !== run.run_attempt) {
    return { action: 'skip', reason: 'already retried concurrently', lane, run: current };
  }

  rerun(runId);
  return { action: 'retried', attempt: run.run_attempt, maxRetries, lane, run };
}

async function main() {
  const repository = process.env.GITHUB_REPOSITORY;
  const runId = process.env.TARGET_RUN_ID;
  const maxRetries = Number(process.env.MAX_RETRIES ?? '2');
  if (!repository || !runId || !/^[1-9][0-9]*$/.test(runId) || !Number.isInteger(maxRetries) || maxRetries < 0 || maxRetries > 3) {
    throw new Error('Requires GITHUB_REPOSITORY, numeric TARGET_RUN_ID, and MAX_RETRIES (0-3)');
  }

  const gh = (...args) => execFileSync('gh', args, {
    encoding: 'utf8',
    timeout: 25_000,
    maxBuffer: 16 * 1024 * 1024,
  });
  const api = (path) => JSON.parse(gh('api', `repos/${repository}/${path}`));
  const rerun = (id) => gh('run', 'rerun', id, '--failed', '--repo', repository);

  const result = await evaluateCandidateRecovery({ repository, runId, maxRetries }, { api, rerun });
  const label = result.lane ?? 'all';
  const line = result.action === 'retried'
    ? `Retried failed unassigned macOS jobs for candidate ${runId} (lane=${label}, retry #${result.attempt}/${result.maxRetries}).`
    : `Skipped auto-retry for candidate ${runId} (lane=${label}): ${result.reason}.`;
  console.log(line);
  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${line}\n`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
