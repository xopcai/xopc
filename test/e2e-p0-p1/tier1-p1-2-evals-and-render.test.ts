import crypto from 'node:crypto';
import { existsSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { CapabilityDescriptor } from '@xopcai/gateway-contract';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CapabilityDispatcher } from '../../src/capabilities/runtime/dispatcher.ts';
import { createCapabilityMcpServer } from '../../src/mcp/capability-server.ts';
import { mcpSessionTools, registerSessionTools } from '../../src/mcp/session-tools.ts';
import {
  buildPortableSessionHandoff,
  renderPortableHandoffPrompt,
} from '../../src/session/handoff-context.ts';
import { loadCompactionSourceSnapshot } from '../../src/storage/sqlite/transcript-repository.ts';
import { setSessionConfig } from '../../src/storage/sqlite/index.ts';
import type { Message as WebMessage } from '../../web/src/features/chat/messages/messages.types.ts';
import { createGatewayHarness, type GatewayHarness } from './helpers/gateway-harness.ts';
import { installRenderProbe, mountWithRenderProbe, setupJsdomGlobals } from './helpers/render-probe.ts';

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(__dirname, '../..');

function makeMcpBridgeClient(
  dispatcher: CapabilityDispatcher,
  conversationId: string,
): {
  readonly getJson: <T>(path: string, signal?: AbortSignal) => Promise<T>;
  readonly postJson: <T>(path: string, body: unknown, signal?: AbortSignal) => Promise<T>;
} {
  const context = {
    principalId: 'mcp:e2e-bridge',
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

describe('Tier 1 P1-2: MCP / Handoff Evals & Deterministic React Render Regression Gate', () => {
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

  // ── F8: MCP Tool Descriptions & Cross-Agent Handoff / xopc.sessions.read ─

  it('F8.1: exposes source-derived xopc_sessions_* schemas via CapabilityDispatcher + MCP server', async () => {
    const harness = await bootCatalogHarness();
    const { conversationId } = await harness.createSeededSession({ name: 'MCP Schema Session' });

    const dispatcher = new CapabilityDispatcher();
    registerSessionTools(dispatcher, () => harness.config);
    for (const [id, tool] of Object.entries(mcpSessionTools)) {
      dispatcher.exposeToMcp(id, tool);
    }

    const server = createCapabilityMcpServer(makeMcpBridgeClient(dispatcher, conversationId));
    const client = new Client({ name: 'e2e-mcp-client', version: '1.0.0' });
    const [serverTransport, clientTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    cleanups.push(async () => {
      await client.close();
      await server.close();
    });

    const { tools } = await client.listTools();
    const names = tools.map((t) => t.name);
    expect(names).toContain('xopc_sessions_list');
    expect(names).toContain('xopc_sessions_search');
    expect(names).toContain('xopc_sessions_read');

    const readTool = tools.find((t) => t.name === 'xopc_sessions_read');
    const props = Object.keys(readTool?.inputSchema.properties ?? {});
    expect(props).toEqual(
      expect.arrayContaining(['conversationId', 'entryId', 'textOffset', 'maxChars', 'limit', 'offset', 'includeToolCalls']),
    );
    expect(readTool?.outputSchema).toBeDefined();
  });

  it('F8.2: renderPortableHandoffPrompt and POST /handoff include omitted entryIds and xopc.sessions.read lookup hint', async () => {
    const harness = await bootCatalogHarness();
    const { conversationId } = await harness.createSeededSession({ name: 'Long Handoff Source' });

    const messages: unknown[] = [];
    for (let i = 0; i < 30; i += 1) {
      messages.push(
        { role: 'user', content: `Turn ${i}: ${'U'.repeat(2_000)}`, timestamp: 1_700_000_000_000 + i * 2 },
        {
          role: 'assistant',
          content: [{ type: 'text', text: `Reply ${i}: ${'A'.repeat(2_000)}` }],
          timestamp: 1_700_000_000_001 + i * 2,
        },
      );
    }
    await harness.sessionIndex.saveMessages(conversationId, messages);

    const snapshot = loadCompactionSourceSnapshot(conversationId);
    expect(snapshot).not.toBeNull();
    const handoff = buildPortableSessionHandoff({
      sourceConversationId: conversationId,
      sourceTranscriptId: snapshot!.transcriptId,
      sourceSessionName: 'Long Handoff Source',
      sourceAgentId: 'main',
      sourceAgentName: 'Main',
      targetConversationId: crypto.randomUUID(),
      targetAgentId: 'coder',
      targetAgentName: 'Coder',
      entries: snapshot!.entries,
      maxTokens: 1_500,
      maxChars: 6_000,
    });
    expect(handoff).not.toBeNull();
    expect(handoff!.stats.omittedCount).toBeGreaterThan(0);
    expect(handoff!.externalPromptBlock).toContain('Omitted or truncated entryIds (most recent):');
    expect(handoff!.externalPromptBlock).toContain('xopc.sessions.read');
    expect(handoff!.externalPromptBlock).toContain(`conversationId: "${conversationId}"`);

    const promptCheck = renderPortableHandoffPrompt({
      sourceConversationId: conversationId,
      sourceAgentId: 'main',
      targetAgentId: 'coder',
      selected: [],
      omittedCount: 2,
      omittedEntryIds: ['entry-1', 'entry-2'],
    });
    expect(promptCheck).toContain('entry-1, entry-2');
    expect(promptCheck).toContain('textOffset: 0, maxChars: 4000');

    const res = await harness.fetchJson<{
      readonly ok: boolean;
      readonly conversationId: string;
      readonly targetAgentId: string;
    }>(`/api/sessions/${conversationId}/handoff`, {
      method: 'POST',
      body: JSON.stringify({ targetAgentId: 'coder' }),
    });
    expect(res.status).toBe(201);
    expect(res.data.ok).toBe(true);
    expect(res.data.targetAgentId).toBe('coder');
  });

  it('F8.3: allows descendant child C to xopc.sessions.read ancestor A across hops while denying unrelated D', async () => {
    const harness = await bootCatalogHarness();
    const { conversationId: convA } = await harness.createSeededSession({ name: 'Ancestor A' });
    await harness.sessionIndex.saveMessages(convA, [
      { role: 'user', content: 'Ancestor secret design note ALPHA-991', timestamp: 1_700_000_000_000 },
      { role: 'assistant', content: [{ type: 'text', text: 'Acknowledged ALPHA-991' }], timestamp: 1_700_000_000_001 },
    ]);

    const hop1 = await harness.fetchJson<{ readonly conversationId: string }>(`/api/sessions/${convA}/handoff`, {
      method: 'POST',
      body: JSON.stringify({ targetAgentId: 'coder' }),
    });
    expect(hop1.status).toBe(201);
    const convB = hop1.data.conversationId;
    await harness.sessionIndex.saveMessages(convB, [
      { role: 'user', content: 'Coder follow-up turn', timestamp: 1_700_000_000_010 },
      { role: 'assistant', content: [{ type: 'text', text: 'Coder completed step' }], timestamp: 1_700_000_000_011 },
    ]);

    const hop2 = await harness.fetchJson<{ readonly conversationId: string }>(`/api/sessions/${convB}/handoff`, {
      method: 'POST',
      body: JSON.stringify({ targetAgentId: 'reviewer' }),
    });
    expect(hop2.status).toBe(201);
    const convC = hop2.data.conversationId;

    const { conversationId: convD } = await harness.createSeededSession({ name: 'Unrelated D' });

    const dispatcher = new CapabilityDispatcher();
    registerSessionTools(dispatcher, () => harness.config);
    for (const [id, tool] of Object.entries(mcpSessionTools)) {
      dispatcher.exposeToMcp(id, tool);
    }

    // Read from descendant C -> succeeds.
    const serverC = createCapabilityMcpServer(makeMcpBridgeClient(dispatcher, convC));
    const clientC = new Client({ name: 'child-c', version: '1.0.0' });
    const [sC, cC] = InMemoryTransport.createLinkedPair();
    await serverC.connect(sC);
    await clientC.connect(cC);
    cleanups.push(async () => {
      await clientC.close();
      await serverC.close();
    });

    await clientC.listTools();
    const okRead = await clientC.callTool({
      name: 'xopc_sessions_read',
      arguments: { conversationId: convA },
    });
    expect(okRead.isError).not.toBe(true);
    const parsedC = okRead.structuredContent as {
      readonly messages: ReadonlyArray<{ readonly text: string }>;
    };
    expect(parsedC.messages.some((m) => m.text.includes('ALPHA-991'))).toBe(true);

    // Read from unrelated D -> denied with NOT_FOUND.
    const serverD = createCapabilityMcpServer(makeMcpBridgeClient(dispatcher, convD));
    const clientD = new Client({ name: 'unrelated-d', version: '1.0.0' });
    const [sD, cD] = InMemoryTransport.createLinkedPair();
    await serverD.connect(sD);
    await clientD.connect(cD);
    cleanups.push(async () => {
      await clientD.close();
      await serverD.close();
    });

    await clientD.listTools();
    const deniedRead = await clientD.callTool({
      name: 'xopc_sessions_read',
      arguments: { conversationId: convA },
    });
    expect(deniedRead.isError).toBe(true);
  });

  it('F8.4: paginates a 10,000-char entry verbatim via entryId + textOffset + maxChars', async () => {
    const harness = await bootCatalogHarness();
    const { conversationId: convA } = await harness.createSeededSession({ name: 'Paginated Entry Source' });

    const longBody = Array.from({ length: 200 }, (_, i) => `[LINE-${String(i).padStart(3, '0')}:${'Q'.repeat(40)}]`).join('');
    expect(longBody.length).toBeGreaterThanOrEqual(10_000);

    await harness.sessionIndex.saveMessages(convA, [
      { role: 'user', content: longBody, timestamp: 1_700_000_000_000 },
      { role: 'assistant', content: [{ type: 'text', text: 'Done' }], timestamp: 1_700_000_000_001 },
    ]);

    const snapshot = loadCompactionSourceSnapshot(convA);
    const targetEntryId = snapshot?.entries[0]?.entryId;
    expect(targetEntryId).toBeTruthy();

    const hop = await harness.fetchJson<{ readonly conversationId: string }>(`/api/sessions/${convA}/handoff`, {
      method: 'POST',
      body: JSON.stringify({ targetAgentId: 'coder' }),
    });
    expect(hop.status).toBe(201);

    const dispatcher = new CapabilityDispatcher();
    registerSessionTools(dispatcher, () => harness.config);
    for (const [id, tool] of Object.entries(mcpSessionTools)) {
      dispatcher.exposeToMcp(id, tool);
    }

    const server = createCapabilityMcpServer(makeMcpBridgeClient(dispatcher, hop.data.conversationId));
    const client = new Client({ name: 'paginate-client', version: '1.0.0' });
    const [st, ct] = InMemoryTransport.createLinkedPair();
    await server.connect(st);
    await client.connect(ct);
    cleanups.push(async () => {
      await client.close();
      await server.close();
    });

    await client.listTools();
    let offset: number | null = 0;
    let reassembled = '';
    while (offset !== null) {
      const res = await client.callTool({
        name: 'xopc_sessions_read',
        arguments: {
          conversationId: convA,
          entryId: targetEntryId,
          textOffset: offset,
          maxChars: 4_000,
        },
      });
      expect(res.isError).not.toBe(true);
      const entry = (res.structuredContent as {
        readonly entry?: { readonly text: string; readonly nextTextOffset: number | null };
      }).entry;
      expect(entry).toBeDefined();
      reassembled += entry!.text;
      offset = entry!.nextTextOffset;
    }

    expect(reassembled).toBe(longBody);
  });

  it('F8.5: enforces 409 PRIVACY_CONFIRMATION_REQUIRED on temporary/restricted handoff unless confirmed', async () => {
    const harness = await bootCatalogHarness();
    const { conversationId } = await harness.createSeededSession({ name: 'Temporary Context Session' });
    await harness.sessionIndex.saveMessages(conversationId, [
      { role: 'user', content: 'Temporary secret question', timestamp: 1_700_000_000_000 },
      { role: 'assistant', content: [{ type: 'text', text: 'Temporary reply' }], timestamp: 1_700_000_000_001 },
    ]);
    setSessionConfig(conversationId, { userContextMode: 'temporary' }, harness.workspaceDir);

    const unconfirmed = await harness.fetchJson<{ readonly ok: boolean; readonly code?: string }>(
      `/api/sessions/${conversationId}/handoff`,
      {
        method: 'POST',
        body: JSON.stringify({ targetAgentId: 'coder' }),
      },
    );
    expect(unconfirmed.status).toBe(409);
    expect(unconfirmed.data.code).toBe('PRIVACY_CONFIRMATION_REQUIRED');

    const confirmed = await harness.fetchJson<{ readonly ok: boolean; readonly conversationId: string }>(
      `/api/sessions/${conversationId}/handoff`,
      {
        method: 'POST',
        body: JSON.stringify({ targetAgentId: 'coder', confirmRestrictedContext: true }),
      },
    );
    expect(confirmed.status).toBe(201);
    expect(confirmed.data.ok).toBe(true);
  });

  it('F8.6: verifies evals/mcp-handoff suite and offline deterministic grader assets exist (M5 gate)', () => {
    const evalDir = join(repoRoot, 'evals/mcp-handoff');
    expect(existsSync(evalDir), 'Expected evals/mcp-handoff/ directory to exist (M5)').toBe(true);
    const entries = readdirSync(evalDir);
    expect(entries.length).toBeGreaterThan(0);
  });

  // ── F9: Deterministic React Render/Commit Regression Gate ────────────────

  it('F9.1: ChatMarkdownRenderer 20 streaming tail deltas incur zero completed-block re-renders', async () => {
    const jsdom = setupJsdomGlobals();
    const probe = installRenderProbe();
    const React = await import('react');
    const { createRoot } = await import('react-dom/client');
    const { MemoryRouter } = await import('react-router-dom');
    const { ChatMarkdownRenderer } = await vi.importActual<{
      readonly ChatMarkdownRenderer: import('react').ComponentType<{ readonly content: string; readonly streaming?: boolean }>;
    }>(join(repoRoot, 'web/src/features/chat/rendering/markdown/chat-markdown-renderer.tsx'));

    const root = createRoot(jsdom.container);
    cleanups.push(async () => {
      await React.act(async () => {
        root.unmount();
      });
      probe.uninstall();
      jsdom.cleanup();
    });

    const head = Array.from({ length: 100 }, (_, i) => `Completed paragraph ${i}.\n\n`).join('');
    await React.act(async () => {
      root.render(
        React.createElement(
          MemoryRouter,
          null,
          React.createElement(ChatMarkdownRenderer, { content: `${head}Tail`, streaming: true }),
        ),
      );
    });

    probe.reset();
    for (let i = 1; i <= 20; i += 1) {
      await React.act(async () => {
        root.render(
          React.createElement(
            MemoryRouter,
            null,
            React.createElement(ChatMarkdownRenderer, {
              content: `${head}Tail ${'x'.repeat(i)}`,
              streaming: true,
            }),
          ),
        );
      });
    }

    const snap = probe.snapshot();
    expect(snap.commits).toBeGreaterThanOrEqual(20);
    expect(snap.commits).toBeLessThanOrEqual(22);
    // Completed blocks are memoized; total ChatMarkdownRenderer renders == 20, not 20 * 100.
    expect(snap.byComponent.ChatMarkdownRenderer).toBe(20);
    expect(snap.renders).toBeLessThan(600);
  });

  it('F9.2: render-probe accurately classifies mount vs state#0 update causes deterministically', async () => {
    const React = await import('react');
    let triggerIncrement: (() => void) | null = null;

    function Counter(): React.JSX.Element {
      const [count, setCount] = React.useState(0);
      triggerIncrement = () => setCount((c) => c + 1);
      return React.createElement('button', { type: 'button' }, `count:${count}`);
    }

    const mounted = await mountWithRenderProbe(React.createElement(Counter));
    cleanups.push(() => mounted.unmount());

    const mountSnap = mounted.snapshot();
    expect(mountSnap.commits).toBe(1);
    expect(mountSnap.byComponent.Counter).toBe(1);
    expect(mountSnap.causes.some((c) => c.name === 'Counter mount')).toBe(true);

    mounted.reset();
    await mounted.act(() => {
      triggerIncrement?.();
    });

    const updateSnap = mounted.snapshot();
    expect(updateSnap.commits).toBe(1);
    expect(updateSnap.renders).toBe(1);
    expect(updateSnap.byComponent.Counter).toBe(1);
    expect(updateSnap.causes.some((c) => c.name === 'Counter state#0')).toBe(true);
  });

  it('F9.3: streaming updates on active ConnectedMessageBubble incur zero re-renders on 10 settled sibling rows', async () => {
    const jsdom = setupJsdomGlobals();
    const probe = installRenderProbe();
    const React = await import('react');
    const { createRoot } = await import('react-dom/client');
    const { MemoryRouter } = await import('react-router-dom');
    const { ConnectedMessageBubble } = await vi.importActual<{
      readonly ConnectedMessageBubble: import('react').ComponentType<{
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

    const conversationId = `conv-render-${crypto.randomUUID()}`;
    const settledMessages: WebMessage[] = Array.from({ length: 10 }, (_, i) => ({
      role: i % 2 === 0 ? 'user' : 'assistant',
      content: [{ type: 'text', text: `Settled message ${i}` }],
      renderKey: `settled-${i}`,
      timestamp: 1_700_000_000_000 + i,
    }));
    const activeMessage: WebMessage = {
      role: 'assistant',
      content: [{ type: 'text', text: 'Streaming start' }],
      renderKey: 'active-row',
      timestamp: 1_700_000_000_100,
    };

    useChatSessionStore.getState().initSessionSnapshot(conversationId, {
      ...defaultSessionMeta(),
      historyStatus: 'ready',
      messages: settledMessages,
      hasMore: false,
      streamingMsg: activeMessage,
      progress: null,
      taskPlan: null,
      sending: false,
      streaming: true,
    });

    const root = createRoot(jsdom.container);
    cleanups.push(async () => {
      await React.act(async () => {
        root.unmount();
      });
      useChatSessionStore.getState().clearSession(conversationId);
      probe.uninstall();
      jsdom.cleanup();
    });

    function Thread(): React.JSX.Element {
      return React.createElement(
        MemoryRouter,
        null,
        ...settledMessages.map((msg) =>
          React.createElement(ConnectedMessageBubble, {
            key: msg.renderKey,
            conversationId,
            message: msg,
            isStreaming: false,
            progress: null,
          }),
        ),
        React.createElement(ConnectedMessageBubble, {
          key: activeMessage.renderKey,
          conversationId,
          message: activeMessage,
          isStreaming: true,
          progress: null,
        }),
      );
    }

    await React.act(async () => {
      root.render(React.createElement(Thread));
    });

    probe.reset();
    for (let i = 1; i <= 10; i += 1) {
      await React.act(async () => {
        useChatSessionStore.getState().mutateSessionStreaming(conversationId, (msg) => {
          msg.content = [{ type: 'text', text: `Streaming delta ${i}` }];
        });
      });
    }

    // Flush useFrameReader (rAF + >50ms fallback timer) so the streaming DOM update actually commits.
    await React.act(async () => {
      await new Promise<void>((resolveWait) => setTimeout(resolveWait, 75));
    });

    const snap = probe.snapshot();
    expect(jsdom.container.textContent).toContain('Streaming delta 10');
    expect(snap.commits).toBeGreaterThanOrEqual(1);
    // Only the 1 active streaming bubble may update (<= 1); the 10 settled sibling rows incur 0 renders.
    expect(snap.byComponent.ConnectedMessageBubble ?? 0).toBeLessThanOrEqual(1);
  });

  it('F9.4: appending 1 new message row to a 20-message list commits only the new row', async () => {
    const jsdom = setupJsdomGlobals();
    const probe = installRenderProbe();
    const React = await import('react');
    const { createRoot } = await import('react-dom/client');
    const { MemoryRouter } = await import('react-router-dom');
    const { ConnectedMessageBubble } = await vi.importActual<{
      readonly ConnectedMessageBubble: import('react').ComponentType<{
        readonly conversationId: string;
        readonly message: WebMessage;
        readonly isStreaming: boolean;
        readonly progress: null;
      }>;
    }>(join(repoRoot, 'web/src/features/chat/rendering/connected-message-bubble.tsx'));

    const conversationId = `conv-append-${crypto.randomUUID()}`;
    const initialRows: WebMessage[] = Array.from({ length: 20 }, (_, i) => ({
      role: i % 2 === 0 ? 'user' : 'assistant',
      content: [{ type: 'text', text: `Row ${i}` }],
      renderKey: `row-${i}`,
      timestamp: 1_700_000_000_000 + i,
    }));

    function ListView({ rows }: { readonly rows: readonly WebMessage[] }): React.JSX.Element {
      return React.createElement(
        MemoryRouter,
        null,
        ...rows.map((msg) =>
          React.createElement(ConnectedMessageBubble, {
            key: msg.renderKey,
            conversationId,
            message: msg,
            isStreaming: false,
            progress: null,
          }),
        ),
      );
    }

    const root = createRoot(jsdom.container);
    cleanups.push(async () => {
      await React.act(async () => {
        root.unmount();
      });
      probe.uninstall();
      jsdom.cleanup();
    });

    await React.act(async () => {
      root.render(React.createElement(ListView, { rows: initialRows }));
    });

    probe.reset();
    const nextRows: WebMessage[] = [
      ...initialRows,
      {
        role: 'assistant',
        content: [{ type: 'text', text: 'Row 20 appended' }],
        renderKey: 'row-20',
        timestamp: 1_700_000_000_200,
      },
    ];
    await React.act(async () => {
      root.render(React.createElement(ListView, { rows: nextRows }));
    });

    const snap = probe.snapshot();
    expect(snap.byComponent.ConnectedMessageBubble).toBe(1);
    expect(snap.causes.some((c) => c.name === 'ConnectedMessageBubble mount')).toBe(true);
  });

  it('F9.5: catches artificially induced extra renders from unstable inline props', async () => {
    const React = await import('react');

    const MemoChild = React.memo(function MemoChild(props: {
      readonly label: string;
      readonly style: { readonly color: string };
    }): React.JSX.Element {
      return React.createElement('span', { style: props.style }, props.label);
    });

    function RegressingParent({ tick }: { readonly tick: number }): React.JSX.Element {
      // Artificially unstable inline object prop breaks React.memo on every parent render.
      return React.createElement(
        'div',
        { 'data-tick': tick },
        React.createElement(MemoChild, { label: 'stable-text', style: { color: 'blue' } }),
      );
    }

    const mounted = await mountWithRenderProbe(React.createElement(RegressingParent, { tick: 0 }));
    cleanups.push(() => mounted.unmount());

    mounted.reset();
    for (let tick = 1; tick <= 5; tick += 1) {
      await mounted.render(React.createElement(RegressingParent, { tick }));
    }

    const snap = mounted.snapshot();
    expect(snap.commits).toBe(5);
    expect(snap.byComponent.MemoChild).toBe(5);
    expect(snap.causes.some((c) => c.name === 'MemoChild props:style')).toBe(true);
  });

  it('F9.6: verifies M5 render-probe utility and render-budget test artifacts exist under web/', () => {
    expect(
      existsSync(join(repoRoot, 'web/src/test-utils/react-render-probe.ts')),
      'Expected web/src/test-utils/react-render-probe.ts to exist (M5)',
    ).toBe(true);
    expect(
      existsSync(join(repoRoot, 'web/src/features/chat/rendering/__tests__/render-budget.test.tsx')),
      'Expected web/src/features/chat/rendering/__tests__/render-budget.test.tsx to exist (M5)',
    ).toBe(true);
  });
});
