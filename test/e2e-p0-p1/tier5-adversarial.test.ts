import crypto from 'node:crypto';
import { lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { Socket } from 'node:net';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AgentTool } from '@earendil-works/pi-agent-core';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { CapabilityDescriptor, SecretRequestView } from '@xopcai/gateway-contract';
import { REALTIME_CAPABILITIES, REALTIME_PROTOCOL_VERSION, parseServerRealtimeMessage } from '@xopcai/realtime-protocol';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { WebSocket as WebSocketType } from 'ws';
import { normalizeChatMessages } from '../../packages/browser-ext/src/sidepanel/chat-message-model.ts';
import {
  RealtimeClient,
  type RealtimeTicket,
  type RealtimeWebSocket,
} from '../../packages/realtime-client/src/index.ts';
import { executeToolWithProtection } from '../../src/agent/tools/executor.ts';
import { CapabilityDispatcher } from '../../src/capabilities/runtime/dispatcher.ts';
import { ChatStreamMapper } from '../../src/gateway/chat-stream/mapper.ts';
import { createCapabilityMcpServer } from '../../src/mcp/capability-server.ts';
import { mcpSessionTools, registerSessionTools } from '../../src/mcp/session-tools.ts';
import { RealtimeBroker } from '../../src/realtime/broker.ts';
import { RealtimeRuntime } from '../../src/realtime/runtime.ts';
import { MAX_FINISHED_TOOLS, ToolOutputHub, type ToolOutputFrame } from '../../src/realtime/tool-output-hub.ts';
import {
  SecretRequests,
  SecretResolver,
  secretFileBasename,
  secretStoreName,
  type SecretProviderDriver,
} from '../../src/secrets/index.ts';
import { buildPortableSessionHandoff } from '../../src/session/handoff-context.ts';
import {
  cancelActiveSecretRequests,
  createSecretRequest,
  listSecretRequests,
} from '../../src/storage/sqlite/secret-request-repository.ts';
import { loadCompactionSourceSnapshot } from '../../src/storage/sqlite/transcript-repository.ts';
import {
  clearRuntimeSecretsForTests,
  redactSensitiveOutput,
} from '../../src/utils/logger/redact.ts';
import { assertZeroCanaryLeak } from './helpers/client-parity.ts';
import { createGatewayHarness } from './helpers/gateway-harness.ts';
import { connectRawWs, wrapNodeWebSocketForRealtime } from './helpers/ws-client.ts';

const { WebSocket } = createRequire(import.meta.url)('ws') as typeof import('ws');

class FakeSocket implements RealtimeWebSocket {
  readyState = 0;
  onopen: ((event: unknown) => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  onclose: ((event: { code?: number; reason?: string }) => void) | null = null;
  sent: string[] = [];
  closeCode?: number;
  closeReason?: string;

  send(data: string): void {
    this.sent.push(data);
  }

  close(code?: number, reason?: string): void {
    this.readyState = 3;
    this.closeCode = code;
    this.closeReason = reason;
  }

  open(): void {
    this.readyState = 1;
    this.onopen?.({});
  }
}

function serverEnvelope(kind: string, payload: object): string {
  return JSON.stringify({
    protocolVersion: REALTIME_PROTOCOL_VERSION,
    messageId: crypto.randomUUID(),
    kind,
    sentAt: Date.now(),
    payload,
  });
}

function issuedTicket(): RealtimeTicket {
  return {
    ticket: 't'.repeat(32),
    realtime: {
      minVersion: REALTIME_PROTOCOL_VERSION,
      maxVersion: REALTIME_PROTOCOL_VERSION,
      capabilities: REALTIME_CAPABILITIES,
    },
  };
}

function makePendingSecretView(overrides: Partial<SecretRequestView> = {}): SecretRequestView {
  const now = Date.now();
  return {
    requestId: `req-t5-${crypto.randomUUID()}`,
    conversationId: `conv-t5-${crypto.randomUUID()}`,
    runId: `run-t5-${crypto.randomUUID()}`,
    toolCallId: `tc-t5-${crypto.randomUUID()}`,
    label: 'Tier 5 Secret',
    reason: 'Adversarial verification',
    delivery: 'tool',
    status: 'pending',
    supportsReference: true,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

function makeMcpBridgeClient(
  dispatcher: CapabilityDispatcher,
  conversationId: string,
): {
  readonly getJson: <T>(path: string, signal?: AbortSignal) => Promise<T>;
  readonly postJson: <T>(path: string, body: unknown, signal?: AbortSignal) => Promise<T>;
} {
  const context = {
    principalId: 'mcp:e2e-tier5-bridge',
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

function waitForWsOpen(ws: WebSocketType): Promise<void> {
  return new Promise((resolve, reject) => {
    ws.once('open', resolve);
    ws.once('error', reject);
  });
}

function createWsCollector(ws: WebSocketType) {
  const queued: ReturnType<typeof parseServerRealtimeMessage>[] = [];
  const waiters: Array<(msg: ReturnType<typeof parseServerRealtimeMessage>) => void> = [];
  ws.on('message', (data) => {
    const parsed = parseServerRealtimeMessage(JSON.parse(data.toString()));
    const waiter = waiters.shift();
    if (waiter) waiter(parsed);
    else queued.push(parsed);
  });
  return {
    next: () => {
      const item = queued.shift();
      return item
        ? Promise.resolve(item)
        : new Promise<ReturnType<typeof parseServerRealtimeMessage>>((resolve) => waiters.push(resolve));
    },
  };
}

describe('Tier 5: White-Box Adversarial Hardening', () => {
  const cleanups: Array<() => Promise<void> | void> = [];

  afterEach(async () => {
    clearRuntimeSecretsForTests();
    while (cleanups.length > 0) {
      await cleanups.pop()!();
    }
  });

  // 1. F7.T5.1
  it('F7.T5.1: RealtimeClient ignores stale recoverable realtime.gap after rapid subscribe supersede without rolling back cursor', async () => {
    const sockets: FakeSocket[] = [];
    const gaps: unknown[] = [];
    const client = new RealtimeClient({
      clientId: 't5-f7-1',
      clientKind: 'web',
      getWebSocketUrl: () => 'ws://gateway/realtime',
      issueTicket: async () => issuedTicket(),
      createWebSocket: () => {
        const s = new FakeSocket();
        sockets.push(s);
        return s;
      },
      onGap: (gap) => {
        gaps.push(gap);
      },
    });
    cleanups.push(() => client.disconnect());

    client.connect();
    await vi.waitFor(() => expect(sockets).toHaveLength(1));
    sockets[0]!.open();
    sockets[0]!.onmessage?.({
      data: serverEnvelope('realtime.ready', {
        connectionId: crypto.randomUUID(),
        heartbeatIntervalMs: 15_000,
        heartbeatTimeoutMs: 45_000,
      }),
    });

    const topic = 'run:supersede-gap';
    client.subscribe(topic, 0);
    client.subscribe(topic, 120);
    expect(client.getCursor(topic)).toBe(120);

    // SubGen=1 server ack + recoverable gap must both be rejected by subGen fencing.
    sockets[0]!.onmessage?.({
      data: serverEnvelope('realtime.subscribed', { topic, cursor: 100 }),
    });
    sockets[0]!.onmessage?.({
      data: serverEnvelope('realtime.gap', {
        topic,
        requestedSeq: 0,
        earliestSeq: 101,
        recoverable: true,
      }),
    });

    expect(gaps).toHaveLength(0);
    expect(client.getCursor(topic)).toBe(120);
    expect(client.getSubscriptionState(topic)?.status).toBe('synchronizing');

    // SubGen=2 ack promotes cleanly to live.
    sockets[0]!.onmessage?.({
      data: serverEnvelope('realtime.subscribed', { topic, cursor: 120 }),
    });
    expect(client.getCursor(topic)).toBe(120);
    expect(client.getSubscriptionState(topic)?.status).toBe('live');
  });

  // 2. F7.T5.2
  it('F7.T5.2: RealtimeClient unsubscribe clears cursor and pendingSubscribeAcks so fresh re-subscribe omits stale afterSeq', async () => {
    const sockets: FakeSocket[] = [];
    const client = new RealtimeClient({
      clientId: 't5-f7-2',
      clientKind: 'web',
      getWebSocketUrl: () => 'ws://gateway/realtime',
      issueTicket: async () => issuedTicket(),
      createWebSocket: () => {
        const s = new FakeSocket();
        sockets.push(s);
        return s;
      },
    });
    cleanups.push(() => client.disconnect());

    client.connect();
    await vi.waitFor(() => expect(sockets).toHaveLength(1));
    sockets[0]!.open();
    sockets[0]!.onmessage?.({
      data: serverEnvelope('realtime.ready', {
        connectionId: crypto.randomUUID(),
        heartbeatIntervalMs: 15_000,
        heartbeatTimeoutMs: 45_000,
      }),
    });

    const topic = 'session:re-sub-test';
    client.subscribe(topic);
    sockets[0]!.onmessage?.({
      data: serverEnvelope('realtime.subscribed', { topic, cursor: 42 }),
    });
    expect(client.getCursor(topic)).toBe(42);

    client.unsubscribe(topic);
    expect(client.getCursor(topic)).toBeUndefined();

    client.subscribe(topic);
    const frame = JSON.parse(sockets[0]!.sent.at(-1)!) as {
      kind: string;
      payload: { subscriptions: Array<{ topic: string; afterSeq?: number }> };
    };
    expect(frame.kind).toBe('realtime.subscribe');
    expect(frame.payload.subscriptions[0]).toEqual({ topic });
    expect('afterSeq' in frame.payload.subscriptions[0]!).toBe(false);
  });

  // 3. F5.T5.1
  it('F5.T5.1: executeToolWithProtection scrubs secrets inside Error.cause, AggregateError.errors, and error.stderr when outer message/stack omit secret', async () => {
    const canary = 'CANARY-CAUSE-SECRET-987654';
    const ref = 'secret-ref:0123456789abcdef0123456789abcdef';
    const consumeSecretRef = vi.fn(async () => canary);

    const tool = {
      name: 'exec_command',
      description: 'runs command',
      parameters: { type: 'object', properties: {} },
      execute: async () => {
        const inner = new Error(`upstream auth failed with ${canary}`);
        const nested = new Error(`nested error ${canary}`);
        const agg = new AggregateError([nested], 'request failed', { cause: inner }) as AggregateError & {
          stderr?: string;
        };
        agg.stderr = `stderr: ${canary}`;
        throw agg;
      },
    } as unknown as AgentTool<any, any>;

    let caught: unknown;
    try {
      await executeToolWithProtection(
        tool,
        'tc-t5-cause',
        { cmd: 'curl', token: ref },
        undefined,
        undefined,
        {
          consumeSecretRef,
          getSecretConversationId: () => 'conv-t5-cause',
          enableRetry: false,
        },
      );
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(AggregateError);
    const errObj = caught as AggregateError & { stderr?: string; cause?: Error };
    expect(errObj.message).toBe('request failed');
    expect(errObj.stderr).toBe('stderr: [REDACTED]');
    expect(errObj.cause?.message).toBe('upstream auth failed with [REDACTED]');
    expect((errObj.errors[0] as Error).message).toBe('nested error [REDACTED]');
    assertZeroCanaryLeak('executor.error', errObj, [canary]);
    assertZeroCanaryLeak('executor.cause.stack', errObj.cause?.stack ?? '', [canary]);
  });

  // 4. F5.T5.2
  it('F5.T5.2: SecretResolver.resolveSingle does not retain plaintext in cache and SecretRequests.answer uses per-request locks', async () => {
    const rootDir = mkdtempSync(join(tmpdir(), 'xopc-t5-secret-lock-'));
    cleanups.push(() => rmSync(rootDir, { recursive: true, force: true }));

    let unlocked = true;
    const ephemeralDriver: SecretProviderDriver = {
      id: 'ephemeral_vault',
      kind: 'ephemeral_vault',
      label: 'EphemeralVault',
      referencePlaceholder: 'ev://a/b',
      isReference: (ref) => ref.startsWith('ev://'),
      read: async (refs) => refs.map(() => (unlocked ? 'op-secret-canary-v1' : undefined)),
    };
    const resolverOnly = new SecretResolver({ drivers: [ephemeralDriver] });
    expect(await resolverOnly.resolveSingle({ provider: 'ephemeral_vault', reference: 'ev://item/token' })).toBe(
      'op-secret-canary-v1',
    );
    unlocked = false;
    expect(await resolverOnly.read([{ provider: 'ephemeral_vault', reference: 'ev://item/token' }])).toEqual([
      undefined,
    ]);

    let releasePendingRead!: (values: ReadonlyArray<string | undefined>) => void;
    const blockingDriver: SecretProviderDriver = {
      id: 'one_password',
      kind: '1password',
      label: '1Password',
      referencePlaceholder: 'op://vault/item/field',
      isReference: (ref) => ref.startsWith('op://'),
      read: () =>
        new Promise((resolve) => {
          releasePendingRead = resolve;
        }),
    };
    const store = new SecretRequests({
      rootDir,
      resolver: new SecretResolver({ drivers: [blockingDriver] }),
    });

    const reqA = makePendingSecretView({ requestId: 'req-a-slow', conversationId: 'conv-a' });
    const reqB = makePendingSecretView({ requestId: 'req-b-fast', conversationId: 'conv-b' });

    let aDone = false;
    const promiseA = store
      .answer({
        request: reqA,
        submission: { action: 'save', reference: { provider: 'one_password', reference: 'op://v/i/f' } },
        canUseReference: true,
        recordAnswer: ({ status }) => ({ ok: true, request: { ...reqA, status } }),
      })
      .finally(() => {
        aDone = true;
      });

    // Unrelated conv-b decline MUST resolve immediately without waiting on conv-a's pending driver read.
    const ansB = await store.answer({
      request: reqB,
      submission: { action: 'decline' },
      canUseReference: false,
      recordAnswer: ({ status }) => ({ ok: true, request: { ...reqB, status } }),
    });
    expect(ansB.status).toBe('declined');
    expect(aDone).toBe(false);

    releasePendingRead(['resolved-op-secret-t5']);
    const ansA = await promiseA;
    expect(ansA.status).toBe('saved');
    expect((store as unknown as { answerLocks: Map<string, unknown> }).answerLocks.size).toBe(0);
  });

  // 5. F4.T5.1
  it('F4.T5.1: SecretRequests.savePasted updates content atomically within 24h and sweepExpired removes dangling symlinks via lstat', async () => {
    const rootDir = mkdtempSync(join(tmpdir(), 'xopc-t5-save-pasted-'));
    cleanups.push(() => rmSync(rootDir, { recursive: true, force: true }));

    const now = 1_700_000_000_000;
    const store = new SecretRequests({ rootDir, now: () => now });

    const p1 = await store.savePasted({
      conversationId: 'conv-pasted-t5',
      requestNamespace: 'ns',
      requestKey: 'k1',
      value: 'FIRST_SECRET_CANARY_T5',
    });
    expect(readFileSync(p1, 'utf8')).toBe('FIRST_SECRET_CANARY_T5');
    expect(redactSensitiveOutput('FIRST_SECRET_CANARY_T5')).toBe('[REDACTED]');

    const p2 = await store.savePasted({
      conversationId: 'conv-pasted-t5',
      requestNamespace: 'ns',
      requestKey: 'k1',
      value: 'UPDATED_SECRET_CANARY_T5',
    });
    expect(p2).toBe(p1);
    expect(readFileSync(p2, 'utf8')).toBe('UPDATED_SECRET_CANARY_T5');
    expect(redactSensitiveOutput('FIRST_SECRET_CANARY_T5')).toBe('FIRST_SECRET_CANARY_T5');
    expect(redactSensitiveOutput('UPDATED_SECRET_CANARY_T5')).toBe('[REDACTED]');

    mkdirSync(store.filesDir, { recursive: true, mode: 0o700 });
    const danglingName = 'a'.repeat(32);
    const danglingPath = join(store.filesDir, danglingName);
    symlinkSync(join(rootDir, 'missing-target'), danglingPath);
    expect(lstatSync(danglingPath).isSymbolicLink()).toBe(true);

    const swept = await store.sweepExpired();
    expect(swept.removedFiles).toBe(1);
    expect(() => lstatSync(danglingPath)).toThrow();
  });

  // 6. F1.T5.1
  it('F1.T5.1: RealtimeRuntime scopes tool-output sequences per connection without interleaving and frees state on unsubscribe/close', async () => {
    const runtime = new RealtimeRuntime();
    const server: Server = createServer();
    server.on('upgrade', (req, sock, head) => {
      if (!runtime.handleUpgrade(req, sock as Socket, head)) sock.destroy();
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    cleanups.push(async () => {
      runtime.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    });

    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Expected TCP address');

    const runId = `run-t5-seq-${crypto.randomUUID()}`;
    const topic = `tool-output:${runId}:tc-1`;
    const ticketA = runtime.tickets.issue('client-a', 'web', { principalId: 'owner', scopes: ['sessions.read'] });
    const ticketB = runtime.tickets.issue('client-b', 'web', { principalId: 'owner', scopes: ['sessions.read'] });

    const wsA = new WebSocket(`ws://127.0.0.1:${address.port}/api/realtime/v1/ws`);
    const wsB = new WebSocket(`ws://127.0.0.1:${address.port}/api/realtime/v1/ws`);
    cleanups.push(() => {
      wsA.terminate();
      wsB.terminate();
    });
    await Promise.all([waitForWsOpen(wsA), waitForWsOpen(wsB)]);
    const colA = createWsCollector(wsA);
    const colB = createWsCollector(wsB);

    wsA.send(
      JSON.stringify({
        protocolVersion: REALTIME_PROTOCOL_VERSION,
        messageId: crypto.randomUUID(),
        kind: 'realtime.hello',
        sentAt: Date.now(),
        payload: { ticket: ticketA.ticket, clientId: 'client-a', clientKind: 'web', subscriptions: [{ topic }] },
      }),
    );
    wsB.send(
      JSON.stringify({
        protocolVersion: REALTIME_PROTOCOL_VERSION,
        messageId: crypto.randomUUID(),
        kind: 'realtime.hello',
        sentAt: Date.now(),
        payload: { ticket: ticketB.ticket, clientId: 'client-b', clientKind: 'web', subscriptions: [{ topic }] },
      }),
    );

    expect(await colA.next()).toMatchObject({ kind: 'realtime.ready' });
    expect(await colA.next()).toMatchObject({ kind: 'realtime.subscribed', payload: { topic, cursor: 0 } });
    expect(await colA.next()).toMatchObject({ kind: 'realtime.event', payload: { topic, seq: 1 } });

    expect(await colB.next()).toMatchObject({ kind: 'realtime.ready' });
    expect(await colB.next()).toMatchObject({ kind: 'realtime.subscribed', payload: { topic, cursor: 0 } });
    expect(await colB.next()).toMatchObject({ kind: 'realtime.event', payload: { topic, seq: 1 } });

    await new Promise<void>((r) => setTimeout(r, 120));
    runtime.toolOutputHub.append({ runId, toolCallId: 'tc-1', chunk: 'next-line\n' });

    expect(await colA.next()).toMatchObject({ kind: 'realtime.event', payload: { topic, seq: 2 } });
    expect(await colB.next()).toMatchObject({ kind: 'realtime.event', payload: { topic, seq: 2 } });

    // Unsubscribe wsA and re-subscribe: starts cleanly at cursor 0, seq 1 with no shared/leaked sequence map on runtime.
    wsA.send(
      JSON.stringify({
        protocolVersion: REALTIME_PROTOCOL_VERSION,
        messageId: crypto.randomUUID(),
        kind: 'realtime.unsubscribe',
        sentAt: Date.now(),
        payload: { topics: [topic] },
      }),
    );
    await new Promise<void>((r) => setTimeout(r, 30));
    wsA.send(
      JSON.stringify({
        protocolVersion: REALTIME_PROTOCOL_VERSION,
        messageId: crypto.randomUUID(),
        kind: 'realtime.subscribe',
        sentAt: Date.now(),
        payload: { subscriptions: [{ topic }] },
      }),
    );
    expect(await colA.next()).toMatchObject({ kind: 'realtime.subscribed', payload: { topic, cursor: 0 } });
    expect(await colA.next()).toMatchObject({ kind: 'realtime.event', payload: { topic, seq: 1 } });
    expect('toolOutputSequences' in (runtime as unknown as Record<string, unknown>)).toBe(false);
  });

  // 7. F1.T5.2
  it('F1.T5.2: RealtimeBroker routes non-exec_command tool_update with details.kind=command_output_delta into ToolOutputHub', async () => {
    const hub = new ToolOutputHub();
    cleanups.push(() => hub.close());
    const broker = new RealtimeBroker(undefined, undefined, hub);

    const runFrames: string[] = [];
    broker.subscribe('run:run-p2', 0, (ev) => runFrames.push(ev.payload.event));

    const hubFrames: ToolOutputFrame[] = [];
    hub.subscribe({ runId: 'run-p2', toolCallId: 'tc-p2' }, (frame) => hubFrames.push(frame));
    await Promise.resolve();
    await Promise.resolve();

    // Mapper without hub emits tool_update (no command_output_delta) for custom_runner.
    const mapper = new ChatStreamMapper({ runId: 'run-p2', conversationId: 'conv-p2', channel: 'webchat' });
    const mapped = mapper.map({
      type: 'tool_execution_update',
      toolCallId: 'tc-p2',
      toolName: 'custom_runner',
      partialResult: {
        content: [],
        details: { kind: 'command_output_delta', delta: 'SHOULD_NOT_BE_DROPPED\n' },
      },
    });
    expect(mapped.map((e) => e.type)).toEqual(['tool_update']);

    for (const ev of mapped) {
      broker.publish('run:run-p2', ev.type, ev);
    }
    await new Promise<void>((r) => setTimeout(r, 120));

    expect(runFrames).toEqual([]);
    expect(hubFrames.some((f) => f.text.includes('SHOULD_NOT_BE_DROPPED'))).toBe(true);
  });

  // 8. F1.T5.3
  it('F1.T5.3: ToolOutputHub.subscribe after MAX_FINISHED_TOOLS eviction settles cleanly with running: false', async () => {
    const hub = new ToolOutputHub();
    cleanups.push(() => hub.close());

    for (let i = 0; i <= MAX_FINISHED_TOOLS; i += 1) {
      hub.finish({ runId: 'run-evict', toolCallId: `tc-${i}`, finalOutput: `out-${i}` });
    }

    const evictedFrames: ToolOutputFrame[] = [];
    hub.subscribe({ runId: 'run-evict', toolCallId: 'tc-0' }, (frame) => evictedFrames.push(frame));
    await new Promise<void>((r) => setTimeout(r, 30));

    expect(evictedFrames).toHaveLength(1);
    expect(evictedFrames[0]).toMatchObject({
      kind: 'replace',
      text: '',
      truncated: false,
      running: false,
      runId: 'run-evict',
      toolCallId: 'tc-0',
    });

    // Also verify end-to-end over Gateway WS after finishRun on an unretained toolCallId.
    const harness = await createGatewayHarness();
    cleanups.push(() => harness.close());
    const finishedRunId = `run-t5-fin-${crypto.randomUUID()}`;
    harness.realtime.toolOutputHub.finishRun(finishedRunId);

    const ws = await connectRawWs(harness.baseUrl, harness.token, {
      subscriptions: [{ topic: `tool-output:${finishedRunId}:evicted-tc` }],
    });
    cleanups.push(() => ws.close().then(() => undefined));

    const frame = await ws.waitForEvent<{ readonly running: boolean; readonly text: string }>(
      (m) => m.kind === 'realtime.event' && m.payload.topic === `tool-output:${finishedRunId}:evicted-tc`,
    );
    expect(frame.data).toMatchObject({ kind: 'replace', text: '', running: false });
  });

  // 9. F2.T5.1
  it('F2.T5.1: browser-ext normalizeChatMessages treats { hasResult: false, isError: false, result: undefined } as running', () => {
    const normalized = normalizeChatMessages([
      {
        role: 'assistant',
        timestamp: 2000,
        content: '',
        toolCalls: [
          { id: 'tc-running', name: 'exec_command', hasResult: false, result: undefined, isError: false },
          { id: 'tc-done', name: 'read_file', hasResult: true, isError: false },
          { id: 'tc-err', name: 'exec_command', isError: true },
        ],
      },
    ]);

    expect(normalized[0]?.blocks).toMatchObject([
      { type: 'tool', toolCallId: 'tc-running', status: 'running' },
      { type: 'tool', toolCallId: 'tc-done', status: 'done', completedAt: 2000 },
      { type: 'tool', toolCallId: 'tc-err', status: 'error', completedAt: 2000 },
    ]);
    const runningBlock = normalized[0]?.blocks[0];
    expect(runningBlock && runningBlock.type === 'tool' ? runningBlock.completedAt : 'unexpected').toBeUndefined();
  });

  // 10. F2.T5.2
  it('F2.T5.2: GET /api/sessions/:key/history and /messages return 304 for RFC 9110 multi-ETag If-None-Match', async () => {
    const harness = await createGatewayHarness();
    cleanups.push(() => harness.close());
    const { conversationId } = await harness.createSeededSession({ name: 'T5 Multi ETag' });

    await harness.sessionIndex.saveMessages(conversationId, [
      { role: 'user', content: 'ping', timestamp: 1_700_000_000_000 },
      { role: 'assistant', content: [{ type: 'text', text: 'pong' }], timestamp: 1_700_000_000_001 },
    ]);

    const historyRes = await harness.fetchRaw(`/api/sessions/${conversationId}/history?limit=50`);
    expect(historyRes.status).toBe(200);
    const historyEtag = historyRes.headers.get('etag');
    expect(historyEtag).toBeTruthy();

    const historyMulti = await harness.fetchRaw(`/api/sessions/${conversationId}/history?limit=50`, {
      headers: { 'If-None-Match': `"stale-etag", ${historyEtag}` },
    });
    expect(historyMulti.status).toBe(304);

    const historyStar = await harness.fetchRaw(`/api/sessions/${conversationId}/history?limit=50`, {
      headers: { 'If-None-Match': '*' },
    });
    expect(historyStar.status).toBe(304);

    const messagesRes = await harness.fetchRaw(`/api/sessions/${conversationId}/messages`);
    expect(messagesRes.status).toBe(200);
    const messagesEtag = messagesRes.headers.get('etag');
    expect(messagesEtag).toBeTruthy();

    const messagesMulti = await harness.fetchRaw(`/api/sessions/${conversationId}/messages`, {
      headers: { 'If-None-Match': `"other-etag", ${messagesEtag}` },
    });
    expect(messagesMulti.status).toBe(304);

    const messagesWeak = await harness.fetchRaw(`/api/sessions/${conversationId}/messages`, {
      headers: { 'If-None-Match': `"other-etag", W/${messagesEtag!.replace(/^W\//, '')}` },
    });
    expect(messagesWeak.status).toBe(304);
  });

  // 11. R5.T5.1
  it('R5.T5.1: cross-Agent Handoff + xopc.sessions.read + concurrent cancel vs SecretRequests.answer race preserve zero secret leak and clean rollback', async () => {
    const harness = await createGatewayHarness({
      agentCatalog: {
        agents: [
          { id: 'main', enabled: true, profile: { name: 'Main' } },
          { id: 'coder', enabled: true, profile: { name: 'Coder' } },
        ],
      },
    });
    cleanups.push(() => harness.close());

    const { conversationId: convA } = await harness.createSeededSession({ name: 'R5.T5.1 Secret Cancel + Handoff' });
    const raceCanary = 'CANARY-R5-CANCEL-RACE-998877';

    // 1. Seed a pending file-delivery secret request on convA and race cancelActiveSecretRequests inside recordAnswer.
    const pendingReq = createSecretRequest({
      conversationId: convA,
      runId: 'run-r5-race',
      toolCallId: 'tc-r5-race',
      label: 'Race Secret',
      reason: 'Verify clean rollback on cancel race',
      delivery: 'file',
      supportsReference: false,
    });

    await expect(
      harness.secretRequests.answer({
        request: pendingReq,
        submission: { action: 'save', value: raceCanary },
        canUseReference: false,
        materializeFiles: true,
        recordAnswer: () => {
          cancelActiveSecretRequests(convA);
          return { ok: false, reason: 'agent_stopped' };
        },
      }),
    ).rejects.toMatchObject({ code: 'agent_stopped' });

    // Both .bin store entry and 0o600 delivery file must be rolled back, and runtime secret unregistered.
    expect(readdirSync(harness.secretRequests.storeDir).filter((f) => f.endsWith('.bin'))).toEqual([]);
    const targetRef = await harness.secretRequests.refFor({
      conversationId: convA,
      requestId: pendingReq.requestId,
    });
    expect(readdirSync(harness.secretRequests.filesDir)).not.toContain(secretFileBasename(targetRef));
    expect(readdirSync(harness.secretRequests.storeDir)).not.toContain(`${secretStoreName(targetRef)}.bin`);
    expect(redactSensitiveOutput(raceCanary)).toBe(raceCanary);
    expect(listSecretRequests(convA)[0]?.status).toBe('cancelled');

    // 2. Append safe tool output on convA and perform R5 cross-Agent Handoff -> convB.
    await harness.sessionIndex.saveMessages(convA, [
      { role: 'user', content: 'Deploy service safely', timestamp: 1_700_000_000_000 },
      {
        role: 'assistant',
        content: [{ type: 'toolCall', id: 'tc-safe-r5', name: 'exec_command', arguments: { cmd: 'echo ok' } }],
        timestamp: 1_700_000_000_001,
      },
      {
        role: 'toolResult',
        toolCallId: 'tc-safe-r5',
        toolName: 'exec_command',
        content: [{ type: 'text', text: 'SAFE-DEPLOY-LOG-OK' }],
        details: { exitCode: 0 },
        isError: false,
        timestamp: 1_700_000_000_002,
      },
      { role: 'assistant', content: [{ type: 'text', text: 'Ready for coder review.' }], timestamp: 1_700_000_000_003 },
    ]);

    const handoffRes = await harness.fetchJson<{ readonly conversationId: string }>(
      `/api/sessions/${convA}/handoff`,
      {
        method: 'POST',
        body: JSON.stringify({ targetAgentId: 'coder' }),
      },
    );
    expect(handoffRes.status).toBe(201);
    const convB = handoffRes.data.conversationId;

    const snapshotA = loadCompactionSourceSnapshot(convA);
    const portable = buildPortableSessionHandoff({
      sourceConversationId: convA,
      sourceTranscriptId: snapshotA!.transcriptId,
      sourceSessionName: 'R5.T5.1 Secret Cancel + Handoff',
      sourceAgentId: 'main',
      sourceAgentName: 'Main',
      targetConversationId: convB,
      targetAgentId: 'coder',
      targetAgentName: 'Coder',
      entries: snapshotA!.entries,
    });
    assertZeroCanaryLeak('handoff.portable', portable?.externalPromptBlock ?? '', [raceCanary, 'secret-ref:']);

    // 3. Descendant convB calls xopc.sessions.read(includeToolCalls=true) and sees safe tool output without secret leakage.
    const dispatcher = new CapabilityDispatcher();
    registerSessionTools(dispatcher, () => harness.config);
    for (const [id, tool] of Object.entries(mcpSessionTools)) {
      dispatcher.exposeToMcp(id, tool);
    }
    const serverB = createCapabilityMcpServer(makeMcpBridgeClient(dispatcher, convB));
    const clientB = new Client({ name: 't5-descendant-b', version: '1.0.0' });
    const [st, ct] = InMemoryTransport.createLinkedPair();
    await serverB.connect(st);
    await clientB.connect(ct);
    cleanups.push(async () => {
      await clientB.close();
      await serverB.close();
    });

    await clientB.listTools();
    const readRes = await clientB.callTool({
      name: 'xopc_sessions_read',
      arguments: { conversationId: convA, includeToolCalls: true },
    });
    expect(readRes.isError).not.toBe(true);
    expect(JSON.stringify(readRes.structuredContent)).toContain('SAFE-DEPLOY-LOG-OK');
    assertZeroCanaryLeak('mcp:xopc_sessions_read', readRes.structuredContent, [raceCanary, 'secret-ref:']);
  });

  // 12. F7.T5.3 (R2-Gap-1)
  it('F7.T5.3: live RealtimeRuntime + RealtimeClient fires onGap on genuine recoverable gap after realtime.subscribed', async () => {
    const runtime = new RealtimeRuntime();
    const server: Server = createServer();
    server.on('upgrade', (req, sock, head) => {
      if (!runtime.handleUpgrade(req, sock as Socket, head)) sock.destroy();
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    cleanups.push(async () => {
      runtime.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    });

    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Expected TCP address');

    const topic = `run:t5-live-gap-${crypto.randomUUID()}`;
    for (let i = 1; i <= 8005; i += 1) {
      runtime.broker.publish(topic, 'run.delta', { i });
    }

    const gaps: Array<{ topic: string; requestedSeq: number; earliestSeq: number; recoverable: boolean }> = [];
    const seenSeqs: number[] = [];
    const ticket = runtime.tickets.issue('t5-live-gap-client', 'web', {
      principalId: 'owner',
      scopes: ['agents.run', 'sessions.read'],
    });

    const client = new RealtimeClient({
      clientId: 't5-live-gap-client',
      clientKind: 'web',
      getWebSocketUrl: () => `ws://127.0.0.1:${address.port}/api/realtime/v1/ws`,
      issueTicket: async () => ({
        ticket: ticket.ticket,
        realtime: {
          minVersion: REALTIME_PROTOCOL_VERSION,
          maxVersion: REALTIME_PROTOCOL_VERSION,
          capabilities: [...REALTIME_CAPABILITIES],
        },
      }),
      createWebSocket: (url) => wrapNodeWebSocketForRealtime(url, false),
      onGap: (gap) => {
        gaps.push(gap);
      },
      onEvent: (ev) => {
        if (ev.topic === topic) {
          seenSeqs.push(ev.seq);
        }
      },
    });
    cleanups.push(() => client.disconnect());

    client.subscribe(topic, 0);
    client.connect();

    await vi.waitFor(
      () => {
        expect(gaps).toHaveLength(1);
        expect(client.getCursor(topic)).toBe(8005);
      },
      { timeout: 10_000 },
    );

    expect(gaps[0]).toEqual({
      topic,
      requestedSeq: 0,
      earliestSeq: 6,
      recoverable: true,
    });
    expect(seenSeqs[0]).toBe(6);
    expect(seenSeqs.at(-1)).toBe(8005);
    expect(seenSeqs).toHaveLength(8000);
    expect(client.getSubscriptionState(topic)?.status).toBe('live');
  });

  // 13. F7.T5.4 (R2-Gap-2)
  it('F7.T5.4: RealtimeClient ignores all stale gaps across decreasing-afterSeq 120 -> 50 -> 10 rapid supersedes', async () => {
    const sockets: FakeSocket[] = [];
    const gaps: unknown[] = [];
    const client = new RealtimeClient({
      clientId: 't5-f7-decreasing',
      clientKind: 'web',
      getWebSocketUrl: () => 'ws://gateway/realtime',
      issueTicket: async () => issuedTicket(),
      createWebSocket: () => {
        const s = new FakeSocket();
        sockets.push(s);
        return s;
      },
      onGap: (gap) => {
        gaps.push(gap);
      },
    });
    cleanups.push(() => client.disconnect());

    client.connect();
    await vi.waitFor(() => expect(sockets).toHaveLength(1));
    sockets[0]!.open();
    sockets[0]!.onmessage?.({
      data: serverEnvelope('realtime.ready', {
        connectionId: crypto.randomUUID(),
        heartbeatIntervalMs: 15_000,
        heartbeatTimeoutMs: 45_000,
      }),
    });

    const topic = 'run:t5-decreasing-supersede';
    client.subscribe(topic, 120);
    client.subscribe(topic, 50);
    client.subscribe(topic, 10);
    expect(client.getCursor(topic)).toBe(10);

    // Server acks subGen=1 (120) and subGen=2 (50) before their stale gaps arrive.
    sockets[0]!.onmessage?.({ data: serverEnvelope('realtime.subscribed', { topic, cursor: 150 }) });
    sockets[0]!.onmessage?.({ data: serverEnvelope('realtime.subscribed', { topic, cursor: 60 }) });
    sockets[0]!.onmessage?.({
      data: serverEnvelope('realtime.gap', { topic, requestedSeq: 120, earliestSeq: 151, recoverable: true }),
    });
    sockets[0]!.onmessage?.({
      data: serverEnvelope('realtime.gap', { topic, requestedSeq: 50, earliestSeq: 61, recoverable: true }),
    });

    expect(gaps).toHaveLength(0);
    expect(client.getCursor(topic)).toBe(10);
    expect(client.getSubscriptionState(topic)?.status).toBe('synchronizing');

    // Current subGen=3 ack promotes cleanly to live.
    sockets[0]!.onmessage?.({ data: serverEnvelope('realtime.subscribed', { topic, cursor: 10 }) });
    expect(client.getCursor(topic)).toBe(10);
    expect(client.getSubscriptionState(topic)?.status).toBe('live');
  });

  // 14. F5.T5.3 (R2-Gap-3)
  it('F5.T5.3: overwriting or expiring a shared secret on conv-1 keeps conv-2 redaction active until conv-2 also expires', async () => {
    const rootDir = mkdtempSync(join(tmpdir(), 'xopc-t5-shared-redact-'));
    cleanups.push(() => rmSync(rootDir, { recursive: true, force: true }));

    let now = 1_700_000_000_000;
    const store = new SecretRequests({ rootDir, now: () => now });
    const shared = 'SHARED-CANARY-SECRET-9911';

    await store.savePasted({
      conversationId: 'conv-1',
      requestNamespace: 'ns',
      requestKey: 'k1',
      value: shared,
    });
    await store.savePasted({
      conversationId: 'conv-2',
      requestNamespace: 'ns',
      requestKey: 'k1',
      value: shared,
    });

    // conv-1 overwrites its entry with another secret -> conv-2's active secret MUST remain redacted.
    await store.savePasted({
      conversationId: 'conv-1',
      requestNamespace: 'ns',
      requestKey: 'k1',
      value: 'OTHER-SECRET-9922',
    });
    expect(redactSensitiveOutput(shared)).toBe('[REDACTED]');
    expect(redactSensitiveOutput('OTHER-SECRET-9922')).toBe('[REDACTED]');

    // Once > 24h elapses and sweepExpired removes both files, both secrets are released from redaction.
    now += 24 * 60 * 60 * 1000 + 1;
    const swept = await store.sweepExpired();
    expect(swept.removedFiles).toBe(2);
    expect(redactSensitiveOutput(shared)).toBe(shared);
    expect(redactSensitiveOutput('OTHER-SECRET-9922')).toBe('OTHER-SECRET-9922');
  });

  // 15. F7.T5.5 (R3-Gap-1)
  it('F7.T5.5: RealtimeClient fences stale acks and gaps across subscribe(0) -> unsubscribe -> subscribe(100) on live RealtimeRuntime and FakeSocket', async () => {
    // Part A: Live RealtimeRuntime + ws server with 8005 retained events.
    const runtime = new RealtimeRuntime();
    const server: Server = createServer();
    server.on('upgrade', (req, sock, head) => {
      if (!runtime.handleUpgrade(req, sock as Socket, head)) sock.destroy();
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    cleanups.push(async () => {
      runtime.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    });

    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Expected TCP address');

    const liveTopic = `run:t5-unsub-resub-live-${crypto.randomUUID()}`;
    for (let i = 1; i <= 8005; i += 1) {
      runtime.broker.publish(liveTopic, 'run.delta', { i });
    }

    const liveGaps: Array<{ topic: string; requestedSeq: number; earliestSeq: number; recoverable: boolean }> = [];
    const liveSeqs: number[] = [];
    const ticket = runtime.tickets.issue('t5-unsub-resub-client', 'web', {
      principalId: 'owner',
      scopes: ['agents.run', 'sessions.read'],
    });

    const liveClient = new RealtimeClient({
      clientId: 't5-unsub-resub-client',
      clientKind: 'web',
      getWebSocketUrl: () => `ws://127.0.0.1:${address.port}/api/realtime/v1/ws`,
      issueTicket: async () => ({
        ticket: ticket.ticket,
        realtime: {
          minVersion: REALTIME_PROTOCOL_VERSION,
          maxVersion: REALTIME_PROTOCOL_VERSION,
          capabilities: [...REALTIME_CAPABILITIES],
        },
      }),
      createWebSocket: (url) => wrapNodeWebSocketForRealtime(url, false),
      onGap: (gap) => {
        liveGaps.push(gap);
      },
      onEvent: (ev) => {
        if (ev.topic === liveTopic) {
          liveSeqs.push(ev.seq);
        }
      },
    });
    cleanups.push(() => liveClient.disconnect());

    liveClient.connect();
    await vi.waitFor(
      () => {
        expect(liveClient.getTransportState().phase).toBe('connected');
      },
      { timeout: 10_000 },
    );

    liveClient.subscribe(liveTopic, 0);
    liveClient.unsubscribe(liveTopic);
    liveClient.subscribe(liveTopic, 100);

    await vi.waitFor(
      () => {
        expect(liveClient.getCursor(liveTopic)).toBe(8005);
        expect(liveClient.getSubscriptionState(liveTopic)?.status).toBe('live');
      },
      { timeout: 10_000 },
    );

    expect(liveGaps).toHaveLength(0);
    expect(liveSeqs[0]).toBe(101);
    expect(liveSeqs.at(-1)).toBe(8005);
    expect(liveSeqs).toHaveLength(7905);

    // Part B: FakeSocket deterministic connected + unsubscribed-ack + mid-handshake races.
    const sockets: FakeSocket[] = [];
    const fakeGaps: unknown[] = [];
    const fakeClient = new RealtimeClient({
      clientId: 't5-unsub-resub-fake-connected',
      clientKind: 'web',
      getWebSocketUrl: () => 'ws://gateway/realtime',
      issueTicket: async () => issuedTicket(),
      createWebSocket: () => {
        const s = new FakeSocket();
        sockets.push(s);
        return s;
      },
      onGap: (gap) => {
        fakeGaps.push(gap);
      },
    });
    cleanups.push(() => fakeClient.disconnect());

    fakeClient.connect();
    await vi.waitFor(() => expect(sockets).toHaveLength(1));
    sockets[0]!.open();
    sockets[0]!.onmessage?.({
      data: serverEnvelope('realtime.ready', {
        connectionId: crypto.randomUUID(),
        heartbeatIntervalMs: 15_000,
        heartbeatTimeoutMs: 45_000,
      }),
    });

    const connectedTopic = 'run:t5-unsub-resub-connected';
    fakeClient.subscribe(connectedTopic, 0);
    fakeClient.unsubscribe(connectedTopic);
    fakeClient.subscribe(connectedTopic, 100);

    sockets[0]!.onmessage?.({ data: serverEnvelope('realtime.subscribed', { topic: connectedTopic, cursor: 5 }) });
    sockets[0]!.onmessage?.({
      data: serverEnvelope('realtime.gap', { topic: connectedTopic, requestedSeq: 0, earliestSeq: 6, recoverable: true }),
    });
    expect(fakeGaps).toHaveLength(0);
    expect(fakeClient.getCursor(connectedTopic)).toBe(100);
    expect(fakeClient.getSubscriptionState(connectedTopic)?.status).toBe('synchronizing');

    sockets[0]!.onmessage?.({ data: serverEnvelope('realtime.subscribed', { topic: connectedTopic, cursor: 100 }) });
    expect(fakeClient.getCursor(connectedTopic)).toBe(100);
    expect(fakeClient.getSubscriptionState(connectedTopic)?.status).toBe('live');

    // Ack arriving while unsubscribed before re-subscribe(100) still fences trailing gap.
    const unsubAckTopic = 'run:t5-ack-while-unsub';
    fakeClient.subscribe(unsubAckTopic, 0);
    fakeClient.unsubscribe(unsubAckTopic);
    sockets[0]!.onmessage?.({ data: serverEnvelope('realtime.subscribed', { topic: unsubAckTopic, cursor: 5 }) });
    fakeClient.subscribe(unsubAckTopic, 100);
    sockets[0]!.onmessage?.({
      data: serverEnvelope('realtime.gap', { topic: unsubAckTopic, requestedSeq: 0, earliestSeq: 6, recoverable: true }),
    });
    expect(fakeGaps).toHaveLength(0);
    expect(fakeClient.getCursor(unsubAckTopic)).toBe(100);
    expect(fakeClient.getSubscriptionState(unsubAckTopic)?.status).toBe('synchronizing');

    // Mid-handshake FakeSocket: hello(0) -> unsubscribe -> subscribe(100) -> ready -> stale ack+gap.
    const midClient = new RealtimeClient({
      clientId: 't5-unsub-resub-fake-mid',
      clientKind: 'web',
      getWebSocketUrl: () => 'ws://gateway/realtime',
      issueTicket: async () => issuedTicket(),
      createWebSocket: () => {
        const s = new FakeSocket();
        sockets.push(s);
        return s;
      },
      onGap: (gap) => {
        fakeGaps.push(gap);
      },
    });
    cleanups.push(() => midClient.disconnect());

    const midTopic = 'run:t5-unsub-resub-mid';
    midClient.subscribe(midTopic, 0);
    midClient.connect();
    await vi.waitFor(() => expect(sockets).toHaveLength(2));
    sockets[1]!.open();
    midClient.unsubscribe(midTopic);
    midClient.subscribe(midTopic, 100);
    sockets[1]!.onmessage?.({
      data: serverEnvelope('realtime.ready', {
        connectionId: crypto.randomUUID(),
        heartbeatIntervalMs: 15_000,
        heartbeatTimeoutMs: 45_000,
      }),
    });
    sockets[1]!.onmessage?.({ data: serverEnvelope('realtime.subscribed', { topic: midTopic, cursor: 5 }) });
    sockets[1]!.onmessage?.({
      data: serverEnvelope('realtime.gap', { topic: midTopic, requestedSeq: 0, earliestSeq: 6, recoverable: true }),
    });
    expect(fakeGaps).toHaveLength(0);
    expect(midClient.getCursor(midTopic)).toBe(100);
    expect(midClient.getSubscriptionState(midTopic)?.status).toBe('synchronizing');

    sockets[1]!.onmessage?.({ data: serverEnvelope('realtime.subscribed', { topic: midTopic, cursor: 100 }) });
    expect(midClient.getCursor(midTopic)).toBe(100);
    expect(midClient.getSubscriptionState(midTopic)?.status).toBe('live');
  });

  // 16. F7.T5.6 (R4-Gap-1 & R4-Gap-2)
  it('F7.T5.6: RealtimeClient fences post-subscribed trailing gaps on live RealtimeRuntime and avoids leaking gapless superseded acks onto !hasTopic', async () => {
    const runtime = new RealtimeRuntime();
    const server: Server = createServer();
    server.on('upgrade', (req, sock, head) => {
      if (!runtime.handleUpgrade(req, sock as Socket, head)) sock.destroy();
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    cleanups.push(async () => {
      runtime.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    });

    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Expected TCP address');

    const unsubResubTopic = `run:t5-r4-unsub-resub-${crypto.randomUUID()}`;
    const directTopic = `run:t5-r4-direct-${crypto.randomUUID()}`;
    const gaplessTopic = `run:t5-r4-gapless-${crypto.randomUUID()}`;
    const sentinelTopic = `run:t5-r4-sentinel-${crypto.randomUUID()}`;

    for (let i = 1; i <= 8005; i += 1) {
      runtime.broker.publish(unsubResubTopic, 'run.delta', { i });
      runtime.broker.publish(directTopic, 'run.delta', { i });
    }
    // Create gaplessTopic with currentSeq = 0 so subscribe(0) yields realtime.subscribed(0) without realtime.gap.
    runtime.broker.subscribe(gaplessTopic, undefined, () => {}).unsubscribe();

    const gapsByTopic = new Map<string, Array<{ topic: string; requestedSeq: number; earliestSeq: number; recoverable: boolean }>>();
    const seqsByTopic = new Map<string, number[]>();
    const subscribedTopics: string[] = [];
    let triggeredUnsubResub = false;
    let triggeredDirect = false;

    const ticket = runtime.tickets.issue('t5-r4-client', 'web', {
      principalId: 'owner',
      scopes: ['agents.run', 'sessions.read'],
    });

    const client = new RealtimeClient({
      clientId: 't5-r4-client',
      clientKind: 'web',
      getWebSocketUrl: () => `ws://127.0.0.1:${address.port}/api/realtime/v1/ws`,
      issueTicket: async () => ({
        ticket: ticket.ticket,
        realtime: {
          minVersion: REALTIME_PROTOCOL_VERSION,
          maxVersion: REALTIME_PROTOCOL_VERSION,
          capabilities: [...REALTIME_CAPABILITIES],
        },
      }),
      createWebSocket: (url) => wrapNodeWebSocketForRealtime(url, false),
      onSubscribed: ({ topic }) => {
        subscribedTopics.push(topic);
        if (topic === unsubResubTopic && !triggeredUnsubResub) {
          triggeredUnsubResub = true;
          client.unsubscribe(topic);
          client.subscribe(topic, 100);
        } else if (topic === directTopic && !triggeredDirect) {
          triggeredDirect = true;
          client.subscribe(topic, 100);
        }
      },
      onGap: (gap) => {
        const list = gapsByTopic.get(gap.topic) ?? [];
        list.push(gap);
        gapsByTopic.set(gap.topic, list);
      },
      onEvent: (ev) => {
        const list = seqsByTopic.get(ev.topic) ?? [];
        list.push(ev.seq);
        seqsByTopic.set(ev.topic, list);
      },
    });
    cleanups.push(() => client.disconnect());

    client.connect();
    await vi.waitFor(
      () => {
        expect(client.getTransportState().phase).toBe('connected');
      },
      { timeout: 10_000 },
    );

    // Part A (R4-Gap-1): onSubscribed triggers unsubscribe -> subscribe(100)
    client.subscribe(unsubResubTopic, 0);
    await vi.waitFor(
      () => {
        expect(client.getCursor(unsubResubTopic)).toBe(8005);
        expect(client.getSubscriptionState(unsubResubTopic)?.status).toBe('live');
      },
      { timeout: 10_000 },
    );
    expect(gapsByTopic.get(unsubResubTopic) ?? []).toEqual([]);
    const unsubResubSeqs = seqsByTopic.get(unsubResubTopic) ?? [];
    expect(unsubResubSeqs[0]).toBe(101);
    expect(unsubResubSeqs.at(-1)).toBe(8005);
    expect(unsubResubSeqs).toHaveLength(7905);

    // Part B (R4-Gap-1): onSubscribed triggers direct subscribe(100)
    client.subscribe(directTopic, 0);
    await vi.waitFor(
      () => {
        expect(client.getCursor(directTopic)).toBe(8005);
        expect(client.getSubscriptionState(directTopic)?.status).toBe('live');
      },
      { timeout: 10_000 },
    );
    expect(gapsByTopic.get(directTopic) ?? []).toEqual([]);
    const directSeqs = seqsByTopic.get(directTopic) ?? [];
    expect(directSeqs[0]).toBe(101);
    expect(directSeqs.at(-1)).toBe(8005);
    expect(directSeqs).toHaveLength(7905);

    // Part C (R4-Gap-2): gapless subscribe(0) -> unsubscribe -> realtime.subscribed(0) while unsubscribed,
    // then removeTopic so subsequent subscribe(0) hits !broker.hasTopic -> realtime.gap(0, 1, false).
    client.subscribe(gaplessTopic, 0);
    client.unsubscribe(gaplessTopic);
    client.subscribe(sentinelTopic);
    await vi.waitFor(
      () => {
        expect(subscribedTopics).toContain(sentinelTopic);
      },
      { timeout: 10_000 },
    );

    runtime.broker.removeTopic(gaplessTopic);
    expect(runtime.broker.hasTopic(gaplessTopic)).toBe(false);

    client.subscribe(gaplessTopic, 0);
    await vi.waitFor(
      () => {
        expect(client.getSubscriptionState(gaplessTopic)?.status).toBe('live');
      },
      { timeout: 10_000 },
    );
    expect(gapsByTopic.get(gaplessTopic)).toEqual([
      { topic: gaplessTopic, requestedSeq: 0, earliestSeq: 1, recoverable: false },
    ]);
    expect(client.getCursor(gaplessTopic)).toBe(0);
  });

  // 17. F7.T5.7 (R5-Gap-1 & R5-Gap-2)
  it('F7.T5.7: live RealtimeRuntime emits realtime.gap on critical priority to prevent ahead-cursor swallowing and critical-vs-normal overtaking', async () => {
    const runtime = new RealtimeRuntime();
    const server: Server = createServer();
    server.on('upgrade', (req, sock, head) => {
      if (!runtime.handleUpgrade(req, sock as Socket, head)) sock.destroy();
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    cleanups.push(async () => {
      runtime.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    });

    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Expected TCP address');

    const aheadTopic = `run:t5-r5-ahead-${crypto.randomUUID()}`;
    const sentinelTopic = `run:t5-r5-sentinel-${crypto.randomUUID()}`;
    const heavyTopicA = `run:t5-r5-heavy-${crypto.randomUUID()}`;
    const overtakeTopicB = `run:t5-r5-overtake-${crypto.randomUUID()}`;

    for (let i = 1; i <= 50; i += 1) {
      runtime.broker.publish(aheadTopic, 'run.delta', { i });
    }
    for (let i = 1; i <= 8000; i += 1) {
      runtime.broker.publish(heavyTopicA, 'run.delta', { i, pad: 'x'.repeat(256) });
    }

    const gapsByTopic = new Map<string, Array<{ topic: string; requestedSeq: number; earliestSeq: number; recoverable: boolean }>>();
    const seqsByTopic = new Map<string, number[]>();
    const subscribedAcks: Array<{ topic: string; cursor: number }> = [];

    const ticket = runtime.tickets.issue('t5-r5-client', 'web', {
      principalId: 'owner',
      scopes: ['agents.run', 'sessions.read'],
    });

    const client = new RealtimeClient({
      clientId: 't5-r5-client',
      clientKind: 'web',
      getWebSocketUrl: () => `ws://127.0.0.1:${address.port}/api/realtime/v1/ws`,
      issueTicket: async () => ({
        ticket: ticket.ticket,
        realtime: {
          minVersion: REALTIME_PROTOCOL_VERSION,
          maxVersion: REALTIME_PROTOCOL_VERSION,
          capabilities: [...REALTIME_CAPABILITIES],
        },
      }),
      createWebSocket: (url) => wrapNodeWebSocketForRealtime(url, false),
      onSubscribed: (ack) => {
        subscribedAcks.push(ack);
      },
      onGap: (gap) => {
        const list = gapsByTopic.get(gap.topic) ?? [];
        list.push(gap);
        gapsByTopic.set(gap.topic, list);
      },
      onEvent: (ev) => {
        const list = seqsByTopic.get(ev.topic) ?? [];
        list.push(ev.seq);
        seqsByTopic.set(ev.topic, list);
      },
    });
    cleanups.push(() => client.disconnect());

    client.connect();
    await vi.waitFor(
      () => {
        expect(client.getTransportState().phase).toBe('connected');
      },
      { timeout: 10_000 },
    );

    // Part A (R5-Gap-1): subscribe(100) when currentSeq=50 -> unsubscribe -> removeTopic -> subscribe(100).
    // Paired realtime.subscribed(0) + realtime.gap(100, 1, false) on critical ensures subGen=1's gap
    // drains and clears supersededSubscribeAcks before removeTopic + subGen=3's !hasTopic gap(100, 1, false).
    client.subscribe(aheadTopic, 100);
    client.unsubscribe(aheadTopic);
    client.subscribe(sentinelTopic);
    await vi.waitFor(
      () => {
        expect(subscribedAcks.some((ack) => ack.topic === sentinelTopic)).toBe(true);
      },
      { timeout: 10_000 },
    );
    expect(gapsByTopic.get(aheadTopic) ?? []).toEqual([]);

    runtime.broker.removeTopic(aheadTopic);
    expect(runtime.broker.hasTopic(aheadTopic)).toBe(false);

    client.subscribe(aheadTopic, 100);
    await vi.waitFor(
      () => {
        expect(client.getSubscriptionState(aheadTopic)?.status).toBe('live');
      },
      { timeout: 10_000 },
    );
    expect(gapsByTopic.get(aheadTopic)).toEqual([
      { topic: aheadTopic, requestedSeq: 100, earliestSeq: 1, recoverable: false },
    ]);
    expect(client.getCursor(aheadTopic)).toBe(0);

    // Part B (R5-Gap-2): heavyTopicA 8,000-event replay + !hasTopic subscribe(topicB, 0) -> unsubscribe ->
    // publish x 200 -> subscribe(topicB, 100) -> subscribe(topicB, 150).
    client.subscribe(heavyTopicA, 0);
    client.subscribe(overtakeTopicB, 0);
    client.unsubscribe(overtakeTopicB);
    for (let i = 1; i <= 200; i += 1) {
      runtime.broker.publish(overtakeTopicB, 'run.delta', { i });
    }
    client.subscribe(overtakeTopicB, 100);

    await vi.waitFor(
      () => {
        expect(client.getSubscriptionState(heavyTopicA)?.status).toBe('live');
        expect(client.getCursor(heavyTopicA)).toBe(8000);
        expect(client.getSubscriptionState(overtakeTopicB)?.status).toBe('live');
        expect(client.getCursor(overtakeTopicB)).toBe(200);
      },
      { timeout: 15_000 },
    );
    expect(gapsByTopic.get(overtakeTopicB) ?? []).toEqual([]);
    expect(subscribedAcks.some((ack) => ack.topic === overtakeTopicB && ack.cursor === 100)).toBe(true);
    const topicBSeqs = seqsByTopic.get(overtakeTopicB) ?? [];
    expect(topicBSeqs[0]).toBe(101);
    expect(topicBSeqs.at(-1)).toBe(200);
    expect(topicBSeqs).toHaveLength(100);

    // Subsequent subGen=4 subscribe(topicB, 150) must not be stranded in synchronizing by orphaned pendingSubscribeAcks.
    client.subscribe(overtakeTopicB, 150);
    await vi.waitFor(
      () => {
        expect(client.getSubscriptionState(overtakeTopicB)?.status).toBe('live');
        expect(client.getCursor(overtakeTopicB)).toBe(200);
        expect(subscribedAcks.some((ack) => ack.topic === overtakeTopicB && ack.cursor === 150)).toBe(true);
      },
      { timeout: 10_000 },
    );
    expect(gapsByTopic.get(overtakeTopicB) ?? []).toEqual([]);
  });
});
