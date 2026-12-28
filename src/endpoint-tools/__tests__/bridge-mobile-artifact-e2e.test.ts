import crypto from 'node:crypto';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { serve } from '@hono/node-server';
import { EndpointToolHostController, EndpointToolRegistry } from '@xopcai/endpoint-tools-client';
import {
  endpointArtifactExportDescriptor,
  endpointArtifactImportDescriptor,
  endpointHelloSigningPayload,
  type EndpointHelloPayload,
} from '@xopcai/endpoint-tools-protocol';
import { RealtimeClient, type RealtimeWebSocket } from '@xopcai/realtime-client';
import { REALTIME_PROTOCOL_VERSION } from '@xopcai/realtime-protocol';
import { describe, expect, it, vi } from 'vitest';
import WebSocket from 'ws';

import { createEndpointSandboxTools } from '../../agent/tools/endpoint-sandbox-tools.js';
import { ConfigSchema } from '../../config/schema.js';
import { createHonoApp } from '../../gateway/hono/app.js';
import type { GatewayService } from '../../gateway/service.js';
import { RealtimeRuntime } from '../../realtime/runtime.js';
import { createConversation } from '../../storage/sqlite/conversation-repository.js';
import {
  closeXopcDatabase,
  openXopcDatabase,
  resetXopcDatabaseSingletonForTest,
} from '../../storage/sqlite/index.js';
import { LocalGatewayArtifactBroker } from '../artifact-broker.js';
import { createBridgeArtifactDefinitions } from '../bridge-artifacts.js';
import { connectDeviceBridge } from '../bridge-host.js';
import { EndpointToolRuntime } from '../runtime.js';
import { connectSandboxHost, type ConnectedSandboxHost } from '../sandbox-host.js';

function signHello(payload: string, privateKey: crypto.KeyObject): string {
  return crypto.sign('sha256', Buffer.from(payload), { key: privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64url');
}

describe('All Artifact-Capable Endpoint Kinds E2E (Headless Bridge <-> Cloud Sandbox <-> Mobile)', () => {
  it('streams artifacts across headless background bridge, isolated cloud sandbox, and foreground mobile endpoint without routing bytes through Brain memory', async () => {
    const rawDir = mkdtempSync(join(tmpdir(), 'xopc-bridge-mobile-e2e-'));
    const dir = realpathSync(rawDir);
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
    const token = 'owner-bridge-mobile-token';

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

    let bridgeHost: Awaited<ReturnType<typeof connectDeviceBridge>> | undefined;
    let sandboxHost: ConnectedSandboxHost | undefined;
    let mobileClient: RealtimeClient | undefined;

    try {
      if (!server.listening) await once(server, 'listening');
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('Server failed to bind');
      baseUrl = `http://127.0.0.1:${address.port}`;
      const authHeaders = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };

      // 1. Start headless `device-host` Bridge (`availability: 'background'`) with `bridge.artifact.*`
      const bridgeArtifactDir = join(dir, 'bridge-Dropzone');
      mkdirSync(bridgeArtifactDir, { recursive: true });
      writeFileSync(join(bridgeArtifactDir, 'telemetry.csv'), 'sensor,temp_c\nrack_a,24.5\nrack_b,29.0\n', 'utf8');

      const bridgeRegistry = new EndpointToolRegistry(
        createBridgeArtifactDefinitions({ rootDir: bridgeArtifactDir }),
      );
      bridgeHost = await connectDeviceBridge({
        gatewayUrl: baseUrl,
        token,
        identityPath: join(dir, 'bridge-id.json'),
        registry: bridgeRegistry,
        displayName: 'Lab Intranet Bridge',
      });

      // 2. Start remote isolated Cloud Sandbox (`kind: 'sandbox'`)
      sandboxHost = await connectSandboxHost({
        gatewayUrl: baseUrl,
        token,
        identityPath: join(dir, 'sandbox-id.json'),
        workspaceRoot: join(dir, 'sandbox-ws'),
        displayName: 'Cloud Compute Sandbox',
      });

      // 3. Connect Mobile Endpoint (`kind: 'mobile'`) starting in `background`, then transitioning to `foreground`
      const mobileArtifactsDir = join(dir, 'mobile-xopc-artifacts');
      mkdirSync(mobileArtifactsDir, { recursive: true });
      let mobileAvailability: 'foreground' | 'background' = 'background';
      const mobileConfirm = vi.fn(async () => true);

      const mobileRegistry = new EndpointToolRegistry([
        {
          descriptor: endpointArtifactExportDescriptor('mobile'),
          execute: async (args) => {
            const file = join(mobileArtifactsDir, String(args.relativePath));
            const data = readFileSync(file);
            const sha256 = crypto.createHash('sha256').update(data).digest('hex');
            const res = await fetch(String(args.uploadUrl), {
              method: 'PUT',
              headers: { 'Content-Type': 'application/json', 'X-Artifact-Sha256': sha256 },
              body: data,
            });
            if (!res.ok) return { content: [{ type: 'json', value: { ok: false, error: 'ARTIFACT_UPLOAD_FAILED' } }] };
            return {
              content: [{
                type: 'json',
                value: { ok: true, result: { artifactUri: `artifact://sha256/${sha256}`, sha256, size: data.byteLength, mimeType: 'application/json' } },
              }],
            };
          },
        },
        {
          descriptor: endpointArtifactImportDescriptor('mobile'),
          execute: async (args) => {
            const res = await fetch(String(args.downloadUrl));
            const bytes = Buffer.from(await res.arrayBuffer());
            const actualSha256 = crypto.createHash('sha256').update(bytes).digest('hex');
            if (actualSha256 !== args.expectedSha256) {
              return { content: [{ type: 'json', value: { ok: false, error: 'ARTIFACT_INTEGRITY_FAILED' } }] };
            }
            const dest = join(mobileArtifactsDir, String(args.relativePath));
            mkdirSync(join(dest, '..'), { recursive: true });
            writeFileSync(dest, bytes);
            return {
              content: [{
                type: 'json',
                value: { ok: true, result: { relativePath: String(args.relativePath), sha256: actualSha256, size: bytes.byteLength } },
              }],
            };
          },
        },
      ]);

      const mobileKeys = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
      const mobilePrincipalId = crypto.randomUUID();
      const mobileEndpointId = `ios:${mobilePrincipalId}`;
      const regMobile = await fetch(`${baseUrl}/api/endpoint-tools/principals`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          principalId: mobilePrincipalId,
          displayName: 'Joyce iPhone',
          kind: 'mobile',
          platform: 'ios',
          publicKey: mobileKeys.publicKey.export({ type: 'spki', format: 'der' }).toString('base64url'),
        }),
      });
      expect(regMobile.status).toBe(201);

      const mobileController = new EndpointToolHostController({
        registry: mobileRegistry,
        getAvailability: () => mobileAvailability,
        createMessageId: crypto.randomUUID,
        confirm: mobileConfirm,
      });

      const clientId = crypto.randomUUID();
      let mobileReady = false;
      mobileClient = new RealtimeClient({
        clientId,
        clientKind: 'ios',
        createMessageId: crypto.randomUUID,
        issueTicket: async () => {
          const res = await fetch(`${baseUrl}/api/realtime/tickets`, {
            method: 'POST',
            headers: {
              ...authHeaders,
              'X-Xopc-Client-Kind': 'ios',
              'X-Xopc-Client-Version': '1.0.0',
              'X-Xopc-Client-Platform': 'ios',
            },
            body: JSON.stringify({ clientId, protocolVersion: REALTIME_PROTOCOL_VERSION }),
          });
          return ((await res.json()) as { payload: any }).payload;
        },
        getWebSocketUrl: () => `${baseUrl.replace('http:', 'ws:')}/api/realtime/v1/ws`,
        createWebSocket: (url) => new WebSocket(url) as unknown as RealtimeWebSocket,
      });
      mobileClient.setEndpoint({
        getHeartbeat: () => ({ availability: mobileAvailability }),
        createHello: async () => {
          const hello: EndpointHelloPayload = {
            principalId: mobilePrincipalId,
            endpointId: mobileEndpointId,
            displayName: 'Joyce iPhone',
            kind: 'mobile',
            platform: 'ios',
            appVersion: '1.0.0',
            availability: mobileAvailability,
            connectionInstanceId: crypto.randomUUID(),
            nonce: crypto.randomUUID(),
            signedAt: Date.now(),
            signature: 'pending',
            tools: mobileRegistry.descriptors(),
          };
          hello.signature = signHello(endpointHelloSigningPayload(hello), mobileKeys.privateKey);
          return hello;
        },
        onReady: () => {
          mobileReady = true;
          mobileController.connect((msg) => mobileClient!.sendEndpointMessage(msg));
        },
        onMessage: (msg) => { void mobileController.handleMessage(msg); },
        onDisconnected: () => mobileController.disconnect(),
      });
      mobileClient.connect();
      await vi.waitFor(() => expect(mobileReady).toBe(true));

      const conversationId = createConversation({ agentId: 'main' }).key;
      const tools = createEndpointSandboxTools({
        runtime: endpointTools,
        getConversationId: () => conversationId,
      });
      const byName = new Map(tools.map((t) => [t.name, t]));

      // 4a. Headless Bridge exports `telemetry.csv` in background WITHOUT foreground requirement
      const bridgeExportRaw = await byName.get('endpoint_export_artifact')!.execute('br-exp-1', {
        relativePath: 'telemetry.csv',
        endpointId: bridgeHost.endpointId,
      });
      const bridgeExport = JSON.parse((bridgeExportRaw.content[0] as { text: string }).text) as {
        ok: boolean;
        result: { artifactUri: string };
      };
      expect(bridgeExport.ok).toBe(true);

      // 4b. Cloud Sandbox imports `telemetry.csv`, computes peak temperature JSON, and exports artifact
      await byName.get('endpoint_import_artifact')!.execute('sb-imp-1', {
        artifactUri: bridgeExport.result.artifactUri,
        relativePath: 'raw/telemetry.csv',
        endpointId: sandboxHost.endpointId,
      });
      await byName.get('sandbox_exec_command')!.execute('sb-run-1', {
        cmd: `node -e "const fs=require('node:fs'); const lines=fs.readFileSync('raw/telemetry.csv','utf8').trim().split('\\n').slice(1); const max=Math.max(...lines.map(l=>Number(l.split(',')[1]))); fs.writeFileSync('alert.json', JSON.stringify({ peakCelsius: max }));"`,
        endpointId: sandboxHost.endpointId,
      });
      const sbExportRaw = await byName.get('endpoint_export_artifact')!.execute('sb-exp-1', {
        relativePath: 'alert.json',
        endpointId: sandboxHost.endpointId,
      });
      const sbExport = JSON.parse((sbExportRaw.content[0] as { text: string }).text) as {
        ok: boolean;
        result: { artifactUri: string };
      };
      expect(sbExport.ok).toBe(true);

      // 4c. Mobile in background MUST fail closed (`Endpoint is not in the foreground`)
      await expect(
        byName.get('endpoint_import_artifact')!.execute('mob-bg-deny', {
          artifactUri: sbExport.result.artifactUri,
          relativePath: 'alerts/peak.json',
          endpointId: mobileEndpointId,
        }),
      ).rejects.toThrow(/foreground/i);
      expect(mobileConfirm).not.toHaveBeenCalled();

      // 4d. Mobile enters foreground -> prompts user -> imports verified artifact onto iPhone AND archives onto Bridge
      mobileAvailability = 'foreground';
      mobileClient.sendPing();
      await vi.waitFor(() => {
        expect(endpointTools.registry.get(mobileEndpointId)?.availability).toBe('foreground');
      });

      const mobileImportRaw = await byName.get('endpoint_import_artifact')!.execute('mob-imp-1', {
        artifactUri: sbExport.result.artifactUri,
        relativePath: 'alerts/peak.json',
        endpointId: mobileEndpointId,
      });
      expect(JSON.parse((mobileImportRaw.content[0] as { text: string }).text)).toMatchObject({
        ok: true,
        result: { relativePath: 'alerts/peak.json' },
      });
      expect(mobileConfirm).toHaveBeenCalledTimes(1);
      expect(JSON.parse(readFileSync(join(mobileArtifactsDir, 'alerts/peak.json'), 'utf8'))).toEqual({
        peakCelsius: 29,
      });

      const bridgeImportRaw = await byName.get('endpoint_import_artifact')!.execute('br-imp-1', {
        artifactUri: sbExport.result.artifactUri,
        relativePath: 'archive/peak.json',
        endpointId: bridgeHost.endpointId,
      });
      expect(JSON.parse((bridgeImportRaw.content[0] as { text: string }).text)).toMatchObject({
        ok: true,
        result: { relativePath: 'archive/peak.json' },
      });
      expect(JSON.parse(readFileSync(join(bridgeArtifactDir, 'archive/peak.json'), 'utf8'))).toEqual({
        peakCelsius: 29,
      });
    } finally {
      mobileClient?.disconnect();
      await bridgeHost?.close();
      await sandboxHost?.close();
      realtime.close();
      endpointTools.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      closeXopcDatabase();
      resetXopcDatabaseSingletonForTest();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
