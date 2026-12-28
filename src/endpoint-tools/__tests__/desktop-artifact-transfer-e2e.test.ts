import crypto from 'node:crypto';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { serve } from '@hono/node-server';
import { EndpointToolHostController, EndpointToolRegistry } from '@xopcai/endpoint-tools-client';
import {
  endpointHelloSigningPayload,
  sandboxCommandDescriptor,
  type EndpointHelloPayload,
} from '@xopcai/endpoint-tools-protocol';
import { RealtimeClient, type RealtimeWebSocket } from '@xopcai/realtime-client';
import { REALTIME_PROTOCOL_VERSION } from '@xopcai/realtime-protocol';
import { describe, expect, it, vi } from 'vitest';
import WebSocket from 'ws';

import { DesktopFolderStore } from '../../../electron/files/device-folders.js';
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
import { EndpointToolRuntime } from '../runtime.js';
import { connectSandboxHost, type ConnectedSandboxHost } from '../sandbox-host.js';
import type { EndpointWakeProvider, WakeableEndpointSummary } from '../wake-provider.js';

function signHello(payload: string, privateKey: crypto.KeyObject): string {
  return crypto.sign('sha256', Buffer.from(payload), { key: privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64url');
}

describe('DesktopFolderStore <-> ArtifactBroker <-> Remote Sandbox Host E2E', () => {
  it('relays artifacts bidirectionally between an authorized Desktop folder and a remote Cloud Sandbox while enforcing consent, confinement, and wakeable routes', async () => {
    const rawDir = mkdtempSync(join(tmpdir(), 'xopc-desktop-sandbox-e2e-'));
    const dir = realpathSync(rawDir);
    resetXopcDatabaseSingletonForTest();
    openXopcDatabase({ path: join(dir, 'xopc.db') });

    let baseUrl = 'http://127.0.0.1:0';
    const artifactBroker = new LocalGatewayArtifactBroker({
      rootDir: join(dir, 'artifacts'),
      resolveBaseUrl: () => baseUrl,
    });

    const wakeableDescriptor: WakeableEndpointSummary = {
      principalId: 'cloud-hibernated-principal',
      endpointId: 'cloud-hibernated-principal:sandbox',
      displayName: 'Hibernated Cloud Sandbox',
      kind: 'sandbox',
      platform: 'linux',
      appVersion: '0.1.0',
      lifecycle: 'wakeable',
      tools: [sandboxCommandDescriptor()],
      workspaceSummary: {
        rootLabels: ['billing-engine', 'src', 'Cargo.toml'],
        gitBranch: 'main',
        updatedAt: 100,
      },
    };
    const wakeProvider: EndpointWakeProvider = {
      listWakeable: () => [wakeableDescriptor],
      getWakeable: (id) => (id === wakeableDescriptor.endpointId ? wakeableDescriptor : undefined),
      ensureAwake: vi.fn(),
    };

    const endpointTools = new EndpointToolRuntime({
      uploadRoot: join(dir, 'uploads'),
      artifactBroker,
      wakeProvider,
    });
    const realtime = new RealtimeRuntime(endpointTools);
    const token = 'owner-desktop-sandbox-token';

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

    let desktopClient: RealtimeClient | undefined;
    let remoteSandbox: ConnectedSandboxHost | undefined;

    try {
      if (!server.listening) await once(server, 'listening');
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('Server failed to bind');
      baseUrl = `http://127.0.0.1:${address.port}`;
      const authHeaders = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };

      // 1. Verify wakeable sandbox appears in GET /api/endpoint-tools/devices and can be pinned on a conversation
      const conversationId = createConversation({ agentId: 'main' }).key;
      const devicesRes = await fetch(`${baseUrl}/api/endpoint-tools/devices`, { headers: authHeaders });
      expect(devicesRes.status).toBe(200);
      const devicesJson = await devicesRes.json() as {
        payload: Array<{ id: string; kind: string; endpoints: Array<{ endpointId: string; lifecycle?: string; workspaceSummary?: { rootLabels: string[] } }> }>;
      };
      const wakeableRow = devicesJson.payload.find((d) => d.id === 'cloud-hibernated-principal');
      expect(wakeableRow).toBeDefined();
      expect(wakeableRow?.kind).toBe('sandbox');
      expect(wakeableRow?.endpoints[0]).toMatchObject({
        endpointId: 'cloud-hibernated-principal:sandbox',
        lifecycle: 'wakeable',
        workspaceSummary: { rootLabels: ['billing-engine', 'src', 'Cargo.toml'] },
      });

      const pinWakeableRes = await fetch(`${baseUrl}/api/endpoint-tools/targets/${conversationId}`, {
        method: 'PUT',
        headers: authHeaders,
        body: JSON.stringify({ endpointId: wakeableDescriptor.endpointId }),
      });
      expect(pinWakeableRes.status).toBe(200);

      const getPinnedRes = await fetch(`${baseUrl}/api/endpoint-tools/targets/${conversationId}`, { headers: authHeaders });
      expect(getPinnedRes.status).toBe(200);
      await expect(getPinnedRes.json()).resolves.toMatchObject({
        ok: true,
        payload: {
          endpointId: wakeableDescriptor.endpointId,
          displayName: 'Hibernated Cloud Sandbox',
          kind: 'sandbox',
          lifecycle: 'wakeable',
        },
      });
      await fetch(`${baseUrl}/api/endpoint-tools/targets/${conversationId}`, { method: 'DELETE', headers: authHeaders });

      // 2. Connect DesktopFolderStore with one authorized Documents folder + foreground user consent spy
      const documentsDir = join(dir, 'Documents');
      mkdirSync(documentsDir, { recursive: true });
      writeFileSync(join(documentsDir, 'sales.csv'), 'item,amount\npro_plan,120\nteam_plan,380\n', 'utf8');
      writeFileSync(join(dir, 'outside-secret.txt'), 'TOP_SECRET', 'utf8');

      const folderStatePath = join(dir, 'desktop-folders.json');
      const folderStore = new DesktopFolderStore(
        () => folderStatePath,
        (ext) => (ext === '.csv' ? 'text/csv' : 'text/plain'),
      );
      const folderSnapshot = await folderStore.change({ kind: 'documents', path: documentsDir }, async () => {});
      expect(folderSnapshot.folders).toHaveLength(1);

      const desktopKeys = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
      const desktopPrincipalId = crypto.randomUUID();
      const desktopEndpointId = `${desktopPrincipalId}:desktop`;
      const regRes = await fetch(`${baseUrl}/api/endpoint-tools/principals`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          principalId: desktopPrincipalId,
          displayName: 'Joyce Mac Studio',
          kind: 'desktop',
          platform: 'darwin',
          publicKey: desktopKeys.publicKey.export({ type: 'spki', format: 'der' }).toString('base64url'),
        }),
      });
      expect(regRes.status).toBe(201);

      const desktopConfirm = vi.fn(async () => true);
      const desktopRegistry = new EndpointToolRegistry(folderStore.definitions());
      const desktopController = new EndpointToolHostController({
        registry: desktopRegistry,
        getAvailability: () => 'foreground',
        createMessageId: crypto.randomUUID,
        confirm: desktopConfirm,
      });

      const clientId = crypto.randomUUID();
      let desktopReady = false;
      desktopClient = new RealtimeClient({
        clientId,
        clientKind: 'electron',
        createMessageId: crypto.randomUUID,
        issueTicket: async () => {
          const res = await fetch(`${baseUrl}/api/realtime/tickets`, {
            method: 'POST',
            headers: {
              ...authHeaders,
              'X-Xopc-Client-Kind': 'electron',
              'X-Xopc-Client-Version': '0.1.0',
              'X-Xopc-Client-Platform': 'darwin',
            },
            body: JSON.stringify({ clientId, protocolVersion: REALTIME_PROTOCOL_VERSION }),
          });
          return ((await res.json()) as { payload: any }).payload;
        },
        getWebSocketUrl: () => `${baseUrl.replace('http:', 'ws:')}/api/realtime/v1/ws`,
        createWebSocket: (url) => new WebSocket(url) as unknown as RealtimeWebSocket,
      });
      desktopClient.setEndpoint({
        createHello: async () => {
          const hello: EndpointHelloPayload = {
            principalId: desktopPrincipalId,
            endpointId: desktopEndpointId,
            displayName: 'Joyce Mac Studio',
            kind: 'desktop',
            platform: 'darwin',
            appVersion: '0.1.0',
            availability: 'foreground',
            connectionInstanceId: crypto.randomUUID(),
            nonce: crypto.randomUUID(),
            signedAt: Date.now(),
            signature: 'pending',
            tools: desktopRegistry.descriptors(),
          };
          hello.signature = signHello(endpointHelloSigningPayload(hello), desktopKeys.privateKey);
          return hello;
        },
        onReady: () => {
          desktopReady = true;
          desktopController.connect((msg) => desktopClient!.sendEndpointMessage(msg));
        },
        onMessage: (msg) => { void desktopController.handleMessage(msg); },
        onDisconnected: () => desktopController.disconnect(),
      });
      desktopClient.connect();
      await vi.waitFor(() => expect(desktopReady).toBe(true));

      // 3. Connect remote Cloud Sandbox over signed WebSocket
      const sandboxWs = join(dir, 'cloud-sandbox-ws');
      remoteSandbox = await connectSandboxHost({
        gatewayUrl: baseUrl,
        token,
        identityPath: join(dir, 'sandbox-id.json'),
        workspaceRoot: sandboxWs,
        displayName: 'Cloud Worker Sandbox',
      });

      // 4. Execute full Desktop -> ArtifactBroker -> Cloud Sandbox -> Desktop pipeline
      const tools = createEndpointSandboxTools({
        runtime: endpointTools,
        getConversationId: () => conversationId,
      });
      const byName = new Map(tools.map((t) => [t.name, t]));

      // 4a. Path traversal & hidden file access on Desktop are strictly denied
      const deniedTraversalRaw = await byName.get('endpoint_export_artifact')!.execute('dt-deny-1', {
        relativePath: '../outside-secret.txt',
        endpointId: desktopEndpointId,
      });
      expect(JSON.parse((deniedTraversalRaw.content[0] as { text: string }).text)).toEqual({
        ok: false,
        error: 'ARTIFACT_PATH_DENIED',
      });

      // 4b. Export authorized Desktop file `sales.csv` (triggers foreground user consent on Desktop)
      const exportDesktopRaw = await byName.get('endpoint_export_artifact')!.execute('dt-exp-1', {
        relativePath: 'sales.csv',
        endpointId: desktopEndpointId,
      });
      const exportDesktop = JSON.parse((exportDesktopRaw.content[0] as { text: string }).text) as {
        ok: boolean;
        result: { artifactUri: string; sha256: string; size: number };
      };
      expect(exportDesktop.ok).toBe(true);
      expect(exportDesktop.result.artifactUri).toMatch(/^artifact:\/\/sha256\/[a-f0-9]{64}$/);
      // 1st confirm on 4a (blocked by path confinement), 2nd confirm on 4b
      expect(desktopConfirm).toHaveBeenCalledTimes(2);

      // 4c. Import into remote Cloud Sandbox (zero consent dialogs on isolated sandbox)
      const importSandboxRaw = await byName.get('endpoint_import_artifact')!.execute('sb-imp-1', {
        artifactUri: exportDesktop.result.artifactUri,
        relativePath: 'in/sales.csv',
        endpointId: remoteSandbox.endpointId,
      });
      expect(JSON.parse((importSandboxRaw.content[0] as { text: string }).text)).toMatchObject({ ok: true });

      // 4d. Aggregate inside Cloud Sandbox
      const execSandboxRaw = await byName.get('sandbox_exec_command')!.execute('sb-exec-1', {
        cmd: `node -e "const fs=require('node:fs'); const rows=fs.readFileSync('in/sales.csv','utf8').trim().split('\\n').slice(1); const sum=rows.reduce((a,r)=>a+Number(r.split(',')[1]),0); fs.mkdirSync('out',{recursive:true}); fs.writeFileSync('out/total.txt','TOTAL='+sum);"`,
        endpointId: remoteSandbox.endpointId,
      });
      expect(JSON.parse((execSandboxRaw.content[0] as { text: string }).text)).toMatchObject({
        exitCode: 0,
        timedOut: false,
      });

      // 4e. Export aggregated output from Cloud Sandbox -> Import back into Desktop authorized folder
      const exportSandboxRaw = await byName.get('endpoint_export_artifact')!.execute('sb-exp-1', {
        relativePath: 'out/total.txt',
        endpointId: remoteSandbox.endpointId,
      });
      const exportSandbox = JSON.parse((exportSandboxRaw.content[0] as { text: string }).text) as {
        ok: boolean;
        result: { artifactUri: string };
      };
      expect(exportSandbox.ok).toBe(true);

      const importDesktopRaw = await byName.get('endpoint_import_artifact')!.execute('dt-imp-1', {
        artifactUri: exportSandbox.result.artifactUri,
        relativePath: 'reports/total.txt',
        endpointId: desktopEndpointId,
      });
      expect(JSON.parse((importDesktopRaw.content[0] as { text: string }).text)).toMatchObject({
        ok: true,
        result: { relativePath: 'reports/total.txt' },
      });
      // Cloud Sandbox steps (4c, 4d, 4e) required zero user prompts; 4f Desktop import triggered 3rd confirm
      expect(desktopConfirm).toHaveBeenCalledTimes(3);
      expect(readFileSync(join(documentsDir, 'reports/total.txt'), 'utf8')).toBe('TOTAL=500');
    } finally {
      desktopClient?.disconnect();
      await remoteSandbox?.close();
      realtime.close();
      endpointTools.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      closeXopcDatabase();
      resetXopcDatabaseSingletonForTest();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
