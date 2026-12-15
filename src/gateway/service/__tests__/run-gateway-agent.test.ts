import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const latencyLogs = vi.hoisted(() => ({ info: vi.fn() }));
vi.mock('../../../utils/logger.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../utils/logger.js')>();
  return { ...actual, createLogger: (prefix: string) => {
    const logger = actual.createLogger(prefix);
    if (prefix === 'Gateway:Service') logger.info = latencyLogs.info;
    return logger;
  } };
});

import {
  closeXopcDatabase,
  ensureSessionRecord,
  openXopcDatabase,
  resetXopcDatabaseSingletonForTest,
} from '../../../storage/sqlite/index.js';
import { resetSessionRecord } from '../../../storage/sqlite/session-repository.js';
import { runGatewayAgent, type RunGatewayAgentDeps } from '../run-gateway-agent.js';
import { getSqliteDatabase } from '../../../storage/sqlite/transaction.js';
import { assistantAgentId } from '../../../assistant/repository.js';
import { AgentCatalogRepository } from '../../../agent-catalog/repository.js';
import { seedTestAgentCatalog } from '../../../agent-catalog/test-support.js';
import { GatewayAgentRunner } from '../agent-runner.js';
import { receiveSessionCommand } from '../session-command-service.js';
import type { GatewayService } from '../../service.js';
import { TaskCreateRequestSchema } from '@xopcai/gateway-contract';
import { TaskApplicationService } from '../../../tasks/task-application-service.js';
import { defineTaskContract } from '../../../tasks/task-contract-definition.js';
import { TaskRepository } from '../../../tasks/task-repository.js';
import { TaskRunCoordinator } from '../../../tasks/task-run-coordinator.js';
import { TaskConversationRepository } from '../../../tasks/task-conversation-repository.js';
import { TaskRunRepository } from '../../../tasks/task-run-repository.js';
import { insertSessionInput, claimNextSessionInput, finishSessionInputRun, getSessionInputState } from '../../../storage/sqlite/session-input-repository.js';
import { requireSessionConnection, getConnectionWait, updateConnectionWait, queueConnectionResolution } from '../../../storage/sqlite/connection-wait-repository.js';
import { resolveConnectionCandidate } from '../../../connectors/connection-candidates.js';
import { seedComposioCatalog } from '../../../connectors/__tests__/composio-catalog-fixture.js';
import { persistInboundAttachments, type InboundAttachmentInput } from '../../../channels/attachments/inbound-persist.js';
import {
  getExternalAgentDriver,
  invalidateExternalRuntimeProbeCache,
  probeExternalAgentRuntime,
} from '../../../agent/external/index.js';
import { ProjectStore } from '../../../projects/project-store.js';

describe('runGatewayAgent', () => {
  let stateDir: string;

  beforeEach(() => {
    latencyLogs.info.mockClear();
    stateDir = mkdtempSync(join(tmpdir(), 'xopc-gateway-agent-'));
    resetXopcDatabaseSingletonForTest();
    openXopcDatabase({ path: join(stateDir, 'xopc.db') });
    ensureSessionRecord("d3dcfc3b-3238-4056-8feb-c95014705996", stateDir, { agentId: "main" });
    ensureSessionRecord("1f0d2f37-a857-4724-82d9-3eee13a09dff", stateDir, { agentId: "main" });
  });

  afterEach(() => {
    closeXopcDatabase();
    resetXopcDatabaseSingletonForTest();
    rmSync(stateDir, { recursive: true, force: true });
  });

  it.each([false, true])('normalizes attachments once and releases ownership when invalid=%s', async invalid => {
    const conversationId = 'd3dcfc3b-3238-4056-8feb-c95014705996';
    const attachments: InboundAttachmentInput[] = invalid
      ? [{ type: 'file', uri: 'file:///unsupported' }]
      : [{ type: 'file', mimeType: 'text/plain', name: 'message.txt', data: Buffer.from('hello').toString('base64') }];
    const prepare = vi.fn(async (_conversationId: string, files?: InboundAttachmentInput[]) => persistInboundAttachments(files));
    let refs: Awaited<ReturnType<typeof persistInboundAttachments>>;
    const process = vi.fn(async function* (_message: string, id: string, _origin: unknown, files?: InboundAttachmentInput[]) {
      refs = await prepare(id, files);
      yield { type: 'message_end', message: { role: 'assistant', content: [] } };
    });
    const deps = {
      getConfig: () => ({}), agentService: {
        resolveUserTimezoneForSession: () => 'UTC', prepareInboundAttachments: prepare,
        beginInboundTurn: () => {}, endInboundTurn: () => {},
        turnDispatcher: { processDirectStreaming: process },
        getLastAssistantPlainText: () => '', takeTaskReviewStreamHint: () => undefined,
        outboundCoordinator: { emitSessionTurnComplete: async () => {} },
      }, bus: { publishInbound: async () => {} }, runAbortControllers: new Map(),
      activeWebchatRunBySession: new Map(), activeExecutionBySession: new Map(),
      sessionIndex: { getSessionMetadata: async () => ({ transcriptId: 'attachments' }) },
      emit: () => {}, publishRealtime: () => {}, completeRealtimeTopic: () => {},
    } as unknown as RunGatewayAgentDeps;
    const events = [];
    for await (const event of runGatewayAgent(deps, 'Read this', 'webchat', conversationId,
      { type: 'channel', channel: 'webchat' }, attachments)) events.push(event);
    expect(process).toHaveBeenCalledWith(expect.anything(), conversationId, expect.anything(), attachments,
      undefined, expect.anything());
    expect(prepare).toHaveBeenCalledOnce();
    expect(prepare).toHaveBeenCalledWith(conversationId, attachments);
    expect(events.filter(event => event.type === 'run_end')).toEqual([
      expect.objectContaining({ payload: expect.objectContaining({ status: invalid ? 'error' : 'success' }) }),
    ]);
    expect(deps.activeWebchatRunBySession.size).toBe(0);
    expect(deps.runAbortControllers.size).toBe(0);
    if (!invalid) {
      expect(refs?.[0]).toMatchObject({ uri: expect.stringMatching(/^media:\/\/inbound\//), size: 5 });
      expect(refs?.[0]).not.toHaveProperty('data');
    }
  });

  it.each(['heartbeat', 'automation', 'internal', 'task_update'] as const)(
    'uses the actual %s input origin instead of user-like session metadata when starting a task turn', async source => {
      const conversationId = 'd3dcfc3b-3238-4056-8feb-c95014705996';
      const catalog = new AgentCatalogRepository();
      catalog.ensureInitialized();
      if (!catalog.get('main')) catalog.create({ id: 'main', enabled: true, profile: { name: 'Main' } }, { ready: true });
      catalog.markProvisioned('main');
      const created = new TaskApplicationService().create(TaskCreateRequestSchema.parse({
        idempotencyKey: 'gateway-origin-task', title: 'Origin task', contract: { ...defineTaskContract('Work'), acceptancePolicy: 'manual', outputDestinations: [] },
        activation: { mode: 'capture', phase: 'ready' } }));
      if (!created.ok) throw new Error('Expected task');
      const taskId = created.model.task.id;
      new TaskConversationRepository().activateExecutionSession({ taskId, conversationId, agentId: 'main' });
      new TaskApplicationService().execute({ taskId, expectedVersion: created.model.task.version,
        idempotencyKey: 'gateway-origin-move', command: { type: 'move', phase: 'backlog' } });
      const tasks = new TaskRepository();
      const before = tasks.require(taskId);
      const start = vi.spyOn(TaskRunCoordinator, 'start');
      try {
        const deps = {
          getConfig: () => ({}), agentService: {
            resolveUserTimezoneForSession: () => 'UTC', prepareInboundAttachments: async () => undefined,
            beginInboundTurn: () => {}, endInboundTurn: () => {},
            turnDispatcher: { processDirectStreaming: async function* () {} },
            getLastAssistantPlainText: () => '', takeTaskReviewStreamHint: () => undefined,
            outboundCoordinator: { emitSessionTurnComplete: async () => {} },
          }, bus: { publishInbound: async () => {} }, runAbortControllers: new Map(),
          activeWebchatRunBySession: new Map(), activeExecutionBySession: new Map(),
          sessionIndex: { getSessionMetadata: async () => ({ transcriptId: 'origin-transcript', customData: { triggerKind: 'user' } }),
            updateSessionMetadata: async () => {}, appendTranscriptCustomEntry: async () => {} },
          emit: () => {}, publishRealtime: () => {}, completeRealtimeTopic: () => {},
        } as unknown as RunGatewayAgentDeps;
        for await (const _event of runGatewayAgent(deps, 'Background update', 'webchat', conversationId,
          { type: 'system', source }, undefined, undefined, { runId: `gateway-${source}` })) { /* Drain the turn. */ }
        expect(start).toHaveBeenCalledWith(expect.objectContaining({ inputOrigin: { type: 'system', source },
          context: expect.objectContaining({ taskId, triggerKind: 'user' }) }));
        expect(tasks.require(taskId)).toEqual(before);
        expect(tasks.automaticStartAllowed(taskId)).toBe(false);
        expect(new TaskRunRepository().listByTask(taskId)).toEqual([]);
      } finally { start.mockRestore(); }
    });

  it.each(['main', 'codex'])('starts queued follow-ups in order after %s finishes', async agentId => {
    const conversationId = '9c3a76ef-a847-4a7a-a18f-2e5bc8d5d2b1';
    const project = new ProjectStore().create({ name: 'Queue', workspaceRoot: stateDir });
    seedTestAgentCatalog({ agents: [{ id: 'main', enabled: true }, { id: 'codex', enabled: true, execution: { kind: 'codex' } }] });
    const session = ensureSessionRecord(conversationId, stateDir, { agentId, projectId: project.id });
    const gate = Promise.withResolvers<void>();
    const turns: string[] = [];
    const run = async (content: string) => {
      turns.push(content);
      if (turns.length === 1) await gate.promise;
    };
    const driver = getExternalAgentDriver('codex');
    const external = vi.spyOn(driver, 'runTurn').mockImplementation(async ctx => {
      ctx.emit({ type: 'session_bound', nativeSessionId: 'native-thread' });
      await run(ctx.content);
      ctx.emit({ type: 'text_delta', itemId: 'msg', delta: 'Done' });
      ctx.emit({ type: 'text_done', itemId: 'msg' });
      ctx.emit({ type: 'turn_done', status: 'completed' });
    });
    const direct = vi.fn(async function* (content: string) {
      await run(content);
      yield { type: 'message_end', message: { role: 'assistant', content: [{ type: 'text', text: 'Done' }] } };
    });
    const publishRealtime = vi.fn();
    const runner = new GatewayAgentRunner({
      getConfig: () => ({}), getAgentService: () => ({
        resolveUserTimezoneForSession: () => 'UTC', prepareInboundAttachments: async () => [],
        sessionStore: { idleCompaction: { interrupt: () => {} } }, beginInboundTurn: () => {}, endInboundTurn: () => {},
        enqueueProvisionalSessionTitle: () => {}, enqueueAutoSessionTitleAfterTurn: () => {},
        sessionInspector: { agentConfig: async () => null },
        turnDispatcher: { processDirectStreaming: direct }, getLastAssistantPlainText: () => '', takeTaskReviewStreamHint: () => undefined,
        outboundCoordinator: { emitSessionTurnComplete: async () => {} },
      }),
      sessionIndex: { getSessionMetadata: async () => session, updateSessionMetadata: async () => {} },
      emit: () => {}, publishRealtime, completeRealtimeTopic: () => {},
    } as never);
    const service = {
      sessions: { getSession: async () => session, getAgentConfig: async () => ({ thinkingLevel: 'off' }) },
      getSessionInputState,
      withSessionInputSubmission: runner.inputs.withSubmission.bind(runner.inputs),
      prepareSessionCommandInput: runner.inputs.prepareInput.bind(runner.inputs),
      dispatchAcceptedSessionInput: runner.inputs.dispatchAcceptedInput.bind(runner.inputs),
    } as unknown as GatewayService;
    const send = (content: string) => receiveSessionCommand(service, conversationId,
      { kind: 'owner', principalId: 'local-owner', scopes: ['gateway.admin'] }, {
        kind: 'append', clientMessageId: content, expectedTranscriptId: session.transcriptId!,
        configVersion: 0, controlVersion: 0, delivery: 'next', input: { content },
        origin: { type: 'endpoint', endpointId: 'desktop', token: 'fixture' },
      });
    try {
      await send('first');
      await vi.waitFor(() => expect(turns).toHaveLength(1));
      await send('second');
      await send('third');
      expect(getSessionInputState(conversationId).inputs.map(row => row.status)).toEqual(['running', 'queued', 'queued']);
      gate.resolve();
      await vi.waitFor(() => expect(getSessionInputState(conversationId).inputs).toEqual([]));
      expect(turns).toEqual(['first', 'second', 'third'].map(text => expect.stringContaining(text)));
      expect(publishRealtime.mock.calls.filter(([topic, event]) => topic === 'sessions' && event.startsWith('run.'))
        .map(([, event, data]) => [event, data.clientMessageId, data.status])).toEqual(
        ['first', 'second', 'third'].flatMap(id => [['run.started', id, undefined], ['run.completed', id, 'success']]));
      if (agentId === 'codex') {
        expect(direct).not.toHaveBeenCalled();
        expect(external.mock.calls[1]![0].existingBinding?.nativeSessionId).toBe('native-thread');
      } else expect(external).not.toHaveBeenCalled();
    } finally {
      gate.resolve();
      external.mockRestore();
      runner.disposeClarifications();
    }
  });

  it('honors Task cancellation during metadata startup and runs the next message only once', async () => {
    seedComposioCatalog(['slack']);
    const conversationId = 'd3dcfc3b-3238-4056-8feb-c95014705996';
    const task = new TaskApplicationService().create(TaskCreateRequestSchema.parse({ idempotencyKey: 'startup-task',
      title: 'Read Slack', body: 'Read Slack', originConversationId: conversationId,
      contract: { ...defineTaskContract('Read Slack'), acceptancePolicy: 'manual', outputDestinations: [] },
      activation: { mode: 'start', executor: { kind: 'agent', agentId: 'main' } } }));
    if (!task.ok || !task.runId) throw new Error('Task fixture must start');
    insertSessionInput({ id: 'startup-origin', conversationId, clientMessageId: 'startup-origin', taskRunId: task.runId,
      content: 'Read Slack', requestedDelivery: 'next', effectiveDelivery: 'next', status: 'queued', origin: { type: 'channel', channel: 'webchat' } });
    claimNextSessionInput(conversationId, 'startup-origin-run');
    const required = requireSessionConnection({ conversationId, principalId: 'local-owner', agentId: 'main',
      summary: 'Read Slack', needs: [resolveConnectionCandidate('composio-slack')] });
    finishSessionInputRun(conversationId, 'startup-origin-run', 'suspended');
    const wait = getConnectionWait(required.waitId!)!;
    queueConnectionResolution(updateConnectionWait({ ...wait, intent: { objectiveRevision: wait.objectiveRevision,
      validUntil: Date.now() + 60_000 } }, wait.version), 'continued');
    let releaseMetadata!: () => void;
    const metadataGate = new Promise<void>(resolve => { releaseMetadata = resolve; });
    let calls = 0;
    const process = vi.fn(async function* () {});
    const runner = new GatewayAgentRunner({ getConfig: () => ({}),
      getAgentService: () => ({ resolveUserTimezoneForSession: () => 'UTC', prepareInboundAttachments: async () => [],
        sessionStore: { idleCompaction: { interrupt: () => {} } }, beginInboundTurn: () => {}, endInboundTurn: () => {},
        turnDispatcher: { processDirectStreaming: process }, getLastAssistantPlainText: () => '', takeTaskReviewStreamHint: () => undefined,
        outboundCoordinator: { emitSessionTurnComplete: async () => {} } }),
      sessionIndex: { getSessionMetadata: async () => { if (++calls === 1) await metadataGate; return { transcriptId: wait.transcriptId }; },
        updateSessionMetadata: async () => {}, appendTranscriptContextEntry: async () => {}, appendTranscriptCustomEntry: async () => {} },
      emit: () => {}, publishRealtime: () => {}, completeRealtimeTopic: () => {}, bus: { publishInbound: async () => {} },
    } as never);
    const draining = runner.inputs.drain(conversationId);
    try {
      await vi.waitFor(() => expect(calls).toBe(1));
      const send = (content: string) => runner.submitSessionInput({ conversationId, clientMessageId: content, content,
        delivery: 'next', origin: { type: 'channel', channel: 'webchat' } });
      await send('取消这个目标');
      await send('Another question');
      expect(process).not.toHaveBeenCalled();
      releaseMetadata();
      await draining;
      await runner.inputs.waitForCompletion(conversationId, 'Another question');
      expect(process).toHaveBeenCalledOnce();
      expect(getConnectionWait(wait.id)?.resolution).toBe('cancelled');
      expect(new TaskRunRepository().get(task.runId)?.status).toBe('cancelled');
      runner.recoverSessionInputs();
      await runner.inputs.drain(conversationId);
      expect(process).toHaveBeenCalledOnce();
      expect(getSessionInputState(conversationId).activeRunId).toBeUndefined();
    } finally { releaseMetadata(); await draining; runner.disposeClarifications(); }
  });

  it('coalesces thinking bursts before realtime publication', async () => {
    const conversationId = "d3dcfc3b-3238-4056-8feb-c95014705996";
    const broadcastEvents: Array<{ event?: { type?: string } }> = [];
    const deps = {
      getConfig: () => ({}),
      agentService: {
        resolveUserTimezoneForSession: () => 'UTC',
        prepareInboundAttachments: async () => undefined,
        beginInboundTurn: () => {},
        turnDispatcher: {
          processDirectStreaming: async function* () {
            const message = { role: 'assistant', content: [] };
            yield { type: 'message_start', message };
            for (const delta of [' ', '30', '-minute', ' plan', '.']) {
              yield {
                type: 'message_update',
                message,
                assistantMessageEvent: { type: 'thinking_delta', delta },
              };
            }
            yield { type: 'message_end', message };
          },
        },
        getLastAssistantPlainText: () => '',
        takeTaskReviewStreamHint: () => undefined,
        outboundCoordinator: { emitSessionTurnComplete: async () => {} },
        endInboundTurn: () => {},
      },
      bus: { publishInbound: async () => {} },
      runAbortControllers: new Map<string, AbortController>(),
      activeWebchatRunBySession: new Map<string, string>(),
      activeExecutionBySession: new Map(),
      sessionIndex: {
        getSessionMetadata: async () => ({ transcriptId: 'session-thinking' }),
        updateSessionMetadata: async () => {},
        appendTranscriptCustomEntry: async () => {},
      },
      emit: (_type: string, payload: unknown) => {
        broadcastEvents.push(payload as { event?: { type?: string } });
      },
      publishRealtime: (_topic: string, _event: string, data: unknown) => {
        broadcastEvents.push({ event: data as { type?: string } });
      },
      completeRealtimeTopic: () => {},
    } as unknown as RunGatewayAgentDeps;

    const events = [];
    for await (const item of runGatewayAgent(
      deps,
      'hello',
      'webchat',
      conversationId,
      { type: 'system', source: 'internal' },
    )) events.push(item);

    const thinkingEvents = events.filter((item) => item.type === 'thinking_delta');
    expect(thinkingEvents).toHaveLength(1);
    expect(thinkingEvents[0]).toMatchObject({ payload: { delta: ' 30-minute plan.' } });
    expect(broadcastEvents.filter((item) => item.event?.type === 'thinking_delta')).toHaveLength(1);
  });

  it('does not replace or clear an existing active webchat run when this run fails', async () => {
    const conversationId = "1f0d2f37-a857-4724-82d9-3eee13a09dff";
    const activeWebchatRunBySession = new Map<string, string>([[conversationId, 'existing-run']]);
    const emitted: Array<{ type: string; payload: unknown }> = [];

    const deps = {
      getConfig: () => ({}),
      agentService: {
        resolveUserTimezoneForSession: () => 'UTC',
        prepareInboundAttachments: async () => undefined,
        beginInboundTurn: () => {},
        turnDispatcher: {
          processDirectStreaming: async function* () {
            expect(activeWebchatRunBySession.get(conversationId)).toBe('existing-run');
            throw new Error('Agent is already processing');
          },
        },
        getLastAssistantPlainText: () => '',
        takeTaskReviewStreamHint: () => undefined,
        outboundCoordinator: {
          emitSessionTurnComplete: async () => {},
        },
        endInboundTurn: () => {},
      },
      bus: {
        publishInbound: async () => {},
      },
      runAbortControllers: new Map<string, AbortController>(),
      activeWebchatRunBySession,
      sessionIndex: {
        getSessionMetadata: async () => ({ transcriptId: 'session-test' }),
        updateSessionMetadata: async () => {},
        appendTranscriptCustomEntry: async () => {},
      },
      emit: (type: string, payload: unknown) => emitted.push({ type, payload }),
      publishRealtime: () => {},
      completeRealtimeTopic: () => {},
    } as unknown as RunGatewayAgentDeps;

    const events = [];
    for await (const event of runGatewayAgent(
      deps,
      'hello',
      'webchat',
      conversationId,
      { type: 'system', source: 'internal' },
    )) {
      events.push(event);
    }

    expect(events.some((event) => event.type === 'error')).toBe(true);
    expect(activeWebchatRunBySession.get(conversationId)).toBe('existing-run');
    expect(emitted.filter((event) => event.type === 'agent.run.ended')).toEqual([{
      type: 'agent.run.ended',
      payload: expect.objectContaining({ conversationId, status: 'error' }),
    }]);
  });

  it.each([{ personal: false, voice: false }, { personal: true, voice: false }, { personal: true, voice: true }])(
    'emits one global terminal event with safe session metadata (%j)', async ({ personal, voice }) => {
    const conversationId = "1f0d2f37-a857-4724-82d9-3eee13a09dff";
    if (personal) {
      const agentId = assistantAgentId('local-owner');
      const catalog = new AgentCatalogRepository();
      catalog.ensureInitialized();
      catalog.create({ id: agentId, enabled: true, profile: { name: 'Personal' } }, { ready: true });
      getSqliteDatabase().prepare("UPDATE sessions SET custom_data_json = ?, agent_id = ? WHERE conversation_id = ?")
        .run(JSON.stringify({ assistant: true }), agentId, conversationId);
    }
    let deliverAudio!: (audio: { type: 'tts_audio'; uri: string; name: string; mimeType: string }) => void;
    const emitted: Array<{ type: string; payload: unknown }> = [];
    const realtimeEvents: Array<{ topic: string; event: string; data: unknown }> = [];
    const deps = {
      getConfig: () => ({}),
      agentService: {
        resolveUserTimezoneForSession: () => 'UTC',
        prepareInboundAttachments: async () => undefined,
        beginInboundTurn: () => {},
        turnDispatcher: {
          processDirectStreaming: async function* (...args: unknown[]) {
            deliverAudio = (args[5] as { onDeferredAudio: typeof deliverAudio }).onDeferredAudio;
            const message = { role: 'assistant', content: [] };
            yield { type: 'message_start', message };
            yield {
              type: 'message_update',
              message,
              assistantMessageEvent: {
                type: 'text_delta',
                delta: '## **Response complete**\n\n- Updated `api.ts`\n- See [release notes](https://example.com).',
              },
            };
            yield { type: 'message_end', message };
            yield {
              type: 'turn_outcome',
              outcome: {
                version: 1,
                outcomeId: 'run-terminal:outcome',
                runId: 'run-terminal',
                turnId: 'run-terminal',
                status: 'succeeded',
                deliverables: [],
                evidence: [],
                createdAt: '2026-09-03T00:00:00.000Z',
              },
            };
          },
        },
        getLastAssistantPlainText: () => 'cached response must not supply the notification preview',
        takeTaskReviewStreamHint: () => undefined,
        outboundCoordinator: { emitSessionTurnComplete: async () => {} },
        endInboundTurn: () => {},
      },
      bus: { publishInbound: async () => {} },
      runAbortControllers: new Map<string, AbortController>(),
      activeWebchatRunBySession: new Map<string, string>(),
      activeExecutionBySession: new Map(),
      sessionIndex: {
        getSessionMetadata: async () => ({ transcriptId: 's1', name: 'Finish notifications' }),
      },
      emit: (type: string, payload: unknown) => emitted.push({ type, payload }),
      publishRealtime: (topic: string, event: string, data: unknown) => {
        realtimeEvents.push({ topic, event, data });
      },
      completeRealtimeTopic: () => {},
    } as unknown as RunGatewayAgentDeps;

    for await (const _event of runGatewayAgent(
      deps,
      'hello',
      'webchat',
      conversationId,
      { type: 'system', source: 'internal' },
      undefined,
      undefined,
      { runId: 'run-terminal', inputReceivedAtMs: Date.now() - 1000, ...(voice ? { presentation: 'voice' as const } : {}) },
    )) {
      // Drain the run.
    }
    const firstTextLogs = latencyLogs.info.mock.calls.filter(([, message]) => message === 'Gateway first response text ready');
    expect(firstTextLogs).toHaveLength(1);
    expect(firstTextLogs[0]![0]).toMatchObject({ conversationId, runId: 'run-terminal', phase: 'first_response_text' });
    expect(firstTextLogs[0]![0].inputToTextMs).toBeGreaterThanOrEqual(1000);
    expect(firstTextLogs[0]![0].queueMs).toBeGreaterThanOrEqual(1000);
    for (const event of realtimeEvents.filter(item => ['run_start', 'assistant_message_start', 'assistant_delta'].includes(item.event))) {
      const payload = (event.data as { payload: { textSurface?: string } }).payload;
      expect(payload.textSurface).toBe(personal ? 'conversation' : undefined);
    }

    expect(emitted.filter((event) => event.type === 'agent.run.ended')).toEqual([{
      type: 'agent.run.ended',
      payload: expect.objectContaining({
        schemaVersion: 1,
        runId: 'run-terminal',
        conversationId,
        status: 'success',
        sessionTitle: 'Finish notifications',
        responsePreview: 'Response complete • Updated api.ts • See release notes.',
        target: { kind: 'chat', conversationId },
      }),
    }]);
    expect(realtimeEvents.filter((event) => event.topic === 'sessions')).toEqual([
      {
        topic: 'sessions',
        event: 'run.started',
        data: { conversationId, runId: 'run-terminal' },
      },
      {
        topic: 'sessions',
        event: 'run.completed',
        data: { conversationId, runId: 'run-terminal', status: 'success' },
      },
    ]);
    expect(realtimeEvents.some((event) => event.event === 'turn_outcome')).toBe(true);
    const runTopic = `${voice ? 'voice-run' : 'run'}:run-terminal`;
    const runEventCount = realtimeEvents.filter(event => event.topic === runTopic).length;
    expect(runEventCount).toBeGreaterThan(0);
    if (voice) expect(realtimeEvents.some(event => event.topic === 'run:run-terminal')).toBe(false);
    deliverAudio({ type: 'tts_audio', uri: 'media://tts/reply.mp3', name: 'reply.mp3', mimeType: 'audio/mpeg' });
    expect(realtimeEvents.at(-1)).toMatchObject({
      topic: 'sessions', event: 'session.audio_ready',
      data: { conversationId, runId: 'run-terminal', uri: 'media://tts/reply.mp3' },
    });
    expect(emitted.at(-1)).toEqual({ type: 'session.transcript_updated', payload: { key: conversationId } });
    expect(realtimeEvents.filter(event => event.topic === runTopic)).toHaveLength(runEventCount);

  });

  it('publishes a run-topic terminal when setup fails before active registration', async () => {
    const conversationId = "1f0d2f37-a857-4724-82d9-3eee13a09dff";
    const realtimeEvents: Array<{ topic: string; event: string; data: unknown }> = [];
    const completedTopics: string[] = [];
    const deps = {
      getConfig: () => ({}),
      agentService: {
        resolveUserTimezoneForSession: () => { throw new Error('timezone setup failed'); },
        beginInboundTurn: () => {},
        getLastAssistantPlainText: () => '',
        takeTaskReviewStreamHint: () => undefined,
        outboundCoordinator: { emitSessionTurnComplete: async () => {} },
        endInboundTurn: () => {},
      },
      bus: { publishInbound: async () => {} },
      runAbortControllers: new Map<string, AbortController>(),
      activeWebchatRunBySession: new Map<string, string>(),
      activeExecutionBySession: new Map(),
      sessionIndex: {
        getSessionMetadata: async () => ({ transcriptId: 's1' }),
        appendTranscriptCustomEntry: async () => {},
      },
      emit: () => {},
      publishRealtime: (topic: string, event: string, data: unknown) => {
        realtimeEvents.push({ topic, event, data });
      },
      completeRealtimeTopic: (topic: string) => completedTopics.push(topic),
    } as unknown as RunGatewayAgentDeps;

    const events = [];
    for await (const event of runGatewayAgent(
      deps,
      'hello',
      'webchat',
      conversationId,
      { type: 'system', source: 'internal' },
      undefined,
      undefined,
      { runId: 'run-setup-failure' },
    )) events.push(event);

    expect(events.at(-1)).toMatchObject({
      type: 'run_end',
      payload: { status: 'error' },
    });
    expect(realtimeEvents.at(-1)).toMatchObject({
      topic: 'run:run-setup-failure',
      event: 'run_end',
    });
    expect(completedTopics).toEqual(['run:run-setup-failure']);
  });

  it.each(['throws', 'consumer_stops', 'embedded_abort'])('reports cancellation and clears session ownership when %s', async (mode) => {
    const conversationId = "1f0d2f37-a857-4724-82d9-3eee13a09dff";
    const controller = new AbortController();
    const emitted: Array<{ type: string; payload: unknown }> = [];
    const deps = {
      getConfig: () => ({}), bus: {}, runAbortControllers: new Map(), activeWebchatRunBySession: new Map(), activeExecutionBySession: new Map(),
      sessionIndex: { getSessionMetadata: async () => ({ transcriptId: 'session-test' }), updateSessionMetadata: async () => {} },
      agentService: {
        resolveUserTimezoneForSession: () => 'UTC', prepareInboundAttachments: async () => undefined,
        beginInboundTurn: () => {}, endInboundTurn: () => {}, getLastAssistantPlainText: () => '',
        takeTaskReviewStreamHint: () => undefined,
        outboundCoordinator: { emitSessionTurnComplete: async () => {} },
        turnDispatcher: { processDirectStreaming: async function* () {
          const message = { role: 'assistant', content: [] };
          yield { type: 'message_start', message };
          if (mode === 'embedded_abort') {
            yield { type: 'turn_outcome', outcome: { version: 1, outcomeId: 'internal-abort',
              runId: 'internal-abort', turnId: 'internal-abort', status: 'partial', summary: 'aborted',
              deliverables: [], evidence: [], createdAt: new Date().toISOString() } };
            return;
          }
          if (mode === 'throws') { controller.abort(); throw new DOMException('Interrupted', 'AbortError'); }
          yield { type: 'message_update', message, assistantMessageEvent: { type: 'text_delta', delta: 'Hello' } };
          if (!controller.signal.aborted) await new Promise<void>((resolve) => controller.signal.addEventListener('abort', () => resolve(), { once: true }));
          throw new DOMException('Interrupted', 'AbortError');
        } },
      },
      emit: (type: string, payload: unknown) => emitted.push({ type, payload }),
      publishRealtime: () => {}, completeRealtimeTopic: () => {},
    } as unknown as RunGatewayAgentDeps;
    const events = [];
    for await (const event of runGatewayAgent(deps, 'hello', 'webchat', conversationId, { type: 'channel', channel: 'webchat' }, undefined, undefined, { signal: controller.signal })) {
      events.push(event);
      if (mode === 'consumer_stops' && event.type === 'assistant_delta') { controller.abort(); break; }
    }
    expect(events.some((event) => event.type === 'error')).toBe(false);
    expect(deps.activeWebchatRunBySession.size).toBe(0);
    expect(deps.runAbortControllers.size).toBe(0);
    expect(emitted.filter((event) => event.type === 'agent.run.ended')).toEqual([
      { type: 'agent.run.ended', payload: expect.objectContaining({ status: 'cancelled' }) },
    ]);
  });

  it('routes external agent host /new, /abort, and /new <prompt> without leaking host commands to external runtime', async () => {
    const catalog = new AgentCatalogRepository();
    catalog.ensureInitialized();
    catalog.create(
      { id: 'agy-cmd', enabled: true, profile: { name: 'Antigravity' }, execution: { kind: 'agy' } },
      { ready: true },
    );
    catalog.markProvisioned('agy-cmd');

    const project = new ProjectStore().create({ name: 'Ext Cmd Project', workspaceRoot: stateDir });
    const conversationId = '9c3a76ef-a847-4a7a-a18f-2e5bc8d5d2b1';
    const initialSession = ensureSessionRecord(conversationId, stateDir, { agentId: 'agy-cmd', projectId: project.id });

    const driver = getExternalAgentDriver('agy');
    const probeSpy = vi.spyOn(driver, 'probe').mockResolvedValue({
      kind: 'agy',
      label: 'Antigravity',
      installed: true,
      status: 'ready',
      models: [{ id: 'gemini-4-neon', label: 'Gemini 4 Neon', isDefault: true }],
      commands: [{ name: 'goal', description: 'Run until finished', source: 'command' }],
      checkedAt: Date.now(),
    });
    const runTurnSpy = vi.spyOn(driver, 'runTurn').mockImplementation(async (ctx) => {
      ctx.emit({ type: 'text_delta', itemId: 'msg-1', delta: `ACK:${ctx.content}` });
      ctx.emit({ type: 'text_done', itemId: 'msg-1' });
      ctx.emit({ type: 'turn_done', status: 'completed' });
    });

    try {
      invalidateExternalRuntimeProbeCache('agy');
      await probeExternalAgentRuntime({ kind: 'agy' });

      const directCalls: string[] = [];
      const emitted: Array<{ type: string; payload: unknown }> = [];
      let nextTranscriptId = '';
      const resetSession = vi.fn(async (key: string) => {
        const res = resetSessionRecord(key, stateDir);
        nextTranscriptId = res?.transcriptId ?? '';
        return res ? { transcriptId: res.transcriptId, previousTranscriptId: res.previousTranscriptId } : null;
      });
      const deps = {
        getConfig: () => ({}),
        agentService: {
          resolveUserTimezoneForSession: () => 'UTC',
          prepareInboundAttachments: async () => undefined,
          beginInboundTurn: () => {},
          endInboundTurn: () => {},
          enqueueProvisionalSessionTitle: () => {},
          enqueueAutoSessionTitleAfterTurn: () => {},
          applyExternalSessionTitle: () => {},
          sessionInspector: { agentConfig: async () => null },
          resetSession,
          turnDispatcher: {
            processDirectStreaming: async function* (content: string) {
              directCalls.push(content);
              yield { type: 'message_end', message: { role: 'assistant', content: [{ type: 'text', text: 'host ok' }] } };
            },
          },
          getLastAssistantPlainText: () => '',
          takeTaskReviewStreamHint: () => undefined,
          outboundCoordinator: { emitSessionTurnComplete: async () => {} },
        },
        bus: { publishInbound: async () => {} },
        runAbortControllers: new Map(),
        activeWebchatRunBySession: new Map(),
        activeExecutionBySession: new Map(),
        sessionIndex: {
          getSessionMetadata: async () => ({ agentId: 'agy-cmd', transcriptId: initialSession.transcriptId! }),
          updateSessionMetadata: async () => {},
          appendTranscriptCustomEntry: async () => {},
        },
        emit: (type: string, payload: unknown) => emitted.push({ type, payload }),
        publishRealtime: () => {},
        completeRealtimeTopic: () => {},
      } as unknown as RunGatewayAgentDeps;

      // 1. Bare /new routes to host direct command path (not external runTurn)
      for await (const _ of runGatewayAgent(deps, '/new', 'webchat', conversationId, { type: 'channel', channel: 'webchat' })) {}
      // 2. /abort routes to host direct command path (not external runTurn)
      for await (const _ of runGatewayAgent(deps, '/abort', 'webchat', conversationId, { type: 'channel', channel: 'webchat' })) {}
      expect(directCalls).toEqual(['/new', '/abort']);
      expect(runTurnSpy).not.toHaveBeenCalled();

      // 3. /new <prompt> resets session first, then sends stripped prompt to external runtime on the new transcript
      for await (const _ of runGatewayAgent(deps, '/new refactor auth', 'webchat', conversationId, { type: 'channel', channel: 'webchat' })) {}
      expect(resetSession).toHaveBeenCalledWith(conversationId);
      expect(nextTranscriptId).toBeTruthy();
      expect(emitted.some((ev) => ev.type === 'session.updated')).toBe(true);
      expect(runTurnSpy).toHaveBeenCalledTimes(1);
      expect(runTurnSpy.mock.calls[0]?.[0]).toMatchObject({
        transcriptId: nextTranscriptId,
        content: 'refactor auth',
      });
    } finally {
      probeSpy.mockRestore();
      runTurnSpy.mockRestore();
      invalidateExternalRuntimeProbeCache();
    }
  });

});
