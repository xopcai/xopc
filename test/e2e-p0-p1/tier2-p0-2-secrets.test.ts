import crypto from 'node:crypto';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  secretRequestPageUrl,
  secretRequestViewSchema,
  secretSubmissionPayloadSchema,
  type SecretRequestView as ContractSecretRequestView,
} from '@xopcai/gateway-contract';
import React from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { DELEGATE_BLOCKED_TOOLS } from '../../src/agent/tools/delegate-tool.ts';
import { createRequestSecretTool } from '../../src/agent/tools/request-secret-tool.ts';
import {
  OnePasswordDriver,
  SECRET_REF_TTL_MS,
  SecretRequestError,
  SecretRequests,
  SecretResolver,
  secretFileBasename,
  secretStoreName,
} from '../../src/secrets/index.ts';
import { transcriptRowsToClientHistory } from '../../src/session/client-history.ts';
import { createDevice, issueDeviceTokenPair } from '../../src/storage/sqlite/device-access-repository.ts';
import { getOrCreateGatewayIdentity } from '../../src/storage/sqlite/gateway-identity-repository.ts';
import { proofDigest, requestProofMessage } from '../../src/gateway/security/device-request-proof.ts';
import {
  cancelActiveSecretRequests,
  createSecretRequest,
  listSecretRequests,
  resolveSecretRequest,
} from '../../src/storage/sqlite/secret-request-repository.ts';
import {
  clearRuntimeSecretsForTests,
  redactLogRecord,
  redactSecret,
  redactSensitiveInfo,
  redactSensitiveOutput,
  registerRuntimeSecret,
  unregisterRuntimeSecret,
} from '../../src/utils/logger/redact.ts';
import {
  SECRET_REQUEST_PARITY_FIXTURES,
  assertZeroCanaryLeak,
  inspectFourClientParity,
  validateSecretRequestView,
  type SecretRequestView,
} from './helpers/client-parity.ts';
import { createGatewayHarness, type GatewayHarness } from './helpers/gateway-harness.ts';
import { mountWithRenderProbe, setControlledInputValue, setupJsdomGlobals } from './helpers/render-probe.ts';
import {
  startSyntheticLlmServer,
  type SyntheticLlmRequest,
  type SyntheticLlmServer,
  type SyntheticLlmToolCallSpec,
} from './helpers/synthetic-llm.ts';
import { connectRawWs, type TestWsClient } from './helpers/ws-client.ts';

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(__dirname, '../..');

const LONG_CANARY = 'sk-tier2-24char-canary-abcd';
const SHORT_CANARY = 's3cr3t99';
const OP_REFERENCE = 'op://tier2-vault/deploy-item/api-token';

interface EmbeddedSecretHarness {
  readonly harness: GatewayHarness;
  readonly llm: SyntheticLlmServer;
  readonly cleanup: () => Promise<void>;
}

async function bootEmbeddedSecretHarness(
  llmHandler: Parameters<typeof startSyntheticLlmServer>[0],
): Promise<EmbeddedSecretHarness> {
  const llm = await startSyntheticLlmServer(llmHandler);
  const harness = await createGatewayHarness({
    mode: 'embedded',
    defaultModel: 'synthetic-lab/lab',
    modelsJson: {
      providers: {
        'synthetic-lab': {
          baseUrl: llm.baseUrl,
          api: 'openai-completions',
          apiKey: 'synthetic-test-key',
          models: [
            {
              id: 'lab',
              name: 'Synthetic Lab Model',
              input: ['text'],
              reasoning: false,
              contextWindow: 128_000,
              maxTokens: 2_048,
            },
          ],
        },
      },
    },
  });
  return {
    harness,
    llm,
    async cleanup(): Promise<void> {
      await harness.close();
      await llm.close();
    },
  };
}

async function startEmbeddedTurn(
  harness: GatewayHarness,
  conversationId: string,
  content: string,
  delivery: 'next' | 'steer' = 'next',
): Promise<{ readonly runId: string }> {
  const cfgRes = await harness.fetchJson<{
    readonly ok: boolean;
    readonly payload: { readonly transcriptId: string; readonly configVersion: number; readonly thinkingLevel: string };
  }>(`/api/sessions/${conversationId}/agent-config`);
  expect(cfgRes.status).toBe(200);

  const clientMessageId = `msg-${crypto.randomUUID()}`;
  const res = await harness.fetchJson<{
    readonly ok: boolean;
    readonly payload: {
      readonly inputState: {
        readonly activeRunId?: string;
        readonly inputs: ReadonlyArray<{ readonly runId?: string }>;
      };
    };
  }>(`/api/sessions/${conversationId}/inputs`, {
    method: 'POST',
    body: JSON.stringify({
      kind: 'append',
      clientMessageId,
      expectedTranscriptId: cfgRes.data.payload.transcriptId,
      configVersion: cfgRes.data.payload.configVersion,
      delivery,
      input: { content },
      origin: { type: 'system', source: 'cli' },
    }),
  });
  expect(res.status).toBe(202);
  let runId = res.data.payload.inputState.activeRunId ?? res.data.payload.inputState.inputs[0]?.runId;
  if (!runId) {
    const receiptRes = await harness.fetchJson<{
      readonly ok: boolean;
      readonly payload: { readonly execution?: { readonly runId?: string } };
    }>(`/api/sessions/${conversationId}/input-receipts/${clientMessageId}`);
    runId = receiptRes.data.payload.execution?.runId;
  }
  expect(runId).toBeTruthy();
  return { runId: runId! };
}

async function waitUntil(
  predicate: () => boolean | Promise<boolean>,
  timeoutMs = 10_000,
  label = 'condition',
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await new Promise<void>((resolveWait) => setTimeout(resolveWait, 25));
  }
  throw new Error(`Timed out after ${timeoutMs}ms waiting for ${label}`);
}

function countAgentRunEnded(ws: TestWsClient, conversationId: string): number {
  return ws.frames().filter((f) => {
    if (f.kind !== 'realtime.event' || f.payload.topic !== 'gateway' || f.payload.event !== 'agent.run.ended') {
      return false;
    }
    const data = f.payload.data as { readonly conversationId?: string } | undefined;
    return data?.conversationId === conversationId;
  }).length;
}

async function startAndWaitForSuspendedTurn(
  ctx: EmbeddedSecretHarness,
  conversationId: string,
  content: string,
  cleanups: Array<() => Promise<void> | void>,
): Promise<{
  readonly ws: TestWsClient;
  readonly runId: string;
  readonly runEndStatus: string | undefined;
  readonly priorRunEndedCount: number;
}> {
  const ws = await connectRawWs(ctx.harness.baseUrl, ctx.harness.token, {
    subscriptions: [{ topic: 'gateway' }, { topic: `session:${conversationId}` }],
  });
  cleanups.push(async () => {
    await ws.close().catch(() => {});
  });

  const { runId } = await startEmbeddedTurn(ctx.harness, conversationId, content);
  ws.subscribe([{ topic: `run:${runId}`, afterSeq: 0 }]);

  const runEnd = await ws.waitForEvent<{
    readonly status?: string;
    readonly payload?: { readonly status?: string };
  }>(
    (msg) =>
      msg.kind === 'realtime.event'
      && msg.payload.topic === `run:${runId}`
      && msg.payload.event === 'run_end',
    10_000,
  );
  const runEndStatus = runEnd.data?.payload?.status ?? runEnd.data?.status;
  // Fast-fail before downstream waits if request_secret was not wired/suspended.
  expect(runEndStatus).toBe('suspended');

  await waitUntil(
    () => countAgentRunEnded(ws, conversationId) >= 1,
    5_000,
    `agent.run.ended for suspended run ${runId}`,
  );

  return {
    ws,
    runId,
    runEndStatus,
    priorRunEndedCount: countAgentRunEnded(ws, conversationId),
  };
}

async function waitForResumedTurnCompletion(
  ctx: EmbeddedSecretHarness,
  ws: TestWsClient,
  conversationId: string,
  priorRunEndedCount: number,
  minLlmRequests = 2,
): Promise<void> {
  await waitUntil(
    () => ctx.llm.requests.length >= minLlmRequests && countAgentRunEnded(ws, conversationId) > priorRunEndedCount,
    10_000,
    `resumed turn completion (llm.requests >= ${minLlmRequests} and agent.run.ended)`,
  );
}

function hasDeclaredTool(req: SyntheticLlmRequest, toolName: string): boolean {
  return (req.body.tools ?? []).some(
    (tool) => tool.function?.name === toolName || tool.name === toolName,
  );
}

function createSecretTurnLlmHandler(
  toolCall: SyntheticLlmToolCallSpec,
  finalContent: string,
): Parameters<typeof startSyntheticLlmServer>[0] {
  let secretInvoked = false;
  let searched = false;
  return (req) => {
    if (!secretInvoked) {
      if (hasDeclaredTool(req, 'request_secret')) {
        secretInvoked = true;
        return { toolCalls: [toolCall] };
      }
      if (!searched && hasDeclaredTool(req, 'tool_search')) {
        searched = true;
        return {
          toolCalls: [
            {
              id: `call_tool_search_${toolCall.id ?? 'secret'}`,
              name: 'tool_search',
              arguments: { query: 'request_secret', limit: 1 },
            },
          ],
        };
      }
    }
    return { content: finalContent };
  };
}

function signDeviceHeaders(params: {
  readonly privateKey: crypto.KeyObject;
  readonly gatewayId: string;
  readonly accessToken: string;
  readonly method: string;
  readonly target: string;
  readonly body?: string;
  readonly extraHeaders?: Record<string, string>;
}): Record<string, string> {
  const extraHeaders = params.extraHeaders ?? {};
  const timestamp = Date.now();
  const nonce = crypto.randomBytes(24).toString('base64url');
  const digest = proofDigest(params.body ?? '');
  const message = requestProofMessage({
    gatewayId: params.gatewayId,
    credential: params.accessToken,
    method: params.method,
    target: params.target,
    headers: (name) =>
      Object.entries(extraHeaders).find(([key]) => key.toLowerCase() === name.toLowerCase())?.[1],
    proof: { timestamp, nonce, digest },
  });
  const sig = crypto
    .sign('sha256', Buffer.from(message), { key: params.privateKey, dsaEncoding: 'ieee-p1363' })
    .toString('base64url');
  return {
    ...extraHeaders,
    Authorization: `Bearer ${params.accessToken}`,
    'X-Xopc-Proof': `${timestamp}.${nonce}.${digest}.${sig}`,
  };
}

function makePendingView(overrides: Partial<ContractSecretRequestView> = {}): ContractSecretRequestView {
  const now = 1_700_000_000_000;
  return {
    requestId: `req-${crypto.randomUUID()}`,
    conversationId: `conv-${crypto.randomUUID()}`,
    runId: `run-${crypto.randomUUID()}`,
    toolCallId: `tc-${crypto.randomUUID()}`,
    label: 'Boundary Secret',
    reason: 'Required for boundary test',
    delivery: 'tool',
    status: 'pending',
    supportsReference: true,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

function createTempSecretRoot(cleanups: Array<() => Promise<void> | void>): string {
  const dir = mkdtempSync(join(tmpdir(), 'xopc-tier2-secrets-'));
  cleanups.push(() => {
    rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

describe('Tier 2 P0-2: Secret Request Boundaries, Security Edge Cases & Card Contract', () => {
  const cleanups: Array<() => Promise<void> | void> = [];

  afterEach(async () => {
    clearRuntimeSecretsForTests();
    while (cleanups.length > 0) {
      await cleanups.pop()!();
    }
  });

  // ── F4: request_secret Pause/Resume & 24h Staging Boundaries ─────────────

  it('F4.T1: SecretRequests.consume enforces one-use semantics, concurrent double-consume race, and unlink failure guard', async () => {
    const rootDir = createTempSecretRoot(cleanups);
    const store = new SecretRequests({ rootDir });
    const req1 = makePendingView();

    const ans1 = await store.answer({
      request: req1,
      submission: { action: 'save', value: LONG_CANARY },
      canUseReference: false,
      recordAnswer: ({ status }) => ({ ok: true, request: { ...req1, status } }),
    });
    expect(ans1.status).toBe('saved');
    if (ans1.status !== 'saved' || !ans1.ref) throw new Error('Expected saved ref');

    expect(await store.consume({ ref: ans1.ref, conversationId: req1.conversationId })).toBe(LONG_CANARY);

    // Replay on already-consumed ref must fail with ref_unavailable.
    await expect(store.consume({ ref: ans1.ref, conversationId: req1.conversationId })).rejects.toMatchObject({
      code: 'ref_unavailable',
    });

    // Invalid ref format fails with invalid_ref.
    await expect(store.consume({ ref: 'secret-ref:not-hex', conversationId: req1.conversationId })).rejects.toMatchObject({
      code: 'invalid_ref',
    });

    // Concurrent double-consume race: exactly 1 succeeds, 1 rejects with ref_unavailable.
    const req2 = makePendingView();
    const ans2 = await store.answer({
      request: req2,
      submission: { action: 'save', value: SHORT_CANARY },
      canUseReference: false,
      recordAnswer: ({ status }) => ({ ok: true, request: { ...req2, status } }),
    });
    if (ans2.status !== 'saved' || !ans2.ref) throw new Error('Expected saved ref for race');

    const raceResults = await Promise.allSettled([
      store.consume({ ref: ans2.ref, conversationId: req2.conversationId }),
      store.consume({ ref: ans2.ref, conversationId: req2.conversationId }),
    ]);
    const fulfilled = raceResults.filter((r): r is PromiseFulfilledResult<string> => r.status === 'fulfilled');
    const rejected = raceResults.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
    expect(fulfilled).toHaveLength(1);
    expect(fulfilled[0]!.value).toBe(SHORT_CANARY);
    expect(rejected).toHaveLength(1);
    expect((rejected[0]!.reason as SecretRequestError).code).toBe('ref_unavailable');

    // If .bin cannot be removed before returning plaintext, consume throws consume_failed without returning value.
    const failingUnlinkStore = new SecretRequests({
      rootDir,
      unlinkFile: async () => {
        throw Object.assign(new Error('EPERM'), { code: 'EPERM' });
      },
    });
    const req3 = makePendingView();
    const ans3 = await failingUnlinkStore.answer({
      request: req3,
      submission: { action: 'save', value: 'guard-unlink-value' },
      canUseReference: false,
      recordAnswer: ({ status }) => ({ ok: true, request: { ...req3, status } }),
    });
    if (ans3.status !== 'saved' || !ans3.ref) throw new Error('Expected saved ref for unlink guard');
    await expect(
      failingUnlinkStore.consume({ ref: ans3.ref, conversationId: req3.conversationId }),
    ).rejects.toMatchObject({ code: 'consume_failed' });
  });

  it('F4.T2: cross-conversation consume rejects without deleting owner entry, and transcript reset invalidates old requestId', async () => {
    const rootDir = createTempSecretRoot(cleanups);
    const store = new SecretRequests({ rootDir });
    const reqOwner = makePendingView();

    const ans = await store.answer({
      request: reqOwner,
      submission: { action: 'save', value: LONG_CANARY },
      canUseReference: false,
      recordAnswer: ({ status }) => ({ ok: true, request: { ...reqOwner, status } }),
    });
    if (ans.status !== 'saved' || !ans.ref) throw new Error('Expected saved ref');

    // Wrong conversationId must fail with ref_unavailable AND preserve the owner's .bin entry.
    await expect(
      store.consume({ ref: ans.ref, conversationId: `other-${crypto.randomUUID()}` }),
    ).rejects.toMatchObject({ code: 'ref_unavailable' });

    const ownerSecret = await store.consume({ ref: ans.ref, conversationId: reqOwner.conversationId });
    expect(ownerSecret).toBe(LONG_CANARY);

    // Transcript reset boundary in SQLite + Gateway HTTP fast-fail check.
    const harness = await createGatewayHarness();
    cleanups.push(() => harness.close());
    const { conversationId } = await harness.createSeededSession({ name: 'Reset Boundary' });

    const created = createSecretRequest({
      conversationId,
      runId: 'run-pre-reset',
      toolCallId: 'tc-pre-reset',
      label: 'Pre-Reset Key',
      reason: 'Verify reset invalidates old requestId',
      delivery: 'tool',
      supportsReference: false,
    });
    expect(listSecretRequests(conversationId)).toHaveLength(1);

    const resetResult = await harness.sessionIndex.resetSession(conversationId);
    expect(resetResult).not.toBeNull();
    expect(listSecretRequests(conversationId)).toEqual([]);

    const staleResolve = resolveSecretRequest({
      requestId: created.requestId,
      status: 'saved',
      deliveryResult: { ref: ans.ref },
    });
    expect(staleResolve).toEqual({ ok: false, reason: 'not_found' });

    const httpList = await harness.fetchJson<{ readonly requests?: readonly unknown[] }>(
      `/api/sessions/${conversationId}/secret-requests`,
    );
    expect(httpList.status).toBe(200);
    expect(httpList.data.requests).toEqual([]);
  });

  it('F4.T3: 24h TTL boundary (exact 24h valid vs +1ms ref_expired) and sweepExpired removes expired .bin, delivery files, and stale .partial', async () => {
    const rootDir = createTempSecretRoot(cleanups);
    let fakeNow = 1_700_000_000_000;
    const store = new SecretRequests({ rootDir, now: () => fakeNow });

    // Exact boundary: age === SECRET_REF_TTL_MS must still be consumable.
    const boundaryReq = makePendingView();
    const boundaryAns = await store.answer({
      request: boundaryReq,
      submission: { action: 'save', value: 'exact-24h-boundary-secret' },
      canUseReference: false,
      recordAnswer: ({ status }) => ({ ok: true, request: { ...boundaryReq, status } }),
    });
    if (boundaryAns.status !== 'saved' || !boundaryAns.ref) throw new Error('Expected boundary ref');

    fakeNow += SECRET_REF_TTL_MS;
    expect(await store.consume({ ref: boundaryAns.ref, conversationId: boundaryReq.conversationId })).toBe(
      'exact-24h-boundary-secret',
    );

    // Expired boundary: age === SECRET_REF_TTL_MS + 1 must fail with ref_expired and delete .bin.
    const expiredReq = makePendingView();
    const expiredAns = await store.answer({
      request: expiredReq,
      submission: { action: 'save', value: 'expired-24h-plus-1ms' },
      canUseReference: false,
      recordAnswer: ({ status }) => ({ ok: true, request: { ...expiredReq, status } }),
    });
    if (expiredAns.status !== 'saved' || !expiredAns.ref) throw new Error('Expected expired ref');

    fakeNow += SECRET_REF_TTL_MS + 1;
    await expect(
      store.consume({ ref: expiredAns.ref, conversationId: expiredReq.conversationId }),
    ).rejects.toMatchObject({ code: 'ref_expired' });
    expect(existsSync(join(store.storeDir, `${secretStoreName(expiredAns.ref)}.bin`))).toBe(false);

    // Sweep test: expired .bin + corrupt .bin + expired delivery file + stale .partial vs fresh <=24h file.
    const sweepBinReq = makePendingView();
    await store.answer({
      request: sweepBinReq,
      submission: { action: 'save', value: 'sweep-bin-secret' },
      canUseReference: false,
      recordAnswer: ({ status }) => ({ ok: true, request: { ...sweepBinReq, status } }),
    });
    const corruptBinPath = join(store.storeDir, `secret-request-${'f'.repeat(32)}.bin`);
    writeFileSync(corruptBinPath, '{not-json', 'utf8');

    const oldFileReq = makePendingView({ delivery: 'file' });
    const oldFileAns = await store.answer({
      request: oldFileReq,
      submission: { action: 'save', value: 'old-delivery-file' },
      canUseReference: false,
      recordAnswer: ({ status }) => ({ ok: true, request: { ...oldFileReq, status } }),
    });
    const oldDelivered = await store.saveToFile({
      conversationId: oldFileReq.conversationId,
      request: oldFileAns.request,
    });
    if (!('file' in oldDelivered)) throw new Error('Expected single file delivery');
    const oldDate = new Date(fakeNow + SECRET_REF_TTL_MS + 5_000 - (SECRET_REF_TTL_MS + 5_000));
    utimesSync(oldDelivered.file, oldDate, oldDate);

    const stalePartialPath = join(store.filesDir, `${'a'.repeat(32)}.partial`);
    writeFileSync(stalePartialPath, 'stale-partial', 'utf8');
    utimesSync(stalePartialPath, oldDate, oldDate);

    // Advance clock past TTL of sweepBinReq, then create a fresh file at new fakeNow.
    fakeNow += SECRET_REF_TTL_MS + 5_000;
    const freshFileReq = makePendingView({ delivery: 'file' });
    const freshFileAns = await store.answer({
      request: freshFileReq,
      submission: { action: 'save', value: 'fresh-delivery-file' },
      canUseReference: false,
      recordAnswer: ({ status }) => ({ ok: true, request: { ...freshFileReq, status } }),
    });
    const freshDelivered = await store.saveToFile({
      conversationId: freshFileReq.conversationId,
      request: freshFileAns.request,
    });
    if (!('file' in freshDelivered)) throw new Error('Expected fresh single file');
    const freshDate = new Date(fakeNow);
    utimesSync(freshDelivered.file, freshDate, freshDate);

    const swept = await store.sweepExpired();
    expect(swept.removedStoreEntries).toBeGreaterThanOrEqual(2);
    expect(swept.removedFiles).toBeGreaterThanOrEqual(2);
    expect(existsSync(corruptBinPath)).toBe(false);
    expect(existsSync(oldDelivered.file)).toBe(false);
    expect(existsSync(stalePartialPath)).toBe(false);
    expect(existsSync(freshDelivered.file)).toBe(true);
  });

  it('F4.T4: steering-restart / agent_stopped & record_failed roll back staged .bin files and Gateway steering closes cleanly', async () => {
    const rootDir = createTempSecretRoot(cleanups);
    const store = new SecretRequests({ rootDir });

    // Rollback on agent_stopped from recordAnswer.
    const reqStopped = makePendingView();
    const expectedRef = await store.refFor({
      conversationId: reqStopped.conversationId,
      requestId: reqStopped.requestId,
    });
    await expect(
      store.answer({
        request: reqStopped,
        submission: { action: 'save', value: LONG_CANARY },
        canUseReference: false,
        recordAnswer: () => ({ ok: false, reason: 'agent_stopped' }),
      }),
    ).rejects.toMatchObject({ code: 'agent_stopped' });
    expect(existsSync(join(store.storeDir, `${secretStoreName(expectedRef)}.bin`))).toBe(false);

    // Rollback on thrown recordAnswer error -> record_failed.
    const reqErr = makePendingView();
    const expectedErrRef = await store.refFor({
      conversationId: reqErr.conversationId,
      requestId: reqErr.requestId,
    });
    await expect(
      store.answer({
        request: reqErr,
        submission: { action: 'save', value: LONG_CANARY },
        canUseReference: false,
        recordAnswer: () => {
          throw new Error('SQLite busy');
        },
      }),
    ).rejects.toMatchObject({ code: 'record_failed' });
    expect(existsSync(join(store.storeDir, `${secretStoreName(expectedErrRef)}.bin`))).toBe(false);

    // Multi-field partial write failure rolls back already-written first field.
    let writeCount = 0;
    const partialFailStore = new SecretRequests({
      rootDir,
      writeStoreEntryHook: async () => {
        writeCount += 1;
        if (writeCount === 2) {
          throw new SecretRequestError('store_failed', 'Simulated disk full on second field');
        }
      },
    });
    const reqMulti = makePendingView({
      delivery: 'file',
      fields: [
        { id: 'fieldA', label: 'Field A', required: true },
        { id: 'fieldB', label: 'Field B', required: true },
      ],
    });
    const refA = await partialFailStore.refFor({
      conversationId: reqMulti.conversationId,
      requestId: reqMulti.requestId,
      fieldId: 'fieldA',
    });
    await expect(
      partialFailStore.answer({
        request: reqMulti,
        submission: { action: 'save', values: { fieldA: 'valA', fieldB: 'valB' } },
        canUseReference: false,
        recordAnswer: ({ status }) => ({ ok: true, request: { ...reqMulti, status } }),
      }),
    ).rejects.toMatchObject({ code: 'store_failed' });
    expect(existsSync(join(partialFailStore.storeDir, `${secretStoreName(refA)}.bin`))).toBe(false);

    // Concurrent status transition check (loadRequest returns cancelled / saved).
    await expect(
      store.answer({
        request: reqStopped,
        loadRequest: () => ({ ...reqStopped, status: 'cancelled' }),
        submission: { action: 'save', value: 'x' },
        canUseReference: false,
        recordAnswer: ({ status }) => ({ ok: true, request: { ...reqStopped, status } }),
      }),
    ).rejects.toMatchObject({ code: 'agent_stopped' });

    await expect(
      store.answer({
        request: reqStopped,
        loadRequest: () => ({ ...reqStopped, status: 'saved' }),
        submission: { action: 'decline' },
        canUseReference: false,
        recordAnswer: ({ status }) => ({ ok: true, request: { ...reqStopped, status } }),
      }),
    ).rejects.toMatchObject({ code: 'already_answered' });

    // SQLite cancelActiveSecretRequests + subsequent resolveSecretRequest returns agent_stopped.
    const harness = await createGatewayHarness();
    cleanups.push(() => harness.close());
    const { conversationId } = await harness.createSeededSession({ name: 'Steer Cancel' });
    const pendingDbReq = createSecretRequest({
      conversationId,
      runId: 'run-steer-1',
      toolCallId: 'tc-steer-1',
      label: 'Steered Key',
      reason: 'Verify steering cancellation',
      delivery: 'tool',
      supportsReference: false,
    });
    const cancelled = cancelActiveSecretRequests(conversationId, 'run-steer-1');
    expect(cancelled).toHaveLength(1);
    expect(cancelled[0]!.status).toBe('cancelled');
    expect(resolveSecretRequest({ requestId: pendingDbReq.requestId, status: 'declined' })).toEqual({
      ok: false,
      reason: 'agent_stopped',
    });

    // Gateway E2E fast-fail steering cancellation check (asserts suspended before any wait).
    const ctx = await bootEmbeddedSecretHarness(
      createSecretTurnLlmHandler(
        {
          id: 'call_steer_e2e',
          name: 'request_secret',
          arguments: { label: 'Steer Secret', reason: 'Wait for steer', delivery: 'tool' },
        },
        'Steered response.',
      ),
    );
    cleanups.push(ctx.cleanup);
    const { conversationId: e2eConv } = await ctx.harness.createSeededSession({ name: 'E2E Steer' });
    const { ws, priorRunEndedCount } = await startAndWaitForSuspendedTurn(
      ctx,
      e2eConv,
      'Pause for secret then steer',
      cleanups,
    );
    const listRes = await ctx.harness.fetchJson<{ readonly requests: readonly SecretRequestView[] }>(
      `/api/sessions/${e2eConv}/secret-requests`,
    );
    expect(listRes.status).toBe(200);
    const reqId = listRes.data.requests[0]?.requestId;
    expect(reqId).toBeTruthy();

    // Submitting a new user turn while suspended triggers SessionInputCoordinator.cancelActiveSecretRequests.
    const steerStartIdx = ctx.llm.requests.length;
    await startEmbeddedTurn(ctx.harness, e2eConv, 'Steer: cancel secret and continue', 'steer');
    await waitForResumedTurnCompletion(ctx, ws, e2eConv, priorRunEndedCount, steerStartIdx + 1);

    const listAfterSteer = await ctx.harness.fetchJson<{ readonly requests: readonly SecretRequestView[] }>(
      `/api/sessions/${e2eConv}/secret-requests`,
    );
    expect(listAfterSteer.status).toBe(200);
    expect(listAfterSteer.data.requests.find((r) => r.requestId === reqId)?.status).toBe('cancelled');

    const postAfterCancel = await ctx.harness.fetchJson<{ readonly error?: { readonly code?: string } }>(
      `/api/secret-requests/${reqId}/responses`,
      { method: 'POST', body: JSON.stringify({ action: 'save', value: LONG_CANARY }) },
    );
    expect(postAfterCancel.status).toBe(409);
    expect(postAfterCancel.data.error?.code).toBe('agent_stopped');
  });

  it('F4.T5: private file guard (0o700 dir, 0o600 file, pre-existing .partial/symlink replace) & savePasted whitespace preservation', async () => {
    const rootDir = createTempSecretRoot(cleanups);
    const store = new SecretRequests({ rootDir });
    const reqFile = makePendingView({ delivery: 'file' });

    const ans = await store.answer({
      request: reqFile,
      submission: { action: 'save', value: LONG_CANARY },
      canUseReference: false,
      recordAnswer: ({ status }) => ({ ok: true, request: { ...reqFile, status } }),
    });
    if (ans.status !== 'saved' || !ans.ref) throw new Error('Expected saved file ref');

    const targetPath = await store.filePathFor({
      conversationId: reqFile.conversationId,
      requestId: reqFile.requestId,
    });
    mkdirSync(store.filesDir, { recursive: true, mode: 0o700 });
    const decoyTarget = join(rootDir, 'decoy.txt');
    writeFileSync(decoyTarget, 'decoy', 'utf8');
    const partialPath = `${targetPath}.partial`;
    // Pre-existing symlink at .partial path must be unlinked and replaced atomically via wx!
    symlinkSync(decoyTarget, partialPath);

    const delivered = await store.saveToFile({
      conversationId: reqFile.conversationId,
      request: ans.request,
    });
    expect(delivered).toEqual({ file: targetPath });
    expect(readFileSync(targetPath, 'utf8')).toBe(LONG_CANARY);
    expect(readFileSync(decoyTarget, 'utf8')).toBe('decoy');
    expect(statSync(store.filesDir).mode & 0o777).toBe(0o700);
    expect(statSync(targetPath).mode & 0o777).toBe(0o600);
    expect(readdirSync(store.filesDir).some((n) => n.includes('.partial'))).toBe(false);

    // saveToFile rejects non-file, non-saved, or mismatched conversation requests.
    await expect(
      store.saveToFile({
        conversationId: reqFile.conversationId,
        request: { ...ans.request, delivery: 'tool' },
      }),
    ).rejects.toMatchObject({ code: 'not_a_file_request' });

    await expect(
      store.saveToFile({
        conversationId: 'wrong-conv',
        request: ans.request,
      }),
    ).rejects.toMatchObject({ code: 'not_a_file_request' });

    // savePasted preserves leading/trailing whitespace & tabs verbatim and rejects empty string.
    const whitespaceSecret = '  \tpasted-with-spaces \n ';
    const pastedPath = await store.savePasted({
      conversationId: reqFile.conversationId,
      requestNamespace: 'tool',
      requestKey: 'tc-pasted-1',
      value: whitespaceSecret,
    });
    expect(secretFileBasename(await store.refFor({
      conversationId: reqFile.conversationId,
      requestId: 'pasted\u0000tool',
      fieldId: 'tc-pasted-1',
    }))).toBe(pastedPath.split('/').pop());
    expect(readFileSync(pastedPath, 'utf8')).toBe(whitespaceSecret);
    expect(statSync(pastedPath).mode & 0o777).toBe(0o600);

    await expect(
      store.savePasted({
        conversationId: reqFile.conversationId,
        requestNamespace: 'tool',
        requestKey: 'tc-pasted-empty',
        value: '',
      }),
    ).rejects.toMatchObject({ code: 'bad_request' });
  });

  it('F4.T6: createRequestSecretTool validation boundaries & Gateway HTTP 400 malformed submission rejection', async () => {
    const tool = createRequestSecretTool({
      resolveRequestSecret: () => async () => ({ status: 'waiting', requestId: 'req-1' }),
    });

    const expectInvalid = async (params: Record<string, unknown>) => {
      const res = await tool.execute('tc-val', params);
      expect(res.details).toMatchObject({ error: 'invalid_request' });
    };

    await expectInvalid({ label: '   ', reason: 'Need key' });
    await expectInvalid({ label: 'API Key', reason: '   ' });
    await expectInvalid({ label: 'API Key', reason: 'Need key', url: 'javascript:alert(1)' });
    await expectInvalid({ label: 'API Key', reason: 'Need key', url: 'data:text/html,xss' });
    await expectInvalid({ label: 'API Key', reason: 'Need key', url: 'file:///etc/passwd' });
    await expectInvalid({
      label: 'Creds',
      reason: 'Need creds',
      delivery: 'tool',
      fields: [{ id: 'token', label: 'Token' }],
    });
    await expectInvalid({
      label: 'Creds',
      reason: 'Need creds',
      delivery: 'file',
      value: 'pasted',
      fields: [{ id: 'token', label: 'Token' }],
    });
    await expectInvalid({
      label: 'Creds',
      reason: 'Need creds',
      delivery: 'file',
      fields: Array.from({ length: 9 }, (_, i) => ({ id: `field_${i}`, label: `Field ${i}` })),
    });
    await expectInvalid({
      label: 'Creds',
      reason: 'Need creds',
      delivery: 'file',
      fields: [
        { id: 'dupField', label: 'One' },
        { id: 'dupField', label: 'Two' },
      ],
    });
    await expectInvalid({
      label: 'Creds',
      reason: 'Need creds',
      delivery: 'file',
      fields: [{ id: '1bad-id', label: 'Invalid' }],
    });
    await expectInvalid({
      label: 'Pasted',
      reason: 'Need value',
      delivery: 'tool',
      value: 'pasted-secret',
    });
    await expectInvalid({
      label: 'Pasted',
      reason: 'Need value',
      delivery: 'file',
      value: '',
    });

    const unavailableRes = await tool.execute('tc-unavail-pasted', {
      label: 'Pasted',
      reason: 'No savePastedSecret hook',
      delivery: 'file',
      value: 'pasted-secret',
    });
    expect(unavailableRes.details).toMatchObject({ error: 'unavailable' });

    // Gateway HTTP 400 validation on malformed submission payloads + Cache-Control: no-store.
    const harness = await createGatewayHarness();
    cleanups.push(() => harness.close());
    const invalidPayloads: unknown[] = [
      {},
      { action: 'save' },
      { action: 'save', value: '   \t' },
      { action: 'save', value: 'abc', values: { token: 'abc' } },
      { action: 'unknown' },
      { action: 'decline', extra: true },
    ];
    for (const payload of invalidPayloads) {
      const res = await harness.fetchRaw('/api/secret-requests/fake-req/responses', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      expect(res.status).toBe(400);
      expect(res.headers.get('cache-control')).toBe('no-store');
      const body = (await res.json()) as { readonly ok: boolean; readonly error: { readonly code: string } };
      expect(body.ok).toBe(false);
      expect(body.error.code).toBe('bad_request');
    }
  });

  // ── F5: Password Manager Reference & Zero-Leak Isolation ─────────────────

  it('F5.T1: non-admin paired device lacking gateway.admin receives supportsReference=false and 403 forbidden on reference submit', async () => {
    const rootDir = createTempSecretRoot(cleanups);
    let opInvoked = false;
    const resolver = new SecretResolver({
      drivers: [
        new OnePasswordDriver({
          execFileFn: async () => {
            opInvoked = true;
            return { stdout: LONG_CANARY, stderr: '' };
          },
        }),
      ],
    });
    const store = new SecretRequests({ rootDir, resolver });
    const req = makePendingView({ supportsReference: true });

    await expect(
      store.answer({
        request: req,
        submission: {
          action: 'save',
          reference: { provider: 'one_password', reference: OP_REFERENCE },
        },
        canUseReference: false,
        recordAnswer: ({ status }) => ({ ok: true, request: { ...req, status } }),
      }),
    ).rejects.toMatchObject({ code: 'forbidden' });
    expect(opInvoked).toBe(false);

    // Gateway E2E check with a real non-admin paired device token (fast-fail before resume wait).
    const ctx = await bootEmbeddedSecretHarness(
      createSecretTurnLlmHandler(
        {
          id: 'call_non_admin_ref',
          name: 'request_secret',
          arguments: {
            label: 'Vault Secret',
            reason: 'Check paired device scope gate',
            delivery: 'tool',
            supportsReference: true,
          },
        },
        'Done',
      ),
    );
    cleanups.push(ctx.cleanup);

    const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const device = createDevice({
      displayName: 'Non-Admin Phone',
      platform: 'ios',
      publicKeyJwk: publicKey.export({ format: 'jwk' }),
      scopes: ['sessions.read', 'sessions.write'],
    });
    const { accessToken } = issueDeviceTokenPair(device.id);
    const gatewayId = getOrCreateGatewayIdentity().id;

    const { conversationId } = await ctx.harness.createSeededSession({ name: 'Non-Admin Ref Gate' });
    await startAndWaitForSuspendedTurn(ctx, conversationId, 'Ask secret for device', cleanups);

    const listPath = `/api/sessions/${conversationId}/secret-requests`;
    const deviceListRes = await fetch(`${ctx.harness.baseUrl}${listPath}`, {
      headers: signDeviceHeaders({
        privateKey,
        gatewayId,
        accessToken,
        method: 'GET',
        target: listPath,
      }),
    });
    expect(deviceListRes.status).toBe(200);
    const listData = (await deviceListRes.json()) as { readonly requests: readonly SecretRequestView[] };
    expect(listData.requests[0]?.supportsReference).toBe(false);
    const reqId = listData.requests[0]?.requestId;
    expect(reqId).toBeTruthy();

    const submitPath = `/api/secret-requests/${reqId}/responses`;
    const submitBody = JSON.stringify({
      action: 'save',
      reference: { provider: 'one_password', reference: OP_REFERENCE },
    });
    const forbiddenRes = await fetch(`${ctx.harness.baseUrl}${submitPath}`, {
      method: 'POST',
      headers: signDeviceHeaders({
        privateKey,
        gatewayId,
        accessToken,
        method: 'POST',
        target: submitPath,
        body: submitBody,
        extraHeaders: { 'Content-Type': 'application/json' },
      }),
      body: submitBody,
    });
    expect(forbiddenRes.status).toBe(403);
    const forbiddenBody = (await forbiddenRes.json()) as { readonly error?: { readonly code?: string } };
    expect(forbiddenBody.error?.code).toBe('forbidden');
  });

  it('F5.T2: OnePasswordDriver (id=one_password) & SecretResolver reject malformed op://, handle lock/timeout/empty as reference_unreadable, and invalidate on retry', async () => {
    const defaultDriver = new OnePasswordDriver();
    expect(defaultDriver.id).toBe('one_password');

    let mode: 'locked' | 'empty' | 'timeout' | 'unlocked' = 'locked';
    let execCalls = 0;
    const driver = new OnePasswordDriver({
      execFileFn: async () => {
        execCalls += 1;
        if (mode === 'locked') throw new Error('account is not signed in');
        if (mode === 'empty') return { stdout: '   \n', stderr: '' };
        if (mode === 'timeout') {
          const err = Object.assign(new Error('Process timed out'), { code: 'ETIMEDOUT', killed: true });
          throw err;
        }
        return { stdout: LONG_CANARY, stderr: '' };
      },
    });
    const resolver = new SecretResolver({ drivers: [driver] });

    // Malformed op:// and unknown provider must reject without invoking CLI.
    for (const badRef of [
      'op://only-vault',
      'op://vault/item',
      'op://vault/item/field\nrm -rf /',
      'https://1password.com/vault/item',
      `op://vault/item/${'a'.repeat(1025)}`,
    ]) {
      expect(driver.isReference(badRef)).toBe(false);
      await expect(
        resolver.resolveSingle({ provider: 'one_password', reference: badRef }),
      ).rejects.toMatchObject({ code: 'reference_unreadable' });
    }
    await expect(
      resolver.resolveSingle({ provider: 'unknown_vault', reference: OP_REFERENCE }),
    ).rejects.toMatchObject({ code: 'reference_unreadable' });
    expect(execCalls).toBe(0);

    // Locked / empty / timeout -> reference_unreadable, leaving SecretRequests pending so retry works.
    const rootDir = createTempSecretRoot(cleanups);
    const store = new SecretRequests({ rootDir, resolver });
    const req = makePendingView({ supportsReference: true });
    let recordCalls = 0;

    for (const failureMode of ['locked', 'empty', 'timeout'] as const) {
      mode = failureMode;
      await expect(
        store.answer({
          request: req,
          submission: { action: 'save', reference: { provider: 'one_password', reference: OP_REFERENCE } },
          canUseReference: true,
          recordAnswer: ({ status }) => {
            recordCalls += 1;
            return { ok: true, request: { ...req, status } };
          },
        }),
      ).rejects.toMatchObject({ code: 'reference_unreadable' });
    }
    expect(recordCalls).toBe(0);

    // Retry after unlock invalidates failed cache entry and resolves cleanly.
    mode = 'unlocked';
    const okAns = await store.answer({
      request: req,
      submission: { action: 'save', reference: { provider: 'one_password', reference: OP_REFERENCE } },
      canUseReference: true,
      recordAnswer: ({ status }) => {
        recordCalls += 1;
        return { ok: true, request: { ...req, status } };
      },
    });
    expect(okAns.status).toBe('saved');
    expect(recordCalls).toBe(1);
    if (okAns.status !== 'saved' || !okAns.ref) throw new Error('Expected saved ref after retry');
    expect(await store.consume({ ref: okAns.ref, conversationId: req.conversationId })).toBe(LONG_CANARY);

    // Gateway E2E check using provider: 'one_password' (fast-fail on suspended + list status).
    const ctx = await bootEmbeddedSecretHarness(
      createSecretTurnLlmHandler(
        {
          id: 'call_op_unknown',
          name: 'request_secret',
          arguments: {
            label: '1Password Ref',
            reason: 'Check one_password driver error status',
            delivery: 'tool',
            supportsReference: true,
          },
        },
        'Done',
      ),
    );
    cleanups.push(ctx.cleanup);
    const { conversationId } = await ctx.harness.createSeededSession({ name: 'OP Ref Boundary' });
    await startAndWaitForSuspendedTurn(ctx, conversationId, 'Test one_password error', cleanups);

    const listRes = await ctx.harness.fetchJson<{ readonly requests: readonly SecretRequestView[] }>(
      `/api/sessions/${conversationId}/secret-requests`,
    );
    expect(listRes.status).toBe(200);
    const reqId = listRes.data.requests[0]?.requestId;
    expect(reqId).toBeTruthy();

    const invalidRefRes = await ctx.harness.fetchJson<{ readonly error?: { readonly code?: string } }>(
      `/api/secret-requests/${reqId}/responses`,
      {
        method: 'POST',
        body: JSON.stringify({
          action: 'save',
          reference: { provider: 'one_password', reference: 'op://malformed' },
        }),
      },
    );
    expect(invalidRefRes.status).toBe(422);
    expect(invalidRefRes.data.error?.code).toBe('reference_unreadable');
  });

  it('F5.T3: multi-field request rejects reference & single value with fields_mismatch, and skips omitted optional fields', async () => {
    const rootDir = createTempSecretRoot(cleanups);
    const store = new SecretRequests({ rootDir });

    const multiReq = makePendingView({
      delivery: 'file',
      supportsReference: false,
      fields: [
        { id: 'username', label: 'Username', required: true },
        { id: 'token', label: 'Token', required: true },
        { id: 'namespace', label: 'Namespace', required: false },
      ],
    });

    const expectMismatch = async (submission: Parameters<SecretRequests['answer']>[0]['submission']) => {
      await expect(
        store.answer({
          request: multiReq,
          submission,
          canUseReference: true,
          recordAnswer: ({ status }) => ({ ok: true, request: { ...multiReq, status } }),
        }),
      ).rejects.toMatchObject({ code: 'fields_mismatch' });
    };

    await expectMismatch({
      action: 'save',
      reference: { provider: 'one_password', reference: OP_REFERENCE },
    });
    await expectMismatch({ action: 'save', value: 'single-val-rejected' });
    await expectMismatch({ action: 'save', values: { username: 'alice' } });
    await expectMismatch({
      action: 'save',
      values: { username: 'alice', token: LONG_CANARY, unexpected: 'bad' },
    });

    // Single-field request rejects multi-field values map with fields_mismatch.
    const singleReq = makePendingView({ delivery: 'tool' });
    await expect(
      store.answer({
        request: singleReq,
        submission: { action: 'save', values: { token: LONG_CANARY } },
        canUseReference: false,
        recordAnswer: ({ status }) => ({ ok: true, request: { ...singleReq, status } }),
      }),
    ).rejects.toMatchObject({ code: 'fields_mismatch' });

    // Omitting optional field (required: false) succeeds and writes only submitted files.
    const saved = await store.answer({
      request: multiReq,
      submission: { action: 'save', values: { username: 'alice', token: LONG_CANARY } },
      canUseReference: false,
      recordAnswer: ({ status }) => ({ ok: true, request: { ...multiReq, status } }),
    });
    expect(saved.status).toBe('saved');
    const delivered = await store.saveToFile({
      conversationId: multiReq.conversationId,
      request: saved.request,
    });
    expect('files' in delivered).toBe(true);
    if ('files' in delivered) {
      expect(Object.keys(delivered.files).sort()).toEqual(['token', 'username']);
      expect(readFileSync(delivered.files.username!, 'utf8')).toBe('alice');
      expect(readFileSync(delivered.files.token!, 'utf8')).toBe(LONG_CANARY);
      expect(delivered.files.namespace).toBeUndefined();
    }
  });

  it('F5.T4: zero-leak across SQLite, history, WS, Pino debug logs, and synthetic LLM for short <18-char canary & declined turns', async () => {
    const shortFourChar = 'z9!k';
    const saveTurnHandler = createSecretTurnLlmHandler(
      {
        id: 'call_short_canary',
        name: 'request_secret',
        arguments: {
          label: 'Short PIN & Token',
          reason: 'Check short canary and vault isolation',
          delivery: 'tool',
        },
      },
      'Short canary flow completed.',
    );
    const declineTurnHandler = createSecretTurnLlmHandler(
      {
        id: 'call_declined_turn',
        name: 'request_secret',
        arguments: {
          label: 'Optional Declined Secret',
          reason: 'Check declined turn zero-leak isolation',
          delivery: 'tool',
        },
      },
      'Declined flow completed without secret.',
    );
    const ctx = await bootEmbeddedSecretHarness((req, index) => {
      const isDeclineTurn = JSON.stringify(req.body.messages).includes('Run turn and decline secret');
      return (isDeclineTurn ? declineTurnHandler : saveTurnHandler)(req, index);
    });
    cleanups.push(ctx.cleanup);

    const logCapture = ctx.harness.captureLogs('debug');
    const { conversationId } = await ctx.harness.createSeededSession({ name: 'Short Canary Isolation' });
    const { ws, priorRunEndedCount } = await startAndWaitForSuspendedTurn(
      ctx,
      conversationId,
      'Submit short canary',
      cleanups,
    );

    const listRes = await ctx.harness.fetchJson<{ readonly requests: readonly SecretRequestView[] }>(
      `/api/sessions/${conversationId}/secret-requests`,
    );
    expect(listRes.status).toBe(200);
    const reqId = listRes.data.requests[0]?.requestId;
    expect(reqId).toBeTruthy();

    const saveResumeMinRequests = ctx.llm.requests.length + 1;
    const saveRes = await ctx.harness.fetchJson(`/api/secret-requests/${reqId}/responses`, {
      method: 'POST',
      body: JSON.stringify({ action: 'save', value: shortFourChar }),
    });
    expect([200, 202]).toContain(saveRes.status);

    await waitForResumedTurnCompletion(ctx, ws, conversationId, priorRunEndedCount, saveResumeMinRequests);

    // Second suspended turn exercising { action: 'decline' } and verifying zero-leak across all surfaces.
    const declineStartIdx = ctx.llm.requests.length;
    const { conversationId: declineConvId } = await ctx.harness.createSeededSession({ name: 'Declined Turn Isolation' });
    const { ws: declineWs, priorRunEndedCount: declinePriorRunEndedCount } = await startAndWaitForSuspendedTurn(
      ctx,
      declineConvId,
      'Run turn and decline secret',
      cleanups,
    );

    const declineListRes = await ctx.harness.fetchJson<{ readonly requests: readonly SecretRequestView[] }>(
      `/api/sessions/${declineConvId}/secret-requests`,
    );
    expect(declineListRes.status).toBe(200);
    const declineReqId = declineListRes.data.requests[0]?.requestId;
    expect(declineReqId).toBeTruthy();

    const declineResumeMinRequests = ctx.llm.requests.length + 1;
    const declineRes = await ctx.harness.fetchJson<{
      readonly ok: boolean;
      readonly request: SecretRequestView;
    }>(`/api/secret-requests/${declineReqId}/responses`, {
      method: 'POST',
      body: JSON.stringify({ action: 'decline' }),
    });
    expect([200, 202]).toContain(declineRes.status);
    expect(declineRes.data.ok).toBe(true);
    expect(declineRes.data.request.status).toBe('declined');

    await waitForResumedTurnCompletion(
      ctx,
      declineWs,
      declineConvId,
      declinePriorRunEndedCount,
      declineResumeMinRequests,
    );

    const msgsRes = await ctx.harness.fetchJson(`/api/sessions/${conversationId}/messages`);
    const histRes = await ctx.harness.fetchJson(`/api/sessions/${conversationId}/history`);
    const declineMsgsRes = await ctx.harness.fetchJson(`/api/sessions/${declineConvId}/messages`);
    const declineHistRes = await ctx.harness.fetchJson(`/api/sessions/${declineConvId}/history`);
    const entries = logCapture.stop();

    for (const table of ['transcript_entries', 'session_clarification_waits', 'session_inputs', 'session_secret_requests']) {
      const rows = ctx.harness.db.prepare(`SELECT * FROM ${table}`).all();
      assertZeroCanaryLeak(`sqlite:${table}`, rows, [shortFourChar, SHORT_CANARY, OP_REFERENCE]);
    }
    const declinedDbRows = ctx.harness.db
      .prepare('SELECT * FROM session_secret_requests WHERE conversation_id = ?')
      .all(declineConvId) as ReadonlyArray<{ readonly status?: string }>;
    expect(declinedDbRows).toHaveLength(1);
    expect(declinedDbRows[0]?.status).toBe('declined');

    const declineTranscriptRows = ctx.harness.db
      .prepare(
        `SELECT te.* FROM transcript_entries te
         JOIN transcripts t ON te.transcript_id = t.transcript_id
         WHERE t.conversation_id = ?`,
      )
      .all(declineConvId);
    assertZeroCanaryLeak('sqlite:decline:transcript_entries', declineTranscriptRows, [
      shortFourChar,
      'secret_resume',
      'secret_request_required',
      'secret-ref:',
      'secretValue',
      'rawReference',
    ]);

    assertZeroCanaryLeak('http:/messages', msgsRes.data, [shortFourChar]);
    assertZeroCanaryLeak('http:/history', histRes.data, [shortFourChar]);
    assertZeroCanaryLeak('http:decline:/messages', declineMsgsRes.data, [
      shortFourChar,
      'secret_resume',
      'secret_request_required',
      'secret-ref:',
    ]);
    assertZeroCanaryLeak('http:decline:/history', declineHistRes.data, [
      shortFourChar,
      'secret_resume',
      'secret_request_required',
      'secret-ref:',
    ]);

    assertZeroCanaryLeak('ws.frames', ws.frames(), [shortFourChar]);
    assertZeroCanaryLeak('ws:decline.frames', declineWs.frames(), [shortFourChar, 'secret-ref:']);
    for (const frame of [...ws.frames(), ...declineWs.frames()]) {
      if (frame.kind === 'realtime.event' && frame.payload.event === 'secret_request') {
        expect(validateSecretRequestView(frame.payload.data).ok).toBe(true);
      }
    }

    const saveLlmRequests = ctx.llm.requests.slice(0, declineStartIdx);
    const declineLlmRequests = ctx.llm.requests.slice(declineStartIdx);
    expect(saveLlmRequests.length).toBeGreaterThanOrEqual(2);
    expect(declineLlmRequests.length).toBeGreaterThanOrEqual(2);
    assertZeroCanaryLeak('llm.requests', ctx.llm.requests, [shortFourChar]);
    assertZeroCanaryLeak('llm:save.requests', saveLlmRequests, [shortFourChar]);
    assertZeroCanaryLeak('llm:decline.requests', declineLlmRequests, [shortFourChar, 'secret-ref:']);
    assertZeroCanaryLeak('pino.logs', entries, [shortFourChar, SHORT_CANARY]);
  });

  it('F5.T5: redactSensitiveOutput, redactSensitiveInfo, unregisterRuntimeSecret, DELEGATE_BLOCKED_TOOLS, and client-history exclusion', () => {
    // MIN_RUNTIME_SECRET_LENGTH = 4: 3-char ignored, >=4-char registered.
    registerRuntimeSecret('abc');
    expect(redactSensitiveOutput('value=abc')).toBe('value=abc');

    registerRuntimeSecret(SHORT_CANARY);
    registerRuntimeSecret(LONG_CANARY);

    // redactSensitiveOutput scrubs registered secrets, op:// refs, and sk-... patterns with [REDACTED] (no prefix/suffix).
    const out = redactSensitiveOutput(
      `short=${SHORT_CANARY} long=${LONG_CANARY} ref=${OP_REFERENCE} raw=sk-unregistered1234567890`,
    );
    expect(out).not.toContain(SHORT_CANARY);
    expect(out).not.toContain(LONG_CANARY);
    expect(out).not.toContain('sk-tie');
    expect(out).not.toContain('op://');
    expect(out).not.toContain('sk-unregistered');
    expect(out).toContain('[REDACTED]');

    // redactSecret masks <18 chars as '***' and >=18 chars as 'prefix…suffix'.
    expect(redactSecret(SHORT_CANARY)).toBe('***');
    expect(redactSecret('sk-1234567890abcdef99')).toBe('sk-123…ef99');
    const redactedLog = redactLogRecord({
      msg: `leaked ${SHORT_CANARY} and token=sk-unregistered1234567890`,
      secret: 'tiny-val',
    });
    expect(JSON.stringify(redactedLog)).not.toContain(SHORT_CANARY);
    expect(JSON.stringify(redactedLog)).not.toContain('tiny-val');
    expect(redactedLog.secret).toBe('***');

    // unregisterRuntimeSecret removes scrubbing for that secret.
    unregisterRuntimeSecret(SHORT_CANARY);
    expect(redactSensitiveInfo(`after=${SHORT_CANARY}`)).toBe(`after=${SHORT_CANARY}`);

    // Delegation policy blocks request_secret in sub-agents.
    expect(DELEGATE_BLOCKED_TOOLS.has('request_secret')).toBe(true);

    // client-history.ts excludes secret_resume & secret_request_required custom rows/states.
    const history = transcriptRowsToClientHistory([
      { role: 'user', content: 'Deploy app', timestamp: 1000 },
      {
        role: 'custom',
        customType: 'secret_resume',
        content: 'Resume with secret-ref:0123456789abcdef0123456789abcdef',
        display: true,
        timestamp: 1001,
      },
      {
        type: 'custom',
        customType: 'secret_request_required',
        data: { requestId: 'r1' },
        timestamp: 1002,
      },
      { role: 'assistant', content: [{ type: 'text', text: 'Deployed' }], timestamp: 1003 },
    ] as Parameters<typeof transcriptRowsToClientHistory>[0]);

    expect(history).toHaveLength(2);
    expect(JSON.stringify(history)).not.toContain('secret_resume');
    expect(JSON.stringify(history)).not.toContain('secret_request_required');
  });

  // ── F6: Unified Multi-Client Secret Request Card UI & Contract Boundaries ─

  interface WebSecretRequestCardModule {
    readonly SecretRequestCard?: React.ComponentType<Record<string, unknown>>;
    readonly default?: React.ComponentType<Record<string, unknown>>;
  }

  async function loadWebSecretCardComponent(): Promise<React.ComponentType<Record<string, unknown>>> {
    const modPath = join(repoRoot, 'web/src/features/chat/secrets/secret-request-card.tsx');
    const mod = (await import(/* @vite-ignore */ modPath)) as WebSecretRequestCardModule;
    const Component = mod.SecretRequestCard ?? mod.default;
    if (!Component) {
      throw new Error('Expected SecretRequestCard export from web/src/features/chat/secrets/secret-request-card.tsx');
    }
    return Component;
  }

  it('F6.T1: Web SecretRequestCard blocks empty/whitespace submit, enforces required multi-field validation, and shows role=alert on error', async () => {
    const jsdom = setupJsdomGlobals();
    cleanups.push(() => jsdom.cleanup());
    const SecretRequestCard = await loadWebSecretCardComponent();
    const submitted: unknown[] = [];

    const mountedSingle = await mountWithRenderProbe(
      React.createElement(SecretRequestCard, {
        request: SECRET_REQUEST_PARITY_FIXTURES[0]!,
        onSubmit: async (body: unknown) => {
          submitted.push(body);
          return { ok: true as const };
        },
      }),
    );
    cleanups.push(() => mountedSingle.unmount());

    const singleInput = mountedSingle.container.querySelector('input:not([hidden])') as HTMLInputElement | null;
    expect(singleInput).not.toBeNull();
    await mountedSingle.act(() => {
      setControlledInputValue(singleInput!, '   \t  ');
    });
    const saveSingleBtn = Array.from(mountedSingle.container.querySelectorAll('button')).find((b) =>
      /save/i.test(b.textContent ?? ''),
    );
    expect(saveSingleBtn).toBeDefined();
    await mountedSingle.act(() => {
      saveSingleBtn!.click();
    });
    expect(submitted).toHaveLength(0);

    // Multi-field with required + optional fields.
    const multiWithOptional: SecretRequestView = {
      ...SECRET_REQUEST_PARITY_FIXTURES[1]!,
      fields: [
        { id: 'username', label: 'Username', required: true },
        { id: 'token', label: 'Token', required: true },
        { id: 'namespace', label: 'Namespace', required: false },
      ],
    };
    const mountedMulti = await mountWithRenderProbe(
      React.createElement(SecretRequestCard, {
        request: multiWithOptional,
        submitError: 'Submission failed: retry safely',
        onSubmit: async (body: unknown) => {
          submitted.push(body);
          return { ok: true as const };
        },
      }),
    );
    cleanups.push(() => mountedMulti.unmount());

    expect(mountedMulti.container.querySelector('[role="alert"]')?.textContent).toContain('Submission failed');

    const inputs = Array.from(mountedMulti.container.querySelectorAll('input:not([hidden])')) as HTMLInputElement[];
    expect(inputs.length).toBeGreaterThanOrEqual(3);
    // Leave required token empty -> submit must stay blocked.
    await mountedMulti.act(() => {
      setControlledInputValue(inputs[0]!, 'deploy-bot');
    });
    const saveMultiBtn = Array.from(mountedMulti.container.querySelectorAll('button')).find((b) =>
      /save/i.test(b.textContent ?? ''),
    );
    await mountedMulti.act(() => {
      saveMultiBtn!.click();
    });
    expect(submitted).toHaveLength(0);

    // Fill required token while keeping optional namespace empty -> submits cleanly without namespace.
    await mountedMulti.act(() => {
      setControlledInputValue(inputs[1]!, LONG_CANARY);
    });
    await mountedMulti.act(() => {
      saveMultiBtn!.click();
    });
    expect(submitted).toEqual([{ action: 'save', values: { username: 'deploy-bot', token: LONG_CANARY } }]);
  });

  it('F6.T2: Web SecretRequestCard hides reference toggle when multi-field or supportsReference=false and strips unsafe URLs', async () => {
    const jsdom = setupJsdomGlobals();
    cleanups.push(() => jsdom.cleanup());
    const SecretRequestCard = await loadWebSecretCardComponent();

    for (const unsafeUrl of ['javascript:alert(1)', 'data:text/html,<script>', 'file:///etc/passwd']) {
      const mounted = await mountWithRenderProbe(
        React.createElement(SecretRequestCard, {
          request: {
            ...SECRET_REQUEST_PARITY_FIXTURES[0]!,
            url: unsafeUrl,
            supportsReference: false,
          },
          onSubmit: async () => ({ ok: true as const }),
        }),
      );
      cleanups.push(() => mounted.unmount());

      expect(mounted.container.querySelectorAll('a')).toHaveLength(0);
      expect(mounted.container.querySelector('button[aria-label^="Secret source"]')).toBeNull();
      const refToggle = Array.from(mounted.container.querySelectorAll('button')).find((b) =>
        /reference|1password|password manager/i.test(b.textContent ?? ''),
      );
      expect(refToggle).toBeUndefined();
    }

    // Even if supportsReference were passed true alongside multi-field, UI hides reference mode.
    const mountedMulti = await mountWithRenderProbe(
      React.createElement(SecretRequestCard, {
        request: {
          ...SECRET_REQUEST_PARITY_FIXTURES[1]!,
          supportsReference: true,
        },
        onSubmit: async () => ({ ok: true as const }),
      }),
    );
    cleanups.push(() => mountedMulti.unmount());
    expect(mountedMulti.container.querySelector('button[aria-label^="Secret source"]')).toBeNull();
    const multiRefToggle = Array.from(mountedMulti.container.querySelectorAll('button')).find((b) =>
      /reference|1password|password manager/i.test(b.textContent ?? ''),
    );
    expect(multiRefToggle).toBeUndefined();
  });

  it('F6.T3: Web SecretRequestCard non-pending states (saved, declined, cancelled) render compact view with no secret inputs', async () => {
    const jsdom = setupJsdomGlobals();
    cleanups.push(() => jsdom.cleanup());
    const SecretRequestCard = await loadWebSecretCardComponent();

    for (const status of ['saved', 'declined', 'cancelled'] as const) {
      const mounted = await mountWithRenderProbe(
        React.createElement(SecretRequestCard, {
          request: { ...SECRET_REQUEST_PARITY_FIXTURES[0]!, status },
          onSubmit: async () => ({ ok: true as const }),
        }),
      );
      cleanups.push(() => mounted.unmount());

      expect(mounted.container.querySelectorAll('input')).toHaveLength(0);
      const actionBtns = Array.from(mounted.container.querySelectorAll('button')).filter((b) =>
        /save|decline/i.test(b.textContent ?? ''),
      );
      expect(actionBtns).toHaveLength(0);
    }
  });

  it('F6.T4: 4-client negative contract validation rejects secret leak keys/op:// and verifies four-client parity files', () => {
    const base = SECRET_REQUEST_PARITY_FIXTURES[0]!;

    for (const leakKey of ['value', 'values', 'secret', 'secrets', 'secretValue', 'reference', 'rawReference']) {
      const bad = validateSecretRequestView({ ...base, [leakKey]: 'leaked' });
      expect(bad.ok).toBe(false);
    }

    const opLeak = validateSecretRequestView({ ...base, reason: `Read ${OP_REFERENCE}` });
    expect(opLeak.ok).toBe(false);

    const emptyFields = validateSecretRequestView({ ...base, fields: [] });
    expect(emptyFields.ok).toBe(true); // validateSecretRequestView checks element shapes; contract schema enforces min(1).
    expect(secretRequestViewSchema.safeParse({ ...base, fields: [] }).success).toBe(false);

    const badDelivery = validateSecretRequestView({ ...base, delivery: 'email' });
    expect(badDelivery.ok).toBe(false);

    const badStatus = validateSecretRequestView({ ...base, status: 'unknown' });
    expect(badStatus.ok).toBe(false);

    expect(() =>
      assertZeroCanaryLeak('nested-surface', { outer: [{ inner: LONG_CANARY }] }, [LONG_CANARY]),
    ).toThrow(/Canary secret leaked/);

    const parity = inspectFourClientParity(repoRoot);
    for (const report of parity.secretCard) {
      expect(
        report.exists,
        `Missing SecretRequestCard files for ${report.client}: ${report.missingPaths.join(', ')}`,
      ).toBe(true);
    }
  });

  it('F6.T5: secretSubmissionPayloadSchema superRefine & secretRequestPageUrl reject ambiguous, oversized, and unsafe inputs', () => {
    expect(secretSubmissionPayloadSchema.safeParse({ action: 'save' }).success).toBe(false);
    expect(
      secretSubmissionPayloadSchema.safeParse({ action: 'save', value: 'a', values: { k: 'a' } }).success,
    ).toBe(false);
    expect(
      secretSubmissionPayloadSchema.safeParse({
        action: 'save',
        value: 'a',
        reference: { provider: 'one_password', reference: OP_REFERENCE },
      }).success,
    ).toBe(false);
    expect(secretSubmissionPayloadSchema.safeParse({ action: 'save', value: '   \n\t  ' }).success).toBe(false);
    expect(secretSubmissionPayloadSchema.safeParse({ action: 'save', value: 'x'.repeat(32_769) }).success).toBe(false);
    expect(secretSubmissionPayloadSchema.safeParse({ action: 'save', value: 'x'.repeat(32_768) }).success).toBe(true);
    expect(
      secretSubmissionPayloadSchema.safeParse({
        action: 'save',
        reference: { provider: 'one_password', reference: 'op://v/i/f\ninject' },
      }).success,
    ).toBe(false);
    expect(secretSubmissionPayloadSchema.safeParse({ action: 'decline', extra: 1 }).success).toBe(false);
    expect(secretSubmissionPayloadSchema.safeParse({ action: 'decline' }).success).toBe(true);

    expect(secretRequestPageUrl('https://platform.openai.com/api-keys')?.protocol).toBe('https:');
    expect(secretRequestPageUrl('http://localhost:8080/keys')?.host).toBe('localhost:8080');
    expect(secretRequestPageUrl('javascript:alert(1)')).toBeUndefined();
    expect(secretRequestPageUrl('data:text/html,hi')).toBeUndefined();
    expect(secretRequestPageUrl('file:///etc/passwd')).toBeUndefined();
    expect(secretRequestPageUrl('https://')).toBeUndefined();
    expect(secretRequestPageUrl(12345)).toBeUndefined();
  });
});
