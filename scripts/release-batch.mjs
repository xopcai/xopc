import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import {
  candidateMarker, loadCandidateRun, readCandidateMarker, verifyCandidateArtifacts, verifyCandidateMain,
} from './release-candidate.mjs';
import { resolveNpmTag } from './npm-release-preflight.mjs';
import { collectReleaseReport, listWorkflowRuns, printReleaseReport } from './release-batch-report.mjs';

const command = (bin, ...args) => execFileSync(bin, args, { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }).trim();
const git = (...args) => command('git', ...args);
const gh = (...args) => command('gh', ...args);

const { values: args } = parseArgs({
  options: {
    candidate: { type: 'string' },
    execute: { type: 'boolean' },
    status: { type: 'boolean' },
    json: { type: 'boolean' },
    'store-status': { type: 'boolean' },
    'allow-main-advanced': { type: 'boolean' },
    'local-apple': { type: 'boolean' },
    'resume-package-id': { type: 'string' },
    'resume-version-id': { type: 'string' },
  },
});

process.chdir(git('rev-parse', '--show-toplevel'));
const sha = git('rev-parse', 'HEAD');
const { version: npmVersion } = JSON.parse(readFileSync('package.json', 'utf8'));
resolveNpmTag(npmVersion);
const mobileVersion = command(process.execPath, 'scripts/apps/mobile-native/bump-patch-version.mjs', '--print-current');
const { app: harmony } = JSON.parse(readFileSync('apps/mobile-harmony/AppScope/app.json5', 'utf8'));
if (!/^\d+\.\d+\.\d+$/.test(harmony.versionName) || !Number.isSafeInteger(harmony.versionCode) || harmony.versionCode < 1) {
  throw new Error('Invalid HarmonyOS release version');
}
const tags = [`v${npmVersion}`, `mobile-android-v${mobileVersion}`, `mobile-ios-v${mobileVersion}`];
const candidate = args.candidate;
const resumePackage = args['resume-package-id'];
const resumeVersion = args['resume-version-id'];
const resuming = Boolean(resumePackage || resumeVersion);
if (resuming && !args.execute) throw new Error('Resume IDs are only used with --execute');
if (args.execute && args.status) throw new Error('Select either --execute or --status');
if (!args.status && (args.json || args['store-status'])) throw new Error('--json and --store-status require --status');
if (args.status && args['allow-main-advanced']) throw new Error('--allow-main-advanced applies to the release plan and execution');
if ((args.execute || args['allow-main-advanced']) && !candidate) throw new Error('--candidate RUN_ID is required');
const annotation = candidate ? candidateMarker(candidate) : '';

function releaseRepo() {
  const origin = git('remote', 'get-url', 'origin');
  const repo = /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([\w.-]+\/[\w.-]+?)(?:\.git)?$/.exec(origin)?.[1];
  if (!repo) throw new Error('origin must be the GitHub release repository');
  return repo;
}

if (args.status) {
  if (!candidate) throw new Error('--status requires --candidate RUN_ID');
  const repo = releaseRepo();
  const candidateRun = loadCandidateRun(repo, candidate, sha, { allowUnfinished: true });
  const report = await collectReleaseReport({ repo, candidate, sha, candidateRun, tags, harmony, storeStatus: args['store-status'] });
  printReleaseReport(report, args.json);
  process.exit(0);
}

console.log(`Source: ${sha}\nCandidate run: ${candidate || '(required for execution)'}`);
console.log(`Atomic tag push: ${tags.join(', ')}`);
console.log(`HarmonyOS internal test: ${harmony.versionName} (build ${harmony.versionCode}), pinned to ${sha}`);
if (args['local-apple']) {
  console.log('Local Apple mode: macOS Electron & iOS are built and published directly via `pnpm run release:local-apple`.');
}
if (args['allow-main-advanced']) console.log('Allow this verified candidate if main advances with the same release inputs.');

if (!candidate) {
  console.log('Local plan. Pass --candidate RUN_ID to verify the release.');
} else {
  if (git('status', '--porcelain')) throw new Error('Use a clean checkout at the candidate commit');

  const repo = releaseRepo();
  const run = loadCandidateRun(repo, candidate, sha);

  const refs = tags.map((tag) => `refs/tags/${tag}`);
  const remoteRefs = git('ls-remote', '--refs', 'origin', ...refs);
  const present = new Map(remoteRefs.split('\n').filter(Boolean).map((line) => line.split('\t').reverse()));
  if (present.size !== 0 && present.size !== refs.length) {
    throw new Error('Only some release tags already exist. Inspect the existing tags before resuming.');
  }

  function verifyTag(ref, object) {
    if (git('rev-parse', `${object}^{commit}`) !== sha ||
        git('cat-file', '-t', object) !== 'tag' ||
        readCandidateMarker(git('cat-file', 'tag', object).split('\n\n').slice(1).join('\n\n')) !== candidate) {
      throw new Error(`${ref} is not bound to candidate ${candidate} at ${sha}`);
    }
  }

  if (present.size === 0) {
    if (resuming) throw new Error('Resume IDs require an already tagged batch');
    const pages = JSON.parse(gh('api', '--paginate', '--slurp', `repos/${repo}/actions/runs/${candidate}/artifacts?per_page=100`));
    verifyCandidateArtifacts(pages.flatMap((page) => page.artifacts), sha, { localApple: Boolean(args['local-apple']) });
    verifyCandidateMain(git, sha, { allowMainAdvanced: args['allow-main-advanced'] });
    const localRefs = git('for-each-ref', '--format=%(refname)', ...refs).split('\n');
    for (const ref of refs) {
      if (localRefs.includes(ref)) verifyTag(ref, ref);
    }
    if (args.execute) {
      for (const [index, ref] of refs.entries()) {
        if (!localRefs.includes(ref)) git('tag', '-a', tags[index], '-m', tags[index], '-m', annotation, sha);
      }
      // Three tags are the GitHub event limit. Harmony is dispatched separately against the same SHA.
      git('push', '--atomic', 'origin', ...refs.map((ref) => `${ref}:${ref}`));
    }
  } else {
    for (const ref of refs) {
      git('fetch', '--no-tags', 'origin', ref);
      verifyTag(ref, 'FETCH_HEAD');
    }
  }

  if (!args.execute) {
    console.log('Dry run verified. Use --execute to publish or resume this batch.');
    process.exit(0);
  }

  const harmonyRuns = (await listWorkflowRuns(repo, 'mobile-harmony-ci.yml', {
    event: 'workflow_dispatch', created: `>=${run.created_at}`,
  })).filter((item) => item.display_title === `HarmonyOS batch ${candidate}`);
  const activeOrSuccessful = harmonyRuns.find((item) => item.status !== 'completed' || item.conclusion === 'success');
  const existing = activeOrSuccessful || harmonyRuns[0];
  if (existing && (activeOrSuccessful || !resuming)) {
    console.log(`HarmonyOS batch already dispatched: ${existing.html_url} (${existing.conclusion || existing.status})`);
    if (existing.status === 'completed' && existing.conclusion !== 'success') {
      process.exitCode = 1;
      console.error('Rerun the failed jobs for this run, or provide the existing Huawei resume IDs for this batch.');
    }
  } else {
    try {
      const inputs = [
        '-f', 'release_channel=internal', '-f', `expected_version=${harmony.versionName}`,
        '-f', `expected_sha=${sha}`, '-f', `batch_candidate=${candidate}`,
      ];
      if (resumePackage) inputs.push('-f', `resume_package_id=${resumePackage}`);
      if (resumeVersion) inputs.push('-f', `resume_version_id=${resumeVersion}`);
      const dispatched = gh('workflow', 'run', 'mobile-harmony-ci.yml', '--repo', repo, '--ref', 'main', ...inputs);
      if (dispatched) console.log(dispatched);
      console.log(`HarmonyOS batch ${candidate} dispatched for ${sha}.`);
    } catch (error) {
      console.error('Release tags are in place. Check Actions, then rerun the same batch command to resume HarmonyOS.');
      throw error;
    }
  }
}
