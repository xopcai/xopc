import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { resolveNpmTag } from './npm-release-preflight.mjs';
import { checkNpmPublication } from './verify-npm-publication.mjs';

const registry = 'https://registry.npmjs.org';
const npmOutputLimit = 32 * 1024 * 1024;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const sha256 = (file) => createHash('sha256').update(readFileSync(file)).digest('hex');

export function validateStageReceipt(receipt, { name, version, sha }) {
  if (!uuid.test(receipt.stageId ?? '') || receipt.name !== name || receipt.version !== version ||
      receipt.sha !== sha || !/^[0-9a-f]{40}$/.test(sha ?? '') || receipt.tag !== resolveNpmTag(version) || !/^[0-9a-f]{64}$/.test(receipt.sha256 ?? '')) {
    throw new Error('npm stage receipt does not match the candidate source, version, tag, or checksum');
  }
}

export async function approveCandidateStage({ repo, candidate, name, version, sha }) {
  const scratch = mkdtempSync(join(tmpdir(), 'xopc-stage-'));
  try {
    execFileSync('gh', ['run', 'download', candidate, '--repo', repo, '--name', `npm-stage-${sha}`, '--dir', scratch]);
    const receipt = JSON.parse(readFileSync(join(scratch, 'stage.json'), 'utf8'));
    validateStageReceipt(receipt, { name, version, sha });
    const npm = (action, options = {}) => execFileSync('npm', ['stage', action, receipt.stageId, '--registry', registry, ...(options.args ?? [])],
      { cwd: scratch, encoding: 'utf8', stdio: options.stdio, maxBuffer: npmOutputLimit });
    // An interrupted approval can already have made this exact tarball public.
    async function verifyPreviouslyApproved() {
      try {
        await checkNpmPublication({ name, version, tag: receipt.tag, expectedSha256: receipt.sha256 });
        console.log(`npm ${name}@${version} is already approved and verified.`);
        return true;
      } catch {
        return false;
      }
    }

    let stage;
    try {
      stage = JSON.parse(npm('view', { args: ['--json'], stdio: ['ignore', 'pipe', 'inherit'] }));
    } catch (error) {
      if (await verifyPreviouslyApproved()) return;
      throw new Error(`Cannot read staged npm package ${receipt.stageId} or verify it as public. Check npm before retrying.`, { cause: error });
    }
    if (stage.id !== receipt.stageId || stage.packageName !== name || stage.version !== version || stage.tag !== receipt.tag) {
      throw new Error('The staged npm package metadata differs from the candidate receipt');
    }
    if (['approved', 'published'].includes(String(stage.status).toLowerCase())) {
      if (await verifyPreviouslyApproved()) return;
      throw new Error(`npm stage ${receipt.stageId} was approved. Wait until the exact tarball is publicly verifiable before resuming.`);
    }
    try {
      npm('download', { args: ['--json'], stdio: ['ignore', 'pipe', 'inherit'] });
    } catch (error) {
      if (await verifyPreviouslyApproved()) return;
      throw error;
    }
    const tarball = join(scratch, `${name.replace('@', '').replace('/', '-')}-${version}-${receipt.stageId}.tgz`);
    if (sha256(tarball) !== receipt.sha256) throw new Error('Staged npm tarball differs from the verified candidate');
    console.log(`Approve npm ${name}@${version} (${receipt.stageId}) to start the release batch.`);
    try {
      npm('approve', { stdio: 'inherit' });
    } catch (error) {
      if (await verifyPreviouslyApproved()) return;
      throw error;
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

function stageCandidate(directory) {
  const { name, version } = JSON.parse(readFileSync('package.json', 'utf8'));
  const sha = process.env.GITHUB_SHA;
  const tag = resolveNpmTag(version);
  const tarball = resolve(directory, 'xopc.tgz');
  const checksum = sha256(tarball);
  if (readFileSync(join(directory, 'SHA256SUMS'), 'utf8').trim() !== `${checksum}  xopc.tgz`) {
    throw new Error('Cannot stage a tarball that differs from the verified candidate');
  }
  let stageId = process.env.RESUME_STAGE_ID;
  if (!stageId) {
    const output = JSON.parse(execFileSync('npm', [
      'stage', 'publish', tarball, '--ignore-scripts', '--tag', tag, '--access', 'public', '--registry', registry, '--json',
    ], { encoding: 'utf8', maxBuffer: npmOutputLimit }));
    const result = output[name] ?? output;
    if (result.name !== name || result.version !== version) throw new Error('Unexpected npm staging response');
    stageId = result.stageId;
  }
  const receipt = { stageId, name, version, sha, tag, sha256: checksum };
  validateStageReceipt(receipt, { name, version, sha });
  writeFileSync(join(directory, 'stage.json'), `${JSON.stringify(receipt, null, 2)}\n`);
  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `npm ${name}@${version} staged as \`${stageId}\`. Wait for npm scanning before approval.\n`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) stageCandidate(process.argv[2]);
