import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createAssistantMessageEventStream, type AssistantMessage } from '@earendil-works/pi-ai';
import { expect, it, vi } from 'vitest';

const scripted = vi.hoisted(() => ({ stream: vi.fn() }));
vi.mock('../xopc-stream-bridge.js', () => ({ wrapStreamFnForXopcExtensions: () => scripted.stream }));
vi.mock('../model-runtime.js', async () => {
  const { ModelRuntime } = await import('@earendil-works/pi-coding-agent');
  const { InMemoryModelsStore, InMemoryCredentialStore } = await import('@earendil-works/pi-ai');
  return {
    resolveEmbeddedProviderApiKeySync: () => 'test',
    createEmbeddedModelRuntime: async () => {
      const runtime = await ModelRuntime.create({ credentials: new InMemoryCredentialStore(), modelsStore: new InMemoryModelsStore(), modelsPath: null, refreshOnCreate: false });
      await runtime.setRuntimeApiKey('openai', 'test');
      return runtime;
    },
  };
});

import { runXopcEmbeddedTurn } from '../run-turn.js';
import { queueEmbeddedSteer } from '../runs.js';
import { commandRegistry } from '../../commands/command-registry.js';
import { createManagedJobTool } from '../../tools/managed-job-tool.js';
import { InMemoryTranscriptRuntime } from '../transcript-runtime.js';
import { evictEmbeddedSessionRunner } from '../session-runner.js';
import { createExecCommandTool } from '../../tools/exec-command.js';
import { createAgentTurnPolicy } from '../../orchestration/agent-turn-policy.js';

it('yields a running command and a subsequent job wait when steered, then collects the same process result', async () => {
  const root = await mkdtemp(join(tmpdir(), 'command-steer-'));
  const conversationId = crypto.randomUUID();
  const runId = 'command-steer';
  const registry = commandRegistry();
  const firstWait = Promise.withResolvers<string>();
  const secondWait = Promise.withResolvers<void>();
  const finalWait = Promise.withResolvers<void>();
  const waitForJob = registry.wait.bind(registry);
  const wait = vi.spyOn(registry, 'wait').mockImplementation((...args) => {
    if (args[0] === conversationId) {
      if (args[2] === 60_000) firstWait.resolve(args[1]);
      if (args[2] === 50_000) secondWait.resolve();
      if (args[2] === 49_000) finalWait.resolve();
    }
    return waitForJob(...args);
  });
  let jobId: string | undefined;
  let round = 0;
  const steer = (input: string) => queueEmbeddedSteer(conversationId, input, runId);
  const cmd = `${JSON.stringify(process.execPath)} -e "process.stdin.pipe(process.stdout)"`;
  const responses: Array<() => AssistantMessage['content']> = [
    () => [{ type: 'toolCall', id: 'command', name: 'exec_command', arguments: { cmd } }],
    () => [{ type: 'toolCall', id: 'first-wait', name: 'managed_job', arguments: { action: 'wait', jobId, waitMs: 50_000 } }],
    () => [{ type: 'toolCall', id: 'final-wait', name: 'managed_job', arguments: { action: 'wait', jobId, waitMs: 49_000 } }],
    () => [{ type: 'text', text: 'Command completed.' }],
  ];
  const runtime = new InMemoryTranscriptRuntime({ runtimeId: conversationId, cwd: root });
  scripted.stream.mockImplementation(() => {
    const content = responses[round++]!();
    const stopReason = content[0]?.type === 'toolCall' ? 'toolUse' : 'stop';
    const message: AssistantMessage = { role: 'assistant', api: 'openai-completions', provider: 'openai', model: 'gpt-4.1',
      content, stopReason, timestamp: Date.now(), usage: { input: 10, output: 10, cacheRead: 0, cacheWrite: 0, totalTokens: 20, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } };
    const stream = createAssistantMessageEventStream();
    stream.push({ type: 'done', reason: stopReason, message });
    return stream;
  });
  const abort = new AbortController();
  const turn = runXopcEmbeddedTurn({ conversationId, runId, workspaceDir: root, transcriptRuntime: runtime,
    userMessage: { role: 'user', content: 'Start a command.', timestamp: Date.now() }, systemPrompt: 'Run the command.',
    model: { id: 'gpt-4.1', name: 'Test', provider: 'openai', api: 'openai-completions', baseUrl: 'https://example.invalid', reasoning: false, input: ['text'], contextWindow: 128000, maxTokens: 4096, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } },
    modelRef: 'openai/gpt-4.1', timeoutMs: 8_000, abortSignal: abort.signal,
    tools: [createExecCommandTool(root, { getConversationId: () => conversationId }), createManagedJobTool(root, () => conversationId)],
  });
  try {
    const whileRunning = <T>(milestone: Promise<T>) => Promise.race([milestone, turn.then(result => {
      throw new Error(`Turn ended before the expected wait: ${JSON.stringify(result)}`);
    })]);
    jobId = await whileRunning(firstWait.promise);
    expect(await steer('Check the existing command.')).toBe(true);
    await whileRunning(secondWait.promise);
    expect(await steer('Keep waiting for the same command.')).toBe(true);
    await whileRunning(finalWait.promise);
    expect(registry.write(conversationId, jobId, 'same process\n', true)).toBe(true);
    expect(await turn).toMatchObject({ ok: true, lastAssistantText: 'Command completed.' });
    const messages = await runtime.loadMessages();
    expect(messages.filter(message => message.role === 'toolResult')).toMatchObject([
      { details: { id: jobId, status: 'running' } },
      { details: { id: jobId, status: 'running' } },
      { details: { id: jobId, status: 'success', stdout: 'same process\n' } },
    ]);
    expect(messages.filter(message => message.role === 'user').map(message => JSON.stringify(message.content))).toEqual([
      expect.stringContaining('Start a command.'),
      expect.stringContaining('Check the existing command.'),
      expect.stringContaining('Keep waiting for the same command.'),
    ]);
  } finally {
    abort.abort();
    await turn.catch(() => {});
    if (jobId) await registry.cancel(conversationId, jobId);
    wait.mockRestore();
    evictEmbeddedSessionRunner(conversationId);
    await rm(root, { recursive: true, force: true });
  }
}, 12_000);

it('enforces a child tool budget inside one parallel batch without a second runtime loop', async () => {
  const { Type } = await import('@sinclair/typebox');
  const { createDelegateChildHandle } = await import('../../child-agent-factory.js');
  const root = await mkdtemp(join(tmpdir(), 'child-harness-'));
  const execute = vi.fn(async () => ({ content: [{ type: 'text' as const, text: 'read' }], details: {} }));
  try {
    scripted.stream.mockImplementation(() => {
      const message = { role: 'assistant', api: 'openai-completions', provider: 'openai', model: 'gpt-4.1',
        content: Array.from({ length: 5 }, (_, index) => ({ type: 'toolCall', id: `read-${index}`, name: 'read_file', arguments: { path: `file-${index}` } })),
        stopReason: 'toolUse', timestamp: Date.now(),
        usage: { input: 10, output: 10, cacheRead: 0, cacheWrite: 0, totalTokens: 20, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
      } as AssistantMessage;
      const stream = createAssistantMessageEventStream(); stream.push({ type: 'done', reason: 'toolUse', message }); return stream;
    });
    const child = createDelegateChildHandle({
      workspace: root, goal: 'Inspect files.', allowedToolNames: ['read_file'], maxIterations: 2, bus: {} as any, getConfig: () => undefined,
      model: { id: 'gpt-4.1', name: 'Test', provider: 'openai', api: 'openai-completions', baseUrl: 'https://example.invalid', reasoning: false, input: ['text'], contextWindow: 128000, maxTokens: 4096, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } },
      buildChildTools: () => [{ name: 'read_file', label: 'Read', description: 'Read', parameters: Type.Object({ path: Type.String() }), execute }],
    });
    const result = await child.run();
    expect(execute).toHaveBeenCalledTimes(2);
    expect(result).toMatchObject({ status: 'partial', toolIterations: 2 });
  } finally { await rm(root, { recursive: true, force: true }); }
}, 15_000);

it('saves structured research in a real child session and carries it into a fresh continuation', async () => {
  const { Type } = await import('@sinclair/typebox');
  const { createDelegateChildHandle } = await import('../../child-agent-factory.js');
  const { mergeResearchCheckpoint, researchResumeContext } = await import('../../orchestration/research-checkpoint.js');
  const root = await mkdtemp(join(tmpdir(), 'research-harness-'));
  let checkpoint: import('../../orchestration/research-checkpoint.js').ResearchCheckpoint = { findings: [], evidence: [], nextSteps: ['Check price'] };
  const sink = { read: () => checkpoint,
    save: (update: any) => checkpoint = mergeResearchCheckpoint(checkpoint, update),
    recordEvidence: (evidence: any) => { checkpoint.evidence.push(evidence); },
  };
  const model = { id: 'gpt-4.1', name: 'Test', provider: 'openai', api: 'openai-completions', baseUrl: 'https://example.invalid', reasoning: false, input: ['text'], contextWindow: 128000, maxTokens: 4096, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } } as const;
  const responses: AssistantMessage['content'][] = [
    [{ type: 'toolCall', id: 'source', name: 'web_fetch', arguments: {} }],
    [{ type: 'toolCall', id: 'save', name: 'research_checkpoint', arguments: { findings: [{ id: 'price', subject: 'Vendor', field: 'price', status: 'not_disclosed', conclusion: 'Contact sales', sources: [{ url: 'https://example.com/pricing', title: 'Pricing' }] }], nextSteps: ['Check concurrency'] } }],
    [{ type: 'text', text: 'Pricing is not disclosed; concurrency remains.' }],
    [{ type: 'toolCall', id: 'save-next', name: 'research_checkpoint', arguments: { findings: [{ id: 'concurrency', subject: 'Vendor', field: 'concurrency', status: 'confirmed', conclusion: '10 sessions', sources: [{ url: 'https://example.com/limits', title: 'Limits' }] }], nextSteps: [] } }],
    [{ type: 'text', text: 'Pricing requires sales; concurrency is 10 sessions.' }],
  ];
  scripted.stream.mockImplementation((_model, context) => {
    const content = responses.shift();
    if (!content) throw new Error('Unexpected extra research request');
    if (content.some(block => block.type === 'toolCall' && block.id === 'save-next')) {
      expect(JSON.stringify(context.messages.filter((message: any) => message.role === 'system'))).toContain('Contact sales');
      expect(JSON.stringify(context.messages.filter((message: any) => message.role === 'system'))).toContain('Check concurrency');
    }
    const message = { role: 'assistant', api: 'openai-completions', provider: 'openai', model: 'gpt-4.1', content,
      stopReason: content.some(block => block.type === 'toolCall') ? 'toolUse' : 'stop', timestamp: Date.now(),
      usage: { input: 10, output: 10, cacheRead: 0, cacheWrite: 0, totalTokens: 20, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
    } as AssistantMessage;
    const stream = createAssistantMessageEventStream(); stream.push({ type: 'done', reason: message.stopReason as 'stop' | 'toolUse', message }); return stream;
  });
  const fetch = vi.fn(async () => ({ content: [{ type: 'text' as const, text: 'Official pricing: contact sales.' }], details: {} }));
  const options = { workspace: root, goal: 'Check pricing and concurrency', model: model as any, bus: {} as any,
    getConfig: () => undefined, allowedToolNames: ['web_fetch'], maxIterations: 10, researchCheckpoint: sink,
    buildChildTools: () => [{ name: 'web_fetch', label: 'Fetch', description: 'Fetch official pricing', parameters: Type.Object({}), execute: fetch }],
  };
  try {
    expect((await createDelegateChildHandle(options).run()).status).toBe('success');
    expect(checkpoint.findings).toHaveLength(1);
    expect(checkpoint.evidence[0]?.excerpt).toContain('contact sales');
    const resumed = await createDelegateChildHandle({ ...options, context: researchResumeContext(checkpoint) }).run();
    expect(resumed.status, resumed.summary).toBe('success');
    expect(checkpoint.findings).toHaveLength(2);
    expect(checkpoint.nextSteps).toEqual([]);
    expect(fetch).toHaveBeenCalledOnce();
    expect(responses).toHaveLength(0);
  } finally { await rm(root, { recursive: true, force: true }); }
}, 20_000);

it('hands off saved research after aborting a real long model request at the research deadline', async () => {
  const { Type } = await import('@sinclair/typebox');
  const { createDelegateChildHandle } = await import('../../child-agent-factory.js');
  const { mergeResearchCheckpoint } = await import('../../orchestration/research-checkpoint.js');
  const root = await mkdtemp(join(tmpdir(), 'research-deadline-'));
  let checkpoint: import('../../orchestration/research-checkpoint.js').ResearchCheckpoint = { findings: [], evidence: [], nextSteps: ['Check price'] };
  let round = 0;
  let longRequestAborted = false;
  scripted.stream.mockImplementation((_model, _context, options) => {
    const attempt = round++;
    const content: AssistantMessage['content'] = attempt === 0
      ? [{ type: 'toolCall', id: 'source', name: 'web_fetch', arguments: {} }]
      : attempt === 1
        ? [{ type: 'toolCall', id: 'checkpoint', name: 'research_checkpoint', arguments: { findings: [{ id: 'price', subject: 'Vendor', field: 'price', status: 'not_disclosed', conclusion: 'Contact sales', sources: [] }], nextSteps: ['Check concurrency'] } }]
        : [{ type: 'text', text: 'Pricing requires sales; concurrency remains to be checked.' }];
    const message = { role: 'assistant', api: 'openai-completions', provider: 'openai', model: 'gpt-4.1', content,
      stopReason: attempt < 2 ? 'toolUse' : 'stop', timestamp: Date.now(),
      usage: { input: 10, output: 10, cacheRead: 0, cacheWrite: 0, totalTokens: 20, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
    } as AssistantMessage;
    const stream = createAssistantMessageEventStream();
    if (attempt === 2) {
      const abort = () => {
        longRequestAborted = true;
        stream.push({ type: 'error', reason: 'aborted', error: { ...message, content: [], stopReason: 'aborted', errorMessage: 'Request was aborted' } });
      };
      if (options.signal.aborted) abort();
      else options.signal.addEventListener('abort', abort, { once: true });
    } else {
      if (attempt > 3) throw new Error('Unexpected extra handoff attempt');
      stream.push({ type: 'done', reason: message.stopReason as 'stop' | 'toolUse', message });
    }
    return stream;
  });
  try {
    const result = await createDelegateChildHandle({ workspace: root, goal: 'Check pricing and concurrency', timeoutMs: 2000,
      allowedToolNames: ['web_fetch'], maxIterations: 10, getConfig: () => undefined, bus: {} as any,
      model: { id: 'gpt-4.1', name: 'Test', provider: 'openai', api: 'openai-completions', baseUrl: 'https://example.invalid', reasoning: false, input: ['text'], contextWindow: 128000, maxTokens: 4096, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } },
      researchCheckpoint: { read: () => checkpoint,
        save: update => checkpoint = mergeResearchCheckpoint(checkpoint, update),
        recordEvidence: evidence => { checkpoint.evidence.push(evidence); },
      },
      buildChildTools: () => [{ name: 'web_fetch', label: 'Fetch', description: 'Fetch', parameters: Type.Object({}),
        execute: async () => ({ content: [{ type: 'text', text: 'Public price: contact sales' }], details: {} }) }],
    }).run();
    expect(result, result.summary).toMatchObject({ status: 'partial', stopReason: 'deadline_exceeded', handoff: { completed: true } });
    expect(longRequestAborted).toBe(true);
    expect(round).toBe(4);
    expect(checkpoint.findings[0]?.conclusion).toBe('Contact sales');
    expect(checkpoint.nextSteps).toEqual(['Check concurrency']);
  } finally { await rm(root, { recursive: true, force: true }); }
}, 15_000);

it('suspends a blocked approval request without recording a denial or execution failure', async () => {
  const { initializeTestAgentCatalog } = await import('../../../agent-catalog/test-support.js');
  const { closeXopcDatabase, createClarificationWait, ensureSessionRecord } = await import('../../../storage/sqlite/index.js');
  const root = await mkdtemp(join(tmpdir(), 'approval-harness-'));
  const conversationId = crypto.randomUUID(), runId = 'approval-wait-test';
  initializeTestAgentCatalog();
  ensureSessionRecord(conversationId, root, { agentId: 'main' });
  const runtime = new InMemoryTranscriptRuntime({ runtimeId: conversationId, cwd: root });
  const tool = createExecCommandTool(root, { getConversationId: () => conversationId });
  const execute = vi.spyOn(tool, 'execute');
  const ended: Array<{ isError?: boolean; result?: unknown }> = [];
  scripted.stream.mockImplementation(() => {
    const message: AssistantMessage = { role: 'assistant', api: 'openai-completions', provider: 'openai', model: 'gpt-4.1',
      content: [{ type: 'toolCall', id: 'command-needing-approval', name: 'exec_command', arguments: { cmd: 'pnpm test' } }],
      stopReason: 'toolUse', timestamp: Date.now(), usage: { input: 10, output: 10, cacheRead: 0, cacheWrite: 0, totalTokens: 20, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } };
    const stream = createAssistantMessageEventStream(); stream.push({ type: 'done', reason: 'toolUse', message }); return stream;
  });
  try {
    const result = await runXopcEmbeddedTurn({ conversationId, runId, workspaceDir: root, transcriptRuntime: runtime,
      userMessage: { role: 'user', content: 'Run after approval', timestamp: Date.now() }, systemPrompt: 'Ask first.',
      model: { id: 'gpt-4.1', name: 'Test', provider: 'openai', api: 'openai-completions', baseUrl: 'https://example.invalid', reasoning: false, input: ['text'], contextWindow: 128000, maxTokens: 4096, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } },
      modelRef: 'openai/gpt-4.1', timeoutMs: 10000, tools: [tool],
      turnPolicy: createAgentTurnPolicy({ maxTurns: 1, authorizeToolCall: async () => {
        createClarificationWait({ conversationId, runId, toolCallId: 'approval-key', kind: 'approval', question: 'Run once?', approval: { operation: 'exec_command' } });
        return { block: true, terminate: true, reason: 'User did not approve exec_command.' };
      } }),
      onEvent: event => { if (event.type === 'tool_execution_end') ended.push(event); },
    });
    expect(result).toMatchObject({ ok: true, stopReason: 'clarification_required' });
    expect(execute).not.toHaveBeenCalled();
    expect(ended).toHaveLength(1);
    expect(ended[0]).toMatchObject({ isError: false, result: { details: { status: 'waiting', kind: 'approval' } } });
    const messages = await runtime.loadMessages();
    expect(messages.find(message => message.role === 'toolResult')).toMatchObject({
      isError: false, details: { status: 'waiting', kind: 'approval' },
    });
    const transcript = JSON.stringify(messages);
    expect(transcript).toContain('This operation has not executed.');
    expect(transcript).not.toContain('User did not approve');
  } finally { evictEmbeddedSessionRunner(conversationId); closeXopcDatabase(); await rm(root, { recursive: true, force: true }); }
});
