import { generateKeyPairSync } from 'node:crypto';
import { once } from 'node:events';
import { chmod, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { serve } from '@hono/node-server';
import type { SecretRequestView } from '@xopcai/gateway-contract';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createRequestSecretTool } from '../../../../agent/tools/request-secret-tool.js';
import { seedTestAgentCatalog } from '../../../../agent-catalog/test-support.js';
import { ConfigSchema } from '../../../../config/schema.js';
import { MessageBus } from '../../../../infra/bus/index.js';
import { compactRunEvent } from '../../../../realtime/compact-run-event.js';
import { transcriptRowsToClientHistory } from '../../../../session/client-history.js';
import { SessionIndex } from '../../../../session/index.js';
import { buildSessionContextForLlm } from '../../../../session/session-context-for-llm.js';
import {
  SecretRequests,
  SecretResolver,
  type SecretProviderDriver,
} from '../../../../secrets/index.js';
import {
  appendTranscriptEntry,
  cancelActiveSecretRequests,
  claimNextSessionInput,
  closeXopcDatabase,
  createDevice,
  createSecretRequest,
  ensureSessionRecord,
  finishSessionInputRun,
  getSecretRequest,
  getSecretResumeInput,
  insertSessionInput,
  issueDeviceTokenPair,
  loadTranscriptRowsForSession,
  openXopcDatabase,
  resetXopcDatabaseSingletonForTest,
  type SessionInput,
} from '../../../../storage/sqlite/index.js';
import { getSqliteDatabase } from '../../../../storage/sqlite/transaction.js';
import { clearRuntimeSecretsForTests, redactLogRecord, redactSensitiveOutput } from '../../../../utils/logger/redact.js';
import { ChatStreamMapper } from '../../../chat-stream/mapper.js';
import { buckets } from '../../../rate-limit/index.js';
import { signedDeviceHeaders } from '../../../security/__tests__/signed-device-headers.js';
import type { GatewayService } from '../../../service.js';
import { GatewayAgentRunner } from '../../../service/agent-runner.js';
import { createHonoApp } from '../../app.js';

let tempDir: string | undefined;

afterEach(async () => {
  clearRuntimeSecretsForTests();
  closeXopcDatabase();
  resetXopcDatabaseSingletonForTest();
  buckets.resetAllForTests();
  if (tempDir) {
    await rm(tempDir, { recursive: true, force: true }).catch(() => {});
    tempDir = undefined;
  }
});

describe('secret-requests gateway integration & zero-leak audit', () => {
  it('completes authenticated HTTP round-trips, realtime events, 24h file delivery, reference resolution, and leaks zero secrets across SQLite/history/logs/LLM context', async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'xopc-secret-http-'));
    openXopcDatabase({ path: join(tempDir, 'xopc.db') });
    buckets.resetAllForTests();

    const auth = { mode: 'token' as const, token: 'secret-route-owner-token' };
    const cfg = ConfigSchema.parse({ gateway: { auth } });
    const sessionIndex = new SessionIndex({ config: cfg });
    const bus = new MessageBus();

    const DIRECT_SECRET_A = 'direct-typed-secret-alpha-987654';
    const VAULT_SECRET_B = 'vault-resolved-secret-beta-543210';
    const RAW_OP_REF = 'op://Engineering/ProdDeploy/api_token';
    const FILE_SECRET_C = 'file-delivered-secret-gamma-112233';

    let vaultUnlocked = false;
    const fakeOpDriver: SecretProviderDriver = {
      id: 'one_password',
      kind: 'one_password',
      label: '1Password',
      referencePlaceholder: 'op://vault/item/field',
      isReference: (ref) => ref.startsWith('op://'),
      read: async (refs) => refs.map(() => (vaultUnlocked ? VAULT_SECRET_B : undefined)),
    };
    const resolver = new SecretResolver({ drivers: [fakeOpDriver] });
    const secretRequests = new SecretRequests({
      rootDir: join(tempDir, 'secrets'),
      resolver,
    });

    const publishedRealtime: Array<{ topic: string; event: string; data: unknown }> = [];
    const emittedGateway: Array<{ type: string; payload: unknown }> = [];
    const resumedInputs: SessionInput[] = [];

    const agentServiceStub = {
      sessionStore: {
        ...sessionIndex.getStore(),
        idleCompaction: { interrupt: () => {} },
      },
      resolveUserTimezoneForSession: () => 'UTC',
      getLastAssistantPlainText: () => '',
      takeTaskReviewStreamHint: () => undefined,
      beginInboundTurn: () => {},
      endInboundTurn: () => {},
      outboundCoordinator: {
        emitSessionTurnComplete: async () => {},
      },
      turnDispatcher: {
        processDirectStreaming: async function* (
          _msg: string,
          convId: string,
          _origin: unknown,
          _att: unknown,
          _th: unknown,
          opts: { runId: string },
        ) {
          const resume = getSecretResumeInput(convId, opts.runId);
          if (resume) resumedInputs.push(resume);
          yield { type: 'agent_start' };
          yield { type: 'agent_end' };
        },
      },
    };

    const runner = new GatewayAgentRunner({
      secretRequests,
      bus,
      sessionIndex,
      getAgentService: () => agentServiceStub as never,
      getChannelManager: () => ({}) as never,
      getConfig: () => cfg,
      emit: (type, payload) => emittedGateway.push({ type, payload }),
      publishRealtime: (topic, event, data) => publishedRealtime.push({ topic, event, data }),
      completeRealtimeTopic: () => {},
      resolveTurnContext: async () => null,
    });

    const service = {
      currentConfig: cfg,
      getResolvedAuth: () => auth,
      getEffectiveListenPort: () => 18805,
      isGatewayReady: () => true,
      getHealth: () => ({ status: 'healthy' }),
      listSecretRequests: (conversationId: string, actor?: Parameters<GatewayAgentRunner['listSecretRequests']>[1]) =>
        runner.listSecretRequests(conversationId, actor),
      resolveSecretRequestResponse: (input: Parameters<GatewayAgentRunner['resolveSecretRequestResponse']>[0]) =>
        runner.resolveSecretRequestResponse(input),
    } as unknown as GatewayService;

    const app = createHonoApp({ service });
    const gateway = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 0 });

    const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    const device = createDevice({
      displayName: 'Test Phone',
      platform: 'ios',
      publicKeyJwk: publicKey.export({ format: 'jwk' }),
      scopes: ['sessions.read', 'sessions.write'],
    });
    const deviceTokens = issueDeviceTokenPair(device.id);

    const conversationId = '6f8923f9-52c1-47a6-8174-bfe092661699';
    ensureSessionRecord(conversationId, tempDir, { agentId: 'main' });
    insertSessionInput({
      id: 'input-1',
      conversationId,
      clientMessageId: 'client-1',
      requestedDelivery: 'next',
      effectiveDelivery: 'next',
      status: 'queued',
      content: 'Configure deployment credentials',
      origin: { type: 'system', source: 'internal' },
    });
    claimNextSessionInput(conversationId, 'run-1');

    let base = '';
    try {
      if (!gateway.listening) await once(gateway, 'listening');
      const addr = gateway.address();
      if (!addr || typeof addr === 'string') throw new Error('missing address');
      base = `http://127.0.0.1:${addr.port}`;

      // 1. Unauthenticated access rejected with 401.
      const unauth = await fetch(`${base}/api/sessions/${conversationId}/secret-requests`);
      expect(unauth.status).toBe(401);

      // 2. Request 1: delivery='tool' via request_secret tool.
      let currentRunId = 'run-1';
      const streamEvents: Record<string, unknown>[] = [];
      const tool = createRequestSecretTool({
        resolveRequestSecret: (toolCallId) => (payload) =>
          runner.requestSecret({
            conversationId,
            runId: currentRunId,
            toolCallId,
            request: payload,
            publishStreamFor: () => (ev) => streamEvents.push(ev),
          }),
      });
      const toolResult = await tool.execute('tc-secret-1', {
        label: 'Deploy Token',
        reason: 'Authenticate deploy API',
        url: 'https://deploy.example.com/tokens',
        delivery: 'tool',
      });
      expect(toolResult.details).toMatchObject({ status: 'waiting' });
      const requestId1 = (toolResult.details as { requestId: string }).requestId;
      finishSessionInputRun(conversationId, 'run-1', 'suspended');

      // Record tool call & toolResult in transcript_entries just like EmbeddedRun does.
      appendTranscriptEntry(conversationId, {
        role: 'user',
        content: 'Configure deployment credentials',
        timestamp: Date.now() - 2000,
      });
      appendTranscriptEntry(conversationId, {
        role: 'assistant',
        content: [{ type: 'tool_use', id: 'tc-secret-1', name: 'request_secret', input: { label: 'Deploy Token', reason: 'Authenticate deploy API' } }],
        timestamp: Date.now() - 1000,
      } as never);
      appendTranscriptEntry(conversationId, {
        role: 'toolResult',
        toolCallId: 'tc-secret-1',
        toolName: 'request_secret',
        content: toolResult.content,
        details: toolResult.details,
        isError: false,
        timestamp: Date.now() - 500,
      } as never);

      // Realtime mapper & compact-run-event preserve secret_request without secret values.
      const sessionPublished = publishedRealtime.find((e) => e.topic === `session:${conversationId}` && e.event === 'secret_request');
      expect(sessionPublished).toBeDefined();
      const mapper = new ChatStreamMapper({ runId: 'run-1', conversationId, channel: 'webchat' });
      const mapped = mapper.map({ type: 'secret_request', ...(sessionPublished!.data as SecretRequestView) });
      expect(mapped).toHaveLength(1);
      expect(mapped[0]!.type).toBe('secret_request');
      const compact = compactRunEvent({
        kind: 'realtime.event',
        payload: { topic: 'run:run-1', seq: 1, event: 'secret_request', data: mapped[0] },
      });
      expect(compact).not.toBeNull();

      // 3. GET as non-admin paired device -> supportsReference: false; GET as owner -> supportsReference: true + no-store.
      const deviceGet = await fetch(`${base}/api/sessions/${conversationId}/secret-requests`, {
        headers: signedDeviceHeaders(
          privateKey,
          deviceTokens.accessToken,
          `/api/sessions/${conversationId}/secret-requests`,
          'GET',
        ),
      });
      expect(deviceGet.status).toBe(200);
      expect(deviceGet.headers.get('cache-control')).toBe('no-store');
      const deviceList = (await deviceGet.json()) as { requests: SecretRequestView[] };
      expect(deviceList.requests[0]!.supportsReference).toBe(false);

      const ownerGet = await fetch(`${base}/api/sessions/${conversationId}/secret-requests`, {
        headers: { Authorization: `Bearer ${auth.token}` },
      });
      expect(ownerGet.status).toBe(200);
      const ownerList = (await ownerGet.json()) as { requests: SecretRequestView[] };
      expect(ownerList.requests[0]!.supportsReference).toBe(true);

      // 4. Non-admin device cannot submit password manager reference (403 forbidden).
      const deviceRefPath = `/api/secret-requests/${requestId1}/responses`;
      const refBody = JSON.stringify({
        action: 'save',
        reference: { provider: 'one_password', reference: RAW_OP_REF },
      });
      const deviceRefPost = await fetch(`${base}${deviceRefPath}`, {
        method: 'POST',
        headers: signedDeviceHeaders(privateKey, deviceTokens.accessToken, deviceRefPath, 'POST', refBody, {
          'Content-Type': 'application/json',
        }),
        body: refBody,
      });
      expect(deviceRefPost.status).toBe(403);

      // 5. Owner submits reference while 1Password locked -> 422 reference_unreadable, card stays pending.
      const lockedPost = await fetch(`${base}${deviceRefPath}`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${auth.token}`, 'Content-Type': 'application/json' },
        body: refBody,
      });
      expect(lockedPost.status).toBe(422);
      const lockedData = (await lockedPost.json()) as { ok: false; error: { code: string } };
      expect(lockedData.error.code).toBe('reference_unreadable');

      // Unlock and retry -> 200 ok, consumes once to VAULT_SECRET_B.
      vaultUnlocked = true;
      const unlockedPost = await fetch(`${base}${deviceRefPath}`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${auth.token}`, 'Content-Type': 'application/json' },
        body: refBody,
      });
      expect(unlockedPost.status).toBe(200);
      const unlockedData = (await unlockedPost.json()) as { ok: true; request: SecretRequestView };
      expect(unlockedData.request.status).toBe('saved');

      await vi.waitFor(() => expect(resumedInputs).toHaveLength(1));
      const resume1 = resumedInputs[0]!;
      expect(resume1.kind).toBe('secret_resume');
      const refMatch1 = resume1.content.match(/secret-ref:[0-9a-f]{32}/);
      expect(refMatch1).not.toBeNull();
      expect(await secretRequests.consume({ ref: refMatch1![0], conversationId })).toBe(VAULT_SECRET_B);

      // 6. Request 2: direct typed secret + delivery='tool' + Request 3: delivery='file' (0o600).
      insertSessionInput({
        id: 'input-3',
        conversationId,
        clientMessageId: 'client-3',
        requestedDelivery: 'next',
        effectiveDelivery: 'next',
        status: 'queued',
        content: 'Next step',
        origin: { type: 'system', source: 'internal' },
      });
      claimNextSessionInput(conversationId, 'run-3');
      currentRunId = 'run-3';
      const r2 = await tool.execute('tc-secret-2', {
        label: 'Direct Token',
        reason: 'Direct test',
        delivery: 'tool',
      });
      const requestId2 = (r2.details as { requestId: string }).requestId;
      const r3 = await tool.execute('tc-secret-3', {
        label: 'CLI Env Token',
        reason: 'Shell script auth',
        delivery: 'file',
      });
      const requestId3 = (r3.details as { requestId: string }).requestId;
      finishSessionInputRun(conversationId, 'run-3', 'suspended');

      // Paired device submits direct value for requestId2.
      const r2Path = `/api/secret-requests/${requestId2}/responses`;
      const r2Body = JSON.stringify({ action: 'save', value: DIRECT_SECRET_A });
      const r2Post = await fetch(`${base}${r2Path}`, {
        method: 'POST',
        headers: signedDeviceHeaders(privateKey, deviceTokens.accessToken, r2Path, 'POST', r2Body, {
          'Content-Type': 'application/json',
        }),
        body: r2Body,
      });
      expect(r2Post.status).toBe(200);
      await vi.waitFor(() => expect(resumedInputs).toHaveLength(2));
      const resume2 = resumedInputs[1]!;
      const refMatch2 = resume2.content.match(/secret-ref:[0-9a-f]{32}/);
      expect(await secretRequests.consume({ ref: refMatch2![0], conversationId })).toBe(DIRECT_SECRET_A);

      // Owner submits delivery='file' secret for requestId3.
      const r3Post = await fetch(`${base}/api/secret-requests/${requestId3}/responses`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${auth.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'save', value: FILE_SECRET_C }),
      });
      expect(r3Post.status).toBe(200);
      await vi.waitFor(() => expect(resumedInputs).toHaveLength(3));
      const resume3 = resumedInputs[2]!;
      const fileMatch = resume3.content.match(/Private file \([^)]+\): ([^\n]+)/);
      expect(fileMatch).not.toBeNull();
      const deliveredPath = fileMatch![1]!.trim();
      expect((await stat(deliveredPath)).mode & 0o777).toBe(0o600);
      expect(await readFile(deliveredPath, 'utf8')).toBe(FILE_SECRET_C);

      // 7. Request 4 cancelled by steering/abort.
      insertSessionInput({
        id: 'input-6',
        conversationId,
        clientMessageId: 'client-6',
        requestedDelivery: 'next',
        effectiveDelivery: 'next',
        status: 'queued',
        content: 'Steered step',
        origin: { type: 'system', source: 'internal' },
      });
      claimNextSessionInput(conversationId, 'run-6');
      currentRunId = 'run-6';
      await tool.execute('tc-secret-4', { label: 'Steered Secret', reason: 'Wait', delivery: 'tool' });
      const cancelled = cancelActiveSecretRequests(conversationId, 'run-6');
      expect(cancelled).toHaveLength(1);
      expect(cancelled[0]!.status).toBe('cancelled');

      // 8. ZERO-LEAK ASSERTIONS across SQLite, client history, LLM context, realtime events, and Pino logs!
      const sensitiveStrings = [DIRECT_SECRET_A, VAULT_SECRET_B, RAW_OP_REF, FILE_SECRET_C];
      const db = getSqliteDatabase();
      const sqlDumps = [
        db.prepare('SELECT * FROM transcript_entries').all(),
        db.prepare('SELECT * FROM session_secret_requests').all(),
        db.prepare('SELECT * FROM session_inputs').all(),
        db.prepare('SELECT * FROM session_clarification_waits').all(),
      ];
      const serializedSql = JSON.stringify(sqlDumps);
      const rows = loadTranscriptRowsForSession(conversationId);
      const serializedClientHistory = JSON.stringify(transcriptRowsToClientHistory(rows));
      const serializedLlmContext = JSON.stringify(buildSessionContextForLlm(rows));
      const serializedRealtime = JSON.stringify(publishedRealtime) + JSON.stringify(emittedGateway);

      for (const secret of sensitiveStrings) {
        expect(serializedSql).not.toContain(secret);
        expect(serializedClientHistory).not.toContain(secret);
        expect(serializedLlmContext).not.toContain(secret);
        expect(serializedRealtime).not.toContain(secret);
        expect(JSON.stringify(redactLogRecord({ msg: `Error with ${secret}`, value: secret }))).not.toContain(secret);
        expect(redactSensitiveOutput(`stdout ${secret}`)).not.toContain(secret);
      }
    } finally {
      gateway.close();
    }
  });

  it('publishes secret_request cancelled updates on POST /inputs and input-control steer, rolls back obstructed delivery=file atomically, and rejects invalid URLs', async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'xopc-secret-remedy-'));
    openXopcDatabase({ path: join(tempDir, 'xopc.db') });
    seedTestAgentCatalog();
    buckets.resetAllForTests();

    const auth = { mode: 'token' as const, token: 'secret-remedy-owner-token' };
    const cfg = ConfigSchema.parse({ gateway: { auth } });
    const sessionIndex = new SessionIndex({ config: cfg });
    const bus = new MessageBus();
    const secretRequests = new SecretRequests({ rootDir: join(tempDir, 'secrets') });

    const publishedRealtime: Array<{ topic: string; event: string; data: unknown }> = [];
    const emittedGateway: Array<{ type: string; payload: unknown }> = [];
    const resumedInputs: SessionInput[] = [];
    let steerSucceeds = true;

    const agentServiceStub = {
      sessionStore: {
        ...sessionIndex.getStore(),
        idleCompaction: { interrupt: () => {} },
      },
      resolveUserTimezoneForSession: () => 'UTC',
      getLastAssistantPlainText: () => '',
      takeTaskReviewStreamHint: () => undefined,
      beginInboundTurn: () => {},
      endInboundTurn: () => {},
      outboundCoordinator: {
        emitSessionTurnComplete: async () => {},
      },
      prepareInboundAttachments: async () => undefined,
      turnDispatcher: {
        steerWebchatSession: async () => steerSucceeds,
        processDirectStreaming: async function* (
          _msg: string,
          convId: string,
          _origin: unknown,
          _att: unknown,
          _th: unknown,
          opts: { runId: string },
        ) {
          const resume = getSecretResumeInput(convId, opts.runId);
          if (resume) resumedInputs.push(resume);
          yield { type: 'agent_start' };
          yield { type: 'agent_end' };
        },
      },
    };

    const runner = new GatewayAgentRunner({
      secretRequests,
      bus,
      sessionIndex,
      getAgentService: () => agentServiceStub as never,
      getChannelManager: () => ({}) as never,
      getConfig: () => cfg,
      emit: (type, payload) => emittedGateway.push({ type, payload }),
      publishRealtime: (topic, event, data) => publishedRealtime.push({ topic, event, data }),
      completeRealtimeTopic: () => {},
      resolveTurnContext: async () => null,
    });

    const service = {
      currentConfig: cfg,
      getResolvedAuth: () => auth,
      getEffectiveListenPort: () => 18806,
      isGatewayReady: () => true,
      getHealth: () => ({ status: 'healthy' }),
      projects: { attachSession: () => {} },
      sessions: {
        getSession: async (id: string) => sessionIndex.getSessionMetadata(id),
        getAgentConfig: async () => ({ thinkingLevel: 'medium' }),
      },
      listSecretRequests: (conversationId: string, actor?: Parameters<GatewayAgentRunner['listSecretRequests']>[1]) =>
        runner.listSecretRequests(conversationId, actor),
      resolveSecretRequestResponse: (input: Parameters<GatewayAgentRunner['resolveSecretRequestResponse']>[0]) =>
        runner.resolveSecretRequestResponse(input),
      withSessionInputSubmission: (id: string, op: () => Promise<unknown>) =>
        runner.inputs.withSubmission(id, op),
      prepareSessionCommandInput: (input: Parameters<GatewayAgentRunner['inputs']['prepareInput']>[0]) =>
        runner.inputs.prepareInput(input),
      dispatchAcceptedSessionInput: (conversationId: string, inputId: string) =>
        runner.inputs.dispatchAcceptedInput(conversationId, inputId),
      drainSessionInputs: (conversationId: string) => runner.inputs.drain(conversationId),
      getSessionInputState: (conversationId: string) => runner.getSessionInputState(conversationId),
      publishSecretRequestsUpdated: (requests: readonly SecretRequestView[]) =>
        runner.publishSecretRequestsUpdated(requests),
      controlSessionInputs: (...args: Parameters<GatewayAgentRunner['inputs']['control']>) =>
        runner.inputs.control(...args),
      emit: (type: string, payload: unknown) => emittedGateway.push({ type, payload }),
    } as unknown as GatewayService;

    const app = createHonoApp({ service });
    const gateway = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 0 });

    const conversationId = '7f8923f9-52c1-47a6-8174-bfe092661701';
    ensureSessionRecord(conversationId, tempDir, { agentId: 'main' });

    // Invalid URL rejected by createSecretRequest
    expect(() =>
      createSecretRequest({
        conversationId,
        runId: 'run-bad-url',
        toolCallId: 'tc-bad-url',
        label: 'Bad URL',
        reason: 'Invalid',
        url: 'javascript:alert(1)',
        delivery: 'tool',
        supportsReference: false,
      }),
    ).toThrow(/http\(s\) URL/i);

    // 1. POST /api/sessions/:conversationId/inputs cancels pending secret request AND broadcasts realtime update
    insertSessionInput({
      id: 'in-cmd-1',
      conversationId,
      clientMessageId: 'cli-cmd-1',
      requestedDelivery: 'next',
      effectiveDelivery: 'next',
      status: 'queued',
      content: 'Start',
      origin: { type: 'system', source: 'internal' },
    });
    claimNextSessionInput(conversationId, 'run-cmd-1');
    const pending1 = createSecretRequest({
      conversationId,
      runId: 'run-cmd-1',
      toolCallId: 'tc-cmd-1',
      label: 'Token 1',
      reason: 'Auth',
      delivery: 'tool',
      supportsReference: false,
    });
    finishSessionInputRun(conversationId, 'run-cmd-1', 'suspended');

    let base = '';
    try {
      if (!gateway.listening) await once(gateway, 'listening');
      const addr = gateway.address();
      if (!addr || typeof addr === 'string') throw new Error('missing address');
      base = `http://127.0.0.1:${addr.port}`;

      const inputRes = await fetch(`${base}/api/sessions/${conversationId}/inputs`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${auth.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          kind: 'append',
          clientMessageId: 'cli-cmd-2',
          expectedTranscriptId: getSecretRequest(pending1.requestId)!.transcriptId,
          configVersion: 0,
          controlVersion: runner.getSessionInputState(conversationId).control.version,
          delivery: 'next',
          input: { content: 'New prompt instead' },
          origin: { type: 'system', source: 'cli' },
        }),
      });
      expect(inputRes.status).toBe(202);
      expect(getSecretRequest(pending1.requestId)?.view.status).toBe('cancelled');
      expect(
        publishedRealtime.some(
          (e) =>
            e.topic === `session:${conversationId}` &&
            e.event === 'secret_request' &&
            (e.data as SecretRequestView).requestId === pending1.requestId &&
            (e.data as SecretRequestView).status === 'cancelled',
        ),
      ).toBe(true);
      expect(
        emittedGateway.some(
          (e) =>
            e.type === 'secret_request.updated' &&
            (e.payload as SecretRequestView).requestId === pending1.requestId &&
            (e.payload as SecretRequestView).status === 'cancelled',
        ),
      ).toBe(true);

      // 2. input-control { action: 'steer' } while run is active cancels pending secret request and broadcasts
      const steerConversationId = '8f8923f9-52c1-47a6-8174-bfe092661702';
      ensureSessionRecord(steerConversationId, tempDir, { agentId: 'main' });
      const steerRunId = 'run-steer-active';
      insertSessionInput({
        id: 'in-active',
        conversationId: steerConversationId,
        clientMessageId: 'cli-active',
        requestedDelivery: 'next',
        effectiveDelivery: 'next',
        status: 'queued',
        content: 'Active run',
        origin: { type: 'system', source: 'internal' },
      });
      claimNextSessionInput(steerConversationId, steerRunId);
      const queuedSteerTarget = insertSessionInput({
        id: 'in-queued-steer',
        conversationId: steerConversationId,
        clientMessageId: 'cli-queued-steer',
        requestedDelivery: 'next',
        effectiveDelivery: 'next',
        status: 'queued',
        content: 'Steer now',
        origin: { type: 'system', source: 'cli' },
      });
      const pendingSteer = createSecretRequest({
        conversationId: steerConversationId,
        runId: steerRunId,
        toolCallId: 'tc-steer-1',
        label: 'Steered Secret',
        reason: 'Auth',
        delivery: 'tool',
        supportsReference: false,
      });

      steerSucceeds = true;
      const steerRes = await fetch(`${base}/api/sessions/${steerConversationId}/input-control`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${auth.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          operationId: 'op-steer-1',
          expectedTranscriptId: getSecretRequest(pendingSteer.requestId)!.transcriptId,
          action: 'steer',
          inputId: queuedSteerTarget.id,
          inputVersion: queuedSteerTarget.version,
          expectedVersion: runner.getSessionInputState(steerConversationId).control.version,
        }),
      });
      expect(steerRes.status).toBe(200);
      expect(getSecretRequest(pendingSteer.requestId)?.view.status).toBe('cancelled');
      expect(
        publishedRealtime.some(
          (e) =>
            e.topic === `session:${steerConversationId}` &&
            e.event === 'secret_request' &&
            (e.data as SecretRequestView).requestId === pendingSteer.requestId &&
            (e.data as SecretRequestView).status === 'cancelled',
        ),
      ).toBe(true);
      finishSessionInputRun(steerConversationId, steerRunId, 'suspended');

      // 3. Atomic delivery='file': obstructed filesDir returns 500 and keeps request 'pending' (not stranded 'saved')
      const pendingFile = createSecretRequest({
        conversationId,
        runId: 'run-file-atomic',
        toolCallId: 'tc-file-atomic',
        label: 'File Secret',
        reason: 'CLI auth',
        delivery: 'file',
        supportsReference: false,
      });
      // Obstruct secretRequests.filesDir with a regular file
      await mkdir(secretRequests.rootDir, { recursive: true, mode: 0o700 });
      await chmod(secretRequests.rootDir, 0o700);
      await writeFile(secretRequests.filesDir, 'obstruction', { mode: 0o600 });

      const failedPost = await fetch(`${base}/api/secret-requests/${pendingFile.requestId}/responses`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${auth.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'save', value: 'atomic-file-secret-val' }),
      });
      expect(failedPost.status).toBe(500);
      expect(getSecretRequest(pendingFile.requestId)?.view.status).toBe('pending');
      const queuedAfterFail = getSqliteDatabase()
        .prepare(`SELECT count(*) AS count FROM session_inputs WHERE conversation_id = ? AND kind = 'secret_resume'`)
        .get(conversationId) as { count: number };
      expect(queuedAfterFail.count).toBe(0);

      // Remove obstruction and retry -> succeeds with 200 and delivers 0o600 file
      await rm(secretRequests.filesDir, { force: true });
      const retryPost = await fetch(`${base}/api/secret-requests/${pendingFile.requestId}/responses`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${auth.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'save', value: 'atomic-file-secret-val' }),
      });
      expect(retryPost.status).toBe(200);
      expect(getSecretRequest(pendingFile.requestId)?.view.status).toBe('saved');
      const deliveredPath = await secretRequests.filePathFor({
        conversationId,
        requestId: pendingFile.requestId,
      });
      expect((await stat(deliveredPath)).mode & 0o777).toBe(0o600);
      expect(await readFile(deliveredPath, 'utf8')).toBe('atomic-file-secret-val');
    } finally {
      gateway.close();
    }
  });
});
