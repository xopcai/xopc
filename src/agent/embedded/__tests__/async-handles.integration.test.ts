import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createAssistantMessageEventStream, type AssistantMessage } from '@earendil-works/pi-ai';
import { Type } from '@sinclair/typebox';
import { describe, expect, it, vi } from 'vitest';

const scripted = vi.hoisted(() => ({ stream: vi.fn() }));
vi.mock('../xopc-stream-bridge.js', () => ({ wrapStreamFnForXopcExtensions: () => scripted.stream }));
vi.mock('../model-runtime.js', async () => {
  const { ModelRuntime } = await import('@earendil-works/pi-coding-agent');
  const { InMemoryModelsStore, InMemoryCredentialStore } = await import('@earendil-works/pi-ai');
  return {
    resolveEmbeddedProviderApiKeySync: () => 'test',
    createEmbeddedModelRuntime: async () => {
      const runtime = await ModelRuntime.create({
        credentials: new InMemoryCredentialStore(),
        modelsStore: new InMemoryModelsStore(),
        modelsPath: null,
        refreshOnCreate: false,
      });
      await runtime.setRuntimeApiKey('openai', 'test');
      return runtime;
    },
  };
});

import { runXopcEmbeddedTurn } from '../run-turn.js';
import { InMemoryTranscriptRuntime } from '../transcript-runtime.js';
import { evictEmbeddedSessionRunner } from '../session-runner.js';
import { createExecCommandTool } from '../../tools/exec-command.js';
import { createWaitAsyncTool } from '../../tools/wait-async-tool.js';
import { asyncHandleRegistry } from '../../async-handles/registry.js';

const TEST_MODEL = {
  id: 'gpt-4.1',
  name: 'Test',
  provider: 'openai',
  api: 'openai-completions',
  baseUrl: 'https://example.invalid',
  reasoning: false,
  input: ['text'] as Array<'text' | 'image'>,
  contextWindow: 128_000,
  maxTokens: 4_096,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
};

describe('embedded async handles integration', () => {
  it('runs a yielded exec_command in background and wakes immediately via wait_async', async () => {
    const root = await mkdtemp(join(tmpdir(), 'async-wait-'));
    const conversationId = crypto.randomUUID();
    const runtime = new InMemoryTranscriptRuntime({ runtimeId: conversationId, cwd: root });
    let round = 0;
    const cmd = `${JSON.stringify(process.execPath)} -e "setTimeout(() => console.log('async-exec-ok'), 80)"`;

    const responses: Array<() => AssistantMessage['content']> = [
      () => [{ type: 'toolCall', id: 'exec-1', name: 'exec_command', arguments: { cmd, yieldTimeMs: 0 } }],
      () => [{ type: 'toolCall', id: 'wait-1', name: 'wait_async', arguments: { wakeOn: 'any', timeoutSeconds: 10 } }],
      () => [{ type: 'text', text: 'Observed async-exec-ok.' }],
    ];

    scripted.stream.mockImplementation(() => {
      const content = responses[round++]!();
      const stopReason = content[0]?.type === 'toolCall' ? 'toolUse' : 'stop';
      const message: AssistantMessage = {
        role: 'assistant',
        api: 'openai-completions',
        provider: 'openai',
        model: 'gpt-4.1',
        content,
        stopReason,
        timestamp: Date.now(),
        usage: { input: 10, output: 10, cacheRead: 0, cacheWrite: 0, totalTokens: 20, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
      };
      const stream = createAssistantMessageEventStream();
      stream.push({ type: 'done', reason: stopReason, message });
      return stream;
    });

    try {
      const result = await runXopcEmbeddedTurn({
        conversationId,
        runId: 'async-wait-run',
        workspaceDir: root,
        transcriptRuntime: runtime,
        userMessage: { role: 'user', content: 'Run in background then wait.', timestamp: Date.now() },
        systemPrompt: 'Use exec_command and wait_async.',
        model: TEST_MODEL,
        modelRef: 'openai/gpt-4.1',
        timeoutMs: 10_000,
        tools: [
          createExecCommandTool(root, { getConversationId: () => conversationId }),
          createWaitAsyncTool(root, () => conversationId),
        ],
      });

      expect(result).toMatchObject({ ok: true, lastAssistantText: 'Observed async-exec-ok.' });
      const messages = await runtime.loadMessages();
      const waitToolResult = messages.find((m) => m.role === 'toolResult' && m.toolName === 'wait_async');
      expect(waitToolResult).toBeDefined();
      expect(JSON.stringify(waitToolResult)).toContain('async-exec-ok');
    } finally {
      await evictEmbeddedSessionRunner(conversationId);
      await rm(root, { recursive: true, force: true });
    }
  });

  it('injects detached async handle completion mid-turn while another tool runs', async () => {
    const root = await mkdtemp(join(tmpdir(), 'async-midturn-'));
    const conversationId = crypto.randomUUID();
    const runtime = new InMemoryTranscriptRuntime({ runtimeId: conversationId, cwd: root });
    const seenContexts: string[] = [];
    let round = 0;
    const handleId = crypto.randomUUID();

    const slowTool = {
      name: 'slow_side_work',
      label: 'Slow Side Work',
      description: 'Simulated side work',
      parameters: Type.Object({}),
      execute: async () => {
        // Settle the detached handle while this tool is running so mid-turn injection fires.
        asyncHandleRegistry().register({
          id: handleId,
          owner: conversationId,
          kind: 'subagent',
          label: 'research: pricing',
          detached: true,
        });
        asyncHandleRegistry().settle(conversationId, handleId, {
          status: 'completed',
          summary: 'Pricing report ready: $42/mo.',
        });
        await new Promise((resolve) => setTimeout(resolve, 40));
        return { content: [{ type: 'text' as const, text: 'side work done' }], details: {} };
      },
    };

    const responses: Array<() => AssistantMessage['content']> = [
      () => [{ type: 'toolCall', id: 'side-1', name: 'slow_side_work', arguments: {} }],
      () => [{ type: 'text', text: 'Saw mid-turn pricing report.' }],
    ];

    scripted.stream.mockImplementation((_model: unknown, context: { messages: unknown[] }) => {
      seenContexts.push(JSON.stringify(context.messages));
      const content = responses[round++]!();
      const stopReason = content[0]?.type === 'toolCall' ? 'toolUse' : 'stop';
      const message: AssistantMessage = {
        role: 'assistant',
        api: 'openai-completions',
        provider: 'openai',
        model: 'gpt-4.1',
        content,
        stopReason,
        timestamp: Date.now(),
        usage: { input: 10, output: 10, cacheRead: 0, cacheWrite: 0, totalTokens: 20, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
      };
      const stream = createAssistantMessageEventStream();
      stream.push({ type: 'done', reason: stopReason, message });
      return stream;
    });

    try {
      const result = await runXopcEmbeddedTurn({
        conversationId,
        runId: 'async-midturn-run',
        workspaceDir: root,
        transcriptRuntime: runtime,
        userMessage: { role: 'user', content: 'Do side work.', timestamp: Date.now() },
        systemPrompt: 'Work on side tasks.',
        model: TEST_MODEL,
        modelRef: 'openai/gpt-4.1',
        timeoutMs: 10_000,
        tools: [slowTool as never],
      });

      expect(result).toMatchObject({ ok: true, lastAssistantText: 'Saw mid-turn pricing report.' });
      expect(seenContexts).toHaveLength(2);
      expect(seenContexts[1]).toContain('Pricing report ready: $42/mo.');
      expect(asyncHandleRegistry().get(conversationId, handleId)?.acknowledged).toBe(true);
    } finally {
      await evictEmbeddedSessionRunner(conversationId);
      await rm(root, { recursive: true, force: true });
    }
  });
});
