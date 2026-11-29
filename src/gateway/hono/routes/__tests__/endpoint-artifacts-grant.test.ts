import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { serve } from '@hono/node-server';
import { describe, expect, it } from 'vitest';

import { createEndpointSandboxTools } from '../../../../agent/tools/endpoint-sandbox-tools.js';
import { ConfigSchema } from '../../../../config/schema.js';
import { LocalGatewayArtifactBroker } from '../../../../endpoint-tools/artifact-broker.js';
import { EndpointToolRuntime } from '../../../../endpoint-tools/runtime.js';
import { attachLocalInProcessSandbox } from '../../../../endpoint-tools/sandbox-daemon.js';
import { RealtimeRuntime } from '../../../../realtime/runtime.js';
import {
  closeXopcDatabase,
  openXopcDatabase,
  resetXopcDatabaseSingletonForTest,
} from '../../../../storage/sqlite/index.js';
import type { GatewayService } from '../../../service.js';
import { createHonoApp } from '../../app.js';

describe('Authenticated Endpoint Artifact Download Grant Route (E2E via createHonoApp + lazy-bundles)', () => {
  it('enforces Bearer auth, issues short-lived download grants with Content-Disposition filename, and surfaces structured ENDPOINT_OFFLINE error tags', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'xopc-artifact-grant-e2e-'));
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
    const token = 'artifact-grant-owner-token';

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

    try {
      if (!server.listening) await once(server, 'listening');
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('Server failed to bind');
      baseUrl = `http://127.0.0.1:${address.port}`;

      const conversationId = 'conv-artifact-grant-e2e';
      const sandboxDir = join(dir, 'sandbox-ws');
      const sandbox = await attachLocalInProcessSandbox(endpointTools.registry, endpointTools.invocations, {
        endpointId: 'sandbox:default',
        workspaceRoot: sandboxDir,
      });

      const tools = createEndpointSandboxTools({
        runtime: endpointTools,
        getConversationId: () => conversationId,
        artifactBroker,
      });
      const writeTool = tools.find((t) => t.name === 'sandbox_write_file')!;
      const exportTool = tools.find((t) => t.name === 'endpoint_export_artifact')!;
      const execTool = tools.find((t) => t.name === 'sandbox_exec_command')!;

      const reportBody = 'month,mrr\n2026-11,48200\n';
      const expectedSha = createHash('sha256').update(reportBody, 'utf8').digest('hex');

      await writeTool.execute('call-write', { relativePath: 'reports/q4-summary.csv', text: reportBody });
      const exported = await exportTool.execute('call-export', { relativePath: 'reports/q4-summary.csv' });

      expect(exported.details).toEqual({
        endpointId: 'sandbox:default',
        endpointKind: 'sandbox',
        artifact: {
          artifactUri: `artifact://sha256/${expectedSha}`,
          sha256: expectedSha,
          size: Buffer.byteLength(reportBody, 'utf8'),
          mimeType: 'text/csv',
          fileName: 'q4-summary.csv',
        },
      });

      // 1. Unauthenticated request is rejected with 401
      const unauthRes = await fetch(`${baseUrl}/api/endpoint-tools/artifacts/${expectedSha}/download-grant`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ fileName: 'q4-summary.csv' }),
      });
      expect(unauthRes.status).toBe(401);

      // 2. Authenticated request through lazy-bundle resolves grant + Content-Disposition download
      const grantRes = await fetch(`${baseUrl}/api/endpoint-tools/artifacts/${expectedSha}/download-grant`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${token}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ fileName: 'q4-summary.csv' }),
      });
      expect(grantRes.status).toBe(200);
      const grantJson = (await grantRes.json()) as {
        ok: boolean;
        payload: { downloadUrl: string; expectedSize: number; mimeType: string };
      };
      expect(grantJson.ok).toBe(true);
      expect(grantJson.payload.downloadUrl).toContain('filename=q4-summary.csv');

      const fileRes = await fetch(grantJson.payload.downloadUrl);
      expect(fileRes.status).toBe(200);
      expect(fileRes.headers.get('content-disposition')).toContain('q4-summary.csv');
      expect(await fileRes.text()).toBe(reportBody);

      // 3. Offline pinned personal device surfaces structured ENDPOINT_OFFLINE tag (Fail-Closed)
      await sandbox.close();
      await expect(
        execTool.execute('call-offline', { cmd: 'pwd', endpointId: 'macbook:desktop' }),
      ).rejects.toThrow('[ENDPOINT_OFFLINE endpointId=macbook:desktop kind=desktop');
    } finally {
      server.close();
      closeXopcDatabase();
      resetXopcDatabaseSingletonForTest();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
