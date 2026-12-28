import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const workflowPath = '.github/workflows/release-candidate.yml';
const marker = 'xopc-release-candidate:';
const laneTitle = 'xopc Release Candidate lane: ';
const releaseInputs = [
  'package.json',
  'apps/mobile-android/app/build.gradle.kts',
  'apps/mobile-ios/project.yml',
  'apps/mobile-harmony/AppScope/app.json5',
  '.github/workflows/mobile-harmony-ci.yml',
  'scripts/release-candidate.mjs',
  'scripts/encrypted-release-file.mjs',
  'apps/mobile-harmony/scripts',
];

export function verifyCandidateMain(git, sha, { allowMainAdvanced = false } = {}) {
  const main = git('ls-remote', '--refs', 'origin', 'refs/heads/main').split('\t')[0];
  if (!/^[0-9a-f]{40}$/.test(main)) throw new Error('Could not resolve origin/main');
  if (main === sha) return;
  if (!allowMainAdvanced) {
    throw new Error('Prepare a candidate at current origin/main, or use --allow-main-advanced to release an explicitly selected ancestor');
  }
  git('fetch', '--no-tags', 'origin', 'refs/heads/main');
  if (git('rev-parse', 'FETCH_HEAD') !== main) throw new Error('origin/main moved during verification. Retry the batch.');
  try {
    git('merge-base', '--is-ancestor', sha, main);
  } catch (error) {
    if (error.status !== 1) throw error;
    throw new Error('Candidate must be an ancestor of current origin/main');
  }
  const changes = git('diff', '--name-only', sha, main, '--', ...releaseInputs);
  if (changes) throw new Error(`Release manifests or HarmonyOS submission inputs changed on main:\n${changes}`);
}

export function candidateArtifacts(sha) {
  return {
    npm: [`npm-package-${sha}`],
    ios: [`xopc-native-ios-${sha}`],
    harmony: [`xopc-harmony-signed-${sha}`],
    electron: ['macos-x64-arm64', 'windows-x64', 'windows-arm64', 'linux-x64', 'linux-arm64']
      .map((target) => `xopc-electron-${target}`),
    android: ['xopc-native-android-production', 'xopc-native-android-beta'],
  };
}

export function verifyCandidateArtifacts(artifacts, sha) {
  const counts = new Map();
  for (const { name, expired } of artifacts) {
    if (!expired) counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  for (const name of Object.values(candidateArtifacts(sha)).flat()) {
    if (counts.get(name) !== 1) throw new Error(`Expected one current candidate artifact: ${name}`);
  }
}

export function candidateMarker(runId) {
  if (!/^[1-9][0-9]*$/.test(runId)) throw new Error('Expected a numeric release candidate run ID');
  return `${marker} ${runId}`;
}

export function readCandidateMarker(message) {
  const lines = message.split('\n').filter((line) => line.startsWith(marker));
  if (lines.length === 0) return '';
  const runId = lines[0].slice(marker.length).trim();
  if (lines.length !== 1 || lines[0] !== candidateMarker(runId)) {
    throw new Error('Invalid release candidate tag annotation');
  }
  return runId;
}

export function verifyCandidateRun(run, { repository, sha, lane, allowUnfinished = false }) {
  if (run.path !== workflowPath || run.event !== 'workflow_dispatch' || run.head_branch !== 'main' ||
      (lane ? run.display_title !== laneTitle + lane : run.display_title?.startsWith(laneTitle)) ||
      (!allowUnfinished && (run.status !== 'completed' || run.conclusion !== 'success')) ||
      run.head_repository?.full_name !== repository || run.head_sha !== sha) {
    throw new Error(`Run ${run.id} must be a successful ${workflowPath} run on ${repository}/main at ${sha}`);
  }
}

export function loadCandidateRun(repository, runId, sha, options) {
  candidateMarker(runId);
  const run = JSON.parse(execFileSync('gh', ['api', `repos/${repository}/actions/runs/${runId}`], { encoding: 'utf8' }));
  verifyCandidateRun(run, { repository, sha, ...options });
  return run;
}

function resolveTagCandidate({ tag, version, sha, repository, output, event, tagPrefix = 'v', recoverTag = false }) {
  let runId = '';
  if (tag) {
    if (tag !== `${tagPrefix}${version}`) throw new Error(`Release tag ${tag} does not match package version ${version}`);
    const ref = `refs/tags/${tag}`;
    const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();
    git('fetch', '--depth=1', '--no-tags', 'origin', `${ref}:${ref}`);
    runId = readCandidateMarker(git('for-each-ref', '--format=%(contents)', ref));
    const tagSha = git('rev-parse', `${ref}^{commit}`);
    if (recoverTag) {
      if (!runId || event !== 'workflow_dispatch') throw new Error('Recovery requires a tagged release candidate');
      sha = tagSha;
    }
    if ((runId || event === 'push') && tagSha !== sha) {
      throw new Error(`Tag ${tag} does not point to ${sha}`);
    }
    if (runId) loadCandidateRun(repository, runId, sha);
  }
  appendFileSync(output, `run_id=${runId}\nsource_sha=${sha}\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  resolveTagCandidate({
    tag: process.env.RELEASE_TAG,
    version: process.env.RELEASE_VERSION,
    sha: process.env.GITHUB_SHA,
    repository: process.env.GITHUB_REPOSITORY,
    output: process.env.GITHUB_OUTPUT,
    event: process.env.GITHUB_EVENT_NAME,
    tagPrefix: process.env.RELEASE_TAG_PREFIX,
    recoverTag: process.env.RECOVER_RELEASE_TAG === 'true',
  });
}
