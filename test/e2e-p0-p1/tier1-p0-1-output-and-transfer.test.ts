import crypto from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import type { ProcessDirectStreamEvent } from '../../src/agent/service/process-direct-streaming.ts';
import { createGatewayHarness, type GatewayHarness } from './helpers/gateway-harness.ts';
import { measureHttpGet, openMeasuredWsClient } from './helpers/transfer-probe.ts';
import { connectRawWs } from './helpers/ws-client.ts';

function buildExecUpdateEvent(toolCallId: string, delta: string): ProcessDirectStreamEvent {
  return {
    type: 'tool_execution_update',
    toolCallId,
    toolName: 'exec_command',
    args: { cmd: 'cat big.log' },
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
        command: 'cat big.log',
        exitCode: 0,
        aggregatedOutput: finalOutput,
        truncated: false,
      },
    },
  } as unknown as ProcessDirectStreamEvent;
}

describe('Tier 1 P0-1: Tool Output Bypass, Stripped Snapshots & Transfer Budget', () => {
  const harnesses: GatewayHarness[] = [];

  afterEach(async () => {
    while (harnesses.length > 0) {
      await harnesses.pop()!.close();
    }
  });

  async function bootHarness(): Promise<GatewayHarness> {
    const harness = await createGatewayHarness();
    harnesses.push(harness);
    return harness;
  }

  // ── F1: In-Memory Tool Output Bypass Hub ─────────────────────────────────

  it('F1.1: routes tool_execution_update chunks away from run:<runId> by default', async () => {
    const harness = await bootHarness();
    const { conversationId } = await harness.createSeededSession();
    const runId = `run-f1-1-${crypto.randomUUID()}`;
    const toolCallId = `tc-f1-1-${crypto.randomUUID()}`;
    const runTopic = `run:${runId}`;

    const ws = await connectRawWs(harness.baseUrl, harness.token, {
      subscriptions: [{ topic: runTopic }],
    });
    await ws.waitForEvent((msg) => msg.kind === 'realtime.subscribed' && msg.payload.topic === runTopic);

    const turnResult = await harness.runScriptedTurn({
      conversationId,
      runId,
      content: 'run noisy command',
      handler: async function* () {
        yield {
          type: 'tool_execution_start',
          toolCallId,
          toolName: 'exec_command',
          args: { cmd: 'seq 1 50' },
        } as unknown as ProcessDirectStreamEvent;
        for (let i = 0; i < 50; i += 1) {
          yield buildExecUpdateEvent(toolCallId, `BYPASS-CHUNK-${i}-LINE\n`);
        }
        yield buildExecEndEvent(toolCallId, 'done');
        const msg = { role: 'assistant', content: [{ type: 'text', text: 'Finished' }] };
        yield { type: 'message_start', message: msg } as unknown as ProcessDirectStreamEvent;
        yield {
          type: 'message_update',
          message: msg,
          assistantMessageEvent: { type: 'text_delta', delta: 'Finished' },
        } as unknown as ProcessDirectStreamEvent;
        yield { type: 'message_end', message: msg } as unknown as ProcessDirectStreamEvent;
      },
    });

    expect(turnResult.status).toBe('ok');
    await ws.waitForEvent(
      (msg) =>
        msg.kind === 'realtime.event'
        && msg.payload.topic === runTopic
        && msg.payload.event === 'run_end',
    );

    const runEvents = ws
      .frames()
      .filter((frame) => frame.kind === 'realtime.event' && frame.payload.topic === runTopic)
      .map((frame) => (frame.kind === 'realtime.event' ? frame.payload.event : ''));

    expect(runEvents).toContain('tool_start');
    expect(runEvents).toContain('command_started');
    expect(runEvents).toContain('tool_end');
    expect(runEvents).toContain('run_end');
    expect(runEvents).not.toContain('command_output_delta');
    expect(runEvents).not.toContain('tool_update');
    expect(JSON.stringify(ws.frames())).not.toContain('BYPASS-CHUNK-25-LINE');
    await ws.close();
  });

  it('F1.2: delivers coalesced live output frames on demand via tool-output:<runId>:<toolCallId>', async () => {
    const harness = await bootHarness();
    const { conversationId } = await harness.createSeededSession();
    const runId = `run-f1-2-${crypto.randomUUID()}`;
    const toolCallId = `tc-f1-2-${crypto.randomUUID()}`;
    const runTopic = `run:${runId}`;
    const outputTopic = `tool-output:${runId}:${toolCallId}`;

    const ws = await connectRawWs(harness.baseUrl, harness.token, {
      subscriptions: [{ topic: runTopic }],
    });
    await ws.waitForEvent((msg) => msg.kind === 'realtime.subscribed' && msg.payload.topic === runTopic);

    let releaseChunks!: () => void;
    const subscribedGate = new Promise<void>((resolve) => {
      releaseChunks = resolve;
    });

    const turnPromise = harness.runScriptedTurn({
      conversationId,
      runId,
      content: 'stream output on demand',
      handler: async function* () {
        yield {
          type: 'tool_execution_start',
          toolCallId,
          toolName: 'exec_command',
          args: { cmd: 'echo live' },
        } as unknown as ProcessDirectStreamEvent;
        await subscribedGate;
        yield buildExecUpdateEvent(toolCallId, 'LIVE-LINE-1\n');
        yield buildExecUpdateEvent(toolCallId, 'LIVE-LINE-2\n');
        yield buildExecEndEvent(toolCallId, 'LIVE-LINE-1\nLIVE-LINE-2\n');
      },
    });

    await ws.waitForEvent(
      (msg) =>
        msg.kind === 'realtime.event'
        && msg.payload.topic === runTopic
        && msg.payload.event === 'tool_start',
    );
    ws.subscribe([{ topic: outputTopic }]);
    await ws.waitForEvent((msg) => msg.kind === 'realtime.subscribed' && msg.payload.topic === outputTopic);
    releaseChunks();

    await ws.waitForEvent(
      (msg) =>
        msg.kind === 'realtime.event'
        && msg.payload.topic === outputTopic
        && (msg.payload.data as { readonly running?: boolean })?.running === false,
    );
    await turnPromise;

    const toolFrames = ws
      .frames()
      .filter((msg) => msg.kind === 'realtime.event' && msg.payload.topic === outputTopic)
      .map((msg) => (msg.kind === 'realtime.event' ? msg.payload.data : null) as {
        readonly kind: 'replace' | 'append';
        readonly text: string;
        readonly truncated: boolean;
        readonly running: boolean;
        readonly toolCallId: string;
        readonly runId: string;
      });

    expect(toolFrames.length).toBeGreaterThanOrEqual(1);
    expect(toolFrames.every((frame) => frame.runId === runId && frame.toolCallId === toolCallId)).toBe(true);
    expect(toolFrames.some((frame) => frame.text.includes('LIVE-LINE-1') && frame.text.includes('LIVE-LINE-2'))).toBe(true);
    expect(toolFrames.at(-1)?.running).toBe(false);
    await ws.close();
  });

  it('F1.3: late expand replays a bounded <=64 KiB tail with truncated=true', async () => {
    const harness = await bootHarness();
    const { conversationId } = await harness.createSeededSession();
    const runId = `run-f1-3-${crypto.randomUUID()}`;
    const toolCallId = `tc-f1-3-${crypto.randomUUID()}`;
    const outputTopic = `tool-output:${runId}:${toolCallId}`;

    const bigLine = `${'X'.repeat(1023)}\n`;
    const totalChunks = 110; // ~110 KiB > 64 KiB tail cap
    const fullText = bigLine.repeat(totalChunks);

    await harness.runScriptedTurn({
      conversationId,
      runId,
      content: 'produce >100KiB output',
      handler: async function* () {
        yield {
          type: 'tool_execution_start',
          toolCallId,
          toolName: 'exec_command',
          args: { cmd: 'yes' },
        } as unknown as ProcessDirectStreamEvent;
        for (let i = 0; i < totalChunks; i += 1) {
          yield buildExecUpdateEvent(toolCallId, `${String(i).padStart(4, '0')}-${'Z'.repeat(1018)}\n`);
        }
        yield buildExecEndEvent(toolCallId, fullText);
      },
    });

    const ws = await connectRawWs(harness.baseUrl, harness.token, {
      subscriptions: [{ topic: outputTopic }],
    });

    const replayFrame = await ws.waitForEvent<{
      readonly kind: string;
      readonly text: string;
      readonly truncated: boolean;
      readonly running: boolean;
    }>((msg) => msg.kind === 'realtime.event' && msg.payload.topic === outputTopic);

    expect(replayFrame.data?.kind).toBe('replace');
    expect(replayFrame.data?.truncated).toBe(true);
    expect(replayFrame.data?.running).toBe(false);
    expect((replayFrame.data?.text ?? '').length).toBeLessThanOrEqual(64 * 1024);
    expect((replayFrame.data?.text ?? '').length).toBeGreaterThan(0);
    await ws.close();
  });

  it('F1.4: unsubscribing from tool-output stops further chunk delivery', async () => {
    const harness = await bootHarness();
    const { conversationId } = await harness.createSeededSession();
    const runId = `run-f1-4-${crypto.randomUUID()}`;
    const toolCallId = `tc-f1-4-${crypto.randomUUID()}`;
    const runTopic = `run:${runId}`;
    const outputTopic = `tool-output:${runId}:${toolCallId}`;

    const ws = await connectRawWs(harness.baseUrl, harness.token, {
      subscriptions: [{ topic: runTopic }, { topic: outputTopic }],
    });
    await ws.waitForEvent((msg) => msg.kind === 'realtime.subscribed' && msg.payload.topic === outputTopic);

    let releaseSecondBatch!: () => void;
    const secondBatchGate = new Promise<void>((resolve) => {
      releaseSecondBatch = resolve;
    });

    const turnPromise = harness.runScriptedTurn({
      conversationId,
      runId,
      content: 'unsubscribe mid-stream',
      handler: async function* () {
        yield {
          type: 'tool_execution_start',
          toolCallId,
          toolName: 'exec_command',
          args: { cmd: 'stream' },
        } as unknown as ProcessDirectStreamEvent;
        yield buildExecUpdateEvent(toolCallId, 'BEFORE-UNSUB-CHUNK\n');
        await secondBatchGate;
        for (let i = 0; i < 20; i += 1) {
          yield buildExecUpdateEvent(toolCallId, `AFTER-UNSUB-CHUNK-${i}\n`);
        }
        yield buildExecEndEvent(toolCallId, 'AFTER-UNSUB-FINAL');
      },
    });

    await ws.waitForEvent(
      (msg) =>
        msg.kind === 'realtime.event'
        && msg.payload.topic === outputTopic
        && String((msg.payload.data as { readonly text?: string })?.text ?? '').includes('BEFORE-UNSUB-CHUNK'),
    );

    ws.unsubscribe([outputTopic]);
    // Give the server a tick to process the unsubscribe frame before emitting the second batch.
    await new Promise<void>((resolve) => setTimeout(resolve, 40));
    releaseSecondBatch();

    await ws.waitForEvent(
      (msg) =>
        msg.kind === 'realtime.event'
        && msg.payload.topic === runTopic
        && msg.payload.event === 'run_end',
    );
    await turnPromise;

    const leaked = ws
      .frames()
      .filter(
        (msg) =>
          msg.kind === 'realtime.event'
          && msg.payload.topic === outputTopic
          && JSON.stringify(msg.payload.data).includes('AFTER-UNSUB-CHUNK'),
      );
    expect(leaked).toHaveLength(0);
    await ws.close();
  });

  it('F1.5: enforces topic authorization on tool-output:<runId>:<toolCallId>', async () => {
    const harness = await bootHarness();
    const ticket = harness.realtime.tickets.issue('restricted-client', 'web', {
      principalId: 'restricted-device',
      scopes: ['gateway.status'],
    });
    const ws = await connectRawWs(harness.baseUrl, harness.token, {
      clientId: 'restricted-client',
      clientKind: 'web',
      ticket: ticket.ticket,
    });

    ws.subscribe([{ topic: 'tool-output:run-secret:tc-secret' }]);
    const errFrame = await ws.waitForEvent<{ readonly code?: string }>(
      (msg) => msg.kind === 'realtime.error',
    );
    expect(errFrame.kind).toBe('realtime.error');
    if (errFrame.kind === 'realtime.error') {
      expect(errFrame.payload.code).toBe('FORBIDDEN_TOPIC');
    }
    await ws.close();
  });

  // ── F2: Stripped Session Snapshot & Lazy Tool Detail ─────────────────────

  async function seedSessionWithLargeToolCall(
    harness: GatewayHarness,
    options: { readonly toolCallId?: string; readonly resultBytes?: number; readonly count?: number } = {},
  ): Promise<{ readonly conversationId: string; readonly toolCallId: string; readonly largeOutput: string }> {
    const { conversationId } = await harness.createSeededSession({ name: 'Tool Detail Test' });
    const count = options.count ?? 1;
    const size = options.resultBytes ?? 55 * 1024;
    const primaryToolCallId = options.toolCallId ?? `tc-lazy-${crypto.randomUUID()}`;
    const largeOutput = `TOOL-OUTPUT-HEADER\n${'A'.repeat(size)}\nTOOL-OUTPUT-FOOTER`;

    const messages: unknown[] = [];
    for (let i = 0; i < count; i += 1) {
      const tcId = i === 0 ? primaryToolCallId : `tc-extra-${i}-${crypto.randomUUID()}`;
      messages.push(
        { role: 'user', content: `Run command ${i}`, timestamp: 1_700_000_000_000 + i * 10 },
        {
          role: 'assistant',
          content: [
            { type: 'text', text: `Executing command ${i}` },
            { type: 'toolCall', id: tcId, name: 'exec_command', arguments: { cmd: `echo run-${i}` } },
          ],
          timestamp: 1_700_000_000_001 + i * 10,
        },
        {
          role: 'toolResult',
          toolCallId: tcId,
          toolName: 'exec_command',
          content: [{ type: 'text', text: largeOutput }],
          details: { command: `echo run-${i}`, exitCode: 0, stdout: largeOutput },
          isError: false,
          timestamp: 1_700_000_000_002 + i * 10,
        },
        {
          role: 'assistant',
          content: [{ type: 'text', text: `Completed command ${i}` }],
          timestamp: 1_700_000_000_003 + i * 10,
        },
      );
    }

    await harness.sessionIndex.saveMessages(conversationId, messages);
    return { conversationId, toolCallId: primaryToolCallId, largeOutput };
  }

  it('F2.1: GET /api/sessions/:key/messages strips toolCalls[].result and details by default', async () => {
    const harness = await bootHarness();
    const { conversationId, toolCallId } = await seedSessionWithLargeToolCall(harness);

    const res = await harness.fetchJson<{
      readonly ok: boolean;
      readonly payload: {
        readonly messages: ReadonlyArray<{
          readonly role: string;
          readonly toolCalls?: ReadonlyArray<{
            readonly id?: string;
            readonly name: string;
            readonly args?: unknown;
            readonly result?: string;
            readonly details?: unknown;
            readonly isError?: boolean;
          }>;
        }>;
      };
    }>(`/api/sessions/${conversationId}/messages`);

    expect(res.status).toBe(200);
    expect(res.data.ok).toBe(true);
    const withTools = res.data.payload.messages.find((msg) => msg.toolCalls && msg.toolCalls.length > 0);
    expect(withTools).toBeDefined();
    const tc = withTools?.toolCalls?.find((item) => item.id === toolCallId);
    expect(tc).toBeDefined();
    expect(tc?.name).toBe('exec_command');
    expect(tc?.args).toEqual({ cmd: 'echo run-0' });
    expect(tc?.result).toBeUndefined();
    expect(tc?.details).toBeUndefined();
  });

  it('F2.2: GET /api/sessions/:key/history omits toolCalls[].result and details by default', async () => {
    const harness = await bootHarness();
    const { conversationId, toolCallId } = await seedSessionWithLargeToolCall(harness);

    const res = await harness.fetchJson<{
      readonly session: {
        readonly messages: ReadonlyArray<{
          readonly rawContent?: unknown;
          readonly toolCalls?: ReadonlyArray<{
            readonly id?: string;
            readonly name: string;
            readonly result?: string;
            readonly details?: unknown;
          }>;
        }>;
      };
    }>(`/api/sessions/${conversationId}/history`);

    expect(res.status).toBe(200);
    const withTools = res.data.session.messages.find((msg) => msg.toolCalls && msg.toolCalls.length > 0);
    const tc = withTools?.toolCalls?.find((item) => item.id === toolCallId);
    expect(tc?.name).toBe('exec_command');
    expect(tc?.result).toBeUndefined();
    expect(tc?.details).toBeUndefined();
    expect(JSON.stringify(res.data)).not.toContain('TOOL-OUTPUT-HEADER');
  });

  it('F2.3: authenticated GET /api/sessions/:key/tool-calls/:toolCallId returns full lazy detail', async () => {
    const harness = await bootHarness();
    const { conversationId, toolCallId, largeOutput } = await seedSessionWithLargeToolCall(harness);

    const unauth = await fetch(`${harness.baseUrl}/api/sessions/${conversationId}/tool-calls/${toolCallId}`);
    expect(unauth.status).toBe(401);

    const authed = await harness.fetchJson<{
      readonly toolCallId: string;
      readonly name: string;
      readonly result?: string;
      readonly details?: { readonly exitCode?: number; readonly command?: string };
      readonly isError: boolean;
    }>(`/api/sessions/${conversationId}/tool-calls/${toolCallId}`);

    expect(authed.status).toBe(200);
    expect(authed.data.toolCallId).toBe(toolCallId);
    expect(authed.data.name).toBe('exec_command');
    expect(authed.data.result).toBe(largeOutput);
    expect(authed.data.details?.exitCode).toBe(0);
    expect(authed.data.isError).toBe(false);
  });

  it('F2.4: GET /api/sessions/:key/tool-calls/:toolCallId returns 404 for unknown toolCallId or session', async () => {
    const harness = await bootHarness();
    const { conversationId } = await seedSessionWithLargeToolCall(harness);

    const missingTool = await harness.fetchRaw(`/api/sessions/${conversationId}/tool-calls/does-not-exist`);
    expect(missingTool.status).toBe(404);

    const missingSession = await harness.fetchRaw(
      `/api/sessions/${crypto.randomUUID()}/tool-calls/does-not-exist`,
    );
    expect(missingSession.status).toBe(404);
  });

  it('F2.5: stripped /history ETag supports 304 Not Modified and updates on new messages', async () => {
    const harness = await bootHarness();
    const { conversationId } = await seedSessionWithLargeToolCall(harness);

    const first = await harness.fetchRaw(`/api/sessions/${conversationId}/history`);
    expect(first.status).toBe(200);
    const etag = first.headers.get('etag');
    expect(etag).toBeTruthy();

    const notModified = await harness.fetchRaw(`/api/sessions/${conversationId}/history`, {
      headers: { 'If-None-Match': etag! },
    });
    expect(notModified.status).toBe(304);

    const currentMessages = await harness.sessionIndex.loadMessages(conversationId);
    await harness.sessionIndex.saveMessages(conversationId, [
      ...currentMessages,
      { role: 'user', content: 'Follow-up turn', timestamp: Date.now() },
    ]);

    const updated = await harness.fetchRaw(`/api/sessions/${conversationId}/history`, {
      headers: { 'If-None-Match': etag! },
    });
    expect(updated.status).toBe(200);
    expect(updated.headers.get('etag')).not.toBe(etag);
  });

  // ── F3: CI Session Transfer Byte/Line Budget Gate ────────────────────────

  it('F3.1: negotiates HTTP gzip and WS permessage-deflate on session & realtime endpoints', async () => {
    const harness = await bootHarness();
    const { conversationId } = await seedSessionWithLargeToolCall(harness, {
      count: 3,
      resultBytes: 8 * 1024,
    });
    // Add compressible assistant text so /history exceeds compression minBytes.
    const existing = await harness.sessionIndex.loadMessages(conversationId);
    await harness.sessionIndex.saveMessages(conversationId, [
      ...existing,
      {
        role: 'assistant',
        content: [{ type: 'text', text: 'Compressible summary line.\n'.repeat(200) }],
        timestamp: Date.now(),
      },
    ]);

    const measuredHttp = await measureHttpGet({
      url: `${harness.baseUrl}/api/sessions/${conversationId}/history`,
      headers: { Authorization: `Bearer ${harness.token}` },
    });
    expect(measuredHttp.status).toBe(200);
    expect(measuredHttp.contentEncoding).toBe('gzip');
    expect(measuredHttp.encodedBodyBytes).toBeLessThan(measuredHttp.decodedBodyBytes);

    const measuredWs = await openMeasuredWsClient({
      baseUrl: harness.baseUrl,
      token: harness.token,
    });
    expect(measuredWs.negotiatedExtensions()).toContain('permessage-deflate');
    await measuredWs.close();
  });

  it('F3.2: cold-open /messages and /history stay within transfer budget with 1 MB stored tool output', async () => {
    const harness = await bootHarness();
    const { conversationId } = await seedSessionWithLargeToolCall(harness, {
      count: 5,
      resultBytes: 210 * 1024, // >1 MB total tool output across 5 calls
    });

    const messagesProbe = await measureHttpGet({
      url: `${harness.baseUrl}/api/sessions/${conversationId}/messages`,
      headers: { Authorization: `Bearer ${harness.token}` },
    });
    const historyProbe = await measureHttpGet({
      url: `${harness.baseUrl}/api/sessions/${conversationId}/history`,
      headers: { Authorization: `Bearer ${harness.token}` },
    });

    expect(messagesProbe.status).toBe(200);
    expect(historyProbe.status).toBe(200);
    expect(messagesProbe.decodedBodyBytes).toBeLessThan(64 * 1024);
    expect(messagesProbe.wireBytes).toBeLessThan(32 * 1024);
    expect(historyProbe.decodedBodyBytes).toBeLessThan(64 * 1024);
    expect(historyProbe.wireBytes).toBeLessThan(32 * 1024);
  });

  it('F3.3: live 512 KiB high-frequency exec_command turn stays within WS compact byte & frame budget', async () => {
    const harness = await bootHarness();
    const { conversationId } = await harness.createSeededSession();
    const runId = `run-f3-3-${crypto.randomUUID()}`;
    const toolCallId = `tc-f3-3-${crypto.randomUUID()}`;
    const runTopic = `run:${runId}`;

    const ws = await openMeasuredWsClient({
      baseUrl: harness.baseUrl,
      token: harness.token,
      subscriptions: [{ topic: runTopic, view: 'compact' }],
    });
    await ws.waitForFrame((msg) => msg.kind === 'realtime.subscribed' && msg.payload.topic === runTopic);
    const baseline = ws.totals();

    await harness.runScriptedTurn({
      conversationId,
      runId,
      content: 'run 1000-chunk command',
      handler: async function* () {
        yield {
          type: 'tool_execution_start',
          toolCallId,
          toolName: 'exec_command',
          args: { cmd: 'seq 1 1000' },
        } as unknown as ProcessDirectStreamEvent;
        const chunk512 = `${'B'.repeat(511)}\n`;
        for (let i = 0; i < 1_000; i += 1) {
          yield buildExecUpdateEvent(toolCallId, chunk512);
        }
        yield buildExecEndEvent(toolCallId, '512KiB completed');
      },
    });

    await ws.waitForFrame(
      (msg) =>
        msg.kind === 'realtime.event'
        && msg.payload.topic === runTopic
        && msg.payload.event === 'run_end',
    );

    const delta = ws.deltaSince(baseline);
    expect(delta.decodedBytes).toBeLessThan(16 * 1024);
    expect(delta.messages).toBeLessThan(20);
    await ws.close();
  });

  it('F3.4: reconnect resume with afterSeq replays only the delta turn within budget', async () => {
    const harness = await bootHarness();
    const { conversationId } = await harness.createSeededSession();
    const runId = `run-f3-4-${crypto.randomUUID()}`;
    const runTopic = `run:${runId}`;

    const ws1 = await openMeasuredWsClient({
      baseUrl: harness.baseUrl,
      token: harness.token,
      subscriptions: [{ topic: runTopic }],
    });
    await ws1.waitForFrame((msg) => msg.kind === 'realtime.subscribed' && msg.payload.topic === runTopic);

    // Emit initial turn with 20 text deltas before disconnecting.
    const events: string[] = [];
    for (let i = 0; i < 20; i += 1) {
      const ev = harness.realtime.broker.publish(runTopic, 'assistant_delta', {
        type: 'assistant_delta',
        runId,
        conversationId,
        timestamp: Date.now(),
        payload: { messageId: 'm1', delta: `word-${i} ` },
      });
      events.push(ev.messageId);
    }

    const lastSeenFrame = await ws1.waitForFrame(
      (msg) =>
        msg.kind === 'realtime.event'
        && msg.payload.topic === runTopic
        && msg.payload.seq === 20,
    );
    const cursorSeq = lastSeenFrame.kind === 'realtime.event' ? lastSeenFrame.payload.seq : 20;
    await ws1.close();

    // Publish 2 new events while disconnected.
    harness.realtime.broker.publish(runTopic, 'assistant_delta', {
      type: 'assistant_delta',
      runId,
      conversationId,
      timestamp: Date.now(),
      payload: { messageId: 'm1', delta: 'resumed-tail' },
    });
    harness.realtime.broker.publish(runTopic, 'run_end', {
      type: 'run_end',
      runId,
      conversationId,
      timestamp: Date.now(),
      payload: { status: 'success' },
    });

    const ws2 = await openMeasuredWsClient({
      baseUrl: harness.baseUrl,
      token: harness.token,
    });
    const baseline2 = ws2.totals();
    ws2.subscribe([{ topic: runTopic, afterSeq: cursorSeq }]);

    const missedTailFrame = await ws2.waitForFrame(
      (msg) =>
        msg.kind === 'realtime.event'
        && msg.payload.topic === runTopic
        && msg.payload.seq === 21
        && msg.payload.event === 'assistant_delta',
    );
    expect(
      missedTailFrame.kind === 'realtime.event'
        ? (missedTailFrame.payload.data as { readonly payload?: { readonly delta?: string } })?.payload?.delta
        : undefined,
    ).toBe('resumed-tail');

    await ws2.waitForFrame(
      (msg) =>
        msg.kind === 'realtime.event'
        && msg.payload.topic === runTopic
        && msg.payload.event === 'run_end',
    );
    const resumeDelta = ws2.deltaSince(baseline2);
    expect(resumeDelta.wireBytes).toBeLessThan(8 * 1024);
    expect(resumeDelta.messages).toBeLessThanOrEqual(5);
    await ws2.close();
  });

  it('F3.5: enforces typed opt-in transfer contract completeness (Required check)', async () => {
    interface TransferContractOptIn {
      readonly includeToolDetails: boolean;
      readonly historyView: 'compact' | 'full';
      readonly realtimeView: 'compact' | 'full';
      readonly bypassHighFreqToolOutput: boolean;
    }

    const defaultPolicy = {
      includeToolDetails: false,
      historyView: 'full',
      realtimeView: 'compact',
      bypassHighFreqToolOutput: true,
    } as const satisfies Required<TransferContractOptIn>;

    expect(defaultPolicy.includeToolDetails).toBe(false);
    expect(defaultPolicy.bypassHighFreqToolOutput).toBe(true);

    const harness = await bootHarness();
    const { conversationId, largeOutput } = await seedSessionWithLargeToolCall(harness, {
      resultBytes: 4 * 1024,
    });

    const optIn = await harness.fetchJson<{
      readonly ok: boolean;
      readonly payload: {
        readonly messages: ReadonlyArray<{
          readonly toolCalls?: ReadonlyArray<{ readonly result?: string }>;
        }>;
      };
    }>(`/api/sessions/${conversationId}/messages?includeToolDetails=1`);

    expect(optIn.status).toBe(200);
    const tc = optIn.data.payload.messages.find((m) => m.toolCalls?.length)?.toolCalls?.[0];
    expect(tc?.result).toBe(largeOutput);
  });
});
