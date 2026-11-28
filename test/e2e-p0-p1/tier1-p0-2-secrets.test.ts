import crypto from 'node:crypto';
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import React from 'react';
import { afterEach, describe, expect, it } from 'vitest';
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

const LONG_CANARY = 'sk-canary-24char-secret-xyzw';
const SHORT_CANARY = 's3cr3t88';
const OP_REFERENCE = 'op://e2e-vault/service-item/api-token';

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
      delivery: 'next',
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
    15_000,
  );
  const runEndStatus = runEnd.data?.payload?.status ?? runEnd.data?.status;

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

function getChatLlmRequests(llm: SyntheticLlmServer): readonly SyntheticLlmRequest[] {
  return llm.requests.filter((r) => !JSON.stringify(r.body.messages).includes('You label chat sessions'));
}

async function waitForResumedTurnCompletion(
  ctx: EmbeddedSecretHarness,
  ws: TestWsClient,
  conversationId: string,
  priorRunEndedCount: number,
  minLlmRequests = 2,
): Promise<void> {
  await waitUntil(
    () => getChatLlmRequests(ctx.llm).length >= minLlmRequests && countAgentRunEnded(ws, conversationId) > priorRunEndedCount,
    15_000,
    `resumed turn completion (chat llm.requests >= ${minLlmRequests} and agent.run.ended)`,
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

function extractStateDirFilePath(value: unknown, stateDir: string): string | null {
  const escapedDir = stateDir.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pathRegex = new RegExp(`${escapedDir}[/\\\\]secrets[/\\\\]files[/\\\\][0-9a-f]{32}`);

  const walk = (node: unknown): string | null => {
    if (typeof node === 'string') {
      const trimmed = node.trim();
      if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
        try {
          const parsed = JSON.parse(trimmed) as unknown;
          const nested = walk(parsed);
          if (nested) return nested;
        } catch {
          // Fall through to direct string match.
        }
      }
      const match = node.match(pathRegex);
      return match ? match[0] : null;
    }
    if (Array.isArray(node)) {
      for (const item of node) {
        const found = walk(item);
        if (found) return found;
      }
      return null;
    }
    if (node && typeof node === 'object') {
      for (const val of Object.values(node as Record<string, unknown>)) {
        const found = walk(val);
        if (found) return found;
      }
    }
    return null;
  };

  return walk(value);
}

describe('Tier 1 P0-2: request_secret Protocol, Zero-Leak Isolation & Multi-Client Card UI', () => {
  const cleanups: Array<() => Promise<void> | void> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()!();
    }
  });

  // ── F4: request_secret Pause/Resume & 24h Private Staging ────────────────

  it('F4.1: request_secret suspends the run, emits secret_request over WS, and lists pending via HTTP', async () => {
    const ctx = await bootEmbeddedSecretHarness(
      createSecretTurnLlmHandler(
        {
          id: 'call_secret_1',
          name: 'request_secret',
          arguments: {
            label: 'Deploy Token',
            reason: 'Need a deploy token to authenticate.',
            delivery: 'tool',
            placeholder: 'sk-...',
          },
        },
        'Deploy completed using provided secret ref.',
      ),
    );
    cleanups.push(ctx.cleanup);

    const { conversationId } = await ctx.harness.createSeededSession({ name: 'Secret Pause Test' });
    const ws = await connectRawWs(ctx.harness.baseUrl, ctx.harness.token, {
      subscriptions: [{ topic: `session:${conversationId}`, afterSeq: 0 }],
    });
    cleanups.push(async () => {
      await ws.close().catch(() => {});
    });

    const { runId } = await startEmbeddedTurn(ctx.harness, conversationId, 'Deploy with token');
    ws.subscribe([{ topic: `run:${runId}`, afterSeq: 0 }]);

    const runEnd = await ws.waitForEvent<{ readonly status?: string }>(
      (msg) =>
        msg.kind === 'realtime.event'
        && msg.payload.topic === `run:${runId}`
        && msg.payload.event === 'run_end',
      15_000,
    );
    expect((runEnd.data as { readonly payload?: { readonly status?: string } } | undefined)?.payload?.status ?? (runEnd.data as { readonly status?: string } | undefined)?.status).toBe('suspended');

    const secretEvent = ws
      .frames()
      .find((f) => f.kind === 'realtime.event' && f.payload.event === 'secret_request');
    expect(secretEvent).toBeDefined();

    const listRes = await ctx.harness.fetchJson<{ readonly requests?: readonly unknown[] }>(
      `/api/sessions/${conversationId}/secret-requests`,
    );
    expect(listRes.status).toBe(200);
    expect(listRes.data.requests).toHaveLength(1);
    const validated = validateSecretRequestView(listRes.data.requests?.[0]);
    expect(validated.ok).toBe(true);
    if (validated.ok) {
      expect(validated.value.status).toBe('pending');
      expect(validated.value.delivery).toBe('tool');
    }
  });

  it('F4.2: direct save resumes run with one-use secret-ref:<32hex> without plaintext in tool/LLM payload', async () => {
    const ctx = await bootEmbeddedSecretHarness(
      createSecretTurnLlmHandler(
        {
          id: 'call_secret_2',
          name: 'request_secret',
          arguments: {
            label: 'API Key',
            reason: 'Authenticate API request',
            delivery: 'tool',
          },
        },
        'Resumed and authenticated safely.',
      ),
    );
    cleanups.push(ctx.cleanup);

    const { conversationId } = await ctx.harness.createSeededSession();
    const { ws, priorRunEndedCount } = await startAndWaitForSuspendedTurn(
      ctx,
      conversationId,
      'Call protected API',
      cleanups,
    );

    const listRes = await ctx.harness.fetchJson<{ readonly requests: readonly SecretRequestView[] }>(
      `/api/sessions/${conversationId}/secret-requests`,
    );
    expect(listRes.status).toBe(200);
    const reqId = listRes.data.requests[0]?.requestId;
    expect(reqId).toBeTruthy();

    const resumeMinRequests = getChatLlmRequests(ctx.llm).length + 1;
    const saveRes = await ctx.harness.fetchJson<{
      readonly ok: boolean;
      readonly request: SecretRequestView;
    }>(`/api/secret-requests/${reqId}/responses`, {
      method: 'POST',
      body: JSON.stringify({ action: 'save', value: LONG_CANARY }),
    });
    expect([200, 202]).toContain(saveRes.status);
    expect(saveRes.data.ok).toBe(true);
    expect(saveRes.data.request.status).toBe('saved');

    await waitForResumedTurnCompletion(ctx, ws, conversationId, priorRunEndedCount, resumeMinRequests);

    const chatRequests = getChatLlmRequests(ctx.llm);
    expect(chatRequests.length).toBeGreaterThanOrEqual(resumeMinRequests);
    const secondPrompt = JSON.stringify(chatRequests.at(-1)?.body.messages ?? []);
    expect(secondPrompt).toMatch(/secret-ref:[0-9a-f]{32}/);
    expect(secondPrompt).not.toContain(LONG_CANARY);
  });

  it('F4.3: rejects duplicate submission / replay of an already-saved secret request', async () => {
    const ctx = await bootEmbeddedSecretHarness(
      createSecretTurnLlmHandler(
        {
          id: 'call_secret_3',
          name: 'request_secret',
          arguments: { label: 'Token', reason: 'One-use check', delivery: 'tool' },
        },
        'Done',
      ),
    );
    cleanups.push(ctx.cleanup);

    const { conversationId } = await ctx.harness.createSeededSession();
    const { ws, priorRunEndedCount } = await startAndWaitForSuspendedTurn(
      ctx,
      conversationId,
      'Use token once',
      cleanups,
    );

    const listRes = await ctx.harness.fetchJson<{ readonly requests: readonly SecretRequestView[] }>(
      `/api/sessions/${conversationId}/secret-requests`,
    );
    expect(listRes.status).toBe(200);
    const reqId = listRes.data.requests[0]?.requestId;
    expect(reqId).toBeTruthy();

    const resumeMinRequests = getChatLlmRequests(ctx.llm).length + 1;
    const first = await ctx.harness.fetchJson<{ readonly ok: boolean }>(
      `/api/secret-requests/${reqId}/responses`,
      { method: 'POST', body: JSON.stringify({ action: 'save', value: LONG_CANARY }) },
    );
    expect([200, 202]).toContain(first.status);

    const replay = await ctx.harness.fetchRaw(`/api/secret-requests/${reqId}/responses`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'save', value: 'replay-attempt' }),
    });
    expect(replay.status).toBeGreaterThanOrEqual(400);

    await waitForResumedTurnCompletion(ctx, ws, conversationId, priorRunEndedCount, resumeMinRequests);
  });

  it('F4.4: file delivery creates a 0o700 dir and 0o600 atomic file with exact contents and no .partial', async () => {
    const ctx = await bootEmbeddedSecretHarness(
      createSecretTurnLlmHandler(
        {
          id: 'call_secret_file',
          name: 'request_secret',
          arguments: {
            label: 'NPM Token File',
            reason: 'Write temporary token file for build script.',
            delivery: 'file',
          },
        },
        'Received file path.',
      ),
    );
    cleanups.push(ctx.cleanup);

    const { conversationId } = await ctx.harness.createSeededSession();
    const { ws, priorRunEndedCount } = await startAndWaitForSuspendedTurn(
      ctx,
      conversationId,
      'Prepare secret file',
      cleanups,
    );

    const listRes = await ctx.harness.fetchJson<{ readonly requests: readonly SecretRequestView[] }>(
      `/api/sessions/${conversationId}/secret-requests`,
    );
    expect(listRes.status).toBe(200);
    const reqId = listRes.data.requests[0]?.requestId;
    expect(reqId).toBeTruthy();

    const resumeMinRequests = getChatLlmRequests(ctx.llm).length + 1;
    const saveRes = await ctx.harness.fetchJson<{ readonly ok: boolean }>(
      `/api/secret-requests/${reqId}/responses`,
      { method: 'POST', body: JSON.stringify({ action: 'save', value: LONG_CANARY }) },
    );
    expect([200, 202]).toContain(saveRes.status);

    await waitForResumedTurnCompletion(ctx, ws, conversationId, priorRunEndedCount, resumeMinRequests);

    const secretFilePath = extractStateDirFilePath(getChatLlmRequests(ctx.llm).at(-1)?.body.messages ?? [], ctx.harness.stateDir);
    expect(secretFilePath).not.toBeNull();
    const resolvedSecretFilePath = secretFilePath!;
    const dirStat = statSync(dirname(resolvedSecretFilePath));
    const fileStat = statSync(resolvedSecretFilePath);
    expect(dirStat.mode & 0o777).toBe(0o700);
    expect(fileStat.mode & 0o777).toBe(0o600);
    expect(readFileSync(resolvedSecretFilePath, 'utf8')).toBe(LONG_CANARY);
    const siblings = readdirSync(dirname(resolvedSecretFilePath));
    expect(siblings.some((name) => name.includes('.partial'))).toBe(false);
  });

  it('F4.5: decline action marks request declined and resumes run cleanly', async () => {
    const ctx = await bootEmbeddedSecretHarness(
      createSecretTurnLlmHandler(
        {
          id: 'call_secret_decline',
          name: 'request_secret',
          arguments: { label: 'Optional Key', reason: 'Optional auth', delivery: 'tool' },
        },
        'Proceeding without optional key.',
      ),
    );
    cleanups.push(ctx.cleanup);

    const { conversationId } = await ctx.harness.createSeededSession();
    const { ws, priorRunEndedCount } = await startAndWaitForSuspendedTurn(
      ctx,
      conversationId,
      'Run optional step',
      cleanups,
    );

    const listRes = await ctx.harness.fetchJson<{ readonly requests: readonly SecretRequestView[] }>(
      `/api/sessions/${conversationId}/secret-requests`,
    );
    expect(listRes.status).toBe(200);
    const reqId = listRes.data.requests[0]?.requestId;
    expect(reqId).toBeTruthy();

    const resumeMinRequests = getChatLlmRequests(ctx.llm).length + 1;
    const declineRes = await ctx.harness.fetchJson<{
      readonly ok: boolean;
      readonly request: SecretRequestView;
    }>(`/api/secret-requests/${reqId}/responses`, {
      method: 'POST',
      body: JSON.stringify({ action: 'decline' }),
    });
    expect([200, 202]).toContain(declineRes.status);
    expect(declineRes.data.request.status).toBe('declined');

    await waitForResumedTurnCompletion(ctx, ws, conversationId, priorRunEndedCount, resumeMinRequests);
  });

  it('F4.6: cancels pending requests on post-suspension steering and rejects late submit with 409', async () => {
    const ctx = await bootEmbeddedSecretHarness(
      createSecretTurnLlmHandler(
        {
          id: 'call_secret_abort',
          name: 'request_secret',
          arguments: { label: 'Abort Key', reason: 'Wait for abort', delivery: 'tool' },
        },
        'Aborted cleanly.',
      ),
    );
    cleanups.push(ctx.cleanup);

    const { conversationId } = await ctx.harness.createSeededSession();
    const unauthGet = await fetch(`${ctx.harness.baseUrl}/api/sessions/${conversationId}/secret-requests`);
    expect(unauthGet.status).toBe(401);

    const unauthPost = await fetch(`${ctx.harness.baseUrl}/api/secret-requests/fake-id/responses`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'decline' }),
    });
    expect(unauthPost.status).toBe(401);

    const { ws, priorRunEndedCount } = await startAndWaitForSuspendedTurn(
      ctx,
      conversationId,
      'Wait and abort',
      cleanups,
    );
    const listBefore = await ctx.harness.fetchJson<{ readonly requests: readonly SecretRequestView[] }>(
      `/api/sessions/${conversationId}/secret-requests`,
    );
    expect(listBefore.status).toBe(200);
    const pendingReqId = listBefore.data.requests.find((r) => r.status === 'pending')?.requestId;
    expect(pendingReqId).toBeTruthy();

    // Submitting a steering/follow-up input while suspended supersedes & cancels pending secret requests.
    const steerMinRequests = getChatLlmRequests(ctx.llm).length + 1;
    const cfgRes = await ctx.harness.fetchJson<{
      readonly ok: boolean;
      readonly payload: { readonly transcriptId: string; readonly configVersion: number };
    }>(`/api/sessions/${conversationId}/agent-config`);
    expect(cfgRes.status).toBe(200);
    const steerRes = await ctx.harness.fetchRaw(`/api/sessions/${conversationId}/inputs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        kind: 'append',
        clientMessageId: `steer-${crypto.randomUUID()}`,
        expectedTranscriptId: cfgRes.data.payload.transcriptId,
        configVersion: cfgRes.data.payload.configVersion,
        delivery: 'steer',
        input: { content: 'Cancel secret request and proceed without it' },
        origin: { type: 'system', source: 'cli' },
      }),
    });
    expect(steerRes.status).toBe(202);
    await waitForResumedTurnCompletion(ctx, ws, conversationId, priorRunEndedCount, steerMinRequests);

    const listAfter = await ctx.harness.fetchJson<{ readonly requests: readonly SecretRequestView[] }>(
      `/api/sessions/${conversationId}/secret-requests`,
    );
    expect(listAfter.status).toBe(200);
    expect(listAfter.data.requests.every((r) => r.status === 'cancelled')).toBe(true);

    const lateSubmit = await ctx.harness.fetchJson<{ readonly error?: { readonly code?: string } }>(
      `/api/secret-requests/${pendingReqId}/responses`,
      { method: 'POST', body: JSON.stringify({ action: 'save', value: LONG_CANARY }) },
    );
    expect(lateSubmit.status).toBe(409);
    expect(lateSubmit.data.error?.code).toBe('agent_stopped');
  });

  // ── F5: Password Manager Reference & Zero-Leak Isolation ─────────────────

  it('F5.1: zero-leak across SQLite tables for both >=18 char and <18 char canaries', async () => {
    const ctx = await bootEmbeddedSecretHarness(
      createSecretTurnLlmHandler(
        {
          id: 'call_leak_db',
          name: 'request_secret',
          arguments: {
            label: 'Multi-Secret Check',
            reason: 'Check SQLite isolation',
            delivery: 'file',
            fields: [
              { id: 'longKey', label: 'Long Key', required: true },
              { id: 'shortPin', label: 'Short PIN', required: true },
            ],
          },
        },
        'Completed without storing secrets.',
      ),
    );
    cleanups.push(ctx.cleanup);

    const { conversationId } = await ctx.harness.createSeededSession();
    const { ws, priorRunEndedCount } = await startAndWaitForSuspendedTurn(
      ctx,
      conversationId,
      'Submit dual canary secrets',
      cleanups,
    );

    const listRes = await ctx.harness.fetchJson<{ readonly requests: readonly SecretRequestView[] }>(
      `/api/sessions/${conversationId}/secret-requests`,
    );
    expect(listRes.status).toBe(200);
    const reqId = listRes.data.requests[0]?.requestId;
    expect(reqId).toBeTruthy();

    const resumeMinRequests = getChatLlmRequests(ctx.llm).length + 1;
    await ctx.harness.fetchJson(`/api/secret-requests/${reqId}/responses`, {
      method: 'POST',
      body: JSON.stringify({
        action: 'save',
        values: { longKey: LONG_CANARY, shortPin: SHORT_CANARY },
      }),
    });

    await waitForResumedTurnCompletion(ctx, ws, conversationId, priorRunEndedCount, resumeMinRequests);

    for (const table of ['transcript_entries', 'session_clarification_waits', 'session_inputs', 'session_secret_requests']) {
      const exists = ctx.harness.db
        .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name=?")
        .get(table);
      expect(exists, `Expected SQLite table ${table} to exist`).toBeDefined();
      const rows = ctx.harness.db.prepare(`SELECT * FROM ${table}`).all();
      assertZeroCanaryLeak(`sqlite:${table}`, rows, [LONG_CANARY, SHORT_CANARY]);
    }
  });

  it('F5.2: zero-leak in synthetic LLM outbound prompt payloads', async () => {
    const ctx = await bootEmbeddedSecretHarness(
      createSecretTurnLlmHandler(
        {
          id: 'call_leak_llm',
          name: 'request_secret',
          arguments: { label: 'LLM Isolation', reason: 'Verify prompt isolation', delivery: 'tool' },
        },
        'All good.',
      ),
    );
    cleanups.push(ctx.cleanup);

    const { conversationId } = await ctx.harness.createSeededSession();
    const { ws, priorRunEndedCount } = await startAndWaitForSuspendedTurn(
      ctx,
      conversationId,
      'Check LLM prompts',
      cleanups,
    );

    const listRes = await ctx.harness.fetchJson<{ readonly requests: readonly SecretRequestView[] }>(
      `/api/sessions/${conversationId}/secret-requests`,
    );
    expect(listRes.status).toBe(200);
    const reqId = listRes.data.requests[0]?.requestId;
    expect(reqId).toBeTruthy();

    const resumeMinRequests = getChatLlmRequests(ctx.llm).length + 1;
    await ctx.harness.fetchJson(`/api/secret-requests/${reqId}/responses`, {
      method: 'POST',
      body: JSON.stringify({ action: 'save', value: LONG_CANARY }),
    });

    await waitForResumedTurnCompletion(ctx, ws, conversationId, priorRunEndedCount, resumeMinRequests);

    expect(getChatLlmRequests(ctx.llm).length).toBeGreaterThanOrEqual(resumeMinRequests);
    assertZeroCanaryLeak('llm.requests', ctx.llm.requests, [LONG_CANARY, SHORT_CANARY, OP_REFERENCE]);
  });

  it('F5.3: zero-leak in HTTP history/messages/secret-requests and WS frames', async () => {
    const ctx = await bootEmbeddedSecretHarness(
      createSecretTurnLlmHandler(
        {
          id: 'call_leak_http_ws',
          name: 'request_secret',
          arguments: { label: 'HTTP/WS Isolation', reason: 'Verify wire isolation', delivery: 'tool' },
        },
        'Verified wire isolation.',
      ),
    );
    cleanups.push(ctx.cleanup);

    const { conversationId } = await ctx.harness.createSeededSession();
    const { ws, priorRunEndedCount } = await startAndWaitForSuspendedTurn(
      ctx,
      conversationId,
      'Check HTTP and WS',
      cleanups,
    );

    const listRes = await ctx.harness.fetchJson<{ readonly requests: readonly SecretRequestView[] }>(
      `/api/sessions/${conversationId}/secret-requests`,
    );
    expect(listRes.status).toBe(200);
    const reqId = listRes.data.requests[0]?.requestId;
    expect(reqId).toBeTruthy();

    const resumeMinRequests = getChatLlmRequests(ctx.llm).length + 1;
    const postRes = await ctx.harness.fetchJson(`/api/secret-requests/${reqId}/responses`, {
      method: 'POST',
      body: JSON.stringify({ action: 'save', value: LONG_CANARY }),
    });

    await waitForResumedTurnCompletion(ctx, ws, conversationId, priorRunEndedCount, resumeMinRequests);

    const msgsRes = await ctx.harness.fetchJson(`/api/sessions/${conversationId}/messages`);
    const histRes = await ctx.harness.fetchJson(`/api/sessions/${conversationId}/history`);

    assertZeroCanaryLeak('http:/secret-requests', listRes.data, [LONG_CANARY]);
    assertZeroCanaryLeak('http:/responses', postRes.data, [LONG_CANARY]);
    assertZeroCanaryLeak('http:/messages', msgsRes.data, [LONG_CANARY]);
    assertZeroCanaryLeak('http:/history', histRes.data, [LONG_CANARY]);
    assertZeroCanaryLeak('ws.frames', ws.frames(), [LONG_CANARY]);
  });

  it('F5.4: zero-leak in Pino log entries captured at debug level', async () => {
    const ctx = await bootEmbeddedSecretHarness(
      createSecretTurnLlmHandler(
        {
          id: 'call_leak_logs',
          name: 'request_secret',
          arguments: { label: 'Log Isolation', reason: 'Verify log redaction', delivery: 'tool' },
        },
        'Logs clean.',
      ),
    );
    cleanups.push(ctx.cleanup);

    const logCapture = ctx.harness.captureLogs('debug');
    const { conversationId } = await ctx.harness.createSeededSession();
    const { ws, priorRunEndedCount } = await startAndWaitForSuspendedTurn(
      ctx,
      conversationId,
      'Check Pino log stream',
      cleanups,
    );

    const listRes = await ctx.harness.fetchJson<{ readonly requests: readonly SecretRequestView[] }>(
      `/api/sessions/${conversationId}/secret-requests`,
    );
    expect(listRes.status).toBe(200);
    const reqId = listRes.data.requests[0]?.requestId;
    expect(reqId).toBeTruthy();

    const resumeMinRequests = getChatLlmRequests(ctx.llm).length + 1;
    await ctx.harness.fetchJson(`/api/secret-requests/${reqId}/responses`, {
      method: 'POST',
      body: JSON.stringify({ action: 'save', value: SHORT_CANARY }),
    });

    await waitForResumedTurnCompletion(ctx, ws, conversationId, priorRunEndedCount, resumeMinRequests);

    const entries = logCapture.stop();
    assertZeroCanaryLeak('pino.logs', entries, [LONG_CANARY, SHORT_CANARY, OP_REFERENCE]);
  });

  it('F5.5: resolves op:// password manager reference once and keeps pending on reference_unreadable', async () => {
    const binDir = mkdtempSync(join(tmpdir(), 'xopc-op-mock-'));
    const opPath = join(binDir, 'op');
    const flagPath = join(binDir, 'fail.flag');
    writeFileSync(
      opPath,
      [
        '#!/usr/bin/env sh',
        `if [ -f "${flagPath}" ]; then echo "vault locked" >&2; exit 1; fi`,
        `printf "%s" "${LONG_CANARY}"`,
        '',
      ].join('\n'),
      'utf8',
    );
    chmodSync(opPath, 0o755);

    const prevPath = process.env.PATH ?? '';
    process.env.PATH = `${binDir}:${prevPath}`;
    cleanups.push(() => {
      process.env.PATH = prevPath;
      rmSync(binDir, { recursive: true, force: true });
    });

    const ctx = await bootEmbeddedSecretHarness(
      createSecretTurnLlmHandler(
        {
          id: 'call_op_ref',
          name: 'request_secret',
          arguments: {
            label: '1Password Reference',
            reason: 'Read secret from vault once',
            delivery: 'tool',
            supportsReference: true,
          },
        },
        'Resolved 1Password reference.',
      ),
    );
    cleanups.push(ctx.cleanup);

    const { conversationId } = await ctx.harness.createSeededSession();
    const { ws, priorRunEndedCount } = await startAndWaitForSuspendedTurn(
      ctx,
      conversationId,
      'Use 1Password reference',
      cleanups,
    );

    const listRes = await ctx.harness.fetchJson<{ readonly requests: readonly SecretRequestView[] }>(
      `/api/sessions/${conversationId}/secret-requests`,
    );
    expect(listRes.status).toBe(200);
    const reqId = listRes.data.requests[0]?.requestId;
    expect(reqId).toBeTruthy();

    // Force unreadable reference failure first -> card must stay pending.
    writeFileSync(flagPath, '1', 'utf8');
    const failedRes = await ctx.harness.fetchJson<{ readonly error?: { readonly code?: string } }>(
      `/api/secret-requests/${reqId}/responses`,
      {
        method: 'POST',
        body: JSON.stringify({
          action: 'save',
          reference: { provider: 'one_password', reference: OP_REFERENCE },
        }),
      },
    );
    expect(failedRes.data.error?.code).toBe('reference_unreadable');

    const stillPending = await ctx.harness.fetchJson<{ readonly requests: readonly SecretRequestView[] }>(
      `/api/sessions/${conversationId}/secret-requests`,
    );
    expect(stillPending.data.requests[0]?.status).toBe('pending');

    // Clear failure flag and resolve cleanly.
    rmSync(flagPath, { force: true });
    const resumeMinRequests = getChatLlmRequests(ctx.llm).length + 1;
    const okRes = await ctx.harness.fetchJson<{ readonly ok: boolean; readonly request: SecretRequestView }>(
      `/api/secret-requests/${reqId}/responses`,
      {
        method: 'POST',
        body: JSON.stringify({
          action: 'save',
          reference: { provider: 'one_password', reference: OP_REFERENCE },
        }),
      },
    );
    expect([200, 202]).toContain(okRes.status);
    expect(okRes.data.request.status).toBe('saved');

    await waitForResumedTurnCompletion(ctx, ws, conversationId, priorRunEndedCount, resumeMinRequests);

    expect(getChatLlmRequests(ctx.llm).length).toBeGreaterThanOrEqual(resumeMinRequests);
    assertZeroCanaryLeak('op.llm.requests', ctx.llm.requests, [LONG_CANARY, OP_REFERENCE]);
  });

  // ── F6: Unified Multi-Client Secret Request Card UI ──────────────────────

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

  it('F6.1: Web SecretRequestCard renders masked input, toggles reveal, submits save, and clears input', async () => {
    const jsdom = setupJsdomGlobals();
    cleanups.push(() => jsdom.cleanup());
    const SecretRequestCard = await loadWebSecretCardComponent();
    const submitted: unknown[] = [];
    const fixture = SECRET_REQUEST_PARITY_FIXTURES[0]!;

    const mounted = await mountWithRenderProbe(
      React.createElement(SecretRequestCard, {
        request: fixture,
        onSubmit: async (body: unknown) => {
          submitted.push(body);
          return { ok: true as const };
        },
      }),
    );
    cleanups.push(() => mounted.unmount());

    const input = mounted.container.querySelector('input[type="password"]') as HTMLInputElement | null;
    expect(input).not.toBeNull();

    const revealBtn = Array.from(mounted.container.querySelectorAll('button')).find((b) =>
      /show|reveal|显示/i.test(
        `${b.textContent ?? ''} ${b.getAttribute('aria-label') ?? ''} ${b.getAttribute('title') ?? ''}`,
      ),
    );
    expect(revealBtn).toBeDefined();
    await mounted.act(() => {
      revealBtn!.click();
    });
    expect(mounted.container.querySelector('input[type="text"]')).not.toBeNull();

    await mounted.act(() => {
      revealBtn!.click();
    });
    const maskedAgain = mounted.container.querySelector('input[type="password"]') as HTMLInputElement | null;
    expect(maskedAgain).not.toBeNull();

    await mounted.act(() => {
      setControlledInputValue(maskedAgain!, LONG_CANARY);
    });

    const saveBtn = Array.from(mounted.container.querySelectorAll('button')).find((b) =>
      /save/i.test(b.textContent ?? ''),
    );
    expect(saveBtn).toBeDefined();
    await mounted.act(() => {
      saveBtn!.click();
    });

    expect(submitted).toEqual([{ action: 'save', value: LONG_CANARY }]);
    expect(mounted.container.textContent).not.toContain(LONG_CANARY);
    expect(
      Array.from(mounted.container.querySelectorAll<HTMLInputElement>('input:not([hidden])')).every((inp) => inp.value === ''),
    ).toBe(true);
  });

  it('F6.2: Web SecretRequestCard handles multi-field secret inputs and clears values on submit', async () => {
    const jsdom = setupJsdomGlobals();
    cleanups.push(() => jsdom.cleanup());
    const SecretRequestCard = await loadWebSecretCardComponent();
    const submitted: unknown[] = [];
    const fixture = SECRET_REQUEST_PARITY_FIXTURES[1]!;

    const mounted = await mountWithRenderProbe(
      React.createElement(SecretRequestCard, {
        request: fixture,
        onSubmit: async (body: unknown) => {
          submitted.push(body);
          return { ok: true as const };
        },
      }),
    );
    cleanups.push(() => mounted.unmount());

    const inputs = Array.from(mounted.container.querySelectorAll('input:not([hidden])')) as HTMLInputElement[];
    expect(inputs.length).toBeGreaterThanOrEqual(2);

    await mounted.act(() => {
      setControlledInputValue(inputs[0]!, 'deploy-user');
      setControlledInputValue(inputs[1]!, LONG_CANARY);
    });

    const saveBtn = Array.from(mounted.container.querySelectorAll('button')).find((b) =>
      /save/i.test(b.textContent ?? ''),
    );
    expect(saveBtn).toBeDefined();
    await mounted.act(() => {
      saveBtn!.click();
    });

    expect(submitted).toEqual([
      { action: 'save', values: { username: 'deploy-user', token: LONG_CANARY } },
    ]);
    expect(mounted.container.textContent).not.toContain(LONG_CANARY);
    expect(
      Array.from(mounted.container.querySelectorAll<HTMLInputElement>('input:not([hidden])')).every((inp) => inp.value === ''),
    ).toBe(true);
  });

  it('F6.3: Web SecretRequestCard toggles password manager reference mode only when supportsReference=true', async () => {
    const jsdom = setupJsdomGlobals();
    cleanups.push(() => jsdom.cleanup());
    const SecretRequestCard = await loadWebSecretCardComponent();
    const submitted: unknown[] = [];

    const mountedAllowed = await mountWithRenderProbe(
      React.createElement(SecretRequestCard, {
        request: { ...SECRET_REQUEST_PARITY_FIXTURES[0]!, supportsReference: true },
        onSubmit: async (body: unknown) => {
          submitted.push(body);
          return { ok: true as const };
        },
      }),
    );
    cleanups.push(() => mountedAllowed.unmount());

    const sourceTrigger = mountedAllowed.container.querySelector(
      'button[aria-label^="Secret source"]',
    ) as HTMLButtonElement | null;
    expect(sourceTrigger).not.toBeNull();
    await mountedAllowed.act(async () => {
      sourceTrigger!.click();
    });
    const refOption = Array.from(document.querySelectorAll('button')).find((b) =>
      /1password/i.test(b.textContent ?? ''),
    );
    expect(refOption).toBeDefined();
    await mountedAllowed.act(async () => {
      refOption!.click();
    });

    const refInput = mountedAllowed.container.querySelector('input:not([hidden])') as HTMLInputElement | null;
    expect(refInput).not.toBeNull();
    await mountedAllowed.act(() => {
      setControlledInputValue(refInput!, OP_REFERENCE);
    });

    const saveBtn = Array.from(mountedAllowed.container.querySelectorAll('button')).find((b) =>
      /save/i.test(b.textContent ?? ''),
    );
    await mountedAllowed.act(() => {
      saveBtn!.click();
    });
    expect(submitted).toHaveLength(1);
    expect(JSON.stringify(submitted[0])).toContain(OP_REFERENCE);
    expect(mountedAllowed.container.textContent).not.toContain(OP_REFERENCE);
    expect(
      Array.from(mountedAllowed.container.querySelectorAll<HTMLInputElement>('input:not([hidden])')).every((inp) => inp.value === ''),
    ).toBe(true);

    const mountedDisallowed = await mountWithRenderProbe(
      React.createElement(SecretRequestCard, {
        request: { ...SECRET_REQUEST_PARITY_FIXTURES[1]!, supportsReference: false },
        onSubmit: async () => ({ ok: true as const }),
      }),
    );
    cleanups.push(() => mountedDisallowed.unmount());
    expect(mountedDisallowed.container.querySelector('button[aria-label^="Secret source"]')).toBeNull();
    const hiddenRefToggle = Array.from(mountedDisallowed.container.querySelectorAll('button')).find((b) =>
      /reference|1password|password manager/i.test(b.textContent ?? ''),
    );
    expect(hiddenRefToggle).toBeUndefined();
  });

  it('F6.4: Web SecretRequestCard displays 24h file notice, safe external link, decline flow, and reference_unreadable alert', async () => {
    const jsdom = setupJsdomGlobals();
    cleanups.push(() => jsdom.cleanup());
    const SecretRequestCard = await loadWebSecretCardComponent();
    const submitted: unknown[] = [];

    const mounted = await mountWithRenderProbe(
      React.createElement(SecretRequestCard, {
        request: { ...SECRET_REQUEST_PARITY_FIXTURES[0]!, delivery: 'file' },
        submitError: 'reference_unreadable: Vault is locked',
        onSubmit: async (body: unknown) => {
          submitted.push(body);
          return { ok: true as const };
        },
      }),
    );
    cleanups.push(() => mounted.unmount());

    expect(mounted.container.textContent).toMatch(/24[\s-]*hour/i);
    const link = mounted.container.querySelector('a[href^="https://"]') as HTMLAnchorElement | null;
    expect(link).not.toBeNull();
    expect(link?.getAttribute('target')).toBe('_blank');
    expect(link?.getAttribute('rel')).toContain('noopener');
    expect(mounted.container.querySelector('[role="alert"]')?.textContent).toContain('Vault is locked');

    const declineBtn = Array.from(mounted.container.querySelectorAll('button')).find((b) =>
      /decline/i.test(b.textContent ?? ''),
    );
    expect(declineBtn).toBeDefined();
    await mounted.act(() => {
      declineBtn!.click();
    });
    expect(submitted).toEqual([{ action: 'decline' }]);
  });

  it('F6.5: validates SecretRequestView contract fixtures and four-client SecretRequestCard parity', () => {
    for (const fixture of SECRET_REQUEST_PARITY_FIXTURES) {
      const checked = validateSecretRequestView(fixture);
      expect(checked.ok, JSON.stringify(checked)).toBe(true);
    }

    const parity = inspectFourClientParity(repoRoot);
    for (const clientReport of parity.secretCard) {
      expect(
        clientReport.exists,
        `Missing SecretRequestCard files for ${clientReport.client}: ${clientReport.missingPaths.join(', ')}`,
      ).toBe(true);
    }
  });
});
