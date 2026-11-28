import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { serve } from '@hono/node-server';
import { describe, expect, it } from 'vitest';

import { createEndpointSandboxTools } from '../../agent/tools/endpoint-sandbox-tools.js';
import { ConfigSchema } from '../../config/schema.js';
import { createHonoApp } from '../../gateway/hono/app.js';
import type { GatewayService } from '../../gateway/service.js';
import { RealtimeRuntime } from '../../realtime/runtime.js';
import {
  closeXopcDatabase,
  openXopcDatabase,
  resetXopcDatabaseSingletonForTest,
} from '../../storage/sqlite/index.js';
import { LocalGatewayArtifactBroker } from '../artifact-broker.js';
import { connectDeviceBridge } from '../bridge-host.js';
import { createDeviceBridge } from '../bridge.js';
import { EndpointToolRuntime } from '../runtime.js';
import { connectSandboxHost, type ConnectedSandboxHost } from '../sandbox-host.js';

describe('Remote Sandbox Host over real Gateway HTTP + WebSocket + Presigned ArtifactBroker', () => {
  it('enrolls and connects remote sandbox hosts over signed WS, relays CAS artifacts over HTTP presigned tokens, and blocks cross-kind rebinding', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'xopc-sandbox-http-e2e-'));
    resetXopcDatabaseSingletonForTest();
    openXopcDatabase({ path: join(dir, 'xopc.db') });

    let baseUrl = 'http://127.0.0.1:0';
    const artifactBroker = new LocalGatewayArtifactBroker({
      rootDir: join(dir, 'artifacts'),
      resolveBaseUrl: () => baseUrl,
    });
    const endpointTools = new EndpointToolRuntime({
      uploadRoot: join(dir, 'uploads'),
      artifactBroker,
    });
    const realtime = new RealtimeRuntime(endpointTools);
    const token = 'sandbox-bootstrap-owner-token';

    const app = createHonoApp({
      service: {
        currentConfig: ConfigSchema.parse({ gateway: { auth: { mode: 'token', token } } }),
        getResolvedAuth: () => ({ mode: 'token', token }),
        getAuthToken: () => token,
        isGatewayReady: () => true,
        getExtensionLoader: () => null,
        endpointTools,
        artifactBroker,
        realtime,
      } as unknown as GatewayService,
    });

    const server = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 0 });
    server.on('upgrade', (request, socket, head) => {
      if (!realtime.handleUpgrade(request, socket, head)) socket.destroy();
    });

    let sbSource: ConnectedSandboxHost | undefined;
    let sbWorker: ConnectedSandboxHost | undefined;

    try {
      if (!server.listening) await once(server, 'listening');
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('Server failed to bind');
      baseUrl = `http://127.0.0.1:${address.port}`;

      const sourceWs = join(dir, 'ws-source');
      const workerWs = join(dir, 'ws-worker');

      // 1. Invalid bootstrap token is rejected with HTTP 401
      await expect(
        connectSandboxHost({
          gatewayUrl: baseUrl,
          token: 'invalid-token',
          identityPath: join(dir, 'bad-id.json'),
          workspaceRoot: sourceWs,
        }),
      ).rejects.toThrow('401');

      // 2. Enroll and connect two independent remote sandbox hosts over real HTTP + WebSocket
      const sourceIdentityPath = join(dir, 'source-id.json');
      writeFileSync(join(dir, 'seed.txt'), 'init', 'utf8');
      sbSource = await connectSandboxHost({
        gatewayUrl: baseUrl,
        token,
        identityPath: sourceIdentityPath,
        workspaceRoot: sourceWs,
        displayName: 'Source Sandbox',
      });
      sbWorker = await connectSandboxHost({
        gatewayUrl: baseUrl,
        token,
        identityPath: join(dir, 'worker-id.json'),
        workspaceRoot: workerWs,
        displayName: 'Compute Worker Sandbox',
      });

      expect(endpointTools.registry.get(sbSource.endpointId)?.kind).toBe('sandbox');
      expect(endpointTools.registry.get(sbWorker.endpointId)?.kind).toBe('sandbox');

      // 3. Rebinding an enrolled 'sandbox' identity as a 'bridge' is rejected
      await sbSource.close();
      const rawIdentity = JSON.parse(readFileSync(sourceIdentityPath, 'utf8')) as {
        principalId: string;
        publicKey: string;
        privateKey: string;
      };
      const strippedPath = join(dir, 'rebind-attempt.json');
      writeFileSync(
        strippedPath,
        JSON.stringify({
          principalId: rawIdentity.principalId,
          publicKey: rawIdentity.publicKey,
          privateKey: rawIdentity.privateKey,
        }),
        { mode: 0o600 },
      );
      await expect(
        connectDeviceBridge({
          gatewayUrl: baseUrl,
          token,
          identityPath: strippedPath,
          registry: createDeviceBridge([]),
        }),
      ).rejects.toThrow('409');

      // Reconnect sbSource cleanly using its persisted rotated host credentials (no bootstrap token needed!)
      sbSource = await connectSandboxHost({
        gatewayUrl: baseUrl,
        identityPath: sourceIdentityPath,
        workspaceRoot: sourceWs,
        displayName: 'Source Sandbox',
      });

      // 4. Drive live Agent tools across the two networked sandboxes via HTTP Presigned ArtifactBroker
      const conversationId = 'conv-http-live';
      endpointTools.targets.setDefaultEndpoint(conversationId, sbWorker.endpointId);
      const tools = new Map(
        createEndpointSandboxTools({
          runtime: endpointTools,
          getConversationId: () => conversationId,
        }).map((t) => [t.name, t]),
      );

      // Write raw CSV on Source Sandbox
      await tools.get('sandbox_write_file')!.execute('c1', {
        endpointId: sbSource.endpointId,
        relativePath: 'orders.csv',
        text: 'id,amount\n1,50\n2,150\n3,300\n',
      });

      // Export from Source Sandbox -> HTTP PUT to Gateway Presigned CAS Slot (no URL passed by LLM!)
      const exportRes = await tools.get('endpoint_export_artifact')!.execute('c2', {
        endpointId: sbSource.endpointId,
        relativePath: 'orders.csv',
      });
      const exported = JSON.parse((exportRes.content[0] as { text: string }).text) as {
        ok: boolean;
        result: { artifactUri: string; sha256: string; size: number; mimeType: string };
      };
      expect(exported.ok).toBe(true);
      expect(exported.result.mimeType).toBe('text/csv');

      // Verify single-use upload token replay protection directly on broker
      const singleUseSlot = await artifactBroker.createUploadSlot();
      const firstPut = await fetch(singleUseSlot.uploadUrl, { method: 'PUT', body: 'hello' });
      expect(firstPut.status).toBe(200);
      const replayPut = await fetch(singleUseSlot.uploadUrl, { method: 'PUT', body: 'hello' });
      expect(replayPut.status).toBe(403);

      // Import onto Compute Worker Sandbox (default endpoint for session!)
      const importRes = await tools.get('endpoint_import_artifact')!.execute('c3', {
        artifactUri: exported.result.artifactUri,
        relativePath: 'work/orders.csv',
      });
      expect(JSON.parse((importRes.content[0] as { text: string }).text)).toMatchObject({
        ok: true,
        result: {
          relativePath: 'work/orders.csv',
          sha256: exported.result.sha256,
        },
      });

      // Run shell computation on Compute Worker Sandbox & read result
      const execRes = await tools.get('sandbox_exec_command')!.execute('c4', {
        cmd: "awk -F, 'NR>1 {sum+=$2} END {print sum}' work/orders.csv > work/total.txt",
      });
      expect(JSON.parse((execRes.content[0] as { text: string }).text)).toMatchObject({
        exitCode: 0,
        timedOut: false,
      });

      const totalRes = await tools.get('sandbox_read_file')!.execute('c5', {
        relativePath: 'work/total.txt',
      });
      expect(JSON.parse((totalRes.content[0] as { text: string }).text)).toMatchObject({
        ok: true,
        result: { text: '500\n' },
      });
    } finally {
      await sbSource?.close();
      await sbWorker?.close();
      await artifactBroker.clearStaging();
      realtime.close();
      endpointTools.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      closeXopcDatabase();
      resetXopcDatabaseSingletonForTest();
      rmSync(dir, { recursive: true, force: true });
    }
  }, 30_000);
});
