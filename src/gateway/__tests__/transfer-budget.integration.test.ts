import crypto from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import * as NodeHttp from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as NodeZlib from 'node:zlib';

import { serve } from '@hono/node-server';
import {
  REALTIME_PROTOCOL_VERSION,
  parseServerRealtimeMessage,
  type RealtimeSubscription,
  type ServerRealtimeMessage,
} from '@xopcai/realtime-protocol';
import { afterEach, describe, expect, it } from 'vitest';
import type { RawData, WebSocket as WebSocketType } from 'ws';

const { WebSocket } = createRequire(import.meta.url)('ws') as typeof import('ws');

import { ConfigSchema } from '../../config/schema.js';
import { RealtimeRuntime } from '../../realtime/runtime.js';
import { SessionIndex } from '../../session/index.js';
import { closeXopcDatabase, openXopcDatabase } from '../../storage/sqlite/connection.js';
import { ChatStreamMapper } from '../chat-stream/mapper.js';
import { createHonoApp } from '../hono/app.js';
import { buckets } from '../rate-limit/index.js';
import type { GatewayService } from '../service.js';
import { GatewaySessionsApi } from '../service/sessions-api.js';

const TRANSFER_HISTORY_TURN_COUNT = 10;
const TRANSFER_HISTORY_TOOLS_PER_TURN = 5;
const TRANSFER_HISTORY_TOOL_BYTES = 4 * 1024;
const TRANSFER_HISTORY_MCP_RESULT_BYTES = 900_000;
const TRANSFER_MEASURED_TOOLS = 20;
const TRANSFER_MEASURED_CHUNKS_PER_TOOL = 10;
const TRANSFER_MEASURED_CHUNK_BYTES = 4 * 1024;
const TRANSFER_MEASURED_MCP_RESULT_BYTES = 1_100_000;
const TRANSFER_EXPANDED_CHUNKS = 100;

const COMPACT_SUBSCRIPTION_OPT_INS = {
  view: 'compact',
} satisfies Required<Omit<RealtimeSubscription, 'topic' | 'afterSeq'>>;

type SessionHistoryQueryContract = {
  limit?: number;
  offset?: number;
  before?: string;
  view?: 'compact';
  includeToolDetails?: boolean;
};

type SessionMessagesQueryContract = {
  limit?: number;
  offset?: number;
  before?: string;
  includeToolDetails?: boolean;
};

const HISTORY_QUERY_OPT_INS = {
  limit: 50,
  offset: 0,
  before: '',
  view: undefined,
  includeToolDetails: false,
} satisfies Required<SessionHistoryQueryContract>;

const MESSAGES_QUERY_OPT_INS = {
  limit: 50,
  offset: 0,
  before: '',
  includeToolDetails: false,
} satisfies Required<SessionMessagesQueryContract>;

const SOURCE_MODULES = [
  'realtime/runtime.ts',
  'realtime/broker.ts',
  'realtime/tool-output-hub.ts',
  'gateway/chat-stream/mapper.ts',
  'gateway/hono/routes/sessions.ts',
  'session/client-history.ts',
  'session/compact-history.ts',
  'web/assistant-steps-block.tsx',
  'web/session-manager.ts',
  'web/agent-messages.ts',
] as const;

function mix(value: number): number {
  let mixed = value | 0;
  mixed ^= mixed >>> 16;
  mixed = Math.imul(mixed, 0x7feb352d);
  mixed ^= mixed >>> 15;
  mixed = Math.imul(mixed, 0x846ca68b);
  mixed ^= mixed >>> 16;
  return mixed >>> 0;
}

function digest(seed: number): string {
  return [0, 1, 2, 3]
    .map((offset) => mix(seed + offset * 0x9e3779b9).toString(16).padStart(8, '0'))
    .join('');
}

function diagnosticOutput(input: {
  readonly turnIndex: number;
  readonly toolIndex: number;
  readonly targetBytes: number;
}): string {
  const chunks: string[] = [];
  let length = 0;
  let lineIndex = 0;
  while (length < input.targetBytes) {
    const modulePath = SOURCE_MODULES[(input.toolIndex + lineIndex) % SOURCE_MODULES.length]!;
    const seed = 0x58_4f_50_43 + input.turnIndex * 100_003 + input.toolIndex * 10_007 + lineIndex * 101;
    const line =
      `${String(lineIndex + 1).padStart(6, '0')} ${modulePath} ` +
      `operation=project-transfer-${input.turnIndex + 1}-${input.toolIndex + 1} ` +
      `cursor=${mix(seed)} digest=${digest(seed)} status=completed\n`;
    chunks.push(line);
    length += line.length;
    lineIndex += 1;
  }
  return chunks.join('').slice(0, input.targetBytes);
}

interface HttpTransferMeasurement {
  readonly status: number;
  readonly contentEncoding: string | null;
  readonly encodedBodyBytes: number;
  readonly decodedBody: Buffer;
  readonly decodedBodyBytes: number;
  readonly wireBytes: number;
}

async function measureHttpGet(
  url: string,
  headers: Readonly<Record<string, string>>,
): Promise<HttpTransferMeasurement> {
  return new Promise((resolve, reject) => {
    let socketBytesBeforeResponse = 0;
    const request = NodeHttp.get(
      url,
      {
        agent: false,
        headers: {
          'accept-encoding': 'gzip',
          connection: 'close',
          ...headers,
        },
      },
      (response) => {
        const chunks: Buffer[] = [];
        response.on('data', (chunk: Buffer) => chunks.push(chunk));
        response.once('error', reject);
        response.once('end', () => {
          try {
            const encodedBody = Buffer.concat(chunks);
            const rawHeader = response.headers['content-encoding'];
            const contentEncoding = Array.isArray(rawHeader) ? (rawHeader[0] ?? null) : (rawHeader ?? null);
            const decodedBody = contentEncoding === 'gzip' ? NodeZlib.gunzipSync(encodedBody) : encodedBody;
            resolve({
              status: response.statusCode ?? 0,
              contentEncoding,
              encodedBodyBytes: encodedBody.byteLength,
              decodedBody,
              decodedBodyBytes: decodedBody.byteLength,
              wireBytes: Math.max(0, response.socket.bytesRead - socketBytesBeforeResponse),
            });
          } catch (error) {
            reject(error);
          }
        });
      },
    );
    request.once('socket', (socket) => {
      socketBytesBeforeResponse = socket.bytesRead;
    });
    request.once('error', reject);
    request.setTimeout(15_000, () => {
      request.destroy(new Error(`Timed out reading ${url}`));
    });
  });
}

interface WsWithTransport extends WebSocketType {
  readonly _socket?: {
    readonly bytesRead: number;
  };
}

interface WsTotals {
  readonly wireBytes: number;
  readonly decodedBytes: number;
  readonly messages: number;
}

function rawDataByteLength(data: RawData): number {
  if (typeof data === 'string') return Buffer.byteLength(data);
  if (Array.isArray(data)) return data.reduce((sum, part) => sum + part.byteLength, 0);
  if (data instanceof ArrayBuffer) return data.byteLength;
  return data.byteLength;
}

function rawDataToText(data: RawData): string {
  if (typeof data === 'string') return data;
  if (Array.isArray(data)) return Buffer.concat(data).toString('utf8');
  if (data instanceof ArrayBuffer) return Buffer.from(data).toString('utf8');
  return data.toString('utf8');
}

function difference(after: WsTotals, before: WsTotals): WsTotals {
  return {
    wireBytes: after.wireBytes - before.wireBytes,
    decodedBytes: after.decodedBytes - before.decodedBytes,
    messages: after.messages - before.messages,
  };
}

async function openMeasuredRealtimeClient(input: {
  readonly wsUrl: string;
  readonly ticket: string;
  readonly clientId: string;
  readonly clientKind?: 'web' | 'mobile';
  readonly subscriptions: RealtimeSubscription[];
}) {
  const socket = new WebSocket(input.wsUrl, { perMessageDeflate: true }) as WsWithTransport;
  let transport: WsWithTransport['_socket'] | undefined;
  let decodedBytes = 0;
  let messages = 0;
  const events: ServerRealtimeMessage[] = [];
  const waiters: Array<() => void> = [];

  const notify = () => {
    while (waiters.length > 0) {
      waiters.shift()!();
    }
  };

  socket.on('message', (data) => {
    decodedBytes += rawDataByteLength(data);
    messages += 1;
    events.push(parseServerRealtimeMessage(JSON.parse(rawDataToText(data))));
    notify();
  });
  socket.on('error', (err) => {
    throw err;
  });

  await new Promise<void>((resolve, reject) => {
    socket.once('open', () => {
      transport = socket._socket;
      resolve();
    });
    socket.once('error', reject);
  });

  socket.send(
    JSON.stringify({
      protocolVersion: REALTIME_PROTOCOL_VERSION,
      messageId: crypto.randomUUID(),
      kind: 'realtime.hello',
      sentAt: Date.now(),
      payload: {
        ticket: input.ticket,
        clientId: input.clientId,
        clientKind: input.clientKind ?? 'web',
        subscriptions: input.subscriptions,
      },
    }),
  );

  const waitForCount = async (predicate: (list: ServerRealtimeMessage[]) => boolean, timeoutMs = 10_000) => {
    const deadline = Date.now() + timeoutMs;
    while (!predicate(events)) {
      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        throw new Error(`Timed out waiting for realtime messages (received ${events.length}: ${JSON.stringify(events.map((e) => e.kind))})`);
      }
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, Math.min(remaining, 100));
        waiters.push(() => {
          clearTimeout(timer);
          resolve();
        });
      });
    }
  };

  await waitForCount(
    (list) =>
      list.some((m) => m.kind === 'realtime.ready')
      && list.filter((m) => m.kind === 'realtime.subscribed').length >= input.subscriptions.length,
  );

  const totals = (): WsTotals => ({
    wireBytes: transport?.bytesRead ?? socket._socket?.bytesRead ?? 0,
    decodedBytes,
    messages,
  });

  const subscribeMore = async (subscriptions: RealtimeSubscription[]) => {
    const startSubscribed = events.filter((m) => m.kind === 'realtime.subscribed').length;
    socket.send(
      JSON.stringify({
        protocolVersion: REALTIME_PROTOCOL_VERSION,
        messageId: crypto.randomUUID(),
        kind: 'realtime.subscribe',
        sentAt: Date.now(),
        payload: { subscriptions },
      }),
    );
    await waitForCount(
      (list) => list.filter((m) => m.kind === 'realtime.subscribed').length >= startSubscribed + subscriptions.length,
    );
  };

  return {
    socket,
    events,
    totals,
    waitForCount,
    subscribeMore,
    close: async () => {
      if (socket.readyState === WebSocket.CLOSED) return;
      const closed = once(socket, 'close');
      socket.close();
      await closed;
    },
  };
}

let tempDir: string | undefined;

afterEach(() => {
  closeXopcDatabase();
  buckets.resetAllForTests();
  if (tempDir) {
    rmSync(tempDir, { recursive: true, force: true });
    tempDir = undefined;
  }
});

describe('CI session transfer byte/line budget gate (F3)', () => {
  it('keeps HTTP history/messages snapshots, live WS turns, and expanded tool output within calibrated wire budgets', async () => {
    tempDir = mkdtempSync(join(tmpdir(), 'xopc-transfer-budget-'));
    openXopcDatabase({ path: join(tempDir, 'xopc.db') });

    const auth = { mode: 'token' as const, token: 'transfer-budget-token' };
    const cfg = ConfigSchema.parse({ gateway: { auth } });
    const sessionIndex = new SessionIndex({ config: cfg });
    const sessionKey = '33333333-3333-4333-8333-333333333333';

    const rows: Array<Record<string, unknown>> = [];
    const baseTs = Date.now() - 1_000_000;
    let histMcpToolCallId = '';

    for (let turn = 0; turn < TRANSFER_HISTORY_TURN_COUNT; turn += 1) {
      rows.push({
        role: 'user',
        content: [{ type: 'text', text: `Turn ${turn + 1}: run diagnostics` }],
        timestamp: baseTs + turn * 10_000,
      });

      const toolCalls: Array<Record<string, unknown>> = [];
      const toolResults: Array<Record<string, unknown>> = [];
      for (let t = 0; t < TRANSFER_HISTORY_TOOLS_PER_TURN; t += 1) {
        const id = `hist-t${turn}-c${t}`;
        const body = diagnosticOutput({ turnIndex: turn, toolIndex: t, targetBytes: TRANSFER_HISTORY_TOOL_BYTES });
        toolCalls.push({ type: 'tool_use', id, name: 'exec_command', input: { cmd: `check-${t}` } });
        toolResults.push({
          role: 'toolResult',
          toolCallId: id,
          toolName: 'exec_command',
          content: [{ type: 'text', text: body }],
          details: { exitCode: 0, aggregatedOutput: body },
          isError: false,
          timestamp: baseTs + turn * 10_000 + t + 1,
        });
      }

      if (turn === TRANSFER_HISTORY_TURN_COUNT - 1) {
        histMcpToolCallId = `hist-t${turn}-mcp`;
        const mcpBody = diagnosticOutput({
          turnIndex: turn,
          toolIndex: 99,
          targetBytes: TRANSFER_HISTORY_MCP_RESULT_BYTES,
        });
        toolCalls.push({ type: 'tool_use', id: histMcpToolCallId, name: 'mcp_query', input: { q: 'dump' } });
        toolResults.push({
          role: 'toolResult',
          toolCallId: histMcpToolCallId,
          toolName: 'mcp_query',
          content: [{ type: 'text', text: mcpBody }],
          details: { rows: 1000, raw: mcpBody },
          isError: false,
          timestamp: baseTs + turn * 10_000 + 50,
        });
      }

      rows.push({
        role: 'assistant',
        content: [...toolCalls, { type: 'text', text: `Completed turn ${turn + 1}.` }],
        timestamp: baseTs + turn * 10_000 + 100,
      });
      rows.push(...toolResults);
    }

    await sessionIndex.createSessionFromRows({
      targetKey: sessionKey,
      cwd: tempDir,
      metadata: {
        agentId: 'main',
        name: 'Transfer Budget Session',
        sourceChannel: 'webchat',
        sourceChatId: 'default:direct:budget',
        sessionType: 'chat',
        hiddenFromSessionList: false,
      },
      rows: rows as never[],
    });

    const realtime = new RealtimeRuntime();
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
      getEffectiveListenPort: () => 18802,
      sessions: sessionsApi,
      sessionIndexInstance: sessionIndex,
      realtime,
    } as unknown as GatewayService;

    const app = createHonoApp({ service });
    const server = serve({ fetch: app.fetch, port: 0, hostname: '127.0.0.1' });
    server.on('upgrade', (req, sock, head) => realtime.handleUpgrade(req, sock, head));
    if (!server.listening) await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Expected TCP server address');

    const baseHttp = `http://127.0.0.1:${address.port}`;
    const wsUrl = `ws://127.0.0.1:${address.port}/api/realtime/v1/ws`;
    const authHeaders = { Authorization: `Bearer ${auth.token}` };

    try {
      // 1. HTTP Stripped /messages & /history vs unstripped baseline
      const messagesQuery = new URLSearchParams({
        limit: String(MESSAGES_QUERY_OPT_INS.limit),
        offset: String(MESSAGES_QUERY_OPT_INS.offset),
      });
      const messagesDefault = await measureHttpGet(
        `${baseHttp}/api/sessions/${sessionKey}/messages?${messagesQuery.toString()}`,
        authHeaders,
      );
      expect(messagesDefault.status).toBe(200);
      expect(messagesDefault.contentEncoding).toBe('gzip');
      const messagesDefaultText = messagesDefault.decodedBody.toString('utf8');
      expect(messagesDefaultText).not.toContain('digest=');
      expect(messagesDefault.decodedBodyBytes).toBeLessThanOrEqual(25_000);
      expect(messagesDefault.wireBytes).toBeLessThanOrEqual(8_000);

      const historyQuery = new URLSearchParams({
        limit: String(HISTORY_QUERY_OPT_INS.limit),
        offset: String(HISTORY_QUERY_OPT_INS.offset),
      });
      const historyDefault = await measureHttpGet(
        `${baseHttp}/api/sessions/${sessionKey}/history?${historyQuery.toString()}`,
        authHeaders,
      );
      expect(historyDefault.status).toBe(200);
      expect(historyDefault.contentEncoding).toBe('gzip');
      const historyDefaultText = historyDefault.decodedBody.toString('utf8');
      expect(historyDefaultText).not.toContain('digest=');
      expect(historyDefault.decodedBodyBytes).toBeLessThanOrEqual(35_000);
      expect(historyDefault.wireBytes).toBeLessThanOrEqual(10_000);

      // Verify opt-in ?includeToolDetails=1 proves the raw unstripped payload is >900 KB
      const messagesBaseline = await measureHttpGet(
        `${baseHttp}/api/sessions/${sessionKey}/messages?includeToolDetails=1`,
        authHeaders,
      );
      expect(messagesBaseline.status).toBe(200);
      expect(messagesBaseline.decodedBodyBytes).toBeGreaterThan(900_000);

      // 2. Lazy endpoint delivers the 900 KB MCP result on demand
      const lazyMcp = await measureHttpGet(
        `${baseHttp}/api/sessions/${sessionKey}/tool-calls/${encodeURIComponent(histMcpToolCallId)}`,
        authHeaders,
      );
      expect(lazyMcp.status).toBe(200);
      expect(lazyMcp.contentEncoding).toBe('gzip');
      const lazyJson = JSON.parse(lazyMcp.decodedBody.toString('utf8')) as {
        toolCallId: string;
        result: string;
      };
      expect(lazyJson.toolCallId).toBe(histMcpToolCallId);
      expect(lazyJson.result.length).toBe(TRANSFER_HISTORY_MCP_RESULT_BYTES);

      // 3. Live WS turn: default run subscriber vs compact subscriber vs on-demand tool-output subscriber
      const runId = 'run-budget-live-1';
      const runTopic = `run:${runId}`;

      const defaultTicket = realtime.tickets.issue('web-default', 'web', {
        principalId: 'owner',
        scopes: ['agents.run', 'sessions.read'],
      }).ticket;
      const compactTicket = realtime.tickets.issue('mobile-compact', 'mobile', {
        principalId: 'owner',
        scopes: ['agents.run', 'sessions.read'],
      }).ticket;

      const defaultClient = await openMeasuredRealtimeClient({
        wsUrl,
        ticket: defaultTicket,
        clientId: 'web-default',
        subscriptions: [{ topic: runTopic }],
      });
      const compactClient = await openMeasuredRealtimeClient({
        wsUrl,
        ticket: compactTicket,
        clientId: 'mobile-compact',
        clientKind: 'mobile',
        subscriptions: [{ topic: runTopic, afterSeq: 0, ...COMPACT_SUBSCRIPTION_OPT_INS }],
      });

      expect(defaultClient.socket.extensions).toContain('permessage-deflate');
      expect(compactClient.socket.extensions).toContain('permessage-deflate');

      const defaultBefore = defaultClient.totals();
      const compactBefore = compactClient.totals();
      const defaultStartIndex = defaultClient.events.length;
      const compactStartIndex = compactClient.events.length;

      const mapper = new ChatStreamMapper({ runId, conversationId: sessionKey, channel: 'webchat' });
      const publishMapped = (rawEvent: Record<string, unknown>) => {
        for (const mapped of mapper.map(rawEvent)) {
          realtime.broker.publish(runTopic, mapped.type, mapped);
        }
      };

      publishMapped({ type: 'agent_start' });
      publishMapped({ type: 'message_start', message: { role: 'assistant', content: [] } });

      for (let t = 0; t < TRANSFER_MEASURED_TOOLS; t += 1) {
        const toolCallId = `live-cmd-${t}`;
        publishMapped({
          type: 'tool_execution_start',
          toolCallId,
          toolName: 'exec_command',
          args: { cmd: `step-${t}` },
        });
        for (let c = 0; c < TRANSFER_MEASURED_CHUNKS_PER_TOOL; c += 1) {
          const chunk = diagnosticOutput({
            turnIndex: 100 + t,
            toolIndex: c,
            targetBytes: TRANSFER_MEASURED_CHUNK_BYTES,
          });
          publishMapped({
            type: 'tool_execution_update',
            toolCallId,
            toolName: 'exec_command',
            partialResult: {
              content: [{ type: 'text', text: chunk }],
              details: { kind: 'command_output_delta', stream: 'stdout', delta: chunk },
            },
          });
        }
        publishMapped({
          type: 'tool_execution_end',
          toolCallId,
          toolName: 'exec_command',
          isError: false,
          result: {
            content: [{ type: 'text', text: `cmd-${t}-done` }],
            details: { exitCode: 0 },
          },
        });
      }

      // 1.1 MB MCP tool result in live turn
      const liveMcpBody = diagnosticOutput({
        turnIndex: 200,
        toolIndex: 0,
        targetBytes: TRANSFER_MEASURED_MCP_RESULT_BYTES,
      });
      publishMapped({
        type: 'tool_execution_start',
        toolCallId: 'live-mcp-big',
        toolName: 'mcp_query',
        args: { q: 'full' },
      });
      publishMapped({
        type: 'tool_execution_end',
        toolCallId: 'live-mcp-big',
        toolName: 'mcp_query',
        isError: false,
        result: {
          content: [{ type: 'text', text: liveMcpBody }],
          details: { raw: liveMcpBody },
        },
      });
      publishMapped({
        type: 'message_end',
        message: { role: 'assistant', content: [{ type: 'text', text: 'All diagnostics finished.' }] },
      });
      for (const ev of mapper.end('success', 'All diagnostics finished.')) {
        realtime.broker.publish(runTopic, ev.type, ev);
      }

      const isRunEnd = (msg: ServerRealtimeMessage) =>
        msg.kind === 'realtime.event' && msg.payload.event === 'run_end';
      await defaultClient.waitForCount((list) => list.slice(defaultStartIndex).some(isRunEnd));
      await compactClient.waitForCount((list) => list.slice(compactStartIndex).some(isRunEnd));

      const defaultWsDelta = difference(defaultClient.totals(), defaultBefore);
      const compactWsDelta = difference(compactClient.totals(), compactBefore);
      const defaultTurnFrames = defaultClient.events.slice(defaultStartIndex);

      // Zero tool_update / command_output_delta frames on run:<runId>
      const bypassedEvents = defaultTurnFrames.filter(
        (m) => m.kind === 'realtime.event' && (m.payload.event === 'tool_update' || m.payload.event === 'command_output_delta'),
      );
      expect(bypassedEvents).toHaveLength(0);
      // 20 exec_command (4 lifecycle events each: tool_start/command_started/tool_end/command_completed)
      // + 1 mcp_query (2) + 6 turn/assistant events = 88 messages (vs 488 unbypassed)
      expect(defaultWsDelta.messages).toBeLessThanOrEqual(95);
      // Unbypassed 20x10x4KB chunks + 1.1MB result would exceed 900KB; bounded is <= 130KB wire
      expect(defaultWsDelta.wireBytes).toBeLessThanOrEqual(130_000);

      // Compact run subscriber strips tool_end.result completely (~25 KB decoded JSON across 46 frames)
      expect(compactWsDelta.messages).toBeLessThanOrEqual(50);
      expect(compactWsDelta.decodedBytes).toBeLessThanOrEqual(28_000);
      expect(compactWsDelta.wireBytes).toBeLessThanOrEqual(6_000);
      expect(messagesDefault.wireBytes + compactWsDelta.wireBytes).toBeLessThanOrEqual(14_000);

      await compactClient.close();

      // 4. Expanded on-demand tool-output:<runId>:<toolCallId> subscription (100 rapid 4 KB chunks = 400 KB raw)
      const expandedRunId = 'run-budget-expanded-1';
      const expandedToolId = 'cmd-expanded-1';
      const expandedTopic = `tool-output:${expandedRunId}:${expandedToolId}`;
      const beforeExpand = defaultClient.totals();
      const expandStartIndex = defaultClient.events.length;

      await defaultClient.subscribeMore([{ topic: expandedTopic }]);

      for (let i = 0; i < TRANSFER_EXPANDED_CHUNKS; i += 1) {
        const chunk = diagnosticOutput({
          turnIndex: 300,
          toolIndex: i,
          targetBytes: TRANSFER_MEASURED_CHUNK_BYTES,
        });
        realtime.broker.publish(`run:${expandedRunId}`, 'command_output_delta', {
          type: 'command_output_delta',
          runId: expandedRunId,
          payload: { toolCallId: expandedToolId, stream: 'stdout', delta: chunk },
        });
      }
      realtime.broker.publish(`run:${expandedRunId}`, 'tool_end', {
        type: 'tool_end',
        runId: expandedRunId,
        payload: {
          toolCallId: expandedToolId,
          toolName: 'exec_command',
          status: 'success',
          result: { text: 'expanded-done' },
        },
      });

      await defaultClient.waitForCount((list) =>
        list.slice(expandStartIndex).some(
          (m) =>
            m.kind === 'realtime.event'
            && m.payload.topic === expandedTopic
            && (m.payload.data as { running?: boolean } | undefined)?.running === false,
        ),
      );

      const expandDelta = difference(defaultClient.totals(), beforeExpand);
      const expandToolFrames = defaultClient.events
        .slice(expandStartIndex)
        .filter((m) => m.kind === 'realtime.event' && m.payload.topic === expandedTopic);

      expect(expandToolFrames.length).toBeLessThanOrEqual(10);
      expect(expandDelta.decodedBytes).toBeLessThanOrEqual(75_000);

      await defaultClient.close();
    } finally {
      realtime.close();
      await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
    }
  }, 20_000);
});
