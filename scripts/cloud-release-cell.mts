import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';

import { requiredEnv } from './cloud-ada-browser-smoke.mts';

const image = 'ghcr.io/xopcai/xopc-cloud-cell';
const digest = requiredEnv('XOPC_CLOUD_CELL_DIGEST');
const workspaceId = requiredEnv('XOPC_ADA_SMOKE_WORKSPACE_ID');
const endpoint = requiredEnv('XOPC_ADA_SMOKE_ENDPOINT_ID');
const sshConfig = requiredEnv('XOPC_RELEASE_SSH_CONFIG');
assert(/^sha256:[0-9a-f]{64}$/.test(digest), 'Invalid Cell image digest');
assert(/^cw_[a-zA-Z0-9_-]+:cell$/.test(endpoint) && endpoint === `cw_${workspaceId}:cell`, 'Invalid Ada canary endpoint');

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

function inspectCanary(): Sandbox {
  const { sandbox } = admin<{ sandbox: Sandbox }>('inspect', endpoint);
  assert.equal(sandbox.workspaceId, workspaceId, 'Cell is outside the dedicated smoke workspace');
  assert(sandbox.backingNodeId && sandbox.providerVolumeId, 'The canary must have a provisioned Machine and volume');
  assert(['online', 'wakeable'].includes(sandbox.lifecycle), `Canary Cell is ${sandbox.lifecycle}`);
  return sandbox;
}

const mode = process.argv[2];
assert(mode === 'preflight' || mode === 'upgrade', 'Expected preflight or upgrade');
const stats = admin<{ imageRollout: RolloutInfo | null; rolloutPaused: { paused: boolean } }>('stats');
assert.equal(stats.imageRollout?.configuredImage, `${image}:latest`, 'Cloud Edge must track the coordinated Cell image');
assert.equal(stats.rolloutPaused.paused, false, 'Cloud Cell rollout is paused');
let sandbox = inspectCanary();

if (mode === 'preflight') {
  const { imageRollout } = admin<{ imageRollout: RolloutInfo | null }>('refresh');
  assert.equal(imageRollout?.resolvedDigest, digest, 'Cloud Edge and the registry disagree on the current image');
} else {
  let observedDigest: string | null | undefined;
  for (let attempt = 0; attempt < 8; attempt++) {
    const { imageRollout } = admin<{ imageRollout: RolloutInfo | null }>('refresh');
    observedDigest = imageRollout?.resolvedDigest;
    if (observedDigest === digest) break;
    await delay(3000);
  }
  assert.equal(observedDigest, digest, 'Cloud Edge did not pick up the promoted Cell image');
  if (sandbox.imageDigest !== digest) {
    if (sandbox.lifecycle === 'online') {
      admin('hibernate', endpoint);
      sandbox = inspectCanary();
    }
    assert.equal(sandbox.lifecycle, 'wakeable', 'Canary must hibernate before upgrade');
    const result = admin<{ toDigest: string | null }>('upgrade', endpoint);
    assert.equal(result.toDigest, digest, 'Canary did not receive the promoted image');
  }
  console.log('Cloud Edge and the Ada canary confirmed the promoted Cell digest');
}
