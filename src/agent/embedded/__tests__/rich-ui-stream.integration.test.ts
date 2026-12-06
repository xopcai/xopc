import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createAssistantMessageEventStream, type AssistantMessage, type Model, type Api } from '@earendil-works/pi-ai';
import { expect, it, vi } from 'vitest';

import { initializeTestAgentCatalog } from '../../../agent-catalog/test-support.js';
import { ConfigSchema } from '../../../config/schema.js';
import { ChatStreamMapper } from '../../../gateway/chat-stream/mapper.js';
import type { MessageBus } from '../../../infra/bus/index.js';
import { SessionStore } from '../../../session/store.js';
import { closeXopcDatabase, ensureSessionRecord } from '../../../storage/sqlite/index.js';
import { AgentToolsFactory } from '../../tools/factory.js';
import { runXopcEmbeddedTurn } from '../run-turn.js';
import { drainEmbeddedSessionRunnerShutdowns, evictEmbeddedSessionRunner } from '../session-runner.js';
import { createSqliteTranscriptRuntime } from '../transcript-runtime.js';
import type { EmbeddedStreamEvent } from '../types.js';

const scripted = vi.hoisted(() => ({ stream: vi.fn() }));
vi.mock('../xopc-stream-bridge.js', () => ({ wrapStreamFnForXopcExtensions: () => scripted.stream }));
vi.mock('../model-runtime.js', async () => {
  const { ModelRuntime } = await import('@earendil-works/pi-coding-agent');
  const { InMemoryModelsStore, InMemoryCredentialStore } = await import('@earendil-works/pi-ai');
  return {
    resolveEmbeddedProviderApiKeySync: () => 'fixture',
    createEmbeddedModelRuntime: async () => {
      const runtime = await ModelRuntime.create({ credentials: new InMemoryCredentialStore(), modelsStore: new InMemoryModelsStore(), modelsPath: null, refreshOnCreate: false });
      await runtime.setRuntimeApiKey('openai', 'fixture');
      return runtime;
    },
  };
});

it('streams A2UI revisions from production tools through a real embedded turn and the Gateway mapper', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'xopc-rich-ui-stream-'));
  const conversationId = crypto.randomUUID();
  const runId = crypto.randomUUID();
  const surfaceId = 'launch-status';
  const model: Model<Api> = {
    id: 'fixture', name: 'Rich UI fixture', provider: 'openai', api: 'openai-completions', baseUrl: 'https://example.invalid',
    reasoning: false, input: ['text'], contextWindow: 128_000, maxTokens: 4096,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  };
  const calls: Array<AssistantMessage['content'][number]> = [
    { type: 'toolCall', id: 'find-emit', name: 'tool_search', arguments: { query: 'emit_a2ui_surface', limit: 1 } },
    { type: 'toolCall', id: 'create-surface', name: 'emit_a2ui_surface', arguments: {
      surfaceId, title: 'Launch status', components: [{ id: 'root', component: 'Text', text: { '@path': '/status' } }],
      dataModel: { status: 'Preparing' }, fallbackMarkdown: 'Preparing',
    } },
    { type: 'toolCall', id: 'find-update', name: 'tool_search', arguments: { query: 'update_a2ui_surface', limit: 1 } },
    { type: 'toolCall', id: 'update-surface', name: 'update_a2ui_surface', arguments: {
      surfaceId, dataPatches: [{ path: '/status', value: 'Ready' }],
    } },
  ];
  scripted.stream.mockImplementation(() => {
    const call = calls.shift();
    const reason = call ? 'toolUse' : 'stop';
    const message: AssistantMessage = {
      role: 'assistant', api: model.api, provider: model.provider, model: model.id,
      content: [call ?? { type: 'text', text: 'Ready' }], stopReason: reason, timestamp: Date.now(),
      usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { ...model.cost, total: 0 } },
    };
    const stream = createAssistantMessageEventStream();
    stream.push({ type: 'done', reason, message });
    return stream;
  });

  try {
    initializeTestAgentCatalog({ agents: [{ id: 'main', enabled: true, workspace }] });
    ensureSessionRecord(conversationId, workspace, { agentId: 'main' });
    const sessionStore = new SessionStore({ config: ConfigSchema.parse({}) });
    const transcriptRuntime = await createSqliteTranscriptRuntime({ conversationId, sessionStore });
    const factory = new AgentToolsFactory({ workspace, bus: {} as MessageBus, getCurrentContext: () => null, dispatchTaskEvents: () => {} });
    const tools = factory.createAllTools({ conversationId, toolAllowlist: ['emit_a2ui_surface', 'update_a2ui_surface'] });
    const mapper = new ChatStreamMapper({ conversationId, runId, channel: 'webchat' });
    const published: unknown[] = [];
    const toolResults: EmbeddedStreamEvent[] = [];
    const result = await runXopcEmbeddedTurn({
      conversationId, runId, transcriptRuntime, workspaceDir: workspace, model, modelRef: 'openai/fixture',
      tools, userMessage: { role: 'user', content: 'Show and update the launch status.', timestamp: Date.now() },
      systemPrompt: 'Rich UI fixture', timeoutMs: 10_000,
      onEvent: event => {
        if (event.type === 'tool_execution_end') toolResults.push(event);
        published.push(...mapper.map(event).filter(mapped => mapped.type === 'ui_surface'));
      },
    });
    expect(result.ok).toBe(true);
    expect(toolResults).toEqual(expect.arrayContaining([
      expect.objectContaining({ toolName: 'emit_a2ui_surface', isError: false }),
      expect.objectContaining({ toolName: 'update_a2ui_surface', isError: false }),
    ]));
    expect(published).toMatchObject([
      { type: 'ui_surface', conversationId, payload: { surfaceId, revision: 1, operation: 'open' } },
      { type: 'ui_surface', conversationId, payload: { surfaceId, revision: 2, operation: 'patch_data', messagesV1: [
        { updateDataModel: { surfaceId, path: '/status', value: 'Ready' } },
      ] } },
    ]);
  } finally {
    evictEmbeddedSessionRunner(conversationId);
    await drainEmbeddedSessionRunnerShutdowns();
    closeXopcDatabase();
    await rm(workspace, { recursive: true, force: true });
  }
}, 20_000);
