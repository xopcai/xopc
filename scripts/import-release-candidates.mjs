import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { candidateArtifacts, loadCandidateRun } from './release-candidate.mjs';

const {
  GITHUB_OUTPUT, GITHUB_REPOSITORY, GITHUB_SHA, GITHUB_STEP_SUMMARY, CANDIDATE_LANE, CANDIDATE_IMPORTS, CANDIDATE_SKIP_APPLE,
} = process.env;
const skipApple = CANDIDATE_SKIP_APPLE === 'true';
if (skipApple && CANDIDATE_LANE !== 'all' && CANDIDATE_LANE !== 'electron') {
  throw new Error('skip_apple is only supported with lane=all or lane=electron');
}
const requiredArtifacts = candidateArtifacts(GITHUB_SHA, { localApple: skipApple });
const imports = JSON.parse(CANDIDATE_IMPORTS || '{}');
if (!imports || Array.isArray(imports) || typeof imports !== 'object') {
  throw new Error('Candidate imports must map platform names to Actions run IDs');
}
const validLanes = new Set(['npm', 'ios', 'harmony', 'electron', 'android']);
if (CANDIDATE_LANE !== 'all' && !validLanes.has(CANDIDATE_LANE)) {
  throw new Error(`Unknown candidate lane: ${CANDIDATE_LANE}`);
}
if (CANDIDATE_LANE !== 'all' && Object.keys(imports).length) {
  throw new Error('Only the full release candidate can import platform artifacts');
}

const include = [];
for (const [lane, value] of Object.entries(imports)) {
  if (!validLanes.has(lane)) throw new Error(`Unknown candidate lane: ${lane}`);
  if (skipApple && lane === 'ios') throw new Error('Cannot import ios lane when skip_apple=true');
  const runId = typeof value === 'number' && Number.isSafeInteger(value) ? String(value) : value;
  if (typeof runId !== 'string' || !/^[1-9][0-9]*$/.test(runId)) {
    throw new Error(`Invalid run ID for ${lane}`);
  }
  loadCandidateRun(GITHUB_REPOSITORY, runId, GITHUB_SHA, { lane });
  const artifactPages = JSON.parse(execFileSync('gh', [
    'api', '--paginate', '--slurp', `repos/${GITHUB_REPOSITORY}/actions/runs/${runId}/artifacts?per_page=100`,
  ], { encoding: 'utf8' }));
  const artifacts = artifactPages.flatMap((page) => page.artifacts);
  for (const name of requiredArtifacts[lane]) {
    const matches = artifacts.filter((artifact) => artifact.name === name && !artifact.expired);
    if (matches.length !== 1) throw new Error(`Expected one current ${name} artifact in run ${runId}`);
    include.push({ name, run_id: runId, artifact_id: String(matches[0].id) });
  }
  if (GITHUB_STEP_SUMMARY) {
    appendFileSync(GITHUB_STEP_SUMMARY, `- ${lane} artifacts from [run ${runId}](https://github.com/${GITHUB_REPOSITORY}/actions/runs/${runId})\n`);
  }
}

const outputs = ['npm', 'ios', 'harmony', 'electron', 'android'].map((lane) => {
  const active = (CANDIDATE_LANE === 'all' || CANDIDATE_LANE === lane) && !Object.hasOwn(imports, lane);
  return `${lane}=${skipApple && lane === 'ios' ? false : active}`;
});
outputs.push(`skip_apple=${skipApple}`, `has_imports=${include.length > 0}`, `artifacts=${JSON.stringify({ include })}`);
appendFileSync(GITHUB_OUTPUT, outputs.join('\n') + '\n');
