import crypto from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import type { ProcessDirectStreamEvent } from '../../src/agent/service/process-direct-streaming.ts';
import { proofDigest, requestProofMessage } from '../../src/gateway/security/device-request-proof.ts';
import {
  MAX_FINISHED_TOOLS,
  MAX_LIVE_TOOLS,
  TOOL_OUTPUT_MAX_APPEND_CHARS,
  TOOL_OUTPUT_REPLACE_INTERVAL_MS,
  TOOL_OUTPUT_TAIL_CHARS,
} from '../../src/realtime/tool-output-hub.ts';
import { createDevice, issueDeviceTokenPair } from '../../src/storage/sqlite/device-access-repository.ts';
import { getOrCreateGatewayIdentity } from '../../src/storage/sqlite/gateway-identity-repository.ts';
import { createGatewayHarness, type GatewayHarness } from './helpers/gateway-harness.ts';
import { measureHttpGet, openMeasuredWsClient, type HttpTransferMeasurement } from './helpers/transfer-probe.ts';
import { connectRawWs } from './helpers/ws-client.ts';

function buildExecUpdateEvent(toolCallId: string, delta: string): ProcessDirectStreamEvent {
  return {
    type: 'tool_execution_update',
    toolCallId,
    toolName: 'exec_command',
    args: { cmd: 'stream' },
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
        command: 'stream',
        exitCode: 0,
        aggregatedOutput: finalOutput,
        truncated: false,
      },
    },
  } as unknown as ProcessDirectStreamEvent;
}

function hasLoneSurrogates(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = i + 1 < text.length ? text.charCodeAt(i + 1) : 0;
      if (next < 0xdc00 || next > 0xdfff) return true;
      i += 1;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true;
    }
  }
  return false;
}

function assertWithinTransferBudget(
  measurement: HttpTransferMeasurement,
  budget: { readonly maxDecodedBytes: number; readonly maxWireBytes: number; readonly label: string },
): void {
  if (measurement.decodedBodyBytes > budget.maxDecodedBytes) {
    throw new Error(
      `Transfer budget breach [${budget.label}]: decodedBodyBytes=${measurement.decodedBodyBytes} > ${budget.maxDecodedBytes}`,
    );
  }
  if (measurement.wireBytes > budget.maxWireBytes) {
    throw new Error(
      `Transfer budget breach [${budget.label}]: wireBytes=${measurement.wireBytes} > ${budget.maxWireBytes}`,
    );
  }
}

describe('Tier 2 P0-1: Tool Output Bypass, Stripped Snapshots & Transfer Budget Boundaries', () => {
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

  // ── F1: In-Memory Tool Output Bypass Hub Boundaries ──────────────────────

  it('F1.B1: switches to replace + 500ms throttle on >16 KiB append overflow while keeping UTF-16 surrogates and ANSI CSI intact', async () => {
    const harness = await bootHarness();
    const runId = `run-f1-b1-${crypto.randomUUID()}`;
    const toolCallId = `tc-f1-b1-${crypto.randomUUID()}`;
    const outputTopic = `tool-output:${runId}:${toolCallId}`;

    const ws = await connectRawWs(harness.baseUrl, harness.token, {
      subscriptions: [{ topic: outputTopic }],
    });

    // Wait for initial replace frame so lastFrameAt is armed and needsReplace becomes false.
    await ws.waitForEvent(
      (msg) =>
        msg.kind === 'realtime.event'
        && msg.payload.topic === outputTopic
        && (msg.payload.data as { readonly kind?: string })?.kind === 'replace',
    );

    // Emit > TOOL_OUTPUT_MAX_APPEND_CHARS (16 KiB) in one burst with split UTF-16 surrogate & split ANSI CSI.
    const rocket = '🚀';
    const halfSize = Math.floor(TOOL_OUTPUT_MAX_APPEND_CHARS / 2) + 1024;
    const chunkA = `${'A'.repeat(halfSize)}${rocket[0]}`;
    const chunkB = `${rocket[1]}${'B'.repeat(halfSize)}\u001b[3`;
    const chunkC = `2mok\u001b[0m\n`;

    harness.realtime.toolOutputHub.append({ runId, toolCallId, chunk: chunkA });
    harness.realtime.toolOutputHub.append({ runId, toolCallId, chunk: chunkB });
    harness.realtime.toolOutputHub.append({ runId, toolCallId, chunk: chunkC });

    const overflowFrameMsg = await ws.waitForEvent<{
      readonly kind: 'replace' | 'append';
      readonly text: string;
      readonly running: boolean;
    }>(
      (msg) =>
        msg.kind === 'realtime.event'
        && msg.payload.topic === outputTopic
        && ((msg.payload.data as { readonly text?: string })?.text ?? '').includes('2mok'),
    );
    const overflowAt = Date.now();
    const overflowData = overflowFrameMsg.data!;

    expect(overflowData.kind).toBe('replace');
    expect(overflowData.running).toBe(true);
    expect(hasLoneSurrogates(overflowData.text)).toBe(false);
    expect(overflowData.text).toContain('🚀');
    expect(overflowData.text).toContain('\u001b[32mok\u001b[0m');

    // Immediately emit another small chunk; overflow engaged TOOL_OUTPUT_REPLACE_INTERVAL_MS (500ms).
    harness.realtime.toolOutputHub.append({ runId, toolCallId, chunk: 'POST-OVERFLOW-LINE\n' });
    await ws.waitForEvent(
      (msg) =>
        msg.kind === 'realtime.event'
        && msg.payload.topic === outputTopic
        && ((msg.payload.data as { readonly text?: string })?.text ?? '').includes('POST-OVERFLOW-LINE'),
    );
    const elapsedMs = Date.now() - overflowAt;
    expect(elapsedMs).toBeGreaterThanOrEqual(TOOL_OUTPUT_REPLACE_INTERVAL_MS - 80);

    harness.realtime.toolOutputHub.finish({ runId, toolCallId, finalOutput: 'done' });
    await ws.waitForEvent(
      (msg) =>
        msg.kind === 'realtime.event'
        && msg.payload.topic === outputTopic
        && (msg.payload.data as { readonly running?: boolean })?.running === false,
    );
    await ws.close();
  });

  it('F1.B2: enforces MAX_LIVE_TOOLS (64) and MAX_FINISHED_TOOLS (16) LRU eviction bounds', async () => {
    const harness = await bootHarness();
    const liveRunId = `run-f1-b2-live-${crypto.randomUUID()}`;
    const oldestLiveTc = 'tc-live-0';
    const oldestLiveTopic = `tool-output:${liveRunId}:${oldestLiveTc}`;

    const wsLive = await connectRawWs(harness.baseUrl, harness.token, {
      subscriptions: [{ topic: oldestLiveTopic }],
    });
    await wsLive.waitForEvent(
      (msg) => msg.kind === 'realtime.event' && msg.payload.topic === oldestLiveTopic,
    );

    // Emit into tc-live-0 so subscriber receives its live text.
    harness.realtime.broker.publish(`run:${liveRunId}`, 'command_output_delta', {
      type: 'command_output_delta',
      runId: liveRunId,
      payload: { toolCallId: oldestLiveTc, stream: 'stdout', delta: 'LIVE-ZERO-DATA\n' },
    });
    await wsLive.waitForEvent(
      (msg) =>
        msg.kind === 'realtime.event'
        && msg.payload.topic === oldestLiveTopic
        && ((msg.payload.data as { readonly text?: string })?.text ?? '').includes('LIVE-ZERO-DATA'),
    );

    // Emit 64 additional distinct live tools (total 65 > MAX_LIVE_TOOLS=64), evicting tc-live-0.
    for (let i = 1; i <= MAX_LIVE_TOOLS; i += 1) {
      harness.realtime.broker.publish(`run:${liveRunId}`, 'command_output_delta', {
        type: 'command_output_delta',
        runId: liveRunId,
        payload: { toolCallId: `tc-live-${i}`, stream: 'stdout', delta: `live-${i}\n` },
      });
    }

    const evictedLiveFrame = await wsLive.waitForEvent<{
      readonly kind: string;
      readonly text: string;
    }>(
      (msg) =>
        msg.kind === 'realtime.event'
        && msg.payload.topic === oldestLiveTopic
        && (msg.payload.data as { readonly kind?: string; readonly text?: string })?.kind === 'replace'
        && (msg.payload.data as { readonly text?: string })?.text === '',
    );
    expect(evictedLiveFrame.data?.kind).toBe('replace');
    expect(evictedLiveFrame.data?.text).toBe('');
    await wsLive.close();

    // Finished LRU bound: finish MAX_FINISHED_TOOLS + 1 (17) distinct tools.
    const finRunId = `run-f1-b2-fin-${crypto.randomUUID()}`;
    for (let i = 0; i <= MAX_FINISHED_TOOLS; i += 1) {
      harness.realtime.broker.publish(`run:${finRunId}`, 'tool_end', {
        type: 'tool_end',
        runId: finRunId,
        payload: {
          toolCallId: `tc-fin-${i}`,
          toolName: 'exec_command',
          status: 'success',
          result: { text: `FINISHED-OUTPUT-${i}` },
        },
      });
    }

    const evictedFinTopic = `tool-output:${finRunId}:tc-fin-0`;
    const retainedFinTopic = `tool-output:${finRunId}:tc-fin-1`;
    const wsFin = await connectRawWs(harness.baseUrl, harness.token, {
      subscriptions: [{ topic: evictedFinTopic }, { topic: retainedFinTopic }],
    });

    const evictedFinFrame = await wsFin.waitForEvent<{ readonly kind: string; readonly text: string }>(
      (msg) => msg.kind === 'realtime.event' && msg.payload.topic === evictedFinTopic,
    );
    const retainedFinFrame = await wsFin.waitForEvent<{
      readonly kind: string;
      readonly text: string;
      readonly running: boolean;
    }>((msg) => msg.kind === 'realtime.event' && msg.payload.topic === retainedFinTopic);

    expect(evictedFinFrame.data?.kind).toBe('replace');
    expect(evictedFinFrame.data?.text).toBe('');
    expect(retainedFinFrame.data?.kind).toBe('replace');
    expect(retainedFinFrame.data?.running).toBe(false);
    expect(retainedFinFrame.data?.text).toBe('FINISHED-OUTPUT-1');
    await wsFin.close();
  });

  it('F1.B3: rejects malformed tool-output topics with FORBIDDEN_TOPIC and handles unknown valid toolCallId safely', async () => {
    const harness = await bootHarness();
    const ws = await connectRawWs(harness.baseUrl, harness.token);

    for (const badTopic of ['tool-output:', 'tool-output:run1:', 'tool-output::tc1', 'tool-output:runonly']) {
      ws.subscribe([{ topic: badTopic }]);
      const errFrame = await ws.waitForEvent((msg) => msg.kind === 'realtime.error');
      expect(errFrame.kind).toBe('realtime.error');
      if (errFrame.kind === 'realtime.error') {
        expect(errFrame.payload.code).toBe('FORBIDDEN_TOPIC');
        expect(errFrame.payload.message).toContain(badTopic);
      }
    }

    // Valid format for non-existent run/toolCallId subscribes cleanly with empty initial frame and settles on finishRun.
    const unknownRunId = `run-unknown-${crypto.randomUUID()}`;
    const unknownTopic = `tool-output:${unknownRunId}:missing-tc`;
    ws.subscribe([{ topic: unknownTopic }]);
    await ws.waitForEvent((msg) => msg.kind === 'realtime.subscribed' && msg.payload.topic === unknownTopic);
    const emptyInitial = await ws.waitForEvent<{ readonly kind: string; readonly text: string; readonly running: boolean }>(
      (msg) => msg.kind === 'realtime.event' && msg.payload.topic === unknownTopic,
    );
    expect(emptyInitial.data).toMatchObject({ kind: 'replace', text: '', truncated: false, running: true });

    harness.realtime.completeTopic(`run:${unknownRunId}`);
    const settled = await ws.waitForEvent<{ readonly running: boolean }>(
      (msg) =>
        msg.kind === 'realtime.event'
        && msg.payload.topic === unknownTopic
        && (msg.payload.data as { readonly running?: boolean })?.running === false,
    );
    expect(settled.data?.running).toBe(false);
    await ws.close();
  });

  it('F1.B4: allows sessions.read on tool-output:* while denying run:*, and enforces TOO_MANY_SUBSCRIPTIONS (>100)', async () => {
    const harness = await bootHarness();
    const runId = `run-f1-b4-${crypto.randomUUID()}`;
    const toolCallId = `tc-f1-b4-${crypto.randomUUID()}`;

    // Restricted ticket with sessions.read only (no agents.run).
    const readOnlyTicket = harness.realtime.tickets.issue('sessions-read-only', 'web', {
      principalId: 'reader-device',
      scopes: ['sessions.read'],
    });
    const wsScoped = await connectRawWs(harness.baseUrl, harness.token, {
      clientId: 'sessions-read-only',
      clientKind: 'web',
      ticket: readOnlyTicket.ticket,
    });

    wsScoped.subscribe([{ topic: `run:${runId}` }]);
    const runErr = await wsScoped.waitForEvent((msg) => msg.kind === 'realtime.error');
    if (runErr.kind === 'realtime.error') {
      expect(runErr.payload.code).toBe('FORBIDDEN_TOPIC');
    }

    const outputTopic = `tool-output:${runId}:${toolCallId}`;
    wsScoped.subscribe([{ topic: outputTopic }]);
    const subOk = await wsScoped.waitForEvent(
      (msg) => msg.kind === 'realtime.subscribed' && msg.payload.topic === outputTopic,
    );
    expect(subOk.kind).toBe('realtime.subscribed');
    await wsScoped.close();

    // MAX_SUBSCRIPTIONS = 100 boundary check on owner WS.
    const wsLimit = await connectRawWs(harness.baseUrl, harness.token);
    const uniqueTopics = Array.from({ length: 100 }, () => ({ topic: `session:${crypto.randomUUID()}` }));
    expect(uniqueTopics).toHaveLength(100);
    wsLimit.subscribe(uniqueTopics);
    for (const item of uniqueTopics) {
      await wsLimit.waitForEvent(
        (msg) => msg.kind === 'realtime.subscribed' && msg.payload.topic === item.topic,
      );
    }

    wsLimit.subscribe([{ topic: `session:${crypto.randomUUID()}` }]);
    const tooManyErr = await wsLimit.waitForEvent((msg) => msg.kind === 'realtime.error');
    expect(tooManyErr.kind).toBe('realtime.error');
    if (tooManyErr.kind === 'realtime.error') {
      expect(tooManyErr.payload.code).toBe('TOO_MANY_SUBSCRIPTIONS');
    }
    await wsLimit.close();
  });

  it('F1.B5: duplicate same-WS subscribe replacement and unsubscribe leave independent WS subscriber intact', async () => {
    const harness = await bootHarness();
    const runId = `run-f1-b5-${crypto.randomUUID()}`;
    const toolCallId = `tc-f1-b5-${crypto.randomUUID()}`;
    const outputTopic = `tool-output:${runId}:${toolCallId}`;

    const wsA = await connectRawWs(harness.baseUrl, harness.token, {
      subscriptions: [{ topic: outputTopic }],
    });
    const wsB = await connectRawWs(harness.baseUrl, harness.token, {
      subscriptions: [{ topic: outputTopic }],
    });

    await wsA.waitForEvent((msg) => msg.kind === 'realtime.event' && msg.payload.topic === outputTopic);
    await wsB.waitForEvent((msg) => msg.kind === 'realtime.event' && msg.payload.topic === outputTopic);

    // Duplicate subscribe on wsA replaces only wsA's handle; wsB remains untouched.
    wsA.subscribe([{ topic: outputTopic }]);
    await wsA.waitForEvent((msg) => msg.kind === 'realtime.subscribed' && msg.payload.topic === outputTopic);

    harness.realtime.toolOutputHub.append({ runId, toolCallId, chunk: 'SHARED-CHUNK-1\n' });
    await wsA.waitForEvent(
      (msg) =>
        msg.kind === 'realtime.event'
        && msg.payload.topic === outputTopic
        && ((msg.payload.data as { readonly text?: string })?.text ?? '').includes('SHARED-CHUNK-1'),
    );
    await wsB.waitForEvent(
      (msg) =>
        msg.kind === 'realtime.event'
        && msg.payload.topic === outputTopic
        && ((msg.payload.data as { readonly text?: string })?.text ?? '').includes('SHARED-CHUNK-1'),
    );

    // Now unsubscribe wsA and confirm wsB still receives subsequent chunks + final settlement while wsA does not.
    wsA.unsubscribe([outputTopic]);
    await new Promise<void>((resolve) => setTimeout(resolve, 40));

    harness.realtime.toolOutputHub.append({ runId, toolCallId, chunk: 'ONLY-WSB-CHUNK-2\n' });
    harness.realtime.toolOutputHub.finish({ runId, toolCallId, finalOutput: 'SHARED-CHUNK-1\nONLY-WSB-CHUNK-2\n' });

    await wsB.waitForEvent(
      (msg) =>
        msg.kind === 'realtime.event'
        && msg.payload.topic === outputTopic
        && (msg.payload.data as { readonly running?: boolean })?.running === false,
    );

    const wsALeaks = wsA
      .frames()
      .filter(
        (msg) =>
          msg.kind === 'realtime.event'
          && msg.payload.topic === outputTopic
          && JSON.stringify(msg.payload.data).includes('ONLY-WSB-CHUNK-2'),
      );
    expect(wsALeaks).toHaveLength(0);
    expect(JSON.stringify(wsB.frames())).toContain('ONLY-WSB-CHUNK-2');

    await wsA.close();
    await wsB.close();
  });

  it('F1.B6: truncates >256 KiB tool_end realtime payloads with marker while bypassing non-exec_command updates', async () => {
    const harness = await bootHarness();
    const { conversationId } = await harness.createSeededSession();
    const runId = `run-f1-b6-${crypto.randomUUID()}`;
    const toolCallId = `tc-f1-b6-${crypto.randomUUID()}`;
    const runTopic = `run:${runId}`;
    const outputTopic = `tool-output:${runId}:${toolCallId}`;

    const ws = await connectRawWs(harness.baseUrl, harness.token, {
      subscriptions: [{ topic: runTopic }, { topic: outputTopic }],
    });
    await ws.waitForEvent((msg) => msg.kind === 'realtime.subscribed' && msg.payload.topic === outputTopic);

    const hugeResultText = `${'M'.repeat(300 * 1024)}\nEND-MARKER`;
    let partialOutputMsg:
      | Awaited<
          ReturnType<
            typeof ws.waitForEvent<{
              readonly kind?: string;
              readonly text?: string;
              readonly running?: boolean;
            }>
          >
        >
      | undefined;

    await harness.runScriptedTurn({
      conversationId,
      runId,
      content: 'run huge mcp tool',
      handler: async function* () {
        yield {
          type: 'tool_execution_start',
          toolCallId,
          toolName: 'mcp_query',
          args: { q: 'dump' },
        } as unknown as ProcessDirectStreamEvent;
        yield {
          type: 'tool_execution_update',
          toolCallId,
          toolName: 'mcp_query',
          partialResult: {
            content: [{ type: 'text', text: 'MCP-PARTIAL-DELTA\n' }],
          },
        } as unknown as ProcessDirectStreamEvent;
        // Wait for the live bypass frame before tool_execution_end overwrites ToolOutputHub's buffer.
        partialOutputMsg = await ws.waitForEvent<{
          readonly kind?: string;
          readonly text?: string;
          readonly running?: boolean;
        }>(
          (msg) =>
            msg.kind === 'realtime.event'
            && msg.payload.topic === outputTopic
            && (msg.payload.data as { readonly running?: boolean })?.running === true
            && ((msg.payload.data as { readonly text?: string })?.text ?? '').includes('MCP-PARTIAL-DELTA'),
        );
        yield {
          type: 'tool_execution_end',
          toolCallId,
          toolName: 'mcp_query',
          isError: false,
          result: {
            content: [{ type: 'text', text: hugeResultText }],
            details: { raw: hugeResultText },
          },
        } as unknown as ProcessDirectStreamEvent;
      },
    });

    expect(partialOutputMsg).toBeDefined();
    expect(partialOutputMsg?.data?.running).toBe(true);
    expect(partialOutputMsg?.data?.text).toContain('MCP-PARTIAL-DELTA');

    const toolEndMsg = await ws.waitForEvent<{
      readonly payload?: {
        readonly result?: {
          readonly text?: string;
          readonly content?: ReadonlyArray<{ readonly type?: string; readonly text?: string }>;
          readonly details?: { readonly truncated?: boolean; readonly reason?: string; readonly originalBytes?: number };
        };
      };
    }>(
      (msg) =>
        msg.kind === 'realtime.event'
        && msg.payload.topic === runTopic
        && msg.payload.event === 'tool_end',
    );
    const settledOutputMsg = await ws.waitForEvent<{
      readonly text: string;
      readonly truncated: boolean;
      readonly running: boolean;
    }>(
      (msg) =>
        msg.kind === 'realtime.event'
        && msg.payload.topic === outputTopic
        && (msg.payload.data as { readonly running?: boolean })?.running === false,
    );

    const runEvents = ws
      .frames()
      .filter((msg) => msg.kind === 'realtime.event' && msg.payload.topic === runTopic)
      .map((msg) => (msg.kind === 'realtime.event' ? msg.payload.event : ''));
    expect(runEvents).not.toContain('tool_update');

    const rtResult = toolEndMsg.data?.payload?.result;
    const rtText = rtResult?.text ?? rtResult?.content?.find((c) => typeof c.text === 'string')?.text ?? '';
    expect(rtResult?.details?.truncated).toBe(true);
    expect(rtResult?.details?.reason).toBe('realtime_payload_limit');
    expect(rtResult?.details?.originalBytes).toBeGreaterThan(256 * 1024);
    expect(rtText).toContain('[Tool result truncated for realtime delivery. The complete result remains in the session transcript.]');

    expect(settledOutputMsg.data?.running).toBe(false);
    expect(settledOutputMsg.data?.truncated).toBe(true);
    expect((settledOutputMsg.data?.text ?? '').length).toBeLessThanOrEqual(TOOL_OUTPUT_TAIL_CHARS);
    expect(settledOutputMsg.data?.text).toContain('[Tool result truncated for realtime delivery.');
    await ws.close();
  });

  // ── F2: Stripped Session Snapshot & Lazy Tool Detail Boundaries ──────────

  async function seedMultiTurnSession(harness: GatewayHarness, turnCount: number): Promise<string> {
    const { conversationId } = await harness.createSeededSession({ name: 'F2 Boundary Session' });
    const messages: unknown[] = [];
    for (let i = 0; i < turnCount; i += 1) {
      const tcId = `tc-page-${i}`;
      messages.push(
        { role: 'user', content: `Prompt ${i}`, timestamp: 1_700_000_000_000 + i * 100 },
        {
          role: 'assistant',
          content: [{ type: 'toolCall', id: tcId, name: 'exec_command', arguments: { cmd: `echo ${i}` } }],
          timestamp: 1_700_000_000_010 + i * 100,
        },
        {
          role: 'toolResult',
          toolCallId: tcId,
          toolName: 'exec_command',
          content: [{ type: 'text', text: `result-${i}-${'X'.repeat(512)}` }],
          details: { exitCode: 0 },
          isError: false,
          timestamp: 1_700_000_000_020 + i * 100,
        },
        {
          role: 'assistant',
          content: [{ type: 'text', text: `Done ${i}` }],
          timestamp: 1_700_000_000_030 + i * 100,
        },
      );
    }
    await harness.sessionIndex.saveMessages(conversationId, messages);
    return conversationId;
  }

  it('F2.B1: rejects invalid before cursors (400) and clamps limit=0 -> 1 and limit=999 -> <=200', async () => {
    const harness = await bootHarness();
    const conversationId = await seedMultiTurnSession(harness, 4);

    for (const badBefore of ['-1', '01', 'abc', '']) {
      const msgRes = await harness.fetchRaw(
        `/api/sessions/${conversationId}/messages?before=${encodeURIComponent(badBefore)}`,
      );
      expect(msgRes.status).toBe(400);

      const histRes = await harness.fetchRaw(
        `/api/sessions/${conversationId}/history?before=${encodeURIComponent(badBefore)}`,
      );
      expect(histRes.status).toBe(400);
    }

    const minMessages = await harness.fetchJson<{
      readonly ok: boolean;
      readonly payload: { readonly messages: unknown[] };
      readonly pagination: { readonly limit: number };
    }>(`/api/sessions/${conversationId}/messages?limit=0`);
    expect(minMessages.status).toBe(200);
    expect(minMessages.data.pagination.limit).toBe(1);
    expect(minMessages.data.payload.messages).toHaveLength(1);

    const maxMessages = await harness.fetchJson<{
      readonly pagination: { readonly limit: number };
    }>(`/api/sessions/${conversationId}/messages?limit=999`);
    expect(maxMessages.status).toBe(200);
    expect(maxMessages.data.pagination.limit).toBeLessThanOrEqual(200);

    const minHistory = await harness.fetchJson<{
      readonly session: { readonly messages: unknown[] };
      readonly pagination: { readonly limit: number };
    }>(`/api/sessions/${conversationId}/history?limit=0`);
    expect(minHistory.status).toBe(200);
    expect(minHistory.data.pagination.limit).toBe(1);
    expect(minHistory.data.session.messages).toHaveLength(1);

    const maxHistory = await harness.fetchJson<{
      readonly pagination: { readonly limit: number };
    }>(`/api/sessions/${conversationId}/history?limit=999`);
    expect(maxHistory.status).toBe(200);
    expect(maxHistory.data.pagination.limit).toBeLessThanOrEqual(200);
  });

  it('F2.B2: returns 400 on invalid toolCallId (>256 chars, %20 whitespace) and 404 on missing session/toolCallId', async () => {
    const harness = await bootHarness();
    const conversationId = await seedMultiTurnSession(harness, 1);

    const tooLong = 'a'.repeat(257);
    const resTooLong = await harness.fetchJson<{ readonly error?: string }>(
      `/api/sessions/${conversationId}/tool-calls/${tooLong}`,
    );
    expect(resTooLong.status).toBe(400);
    expect(resTooLong.data.error).toBe('Invalid tool call id');

    const resWhitespace = await harness.fetchJson<{ readonly error?: string }>(
      `/api/sessions/${conversationId}/tool-calls/%20`,
    );
    expect(resWhitespace.status).toBe(400);
    expect(resWhitespace.data.error).toBe('Invalid tool call id');

    const missingSessionId = crypto.randomUUID();
    expect((await harness.fetchRaw(`/api/sessions/${missingSessionId}/messages`)).status).toBe(404);
    expect((await harness.fetchRaw(`/api/sessions/${missingSessionId}/history`)).status).toBe(404);
    expect((await harness.fetchRaw(`/api/sessions/${missingSessionId}/tool-calls/tc-page-0`)).status).toBe(404);
    expect((await harness.fetchRaw(`/api/sessions/${conversationId}/tool-calls/unknown-tc-id`)).status).toBe(404);
  });

  it('F2.B3: enforces 401/403 sessions.read scope and strips result/details on includeToolDetails=0/false/yes while preserving hasResult & isError', async () => {
    const harness = await bootHarness();
    const { conversationId } = await harness.createSeededSession({ name: 'Scope & Status Session' });

    const errorTcId = 'tc-err-1';
    const pendingTcId = 'tc-pending-1';
    const okTcId = 'tc-ok-1';

    await harness.sessionIndex.saveMessages(conversationId, [
      { role: 'user', content: 'run three tools', timestamp: 1_700_000_000_000 },
      {
        role: 'assistant',
        content: [
          { type: 'toolCall', id: okTcId, name: 'exec_command', arguments: { cmd: 'true' } },
          { type: 'toolCall', id: errorTcId, name: 'exec_command', arguments: { cmd: 'false' } },
          { type: 'toolCall', id: pendingTcId, name: 'exec_command', arguments: { cmd: 'sleep 10' } },
        ],
        timestamp: 1_700_000_000_010,
      },
      {
        role: 'toolResult',
        toolCallId: okTcId,
        toolName: 'exec_command',
        content: [{ type: 'text', text: 'OK-SECRET-BODY' }],
        details: { exitCode: 0 },
        isError: false,
        timestamp: 1_700_000_000_020,
      },
      {
        role: 'toolResult',
        toolCallId: errorTcId,
        toolName: 'exec_command',
        content: [{ type: 'text', text: 'ERR-SECRET-TRACE' }],
        details: { exitCode: 1 },
        isError: true,
        timestamp: 1_700_000_000_030,
      },
    ]);

    // 401 unauthenticated
    for (const path of [
      `/api/sessions/${conversationId}/messages`,
      `/api/sessions/${conversationId}/history`,
      `/api/sessions/${conversationId}/tool-calls/${okTcId}`,
    ]) {
      const unauth = await fetch(`${harness.baseUrl}${path}`);
      expect(unauth.status).toBe(401);
    }

    // 403 paired device token lacking sessions.read scope
    const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
    const device = createDevice({
      displayName: 'Read-Nothing Mobile',
      platform: 'ios',
      publicKeyJwk: publicKey.export({ format: 'jwk' }) as crypto.webcrypto.JsonWebKey,
      scopes: ['gateway.status'],
    });
    const { accessToken } = issueDeviceTokenPair(device.id);
    const gatewayId = getOrCreateGatewayIdentity().id;

    for (const path of [
      `/api/sessions/${conversationId}/messages`,
      `/api/sessions/${conversationId}/history`,
      `/api/sessions/${conversationId}/tool-calls/${okTcId}`,
    ]) {
      const timestamp = Date.now();
      const nonce = crypto.randomBytes(16).toString('base64url');
      const digest = proofDigest('');
      const msg = requestProofMessage({
        gatewayId,
        credential: accessToken,
        method: 'GET',
        target: path,
        headers: () => undefined,
        proof: { timestamp, nonce, digest },
      });
      const sig = crypto
        .sign('sha256', Buffer.from(msg), { key: privateKey, dsaEncoding: 'ieee-p1363' })
        .toString('base64url');
      const res = await fetch(`${harness.baseUrl}${path}`, {
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'X-Xopc-Proof': `${timestamp}.${nonce}.${digest}.${sig}`,
        },
      });
      expect(res.status).toBe(403);
      const errJson = (await res.json()) as { readonly error?: string; readonly message?: string };
      expect(errJson.error).toBe('Forbidden');
      expect(errJson.message).toContain('sessions.read');
    }

    // Non-opt-in includeToolDetails values ('0', 'false', 'yes') still strip result & details on /messages and /history,
    // while /history preserves hasResult & isError accurately across ok, error, and pending tool calls.
    for (const flag of ['0', 'false', 'yes']) {
      const msgRes = await harness.fetchJson<{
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
      }>(`/api/sessions/${conversationId}/messages?includeToolDetails=${flag}`);
      expect(msgRes.status).toBe(200);
      const msgAssistant = msgRes.data.payload.messages.find((m) => m.toolCalls && m.toolCalls.length === 3);
      expect(msgAssistant).toBeDefined();
      for (const tc of msgAssistant!.toolCalls!) {
        expect(tc.result).toBeUndefined();
        expect(tc.details).toBeUndefined();
      }
      expect(msgAssistant!.toolCalls!.find((c) => c.id === okTcId)?.hasResult).toBe(true);
      expect(msgAssistant!.toolCalls!.find((c) => c.id === errorTcId)?.hasResult).toBe(true);
      expect(msgAssistant!.toolCalls!.find((c) => c.id === pendingTcId)?.hasResult).toBeUndefined();

      const histRes = await harness.fetchJson<{
        readonly session: {
          readonly messages: ReadonlyArray<{
            readonly toolCalls?: ReadonlyArray<{
              readonly id?: string;
              readonly result?: string;
              readonly details?: unknown;
              readonly hasResult?: boolean;
              readonly isError?: boolean;
            }>;
          }>;
        };
      }>(`/api/sessions/${conversationId}/history?includeToolDetails=${flag}`);
      expect(histRes.status).toBe(200);
      const assistant = histRes.data.session.messages.find((m) => m.toolCalls && m.toolCalls.length === 3);
      expect(assistant).toBeDefined();

      const okCall = assistant!.toolCalls!.find((c) => c.id === okTcId)!;
      const errCall = assistant!.toolCalls!.find((c) => c.id === errorTcId)!;
      const pendingCall = assistant!.toolCalls!.find((c) => c.id === pendingTcId)!;

      expect(okCall.result).toBeUndefined();
      expect(okCall.details).toBeUndefined();
      expect(okCall.hasResult).toBe(true);
      expect(okCall.isError).toBe(false);

      expect(errCall.result).toBeUndefined();
      expect(errCall.details).toBeUndefined();
      expect(errCall.hasResult).toBe(true);
      expect(errCall.isError).toBe(true);

      expect(pendingCall.result).toBeUndefined();
      expect(pendingCall.details).toBeUndefined();
      expect(pendingCall.hasResult).toBeUndefined();
      expect(pendingCall.isError).toBeUndefined();
    }

    // Lazy endpoint handles both error tool call and pending tool call cleanly.
    const errDetail = await harness.fetchJson<{
      readonly toolCallId: string;
      readonly result?: string;
      readonly isError: boolean;
    }>(`/api/sessions/${conversationId}/tool-calls/${errorTcId}`);
    expect(errDetail.status).toBe(200);
    expect(errDetail.data.result).toBe('ERR-SECRET-TRACE');
    expect(errDetail.data.isError).toBe(true);

    const pendingDetail = await harness.fetchJson<{
      readonly toolCallId: string;
      readonly result?: string;
      readonly isError: boolean;
    }>(`/api/sessions/${conversationId}/tool-calls/${pendingTcId}`);
    expect(pendingDetail.status).toBe(200);
    expect(pendingDetail.data.result).toBeUndefined();
    expect(pendingDetail.data.isError).toBe(false);
  });

  it('F2.B4: omits >1 MB tool results from /messages and /history rawContent while /tool-calls/:id returns full untruncated body with no-store', async () => {
    const harness = await bootHarness();
    const { conversationId } = await harness.createSeededSession({ name: 'Huge Lazy Detail' });
    const hugeTcId = `tc-huge-${crypto.randomUUID()}`;
    const hugeBody = `HUGE-START-${'Q'.repeat(550_000)}-HUGE-MID-${'R'.repeat(550_000)}-HUGE-END`;

    await harness.sessionIndex.saveMessages(conversationId, [
      { role: 'user', content: 'dump >1MB', timestamp: 1_700_000_000_000 },
      {
        role: 'assistant',
        content: [{ type: 'toolCall', id: hugeTcId, name: 'mcp_query', arguments: { q: 'all' } }],
        timestamp: 1_700_000_000_010,
      },
      {
        role: 'toolResult',
        toolCallId: hugeTcId,
        toolName: 'mcp_query',
        content: [{ type: 'text', text: hugeBody }],
        details: { raw: hugeBody },
        isError: false,
        timestamp: 1_700_000_000_020,
      },
    ]);

    const messagesRes = await harness.fetchRaw(`/api/sessions/${conversationId}/messages`);
    expect(messagesRes.status).toBe(200);
    const messagesText = await messagesRes.text();
    expect(messagesText).not.toContain('HUGE-START-');
    expect(messagesText).not.toContain('HUGE-MID-');
    expect(messagesText).not.toContain('HUGE-END');

    const historyRes = await harness.fetchRaw(`/api/sessions/${conversationId}/history`);
    expect(historyRes.status).toBe(200);
    const historyText = await historyRes.text();
    expect(historyText).not.toContain('HUGE-START-');
    expect(historyText).not.toContain('HUGE-MID-');
    expect(historyText).not.toContain('HUGE-END');

    const lazyRes = await harness.fetchRaw(`/api/sessions/${conversationId}/tool-calls/${hugeTcId}`);
    expect(lazyRes.status).toBe(200);
    expect(lazyRes.headers.get('cache-control')).toBe('no-store');
    const lazyJson = (await lazyRes.json()) as {
      readonly toolCallId: string;
      readonly result: string;
      readonly details?: { readonly raw?: string };
    };
    expect(lazyJson.toolCallId).toBe(hugeTcId);
    expect(lazyJson.result.length).toBe(hugeBody.length);
    expect(lazyJson.result).toBe(hugeBody);
    expect(lazyJson.details?.raw).toBe(hugeBody);
  });

  it('F2.B5: isolates /history ETag across default stripped, ?includeToolDetails=1, and ?view=compact without stale 304', async () => {
    const harness = await bootHarness();
    const conversationId = await seedMultiTurnSession(harness, 2);

    const strippedRes = await harness.fetchRaw(`/api/sessions/${conversationId}/history`);
    expect(strippedRes.status).toBe(200);
    const etagStripped = strippedRes.headers.get('etag');
    expect(etagStripped).toBeTruthy();

    // Sending stripped ETag to ?includeToolDetails=1 MUST return 200 with full details and a distinct ETag.
    const detailsRes = await harness.fetchRaw(`/api/sessions/${conversationId}/history?includeToolDetails=1`, {
      headers: { 'If-None-Match': etagStripped! },
    });
    expect(detailsRes.status).toBe(200);
    const etagDetails = detailsRes.headers.get('etag');
    expect(etagDetails).toBeTruthy();
    expect(etagDetails).not.toBe(etagStripped);
    const detailsBody = (await detailsRes.json()) as {
      readonly session: {
        readonly messages: ReadonlyArray<{
          readonly toolCalls?: ReadonlyArray<{ readonly result?: string }>;
        }>;
      };
    };
    const withDetails = detailsBody.session.messages.find((m) => m.toolCalls?.length)?.toolCalls?.[0];
    expect(withDetails?.result).toContain('result-');

    // Sending stripped or details ETag to ?view=compact MUST return 200 with a distinct compact ETag.
    const compactRes = await harness.fetchRaw(`/api/sessions/${conversationId}/history?view=compact`, {
      headers: { 'If-None-Match': etagDetails! },
    });
    expect(compactRes.status).toBe(200);
    const etagCompact = compactRes.headers.get('etag');
    expect(etagCompact).toBeTruthy();
    expect(etagCompact).not.toBe(etagStripped);
    expect(etagCompact).not.toBe(etagDetails);

    // Matching ETag on same mode returns 304, while cross-mode does not.
    const detailsNotModified = await harness.fetchRaw(
      `/api/sessions/${conversationId}/history?includeToolDetails=1`,
      { headers: { 'If-None-Match': etagDetails! } },
    );
    expect(detailsNotModified.status).toBe(304);

    const strippedWithDetailsEtag = await harness.fetchRaw(`/api/sessions/${conversationId}/history`, {
      headers: { 'If-None-Match': etagDetails! },
    });
    expect(strippedWithDetailsEtag.status).toBe(200);
  });

  // ── F3: CI Session Transfer Byte/Line Budget Gate Boundaries ─────────────

  it('F3.B1: handles <1 KiB empty session without gzip while keeping 900-row / 40-run session within stripped transfer budget', async () => {
    const harness = await bootHarness();
    const { conversationId: emptyId } = await harness.createSeededSession({ name: 'Empty Session' });

    const emptyProbe = await measureHttpGet({
      url: `${harness.baseUrl}/api/sessions/${emptyId}/messages`,
      headers: { Authorization: `Bearer ${harness.token}` },
    });
    expect(emptyProbe.status).toBe(200);
    expect(emptyProbe.decodedBodyBytes).toBeLessThan(512);
    expect(emptyProbe.encodedBodyBytes).toBeLessThan(512);
    expect(emptyProbe.wireBytes).toBeLessThan(2048);
    const emptyJson = JSON.parse(Buffer.from(emptyProbe.decodedBody).toString('utf8')) as {
      readonly payload: { readonly messages: unknown[] };
    };
    expect(emptyJson.payload.messages).toEqual([]);

    // Seed 40 runs x 23 rows/run (920 rows total, ~900-row scenario) including stale todo_write updates and 8 KiB tool outputs.
    const { conversationId: heavyId } = await harness.createSeededSession({ name: '900-Row Session' });
    const rows: unknown[] = [];
    const baseTs = 1_700_000_000_000;
    for (let run = 0; run < 40; run += 1) {
      rows.push({
        role: 'user',
        content: [{ type: 'text', text: `Run ${run}: execute checks` }],
        timestamp: baseTs + run * 1000,
      });
      rows.push({
        role: 'assistant',
        content: [{ type: 'text', text: `Run ${run} plan.` }],
        timestamp: baseTs + run * 1000 + 1,
      });
      for (let step = 0; step < 5; step += 1) {
        const execId = `heavy-exec-${run}-${step}`;
        const todoId = `heavy-todo-${run}-${step}`;
        const output = `run=${run} step=${step} payload=${'D'.repeat(8 * 1024)}`;
        const stepTs = baseTs + run * 1000 + 10 + step * 10;
        rows.push(
          {
            role: 'assistant',
            content: [{ type: 'toolCall', id: execId, name: 'exec_command', arguments: { cmd: `step ${step}` } }],
            timestamp: stepTs,
          },
          {
            role: 'toolResult',
            toolCallId: execId,
            toolName: 'exec_command',
            content: [{ type: 'text', text: output }],
            details: { exitCode: 0, stdout: output },
            isError: false,
            timestamp: stepTs + 1,
          },
          {
            role: 'assistant',
            content: [
              {
                type: 'toolCall',
                id: todoId,
                name: 'todo_write',
                arguments: { items: [{ id: `t-${step}`, content: `Step ${step}`, status: 'completed' }] },
              },
            ],
            timestamp: stepTs + 2,
          },
          {
            role: 'toolResult',
            toolCallId: todoId,
            toolName: 'todo_write',
            content: [{ type: 'text', text: JSON.stringify({ updated: step + 1 }) }],
            details: { items: [{ id: `t-${step}`, content: `Step ${step}`, status: 'completed' }] },
            isError: false,
            timestamp: stepTs + 3,
          },
        );
      }
      rows.push({
        role: 'assistant',
        content: [{ type: 'text', text: `Completed run ${run}.` }],
        timestamp: baseTs + run * 1000 + 500,
      });
    }
    expect(rows).toHaveLength(920);
    await harness.sessionIndex.saveMessages(heavyId, rows);

    const messagesProbe = await measureHttpGet({
      url: `${harness.baseUrl}/api/sessions/${heavyId}/messages?limit=50`,
      headers: { Authorization: `Bearer ${harness.token}` },
    });
    const historyProbe = await measureHttpGet({
      url: `${harness.baseUrl}/api/sessions/${heavyId}/history?limit=50`,
      headers: { Authorization: `Bearer ${harness.token}` },
    });
    const messagesMaxProbe = await measureHttpGet({
      url: `${harness.baseUrl}/api/sessions/${heavyId}/messages?limit=200`,
      headers: { Authorization: `Bearer ${harness.token}` },
    });
    const historyMaxProbe = await measureHttpGet({
      url: `${harness.baseUrl}/api/sessions/${heavyId}/history?limit=200`,
      headers: { Authorization: `Bearer ${harness.token}` },
    });

    expect(messagesProbe.status).toBe(200);
    expect(historyProbe.status).toBe(200);
    expect(messagesMaxProbe.status).toBe(200);
    expect(historyMaxProbe.status).toBe(200);
    expect(messagesProbe.contentEncoding).toBe('gzip');
    expect(historyProbe.contentEncoding).toBe('gzip');
    expect(messagesMaxProbe.contentEncoding).toBe('gzip');
    expect(historyMaxProbe.contentEncoding).toBe('gzip');

    assertWithinTransferBudget(messagesProbe, {
      label: '900-row /messages?limit=50',
      maxDecodedBytes: 64 * 1024,
      maxWireBytes: 20 * 1024,
    });
    assertWithinTransferBudget(historyProbe, {
      label: '900-row /history?limit=50',
      maxDecodedBytes: 64 * 1024,
      maxWireBytes: 24 * 1024,
    });
    assertWithinTransferBudget(messagesMaxProbe, {
      label: '900-row /messages?limit=200',
      maxDecodedBytes: 128 * 1024,
      maxWireBytes: 24 * 1024,
    });
    assertWithinTransferBudget(historyMaxProbe, {
      label: '900-row /history?limit=200',
      maxDecodedBytes: 128 * 1024,
      maxWireBytes: 28 * 1024,
    });
  });

  it('F3.B2: bounds per-page wire transfer across multi-page limit=200 before-cursor traversal', async () => {
    const harness = await bootHarness();
    const { conversationId } = await harness.createSeededSession({ name: 'Pagination Ceiling' });

    const messages: unknown[] = [];
    for (let i = 0; i < 85; i += 1) {
      const tcId = `tc-pag-${i}`;
      messages.push(
        { role: 'user', content: `Turn ${i}`, timestamp: 1_700_000_000_000 + i * 20 },
        {
          role: 'assistant',
          content: [{ type: 'toolCall', id: tcId, name: 'exec_command', arguments: { cmd: `cmd ${i}` } }],
          timestamp: 1_700_000_000_001 + i * 20,
        },
        {
          role: 'toolResult',
          toolCallId: tcId,
          toolName: 'exec_command',
          content: [{ type: 'text', text: `BODY-${i}-${'Z'.repeat(16 * 1024)}` }],
          details: { exitCode: 0 },
          isError: false,
          timestamp: 1_700_000_000_002 + i * 20,
        },
      );
    }
    await harness.sessionIndex.saveMessages(conversationId, messages);

    const page1Probe = await measureHttpGet({
      url: `${harness.baseUrl}/api/sessions/${conversationId}/history?limit=200`,
      headers: { Authorization: `Bearer ${harness.token}` },
    });
    expect(page1Probe.status).toBe(200);
    assertWithinTransferBudget(page1Probe, {
      label: 'history page1 limit=200',
      maxDecodedBytes: 96 * 1024,
      maxWireBytes: 32 * 1024,
    });

    const page1Json = JSON.parse(Buffer.from(page1Probe.decodedBody).toString('utf8')) as {
      readonly session: { readonly messages: ReadonlyArray<{ readonly id?: string }> };
      readonly pagination: {
        readonly limit: number;
        readonly hasMore: boolean;
        readonly nextBeforeCursor?: string;
      };
    };
    expect(page1Json.pagination.limit).toBe(200);
    expect(page1Json.pagination.hasMore).toBe(true);
    expect(page1Json.pagination.nextBeforeCursor).toBeTruthy();

    const page2Probe = await measureHttpGet({
      url: `${harness.baseUrl}/api/sessions/${conversationId}/history?limit=200&before=${encodeURIComponent(page1Json.pagination.nextBeforeCursor!)}`,
      headers: { Authorization: `Bearer ${harness.token}` },
    });
    expect(page2Probe.status).toBe(200);
    assertWithinTransferBudget(page2Probe, {
      label: 'history page2 limit=200',
      maxDecodedBytes: 96 * 1024,
      maxWireBytes: 32 * 1024,
    });

    const page2Json = JSON.parse(Buffer.from(page2Probe.decodedBody).toString('utf8')) as {
      readonly session: { readonly messages: ReadonlyArray<{ readonly id?: string }> };
      readonly pagination: { readonly hasMore: boolean };
    };
    expect(page2Json.pagination.hasMore).toBe(false);
    expect(page2Json.session.messages.length).toBeGreaterThan(0);

    const page1Ids = new Set(page1Json.session.messages.map((m) => m.id).filter(Boolean));
    for (const msg of page2Json.session.messages) {
      if (msg.id) {
        expect(page1Ids.has(msg.id)).toBe(false);
      }
    }
  });

  it('F3.B3: idleThreadResume afterSeq stays minimal while afterSeq > currentSeq or missing topic returns unrecoverable realtime.gap', async () => {
    const harness = await bootHarness();
    const { conversationId } = await harness.createSeededSession();
    const runId = `run-f3-b3-${crypto.randomUUID()}`;
    const runTopic = `run:${runId}`;

    // Publish 3 events onto the topic.
    for (let i = 1; i <= 3; i += 1) {
      harness.realtime.broker.publish(runTopic, 'assistant_delta', {
        type: 'assistant_delta',
        runId,
        conversationId,
        timestamp: Date.now(),
        payload: { messageId: 'm1', delta: `chunk-${i}` },
      });
    }

    // 1. Idle thread resume with afterSeq === currentSeq (3): zero replayed event frames, minimal bytes.
    const wsIdle = await openMeasuredWsClient({
      baseUrl: harness.baseUrl,
      token: harness.token,
    });
    const baseline = wsIdle.totals();
    wsIdle.subscribe([{ topic: runTopic, afterSeq: 3, view: 'compact' }]);
    await wsIdle.waitForFrame(
      (msg) => msg.kind === 'realtime.subscribed' && msg.payload.topic === runTopic,
    );
    await new Promise<void>((resolve) => setTimeout(resolve, 40));
    const idleDelta = wsIdle.deltaSince(baseline);
    expect(idleDelta.messages).toBe(1);
    expect(idleDelta.wireBytes).toBeLessThan(1024);
    await wsIdle.close();

    // 2. afterSeq > currentSeq (999 > 3) returns unrecoverable realtime.gap.
    const wsAhead = await connectRawWs(harness.baseUrl, harness.token, {
      subscriptions: [{ topic: runTopic, afterSeq: 999 }],
    });
    const gapAhead = await wsAhead.waitForEvent((msg) => msg.kind === 'realtime.gap');
    expect(gapAhead.kind).toBe('realtime.gap');
    if (gapAhead.kind === 'realtime.gap') {
      expect(gapAhead.payload).toMatchObject({
        topic: runTopic,
        requestedSeq: 999,
        earliestSeq: 1,
        recoverable: false,
      });
    }
    await wsAhead.close();

    // 3. Missing run topic with afterSeq emits unrecoverable realtime.gap without creating/replaying events.
    const missingTopic = `run:missing-${crypto.randomUUID()}`;
    const wsMissing = await connectRawWs(harness.baseUrl, harness.token, {
      subscriptions: [{ topic: missingTopic, afterSeq: 5 }],
    });
    const gapMissing = await wsMissing.waitForEvent((msg) => msg.kind === 'realtime.gap');
    expect(gapMissing.kind).toBe('realtime.gap');
    if (gapMissing.kind === 'realtime.gap') {
      expect(gapMissing.payload).toMatchObject({
        topic: missingTopic,
        requestedSeq: 5,
        earliestSeq: 1,
        recoverable: false,
      });
    }
    await wsMissing.close();
  });

  it('F3.B4: view:compact drops diagnostics & args/results while preserving monotonic seq and Required<TransferContractOptIn>', async () => {
    interface TransferContractOptIn {
      readonly includeToolDetails: boolean;
      readonly historyView: 'compact' | 'full';
      readonly realtimeView: 'compact' | 'full';
      readonly bypassHighFreqToolOutput: boolean;
      readonly lazyToolDetailEndpoint: boolean;
    }

    const contract = {
      includeToolDetails: false,
      historyView: 'full',
      realtimeView: 'compact',
      bypassHighFreqToolOutput: true,
      lazyToolDetailEndpoint: true,
    } as const satisfies Required<TransferContractOptIn>;
    expect(contract.lazyToolDetailEndpoint).toBe(true);

    const harness = await bootHarness();
    const { conversationId } = await harness.createSeededSession();
    const runId = `run-f3-b4-${crypto.randomUUID()}`;
    const toolCallId = `tc-f3-b4-${crypto.randomUUID()}`;
    const runTopic = `run:${runId}`;

    const wsCompact = await connectRawWs(harness.baseUrl, harness.token, {
      subscriptions: [{ topic: runTopic, view: 'compact' }],
    });
    await wsCompact.waitForEvent(
      (msg) => msg.kind === 'realtime.subscribed' && msg.payload.topic === runTopic,
    );

    const hugeArgsBlob = 'ARG-BLOAT-'.repeat(4096);
    const hugeResultBlob = 'RESULT-BLOAT-'.repeat(4096);

    await harness.runScriptedTurn({
      conversationId,
      runId,
      content: 'compact seq monotonicity',
      handler: async function* () {
        yield {
          type: 'tool_execution_start',
          toolCallId,
          toolName: 'exec_command',
          args: { cmd: 'echo hi', bigPayload: hugeArgsBlob },
        } as unknown as ProcessDirectStreamEvent;
        yield {
          type: 'message_start',
          message: { role: 'assistant', content: [] },
        } as unknown as ProcessDirectStreamEvent;
        yield {
          type: 'message_update',
          message: { role: 'assistant', content: [] },
          assistantMessageEvent: { type: 'thinking_delta', delta: 'secret thought' },
        } as unknown as ProcessDirectStreamEvent;
        yield {
          type: 'message_update',
          message: { role: 'assistant', content: [{ type: 'text', text: 'Visible answer' }] },
          assistantMessageEvent: { type: 'text_delta', delta: 'Visible answer' },
        } as unknown as ProcessDirectStreamEvent;
        yield buildExecEndEvent(toolCallId, hugeResultBlob);
        yield {
          type: 'message_end',
          message: { role: 'assistant', content: [{ type: 'text', text: 'Visible answer' }] },
        } as unknown as ProcessDirectStreamEvent;
      },
    });

    await wsCompact.waitForEvent(
      (msg) =>
        msg.kind === 'realtime.event'
        && msg.payload.topic === runTopic
        && msg.payload.event === 'run_end',
    );

    const events = wsCompact
      .frames()
      .filter((m): m is Extract<typeof m, { kind: 'realtime.event' }> =>
        m.kind === 'realtime.event' && m.payload.topic === runTopic,
      );
    const names = events.map((e) => e.payload.event);

    // Diagnostic events are dropped in compact view.
    expect(names).not.toContain('command_started');
    expect(names).not.toContain('command_completed');
    expect(names).not.toContain('thinking_delta');
    expect(names).not.toContain('thinking_end');
    expect(names).toContain('tool_start');
    expect(names).toContain('tool_end');
    expect(names).toContain('assistant_delta');
    expect(names).toContain('run_end');

    // Args & results stripped cleanly.
    const serialized = JSON.stringify(events);
    expect(serialized).not.toContain('ARG-BLOAT-');
    expect(serialized).not.toContain('RESULT-BLOAT-');

    // Sequence numbers remain strictly increasing across dropped diagnostic frames.
    const seqs = events.map((e) => e.payload.seq);
    for (let i = 1; i < seqs.length; i += 1) {
      expect(seqs[i]!).toBeGreaterThan(seqs[i - 1]!);
    }
    const hasSkippedDiagnosticSeq = seqs.some((seq, i) => i > 0 && seq - seqs[i - 1]! > 1);
    expect(hasSkippedDiagnosticSeq).toBe(true);

    const lastSeq = seqs.at(-1)!;
    await wsCompact.close();

    // Resuming with afterSeq = lastSeq replays 0 frames (proves seq watermark includes dropped frames).
    const wsResume = await openMeasuredWsClient({
      baseUrl: harness.baseUrl,
      token: harness.token,
    });
    const resumeBase = wsResume.totals();
    wsResume.subscribe([{ topic: runTopic, afterSeq: lastSeq, view: 'compact' }]);
    await wsResume.waitForFrame(
      (msg) => msg.kind === 'realtime.subscribed' && msg.payload.topic === runTopic,
    );
    await new Promise<void>((resolve) => setTimeout(resolve, 40));
    expect(wsResume.deltaSince(resumeBase).messages).toBe(1);
    await wsResume.close();
  });

  it('F3.B5: calibrated transfer budget helper reliably catches unstripped ?includeToolDetails=1 regression', async () => {
    const harness = await bootHarness();
    const { conversationId } = await harness.createSeededSession({ name: 'Budget Breach Regression' });
    const hugeTcId = `tc-breach-${crypto.randomUUID()}`;
    const body = `BREACH-${'K'.repeat(950_000)}`;

    await harness.sessionIndex.saveMessages(conversationId, [
      { role: 'user', content: 'run large tool', timestamp: 1_700_000_000_000 },
      {
        role: 'assistant',
        content: [{ type: 'toolCall', id: hugeTcId, name: 'mcp_query', arguments: { q: 'all' } }],
        timestamp: 1_700_000_000_010,
      },
      {
        role: 'toolResult',
        toolCallId: hugeTcId,
        toolName: 'mcp_query',
        content: [{ type: 'text', text: body }],
        details: { raw: body },
        isError: false,
        timestamp: 1_700_000_000_020,
      },
    ]);

    const stripped = await measureHttpGet({
      url: `${harness.baseUrl}/api/sessions/${conversationId}/messages`,
      headers: { Authorization: `Bearer ${harness.token}` },
    });
    const unstripped = await measureHttpGet({
      url: `${harness.baseUrl}/api/sessions/${conversationId}/messages?includeToolDetails=1`,
      headers: { Authorization: `Bearer ${harness.token}` },
    });

    const calibratedBudget = {
      label: 'cold-open /messages',
      maxDecodedBytes: 64 * 1024,
      maxWireBytes: 32 * 1024,
    };

    expect(() => assertWithinTransferBudget(stripped, calibratedBudget)).not.toThrow();
    expect(() => assertWithinTransferBudget(unstripped, calibratedBudget)).toThrow(/Transfer budget breach/);
    expect(unstripped.decodedBodyBytes).toBeGreaterThan(900_000);
  });
});
