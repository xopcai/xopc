import { execFileSync } from 'node:child_process';
import { parseArgs } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

import { candidateArtifacts, verifyCandidateRun } from './release-candidate.mjs';

export async function canRetryUnassignedCandidate(run, jobs, annotations, { maxRetries = 2 } = {}) {
  if (run.status !== 'completed' || !['failure', 'cancelled'].includes(run.conclusion) || run.run_attempt > maxRetries) {
    return false;
  }
  const unsuccessful = jobs.filter((job) => !['success', 'skipped'].includes(job.conclusion));
  if (!unsuccessful.length || unsuccessful.some((job) =>
    !['failure', 'cancelled'].includes(job.conclusion) || job.runner_id || job.runner_name ||
    job.steps.length || !job.labels.some((label) => label.startsWith('macos-')))) return false;

  const reasons = await Promise.all(unsuccessful.map((job) => annotations(job.id)));
  return reasons.every((entries) => entries.some(({ message }) =>
    message.includes('The job was not acquired by Runner of type hosted')) &&
    !entries.some(({ message }) => /the run was cancel(l)?ed by/i.test(message)));
}

async function watch() {
  const { positionals: ids, values: options } = parseArgs({
    allowPositionals: true,
    options: {
      retry: { type: 'boolean' },
      'max-retries': { type: 'string', default: '2' },
      repo: { type: 'string', default: 'xopcai/xopc' },
    },
  });
  const maxRetries = Number(options['max-retries']);
  if (ids.length === 0 || ids.some((id) => !/^[1-9][0-9]*$/.test(id)) ||
      !/^[\w.-]+\/[\w.-]+$/.test(options.repo) || !Number.isInteger(maxRetries) || maxRetries < 0 || maxRetries > 3) {
    throw new Error('Usage: node scripts/watch-release-candidate.mjs [--retry] [--max-retries 0-3] [--repo OWNER/REPO] RUN_ID...');
  }

  const gh = (...args) => execFileSync('gh', args, {
    encoding: 'utf8', timeout: 25_000, maxBuffer: 16 * 1024 * 1024,
  });
  const api = (path) => JSON.parse(gh('api', `repos/${options.repo}/${path}`));
  const remaining = new Set(ids);
  const displayed = new Map();
  const requestedAttempt = new Map();
  const deadline = Date.now() + 3 * 60 * 60_000;

  while (remaining.size && Date.now() < deadline) {
    for (const id of remaining) {
      let run;
      try {
        run = api(`actions/runs/${id}`);
      } catch (error) {
        console.error(`Could not read candidate ${id}. Will check again: ${error.message}`);
        continue;
      }
      const lane = /^xopc Release Candidate lane: (\w+)$/.exec(run.display_title)?.[1];
      if (lane && !Object.hasOwn(candidateArtifacts(run.head_sha), lane)) throw new Error(`Unknown candidate lane: ${lane}`);
      verifyCandidateRun(run, { repository: options.repo, sha: run.head_sha, lane, allowUnfinished: true });

      const status = `${run.run_attempt} ${run.conclusion ?? run.status}`;
      if (displayed.get(id) !== status) {
        console.log(`${lane ?? 'all'} ${id} at ${run.head_sha}: attempt ${status} · ${run.html_url}`);
        displayed.set(id, status);
      }
      if (run.status !== 'completed') continue;
      if (requestedAttempt.get(id) === run.run_attempt) continue;

      if (options.retry && ['failure', 'cancelled'].includes(run.conclusion) && run.run_attempt <= maxRetries) {
        try {
          const path = `actions/runs/${id}/attempts/${run.run_attempt}/jobs?per_page=100`;
          const { total_count, jobs } = api(path);
          const eligible = jobs.length === total_count && await canRetryUnassignedCandidate(
            run, jobs, (job) => api(`check-runs/${job}/annotations?per_page=100`), { maxRetries },
          );
          if (eligible) {
            // Back off briefly before subsequent retries during a GitHub macOS capacity spike.
            if (run.run_attempt > 1) await delay(30_000);
            // A maintainer may have already retried while the check annotations were loading.
            const current = api(`actions/runs/${id}`);
            if (current.status !== 'completed' || current.run_attempt !== run.run_attempt) continue;
            requestedAttempt.set(id, run.run_attempt);
            try {
              gh('run', 'rerun', id, '--failed', '--repo', options.repo);
              console.log(`Requested retry #${run.run_attempt} (of ${maxRetries}) for unassigned macOS jobs in ${id}.`);
            } catch (error) {
              // The request may have reached GitHub. Read it back before deciding what happened.
              console.error(`Retry request for ${id} returned an error. Checking remote state: ${error.message}`);
              const after = api(`actions/runs/${id}`);
              if (after.run_attempt === run.run_attempt && after.status === 'completed') {
                remaining.delete(id);
                process.exitCode = 1;
              }
            }
            continue;
          }
        } catch (error) {
          console.error(`Unable to confirm retry for ${id}: ${error.message}`);
        }
      }
      remaining.delete(id);
      if (run.conclusion !== 'success') process.exitCode = 1;
    }
    if (remaining.size) await delay(15_000);
  }

  if (remaining.size) throw new Error(`Timed out watching candidate runs: ${[...remaining].join(', ')}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await watch();
}
