import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { hasAppleCredentials, readTestFlightBuild } from './app-store-release-status.mjs';
import { readInternalTestStatus } from '../apps/mobile-harmony/scripts/release-agc-test.mjs';
import { hasLocalAppleMarker } from './release-candidate.mjs';

const exec = promisify(execFile);
const seconds = (start, end) => Number.isFinite(start) && Number.isFinite(end) ? Math.max(0, Math.round((end - start) / 1000)) : null;
const time = (value) => value ? Date.parse(value) : NaN;
const minutes = (value) => value === null ? '—' : `${(value / 60).toFixed(1)} min`;
const dispatchTargetSeconds = 25 * 60;

export function describeDispatch(platforms, now = Date.now()) {
  const starts = platforms.map((lane) => time(lane.createdAt)).filter(Number.isFinite);
  const start = Math.min(...starts);
  const ends = platforms.map((lane) => time(lane.completedAt));
  const finished = ends.length > 0 && ends.every(Number.isFinite);
  const successful = finished && platforms.every((lane) => lane.state === 'success');
  const end = finished ? Math.max(...ends) : now;
  const elapsedSeconds = seconds(start, end);
  return {
    targetSeconds: dispatchTargetSeconds,
    elapsedSeconds,
    dispatchSeconds: successful ? elapsedSeconds : null,
    withinTarget: successful && elapsedSeconds !== null ? end - start <= dispatchTargetSeconds * 1000 : null,
    state: finished ? (successful ? 'success' : 'failed') : Number.isFinite(start) ? 'running' : 'not triggered',
  };
}

async function gh(args) {
  const { stdout } = await exec('gh', args, { maxBuffer: 16 * 1024 * 1024, timeout: 40_000 });
  return JSON.parse(stdout);
}

export async function listWorkflowRuns(repo, file, filters) {
  const query = Object.entries({ ...filters, per_page: 100 }).flatMap(([name, value]) => ['-f', `${name}=${value}`]);
  const pages = await gh([
    'api', '--method', 'GET', '--paginate', '--slurp', `repos/${repo}/actions/workflows/${file}/runs`, ...query,
  ]);
  return pages.flatMap((page) => page.workflow_runs);
}

export function describeRun(run, jobs, now = Date.now()) {
  if (!run) return { state: 'not triggered', queueSeconds: null, executionSeconds: null };
  const created = time(run.created_at);
  const executed = jobs.filter((job) => job.conclusion !== 'skipped');
  const starts = executed.map((job) => time(job.started_at)).filter(Number.isFinite);
  const start = starts.length ? Math.min(...starts) : NaN;
  const ends = executed.map((job) => time(job.completed_at)).filter(Number.isFinite);
  const end = run.status === 'completed' ? (ends.length ? Math.max(...ends) : time(run.updated_at)) : now;
  return {
    runId: run.id,
    url: run.html_url,
    state: run.conclusion || run.status,
    createdAt: run.created_at,
    completedAt: run.status === 'completed' && Number.isFinite(end) ? new Date(end).toISOString() : null,
    queueSeconds: seconds(created, Number.isFinite(start) ? start : end),
    executionSeconds: seconds(start, end),
    attempt: run.run_attempt,
  };
}

async function releaseReceipt(repo, runId, name, filename) {
  if (!runId) return null;
  const { artifacts } = await gh(['api', `repos/${repo}/actions/runs/${runId}/artifacts?per_page=100`]);
  if (!artifacts.some((item) => item.name === name && !item.expired)) return null;
  const directory = await mkdtemp(join(tmpdir(), 'xopc-release-report-'));
  try {
    await exec('gh', ['run', 'download', String(runId), '--repo', repo, '--name', name, '--dir', directory], { timeout: 40_000 });
    return JSON.parse(await readFile(join(directory, filename), 'utf8'));
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

async function summarize(repo, run) {
  if (!run) return describeRun();
  const pages = await gh(['api', '--paginate', '--slurp', `repos/${repo}/actions/runs/${run.id}/jobs?filter=all&per_page=100`]);
  const jobs = pages.flatMap((page) => page.jobs);
  return { ...describeRun(run, jobs), jobs };
}

function splitJobs({ jobs = [], ...run }) {
  return [jobs, run];
}

function phase(jobs, name) {
  const matching = jobs.filter((job) => job.name === name && job.conclusion !== 'skipped');
  if (!matching.length) return null;
  const latest = matching.reduce((a, b) => a.id > b.id ? a : b);
  return { state: latest.conclusion || latest.status, completedAt: latest.completed_at };
}

async function readLocalAppleReceipt(sha) {
  const base = process.env.XOPC_LOCAL_APPLE_CACHE_DIR || join(homedir(), '.cache', 'xopc-release-local');
  const receiptPath = join(base, 'staging', sha, 'local-apple-receipt.json');
  if (!existsSync(receiptPath)) return null;
  try {
    const parsed = JSON.parse(await readFile(receiptPath, 'utf8'));
    return parsed?.sha === sha ? parsed : null;
  } catch {
    return null;
  }
}

export function applyLocalAppleLaneState(lane, { localApple = false, localReceipt = null, sha = '' } = {}) {
  if (!localApple) return lane;
  if (lane.name === 'Electron') {
    const mac = localReceipt?.macos;
    if (mac) {
      lane.localApple = `local macOS ${mac.version} published (${mac.assetCount} assets)`;
      if (lane.state === 'success' && mac.publishedAt) {
        const cloudEnd = time(lane.completedAt);
        const localEnd = time(mac.publishedAt);
        if (Number.isFinite(localEnd) && (!Number.isFinite(cloudEnd) || localEnd > cloudEnd)) {
          lane.completedAt = mac.publishedAt;
        }
      }
    } else {
      lane.localApple = 'local macOS pending (`pnpm run release:local-apple -- --publish`)';
      if (lane.state === 'success') lane.state = 'pending_local';
      lane.completedAt = null;
    }
    return lane;
  }
  if (lane.name === 'iOS TestFlight') {
    const iosLocal = localReceipt?.ios;
    if (iosLocal) {
      lane.state = 'success';
      lane.completedAt = iosLocal.submittedAt || lane.completedAt || null;
      lane.receipt = {
        sha,
        version: iosLocal.version,
        buildNumber: iosLocal.buildNumber,
        state: iosLocal.state || 'accepted',
        submittedAt: iosLocal.submittedAt,
      };
      lane.localApple = `local ${iosLocal.method || 'upload'}`;
      lane.storeState = 'submitted locally; store availability unverified';
    } else {
      lane.state = 'pending_local';
      lane.completedAt = null;
      lane.localApple = 'local iOS pending (`pnpm run release:local-apple -- --publish`)';
    }
    return lane;
  }
  return lane;
}

export async function collectReleaseReport({ repo, candidate, sha, candidateRun, tags, harmony, storeStatus = false }) {
  const candidateArtifactsResp = await gh(['api', '--paginate', '--slurp', `repos/${repo}/actions/runs/${candidateRun.id}/artifacts?per_page=100`]);
  const localApple = hasLocalAppleMarker(candidateArtifactsResp.flatMap((page) => page.artifacts), sha);
  const localReceipt = localApple ? await readLocalAppleReceipt(sha) : null;
  const definitions = [
    ['npm / GHCR', 'npm-publish.yml', tags[0]],
    ['Electron', 'electron-build.yml', tags[0]],
    ['Android', 'mobile-android-release.yml', tags[1]],
    ['iOS TestFlight', 'mobile-ios-testflight.yml', tags[2]],
    ['HarmonyOS', 'mobile-harmony-ci.yml'],
  ];
  const candidateSummary = summarize(repo, candidateRun);
  const platforms = await Promise.all(definitions.map(async ([name, file, tag]) => {
    const filters = tag ? { event: 'push', head_sha: sha } : { event: 'workflow_dispatch', created: `>=${candidateRun.created_at}` };
    const all = (await listWorkflowRuns(repo, file, filters)).filter((run) =>
      tag ? run.head_sha === sha && run.head_branch === tag : run.display_title === `HarmonyOS batch ${candidate}`);
    const selected = all.find((run) => run.status !== 'completed') || all.find((run) => run.conclusion === 'success') || all[0];
    const [jobs, result] = splitJobs(await summarize(repo, selected));
    const lane = { name, ...result };
    if (name === 'Electron' && localApple) {
      applyLocalAppleLaneState(lane, { localApple, localReceipt, sha });
    }
    if (name === 'npm / GHCR') {
      lane.npmPublic = phase(jobs, 'verify-publication');
      lane.ghcr = phase(jobs, 'Publish Docker manifest');
    }
    if (name === 'iOS TestFlight' && localApple) {
      applyLocalAppleLaneState(lane, { localApple, localReceipt, sha });
      if (lane.receipt && storeStatus && hasAppleCredentials()) {
        try {
          lane.store = await readTestFlightBuild(lane.receipt);
          if (lane.store) {
            lane.storeState = lane.store.installable ? 'installable' : (lane.store.phase || lane.store.processingState);
            lane.storeObservedAt = new Date().toISOString();
          }
        } catch (error) {
          lane.storeQueryError = error.message;
        }
      }
      return lane;
    }
    if (name === 'iOS TestFlight' || name === 'HarmonyOS') {
      const ios = name === 'iOS TestFlight';
      try {
        const receipt = await releaseReceipt(repo, selected?.id,
          `${ios ? 'ios' : 'harmony'}-result-${sha}`, ios ? 'result.json' : 'harmony-result.json');
        if (receipt?.sha === sha) lane.receipt = receipt;
      } catch (error) {
        lane.receiptError = error.message;
      }
      lane.storeState = selected?.conclusion === 'success' ? 'submitted; store availability unverified' : 'store availability unverified';
      if (!ios && lane.receipt?.state === 'testing') lane.storeState = 'installable at submission check';
      if (storeStatus) {
        try {
          if (ios && lane.receipt && hasAppleCredentials()) {
            lane.store = await readTestFlightBuild(lane.receipt);
          }
          if (!ios && (process.env.HUAWEI_AGC_SERVICE_ACCOUNT_JSON || process.env.HUAWEI_AGC_ACCESS_TOKEN)) {
            lane.store = await readInternalTestStatus(harmony);
          }
          if (lane.store) {
            lane.storeState = lane.store.installable ? 'installable' : (lane.store.phase || lane.store.processingState);
            lane.storeObservedAt = new Date().toISOString();
          }
        } catch (error) {
          lane.storeQueryError = error.message;
        }
      }
    }
    return lane;
  }));
  const [, preparation] = splitJobs(await candidateSummary);
  let stage;
  let stageReceiptError;
  try {
    stage = await releaseReceipt(repo, candidateRun.id, `npm-stage-${sha}`, 'stage.json');
  } catch (error) {
    stageReceiptError = error.message;
  }
  const { dispatchSeconds, ...dispatchTarget } = describeDispatch(platforms);
  return {
    candidate: String(candidate), sha, preparation,
    npmStage: stage?.sha === sha ? { stageId: stage.stageId, version: stage.version, tag: stage.tag } : null,
    stageReceiptError,
    dispatchSeconds,
    dispatchTarget,
    platforms,
  };
}

export function printReleaseReport(report, json) {
  if (json) {
    console.log(JSON.stringify(report, null, 2));
    return;
  }
  console.log(`Candidate ${report.candidate} · ${report.sha}\nPreparation: ${report.preparation.state}, queue ${minutes(report.preparation.queueSeconds)}, execution ${minutes(report.preparation.executionSeconds)}`);
  if (report.npmStage) console.log(`npm staged ${report.npmStage.version} · ${report.npmStage.stageId}`);
  if (report.stageReceiptError) console.log(`npm stage receipt: ${report.stageReceiptError}`);
  console.log('Platform | Actions result | Queue | Execution | Distribution');
  for (const lane of report.platforms) {
    const details = [
      lane.localApple,
      lane.npmPublic && `npm public: ${lane.npmPublic.state}`,
      lane.ghcr && `GHCR: ${lane.ghcr.state}`,
      lane.receipt && `${lane.receipt.version} (${lane.receipt.buildNumber}) ${lane.receipt.state}`,
      lane.storeState,
      lane.receipt?.packageId && `packageId=${lane.receipt.packageId}`,
      lane.receipt?.versionId && `versionId=${lane.receipt.versionId}`,
      lane.receiptError && `receipt: ${lane.receiptError}`,
      lane.storeQueryError && `store query: ${lane.storeQueryError}`,
    ].filter(Boolean).join('; ');
    console.log(`${lane.name} | ${lane.state} | ${minutes(lane.queueSeconds)} | ${minutes(lane.executionSeconds)} | ${details || '—'}`);
    if (lane.url) console.log(`  ${lane.url}`);
  }
  const { elapsedSeconds, targetSeconds, withinTarget, state } = report.dispatchTarget;
  const outcome = withinTarget === true ? 'met' : withinTarget === false ? 'missed' :
    state === 'running' && elapsedSeconds > targetSeconds ? 'over budget' : state;
  console.log(`Release dispatch: ${minutes(elapsedSeconds)} / ${minutes(targetSeconds)} (${outcome})`);
}
