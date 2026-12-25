import crypto from 'node:crypto';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { CapabilityDescriptor } from '@xopcai/gateway-contract';
import type ReactType from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SubscriptionState, TransportState } from '../../packages/realtime-client/src/index.ts';
import type { ProcessDirectStreamEvent } from '../../src/agent/service/process-direct-streaming.ts';
import { CapabilityDispatcher } from '../../src/capabilities/runtime/dispatcher.ts';
import { createCapabilityMcpServer } from '../../src/mcp/capability-server.ts';
import { mcpSessionTools, registerSessionTools } from '../../src/mcp/session-tools.ts';
import { buildPortableSessionHandoff } from '../../src/session/handoff-context.ts';
import { loadCompactionSourceSnapshot } from '../../src/storage/sqlite/transcript-repository.ts';
import type { Message as WebMessage } from '../../web/src/features/chat/messages/messages.types.ts';
import {
  SECRET_REQUEST_PARITY_FIXTURES,
  assertZeroCanaryLeak,
  inspectFourClientParity,
  validateSecretRequestView,
  type SecretRequestView,
} from './helpers/client-parity.ts';
import { createFaultWsProxy } from './helpers/fault-ws-proxy.ts';
import { createGatewayHarness, type GatewayHarness } from './helpers/gateway-harness.ts';
import {
  installRenderProbe,
  mountWithRenderProbe,
  setControlledInputValue,
  setupJsdomGlobals,
} from './helpers/render-probe.ts';
import { startSyntheticLlmServer, type SyntheticLlmServer } from './helpers/synthetic-llm.ts';
import { measureHttpGet, openMeasuredWsClient } from './helpers/transfer-probe.ts';
import { connectRawWs, createRealtimeClientAdapter, type TestWsClient } from './helpers/ws-client.ts';

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(__dirname, '../..');

const LONG_CANARY = 'sk-tier3-canary-24char-secret';
const SHORT_CANARY = 't3p1n9';
const OP_REFERENCE = 'op://e2e-tier3/deploy-vault/api-token';

interface EmbeddedSecretHarness {
  readonly harness: GatewayHarness;
  readonly llm: SyntheticLlmServer;
  readonly cleanup: () => Promise<void>;
}

function buildExecUpdateEvent(toolCallId: string, delta: string): ProcessDirectStreamEvent {
  return {
    type: 'tool_execution_update',
    toolCallId,
    toolName: 'exec_command',
    args: { cmd: 'cat build.log' },
    partialResult: {
      content: [{ type: 'text', text: delta }],
      details: {
        kind: 'command_output_delta',
        stream: 'stdout',
        delta,
      },
    },
  } as unknown as ProcessDirectStreamEvent;
}

function buildExecEndEvent(toolCallId: string, finalOutput: string): ProcessDirectStreamEvent {
  return {
    type: 'tool_execution_end',
    toolCallId,
    toolName: 'exec_command',
    isError: false,
    result: {
      content: [{ type: 'text', text: finalOutput }],
      details: {
        command: 'cat build.log',
        exitCode: 0,
        aggregatedOutput: finalOutput,
        truncated: false,
      },
    },
  } as unknown as ProcessDirectStreamEvent;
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

async function actWaitUntil(
  ReactMod: typeof import('react'),
  predicate: () => boolean | Promise<boolean>,
  timeoutMs = 5_000,
  label = 'React DOM condition',
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const done = predicate();
    if (done instanceof Promise ? await done : done) return;
    await ReactMod.act(async () => {
      await new Promise<void>((resolveWait) => setTimeout(resolveWait, 25));
    });
  }
  throw new Error(`Timed out after ${timeoutMs}ms waiting for ${label}`);
}

async function bootEmbeddedSecretHarness(
  llmHandler: Parameters<typeof startSyntheticLlmServer>[0],
  extraOpts: Omit<Parameters<typeof createGatewayHarness>[0], 'mode' | 'defaultModel' | 'modelsJson'> = {},
): Promise<EmbeddedSecretHarness> {
  const llm = await startSyntheticLlmServer(llmHandler);
  const harness = await createGatewayHarness({
    ...extraOpts,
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
    readonly payload: { readonly transcriptId: string; readonly configVersion: number };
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
    subscriptions: [{ topic: 'gateway' }, { topic: `session:${conversationId}`, afterSeq: 0 }],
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
  expectedLlmCalls = 3,
): Promise<void> {
  await waitUntil(
    () => ctx.llm.requests.length >= expectedLlmCalls && countAgentRunEnded(ws, conversationId) > priorRunEndedCount,
    15_000,
    `resumed turn completion (llm.requests >= ${expectedLlmCalls} and agent.run.ended)`,
  );
}

interface WebSecretRequestCardModule {
  readonly SecretRequestCard?: ReactType.ComponentType<Record<string, unknown>>;
  readonly default?: ReactType.ComponentType<Record<string, unknown>>;
}

async function loadWebSecretCardComponent(): Promise<ReactType.ComponentType<Record<string, unknown>>> {
  const modPath = join(repoRoot, 'web/src/features/chat/secrets/secret-request-card.tsx');
  const mod = (await import(/* @vite-ignore */ modPath)) as WebSecretRequestCardModule;
  const Component = mod.SecretRequestCard ?? mod.default;
  if (!Component) {
    throw new Error('Expected SecretRequestCard export from web/src/features/chat/secrets/secret-request-card.tsx');
  }
  return Component;
}

function makeMcpBridgeClient(
  dispatcher: CapabilityDispatcher,
  conversationId: string,
): {
  readonly getJson: <T>(path: string, signal?: AbortSignal) => Promise<T>;
  readonly postJson: <T>(path: string, body: unknown, signal?: AbortSignal) => Promise<T>;
} {
  const context = {
    principalId: 'mcp:e2e-tier3-bridge',
    surface: 'mcp' as const,
    scopes: ['workspace.read' as const],
    conversationId,
    authorize: () => true,
  };

  return {
    async getJson<T>(): Promise<T> {
      const capabilities: CapabilityDescriptor[] = dispatcher.list(context);
      return { capabilities } as T;
    },
    async postJson<T>(_path: string, rawBody: unknown): Promise<T> {
      const body = rawBody as {
        readonly capability: string;
        readonly majorVersion: number;
        readonly descriptorDigest: string;
        readonly input?: unknown;
        readonly idempotencyKey?: string;
      };
      const data = await dispatcher.call(body.capability, body.input ?? {}, context, {
        majorVersion: body.majorVersion,
        descriptorDigest: body.descriptorDigest,
        idempotencyKey: body.idempotencyKey,
      });
      return { data } as T;
    },
  };
}

describe('Tier 3: Pairwise Cross-Feature Integration (F1–F9)', () => {
  const cleanups: Array<() => Promise<void> | void> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()!();
    }
  });

  // ── T3.1: F1 + F2 ────────────────────────────────────────────────────────
  it('T3.1 (F1 + F2): live tool-output bypass stream + stripped GET /messages + lazy GET /tool-calls/:toolCallId', async () => {
    const harness = await createGatewayHarness();
    cleanups.push(() => harness.close());

    const { conversationId } = await harness.createSeededSession({ name: 'T3.1 Bypass + Lazy' });
    const runId = `run-t3-1-${crypto.randomUUID()}`;
    const toolCallId = `tc-t3-1-${crypto.randomUUID()}`;
    const runTopic = `run:${runId}`;
    const outputTopic = `tool-output:${runId}:${toolCallId}`;

    const ws = await connectRawWs(harness.baseUrl, harness.token, {
      subscriptions: [{ topic: runTopic }],
    });
    cleanups.push(async () => {
      await ws.close().catch(() => {});
    });
    await ws.waitForEvent((msg) => msg.kind === 'realtime.subscribed' && msg.payload.topic === runTopic);

    let releaseChunks!: () => void;
    const gate = new Promise<void>((r) => {
      releaseChunks = r;
    });
    let releaseEnd!: () => void;
    const endGate = new Promise<void>((r) => {
      releaseEnd = r;
    });
    const finalOutput = `T31-HEADER\n${'L'.repeat(64 * 1024)}\nT31-FOOTER`;

    const turnPromise = harness.runScriptedTurn({
      conversationId,
      runId,
      content: 'run build and save transcript',
      handler: async function* () {
        yield {
          type: 'tool_execution_start',
          toolCallId,
          toolName: 'exec_command',
          args: { cmd: 'pnpm build' },
        } as unknown as ProcessDirectStreamEvent;
        await gate;
        for (let i = 0; i < 40; i += 1) {
          yield buildExecUpdateEvent(toolCallId, `T31-CHUNK-${i}\n`);
        }
        await endGate;
        yield buildExecEndEvent(toolCallId, finalOutput);
      },
    });

    await ws.waitForEvent(
      (msg) => msg.kind === 'realtime.event' && msg.payload.topic === runTopic && msg.payload.event === 'tool_start',
    );
    ws.subscribe([{ topic: outputTopic }]);
    await ws.waitForEvent((msg) => msg.kind === 'realtime.subscribed' && msg.payload.topic === outputTopic);
    releaseChunks();

    await ws.waitForEvent(
      (msg) =>
        msg.kind === 'realtime.event'
        && msg.payload.topic === outputTopic
        && JSON.stringify(msg.payload.data).includes('T31-CHUNK-39'),
    );
    releaseEnd();

    await ws.waitForEvent(
      (msg) =>
        msg.kind === 'realtime.event'
        && msg.payload.topic === outputTopic
        && (msg.payload.data as { readonly running?: boolean })?.running === false,
    );
    await turnPromise;
    await waitUntil(
      () =>
        ws.frames().some(
          (msg) => msg.kind === 'realtime.event' && msg.payload.topic === runTopic && msg.payload.event === 'run_end',
        ),
      5_000,
      'run_end frame on runTopic',
    );

    const runFrames = ws
      .frames()
      .filter((f) => f.kind === 'realtime.event' && f.payload.topic === runTopic);
    expect(runFrames.some((f) => f.kind === 'realtime.event' && f.payload.event === 'tool_update')).toBe(false);
    expect(JSON.stringify(runFrames)).not.toContain('T31-CHUNK-15');

    const outputFrames = ws
      .frames()
      .filter((f) => f.kind === 'realtime.event' && f.payload.topic === outputTopic);
    expect(outputFrames.length).toBeGreaterThanOrEqual(1);
    expect(JSON.stringify(outputFrames)).toContain('T31-CHUNK-39');

    await harness.sessionIndex.saveMessages(conversationId, [
      { role: 'user', content: 'run build and save transcript', timestamp: 1_700_000_000_000 },
      {
        role: 'assistant',
        content: [{ type: 'toolCall', id: toolCallId, name: 'exec_command', arguments: { cmd: 'pnpm build' } }],
        timestamp: 1_700_000_000_001,
      },
      {
        role: 'toolResult',
        toolCallId,
        toolName: 'exec_command',
        content: [{ type: 'text', text: finalOutput }],
        details: { command: 'pnpm build', exitCode: 0, aggregatedOutput: finalOutput },
        isError: false,
        timestamp: 1_700_000_000_002,
      },
    ]);

    const strippedRes = await harness.fetchJson<{
      readonly ok: boolean;
      readonly payload: {
        readonly messages: ReadonlyArray<{
          readonly toolCalls?: ReadonlyArray<{
            readonly id?: string;
            readonly result?: string;
            readonly details?: unknown;
            readonly hasResult?: boolean;
          }>;
        }>;
      };
    }>(`/api/sessions/${conversationId}/messages`);
    expect(strippedRes.status).toBe(200);
    const tc = strippedRes.data.payload.messages.find((m) => m.toolCalls?.length)?.toolCalls?.[0];
    expect(tc?.id).toBe(toolCallId);
    expect(tc?.result).toBeUndefined();
    expect(tc?.details).toBeUndefined();
    expect(JSON.stringify(strippedRes.data)).not.toContain('T31-HEADER');

    const lazyRes = await harness.fetchJson<{
      readonly toolCallId: string;
      readonly name: string;
      readonly result?: string;
      readonly details?: { readonly exitCode?: number };
      readonly isError: boolean;
    }>(`/api/sessions/${conversationId}/tool-calls/${toolCallId}`);
    expect(lazyRes.status).toBe(200);
    expect(lazyRes.data.toolCallId).toBe(toolCallId);
    expect(lazyRes.data.result).toBe(finalOutput);
    expect(lazyRes.data.details?.exitCode).toBe(0);
  });

  // ── T3.2: F1 + F3 ────────────────────────────────────────────────────────
  it('T3.2 (F1 + F3): high-volume 20k-chunk exec_command + 1 MB MCP output stays within permessage-deflate WS budget', async () => {
    const harness = await createGatewayHarness();
    cleanups.push(() => harness.close());

    const { conversationId } = await harness.createSeededSession({ name: 'T3.2 Volume + WS Budget' });
    const runId = `run-t3-2-${crypto.randomUUID()}`;
    const cmdId = `tc-cmd-${crypto.randomUUID()}`;
    const mcpId = `tc-mcp-${crypto.randomUUID()}`;
    const runTopic = `run:${runId}`;

    const compactWs = await openMeasuredWsClient({
      baseUrl: harness.baseUrl,
      token: harness.token,
      subscriptions: [{ topic: runTopic, view: 'compact' }],
    });
    cleanups.push(() => compactWs.close());

    const defaultWs = await openMeasuredWsClient({
      baseUrl: harness.baseUrl,
      token: harness.token,
      subscriptions: [{ topic: runTopic }],
    });
    cleanups.push(() => defaultWs.close());

    expect(compactWs.negotiatedExtensions()).toContain('permessage-deflate');
    expect(defaultWs.negotiatedExtensions()).toContain('permessage-deflate');

    const compactBaseline = compactWs.totals();
    const defaultBaseline = defaultWs.totals();
    const mcpPayload = `MCP-1MB-BEGIN-${'M'.repeat(1_024 * 1_024 - 32)}-MCP-1MB-END`;

    await harness.runScriptedTurn({
      conversationId,
      runId,
      content: '20k chunks plus 1MB MCP tool output',
      handler: async function* () {
        yield {
          type: 'tool_execution_start',
          toolCallId: cmdId,
          toolName: 'exec_command',
          args: { cmd: 'seq 1 20000' },
        } as unknown as ProcessDirectStreamEvent;
        for (let i = 0; i < 20_000; i += 1) {
          yield buildExecUpdateEvent(cmdId, `line-${String(i).padStart(5, '0')}:${'C'.repeat(48)}\n`);
        }
        yield buildExecEndEvent(cmdId, '20000 lines complete');

        yield {
          type: 'tool_execution_start',
          toolCallId: mcpId,
          toolName: 'mcp_query',
          args: { query: 'SELECT * FROM events' },
        } as unknown as ProcessDirectStreamEvent;
        yield {
          type: 'tool_execution_end',
          toolCallId: mcpId,
          toolName: 'mcp_query',
          isError: false,
          result: {
            content: [{ type: 'text', text: mcpPayload }],
            details: { raw: mcpPayload },
          },
        } as unknown as ProcessDirectStreamEvent;
      },
    });

    await compactWs.waitForFrame(
      (msg) => msg.kind === 'realtime.event' && msg.payload.topic === runTopic && msg.payload.event === 'run_end',
    );
    await defaultWs.waitForFrame(
      (msg) => msg.kind === 'realtime.event' && msg.payload.topic === runTopic && msg.payload.event === 'run_end',
    );

    const compactDelta = compactWs.deltaSince(compactBaseline);
    const defaultDelta = defaultWs.deltaSince(defaultBaseline);

    expect(compactDelta.messages).toBeLessThanOrEqual(25);
    expect(compactDelta.decodedBytes).toBeLessThanOrEqual(16 * 1024);
    expect(compactDelta.wireBytes).toBeLessThanOrEqual(6 * 1024);

    expect(defaultDelta.messages).toBeLessThanOrEqual(30);
    expect(defaultDelta.wireBytes).toBeLessThanOrEqual(130 * 1024);
  });

  // ── T3.3: F2 + F3 ────────────────────────────────────────────────────────
  it('T3.3 (F2 + F3): 10-turn large-payload session cold-loads via gzipped /messages + /history ETag 304 within wire budget', async () => {
    const harness = await createGatewayHarness();
    cleanups.push(() => harness.close());

    const { conversationId } = await harness.createSeededSession({ name: 'T3.3 10-Turn Cold Load' });
    const rows: unknown[] = [];
    let targetToolCallId = '';
    let targetOutput = '';

    for (let i = 0; i < 10; i += 1) {
      const cmdId = `tc-cmd-${i}`;
      const mcpId = `tc-mcp-${i}`;
      const mcpText = `TURN-${i}-MCP-PAYLOAD-${'P'.repeat(100 * 1024)}`;
      if (i === 5) {
        targetToolCallId = mcpId;
        targetOutput = mcpText;
      }
      rows.push(
        { role: 'user', content: `Run diagnostics turn ${i}`, timestamp: 1_700_000_000_000 + i * 100 },
        {
          role: 'assistant',
          content: [
            { type: 'toolCall', id: cmdId, name: 'exec_command', arguments: { cmd: `check-${i}` } },
            { type: 'toolCall', id: mcpId, name: 'mcp_query', arguments: { turn: i } },
          ],
          timestamp: 1_700_000_000_001 + i * 100,
        },
        {
          role: 'toolResult',
          toolCallId: cmdId,
          toolName: 'exec_command',
          content: [{ type: 'text', text: `CMD-${i}-${'X'.repeat(16 * 1024)}` }],
          details: { exitCode: 0, stdout: 'X'.repeat(16 * 1024) },
          isError: false,
          timestamp: 1_700_000_000_002 + i * 100,
        },
        {
          role: 'toolResult',
          toolCallId: mcpId,
          toolName: 'mcp_query',
          content: [{ type: 'text', text: mcpText }],
          details: { raw: mcpText },
          isError: false,
          timestamp: 1_700_000_000_003 + i * 100,
        },
        {
          role: 'assistant',
          content: [{ type: 'text', text: `Diagnostics turn ${i} complete.` }],
          timestamp: 1_700_000_000_004 + i * 100,
        },
      );
    }
    await harness.sessionIndex.saveMessages(conversationId, rows);

    const authHeaders = { Authorization: `Bearer ${harness.token}` };
    const messagesProbe = await measureHttpGet({
      url: `${harness.baseUrl}/api/sessions/${conversationId}/messages`,
      headers: authHeaders,
    });
    const historyProbe = await measureHttpGet({
      url: `${harness.baseUrl}/api/sessions/${conversationId}/history`,
      headers: authHeaders,
    });

    expect(messagesProbe.status).toBe(200);
    expect(messagesProbe.contentEncoding).toBe('gzip');
    expect(messagesProbe.decodedBodyBytes).toBeLessThanOrEqual(40 * 1024);
    expect(messagesProbe.wireBytes).toBeLessThanOrEqual(12 * 1024);
    expect(Buffer.from(messagesProbe.decodedBody).toString('utf8')).not.toContain('TURN-5-MCP-PAYLOAD');

    expect(historyProbe.status).toBe(200);
    expect(historyProbe.contentEncoding).toBe('gzip');
    expect(historyProbe.decodedBodyBytes).toBeLessThanOrEqual(45 * 1024);
    expect(historyProbe.wireBytes).toBeLessThanOrEqual(14 * 1024);

    const etag = historyProbe.headers.etag;
    expect(typeof etag).toBe('string');
    const notModifiedProbe = await measureHttpGet({
      url: `${harness.baseUrl}/api/sessions/${conversationId}/history`,
      headers: { ...authHeaders, 'If-None-Match': String(etag) },
    });
    expect(notModifiedProbe.status).toBe(304);
    expect(notModifiedProbe.decodedBodyBytes).toBe(0);

    const unstrippedProbe = await measureHttpGet({
      url: `${harness.baseUrl}/api/sessions/${conversationId}/messages?includeToolDetails=1`,
      headers: authHeaders,
    });
    expect(unstrippedProbe.status).toBe(200);
    expect(unstrippedProbe.decodedBodyBytes).toBeGreaterThan(1_000_000);

    const lazyProbe = await measureHttpGet({
      url: `${harness.baseUrl}/api/sessions/${conversationId}/tool-calls/${targetToolCallId}`,
      headers: authHeaders,
    });
    expect(lazyProbe.status).toBe(200);
    expect(lazyProbe.contentEncoding).toBe('gzip');
    const lazyJson = JSON.parse(Buffer.from(lazyProbe.decodedBody).toString('utf8')) as {
      readonly toolCallId: string;
      readonly result?: string;
    };
    expect(lazyJson.toolCallId).toBe(targetToolCallId);
    expect(lazyJson.result).toBe(targetOutput);
  });

  // ── T3.4: F4 + F5 ────────────────────────────────────────────────────────
  it('T3.4 (F4 + F5): request_secret pause + op:// unlock retry + resume with zero canary/ref leak across all surfaces', async () => {
    const binDir = mkdtempSync(join(tmpdir(), 'xopc-t3-op-'));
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

    const ctx = await bootEmbeddedSecretHarness((req, index) => {
      if (index === 0) {
        return {
          toolCalls: [
            {
              id: 'call_t3_4_search',
              name: 'tool_search',
              arguments: { query: 'request_secret', limit: 1 },
            },
          ],
        };
      }
      if (index === 1) {
        const hasSecretTool = (req.body.tools ?? []).some(
          (t) => (t.function?.name ?? t.name) === 'request_secret',
        );
        if (!hasSecretTool) {
          throw new Error('Expected request_secret to be declared after tool_search');
        }
        return {
          toolCalls: [
            {
              id: 'call_t3_4_op',
              name: 'request_secret',
              arguments: {
                label: '1Password Deploy Key',
                reason: 'Resolve deploy token from 1Password',
                delivery: 'tool',
                supportsReference: true,
              },
            },
          ],
        };
      }
      return { content: 'Deployment authenticated via secret reference.' };
    });
    cleanups.push(ctx.cleanup);

    const logCapture = ctx.harness.captureLogs('debug');
    const { conversationId } = await ctx.harness.createSeededSession({ name: 'T3.4 Op Unlock + Zero Leak' });
    const { ws, priorRunEndedCount } = await startAndWaitForSuspendedTurn(
      ctx,
      conversationId,
      'Deploy using 1Password',
      cleanups,
    );

    const listRes = await ctx.harness.fetchJson<{ readonly requests: readonly SecretRequestView[] }>(
      `/api/sessions/${conversationId}/secret-requests`,
    );
    expect(listRes.status).toBe(200);
    expect(listRes.data.requests.length).toBeGreaterThan(0);
    const reqId = listRes.data.requests[0]!.requestId;

    writeFileSync(flagPath, '1', 'utf8');
    const failRes = await ctx.harness.fetchJson<{ readonly error?: { readonly code?: string } }>(
      `/api/secret-requests/${reqId}/responses`,
      {
        method: 'POST',
        body: JSON.stringify({
          action: 'save',
          reference: { provider: 'one_password', reference: OP_REFERENCE },
        }),
      },
    );
    expect(failRes.status).toBe(422);
    expect(failRes.data.error?.code).toBe('reference_unreadable');

    const pendingCheck = await ctx.harness.fetchJson<{ readonly requests: readonly SecretRequestView[] }>(
      `/api/sessions/${conversationId}/secret-requests`,
    );
    expect(pendingCheck.status).toBe(200);
    expect(pendingCheck.data.requests[0]?.status).toBe('pending');

    rmSync(flagPath, { force: true });
    const saveRes = await ctx.harness.fetchJson<{ readonly ok: boolean; readonly request: SecretRequestView }>(
      `/api/secret-requests/${reqId}/responses`,
      {
        method: 'POST',
        body: JSON.stringify({
          action: 'save',
          reference: { provider: 'one_password', reference: OP_REFERENCE },
        }),
      },
    );
    expect([200, 202]).toContain(saveRes.status);
    expect(saveRes.data.ok).toBe(true);
    expect(saveRes.data.request.status).toBe('saved');

    await waitForResumedTurnCompletion(ctx, ws, conversationId, priorRunEndedCount);

    for (const table of ['transcript_entries', 'session_clarification_waits', 'session_inputs', 'session_secret_requests']) {
      const rows = ctx.harness.db.prepare(`SELECT * FROM ${table}`).all();
      assertZeroCanaryLeak(`sqlite:${table}`, rows, [LONG_CANARY, SHORT_CANARY, OP_REFERENCE]);
    }
    const msgsRes = await ctx.harness.fetchJson(`/api/sessions/${conversationId}/messages`);
    const histRes = await ctx.harness.fetchJson(`/api/sessions/${conversationId}/history`);
    assertZeroCanaryLeak('http:/messages', msgsRes.data, [LONG_CANARY, OP_REFERENCE]);
    assertZeroCanaryLeak('http:/history', histRes.data, [LONG_CANARY, OP_REFERENCE]);
    assertZeroCanaryLeak('ws.frames', ws.frames(), [LONG_CANARY, OP_REFERENCE]);
    assertZeroCanaryLeak('llm.requests', ctx.llm.requests, [LONG_CANARY, OP_REFERENCE]);
    assertZeroCanaryLeak('pino.logs', logCapture.stop(), [LONG_CANARY, OP_REFERENCE]);
  });

  // ── T3.5: F4 + F6 ────────────────────────────────────────────────────────
  it('T3.5 (F4 + F6): secret_request WS event -> Web SecretRequestCard submit -> POST /responses -> compact saved + 4-client parity', async () => {
    for (const fixture of SECRET_REQUEST_PARITY_FIXTURES) {
      const checked = validateSecretRequestView(fixture);
      expect(checked.ok, JSON.stringify(checked)).toBe(true);
    }

    const ctx = await bootEmbeddedSecretHarness((req, index) => {
      if (index === 0) {
        return {
          toolCalls: [
            {
              id: 'call_t3_5_search',
              name: 'tool_search',
              arguments: { query: 'request_secret', limit: 1 },
            },
          ],
        };
      }
      if (index === 1) {
        const hasSecretTool = (req.body.tools ?? []).some(
          (t) => (t.function?.name ?? t.name) === 'request_secret',
        );
        if (!hasSecretTool) {
          throw new Error('Expected request_secret to be declared after tool_search');
        }
        return {
          toolCalls: [
            {
              id: 'call_t3_5_ui',
              name: 'request_secret',
              arguments: {
                label: 'Registry Token',
                reason: 'Authenticate container registry push.',
                delivery: 'tool',
                placeholder: 'tok-...',
              },
            },
          ],
        };
      }
      return { content: 'Registry push succeeded.' };
    });
    cleanups.push(ctx.cleanup);

    const { conversationId } = await ctx.harness.createSeededSession({ name: 'T3.5 WS + Web Card' });
    const { ws, priorRunEndedCount } = await startAndWaitForSuspendedTurn(
      ctx,
      conversationId,
      'Push image with secret',
      cleanups,
    );

    const secretWsEvent = ws
      .frames()
      .find((f) => f.kind === 'realtime.event' && f.payload.event === 'secret_request');
    expect(secretWsEvent).toBeDefined();

    const listRes = await ctx.harness.fetchJson<{ readonly requests: readonly SecretRequestView[] }>(
      `/api/sessions/${conversationId}/secret-requests`,
    );
    expect(listRes.status).toBe(200);
    expect(listRes.data.requests.length).toBeGreaterThan(0);
    const liveReq = listRes.data.requests[0]!;
    expect(validateSecretRequestView(liveReq).ok).toBe(true);

    const jsdom = setupJsdomGlobals();
    cleanups.push(() => jsdom.cleanup());
    const SecretRequestCard = await loadWebSecretCardComponent();
    const React = await import('react');

    let latestRequest = liveReq;
    let submitPromise: Promise<{ readonly ok: true }> | null = null;
    const mounted = await mountWithRenderProbe(
      React.createElement(SecretRequestCard, {
        request: liveReq,
        onSubmit: (body: unknown) => {
          const pending = (async () => {
            const postRes = await ctx.harness.fetchJson<{
              readonly ok: boolean;
              readonly request: SecretRequestView;
            }>(`/api/secret-requests/${liveReq.requestId}/responses`, {
              method: 'POST',
              body: JSON.stringify(body),
            });
            expect([200, 202]).toContain(postRes.status);
            latestRequest = postRes.data.request;
            return { ok: true as const };
          })();
          submitPromise = pending;
          return pending;
        },
      }),
    );
    cleanups.push(() => mounted.unmount());

    const input = mounted.container.querySelector('input[type="password"]') as HTMLInputElement | null;
    expect(input).not.toBeNull();
    await mounted.act(() => {
      setControlledInputValue(input!, LONG_CANARY);
    });

    const saveBtn = Array.from(mounted.container.querySelectorAll('button')).find((b) =>
      /save/i.test(b.textContent ?? ''),
    );
    expect(saveBtn).toBeDefined();
    await mounted.act(async () => {
      saveBtn!.click();
    });
    await waitUntil(() => submitPromise !== null, 5_000, 'SecretRequestCard onSubmit invocation');
    await mounted.act(async () => {
      await submitPromise;
    });
    await waitUntil(() => latestRequest.status === 'saved', 5_000, 'SecretRequestView status to become saved');

    expect(Array.from(mounted.container.querySelectorAll<HTMLInputElement>('input:not([hidden])')).every((inp) => inp.value === '')).toBe(true);
    expect(mounted.container.textContent).not.toContain(LONG_CANARY);
    expect(latestRequest.status).toBe('saved');

    await mounted.render(
      React.createElement(SecretRequestCard, {
        request: latestRequest,
        onSubmit: async () => ({ ok: true as const }),
      }),
    );
    expect(mounted.container.querySelectorAll('input')).toHaveLength(0);

    await waitForResumedTurnCompletion(ctx, ws, conversationId, priorRunEndedCount);

    const parity = inspectFourClientParity(repoRoot);
    for (const entry of parity.secretCard) {
      expect(entry.exists, `Missing SecretRequestCard for ${entry.client}: ${entry.missingPaths.join(', ')}`).toBe(true);
    }
  });

  // ── T3.6: F1 + F7 ────────────────────────────────────────────────────────
  it('T3.6 (F1 + F7): active tool-output stream + WS blackhole probe reconnects and keeps failed-apply cursor atomic', async () => {
    const harness = await createGatewayHarness();
    const proxy = await createFaultWsProxy(harness.baseUrl);
    cleanups.push(async () => {
      await proxy.close();
      await harness.close();
    });

    const { conversationId } = await harness.createSeededSession({ name: 'T3.6 Tool Output + SM' });
    const runId = `run-t3-6-${crypto.randomUUID()}`;
    const toolCallId = `tc-t3-6-${crypto.randomUUID()}`;
    const runTopic = `run:${runId}`;
    const outputTopic = `tool-output:${runId}:${toolCallId}`;

    let failFirstToolFrame = true;
    const receivedToolFrames: Array<{ readonly text: string; readonly running: boolean }> = [];
    const receivedRunEvents: string[] = [];

    const client = createRealtimeClientAdapter(proxy.baseUrl, harness.token, {
      onEvent: (event) => {
        if (event.topic === outputTopic) {
          if (failFirstToolFrame) {
            failFirstToolFrame = false;
            return false;
          }
          const data = event.data as { readonly text?: string; readonly running?: boolean };
          receivedToolFrames.push({ text: data.text ?? '', running: Boolean(data.running) });
          return true;
        }
        if (event.topic === runTopic) {
          receivedRunEvents.push(event.event);
        }
        return true;
      },
    });
    cleanups.push(() => client.disconnect());

    client.subscribe(runTopic);
    client.connect();
    await waitUntil(
      () => client.getTransportState().phase === 'connected' && client.getSubscriptionState(runTopic)?.status === 'live',
      8_000,
      'initial live connection',
    );

    let releaseSecondHalf!: () => void;
    const secondHalfGate = new Promise<void>((r) => {
      releaseSecondHalf = r;
    });

    const turnPromise = harness.runScriptedTurn({
      conversationId,
      runId,
      content: 'stream tool output across blackhole',
      handler: async function* () {
        yield {
          type: 'tool_execution_start',
          toolCallId,
          toolName: 'exec_command',
          args: { cmd: 'tail -f app.log' },
        } as unknown as ProcessDirectStreamEvent;
        yield buildExecUpdateEvent(toolCallId, 'T36-PHASE-1\n');
        await secondHalfGate;
        yield buildExecUpdateEvent(toolCallId, 'T36-PHASE-2\n');
        yield buildExecEndEvent(toolCallId, 'T36-PHASE-1\nT36-PHASE-2\n');
      },
    });

    await waitUntil(() => receivedRunEvents.includes('tool_start'), 5_000, 'tool_start received');

    // Subscribe to bypass stream; first frame returns false -> cursor must stay at initial 0 (not 1).
    client.subscribe(outputTopic);
    await waitUntil(() => !failFirstToolFrame, 5_000, 'first tool_output_frame rejected by onEvent');
    expect(client.getCursor(outputTopic)).toBe(0);

    // Inject silent-socket blackhole and wake up client via application-active-long (1.5s probe).
    proxy.setWsMode({ kind: 'blackhole', direction: 'server-to-client' });
    client.wakeup('application-active-long');
    await proxy.waitForWsUpgrades(2, 8_000);

    proxy.setWsMode({ kind: 'pass' });
    await waitUntil(
      () =>
        client.getTransportState().phase === 'connected'
        && client.getSubscriptionState(outputTopic)?.status === 'live',
      8_000,
      'reconnected tool-output subscription live',
    );

    releaseSecondHalf();
    await waitUntil(
      () => receivedRunEvents.includes('run_end') && receivedToolFrames.some((f) => f.running === false),
      8_000,
      'final tool_output_frame and run_end after reconnect',
    );
    await turnPromise;

    expect(client.getCursor(outputTopic)).toBeGreaterThanOrEqual(1);
    expect(receivedToolFrames.some((f) => f.text.includes('T36-PHASE-2'))).toBe(true);
    expect(receivedRunEvents).not.toContain('tool_update');
  });

  // ── T3.7: F3 + F7 ────────────────────────────────────────────────────────
  it('T3.7 (F3 + F7): reconnect afterSeq catch-up separates transport/sync states and meets permessage-deflate delta budget', async () => {
    const harness = await createGatewayHarness();
    const proxy = await createFaultWsProxy(harness.baseUrl);
    cleanups.push(async () => {
      await proxy.close();
      await harness.close();
    });

    const { conversationId } = await harness.createSeededSession({ name: 'T3.7 Reconnect Budget + SM' });
    const runId = `run-t3-7-${crypto.randomUUID()}`;
    const runTopic = `run:${runId}`;

    const transportPhases: string[] = [];
    const syncStatuses: string[] = [];
    const receivedSeqs: number[] = [];

    const client = createRealtimeClientAdapter(proxy.baseUrl, harness.token, {
      onTransportStateChange: (s: TransportState) => {
        transportPhases.push(s.phase);
      },
      onSubscriptionStateChange: (topic: string, s: SubscriptionState) => {
        if (topic === runTopic) syncStatuses.push(s.status);
      },
      onEvent: (event) => {
        if (event.topic === runTopic) receivedSeqs.push(event.seq);
      },
    });
    cleanups.push(() => client.disconnect());

    client.subscribe(runTopic);
    client.connect();
    await waitUntil(
      () => client.getTransportState().phase === 'connected' && client.getSubscriptionState(runTopic)?.status === 'live',
      8_000,
      'initial live connection',
    );

    for (let i = 0; i < 25; i += 1) {
      harness.realtime.broker.publish(runTopic, 'assistant_delta', {
        type: 'assistant_delta',
        runId,
        conversationId,
        timestamp: Date.now(),
        payload: { messageId: 'm-t3-7', delta: `delta-${i} ` },
      });
    }
    await waitUntil(() => client.getCursor(runTopic) === 25, 5_000, 'cursor reached 25');

    // Drop WS via proxy, emit 3 new events while reconnecting, verify phase/sync separation & delta catch-up.
    transportPhases.length = 0;
    syncStatuses.length = 0;
    proxy.closeActiveWs(1012, 'Proxy drop for catch-up');

    for (let i = 25; i < 27; i += 1) {
      harness.realtime.broker.publish(runTopic, 'assistant_delta', {
        type: 'assistant_delta',
        runId,
        conversationId,
        timestamp: Date.now(),
        payload: { messageId: 'm-t3-7', delta: `catchup-${i} ` },
      });
    }
    harness.realtime.broker.publish(runTopic, 'run_end', {
      type: 'run_end',
      runId,
      conversationId,
      timestamp: Date.now(),
      payload: { status: 'success' },
    });

    await waitUntil(
      () =>
        client.getTransportState().phase === 'connected'
        && client.getSubscriptionState(runTopic)?.status === 'live'
        && client.getCursor(runTopic) === 28,
      8_000,
      'reconnect catch-up to seq 28',
    );

    expect(transportPhases).toContain('backoff');
    expect(transportPhases).toContain('connecting');
    expect(transportPhases).toContain('connected');
    expect(syncStatuses).toContain('synchronizing');
    expect(syncStatuses).toContain('live');
    expect(receivedSeqs.slice(-3)).toEqual([26, 27, 28]);

    // Measure exact wire bytes for afterSeq=25 catch-up over permessage-deflate WS.
    const measuredWs = await openMeasuredWsClient({
      baseUrl: harness.baseUrl,
      token: harness.token,
    });
    cleanups.push(() => measuredWs.close());
    expect(measuredWs.negotiatedExtensions()).toContain('permessage-deflate');

    const baseline = measuredWs.totals();
    measuredWs.subscribe([{ topic: runTopic, afterSeq: 25 }]);
    await measuredWs.waitForFrame(
      (msg) => msg.kind === 'realtime.event' && msg.payload.topic === runTopic && msg.payload.event === 'run_end',
    );
    const delta = measuredWs.deltaSince(baseline);
    expect(delta.messages).toBeLessThanOrEqual(5);
    expect(delta.wireBytes).toBeLessThan(8 * 1024);
  });

  // ── T3.8: F2 + F8 ────────────────────────────────────────────────────────
  it('T3.8 (F2 + F8): stripped GET /messages + cross-Agent Handoff + xopc.sessions.read ancestor toolCalls', async () => {
    const harness = await createGatewayHarness({
      agentCatalog: {
        agents: [
          { id: 'main', enabled: true, profile: { name: 'Main' } },
          { id: 'coder', enabled: true, profile: { name: 'Coder' } },
          { id: 'reviewer', enabled: true, profile: { name: 'Reviewer' } },
        ],
      },
    });
    cleanups.push(() => harness.close());

    const { conversationId: convA } = await harness.createSeededSession({ name: 'T3.8 Stripped + Handoff' });
    const largeToolOutput = `T38-TOOL-START-${'K'.repeat(55 * 1024)}-T38-TOOL-END`;
    const tcId = `tc-t3-8-${crypto.randomUUID()}`;

    const rowsA: unknown[] = [
      { role: 'user', content: 'Inspect build artifact alpha', timestamp: 1_700_000_000_000 },
      {
        role: 'assistant',
        content: [{ type: 'toolCall', id: tcId, name: 'exec_command', arguments: { cmd: 'cat artifact.txt' } }],
        timestamp: 1_700_000_000_001,
      },
      {
        role: 'toolResult',
        toolCallId: tcId,
        toolName: 'exec_command',
        content: [{ type: 'text', text: largeToolOutput }],
        details: { exitCode: 0, stdout: largeToolOutput },
        isError: false,
        timestamp: 1_700_000_000_002,
      },
      { role: 'assistant', content: [{ type: 'text', text: 'Artifact inspected.' }], timestamp: 1_700_000_000_003 },
    ];
    for (let i = 1; i <= 10; i += 1) {
      rowsA.push(
        { role: 'user', content: `Follow-up check ${i}: ${'U'.repeat(600)}`, timestamp: 1_700_000_000_100 + i * 2 },
        { role: 'assistant', content: [{ type: 'text', text: `Check ${i} reply: ${'A'.repeat(600)}` }], timestamp: 1_700_000_000_101 + i * 2 },
      );
    }
    await harness.sessionIndex.saveMessages(convA, rowsA);

    const strippedMessages = await harness.fetchJson(`/api/sessions/${convA}/messages`);
    expect(strippedMessages.status).toBe(200);
    expect(JSON.stringify(strippedMessages.data)).not.toContain('T38-TOOL-START');

    const hop1 = await harness.fetchJson<{ readonly conversationId: string }>(`/api/sessions/${convA}/handoff`, {
      method: 'POST',
      body: JSON.stringify({ targetAgentId: 'coder' }),
    });
    expect(hop1.status).toBe(201);
    const convB = hop1.data.conversationId;
    await harness.sessionIndex.saveMessages(convB, [
      { role: 'user', content: 'Coder follow-up inspection', timestamp: 1_700_000_000_010 },
      { role: 'assistant', content: [{ type: 'text', text: 'Coder completed step' }], timestamp: 1_700_000_000_011 },
    ]);

    const hop2 = await harness.fetchJson<{ readonly conversationId: string }>(`/api/sessions/${convB}/handoff`, {
      method: 'POST',
      body: JSON.stringify({ targetAgentId: 'reviewer' }),
    });
    expect(hop2.status).toBe(201);
    const convC = hop2.data.conversationId;

    const snapshotA = loadCompactionSourceSnapshot(convA);
    expect(snapshotA).not.toBeNull();
    const portable = buildPortableSessionHandoff({
      sourceConversationId: convA,
      sourceTranscriptId: snapshotA!.transcriptId,
      sourceSessionName: 'T3.8 Stripped + Handoff',
      sourceAgentId: 'main',
      sourceAgentName: 'Main',
      targetConversationId: convB,
      targetAgentId: 'coder',
      targetAgentName: 'Coder',
      entries: snapshotA!.entries,
      maxTokens: 1_000,
      maxChars: 2_000,
    });
    expect(portable?.stats.omittedCount).toBeGreaterThan(0);
    expect(portable?.externalPromptBlock).toContain('xopc.sessions.read');
    expect(portable?.externalPromptBlock).not.toContain('T38-TOOL-START');

    const dispatcher = new CapabilityDispatcher();
    registerSessionTools(dispatcher, () => harness.config);
    for (const [id, tool] of Object.entries(mcpSessionTools)) {
      dispatcher.exposeToMcp(id, tool);
    }

    const serverC = createCapabilityMcpServer(makeMcpBridgeClient(dispatcher, convC));
    const clientC = new Client({ name: 't38-descendant-c', version: '1.0.0' });
    const [st, ct] = InMemoryTransport.createLinkedPair();
    await serverC.connect(st);
    await clientC.connect(ct);
    cleanups.push(async () => {
      await clientC.close();
      await serverC.close();
    });

    await clientC.listTools();
    const withoutTools = await clientC.callTool({
      name: 'xopc_sessions_read',
      arguments: { conversationId: convA, includeToolCalls: false },
    });
    expect(withoutTools.isError).not.toBe(true);
    expect(JSON.stringify(withoutTools.structuredContent)).not.toContain('T38-TOOL-START');

    const withTools = await clientC.callTool({
      name: 'xopc_sessions_read',
      arguments: { conversationId: convA, includeToolCalls: true, maxChars: 12_000 },
    });
    expect(withTools.isError).not.toBe(true);
    const readMsgs = (withTools.structuredContent as {
      readonly messages: ReadonlyArray<{ readonly role: string; readonly text: string }>;
    }).messages;
    expect(readMsgs.some((m) => m.role === 'tool' && m.text.includes('T38-TOOL-START'))).toBe(true);
  });

  // ── T3.9: F5 + F8 ────────────────────────────────────────────────────────
  it('T3.9 (F5 + F8): cross-Agent Handoff + xopc.sessions.read keeps request_secret values/refs isolated across handoff boundary', async () => {
    const ctx = await bootEmbeddedSecretHarness(
      (req, index) => {
        if (index === 0) {
          return {
            toolCalls: [
              {
                id: 'call_t3_9_search',
                name: 'tool_search',
                arguments: { query: 'request_secret', limit: 1 },
              },
            ],
          };
        }
        if (index === 1) {
          const hasSecretTool = (req.body.tools ?? []).some(
            (t) => (t.function?.name ?? t.name) === 'request_secret',
          );
          if (!hasSecretTool) {
            throw new Error('Expected request_secret to be declared after tool_search');
          }
          return {
            toolCalls: [
              {
                id: 'call_t3_9_secret',
                name: 'request_secret',
                arguments: {
                  label: 'Handoff Secret',
                  reason: 'Verify zero secret exposure across handoff',
                  delivery: 'tool',
                },
              },
            ],
          };
        }
        return { content: 'Secret consumed safely before handoff.' };
      },
      {
        agentCatalog: {
          agents: [
            { id: 'main', enabled: true, profile: { name: 'Main' } },
            { id: 'coder', enabled: true, profile: { name: 'Coder' } },
          ],
        },
      },
    );
    cleanups.push(ctx.cleanup);

    const { conversationId: convA } = await ctx.harness.createSeededSession({ name: 'T3.9 Secret + Handoff' });
    const { ws, priorRunEndedCount } = await startAndWaitForSuspendedTurn(
      ctx,
      convA,
      'Authenticate and then hand off',
      cleanups,
    );

    const listRes = await ctx.harness.fetchJson<{ readonly requests: readonly SecretRequestView[] }>(
      `/api/sessions/${convA}/secret-requests`,
    );
    expect(listRes.status).toBe(200);
    expect(listRes.data.requests.length).toBeGreaterThan(0);
    const reqId = listRes.data.requests[0]!.requestId;

    const saveRes = await ctx.harness.fetchJson(`/api/secret-requests/${reqId}/responses`, {
      method: 'POST',
      body: JSON.stringify({ action: 'save', value: LONG_CANARY }),
    });
    expect([200, 202]).toContain(saveRes.status);
    await waitForResumedTurnCompletion(ctx, ws, convA, priorRunEndedCount);

    const hop = await ctx.harness.fetchJson<{ readonly conversationId: string }>(`/api/sessions/${convA}/handoff`, {
      method: 'POST',
      body: JSON.stringify({ targetAgentId: 'coder' }),
    });
    expect(hop.status).toBe(201);
    const convB = hop.data.conversationId;

    const snapshotA = loadCompactionSourceSnapshot(convA);
    const portable = buildPortableSessionHandoff({
      sourceConversationId: convA,
      sourceTranscriptId: snapshotA!.transcriptId,
      sourceSessionName: 'T3.9 Secret + Handoff',
      sourceAgentId: 'main',
      sourceAgentName: 'Main',
      targetConversationId: convB,
      targetAgentId: 'coder',
      targetAgentName: 'Coder',
      entries: snapshotA!.entries,
    });
    assertZeroCanaryLeak('handoff.externalPromptBlock', portable?.externalPromptBlock ?? '', [LONG_CANARY, OP_REFERENCE]);

    const dispatcher = new CapabilityDispatcher();
    registerSessionTools(dispatcher, () => ctx.harness.config);
    for (const [id, tool] of Object.entries(mcpSessionTools)) {
      dispatcher.exposeToMcp(id, tool);
    }

    const serverB = createCapabilityMcpServer(makeMcpBridgeClient(dispatcher, convB));
    const clientB = new Client({ name: 't39-child-b', version: '1.0.0' });
    const [st, ct] = InMemoryTransport.createLinkedPair();
    await serverB.connect(st);
    await clientB.connect(ct);
    cleanups.push(async () => {
      await clientB.close();
      await serverB.close();
    });

    await clientB.listTools();
    const ancestorRead = await clientB.callTool({
      name: 'xopc_sessions_read',
      arguments: { conversationId: convA, includeToolCalls: true },
    });
    expect(ancestorRead.isError).not.toBe(true);
    assertZeroCanaryLeak('mcp:xopc_sessions_read', ancestorRead.structuredContent, [LONG_CANARY, OP_REFERENCE]);

    const childMsgs = await ctx.harness.fetchJson(`/api/sessions/${convB}/messages`);
    assertZeroCanaryLeak('http:/handoff-child/messages', childMsgs.data, [LONG_CANARY, OP_REFERENCE]);
  });

  // ── T3.10: F1 + F9 ───────────────────────────────────────────────────────
  it('T3.10 (F1 + F9): high-frequency tool-output bypass + streaming deltas under Fiber probe isolate settled rows & collapsed tools', async () => {
    const harness = await createGatewayHarness();
    cleanups.push(() => harness.close());

    const { conversationId } = await harness.createSeededSession({ name: 'T3.10 Bypass + Fiber' });
    const runId = `run-t3-10-${crypto.randomUUID()}`;
    const toolCallId = `tc-t3-10-${crypto.randomUUID()}`;
    const runTopic = `run:${runId}`;

    const ws = await connectRawWs(harness.baseUrl, harness.token, {
      subscriptions: [{ topic: runTopic }],
    });
    cleanups.push(async () => {
      await ws.close().catch(() => {});
    });
    await ws.waitForEvent((msg) => msg.kind === 'realtime.subscribed' && msg.payload.topic === runTopic);

    const jsdom = setupJsdomGlobals(harness.baseUrl);
    cleanups.push(() => jsdom.cleanup());
    if (!jsdom.dom.window.requestAnimationFrame) {
      jsdom.dom.window.requestAnimationFrame = globalThis.requestAnimationFrame;
      jsdom.dom.window.cancelAnimationFrame = globalThis.cancelAnimationFrame;
    }
    const probe = installRenderProbe();
    cleanups.push(() => probe.uninstall());

    const React = await import('react');
    const { createRoot } = await import('react-dom/client');
    const { MemoryRouter } = await import('react-router-dom');
    const { MessageList } = await vi.importActual<{
      readonly MessageList: ReactType.ComponentType<Record<string, unknown>>;
    }>(join(repoRoot, 'web/src/features/chat/messages/message-list.tsx'));
    const { useChatSessionShell } = await vi.importActual<{
      readonly useChatSessionShell: (conversationId: string | null) => {
        readonly messages: WebMessage[];
        readonly streamingMsg: WebMessage | null;
        readonly streaming: boolean;
        readonly progress: null;
      } | undefined;
    }>(join(repoRoot, 'web/src/features/chat/rendering/use-chat-render-state.ts'));
    const { ExtensionProvider } = await vi.importActual<{
      readonly ExtensionProvider: ReactType.ComponentType<{ readonly children?: ReactType.ReactNode }>;
    }>(join(repoRoot, 'web/src/features/extensions/extension-provider.tsx'));
    const { useChatSessionStore } = await vi.importActual<{
      readonly useChatSessionStore: {
        getState: () => {
          initSessionSnapshot: (conversationId: string, snapshot: Record<string, unknown>) => void;
          mutateSessionStreaming: (conversationId: string, mutator: (msg: WebMessage) => void) => void;
          clearSession: (conversationId: string) => void;
        };
      };
    }>(join(repoRoot, 'web/src/features/chat/session/chat-session-store.ts'));
    const { defaultSessionMeta } = await vi.importActual<{
      readonly defaultSessionMeta: () => Record<string, unknown>;
    }>(join(repoRoot, 'web/src/features/chat/session/chat-session-defaults.ts'));

    const settledMessages: WebMessage[] = Array.from({ length: 11 }, (_, i) => ({
      role: i % 2 === 0 ? 'user' : 'assistant',
      content: [{ type: 'text', text: `Settled T3.10 message ${i}` }],
      renderKey: `t310-settled-${i}`,
      timestamp: 1_700_000_000_000 + i,
    }));

    useChatSessionStore.getState().initSessionSnapshot(conversationId, {
      ...defaultSessionMeta(),
      historyStatus: 'ready',
      messages: settledMessages,
      hasMore: false,
      streamingMsg: null,
      progress: null,
      taskPlan: null,
      sending: false,
      streaming: true,
    });
    useChatSessionStore.getState().mutateSessionStreaming(conversationId, (msg) => {
      msg.turnId = runId;
      msg.renderKey = 't310-active';
      msg.timestamp = 1_700_000_000_100;
      msg.content = [
        {
          type: 'tool_use',
          id: 'tc-collapsed-1',
          toolCallId: 'tc-collapsed-1',
          name: 'read_file',
          input: { path: 'a.ts' },
          status: 'done',
        },
        {
          type: 'tool_use',
          id: toolCallId,
          toolCallId,
          name: 'exec_command',
          input: { cmd: 'cat build.log' },
          status: 'running',
        },
        { type: 'text', text: 'Delta 0 ' },
      ];
    });

    const root = createRoot(jsdom.container);
    cleanups.push(async () => {
      await React.act(async () => {
        root.unmount();
      });
      useChatSessionStore.getState().clearSession(conversationId);
    });

    const noopListRef = (): void => {};
    function StreamingShell(): ReactType.JSX.Element {
      const slice = useChatSessionShell(conversationId);
      const list = slice
        ? slice.streamingMsg
          ? [...slice.messages, slice.streamingMsg]
          : slice.messages
        : [];
      return React.createElement(MessageList, {
        messages: list,
        conversationId,
        streaming: slice?.streaming ?? false,
        progress: slice?.progress ?? null,
        reasoningLevel: 'stream',
        registerListContentRef: noopListRef,
        managesReadAloud: false,
      });
    }

    await React.act(async () => {
      root.render(
        React.createElement(
          MemoryRouter,
          null,
          React.createElement(
            ExtensionProvider,
            null,
            React.createElement(StreamingShell),
          ),
        ),
      );
    });

    const initialSnap = probe.snapshot();
    expect(initialSnap.byComponent.MessageList ?? 0).toBeGreaterThanOrEqual(1);
    expect(initialSnap.byComponent.ConnectedMessageBubble ?? 0).toBeGreaterThanOrEqual(12);
    expect(initialSnap.byComponent.AssistantStepsBlock ?? 0).toBeGreaterThanOrEqual(1);
    expect(initialSnap.byComponent.AssistantStepsTimeline ?? 0).toBeGreaterThanOrEqual(1);
    expect(initialSnap.byComponent.StepRow ?? 0).toBeGreaterThanOrEqual(2);

    probe.reset();

    const turnResult = await harness.runScriptedTurn({
      conversationId,
      runId,
      content: 'stream bypassed chunks + assistant deltas',
      handler: async function* () {
        yield {
          type: 'tool_execution_start',
          toolCallId,
          toolName: 'exec_command',
          args: { cmd: 'cat build.log' },
        } as unknown as ProcessDirectStreamEvent;
        for (let i = 0; i < 60; i += 1) {
          yield buildExecUpdateEvent(toolCallId, `BYPASS-CHUNK-${i}\n`);
        }
        yield buildExecEndEvent(toolCallId, 'done');
        const msg = { role: 'assistant', content: [{ type: 'text', text: 'Delta 1 Delta 2 Delta 3' }] };
        yield { type: 'message_start', message: msg } as unknown as ProcessDirectStreamEvent;
        for (let d = 1; d <= 5; d += 1) {
          yield {
            type: 'message_update',
            message: msg,
            assistantMessageEvent: { type: 'text_delta', delta: `Delta ${d} ` },
          } as unknown as ProcessDirectStreamEvent;
        }
        yield { type: 'message_end', message: msg } as unknown as ProcessDirectStreamEvent;
      },
    });
    expect(turnResult.status).toBe('ok');

    await ws.waitForEvent(
      (msg) => msg.kind === 'realtime.event' && msg.payload.topic === runTopic && msg.payload.event === 'run_end',
    );
    const deltaFrames = ws
      .frames()
      .filter((f) => f.kind === 'realtime.event' && f.payload.topic === runTopic && f.payload.event === 'assistant_delta');
    expect(deltaFrames.length).toBeGreaterThanOrEqual(1);
    expect(
      ws.frames().filter((f) => f.kind === 'realtime.event' && f.payload.event === 'tool_update'),
    ).toHaveLength(0);

    let accumulated = '';
    for (const frame of deltaFrames) {
      if (frame.kind !== 'realtime.event') continue;
      const chunk = (frame.payload.data as { readonly payload?: { readonly delta?: string } })?.payload?.delta ?? '';
      accumulated += chunk;
      await React.act(async () => {
        useChatSessionStore.getState().mutateSessionStreaming(conversationId, (msg) => {
          const last = msg.content.at(-1);
          if (last?.type === 'text') {
            last.text = `Delta 0 ${accumulated}`;
          }
        });
      });
    }

    await actWaitUntil(
      React,
      () => (jsdom.container.textContent ?? '').includes('Delta 5'),
      5_000,
      'Delta 5 revealed',
    );

    const snap = probe.snapshot();
    expect(jsdom.container.textContent).toContain('Delta 5');
    expect(snap.byComponent.MessageList ?? 0).toBe(0);
    expect(snap.byComponent.ConnectedMessageBubble ?? 0).toBe(0);
    expect(snap.byComponent.AssistantStepsBlock ?? 0).toBe(0);
    expect(snap.byComponent.AssistantStepsTimeline ?? 0).toBe(0);
    expect(snap.byComponent.StepRow ?? 0).toBe(0);
    expect(snap.byComponent.ChatMarkdownView ?? 0).toBeGreaterThanOrEqual(1);
  });

  // ── T3.11: F6 + F9 ───────────────────────────────────────────────────────
  it('T3.11 (F6 + F9): SecretRequestCard typing/reveal/submit under Fiber probe causes zero cascade re-renders on sibling bubbles', async () => {
    const jsdom = setupJsdomGlobals();
    cleanups.push(() => jsdom.cleanup());
    const probe = installRenderProbe();
    cleanups.push(() => probe.uninstall());

    const React = await import('react');
    const { createRoot } = await import('react-dom/client');
    const { MemoryRouter } = await import('react-router-dom');

    const root = createRoot(jsdom.container);
    cleanups.push(async () => {
      await React.act(async () => {
        root.unmount();
      });
    });

    const SecretRequestCard = await loadWebSecretCardComponent();
    const { MessageList } = await vi.importActual<{
      readonly MessageList: ReactType.ComponentType<Record<string, unknown>>;
    }>(join(repoRoot, 'web/src/features/chat/messages/message-list.tsx'));

    const conversationId = `conv-t3-11-${crypto.randomUUID()}`;
    const settledMessages: WebMessage[] = Array.from({ length: 10 }, (_, i) => ({
      role: i % 2 === 0 ? 'user' : 'assistant',
      content: [{ type: 'text', text: `Sibling message ${i}` }],
      renderKey: `t311-msg-${i}`,
      timestamp: 1_700_000_000_000 + i,
    }));

    const noopListRef = (): void => {};
    function ThreadWithSecretCard(): ReactType.JSX.Element {
      const [req, setReq] = React.useState(SECRET_REQUEST_PARITY_FIXTURES[0]!);
      const handleSubmit = React.useCallback(async () => {
        setReq((prev) => ({ ...prev, status: 'saved' as const }));
        return { ok: true as const };
      }, []);
      return React.createElement(MessageList, {
        messages: settledMessages,
        conversationId,
        streaming: false,
        progress: null,
        reasoningLevel: 'on',
        registerListContentRef: noopListRef,
        managesReadAloud: false,
        trailingContent: React.createElement(SecretRequestCard, {
          request: req,
          onSubmit: handleSubmit,
        }),
      });
    }

    await React.act(async () => {
      root.render(
        React.createElement(
          MemoryRouter,
          null,
          React.createElement(ThreadWithSecretCard),
        ),
      );
    });

    probe.reset();
    const revealBtn = Array.from(jsdom.container.querySelectorAll('button')).find((b) =>
      /show|reveal|显示/i.test(`${b.textContent ?? ''} ${b.getAttribute('aria-label') ?? ''} ${b.getAttribute('title') ?? ''}`),
    );
    expect(revealBtn).toBeDefined();
    await React.act(async () => {
      revealBtn!.click();
    });

    const input = jsdom.container.querySelector('input:not([hidden])') as HTMLInputElement | null;
    expect(input).not.toBeNull();
    await React.act(async () => {
      setControlledInputValue(input!, LONG_CANARY);
    });

    const saveBtn = Array.from(jsdom.container.querySelectorAll('button')).find((b) =>
      /save/i.test(b.textContent ?? ''),
    );
    expect(saveBtn).toBeDefined();
    await React.act(async () => {
      saveBtn!.click();
    });

    const snap = probe.snapshot();
    expect(snap.byComponent.ConnectedMessageBubble ?? 0).toBe(0);
    expect(snap.commits).toBeGreaterThanOrEqual(3);
    expect(snap.commits).toBeLessThanOrEqual(12);
    expect(jsdom.container.textContent).not.toContain(LONG_CANARY);
  });

  // ── T3.12: F7 + F9 ───────────────────────────────────────────────────────
  it('T3.12 (F7 + F9): connection phase + sync state transitions keep settled message tree commits bounded', async () => {
    const harness = await createGatewayHarness();
    const proxy = await createFaultWsProxy(harness.baseUrl);
    cleanups.push(async () => {
      await proxy.close();
      await harness.close();
    });

    const { conversationId } = await harness.createSeededSession({ name: 'T3.12 SM + Fiber' });
    const topic = `session:${conversationId}`;

    const jsdom = setupJsdomGlobals(harness.baseUrl);
    cleanups.push(() => jsdom.cleanup());
    if (!jsdom.dom.window.requestAnimationFrame) {
      jsdom.dom.window.requestAnimationFrame = globalThis.requestAnimationFrame;
      jsdom.dom.window.cancelAnimationFrame = globalThis.cancelAnimationFrame;
    }
    const probe = installRenderProbe();
    cleanups.push(() => probe.uninstall());

    const React = await import('react');
    const { createRoot } = await import('react-dom/client');
    const { MemoryRouter } = await import('react-router-dom');
    const { MessageList } = await vi.importActual<{
      readonly MessageList: ReactType.ComponentType<Record<string, unknown>>;
    }>(join(repoRoot, 'web/src/features/chat/messages/message-list.tsx'));

    let setBannerState: ((next: { readonly phase: string; readonly syncStatus: string }) => void) | null = null;
    const root = createRoot(jsdom.container);
    cleanups.push(async () => {
      setBannerState = null;
      await React.act(async () => {
        root.unmount();
      });
    });

    const settledMessages: WebMessage[] = Array.from({ length: 10 }, (_, i) => ({
      role: i % 2 === 0 ? 'user' : 'assistant',
      content: [{ type: 'text', text: `Stable SM message ${i}` }],
      renderKey: `t312-msg-${i}`,
      timestamp: 1_700_000_000_000 + i,
    }));

    const ConnectionStatusBanner = React.memo(function ConnectionStatusBanner({
      phase,
      syncStatus,
    }: {
      readonly phase: string;
      readonly syncStatus: string;
    }): ReactType.JSX.Element {
      return React.createElement('div', { 'data-testid': 'conn-banner' }, `${phase}:${syncStatus}`);
    });

    const noopListRef = (): void => {};
    function Shell(): ReactType.JSX.Element {
      const [status, setStatus] = React.useState<{ readonly phase: string; readonly syncStatus: string }>({
        phase: 'available',
        syncStatus: 'synchronizing',
      });
      setBannerState = (next) => {
        setStatus((prev) =>
          prev.phase === next.phase && prev.syncStatus === next.syncStatus ? prev : next,
        );
      };
      return React.createElement(
        MemoryRouter,
        null,
        React.createElement(MessageList, {
          messages: settledMessages,
          conversationId,
          streaming: false,
          progress: null,
          reasoningLevel: 'on',
          registerListContentRef: noopListRef,
          managesReadAloud: false,
          trailingContent: React.createElement(ConnectionStatusBanner, status),
        }),
      );
    }

    await React.act(async () => {
      root.render(React.createElement(Shell));
    });

    const observedPhases: string[] = [];
    const client = createRealtimeClientAdapter(proxy.baseUrl, harness.token, {
      onTransportStateChange: (s) => {
        observedPhases.push(s.phase);
        setBannerState?.({
          phase: s.phase,
          syncStatus: client.getSubscriptionState(topic)?.status ?? 'synchronizing',
        });
      },
      onSubscriptionStateChange: (subTopic, s) => {
        if (subTopic === topic) {
          setBannerState?.({
            phase: client.getTransportState().phase,
            syncStatus: s.status,
          });
        }
      },
    });
    cleanups.push(async () => {
      setBannerState = null;
      await React.act(async () => {
        client.disconnect();
      });
    });

    await React.act(async () => {
      client.subscribe(topic);
      client.connect();
    });
    await actWaitUntil(
      React,
      () => client.getTransportState().phase === 'connected' && client.getSubscriptionState(topic)?.status === 'live',
      8_000,
      'initial live connection for T3.12',
    );

    probe.reset();
    observedPhases.length = 0;
    await React.act(async () => {
      proxy.closeActiveWs(1012, 'Cycle transport phase');
    });

    await actWaitUntil(
      React,
      () =>
        observedPhases.includes('backoff')
        && observedPhases.includes('connecting')
        && client.getTransportState().phase === 'connected'
        && client.getSubscriptionState(topic)?.status === 'live',
      8_000,
      'reconnect back to connected and live',
    );

    // Emit redundant identical state updates; identity bail-out must prevent commits.
    await React.act(async () => {
      for (let i = 0; i < 10; i += 1) {
        setBannerState?.({ phase: 'connected', syncStatus: 'live' });
      }
    });

    const snap = probe.snapshot();
    expect(jsdom.container.textContent).toContain('connected:live');
    expect(snap.byComponent.ConnectedMessageBubble ?? 0).toBe(0);
    expect(snap.commits).toBeLessThanOrEqual(8);
  });
});
