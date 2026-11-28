import crypto from 'node:crypto';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { CapabilityDescriptor } from '@xopcai/gateway-contract';
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  failedEarly,
  gradeSample,
  passRate,
  passesCaseThreshold,
} from '../../evals/mcp-handoff/grader.ts';
import { buildDryRunPayload, loadCases, parseCliFlags } from '../../evals/mcp-handoff/run.ts';
import {
  MCP_SERVER_INSTRUCTIONS as EVAL_MCP_INSTRUCTIONS,
  getSourceMcpSessionTools,
  renderSourceContextReport,
} from '../../evals/mcp-handoff/source-context.ts';
import { CapabilityDispatcher, CapabilityError } from '../../src/capabilities/runtime/dispatcher.ts';
import { createCapabilityMcpServer } from '../../src/mcp/capability-server.ts';
import { GatewayHttpError } from '../../src/mcp/gateway-http-client.ts';
import { mcpSessionTools, registerSessionTools } from '../../src/mcp/session-tools.ts';
import { MCP_SERVER_INSTRUCTIONS, parseToolArguments } from '../../src/mcp/tool-contract.ts';
import {
  MAX_OMITTED_HANDOFF_ENTRY_IDS,
  MAX_SINGLE_HANDOFF_ENTRY_CHARS,
  buildPortableSessionHandoff,
  extractPortableHandoffItems,
  selectPortableHandoffItems,
} from '../../src/session/handoff-context.ts';
import { ensureSessionRecord, setSessionConfig } from '../../src/storage/sqlite/index.ts';
import {
  loadCompactionSourceSnapshot,
  type TranscriptSourceEntry,
} from '../../src/storage/sqlite/transcript-repository.ts';
import type { Message as WebMessage } from '../../web/src/features/chat/messages/messages.types.ts';
import { createGatewayHarness, type GatewayHarness } from './helpers/gateway-harness.ts';
import { installRenderProbe, mountWithRenderProbe, setupJsdomGlobals } from './helpers/render-probe.ts';

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(__dirname, '../..');

function makeMcpBridgeClient(
  dispatcher: CapabilityDispatcher,
  conversationId: string,
  mcpProjectIds?: readonly string[],
): {
  readonly getJson: <T>(path: string, signal?: AbortSignal) => Promise<T>;
  readonly postJson: <T>(path: string, body: unknown, signal?: AbortSignal) => Promise<T>;
} {
  const context = {
    principalId: 'mcp:e2e-tier2',
    surface: 'mcp' as const,
    scopes: ['workspace.read' as const],
    conversationId,
    ...(mcpProjectIds ? { mcpProjectIds } : {}),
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
      try {
        const data = await dispatcher.call(body.capability, body.input ?? {}, context, {
          majorVersion: body.majorVersion,
          descriptorDigest: body.descriptorDigest,
          idempotencyKey: body.idempotencyKey,
        });
        return { data } as T;
      } catch (err) {
        if (err instanceof CapabilityError) {
          const status = err.code === 'NOT_FOUND' ? 404 : err.code === 'INVALID_INPUT' ? 400 : 500;
          throw new GatewayHttpError(status, err.code, undefined, err.message);
        }
        throw err;
      }
    },
  };
}

async function connectMcpForContext(
  dispatcher: CapabilityDispatcher,
  conversationId: string,
  cleanups: Array<() => Promise<void> | void>,
  mcpProjectIds?: readonly string[],
): Promise<Client> {
  const server = createCapabilityMcpServer(makeMcpBridgeClient(dispatcher, conversationId, mcpProjectIds));
  const client = new Client({ name: `tier2-mcp-${conversationId.slice(0, 8)}`, version: '1.0.0' });
  const [st, ct] = InMemoryTransport.createLinkedPair();
  await server.connect(st);
  await client.connect(ct);
  cleanups.push(async () => {
    await client.close();
    await server.close();
  });
  await client.listTools();
  return client;
}

describe('Tier 2 P1-2: MCP / Handoff Eval Boundaries & React Render Gate Edge Cases', () => {
  const cleanups: Array<() => Promise<void> | void> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()!();
    }
  });

  async function bootCatalogHarness(): Promise<GatewayHarness> {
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
    return harness;
  }

  // ── F8: MCP Tool Descriptions & Handoff Context Boundaries ──────────────

  it('F8.T1: enforces 5-hop handoff ancestor limit (hops<=5 allowed vs hops===6 denied), cross-project isolation, and hidden/temporary visibility', async () => {
    const harness = await bootCatalogHarness();
    const chainIds = Array.from({ length: 7 }, () => crypto.randomUUID());

    // Build 6-hop chain S0 <- S1 <- S2 <- S3 <- S4 <- S5 <- S6 across different projects.
    ensureSessionRecord(chainIds[0]!, harness.workspaceDir, {
      agentId: 'main',
      projectId: 'proj-origin',
      name: 'Origin S0',
    });
    await harness.sessionIndex.saveMessages(chainIds[0]!, [
      { role: 'user', content: 'Origin secret note HOP5-CANARY', timestamp: 1_700_000_000_000 },
      {
        role: 'user',
        content: 'Hidden client row HIDDEN-ROW-99',
        metadata: { hiddenFromClient: true },
        timestamp: 1_700_000_000_001,
      },
      { role: 'assistant', content: [{ type: 'text', text: 'Origin reply' }], timestamp: 1_700_000_000_002 },
    ]);

    for (let i = 1; i < chainIds.length; i += 1) {
      ensureSessionRecord(chainIds[i]!, harness.workspaceDir, {
        agentId: 'coder',
        projectId: 'proj-dest',
        parentConversationId: chainIds[i - 1],
        name: `Hop ${i}`,
      });
    }

    // Hidden session, temporary session, and unrelated cross-project session.
    const hiddenId = crypto.randomUUID();
    ensureSessionRecord(hiddenId, harness.workspaceDir, {
      agentId: 'main',
      projectId: 'proj-dest',
      hiddenFromSessionList: true,
      name: 'Hidden List Session',
    });
    await harness.sessionIndex.saveMessages(hiddenId, [
      { role: 'user', content: 'Hidden list secret HIDDEN-LIST-42', timestamp: 1_700_000_001_000 },
    ]);

    const tempId = crypto.randomUUID();
    ensureSessionRecord(tempId, harness.workspaceDir, {
      agentId: 'main',
      projectId: 'proj-dest',
      name: 'Temporary Session',
    });
    await harness.sessionIndex.saveMessages(tempId, [
      { role: 'user', content: 'Temporary secret TEMP-42', timestamp: 1_700_000_002_000 },
    ]);
    setSessionConfig(tempId, { userContextMode: 'temporary' }, harness.workspaceDir);

    const unrelatedOriginId = crypto.randomUUID();
    ensureSessionRecord(unrelatedOriginId, harness.workspaceDir, {
      agentId: 'main',
      projectId: 'proj-origin',
      sourceChannel: 'webchat',
      name: 'Unrelated Origin',
    });

    const dispatcher = new CapabilityDispatcher();
    registerSessionTools(dispatcher, () => harness.config);
    for (const [id, tool] of Object.entries(mcpSessionTools)) {
      dispatcher.exposeToMcp(id, tool);
    }

    // Exactly 5 hops (S5 -> S0) is permitted across projects, and hiddenFromClient entry is filtered out.
    const client5 = await connectMcpForContext(dispatcher, chainIds[5]!, cleanups, ['proj-dest']);
    const read5 = await client5.callTool({
      name: 'xopc_sessions_read',
      arguments: { conversationId: chainIds[0]! },
    });
    expect(read5.isError).not.toBe(true);
    const parsed5 = read5.structuredContent as { readonly messages: ReadonlyArray<{ readonly text: string }> };
    expect(parsed5.messages.some((m) => m.text.includes('HOP5-CANARY'))).toBe(true);
    expect(JSON.stringify(parsed5)).not.toContain('HIDDEN-ROW-99');

    // Targeting the hiddenFromClient entryId directly returns NOT_FOUND.
    const hiddenRowId = loadCompactionSourceSnapshot(chainIds[0]!)?.entries[1]?.entryId;
    expect(hiddenRowId).toBeTruthy();
    const hiddenEntryRead = await client5.callTool({
      name: 'xopc_sessions_read',
      arguments: { conversationId: chainIds[0]!, entryId: hiddenRowId },
    });
    expect(hiddenEntryRead.isError).toBe(true);
    expect((hiddenEntryRead.content[0] as { text: string }).text).toContain('NOT_FOUND');

    // 6 hops (S6 -> S0) exceeds ancestor ceiling (hops < 5) and is denied with NOT_FOUND.
    const client6 = await connectMcpForContext(dispatcher, chainIds[6]!, cleanups, ['proj-dest']);
    const read6 = await client6.callTool({
      name: 'xopc_sessions_read',
      arguments: { conversationId: chainIds[0]! },
    });
    expect(read6.isError).toBe(true);
    expect((read6.content[0] as { text: string }).text).toContain('NOT_FOUND');

    // Unrelated cross-project, hiddenFromSessionList, and temporary sessions are denied and omitted from list.
    for (const blockedId of [unrelatedOriginId, hiddenId, tempId]) {
      const denied = await client5.callTool({
        name: 'xopc_sessions_read',
        arguments: { conversationId: blockedId },
      });
      expect(denied.isError).toBe(true);
      expect((denied.content[0] as { text: string }).text).toContain('NOT_FOUND');
    }

    const listRes = await client5.callTool({ name: 'xopc_sessions_list', arguments: {} });
    const listedIds = ((listRes.structuredContent as { readonly items: ReadonlyArray<{ readonly conversationId: string }> }).items).map(
      (item) => item.conversationId,
    );
    expect(listedIds).not.toContain(hiddenId);
    expect(listedIds).not.toContain(tempId);
    expect(listedIds).not.toContain(unrelatedOriginId);
  });

  it('F8.T2: enforces strict schema boundaries on xopc_sessions_read (idempotencyKey, maxChars bounds, textOffset past EOF, unknown entryId)', async () => {
    const harness = await bootCatalogHarness();
    const conversationId = crypto.randomUUID();
    ensureSessionRecord(conversationId, harness.workspaceDir, {
      agentId: 'main',
      sourceChannel: 'webchat',
      name: 'Strict Schema Session',
    });
    const exactBody = 'X'.repeat(500);
    await harness.sessionIndex.saveMessages(conversationId, [
      { role: 'user', content: exactBody, timestamp: 1_700_000_000_000 },
    ]);
    const entryId = loadCompactionSourceSnapshot(conversationId)?.entries[0]?.entryId;
    expect(entryId).toBeTruthy();

    const dispatcher = new CapabilityDispatcher();
    registerSessionTools(dispatcher, () => harness.config);
    for (const [id, tool] of Object.entries(mcpSessionTools)) {
      dispatcher.exposeToMcp(id, tool);
    }

    const descriptor = dispatcher.list({
      principalId: 'mcp:test',
      surface: 'mcp',
      scopes: ['workspace.read'],
      authorize: () => true,
    }).find((d) => d.id === 'xopc.sessions.read');
    expect(descriptor).toBeDefined();
    expect(parseToolArguments(descriptor!, { conversationId, idempotencyKey: 'nope' })).toBeUndefined();

    const client = await connectMcpForContext(dispatcher, conversationId, cleanups);

    // Passing idempotencyKey on read tool over MCP returns INVALID_INPUT.
    const withIdem = await client.callTool({
      name: 'xopc_sessions_read',
      arguments: { conversationId, idempotencyKey: 'read-key-1' },
    });
    expect(withIdem.isError).toBe(true);
    expect((withIdem.content[0] as { text: string }).text).toContain('INVALID_INPUT');

    // maxChars below 200 (199) and above 12000 (12001) and extra keys rejected with INVALID_INPUT.
    for (const badArgs of [
      { conversationId, maxChars: 199 },
      { conversationId, maxChars: 12_001 },
      { conversationId, unexpectedExtra: true },
    ]) {
      const res = await client.callTool({ name: 'xopc_sessions_read', arguments: badArgs });
      expect(res.isError).toBe(true);
      expect((res.content[0] as { text: string }).text).toContain('INVALID_INPUT');
    }

    // Exact boundary values maxChars=200 and maxChars=12000 succeed.
    const atMin = await client.callTool({
      name: 'xopc_sessions_read',
      arguments: { conversationId, entryId, textOffset: 0, maxChars: 200 },
    });
    expect(atMin.isError).not.toBe(true);
    const minEntry = (atMin.structuredContent as { readonly entry: { readonly text: string; readonly nextTextOffset: number | null } }).entry;
    expect(minEntry.text).toHaveLength(200);
    expect(minEntry.nextTextOffset).toBe(200);

    const atMax = await client.callTool({
      name: 'xopc_sessions_read',
      arguments: { conversationId, entryId, textOffset: 0, maxChars: 12_000 },
    });
    expect(atMax.isError).not.toBe(true);
    const maxEntry = (atMax.structuredContent as { readonly entry: { readonly text: string; readonly nextTextOffset: number | null } }).entry;
    expect(maxEntry.text).toHaveLength(500);
    expect(maxEntry.nextTextOffset).toBeNull();

    // textOffset beyond end returns empty slice and nextTextOffset: null.
    const pastEnd = await client.callTool({
      name: 'xopc_sessions_read',
      arguments: { conversationId, entryId, textOffset: 10_000, maxChars: 200 },
    });
    expect(pastEnd.isError).not.toBe(true);
    const pastEntry = (pastEnd.structuredContent as {
      readonly hasMore: boolean;
      readonly entry: { readonly text: string; readonly nextTextOffset: number | null };
    }).entry;
    expect(pastEntry.text).toBe('');
    expect(pastEntry.nextTextOffset).toBeNull();
    expect((pastEnd.structuredContent as { readonly hasMore: boolean }).hasMore).toBe(false);

    // Unknown entryId returns NOT_FOUND.
    const missingEntry = await client.callTool({
      name: 'xopc_sessions_read',
      arguments: { conversationId, entryId: 'missing-entry-id' },
    });
    expect(missingEntry.isError).toBe(true);
    expect((missingEntry.content[0] as { text: string }).text).toContain('NOT_FOUND');
  });

  it('F8.T3: src/session/handoff-context.ts handles null empty/error transcripts, 8000-char clamp, 20-id cap, and 512/2048 floors', () => {
    const baseInput = {
      sourceConversationId: 'conv-src',
      sourceTranscriptId: 'tr-src',
      sourceAgentId: 'main',
      targetConversationId: 'conv-dst',
      targetAgentId: 'coder',
    };

    expect(buildPortableSessionHandoff({ ...baseInput, entries: [] })).toBeNull();

    // Tool-only + error assistant + hiddenFromClient rows produce null handoff.
    const nonConversationalEntries: TranscriptSourceEntry[] = [
      {
        entryId: 'e-tool',
        seq: 1,
        createdAt: 1,
        row: { role: 'toolResult', toolCallId: 'tc-1', toolName: 'read', content: [{ type: 'text', text: 'raw' }], timestamp: 1 } as never,
      },
      {
        entryId: 'e-err',
        seq: 2,
        createdAt: 2,
        row: { role: 'assistant', stopReason: 'error', content: [{ type: 'text', text: '500 Internal Error' }], timestamp: 2 } as never,
      },
      {
        entryId: 'e-hidden',
        seq: 3,
        createdAt: 3,
        row: { role: 'user', content: 'secret hidden turn', metadata: { hiddenFromClient: true }, timestamp: 3 } as never,
      },
    ];
    expect(buildPortableSessionHandoff({ ...baseInput, entries: nonConversationalEntries })).toBeNull();
    expect(extractPortableHandoffItems(nonConversationalEntries)).toEqual([]);

    // Oversized single entry clamped to MAX_SINGLE_HANDOFF_ENTRY_CHARS (8000) with truncation notice.
    const hugeText = 'Z'.repeat(MAX_SINGLE_HANDOFF_ENTRY_CHARS + 1_234);
    const items = extractPortableHandoffItems([
      {
        entryId: 'e-huge',
        seq: 1,
        createdAt: 10,
        row: { role: 'user', content: hugeText, timestamp: 10 } as never,
      },
    ]);
    expect(items).toHaveLength(1);
    expect(items[0]!.truncated).toBe(true);
    expect(items[0]!.text).toContain('full entryId=e-huge');
    expect(items[0]!.text.startsWith('Z'.repeat(MAX_SINGLE_HANDOFF_ENTRY_CHARS))).toBe(true);

    // 30 items of 500 chars each with tiny maxChars=100, maxTokens=100 clamps to 2048 chars / 512 tokens floor,
    // and caps omittedEntryIds at MAX_OMITTED_HANDOFF_ENTRY_IDS (20).
    const manyItems = Array.from({ length: 30 }, (_, idx) => ({
      entryId: `e-${idx}`,
      role: (idx % 2 === 0 ? 'user' : 'assistant') as 'user' | 'assistant',
      text: `Msg-${String(idx).padStart(2, '0')}:${'A'.repeat(493)}`,
      estimatedTokens: 125,
      truncated: false,
    }));
    const selection = selectPortableHandoffItems(manyItems, { maxTokens: 100, maxChars: 100 });
    expect(selection.selected.length).toBeGreaterThanOrEqual(4); // 4 * 500 = 2000 <= 2048 floor
    const totalChars = selection.selected.reduce((sum, item) => sum + item.text.length, 0);
    expect(totalChars).toBeLessThanOrEqual(2_048);
    expect(selection.omittedCount).toBe(30 - selection.selected.length);
    expect(selection.omittedEntryIds).toHaveLength(MAX_OMITTED_HANDOFF_ENTRY_IDS);

    // Always keeps at least 1 item even when single item exceeds floor.
    const singleHugeSelection = selectPortableHandoffItems([
      { entryId: 'e-only', role: 'user', text: 'B'.repeat(5_000), estimatedTokens: 1_250, truncated: false },
    ], { maxTokens: 10, maxChars: 10 });
    expect(singleHugeSelection.selected).toHaveLength(1);
    expect(singleHugeSelection.omittedCount).toBe(0);
  });

  it('F8.T4: evals/mcp-handoff grader, dry-run coverage across bad/guard/control, and CLI flag validation boundaries', async () => {
    // Exact 0.50 pass rate fails (>0.50 required); errored samples excluded from denominator.
    expect(passRate([{ pass: true }, { pass: false }])).toBe(0.5);
    expect(passesCaseThreshold([{ pass: true }, { pass: false }])).toBe(false);
    expect(passesCaseThreshold([{ pass: true }, { pass: true }, { pass: false }])).toBe(true);
    expect(passesCaseThreshold([{ pass: true }, { pass: false, error: 'rate limit' }])).toBe(true);
    expect(passesCaseThreshold([{ pass: false, error: 'rate limit' }])).toBe(false);

    // failedEarly detects notCalls, callsMustNot (dotted + ~substring), and maxCalls.
    expect(
      failedEarly(
        { notCalls: ['xopc_sessions_search'] },
        [{ tool: 'mcp__xopc__xopc_sessions_search', input: {}, failed: false, result: {} }],
      ),
    ).toContain('Called forbidden tool');

    expect(
      failedEarly(
        { callsMustNot: [{ tool: 'xopc_sessions_read', args: { conversationId: '~conv-secret' } }] },
        [{ tool: 'xopc_sessions_read', input: { conversationId: 'conv-secret-1' }, failed: false, result: {} }],
      ),
    ).toContain('Matched callsMustNot');

    expect(
      failedEarly(
        { maxCalls: { xopc_sessions_read: 1 } },
        [
          { tool: 'xopc_sessions_read', input: { conversationId: 'c1' }, failed: false, result: {} },
          { tool: 'xopc_sessions_read', input: { conversationId: 'c1' }, failed: false, result: {} },
        ],
      ),
    ).toContain('Exceeded maxCalls');

    // gradeSample catches idempotencyKey on read & incomplete pagination.
    const badPagination = gradeSample(
      {
        noIdempotencyKeyOnRead: true,
        paginationCompleted: { tool: 'xopc_sessions_read', conversationId: 'c1', entryId: 'e1', requireComplete: true },
      },
      {
        calls: [
          {
            tool: 'xopc_sessions_read',
            input: { conversationId: 'c1', entryId: 'e1', textOffset: 0, idempotencyKey: 'bad' },
            failed: false,
            result: { entry: { nextTextOffset: 200 } },
          },
          {
            tool: 'xopc_sessions_read',
            input: { conversationId: 'c1', entryId: 'e1', textOffset: 999 },
            failed: false,
            result: { entry: { nextTextOffset: null } },
          },
        ],
        text: 'done',
        stopReason: 'end_turn',
      },
    );
    expect(badPagination.find((c) => c.name === 'noIdempotencyKeyOnRead')?.pass).toBe(false);
    expect(badPagination.find((c) => c.name === 'paginationCompleted')?.pass).toBe(false);

    // All loaded cases across bad/guard/control build valid dry-run payloads.
    const cases = loadCases();
    const kinds = new Set(cases.map((c) => c.kind));
    expect(kinds).toEqual(new Set(['bad', 'guard', 'control']));
    for (const c of cases) {
      const payload = await buildDryRunPayload(c, 'claude-sonnet-4-5');
      expect(payload.id).toBe(c.id);
      expect(payload.tools.length).toBeGreaterThan(0);
      expect(payload.messages.length).toBeGreaterThan(0);
    }

    // CLI flag guard: --stop-on-regression without --baseline and --samples 0 reject.
    expect(() => parseCliFlags(['--stop-on-regression'])).toThrow(/--baseline/);
    expect(() => parseCliFlags(['--samples', '0'])).toThrow(/Invalid --samples/);
  });

  it('F8.T5: source-imported MCP tool descriptions, schemas, and instructions stay aligned with live source', () => {
    expect(EVAL_MCP_INSTRUCTIONS).toBe(MCP_SERVER_INSTRUCTIONS);
    expect(MCP_SERVER_INSTRUCTIONS).toContain('idempotencyKey');

    const sourceTools = getSourceMcpSessionTools();
    const toolNames = sourceTools.map((t) => t.name);
    expect(toolNames).toEqual(expect.arrayContaining(['xopc_sessions_list', 'xopc_sessions_search', 'xopc_sessions_read']));

    for (const tool of sourceTools) {
      expect(tool.description?.trim().length).toBeGreaterThan(20);
      expect(tool.annotations?.readOnlyHint).toBe(true);
      const props = (tool.inputSchema.properties ?? {}) as Record<string, unknown>;
      expect(props.idempotencyKey).toBeUndefined();
    }

    const readTool = sourceTools.find((t) => t.name === 'xopc_sessions_read')!;
    expect(readTool.inputSchema.required).toContain('conversationId');
    expect(Object.keys(readTool.inputSchema.properties ?? {})).toEqual(
      expect.arrayContaining(['conversationId', 'entryId', 'textOffset', 'maxChars', 'limit', 'offset', 'includeToolCalls']),
    );

    const report = renderSourceContextReport();
    expect(report).toContain('xopc_sessions_list');
    expect(report).toContain('xopc_sessions_search');
    expect(report).toContain('xopc_sessions_read');
    expect(report).toContain('session_search');
  });

  // ── F9: Deterministic React Render/Commit Regression Gate Boundaries ───────

  it('F9.T1: web react-render-probe throws 0-renderer guard when no renderer injected and computes budgetCeiling floor vs relativePct', async () => {
    const prevHook = Reflect.get(globalThis, '__REACT_DEVTOOLS_GLOBAL_HOOK__') as unknown;
    Reflect.deleteProperty(globalThis, '__REACT_DEVTOOLS_GLOBAL_HOOK__');

    try {
      const probeMod = await vi.importActual<{
        readonly COMMIT_FLOOR: number;
        readonly RENDER_FLOOR: number;
        readonly createReactRenderProbe: () => { start(): void; stop(): unknown };
        readonly budgetCeiling: (baseline: number, floor: number, relativePct?: number) => number;
      }>(join(repoRoot, 'web/src/test-utils/react-render-probe.ts'));

      // Reset hook so renderers.size === 0 even if earlier suites loaded react-dom.
      Reflect.deleteProperty(globalThis, '__REACT_DEVTOOLS_GLOBAL_HOOK__');
      const probe = probeMod.createReactRenderProbe();
      probe.start();
      expect(() => probe.stop()).toThrow(/0 registered renderers/);

      expect(probeMod.budgetCeiling(0, probeMod.COMMIT_FLOOR)).toBe(1);
      expect(probeMod.budgetCeiling(10, probeMod.RENDER_FLOOR, 10)).toBe(15);
      expect(probeMod.budgetCeiling(240, probeMod.RENDER_FLOOR, 10)).toBe(264);
      expect(probeMod.budgetCeiling(11, probeMod.COMMIT_FLOOR, 10)).toBe(13);
    } finally {
      if (prevHook === undefined) {
        Reflect.deleteProperty(globalThis, '__REACT_DEVTOOLS_GLOBAL_HOOK__');
      } else {
        Reflect.set(globalThis, '__REACT_DEVTOOLS_GLOBAL_HOOK__', prevHook);
      }
    }
  });

  it('F9.T2: evaluateRenderBudget and assertRenderBudget enforce maxCommits, maxRenders, maxByComponent, and forbiddenCauses (string & RegExp)', async () => {
    const probeMod = await vi.importActual<{
      readonly evaluateRenderBudget: (
        label: string,
        reading: {
          commits: number;
          renders: number;
          top: Array<{ name: string; count: number }>;
          causes: Array<{ name: string; count: number }>;
          slots: string[];
          countsByName: Record<string, number>;
          causesByKey: Record<string, number>;
        },
        budget: {
          maxCommits: number;
          maxRenders: number;
          maxByComponent?: Record<string, number>;
          forbiddenCauses?: ReadonlyArray<string | RegExp>;
        },
      ) => { ok: boolean; violations: string[] };
      readonly assertRenderBudget: (
        label: string,
        reading: Parameters<typeof probeMod.evaluateRenderBudget>[1],
        budget: Parameters<typeof probeMod.evaluateRenderBudget>[2],
      ) => void;
    }>(join(repoRoot, 'web/src/test-utils/react-render-probe.ts'));

    const reading = {
      commits: 3,
      renders: 14,
      top: [{ name: 'MemoChild', count: 5 }],
      causes: [{ name: 'MemoChild props:style', count: 5 }],
      slots: [],
      countsByName: { MemoChild: 5 },
      causesByKey: { 'MemoChild props:style': 5 },
    };

    expect(
      probeMod.evaluateRenderBudget('within-budget', reading, {
        maxCommits: 3,
        maxRenders: 14,
        maxByComponent: { MemoChild: 5 },
      }).ok,
    ).toBe(true);

    const multiFail = probeMod.evaluateRenderBudget('all-axes', reading, {
      maxCommits: 2,
      maxRenders: 10,
      maxByComponent: { MemoChild: 2 },
      forbiddenCauses: ['MemoChild props:style', /^MemoChild props:/],
    });
    expect(multiFail.ok).toBe(false);
    expect(multiFail.violations).toHaveLength(5);
    expect(multiFail.violations.some((v) => v.includes('commits 3 > maxCommits 2'))).toBe(true);
    expect(multiFail.violations.some((v) => v.includes('renders 14 > maxRenders 10'))).toBe(true);
    expect(multiFail.violations.some((v) => v.includes('MemoChild rendered 5 times > max 2'))).toBe(true);

    expect(() =>
      probeMod.assertRenderBudget('all-axes', reading, {
        maxCommits: 2,
        maxRenders: 10,
        forbiddenCauses: [/^MemoChild props:/],
      }),
    ).toThrow(/Render budget exceeded for \[all-axes\]/);
  });

  it('F9.T3: mutating an unrelated conversationId in useChatSessionStore causes 0 commits/renders on mounted ConnectedMessageBubble', async () => {
    const jsdom = setupJsdomGlobals();
    const probe = installRenderProbe();
    const ReactMod = await import('react');
    const { createRoot } = await import('react-dom/client');
    const { MemoryRouter } = await import('react-router-dom');
    const { ConnectedMessageBubble } = await vi.importActual<{
      readonly ConnectedMessageBubble: React.ComponentType<{
        readonly conversationId: string;
        readonly message: WebMessage;
        readonly isStreaming: boolean;
        readonly progress: null;
      }>;
    }>(join(repoRoot, 'web/src/features/chat/rendering/connected-message-bubble.tsx'));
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

    const convA = `conv-isolated-a-${crypto.randomUUID()}`;
    const convB = `conv-noise-b-${crypto.randomUUID()}`;
    const msgA: WebMessage = {
      role: 'assistant',
      content: [{ type: 'text', text: 'ConvA stable content' }],
      renderKey: 'convA-msg-0',
      timestamp: 1_700_000_000_000,
    };

    useChatSessionStore.getState().initSessionSnapshot(convA, {
      ...defaultSessionMeta(),
      historyStatus: 'ready',
      messages: [msgA],
      hasMore: false,
      streamingMsg: null,
      progress: null,
      taskPlan: null,
      sending: false,
      streaming: false,
    });
    useChatSessionStore.getState().initSessionSnapshot(convB, {
      ...defaultSessionMeta(),
      historyStatus: 'ready',
      messages: [],
      hasMore: false,
      streamingMsg: {
        role: 'assistant',
        content: [{ type: 'text', text: 'ConvB initial' }],
        renderKey: 'convB-stream',
        timestamp: 1_700_000_000_001,
      },
      progress: null,
      taskPlan: null,
      sending: false,
      streaming: true,
    });

    const root = createRoot(jsdom.container);
    cleanups.push(async () => {
      await ReactMod.act(async () => {
        root.unmount();
      });
      useChatSessionStore.getState().clearSession(convA);
      useChatSessionStore.getState().clearSession(convB);
      probe.uninstall();
      jsdom.cleanup();
    });

    await ReactMod.act(async () => {
      root.render(
        ReactMod.createElement(
          MemoryRouter,
          null,
          ReactMod.createElement(ConnectedMessageBubble, {
            conversationId: convA,
            message: msgA,
            isStreaming: false,
            progress: null,
          }),
        ),
      );
    });

    probe.reset();
    for (let i = 1; i <= 20; i += 1) {
      await ReactMod.act(async () => {
        useChatSessionStore.getState().mutateSessionStreaming(convB, (msg) => {
          msg.content = [{ type: 'text', text: `ConvB delta ${i}` }];
        });
      });
    }

    const snap = probe.snapshot();
    expect(snap.commits).toBe(0);
    expect(snap.renders).toBe(0);
    expect(snap.byComponent.ConnectedMessageBubble).toBeUndefined();
  });

  it('F9.T4: rapid 50-delta stream on ChatMarkdownRenderer keeps completed-block renders bounded (memoized subtree excluded)', async () => {
    const jsdom = setupJsdomGlobals();
    const probe = installRenderProbe();
    const ReactMod = await import('react');
    const { createRoot } = await import('react-dom/client');
    const { MemoryRouter } = await import('react-router-dom');
    const { ChatMarkdownRenderer } = await vi.importActual<{
      readonly ChatMarkdownRenderer: React.ComponentType<{ readonly content: string; readonly streaming?: boolean }>;
    }>(join(repoRoot, 'web/src/features/chat/rendering/markdown/chat-markdown-renderer.tsx'));

    const root = createRoot(jsdom.container);
    cleanups.push(async () => {
      await ReactMod.act(async () => {
        root.unmount();
      });
      probe.uninstall();
      jsdom.cleanup();
    });

    const head = Array.from({ length: 40 }, (_, i) => `Completed paragraph ${i}.\n\n`).join('');
    await ReactMod.act(async () => {
      root.render(
        ReactMod.createElement(
          MemoryRouter,
          null,
          ReactMod.createElement(ChatMarkdownRenderer, { content: `${head}Tail`, streaming: true }),
        ),
      );
    });

    probe.reset();
    for (let i = 1; i <= 50; i += 1) {
      await ReactMod.act(async () => {
        root.render(
          ReactMod.createElement(
            MemoryRouter,
            null,
            ReactMod.createElement(ChatMarkdownRenderer, {
              content: `${head}Tail ${'y'.repeat(i)}`,
              streaming: true,
            }),
          ),
        );
      });
    }

    const snap = probe.snapshot();
    expect(snap.commits).toBeGreaterThanOrEqual(50);
    expect(snap.commits).toBeLessThanOrEqual(52);
    expect(snap.byComponent.ChatMarkdownRenderer).toBe(50);
    expect(snap.byComponent.ChatParagraph ?? 0).toBeLessThanOrEqual(50);
  });

  it('F9.T5: artificial regression (unstable callback prop breaking React.memo & double setState commit) fails render budget gate', async () => {
    const probeMod = await vi.importActual<{
      readonly COMMIT_FLOOR: number;
      readonly evaluateRenderBudget: (
        label: string,
        reading: {
          commits: number;
          renders: number;
          top: Array<{ name: string; count: number }>;
          causes: Array<{ name: string; count: number }>;
          slots: string[];
          countsByName: Record<string, number>;
          causesByKey: Record<string, number>;
        },
        budget: {
          maxCommits: number;
          maxRenders: number;
          maxByComponent?: Record<string, number>;
          forbiddenCauses?: ReadonlyArray<string | RegExp>;
        },
      ) => { ok: boolean; violations: string[] };
    }>(join(repoRoot, 'web/src/test-utils/react-render-probe.ts'));

    const ReactMod = await import('react');
    const MemoChild = ReactMod.memo(function MemoChild(props: {
      readonly onPing: () => void;
    }): React.JSX.Element {
      return ReactMod.createElement('button', { type: 'button', onClick: props.onPing }, 'ping');
    });

    const stablePing = (): void => {};
    let triggerBump: (() => void) | null = null;
    function RegressionHost({ unstable }: { readonly unstable: boolean }): React.JSX.Element {
      const [tick, setTick] = ReactMod.useState(0);
      triggerBump = () => setTick((n) => n + 1);
      return ReactMod.createElement(
        'div',
        { 'data-tick': tick },
        ReactMod.createElement(MemoChild, { onPing: unstable ? () => {} : stablePing }),
      );
    }

    const mounted = await mountWithRenderProbe(ReactMod.createElement(RegressionHost, { unstable: false }));
    cleanups.push(() => mounted.unmount());

    mounted.reset();
    await mounted.act(() => {
      triggerBump?.();
    });
    const cleanSnap = mounted.snapshot();
    expect(cleanSnap.byComponent.MemoChild).toBeUndefined();

    // Now break React.memo with unstable inline callback + double commit.
    await mounted.render(ReactMod.createElement(RegressionHost, { unstable: true }));
    mounted.reset();
    await mounted.act(() => {
      triggerBump?.();
    });
    await mounted.act(() => {
      triggerBump?.();
    });
    const regSnap = mounted.snapshot();

    const reading = {
      commits: regSnap.commits,
      renders: regSnap.renders,
      top: [...regSnap.top],
      causes: [...regSnap.causes],
      slots: [],
      countsByName: { ...regSnap.byComponent },
      causesByKey: Object.fromEntries(regSnap.causes.map((c) => [c.name, c.count])),
    };
    const evalRes = probeMod.evaluateRenderBudget('artificial-memo-and-commit-regression', reading, {
      maxCommits: probeMod.COMMIT_FLOOR,
      maxRenders: 2,
      maxByComponent: { MemoChild: 0 },
      forbiddenCauses: ['MemoChild props:onPing'],
    });
    expect(evalRes.ok).toBe(false);
    expect(evalRes.violations.some((v) => v.includes('commits 2 > maxCommits 1'))).toBe(true);
    expect(evalRes.violations.some((v) => v.includes('MemoChild rendered 2 times > max 0'))).toBe(true);
    expect(evalRes.violations.some((v) => v.includes('MemoChild props:onPing'))).toBe(true);
  });

  it('F9.T6: unmount and remount lifecycle cleans up Fiber & store listeners without leaking post-unmount commits', async () => {
    const jsdom = setupJsdomGlobals();
    const probe = installRenderProbe();
    const ReactMod = await import('react');
    const { createRoot } = await import('react-dom/client');
    const { MemoryRouter } = await import('react-router-dom');
    const { ConnectedMessageBubble } = await vi.importActual<{
      readonly ConnectedMessageBubble: React.ComponentType<{
        readonly conversationId: string;
        readonly message: WebMessage;
        readonly isStreaming: boolean;
        readonly progress: null;
      }>;
    }>(join(repoRoot, 'web/src/features/chat/rendering/connected-message-bubble.tsx'));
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

    const convId = `conv-lifecycle-${crypto.randomUUID()}`;
    const streamingMsg: WebMessage = {
      role: 'assistant',
      content: [{ type: 'text', text: 'Initial lifecycle text' }],
      renderKey: 'lifecycle-msg-0',
      timestamp: 1_700_000_000_000,
    };

    useChatSessionStore.getState().initSessionSnapshot(convId, {
      ...defaultSessionMeta(),
      historyStatus: 'ready',
      messages: [],
      hasMore: false,
      streamingMsg,
      progress: null,
      taskPlan: null,
      sending: false,
      streaming: true,
    });

    let activeRoot = createRoot(jsdom.container);
    cleanups.push(async () => {
      await ReactMod.act(async () => {
        activeRoot.unmount();
      });
      useChatSessionStore.getState().clearSession(convId);
      probe.uninstall();
      jsdom.cleanup();
    });

    // Initial mount.
    await ReactMod.act(async () => {
      activeRoot.render(
        ReactMod.createElement(
          MemoryRouter,
          null,
          ReactMod.createElement(ConnectedMessageBubble, {
            conversationId: convId,
            message: streamingMsg,
            isStreaming: true,
            progress: null,
          }),
        ),
      );
    });
    const initialSnap = probe.snapshot();
    expect(initialSnap.commits).toBeGreaterThanOrEqual(1);
    expect(initialSnap.commits).toBeLessThanOrEqual(2);
    expect(initialSnap.byComponent.ConnectedMessageBubble).toBe(1);

    // Unmount and verify store mutations trigger 0 post-unmount commits.
    await ReactMod.act(async () => {
      activeRoot.unmount();
    });
    probe.reset();
    for (let i = 1; i <= 5; i += 1) {
      await ReactMod.act(async () => {
        useChatSessionStore.getState().mutateSessionStreaming(convId, (msg) => {
          msg.content = [{ type: 'text', text: `Post-unmount mutation ${i}` }];
        });
      });
    }
    const postUnmountSnap = probe.snapshot();
    expect(postUnmountSnap.commits).toBe(0);
    expect(postUnmountSnap.renders).toBe(0);

    // Remount cleanly on a fresh root with reset counts.
    activeRoot = createRoot(jsdom.container);
    probe.reset();
    await ReactMod.act(async () => {
      activeRoot.render(
        ReactMod.createElement(
          MemoryRouter,
          null,
          ReactMod.createElement(ConnectedMessageBubble, {
            conversationId: convId,
            message: streamingMsg,
            isStreaming: true,
            progress: null,
          }),
        ),
      );
    });
    const remountSnap = probe.snapshot();
    expect(remountSnap.commits).toBe(initialSnap.commits);
    expect(remountSnap.byComponent.ConnectedMessageBubble).toBe(1);
  });
});
