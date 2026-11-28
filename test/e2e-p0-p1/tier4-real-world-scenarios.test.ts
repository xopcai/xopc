import crypto from 'node:crypto';
import { chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { CapabilityDescriptor } from '@xopcai/gateway-contract';
import type ReactType from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ProcessDirectStreamEvent } from '../../src/agent/service/process-direct-streaming.ts';
import { CapabilityDispatcher } from '../../src/capabilities/runtime/dispatcher.ts';
import { createCapabilityMcpServer } from '../../src/mcp/capability-server.ts';
import { mcpSessionTools, registerSessionTools } from '../../src/mcp/session-tools.ts';
import { SecretRequests } from '../../src/secrets/secret-requests.ts';
import { buildPortableSessionHandoff } from '../../src/session/handoff-context.ts';
import { loadCompactionSourceSnapshot } from '../../src/storage/sqlite/transcript-repository.ts';
import type { Message as WebMessage } from '../../web/src/features/chat/messages/messages.types.ts';
import {
  assertZeroCanaryLeak,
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

const LONG_CANARY = 'sk-tier4-canary-24char-secret';
const OP_REFERENCE = 'op://e2e-tier4/prod-vault/deploy-token';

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
    args: { cmd: 'pnpm build' },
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
        command: 'pnpm build',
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
): Promise<{ readonly runId: string; readonly transcriptId: string; readonly configVersion: number }> {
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
  return {
    runId: runId!,
    transcriptId: cfgRes.data.payload.transcriptId,
    configVersion: cfgRes.data.payload.configVersion,
  };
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
  readonly transcriptId: string;
  readonly configVersion: number;
  readonly runEndStatus: string | undefined;
  readonly priorRunEndedCount: number;
}> {
  const ws = await connectRawWs(ctx.harness.baseUrl, ctx.harness.token, {
    subscriptions: [{ topic: 'gateway' }, { topic: `session:${conversationId}`, afterSeq: 0 }],
  });
  cleanups.push(async () => {
    await ws.close().catch(() => {});
  });

  const started = await startEmbeddedTurn(ctx.harness, conversationId, content);
  ws.subscribe([{ topic: `run:${started.runId}`, afterSeq: 0 }]);

  const runEnd = await ws.waitForEvent<{
    readonly status?: string;
    readonly payload?: { readonly status?: string };
  }>(
    (msg) =>
      msg.kind === 'realtime.event'
      && msg.payload.topic === `run:${started.runId}`
      && msg.payload.event === 'run_end',
    15_000,
  );
  const runEndStatus = runEnd.data?.payload?.status ?? runEnd.data?.status;
  expect(runEndStatus).toBe('suspended');

  await waitUntil(
    () => countAgentRunEnded(ws, conversationId) >= 1,
    5_000,
    `agent.run.ended for suspended run ${started.runId}`,
  );

  return {
    ws,
    runId: started.runId,
    transcriptId: started.transcriptId,
    configVersion: started.configVersion,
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
    principalId: 'mcp:e2e-tier4-bridge',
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

describe('Tier 4: Realistic End-to-End Multi-Feature Application Scenarios', () => {
  const cleanups: Array<() => Promise<void> | void> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()!();
    }
  });

  // ── Scenario 1: F1, F2, F3, F9 ───────────────────────────────────────────
  it('Scenario 1 (F1, F2, F3, F9): long streaming build-tool session with on-demand expand/collapse, cold reload, lazy detail & Fiber render budget', async () => {
    const harness = await createGatewayHarness();
    cleanups.push(() => harness.close());

    const { conversationId } = await harness.createSeededSession({ name: 'Scenario 1 Build Session' });
    const settledRows: unknown[] = [];
    for (let i = 0; i < 5; i += 1) {
      settledRows.push(
        { role: 'user', content: `History step ${i}`, timestamp: 1_700_000_000_000 + i * 2 },
        { role: 'assistant', content: [{ type: 'text', text: `History answer ${i}` }], timestamp: 1_700_000_000_001 + i * 2 },
      );
    }
    await harness.sessionIndex.saveMessages(conversationId, settledRows);

    const jsdom = setupJsdomGlobals(harness.baseUrl);
    cleanups.push(() => jsdom.cleanup());
    if (!jsdom.dom.window.requestAnimationFrame) {
      jsdom.dom.window.requestAnimationFrame = globalThis.requestAnimationFrame;
      jsdom.dom.window.cancelAnimationFrame = globalThis.cancelAnimationFrame;
    }
    const probe = installRenderProbe();
    cleanups.push(() => probe.uninstall());

    // Forward Bearer auth for real SessionManager.loadToolCallDetail HTTP calls inside JSDOM.
    const origFetch = globalThis.fetch;
    let lazyHttpCallCount = 0;
    globalThis.fetch = (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.startsWith(harness.baseUrl)) {
        if (url.includes('/tool-calls/')) {
          lazyHttpCallCount += 1;
        }
        const headers = new Headers(init?.headers);
        if (!headers.has('Authorization')) {
          headers.set('Authorization', `Bearer ${harness.token}`);
        }
        return origFetch(input, { ...init, headers });
      }
      return origFetch(input, init);
    };
    cleanups.push(() => {
      globalThis.fetch = origFetch;
    });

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
    const { AssistantStepsBlock } = await vi.importActual<{
      readonly AssistantStepsBlock: ReactType.ComponentType<Record<string, unknown>>;
    }>(join(repoRoot, 'web/src/features/chat/messages/assistant-steps-block.tsx'));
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
    const { clearToolCallDetailCache } = await vi.importActual<{
      readonly clearToolCallDetailCache: () => void;
    }>(join(repoRoot, 'web/src/features/chat/session/session-manager.ts'));
    const { messages: getI18nMessages } = await vi.importActual<{
      readonly messages: (lang: 'en') => { readonly chat: Record<string, unknown> };
    }>(join(repoRoot, 'web/src/i18n/messages.ts'));

    clearToolCallDetailCache();
    const uiSettled: WebMessage[] = Array.from({ length: 10 }, (_, i) => ({
      role: i % 2 === 0 ? 'user' : 'assistant',
      content: [{ type: 'text', text: i % 2 === 0 ? `History step ${i >> 1}` : `History answer ${i >> 1}` }],
      renderKey: `s1-settled-${i}`,
      timestamp: 1_700_000_000_000 + i,
    }));

    useChatSessionStore.getState().initSessionSnapshot(conversationId, {
      ...defaultSessionMeta(),
      historyStatus: 'ready',
      messages: uiSettled,
      hasMore: false,
      streamingMsg: null,
      progress: null,
      taskPlan: null,
      sending: false,
      streaming: true,
    });
    useChatSessionStore.getState().mutateSessionStreaming(conversationId, (msg) => {
      msg.renderKey = 's1-active';
      msg.timestamp = 1_700_000_000_500;
      msg.content = [{ type: 'text', text: 'Running build...' }];
    });

    const root = createRoot(jsdom.container);
    cleanups.push(async () => {
      await React.act(async () => {
        root.unmount();
      });
      clearToolCallDetailCache();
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
        reasoningLevel: 'on',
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

    const runId = `run-s1-${crypto.randomUUID()}`;
    const readToolId = `tc-read-${crypto.randomUUID()}`;
    const buildToolId = `tc-build-${crypto.randomUUID()}`;
    const grepToolId = `tc-grep-${crypto.randomUUID()}`;
    const runTopic = `run:${runId}`;
    const outputTopic = `tool-output:${runId}:${buildToolId}`;

    const compactWs = await openMeasuredWsClient({
      baseUrl: harness.baseUrl,
      token: harness.token,
      subscriptions: [{ topic: runTopic, view: 'compact' }],
    });
    cleanups.push(() => compactWs.close());
    const expandWs = await connectRawWs(harness.baseUrl, harness.token, {
      subscriptions: [{ topic: runTopic }],
    });
    cleanups.push(async () => {
      await expandWs.close().catch(() => {});
    });

    const compactBaseline = compactWs.totals();
    const fullBuildOutput = `BUILD-OUTPUT-START\n${'B'.repeat(200 * 1024)}\nBUILD-OUTPUT-END`;

    let releaseSecondBatch!: () => void;
    const secondBatchGate = new Promise<void>((r) => {
      releaseSecondBatch = r;
    });

    const turnPromise = harness.runScriptedTurn({
      conversationId,
      runId,
      content: 'build project',
      handler: async function* () {
        yield {
          type: 'tool_execution_start',
          toolCallId: readToolId,
          toolName: 'read_file',
          args: { path: 'package.json' },
        } as unknown as ProcessDirectStreamEvent;
        yield {
          type: 'tool_execution_end',
          toolCallId: readToolId,
          toolName: 'read_file',
          isError: false,
          result: { content: [{ type: 'text', text: '{"name":"xopc"}' }], details: {} },
        } as unknown as ProcessDirectStreamEvent;

        yield {
          type: 'tool_execution_start',
          toolCallId: buildToolId,
          toolName: 'exec_command',
          args: { cmd: 'pnpm build' },
        } as unknown as ProcessDirectStreamEvent;

        for (let i = 0; i < 200; i += 1) {
          yield buildExecUpdateEvent(buildToolId, `STEP1-${String(i).padStart(4, '0')}:${'X'.repeat(500)}\n`);
        }
        await secondBatchGate;
        for (let i = 200; i < 400; i += 1) {
          yield buildExecUpdateEvent(buildToolId, `STEP2-${String(i).padStart(4, '0')}:${'Y'.repeat(500)}\n`);
        }
        yield buildExecEndEvent(buildToolId, fullBuildOutput);

        yield {
          type: 'tool_execution_start',
          toolCallId: grepToolId,
          toolName: 'grep',
          args: { pattern: 'BUILD-OUTPUT-END' },
        } as unknown as ProcessDirectStreamEvent;
        yield {
          type: 'tool_execution_end',
          toolCallId: grepToolId,
          toolName: 'grep',
          isError: false,
          result: { content: [{ type: 'text', text: '1 match' }], details: {} },
        } as unknown as ProcessDirectStreamEvent;

        const msg = { role: 'assistant', content: [{ type: 'text', text: 'Build succeeded.' }] };
        yield { type: 'message_start', message: msg } as unknown as ProcessDirectStreamEvent;
        yield {
          type: 'message_update',
          message: msg,
          assistantMessageEvent: { type: 'text_delta', delta: 'Build succeeded.' },
        } as unknown as ProcessDirectStreamEvent;
        yield { type: 'message_end', message: msg } as unknown as ProcessDirectStreamEvent;
      },
    });

    await expandWs.waitForEvent(
      (msg) => msg.kind === 'realtime.event' && msg.payload.topic === runTopic && msg.payload.event === 'tool_start',
    );
    // Simulate mid-stream Expand on buildToolId, wait for coalesced live frame, then Collapse.
    expandWs.subscribe([{ topic: outputTopic }]);
    const firstFrame = await expandWs.waitForEvent<{ readonly text?: string; readonly running?: boolean }>(
      (msg) => msg.kind === 'realtime.event' && msg.payload.topic === outputTopic,
    );
    expect(firstFrame.data?.text).toContain('STEP1-');

    probe.reset();
    await React.act(async () => {
      useChatSessionStore.getState().mutateSessionStreaming(conversationId, (msg) => {
        msg.content = [{ type: 'text', text: 'Build output live stream active...' }];
      });
    });
    await actWaitUntil(
      React,
      () => (jsdom.container.textContent ?? '').includes('Build output live stream active...'),
      5_000,
      'Scenario 1 live delta revealed',
    );

    expandWs.unsubscribe([outputTopic]);
    await new Promise<void>((r) => setTimeout(r, 40));
    releaseSecondBatch();

    await compactWs.waitForFrame(
      (msg) => msg.kind === 'realtime.event' && msg.payload.topic === runTopic && msg.payload.event === 'run_end',
    );
    await turnPromise;

    const compactDelta = compactWs.deltaSince(compactBaseline);
    expect(compactDelta.decodedBytes).toBeLessThan(20 * 1024);
    expect(compactDelta.wireBytes).toBeLessThan(8 * 1024);

    // Ensure settled rows & MessageList had 0 re-renders during streaming update.
    const streamSnap = probe.snapshot();
    expect(jsdom.container.textContent).toContain('Build output live stream active...');
    expect(streamSnap.byComponent.MessageList ?? 0).toBe(0);
    expect(streamSnap.byComponent.ConnectedMessageBubble ?? 0).toBe(0);
    expect(streamSnap.byComponent.ChatMarkdownView ?? 0).toBeGreaterThanOrEqual(1);

    // Save completed turn & verify cold reload budget + stripped /messages + /history.
    await harness.sessionIndex.saveMessages(conversationId, [
      ...settledRows,
      { role: 'user', content: 'build project', timestamp: 1_700_000_000_500 },
      {
        role: 'assistant',
        content: [
          { type: 'toolCall', id: readToolId, name: 'read_file', arguments: { path: 'package.json' } },
          { type: 'toolCall', id: buildToolId, name: 'exec_command', arguments: { cmd: 'pnpm build' } },
          { type: 'toolCall', id: grepToolId, name: 'grep', arguments: { pattern: 'BUILD-OUTPUT-END' } },
        ],
        timestamp: 1_700_000_000_501,
      },
      {
        role: 'toolResult',
        toolCallId: readToolId,
        toolName: 'read_file',
        content: [{ type: 'text', text: '{"name":"xopc"}' }],
        details: {},
        isError: false,
        timestamp: 1_700_000_000_502,
      },
      {
        role: 'toolResult',
        toolCallId: buildToolId,
        toolName: 'exec_command',
        content: [{ type: 'text', text: fullBuildOutput }],
        details: { command: 'pnpm build', exitCode: 0, aggregatedOutput: fullBuildOutput },
        isError: false,
        timestamp: 1_700_000_000_503,
      },
      {
        role: 'toolResult',
        toolCallId: grepToolId,
        toolName: 'grep',
        content: [{ type: 'text', text: '1 match' }],
        details: {},
        isError: false,
        timestamp: 1_700_000_000_504,
      },
      { role: 'assistant', content: [{ type: 'text', text: 'Build succeeded.' }], timestamp: 1_700_000_000_505 },
    ]);

    const authHeaders = { Authorization: `Bearer ${harness.token}` };
    const coldMessages = await measureHttpGet({
      url: `${harness.baseUrl}/api/sessions/${conversationId}/messages`,
      headers: authHeaders,
    });
    const coldHistory = await measureHttpGet({
      url: `${harness.baseUrl}/api/sessions/${conversationId}/history`,
      headers: authHeaders,
    });
    expect(coldMessages.status).toBe(200);
    expect(coldMessages.contentEncoding).toBe('gzip');
    expect(coldMessages.decodedBodyBytes).toBeLessThan(64 * 1024);
    expect(coldMessages.wireBytes).toBeLessThan(32 * 1024);
    expect(Buffer.from(coldMessages.decodedBody).toString('utf8')).not.toContain('BUILD-OUTPUT-START');
    expect(coldHistory.status).toBe(200);
    expect(coldHistory.decodedBodyBytes).toBeLessThan(64 * 1024);
    expect(coldHistory.wireBytes).toBeLessThan(32 * 1024);

    // Render AssistantStepsBlock for cold-loaded stripped tools and verify real lazy HTTP load + cache reuse.
    const chatLocale = getI18nMessages('en').chat as Record<string, unknown>;
    const workLog = {
      items: [
        { type: 'tool_use', id: readToolId, toolCallId: readToolId, name: 'read_file', input: { path: 'package.json' }, status: 'done' },
        { type: 'tool_use', id: buildToolId, toolCallId: buildToolId, name: 'exec_command', input: { cmd: 'pnpm build' }, status: 'done' },
      ],
      active: false,
      status: 'completed',
      compact: false,
      expandedByDefault: false,
      startedAt: 1_000,
      durationMs: 1_000,
    };

    await React.act(async () => {
      root.render(
        React.createElement(
          MemoryRouter,
          null,
          React.createElement(
            ExtensionProvider,
            null,
            React.createElement(AssistantStepsBlock, {
              conversationId,
              workLog,
              simplified: false,
              toolLabels: {
                input: chatLocale.toolInput,
                output: chatLocale.toolOutput,
                noOutput: chatLocale.noOutput,
              },
              stepLabels: {
                thoughts: chatLocale.thoughts,
                thoughtsStreaming: chatLocale.thoughtsStreaming,
                searchedWeb: chatLocale.stepSearchedWeb,
                searchedMemory: chatLocale.stepSearchedMemory,
                searchedCode: chatLocale.stepSearchedCode,
                searched: chatLocale.stepSearched,
                readFile: chatLocale.stepReadFile,
                stepDetails: chatLocale.stepDetails,
                runCommand: chatLocale.stepRunCommand,
                listDirectory: chatLocale.stepListDirectory,
                writeFile: chatLocale.stepWriteFile,
                editFile: chatLocale.stepEditFile,
                openUrl: chatLocale.stepOpenUrl,
                fetchUrl: chatLocale.stepFetchUrl,
                unknownTool: chatLocale.stepUnknownTool,
                rawThinking: chatLocale.rawThinking,
                toolError: chatLocale.toolError,
                toolActivity: chatLocale.toolActivity,
                runningActions: chatLocale.stepsClusterIng,
                memoryActivity: chatLocale.memoryActivity,
              },
              clusterLabels: { ing: chatLocale.stepsClusterIng },
              cardLabels: chatLocale.toolCard,
            }),
          ),
        ),
      );
    });

    const drawerBtn = jsdom.container.querySelector('button[aria-expanded]') as HTMLButtonElement | null;
    expect(drawerBtn).not.toBeNull();
    await React.act(async () => {
      drawerBtn!.click();
    });

    const targetDetails = Array.from(jsdom.container.querySelectorAll('details')).at(-1) as HTMLDetailsElement | undefined;
    expect(targetDetails).toBeDefined();

    probe.reset();
    await React.act(async () => {
      targetDetails!.open = true;
      targetDetails!.dispatchEvent(new Event('toggle'));
      await new Promise<void>((r) => setTimeout(r, 50));
    });

    await waitUntil(() => (jsdom.container.textContent ?? '').includes('BUILD-OUTPUT-START'), 5_000, 'lazy detail rendered');
    expect(lazyHttpCallCount).toBe(1);

    // Collapse and re-open -> reuses in-memory cache with 0 extra HTTP calls.
    await React.act(async () => {
      targetDetails!.open = false;
      targetDetails!.dispatchEvent(new Event('toggle'));
    });
    await React.act(async () => {
      targetDetails!.open = true;
      targetDetails!.dispatchEvent(new Event('toggle'));
    });
    expect(lazyHttpCallCount).toBe(1);

    const lazySnap = probe.snapshot();
    expect(lazySnap.byComponent.AssistantStepsBlock ?? 0).toBe(0);
    expect(lazySnap.byComponent.StepRow ?? 0).toBeLessThanOrEqual(6);
  });

  // ── Scenario 2: F4, F5, F6 ───────────────────────────────────────────────
  it('Scenario 2 (F4, F5, F6): multi-turn deployment workflow pausing on request_secret(file), 0o600 injection, resume & 24h sweep cleanup', async () => {
    const ctx = await bootEmbeddedSecretHarness((req, index) => {
      if (index === 0) {
        return {
          toolCalls: [
            {
              id: 'call_s2_search',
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
              id: 'call_s2_file_secret',
              name: 'request_secret',
              arguments: {
                label: 'Production Registry Key',
                reason: 'Stage temporary 24h credentials file for deployment.',
                delivery: 'file',
              },
            },
          ],
        };
      }
      return { content: 'Deployment staged and verified using 24h secret file.' };
    });
    cleanups.push(ctx.cleanup);

    const logCapture = ctx.harness.captureLogs('debug');
    const { conversationId } = await ctx.harness.createSeededSession({ name: 'Scenario 2 File Secret Sweep' });
    const { ws, priorRunEndedCount } = await startAndWaitForSuspendedTurn(
      ctx,
      conversationId,
      'Deploy to production using temporary secret file',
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
    const pendingReq = listRes.data.requests[0]!;
    expect(validateSecretRequestView(pendingReq).ok).toBe(true);
    expect(pendingReq.delivery).toBe('file');
    expect(pendingReq.status).toBe('pending');

    const jsdom = setupJsdomGlobals();
    cleanups.push(() => jsdom.cleanup());
    const SecretRequestCard = await loadWebSecretCardComponent();
    const React = await import('react');
    const mounted = await mountWithRenderProbe(
      React.createElement(SecretRequestCard, {
        request: pendingReq,
        onSubmit: async (body: unknown) => {
          const postRes = await ctx.harness.fetchJson<{
            readonly ok: boolean;
            readonly request: SecretRequestView;
          }>(`/api/secret-requests/${pendingReq.requestId}/responses`, {
            method: 'POST',
            body: JSON.stringify(body),
          });
          expect([200, 202]).toContain(postRes.status);
          expect(postRes.data.request.status).toBe('saved');
          return { ok: true as const };
        },
      }),
    );
    cleanups.push(() => mounted.unmount());

    expect(mounted.container.textContent).toMatch(/24[\s-]*hour/i);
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
    expect(Array.from(mounted.container.querySelectorAll<HTMLInputElement>('input:not([hidden])')).every((inp) => inp.value === '')).toBe(true);

    await waitForResumedTurnCompletion(ctx, ws, conversationId, priorRunEndedCount);

    expect(ctx.llm.requests.length).toBe(3);
    const secretFilePath = extractStateDirFilePath(ctx.llm.requests.at(-1)?.body.messages ?? [], ctx.harness.stateDir);
    expect(secretFilePath).not.toBeNull();
    const resolvedFilePath = secretFilePath!;
    expect(statSync(dirname(resolvedFilePath)).mode & 0o777).toBe(0o700);
    expect(statSync(resolvedFilePath).mode & 0o777).toBe(0o600);
    expect(readFileSync(resolvedFilePath, 'utf8')).toBe(LONG_CANARY);
    expect(readdirSync(dirname(resolvedFilePath)).some((n) => n.includes('.partial'))).toBe(false);

    for (const table of ['transcript_entries', 'session_clarification_waits', 'session_inputs', 'session_secret_requests']) {
      const rows = ctx.harness.db.prepare(`SELECT * FROM ${table}`).all();
      assertZeroCanaryLeak(`sqlite:${table}`, rows, [LONG_CANARY]);
    }
    assertZeroCanaryLeak('llm.requests', ctx.llm.requests, [LONG_CANARY]);
    assertZeroCanaryLeak('pino.logs', logCapture.stop(), [LONG_CANARY]);

    // Simulate >24h elapsed and sweep expired staging artifacts.
    const sweeper = new SecretRequests({
      rootDir: join(ctx.harness.stateDir, 'secrets'),
      now: () => Date.now() + 25 * 60 * 60 * 1000,
    });
    const sweepResult = await sweeper.sweepExpired();
    expect(sweepResult.removedFiles).toBeGreaterThanOrEqual(1);
    expect(existsSync(resolvedFilePath)).toBe(false);
  });

  // ── Scenario 3: F4, F5, F6 ───────────────────────────────────────────────
  it('Scenario 3 (F4, F5, F6): op:// password manager unlock retry under steering + zero-leak audit', async () => {
    const binDir = mkdtempSync(join(tmpdir(), 'xopc-s3-op-'));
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

    let phaseASecretRequested = false;
    let phaseBSecretRequested = false;
    const ctx = await bootEmbeddedSecretHarness((req, index) => {
      const hasSecretTool = (req.body.tools ?? []).some(
        (t) => (t.function?.name ?? t.name) === 'request_secret',
      );
      if (!hasSecretTool) {
        return {
          toolCalls: [
            {
              id: `call_s3_search_${index}`,
              name: 'tool_search',
              arguments: { query: 'request_secret', limit: 1 },
            },
          ],
        };
      }
      if (!phaseASecretRequested) {
        phaseASecretRequested = true;
        return {
          toolCalls: [
            {
              id: 'call_s3_op_phase_a',
              name: 'request_secret',
              arguments: {
                label: 'Vault Credential',
                reason: 'Read credential from 1Password CLI',
                delivery: 'tool',
                supportsReference: true,
              },
            },
          ],
        };
      }
      if (index === 2) {
        return { content: 'Vault credential accepted.' };
      }
      if (!phaseBSecretRequested) {
        phaseBSecretRequested = true;
        return {
          toolCalls: [
            {
              id: 'call_s3_op_phase_b',
              name: 'request_secret',
              arguments: {
                label: 'Secondary Vault Credential',
                reason: 'Verify steering cancels pending secret request',
                delivery: 'tool',
                supportsReference: true,
              },
            },
          ],
        };
      }
      return { content: 'Follow-up steering command completed without secret.' };
    });
    cleanups.push(ctx.cleanup);

    const logCapture = ctx.harness.captureLogs('debug');
    const { conversationId } = await ctx.harness.createSeededSession({ name: 'Scenario 3 Op Unlock + Steering' });

    // Phase A: op:// locked -> 422 reference_unreadable -> unlock -> 200 saved -> resume.
    const { ws, priorRunEndedCount } = await startAndWaitForSuspendedTurn(
      ctx,
      conversationId,
      'Run task needing vault credential',
      cleanups,
    );

    const listRes = await ctx.harness.fetchJson<{ readonly requests: readonly SecretRequestView[] }>(
      `/api/sessions/${conversationId}/secret-requests`,
    );
    expect(listRes.status).toBe(200);
    expect(listRes.data.requests.length).toBeGreaterThan(0);
    const req = listRes.data.requests[0]!;

    const jsdom = setupJsdomGlobals();
    cleanups.push(() => jsdom.cleanup());
    const SecretRequestCard = await loadWebSecretCardComponent();
    const React = await import('react');

    writeFileSync(flagPath, '1', 'utf8');
    let lastError: string | undefined;
    let currentRequest = req;
    let submitPromise: Promise<{ readonly ok: true } | { readonly ok: false; readonly error: string }> | null = null;

    const mounted = await mountWithRenderProbe(
      React.createElement(SecretRequestCard, {
        request: currentRequest,
        onSubmit: (body: unknown) => {
          const pending = (async () => {
            const postRes = await ctx.harness.fetchJson<{
              readonly ok?: boolean;
              readonly request?: SecretRequestView;
              readonly error?: { readonly code?: string; readonly message?: string };
            }>(`/api/secret-requests/${req.requestId}/responses`, {
              method: 'POST',
              body: JSON.stringify(body),
            });
            if (postRes.status >= 400) {
              lastError = `${postRes.data.error?.code ?? 'error'}: ${postRes.data.error?.message ?? 'failed'}`;
              return { ok: false as const, error: lastError };
            }
            lastError = undefined;
            if (postRes.data.request) {
              currentRequest = postRes.data.request;
            }
            return { ok: true as const };
          })();
          submitPromise = pending;
          return pending;
        },
      }),
    );
    cleanups.push(() => mounted.unmount());

    const sourceTrigger = mounted.container.querySelector(
      'button[aria-label^="Secret source"]',
    ) as HTMLButtonElement | null;
    expect(sourceTrigger).not.toBeNull();
    await mounted.act(async () => {
      sourceTrigger!.click();
    });
    const refOption = Array.from(document.querySelectorAll('button')).find((b) =>
      /1password/i.test(b.textContent ?? ''),
    );
    expect(refOption).toBeDefined();
    await mounted.act(async () => {
      refOption!.click();
    });

    const submitRef = async (): Promise<void> => {
      submitPromise = null;
      const refInput = mounted.container.querySelector('input:not([hidden])') as HTMLInputElement | null;
      expect(refInput).not.toBeNull();
      await mounted.act(() => {
        setControlledInputValue(refInput!, OP_REFERENCE);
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
    };

    await submitRef();
    await waitUntil(() => lastError !== undefined, 5_000, 'reference_unreadable error from POST');
    expect(lastError).toContain('reference_unreadable');

    await mounted.render(
      React.createElement(SecretRequestCard, {
        request: currentRequest,
        submitError: lastError,
        onSubmit: (body: unknown) => {
          const pending = (async () => {
            const postRes = await ctx.harness.fetchJson<{
              readonly ok: boolean;
              readonly request: SecretRequestView;
            }>(`/api/secret-requests/${req.requestId}/responses`, {
              method: 'POST',
              body: JSON.stringify(body),
            });
            expect([200, 202]).toContain(postRes.status);
            currentRequest = postRes.data.request;
            return { ok: true as const };
          })();
          submitPromise = pending;
          return pending;
        },
      }),
    );
    await waitUntil(
      () => (mounted.container.querySelector('[role="alert"]')?.textContent ?? '').includes('reference_unreadable'),
      5_000,
      '[role="alert"] with reference_unreadable',
    );
    expect(mounted.container.querySelector('[role="alert"]')?.textContent).toContain('reference_unreadable');

    // Unlock vault & retry -> succeeds cleanly.
    rmSync(flagPath, { force: true });
    await submitRef();
    await waitUntil(() => currentRequest.status === 'saved', 5_000, 'currentRequest.status to become saved');
    expect(currentRequest.status).toBe('saved');
    expect(Array.from(mounted.container.querySelectorAll<HTMLInputElement>('input:not([hidden])')).every((inp) => inp.value === '')).toBe(true);

    await waitForResumedTurnCompletion(ctx, ws, conversationId, priorRunEndedCount, 3);

    // Phase B: Second suspended request_secret turn -> steering input cancels pending card cleanly.
    const phaseBPriorEndedBaseline = countAgentRunEnded(ws, conversationId);
    const turn2 = await startEmbeddedTurn(ctx.harness, conversationId, 'Request secondary vault credential');
    ws.subscribe([{ topic: `run:${turn2.runId}`, afterSeq: 0 }]);

    const turn2RunEnd = await ws.waitForEvent<{
      readonly status?: string;
      readonly payload?: { readonly status?: string };
    }>(
      (msg) =>
        msg.kind === 'realtime.event'
        && msg.payload.topic === `run:${turn2.runId}`
        && msg.payload.event === 'run_end',
      15_000,
    );
    expect(turn2RunEnd.data?.payload?.status ?? turn2RunEnd.data?.status).toBe('suspended');
    await waitUntil(
      () => countAgentRunEnded(ws, conversationId) > phaseBPriorEndedBaseline,
      5_000,
      `agent.run.ended for suspended run ${turn2.runId}`,
    );
    const phaseBPriorEnded = countAgentRunEnded(ws, conversationId);

    const listPhaseB = await ctx.harness.fetchJson<{ readonly requests: readonly SecretRequestView[] }>(
      `/api/sessions/${conversationId}/secret-requests`,
    );
    expect(listPhaseB.status).toBe(200);
    const pendingReqB = listPhaseB.data.requests.find(
      (r) => r.status === 'pending' && r.requestId !== req.requestId,
    );
    expect(pendingReqB).toBeDefined();

    const steerRes = await ctx.harness.fetchJson(`/api/sessions/${conversationId}/inputs`, {
      method: 'POST',
      body: JSON.stringify({
        kind: 'append',
        clientMessageId: `steer-${crypto.randomUUID()}`,
        expectedTranscriptId: turn2.transcriptId,
        configVersion: turn2.configVersion,
        delivery: 'steer',
        input: { content: 'Cancel secret prompt and verify deployment health' },
        origin: { type: 'system', source: 'cli' },
      }),
    });
    expect(steerRes.status).toBe(202);

    await waitUntil(
      () =>
        ws.frames().some((f) => {
          if (f.kind !== 'realtime.event') return false;
          if (f.payload.topic !== `session:${conversationId}` || f.payload.event !== 'secret_request') return false;
          const payload = f.payload.data as { readonly requestId?: string; readonly status?: string } | undefined;
          return payload?.requestId === pendingReqB!.requestId && payload?.status === 'cancelled';
        }),
      5_000,
      'WS secret_request cancelled event',
    );

    const listAfterSteer = await ctx.harness.fetchJson<{ readonly requests: readonly SecretRequestView[] }>(
      `/api/sessions/${conversationId}/secret-requests`,
    );
    expect(listAfterSteer.status).toBe(200);
    expect(listAfterSteer.data.requests.find((r) => r.requestId === pendingReqB!.requestId)?.status).toBe('cancelled');

    const lateRes = await ctx.harness.fetchJson<{
      readonly ok: boolean;
      readonly error?: { readonly code?: string };
    }>(`/api/secret-requests/${pendingReqB!.requestId}/responses`, {
      method: 'POST',
      body: JSON.stringify({ action: 'save', value: LONG_CANARY }),
    });
    expect(lateRes.status).toBe(409);
    expect(lateRes.data.ok).toBe(false);
    expect(lateRes.data.error?.code).toBe('agent_stopped');

    await waitForResumedTurnCompletion(ctx, ws, conversationId, phaseBPriorEnded, 5);

    for (const table of ['transcript_entries', 'session_clarification_waits', 'session_inputs', 'session_secret_requests']) {
      const rows = ctx.harness.db.prepare(`SELECT * FROM ${table}`).all();
      assertZeroCanaryLeak(`sqlite:${table}`, rows, [LONG_CANARY, OP_REFERENCE]);
    }
    const msgsRes = await ctx.harness.fetchJson(`/api/sessions/${conversationId}/messages`);
    const histRes = await ctx.harness.fetchJson(`/api/sessions/${conversationId}/history`);
    assertZeroCanaryLeak('http:/messages', msgsRes.data, [LONG_CANARY, OP_REFERENCE]);
    assertZeroCanaryLeak('http:/history', histRes.data, [LONG_CANARY, OP_REFERENCE]);
    assertZeroCanaryLeak('ws.frames', ws.frames(), [LONG_CANARY, OP_REFERENCE]);
    assertZeroCanaryLeak('llm.requests', ctx.llm.requests, [LONG_CANARY, OP_REFERENCE]);
    assertZeroCanaryLeak('pino.logs', logCapture.stop(), [LONG_CANARY, OP_REFERENCE]);
  });

  // ── Scenario 4: F1, F7 ───────────────────────────────────────────────────
  it('Scenario 4 (F1, F7): iOS foreground resume after silent-socket blackhole + concurrent HTTP 500 ticket/health failure during active tool stream', async () => {
    const harness = await createGatewayHarness();
    const proxy = await createFaultWsProxy(harness.baseUrl);
    cleanups.push(async () => {
      await proxy.close();
      await harness.close();
    });

    const { conversationId } = await harness.createSeededSession({ name: 'Scenario 4 iOS Foreground + Tool Stream' });
    const runId = `run-s4-${crypto.randomUUID()}`;
    const toolCallId = `tc-s4-${crypto.randomUUID()}`;
    const runTopic = `run:${runId}`;
    const outputTopic = `tool-output:${runId}:${toolCallId}`;

    const observedToolText: string[] = [];
    const observedToolSeqs: number[] = [];
    const observedRunEvents: Array<{ readonly event: string; readonly seq: number }> = [];

    const client = createRealtimeClientAdapter(proxy.baseUrl, harness.token, {
      clientId: `ios-device-${crypto.randomUUID()}`,
      clientKind: 'mobile',
      onEvent: (event) => {
        if (event.topic === outputTopic) {
          observedToolSeqs.push(event.seq);
          const data = event.data as { readonly text?: string };
          if (data.text) observedToolText.push(data.text);
        } else if (event.topic === runTopic) {
          observedRunEvents.push({ event: event.event, seq: event.seq });
        }
      },
    });
    cleanups.push(() => client.disconnect());

    client.subscribe(runTopic);
    client.connect();
    await waitUntil(
      () => client.getTransportState().phase === 'connected' && client.getSubscriptionState(runTopic)?.status === 'live',
      8_000,
      'initial iOS RealtimeClient connected',
    );

    let releaseAfterHttpCheck!: () => void;
    const httpGate = new Promise<void>((r) => {
      releaseAfterHttpCheck = r;
    });
    let releaseAfterBlackhole!: () => void;
    const blackholeGate = new Promise<void>((r) => {
      releaseAfterBlackhole = r;
    });

    const turnPromise = harness.runScriptedTurn({
      conversationId,
      runId,
      content: 'stream build output to ios client',
      handler: async function* () {
        yield {
          type: 'tool_execution_start',
          toolCallId,
          toolName: 'exec_command',
          args: { cmd: 'xcodebuild test' },
        } as unknown as ProcessDirectStreamEvent;
        yield buildExecUpdateEvent(toolCallId, 'IOS-PHASE-1\n');
        await httpGate;
        yield buildExecUpdateEvent(toolCallId, 'IOS-PHASE-2-DURING-BLACKHOLE\n');
        await blackholeGate;
        yield buildExecUpdateEvent(toolCallId, 'IOS-PHASE-3-FINAL\n');
        yield buildExecEndEvent(toolCallId, 'IOS-PHASE-1\nIOS-PHASE-2-DURING-BLACKHOLE\nIOS-PHASE-3-FINAL\n');
      },
    });

    await waitUntil(() => observedRunEvents.some((e) => e.event === 'tool_start'), 5_000, 'tool_start on iOS client');
    client.subscribe(outputTopic);
    await waitUntil(() => observedToolText.some((t) => t.includes('IOS-PHASE-1')), 5_000, 'IOS-PHASE-1 bypass frame');

    // Phase A: HTTP /api/health & /api/realtime/tickets 500 must NOT tear down healthy live WS.
    proxy.setHttpFault('/api/health', { status: 500 });
    proxy.setHttpFault('/api/realtime/tickets', { status: 500 });
    const faultedBefore = proxy.getStats().httpFaulted;

    proxy.setWsMode({ kind: 'blackhole', direction: 'client-to-server' });
    client.wakeup('application-active-probe');
    await waitUntil(() => proxy.getStats().httpFaulted > faultedBefore, 3_000, 'checkHost hit HTTP 500');
    proxy.setWsMode({ kind: 'pass' });

    expect(client.getTransportState().phase).toBe('connected');
    expect(proxy.getStats().wsUpgrades).toBe(1);
    releaseAfterHttpCheck();

    // Phase B: Silent-socket blackhole on server->client + transient ticket 500 during foreground resume.
    proxy.clearHttpFaults();
    proxy.setHttpFault('/api/realtime/tickets', { status: 500, remaining: 1 });
    proxy.setWsMode({ kind: 'blackhole', direction: 'server-to-client' });

    client.wakeup('application-active-long');
    await proxy.waitForWsUpgrades(2, 10_000);

    proxy.setWsMode({ kind: 'pass' });
    await waitUntil(
      () =>
        client.getTransportState().phase === 'connected'
        && client.getSubscriptionState(runTopic)?.status === 'live'
        && client.getSubscriptionState(outputTopic)?.status === 'live',
      8_000,
      'iOS client reconnected and live after blackhole + transient ticket 500',
    );

    releaseAfterBlackhole();
    await waitUntil(
      () => observedRunEvents.some((e) => e.event === 'run_end') && observedToolText.some((t) => t.includes('IOS-PHASE-3-FINAL')),
      8_000,
      'final tool-output and run_end delivered',
    );
    await turnPromise;

    for (let i = 1; i < observedToolSeqs.length; i += 1) {
      expect(observedToolSeqs[i]!).toBeGreaterThan(observedToolSeqs[i - 1]!);
    }
    expect(client.getCursor(runTopic)).toBeGreaterThanOrEqual(3);
    expect(client.getCursor(outputTopic)).toBeGreaterThanOrEqual(1);
  });

  // ── Scenario 5: F2, F5, F8, R5 ───────────────────────────────────────────
  it('Scenario 5 (F2, F5, F8, R5): cross-Agent Handoff with truncated history, xopc.sessions.read pagination, secret isolation & R5 preservation', async () => {
    const ctx = await bootEmbeddedSecretHarness(
      (req, index) => {
        if (index === 0) {
          return {
            toolCalls: [
              {
                id: 'call_s5_search',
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
                id: 'call_s5_secret',
                name: 'request_secret',
                arguments: {
                  label: 'Audit Secret',
                  reason: 'Confirm secret does not cross handoff boundary',
                  delivery: 'tool',
                },
              },
            ],
          };
        }
        return { content: 'Secret audited safely.' };
      },
      {
        agentCatalog: {
          agents: [
            { id: 'main', enabled: true, profile: { name: 'Main' } },
            { id: 'coder', enabled: true, profile: { name: 'Coder' } },
            { id: 'reviewer', enabled: true, profile: { name: 'Reviewer' } },
          ],
        },
      },
    );
    cleanups.push(ctx.cleanup);

    // 1. Verify R5 agent catalog & Web ChatAgentSelector + Handoff banner artifacts intact.
    const agentsRes = await ctx.harness.fetchJson<{
      readonly ok: boolean;
      readonly payload?: { readonly agents?: ReadonlyArray<{ readonly id: string }> };
    }>('/api/agents');
    expect(agentsRes.status).toBe(200);
    const agentIds = (agentsRes.data.payload?.agents ?? []).map((a) => a.id);
    expect(agentIds).toEqual(expect.arrayContaining(['main', 'coder', 'reviewer']));

    for (const rel of [
      'web/src/features/chat/agent-selection/chat-agent-selector.tsx',
      'web/src/features/chat/agent-selection/agent-handoff-dialog.tsx',
      'web/src/features/chat/agent-selection/session-handoff-banner.tsx',
    ]) {
      expect(existsSync(join(repoRoot, rel)), `Missing R5 file: ${rel}`).toBe(true);
    }

    const jsdom = setupJsdomGlobals(ctx.harness.baseUrl);
    const probe = installRenderProbe();
    try {
      const React = await import('react');
      const { createRoot } = await import('react-dom/client');
      const { ChatAgentSelector } = await vi.importActual<{
        readonly ChatAgentSelector: ReactType.ComponentType<Record<string, unknown>>;
      }>(join(repoRoot, 'web/src/features/chat/agent-selection/chat-agent-selector.tsx'));
      const selectorRoot = createRoot(jsdom.container);
      try {
        await React.act(async () => {
          selectorRoot.render(
            React.createElement(ChatAgentSelector, {
              items: [
                { id: 'main', name: 'Main' },
                { id: 'coder', name: 'Coder' },
                { id: 'reviewer', name: 'Reviewer' },
              ],
              value: 'main',
              placeholder: 'Select agent',
              searchPlaceholder: 'Search agents',
              noMatches: 'No agents',
              variant: 'composer',
              contentSide: 'top',
              contentAlign: 'start',
              onChange: () => {},
            }),
          );
        });
        expect(jsdom.container.querySelector('[data-chat-agent-selector-trigger]')).not.toBeNull();
      } finally {
        await React.act(async () => {
          selectorRoot.unmount();
        });
      }
    } finally {
      probe.uninstall();
      jsdom.cleanup();
    }

    // 2. F2 + F8: Seed 25 turns + 10,500-char entry + 55 KiB tool outputs, strip /messages, handoff A -> B -> C, paginate via MCP.
    const { conversationId: convA } = await ctx.harness.createSeededSession({ name: 'Scenario 5 Handoff Source', agentId: 'main' });
    const longEntryText = Array.from({ length: 210 }, (_, i) => `[SEG-${String(i).padStart(3, '0')}:${'W'.repeat(40)}]`).join('');
    expect(longEntryText.length).toBeGreaterThanOrEqual(10_500);

    const rowsA: unknown[] = [
      { role: 'user', content: longEntryText, timestamp: 1_700_000_000_000 },
      {
        role: 'assistant',
        content: [{ type: 'toolCall', id: 'tc-s5-big', name: 'exec_command', arguments: { cmd: 'cat report.txt' } }],
        timestamp: 1_700_000_000_001,
      },
      {
        role: 'toolResult',
        toolCallId: 'tc-s5-big',
        toolName: 'exec_command',
        content: [{ type: 'text', text: `S5-TOOL-START-${'T'.repeat(55 * 1024)}` }],
        details: { exitCode: 0 },
        isError: false,
        timestamp: 1_700_000_000_002,
      },
      { role: 'assistant', content: [{ type: 'text', text: 'Initial report inspected.' }], timestamp: 1_700_000_000_003 },
    ];
    for (let i = 1; i <= 24; i += 1) {
      rowsA.push(
        { role: 'user', content: `Handoff history turn ${i}: ${'U'.repeat(1_600)}`, timestamp: 1_700_000_000_100 + i * 2 },
        { role: 'assistant', content: [{ type: 'text', text: `Reply ${i}: ${'A'.repeat(1_600)}` }], timestamp: 1_700_000_000_101 + i * 2 },
      );
    }
    await ctx.harness.sessionIndex.saveMessages(convA, rowsA);

    const strippedA = await ctx.harness.fetchJson(`/api/sessions/${convA}/messages`);
    expect(strippedA.status).toBe(200);
    expect(JSON.stringify(strippedA.data)).not.toContain('S5-TOOL-START');

    const snapshotA = loadCompactionSourceSnapshot(convA);
    expect(snapshotA).not.toBeNull();
    const targetEntryId = snapshotA!.entries[0]!.entryId;

    const hop1 = await ctx.harness.fetchJson<{ readonly conversationId: string; readonly targetAgentId: string }>(
      `/api/sessions/${convA}/handoff`,
      { method: 'POST', body: JSON.stringify({ targetAgentId: 'coder' }) },
    );
    expect(hop1.status).toBe(201);
    expect(hop1.data.targetAgentId).toBe('coder');
    const convB = hop1.data.conversationId;
    await ctx.harness.sessionIndex.saveMessages(convB, [
      { role: 'user', content: 'Coder follow-up review', timestamp: 1_700_000_005_000 },
      { role: 'assistant', content: [{ type: 'text', text: 'Coder completed step' }], timestamp: 1_700_000_005_001 },
    ]);

    const hop2 = await ctx.harness.fetchJson<{ readonly conversationId: string; readonly targetAgentId: string }>(
      `/api/sessions/${convB}/handoff`,
      { method: 'POST', body: JSON.stringify({ targetAgentId: 'reviewer' }) },
    );
    expect(hop2.status).toBe(201);
    expect(hop2.data.targetAgentId).toBe('reviewer');
    const convC = hop2.data.conversationId;

    const dispatcher = new CapabilityDispatcher();
    registerSessionTools(dispatcher, () => ctx.harness.config);
    for (const [id, tool] of Object.entries(mcpSessionTools)) {
      dispatcher.exposeToMcp(id, tool);
    }
    const serverC = createCapabilityMcpServer(makeMcpBridgeClient(dispatcher, convC));
    const clientC = new Client({ name: 's5-reviewer-c', version: '1.0.0' });
    const [st, ct] = InMemoryTransport.createLinkedPair();
    await serverC.connect(st);
    await clientC.connect(ct);
    cleanups.push(async () => {
      await clientC.close();
      await serverC.close();
    });

    await clientC.listTools();
    let offset: number | null = 0;
    let reassembled = '';
    let pageCount = 0;
    while (offset !== null) {
      const page = await clientC.callTool({
        name: 'xopc_sessions_read',
        arguments: { conversationId: convA, entryId: targetEntryId, textOffset: offset, maxChars: 4_000 },
      });
      expect(page.isError).not.toBe(true);
      const entry = (page.structuredContent as {
        readonly entry?: { readonly text: string; readonly nextTextOffset: number | null };
      }).entry;
      expect(entry).toBeDefined();
      reassembled += entry!.text;
      offset = entry!.nextTextOffset;
      pageCount += 1;
    }
    expect(pageCount).toBeGreaterThanOrEqual(3);
    expect(reassembled).toBe(longEntryText);

    // 3. F5: Secret isolation across handoff boundary via request_secret -> POST /responses -> POST /handoff.
    const { conversationId: secretConv } = await ctx.harness.createSeededSession({ name: 'Scenario 5 Secret Source', agentId: 'main' });
    const { ws, priorRunEndedCount } = await startAndWaitForSuspendedTurn(
      ctx,
      secretConv,
      'Authenticate before handoff',
      cleanups,
    );
    const listRes = await ctx.harness.fetchJson<{ readonly requests: readonly SecretRequestView[] }>(
      `/api/sessions/${secretConv}/secret-requests`,
    );
    expect(listRes.status).toBe(200);
    expect(listRes.data.requests.length).toBeGreaterThan(0);

    const saveRes = await ctx.harness.fetchJson(`/api/secret-requests/${listRes.data.requests[0]!.requestId}/responses`, {
      method: 'POST',
      body: JSON.stringify({ action: 'save', value: LONG_CANARY }),
    });
    expect([200, 202]).toContain(saveRes.status);
    await waitForResumedTurnCompletion(ctx, ws, secretConv, priorRunEndedCount);

    const secretHop = await ctx.harness.fetchJson<{ readonly conversationId: string }>(`/api/sessions/${secretConv}/handoff`, {
      method: 'POST',
      body: JSON.stringify({ targetAgentId: 'coder' }),
    });
    expect(secretHop.status).toBe(201);
    const secretChildId = secretHop.data.conversationId;

    const secretSnapshot = loadCompactionSourceSnapshot(secretConv);
    const portable = buildPortableSessionHandoff({
      sourceConversationId: secretConv,
      sourceTranscriptId: secretSnapshot!.transcriptId,
      sourceSessionName: 'Scenario 5 Secret Source',
      sourceAgentId: 'main',
      sourceAgentName: 'Main',
      targetConversationId: secretChildId,
      targetAgentId: 'coder',
      targetAgentName: 'Coder',
      entries: secretSnapshot!.entries,
    });
    assertZeroCanaryLeak('s5.handoff.prompt', portable?.externalPromptBlock ?? '', [LONG_CANARY]);

    const serverSecretChild = createCapabilityMcpServer(makeMcpBridgeClient(dispatcher, secretChildId));
    const clientSecretChild = new Client({ name: 's5-secret-child', version: '1.0.0' });
    const [ss, cs] = InMemoryTransport.createLinkedPair();
    await serverSecretChild.connect(ss);
    await clientSecretChild.connect(cs);
    cleanups.push(async () => {
      await clientSecretChild.close();
      await serverSecretChild.close();
    });

    await clientSecretChild.listTools();
    const secretAncestorRead = await clientSecretChild.callTool({
      name: 'xopc_sessions_read',
      arguments: { conversationId: secretConv, includeToolCalls: true },
    });
    expect(secretAncestorRead.isError).not.toBe(true);
    assertZeroCanaryLeak('s5.xopc_sessions_read', secretAncestorRead.structuredContent, [LONG_CANARY]);
  });

  // ── Scenario 6: F1, F2, F3, F4, F7, F9 ───────────────────────────────────
  it('Scenario 6 (F1, F2, F3, F4, F7, F9): combined high-throughput workload with 10 historical turns, WS reconnect, secret pause/resume, transfer & Fiber gates', async () => {
    const streamHarness = await createGatewayHarness();
    cleanups.push(() => streamHarness.close());

    const { conversationId: streamConvId } = await streamHarness.createSeededSession({ name: 'Scenario 6 High-Throughput Stream' });
    const histRows: unknown[] = [];
    for (let i = 0; i < 10; i += 1) {
      const tcId = `tc-s6-hist-${i}`;
      histRows.push(
        { role: 'user', content: `Historical workload turn ${i}`, timestamp: 1_700_000_000_000 + i * 10 },
        {
          role: 'assistant',
          content: [{ type: 'toolCall', id: tcId, name: 'mcp_query', arguments: { turn: i } }],
          timestamp: 1_700_000_000_001 + i * 10,
        },
        {
          role: 'toolResult',
          toolCallId: tcId,
          toolName: 'mcp_query',
          content: [{ type: 'text', text: `S6-HIST-${i}-${'H'.repeat(100 * 1024)}` }],
          details: { raw: 'H'.repeat(100 * 1024) },
          isError: false,
          timestamp: 1_700_000_000_002 + i * 10,
        },
        { role: 'assistant', content: [{ type: 'text', text: `Historical summary ${i}` }], timestamp: 1_700_000_000_003 + i * 10 },
      );
    }
    await streamHarness.sessionIndex.saveMessages(streamConvId, histRows);

    // 1. F2 + F3: Cold-load 1 MB historical session under HTTP gzip budget.
    const coldProbe = await measureHttpGet({
      url: `${streamHarness.baseUrl}/api/sessions/${streamConvId}/messages`,
      headers: { Authorization: `Bearer ${streamHarness.token}` },
    });
    expect(coldProbe.status).toBe(200);
    expect(coldProbe.contentEncoding).toBe('gzip');
    expect(coldProbe.decodedBodyBytes).toBeLessThan(64 * 1024);
    expect(coldProbe.wireBytes).toBeLessThan(32 * 1024);
    expect(Buffer.from(coldProbe.decodedBody).toString('utf8')).not.toContain('S6-HIST-3-');

    // 2. F1 + F3: High-frequency live exec_command bypass under permessage-deflate compact WS budget.
    const runId = `run-s6-live-${crypto.randomUUID()}`;
    const cmdId = `tc-s6-cmd-${crypto.randomUUID()}`;
    const runTopic = `run:${runId}`;
    const compactWs = await openMeasuredWsClient({
      baseUrl: streamHarness.baseUrl,
      token: streamHarness.token,
      subscriptions: [{ topic: runTopic, view: 'compact' }],
    });
    cleanups.push(() => compactWs.close());
    const wsBaseline = compactWs.totals();

    await streamHarness.runScriptedTurn({
      conversationId: streamConvId,
      runId,
      content: 'run noisy acceptance job',
      handler: async function* () {
        yield {
          type: 'tool_execution_start',
          toolCallId: cmdId,
          toolName: 'exec_command',
          args: { cmd: 'npm run verify' },
        } as unknown as ProcessDirectStreamEvent;
        for (let i = 0; i < 600; i += 1) {
          yield buildExecUpdateEvent(cmdId, `S6-CHUNK-${i}-${'Q'.repeat(256)}\n`);
        }
        yield buildExecEndEvent(cmdId, 'S6 build completed');
        const msg = { role: 'assistant', content: [{ type: 'text', text: 'Acceptance step 1 done.' }] };
        yield { type: 'message_start', message: msg } as unknown as ProcessDirectStreamEvent;
        yield {
          type: 'message_update',
          message: msg,
          assistantMessageEvent: { type: 'text_delta', delta: 'Acceptance step 1 done.' },
        } as unknown as ProcessDirectStreamEvent;
        yield { type: 'message_end', message: msg } as unknown as ProcessDirectStreamEvent;
      },
    });
    await compactWs.waitForFrame(
      (msg) => msg.kind === 'realtime.event' && msg.payload.topic === runTopic && msg.payload.event === 'run_end',
    );
    const wsDelta = compactWs.deltaSince(wsBaseline);
    expect(wsDelta.wireBytes).toBeLessThan(8 * 1024);
    expect(coldProbe.wireBytes + wsDelta.wireBytes).toBeLessThan(40 * 1024);

    // 3. F9: React Fiber render gate across 10 settled rows + streaming updates.
    const jsdom = setupJsdomGlobals(streamHarness.baseUrl);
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

    const settledUi: WebMessage[] = Array.from({ length: 10 }, (_, i) => ({
      role: i % 2 === 0 ? 'user' : 'assistant',
      content: [{ type: 'text', text: `Scenario 6 settled ${i}` }],
      renderKey: `s6-settled-${i}`,
      timestamp: 1_700_000_000_000 + i,
    }));

    useChatSessionStore.getState().initSessionSnapshot(streamConvId, {
      ...defaultSessionMeta(),
      historyStatus: 'ready',
      messages: settledUi,
      hasMore: false,
      streamingMsg: null,
      progress: null,
      taskPlan: null,
      sending: false,
      streaming: true,
    });
    useChatSessionStore.getState().mutateSessionStreaming(streamConvId, (msg) => {
      msg.renderKey = 's6-active';
      msg.timestamp = 1_700_000_000_500;
      msg.content = [{ type: 'text', text: 'Streaming...' }];
    });

    const root = createRoot(jsdom.container);
    cleanups.push(async () => {
      await React.act(async () => {
        root.unmount();
      });
      useChatSessionStore.getState().clearSession(streamConvId);
    });

    const noopListRef = (): void => {};
    function StreamingShell(): ReactType.JSX.Element {
      const slice = useChatSessionShell(streamConvId);
      const list = slice
        ? slice.streamingMsg
          ? [...slice.messages, slice.streamingMsg]
          : slice.messages
        : [];
      return React.createElement(MessageList, {
        messages: list,
        conversationId: streamConvId,
        streaming: slice?.streaming ?? false,
        progress: slice?.progress ?? null,
        reasoningLevel: 'on',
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

    probe.reset();
    for (let i = 1; i <= 5; i += 1) {
      await React.act(async () => {
        useChatSessionStore.getState().mutateSessionStreaming(streamConvId, (msg) => {
          msg.content = [{ type: 'text', text: `Acceptance step ${i} live delta` }];
        });
      });
    }
    await actWaitUntil(
      React,
      () => (jsdom.container.textContent ?? '').includes('Acceptance step 5 live delta'),
      5_000,
      'Scenario 6 Acceptance step 5 live delta',
    );
    const renderSnap = probe.snapshot();
    expect(jsdom.container.textContent).toContain('Acceptance step 5 live delta');
    expect(renderSnap.byComponent.MessageList ?? 0).toBe(0);
    expect(renderSnap.byComponent.ConnectedMessageBubble ?? 0).toBe(0);
    expect(renderSnap.byComponent.ChatMarkdownView ?? 0).toBeGreaterThanOrEqual(1);

    // 4. F4 + F7: Embedded request_secret pause -> WS reconnect through FaultWsProxy -> save -> resume + zero-leak.
    const secretCtx = await bootEmbeddedSecretHarness((req, index) => {
      if (index === 0) {
        return {
          toolCalls: [
            {
              id: 'call_s6_search',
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
              id: 'call_s6_secret',
              name: 'request_secret',
              arguments: { label: 'Acceptance Key', reason: 'Final gate secret', delivery: 'tool' },
            },
          ],
        };
      }
      return { content: 'Scenario 6 completed with secret isolation and reconnect.' };
    });
    cleanups.push(secretCtx.cleanup);

    const proxy = await createFaultWsProxy(secretCtx.harness.baseUrl);
    cleanups.push(() => proxy.close());

    const { conversationId: secretConvId } = await secretCtx.harness.createSeededSession({ name: 'Scenario 6 Secret + Reconnect' });
    const sessionTopic = `session:${secretConvId}`;
    const rcEvents: string[] = [];
    const rc = createRealtimeClientAdapter(proxy.baseUrl, secretCtx.harness.token, {
      onEvent: (ev) => {
        rcEvents.push(ev.event);
      },
    });
    cleanups.push(() => rc.disconnect());
    rc.subscribe(sessionTopic);
    rc.connect();
    await waitUntil(
      () => rc.getTransportState().phase === 'connected' && rc.getSubscriptionState(sessionTopic)?.status === 'live',
      8_000,
      'Scenario 6 RealtimeClient connected',
    );

    // Verify reconnect recovery before triggering secret pause.
    proxy.closeActiveWs(1012, 'Scenario 6 reconnect test');
    await waitUntil(
      () =>
        proxy.getStats().wsUpgrades >= 2
        && rc.getTransportState().phase === 'connected'
        && rc.getSubscriptionState(sessionTopic)?.status === 'live',
      8_000,
      'Scenario 6 RealtimeClient reconnected',
    );

    const { ws, priorRunEndedCount } = await startAndWaitForSuspendedTurn(
      secretCtx,
      secretConvId,
      'Finalize with secret key',
      cleanups,
    );
    const listRes = await secretCtx.harness.fetchJson<{ readonly requests: readonly SecretRequestView[] }>(
      `/api/sessions/${secretConvId}/secret-requests`,
    );
    expect(listRes.status).toBe(200);
    expect(listRes.data.requests.length).toBeGreaterThan(0);

    const saveRes = await secretCtx.harness.fetchJson(`/api/secret-requests/${listRes.data.requests[0]!.requestId}/responses`, {
      method: 'POST',
      body: JSON.stringify({ action: 'save', value: LONG_CANARY }),
    });
    expect([200, 202]).toContain(saveRes.status);
    await waitForResumedTurnCompletion(secretCtx, ws, secretConvId, priorRunEndedCount);

    assertZeroCanaryLeak('s6.llm.requests', secretCtx.llm.requests, [LONG_CANARY]);
    assertZeroCanaryLeak('s6.ws.frames', ws.frames(), [LONG_CANARY]);
  });
});
