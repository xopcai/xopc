import { generateKeyPairSync } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as NodeHttp from 'node:http';
import * as NodeZlib from 'node:zlib';

import { serve } from '@hono/node-server';
import { A2UI_PROTOCOL_V1, A2UI_V1_BASIC_CATALOG_ID, A2uiSurfacePresentationSchema, McpAppPresentationSchema, PRODUCT_DELIVERY_VERSION } from '@xopcai/gateway-contract';
import { afterEach, describe, expect, it } from 'vitest';

import { ConfigSchema } from '../../../../config/schema.js';
import { SessionIndex } from '../../../../session/index.js';
import { closeXopcDatabase, openXopcDatabase } from '../../../../storage/sqlite/connection.js';
import { createDevice, issueDeviceTokenPair } from '../../../../storage/sqlite/device-access-repository.js';
import { buckets } from '../../../rate-limit/index.js';
import { requiredGatewayScope } from '../../../security/gateway-scopes.js';
import { signedDeviceHeaders } from '../../../security/__tests__/signed-device-headers.js';
import type { GatewayService } from '../../../service.js';
import { GatewaySessionsApi } from '../../../service/sessions-api.js';
import { createHonoApp } from '../../app.js';

let tempDir: string | undefined;

afterEach(() => {
  closeXopcDatabase();
  buckets.resetAllForTests();
  if (tempDir) {
    rmSync(tempDir, { recursive: true, force: true });
    tempDir = undefined;
  }
});

async function httpGet(url: string, headers: Record<string, string> = {}) {
  return new Promise<{
    status: number;
    headers: NodeHttp.IncomingHttpHeaders;
    body: Buffer;
    json: <T>() => T;
  }>((resolve, reject) => {
    const req = NodeHttp.get(url, { agent: false, headers: { 'accept-encoding': 'gzip', connection: 'close', ...headers } }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (chunk: Buffer) => chunks.push(chunk));
      res.once('error', reject);
      res.once('end', () => {
        const raw = Buffer.concat(chunks);
        const body = res.headers['content-encoding'] === 'gzip' ? NodeZlib.gunzipSync(raw) : raw;
        resolve({
          status: res.statusCode ?? 0,
          headers: res.headers,
          body,
          json: <T>() => JSON.parse(body.toString('utf8')) as T,
        });
      });
    });
    req.once('error', reject);
  });
}

describe('sessions stripped snapshots & lazy tool call detail endpoint', () => {
  it('keeps Rich UI deliveries after the live tool result is replaced with the default history snapshot', async () => {
    tempDir = mkdtempSync(join(tmpdir(), 'xopc-history-rich-ui-'));
    openXopcDatabase({ path: join(tempDir, 'xopc.db') });
    const auth = { mode: 'token' as const, token: 'rich-ui-history-token' };
    const cfg = ConfigSchema.parse({ gateway: { auth } });
    const sessionIndex = new SessionIndex({ config: cfg });
    const conversationId = '33333333-3333-4333-8333-333333333333';
    const presentations = [
      A2uiSurfacePresentationSchema.parse({
        kind: 'a2ui_surface', surfaceId: 'history-form', title: 'Preferences', fallbackMarkdown: 'Choose a preference.',
        messagesV1: [{ version: A2UI_PROTOCOL_V1, createSurface: {
          surfaceId: 'history-form', catalogId: A2UI_V1_BASIC_CATALOG_ID,
          components: [{ id: 'root', component: 'Text', text: 'Choose a preference.' }],
        } }],
      }),
      McpAppPresentationSchema.parse({
        kind: 'mcp_app', surfaceId: 'history-app', title: 'Dashboard', fallbackMarkdown: 'Dashboard summary.',
        serverName: 'fixture', toolName: 'lookup', resourceUri: 'ui://fixture/dashboard.html',
      }),
      {
        kind: 'inline_preview' as const,
        reference: {
          kind: 'chat_preview' as const,
          id: '44444444-4444-4444-8444-444444444444',
          title: 'Interactive Calc',
          status: 'preview_ready',
          revision: 'c'.repeat(64),
          capabilities: ['preview' as const, 'fix' as const],
        },
        sourceHash: 'c'.repeat(64),
        preferredHeight: 480,
      },
    ];
    const deliveries = presentations.map(presentation => ({
      version: PRODUCT_DELIVERY_VERSION,
      operation: 'created',
      presentation,
    }));
    const toolNames = ['emit_a2ui_surface', 'mcp__fixture__lookup', 'xopc_chat_preview_create'];
    await sessionIndex.createSessionFromRows({
      targetKey: conversationId, cwd: tempDir, metadata: { agentId: 'main', sourceChannel: 'webchat', sessionType: 'chat' },
      rows: [{ role: 'assistant', content: toolNames.map((name, index) => ({ type: 'tool_use', id: `card-${index}`, name, input: {} })) },
        ...deliveries.map((delivery, index) => ({ role: 'toolResult', toolCallId: `card-${index}`, toolName: toolNames[index],
          content: [{ type: 'text', text: 'Private tool result' }], details: { delivery, trace: 'Private trace' }, isError: false,
        }))] as never[],
    });
    const sessions = new GatewaySessionsApi({
      sessionIndex, getAgentService: () => ({}) as never, getActiveWebchatRunId: () => undefined,
      listActiveWebchatRuns: () => [], listActiveExecutions: () => [],
    });
    const service = { currentConfig: cfg, getResolvedAuth: () => auth, isGatewayReady: () => true, sessions } as unknown as GatewayService;
    const app = createHonoApp({ service });
    const path = `/api/sessions/${conversationId}/history`;
    const headers = { Authorization: `Bearer ${auth.token}` };
    const full = await app.request(path, { headers });
    expect(full.status).toBe(200);
    const fullMessages = (await full.json()).session.messages;
    expect(fullMessages.flatMap((message: { toolCalls?: unknown[] }) => message.toolCalls ?? [])).toEqual(toolNames.map((name, index) => ({
      id: `card-${index}`, name, args: {}, hasResult: true, isError: false, details: { delivery: deliveries[index] },
    })));
    expect(JSON.stringify(fullMessages)).not.toContain('Private');

    const compact = await app.request(`${path}?view=compact`, { headers });
    expect(compact.status).toBe(200);
    const compactMessages = (await compact.json()).session.messages;
    expect(compactMessages.flatMap((message: { deliveries?: unknown[] }) => message.deliveries ?? [])).toEqual(deliveries);
  });

  it('enforces auth/scopes, strips /messages and /history by default, supports weak-ETag 304 + gzip, and lazy-loads tool details', async () => {
    tempDir = mkdtempSync(join(tmpdir(), 'xopc-sessions-tool-calls-'));
    openXopcDatabase({ path: join(tempDir, 'xopc.db') });

    const auth = { mode: 'token' as const, token: 'sessions-tool-calls-secret' };
    const cfg = ConfigSchema.parse({ gateway: { auth } });
    const sessionIndex = new SessionIndex({ config: cfg });
    const sessionKey = '22222222-2222-4222-8222-222222222222';
    const largeText = 'DETAIL_BODY_'.repeat(300);

    await sessionIndex.createSessionFromRows({
      targetKey: sessionKey,
      cwd: tempDir,
      metadata: {
        agentId: 'main',
        name: 'Tool Detail Session',
        sourceChannel: 'webchat',
        sourceChatId: 'default:direct:chat_1',
        sessionType: 'chat',
        hiddenFromSessionList: false,
      },
      rows: [
        { role: 'user', content: [{ type: 'text', text: 'Run command' }], timestamp: Date.now() - 3000 },
        {
          role: 'assistant',
          content: [{ type: 'tool_use', id: 'tc-big', name: 'exec_command', input: { cmd: 'echo ok' } }],
          timestamp: Date.now() - 2000,
        },
        {
          role: 'toolResult',
          toolCallId: 'tc-big',
          toolName: 'exec_command',
          content: [{ type: 'text', text: largeText }],
          details: { exitCode: 0, aggregatedOutput: largeText },
          isError: false,
          timestamp: Date.now() - 1000,
        },
      ] as never[],
    });

    const sessionsApi = new GatewaySessionsApi({
      sessionIndex,
      getAgentService: () => ({}) as never,
      getActiveWebchatRunId: () => undefined,
      listActiveWebchatRuns: () => [],
      listActiveExecutions: () => [],
    });

    const service = {
      currentConfig: cfg,
      isGatewayReady: () => true,
      getResolvedAuth: () => auth,
      getEffectiveListenPort: () => 18801,
      sessions: sessionsApi,
      sessionIndexInstance: sessionIndex,
    } as unknown as GatewayService;

    expect(requiredGatewayScope('GET', `/api/sessions/${sessionKey}/tool-calls/tc-big`)).toBe('sessions.read');

    const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    const jwk = publicKey.export({ format: 'jwk' });
    const device = createDevice({
      displayName: 'Limited Device',
      platform: 'ios',
      publicKeyJwk: jwk,
      scopes: ['gateway.status'],
    });
    const limitedCreds = issueDeviceTokenPair(device.id);

    const app = createHonoApp({ service });
    const server = serve({ fetch: app.fetch, port: 0, hostname: '127.0.0.1' });
    if (!server.listening) await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Expected TCP address');
    const base = `http://127.0.0.1:${address.port}`;
    const authHeaders = { Authorization: `Bearer ${auth.token}` };

    try {
      // 1. Unauthenticated -> 401
      const unauth = await httpGet(`${base}/api/sessions/${sessionKey}/tool-calls/tc-big`);
      expect(unauth.status).toBe(401);

      // 2. Insufficient scope -> 403
      const targetPath = `/api/sessions/${sessionKey}/tool-calls/tc-big`;
      const forbidden = await httpGet(
        `${base}${targetPath}`,
        signedDeviceHeaders(privateKey, limitedCreds.accessToken, targetPath),
      );
      expect(forbidden.status).toBe(403);

      // 3. Invalid toolCallId -> 400; missing session / toolCallId -> 404
      const tooLong = await httpGet(`${base}/api/sessions/${sessionKey}/tool-calls/${'x'.repeat(257)}`, authHeaders);
      expect(tooLong.status).toBe(400);

      const missingSession = await httpGet(`${base}/api/sessions/missing-session/tool-calls/tc-big`, authHeaders);
      expect(missingSession.status).toBe(404);

      const missingTool = await httpGet(`${base}/api/sessions/${sessionKey}/tool-calls/missing-tc`, authHeaders);
      expect(missingTool.status).toBe(404);

      // 4. GET /messages strips toolCalls[].result & details by default, preserves hasResult & isError
      const messagesDefault = await httpGet(`${base}/api/sessions/${sessionKey}/messages`, authHeaders);
      expect(messagesDefault.status).toBe(200);
      const messagesJson = messagesDefault.json<{
        payload: { messages: Array<{ role: string; toolCalls?: Array<Record<string, unknown>> }> };
      }>();
      const msgTc = messagesJson.payload.messages.find((m) => m.role === 'assistant')?.toolCalls?.[0];
      expect(msgTc).toMatchObject({ id: 'tc-big', name: 'exec_command', hasResult: true });
      expect('result' in msgTc!).toBe(false);
      expect('details' in msgTc!).toBe(false);

      // ?includeToolDetails=1 returns full details
      const messagesOptIn = await httpGet(`${base}/api/sessions/${sessionKey}/messages?includeToolDetails=1`, authHeaders);
      expect(messagesOptIn.status).toBe(200);
      const msgOptInTc = messagesOptIn.json<{
        payload: { messages: Array<{ role: string; toolCalls?: Array<Record<string, unknown>> }> };
      }>().payload.messages.find((m) => m.role === 'assistant')?.toolCalls?.[0];
      expect(msgOptInTc?.result).toBe(largeText);

      // 5. GET /history strips by default, compresses with gzip, and supports weak-ETag 304
      const historyStripped = await httpGet(`${base}/api/sessions/${sessionKey}/history?limit=50`, authHeaders);
      expect(historyStripped.status).toBe(200);
      expect(historyStripped.headers['content-encoding']).toBe('gzip');
      const strippedEtag = historyStripped.headers.etag;
      expect(typeof strippedEtag).toBe('string');
      const historyTc = historyStripped.json<{
        session: { messages: Array<{ role: string; toolCalls?: Array<Record<string, unknown>> }> };
      }>().session.messages.find((m) => m.role === 'assistant')?.toolCalls?.[0];
      expect(historyTc).toMatchObject({ id: 'tc-big', name: 'exec_command', hasResult: true, isError: false });
      expect('result' in historyTc!).toBe(false);
      expect('details' in historyTc!).toBe(false);

      const tailUrl = `${base}/api/sessions/${sessionKey}/history?limit=50&alignTail=user`;
      const tail = await httpGet(tailUrl, authHeaders);
      expect(tail.headers['content-encoding']).toBe('gzip');
      expect(Number(tail.headers['content-length'])).toBeGreaterThan(0);
      expect(tail.headers.etag).toMatch(/^W\//);
      const uncompressed = await httpGet(tailUrl, { ...authHeaders, 'accept-encoding': 'gzip;q=0, identity' });
      expect(uncompressed.headers['content-encoding']).toBeUndefined();
      expect(tail.json()).toEqual(uncompressed.json());
      const cachedTail = await httpGet(tailUrl, { ...authHeaders, 'If-None-Match': String(tail.headers.etag) });
      expect(cachedTail.status).toBe(304);
      expect(cachedTail.body.byteLength).toBe(0);

      // Weak ETag If-None-Match -> 304
      const history304 = await httpGet(`${base}/api/sessions/${sessionKey}/history?limit=50`, {
        ...authHeaders,
        'If-None-Match': String(strippedEtag),
      });
      expect(history304.status).toBe(304);

      // Multi-ETag If-None-Match list (RFC 9110) + W/ prefix -> 304 on /history and /messages
      const historyMulti304 = await httpGet(`${base}/api/sessions/${sessionKey}/history?limit=50`, {
        ...authHeaders,
        'If-None-Match': `"stale-etag", ${String(strippedEtag)}`,
      });
      expect(historyMulti304.status).toBe(304);

      const historyStrongInList304 = await httpGet(`${base}/api/sessions/${sessionKey}/history?limit=50`, {
        ...authHeaders,
        'If-None-Match': `"stale-etag", ${String(strippedEtag).replace(/^W\//, '')}`,
      });
      expect(historyStrongInList304.status).toBe(304);

      const messagesEtag = messagesDefault.headers.etag;
      expect(typeof messagesEtag).toBe('string');
      const messagesMulti304 = await httpGet(`${base}/api/sessions/${sessionKey}/messages`, {
        ...authHeaders,
        'If-None-Match': `"stale-etag", ${String(messagesEtag)}`,
      });
      expect(messagesMulti304.status).toBe(304);

      // Opt-in ?includeToolDetails=1 gets distinct ETag and full details
      const historyOptIn = await httpGet(`${base}/api/sessions/${sessionKey}/history?limit=50&includeToolDetails=1`, {
        ...authHeaders,
        'If-None-Match': String(strippedEtag),
      });
      expect(historyOptIn.status).toBe(200);
      expect(historyOptIn.headers.etag).not.toBe(strippedEtag);
      const historyOptInTc = historyOptIn.json<{
        session: { messages: Array<{ role: string; toolCalls?: Array<Record<string, unknown>> }> };
      }>().session.messages.find((m) => m.role === 'assistant')?.toolCalls?.[0];
      expect(historyOptInTc?.result).toBe(largeText);

      // 6. Lazy endpoint returns full tool detail with Cache-Control: no-store & gzip
      const detailRes = await httpGet(`${base}/api/sessions/${sessionKey}/tool-calls/tc-big`, authHeaders);
      expect(detailRes.status).toBe(200);
      expect(detailRes.headers['cache-control']).toBe('no-store');
      expect(detailRes.headers['content-encoding']).toBe('gzip');
      expect(detailRes.json()).toEqual({
        toolCallId: 'tc-big',
        name: 'exec_command',
        result: largeText,
        details: { exitCode: 0, aggregatedOutput: largeText },
        isError: false,
      });
    } finally {
      await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
    }
  });
});
