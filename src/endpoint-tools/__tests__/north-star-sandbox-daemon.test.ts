import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  InMemoryCognitiveProfileStore,
  resolveBootstrapContextSync,
  runWithCognitiveProfileStore,
} from '../../agent/bootstrap/bootstrap-files.js';
import { loadProfileBootstrapFiles } from '../../agent/bootstrap/load-bootstrap-files.js';
import {
  InMemoryCognitiveSkillStore,
  loadSkills,
  runWithCognitiveSkillStore,
} from '../../agent/skills/index.js';
import { createEndpointSandboxTools } from '../../agent/tools/endpoint-sandbox-tools.js';
import {
  EndpointToolRuntime,
  attachLocalInProcessSandbox,
  createSandboxToolRegistry,
  type ArtifactBroker,
  type ArtifactMetadata,
  type AttachedLocalSandbox,
  type EndpointWakeProvider,
} from '../index.js';
import type { ArtifactUri } from '@xopcai/endpoint-tools-protocol';

function createLocalFileBroker(bucketDir: string): ArtifactBroker {
  const meta = new Map<string, ArtifactMetadata>();
  const slots = new Map<string, string>();
  let seq = 0;
  return {
    async createUploadSlot() {
      const slotId = `slot-${++seq}`;
      const filePath = join(bucketDir, `${slotId}.blob`);
      slots.set(slotId, filePath);
      return {
        slotId,
        uploadUrl: pathToFileURL(filePath).href,
        expiresAt: Date.now() + 60_000,
        maxBytes: 10 * 1024 * 1024,
      };
    },
    async finalizeUpload(slotId, reported) {
      if (!slots.has(slotId)) throw new Error('Unknown slot');
      const record: ArtifactMetadata = {
        artifactUri: reported.artifactUri as ArtifactUri,
        sha256: reported.sha256,
        size: reported.size,
        mimeType: reported.mimeType,
        createdAt: Date.now(),
      };
      meta.set(record.artifactUri, record);
      (meta as unknown as Map<string, string>).set(`path:${record.artifactUri}`, slots.get(slotId)!);
      return record;
    },
    async createDownloadGrant(artifactUri) {
      const record = meta.get(artifactUri);
      const blobPath = (meta as unknown as Map<string, string>).get(`path:${artifactUri}`);
      if (!record || !blobPath) throw new Error(`Artifact not found: ${artifactUri}`);
      return {
        artifactUri: record.artifactUri,
        downloadUrl: pathToFileURL(blobPath).href,
        expectedSha256: record.sha256,
        expectedSize: record.size,
        mimeType: record.mimeType,
        expiresAt: Date.now() + 60_000,
      };
    },
    async getMetadata(artifactUri) {
      return meta.get(artifactUri);
    },
  };
}

describe('North-Star E2E: Diskless Cloud Brain + Wakeable Sandbox Daemon + Artifact Relay', () => {
  const tempDirs: string[] = [];
  const attached: AttachedLocalSandbox[] = [];
  const runtimes: EndpointToolRuntime[] = [];

  function makeTempDir(prefix: string): string {
    const dir = mkdtempSync(join(tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
  }

  afterEach(() => {
    for (const sb of attached.splice(0)) sb.close();
    for (const rt of runtimes.splice(0)) rt.close();
    for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  it('assembles cognitive prompt disklessly, relays artifacts via broker without exposing URLs to LLM, wakes sandbox on demand, enforces zero-secret & path confinement, and fails closed on offline devices', async () => {
    const profileStore = new InMemoryCognitiveProfileStore({
      'cognitive://cloud-user/main': {
        'AGENTS.md': '# Cloud Brain Policy\nAlways use artifact handles across endpoints.',
        'SOUL.md': 'Clear and proactive assistant.',
      },
    });
    const skillStore = new InMemoryCognitiveSkillStore([
      {
        name: 'csv-reporter',
        rawContent: '---\nname: csv-reporter\ndescription: Summarize CSV metrics in sandbox.\n---\n# CSV Reporter',
      },
    ]);

    const bootstrap = runWithCognitiveProfileStore(profileStore, () => {
      expect(loadProfileBootstrapFiles('cognitive://cloud-user/main')).toHaveLength(2);
      return resolveBootstrapContextSync({ profileDir: 'cognitive://cloud-user/main' });
    });
    const skills = runWithCognitiveSkillStore(skillStore, () => loadSkills({ agentId: 'main' }));

    expect(bootstrap.contextFiles.map(f => f.content).join('\n')).toContain('Always use artifact handles');
    expect(skills.prompt).toContain('csv-reporter');

    const sourceWorkspace = makeTempDir('xopc-source-ep-');
    const artifactBucketDir = makeTempDir('xopc-s3-bucket-');
    const cloudSandboxWorkspace = makeTempDir('xopc-cloud-sb-');

    writeFileSync(join(sourceWorkspace, 'metrics.csv'), 'region,revenue\nAPAC,120\nEMEA,80\n', 'utf8');
    writeFileSync(join(cloudSandboxWorkspace, 'AGENTS.md'), '# Cloud Workspace Guide', 'utf8');

    let cloudSandboxAwake = false;
    const previewDescriptors = createSandboxToolRegistry({
      workspaceRoot: cloudSandboxWorkspace,
      allowFileArtifactUrls: true,
    }).descriptors();

    // eslint-disable-next-line prefer-const
    let runtime: EndpointToolRuntime;
    const ensureAwake = vi.fn(async (endpointId: string) => {
      if (endpointId !== 'sandbox:default' || cloudSandboxAwake) return;
      const sb = await attachLocalInProcessSandbox(runtime.registry, runtime.invocations, {
        endpointId: 'sandbox:default',
        principalId: 'tenant-1-sandbox',
        displayName: 'Cloud Workspace',
        workspaceRoot: cloudSandboxWorkspace,
        allowFileArtifactUrls: true,
      });
      attached.push(sb);
      cloudSandboxAwake = true;
    });

    const wakeProvider: EndpointWakeProvider = {
      listWakeable: () => cloudSandboxAwake ? [] : [{
        principalId: 'tenant-1-sandbox',
        endpointId: 'sandbox:default',
        displayName: 'Cloud Workspace',
        kind: 'sandbox',
        platform: process.platform,
        appVersion: '1.0.0',
        lifecycle: 'wakeable',
        tools: previewDescriptors,
      }],
      getWakeable: (id) => (!cloudSandboxAwake && id === 'sandbox:default')
        ? wakeProvider.listWakeable()[0]
        : undefined,
      ensureAwake,
    };

    const artifactBroker = createLocalFileBroker(artifactBucketDir);
    runtime = new EndpointToolRuntime({
      uploadRoot: makeTempDir('xopc-uploads-'),
      wakeProvider,
      artifactBroker,
      audit: { started: () => {}, finished: () => {} },
    });
    runtimes.push(runtime);

    const sourceEndpoint = await attachLocalInProcessSandbox(runtime.registry, runtime.invocations, {
      endpointId: 'sandbox:source',
      principalId: 'tenant-1-source',
      displayName: 'Source Bridge',
      workspaceRoot: sourceWorkspace,
      allowFileArtifactUrls: true,
    });
    attached.push(sourceEndpoint);

    const conversationId = 'conv-north-star';
    runtime.targets.setDefaultEndpoint(conversationId, 'sandbox:default');

    const tools = new Map(
      createEndpointSandboxTools({
        runtime,
        getConversationId: () => conversationId,
      }).map(tool => [tool.name, tool]),
    );

    // Export from online source endpoint without passing any URL from the LLM!
    const exportRes = await tools.get('endpoint_export_artifact')!.execute('call-1', {
      endpointId: 'sandbox:source',
      relativePath: 'metrics.csv',
    });
    const exported = JSON.parse((exportRes.content[0] as { text: string }).text) as {
      ok: boolean;
      result: { artifactUri: string; sha256: string; size: number; mimeType: string };
    };
    expect(exported.ok).toBe(true);
    expect(exported.result.artifactUri).toBe(`artifact://sha256/${exported.result.sha256}`);
    expect(exported.result.mimeType).toBe('text/csv');
    expect(ensureAwake).not.toHaveBeenCalled();

    // Import into sleeping default Cloud Sandbox -> triggers ensureAwake() transparently!
    const importRes = await tools.get('endpoint_import_artifact')!.execute('call-2', {
      artifactUri: exported.result.artifactUri,
      relativePath: 'inputs/metrics.csv',
    });
    const imported = JSON.parse((importRes.content[0] as { text: string }).text) as {
      ok: boolean;
      result: { relativePath: string; sha256: string; size: number };
    };
    expect(ensureAwake).toHaveBeenCalledTimes(1);
    expect(imported).toEqual({
      ok: true,
      result: {
        relativePath: 'inputs/metrics.csv',
        sha256: exported.result.sha256,
        size: exported.result.size,
      },
    });
    expect(runtime.registry.get('sandbox:default')?.workspaceSummary?.agentsMdExcerpt).toContain('# Cloud Workspace Guide');

    // Execute processing command inside sandbox & verify Zero-Secret env isolation
    process.env.XOPC_TEST_HOST_SECRET = 'super-secret-host-api-key';
    try {
      const execRes = await tools.get('sandbox_exec_command')!.execute('call-3', {
        cmd: 'wc -l < inputs/metrics.csv > summary.txt && printf "secret=%s" "${XOPC_TEST_HOST_SECRET:-EMPTY}" >> summary.txt',
      });
      const execPayload = JSON.parse((execRes.content[0] as { text: string }).text) as {
        exitCode: number;
        timedOut: boolean;
      };
      expect(execPayload.exitCode).toBe(0);
      expect(execPayload.timedOut).toBe(false);
    } finally {
      delete process.env.XOPC_TEST_HOST_SECRET;
    }

    // Read result & verify '../' path traversal is denied
    const readRes = await tools.get('sandbox_read_file')!.execute('call-4', {
      relativePath: 'summary.txt',
    });
    const readPayload = JSON.parse((readRes.content[0] as { text: string }).text) as {
      ok: boolean;
      result: { text: string };
    };
    expect(readPayload.ok).toBe(true);
    expect(readPayload.result.text).toContain('3');
    expect(readPayload.result.text).toContain('secret=EMPTY');

    const traversalRes = await tools.get('sandbox_read_file')!.execute('call-5', {
      relativePath: '../../etc/passwd',
    });
    expect(JSON.parse((traversalRes.content[0] as { text: string }).text)).toEqual({
      ok: false,
      error: 'WORKSPACE_PATH_DENIED',
    });

    // Offline personal desktop fails closed
    await expect(
      tools.get('sandbox_read_file')!.execute('call-6', {
        endpointId: 'macbook:desktop',
        relativePath: 'summary.txt',
      }),
    ).rejects.toThrow('EXECUTION_TARGET_UNAVAILABLE');
  });
});
