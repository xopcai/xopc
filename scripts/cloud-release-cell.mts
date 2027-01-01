import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';

import { requiredEnv } from './cloud-ada-browser-smoke.mts';

const image = 'ghcr.io/xopcai/xopc-cloud-cell';
const mode = process.argv[2];
const bootstrap = process.argv.includes('--bootstrap');
assert(mode === 'preflight' || mode === 'upgrade', 'Expected preflight or upgrade');
assert(!(mode === 'upgrade' && bootstrap), '--bootstrap is only valid for preflight');
const digest = bootstrap ? (process.env.XOPC_CLOUD_CELL_DIGEST?.trim() || null) : requiredEnv('XOPC_CLOUD_CELL_DIGEST');
const workspaceId = process.env.XOPC_ADA_SMOKE_WORKSPACE_ID?.trim();
const endpoint = process.env.XOPC_ADA_SMOKE_ENDPOINT_ID?.trim();
const sshConfig = requiredEnv('XOPC_RELEASE_SSH_CONFIG');
if (digest !== null) {
  assert(/^sha256:[0-9a-f]{64}$/.test(digest), 'Invalid Cell image digest');
}
assert((!workspaceId && !endpoint) || (workspaceId && endpoint && /^cw_[a-zA-Z0-9_-]+:cell$/.test(endpoint)
  && endpoint === `cw_${workspaceId}:cell`), 'Invalid Ada canary endpoint');

interface RolloutInfo {
  configuredImage: string;
  resolvedDigest: string | null;
}

interface Sandbox {
  workspaceId: string;
  lifecycle: string;
  imageDigest: string | null;
  backingNodeId: string | null;
  providerVolumeId: string | null;
}

function admin<T>(operation: 'stats' | 'refresh' | 'inspect' | 'hibernate' | 'upgrade', cell?: string): T {
  const output = execFileSync('ssh', ['-F', sshConfig, 'xopc-cloud-release', 'cell', operation, ...(cell ? [cell] : [])], {
    encoding: 'utf8', timeout: 125_000, stdio: ['ignore', 'pipe', 'inherit'],
  });
  return JSON.parse(output) as T;
}

function inspectCanary(cell: string): Sandbox {
  const { sandbox } = admin<{ sandbox: Sandbox }>('inspect', cell);
  assert.equal(sandbox.workspaceId, workspaceId, 'Cell is outside the dedicated smoke workspace');
  assert(sandbox.backingNodeId && sandbox.providerVolumeId, 'The canary must have a provisioned Machine and volume');
  assert(['online', 'wakeable'].includes(sandbox.lifecycle), `Canary Cell is ${sandbox.lifecycle}`);
  return sandbox;
}

const stats = admin<{ imageRollout: RolloutInfo | null; rolloutPaused: { paused: boolean } }>('stats');
assert.equal(stats.imageRollout?.configuredImage, `${image}:latest`, 'Cloud Edge must track the coordinated Cell image');
assert.equal(stats.rolloutPaused.paused, false, 'Cloud Cell rollout is paused');
if (mode === 'preflight') {
  if (endpoint) inspectCanary(endpoint);
  const { imageRollout } = admin<{ imageRollout: RolloutInfo | null }>('refresh');
  if (bootstrap) {
    assert.equal(
      imageRollout?.resolvedDigest ?? null,
      null,
      'Bootstrap preflight expected Cloud Edge to agree that :latest is absent',
    );
  } else {
    assert.equal(imageRollout?.resolvedDigest, digest, 'Cloud Edge and the registry disagree on the current image');
  }
} else {
  let observedDigest: string | null | undefined;
  for (let attempt = 0; attempt < 8; attempt++) {
    const { imageRollout } = admin<{ imageRollout: RolloutInfo | null }>('refresh');
    observedDigest = imageRollout?.resolvedDigest;
    if (observedDigest === digest) break;
    await delay(3000);
  }
  assert.equal(observedDigest, digest, 'Cloud Edge did not pick up the promoted Cell image');
  if (endpoint) {
    let sandbox = inspectCanary(endpoint);
    if (sandbox.imageDigest !== digest) {
      if (sandbox.lifecycle === 'online') {
        admin('hibernate', endpoint);
        sandbox = inspectCanary(endpoint);
      }
      assert.equal(sandbox.lifecycle, 'wakeable', 'Canary must hibernate before upgrade');
      const result = admin<{ toDigest: string | null }>('upgrade', endpoint);
      assert.equal(result.toDigest, digest, 'Canary did not receive the promoted image');
    }
  }
  console.log(endpoint ? 'Cloud Edge and the Ada canary confirmed the promoted Cell digest'
    : 'Cloud Edge confirmed the desired Cell digest for rolling upgrades');
}
