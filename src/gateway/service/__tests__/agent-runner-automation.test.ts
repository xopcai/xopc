import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

import type { RunGatewayAgentDeps, RunGatewayAgentOptions } from '../run-gateway-agent.js';

const mocks = vi.hoisted(() => ({ run: vi.fn() }));
vi.mock('../run-gateway-agent.js', () => ({ runGatewayAgent: mocks.run }));

import { acquireEmbeddedRunLease } from '../../../agent/embedded/runs.js';
import { getModelUsageOrigin, withModelUsageOrigin } from '../../../providers/model-usage.js';
import { closeXopcDatabase, openXopcDatabase, resetXopcDatabaseSingletonForTest } from '../../../storage/sqlite/index.js';
import { ensureSessionRecord } from '../../../storage/sqlite/session-repository.js';
import { seedTestDatabase } from '../../../../test/sqlite-fixture.js';
import { describeActiveExecution } from '../active-execution.js';
import { GatewayAgentRunner } from '../agent-runner.js';

async function waitUntil(predicate: () => boolean, timeoutMs = 3_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error('Timed out waiting for condition');
}

describe('GatewayAgentRunner automation turns', () => {
  function setupRunner(steerSpy = vi.fn(async () => true)) {
    const dir = mkdtempSync(join(tmpdir(), 'xopc-auto-runner-'));
    const conversationId = '73027283-dd61-42f7-a058-e3262da475d2';
    resetXopcDatabaseSingletonForTest();
    seedTestDatabase(join(dir, 'xopc.db'));
    openXopcDatabase({ path: join(dir, 'xopc.db') });
    const session = ensureSessionRecord(conversationId, dir, {
      agentId: 'main',
      sourceChannel: 'automation',
    });

    const runner = new GatewayAgentRunner({
      getConfig: () => ({}),
      emit: () => {},
      publishRealtime: () => {},
      completeRealtimeTopic: () => {},
      getAgentService: () => ({
        prepareInboundAttachments: async () => [],
        sessionStore: { idleCompaction: { interrupt: () => {} } },
        turnDispatcher: { steerWebchatSession: steerSpy },
      }),
      sessionIndex: {
        getSessionMetadata: async (id: string) => (id === conversationId ? session : undefined),
        appendTranscriptContextEntry: async () => {},
      },
    } as never);

    const cleanup = () => {
      runner.disposeClarifications();
      closeXopcDatabase();
      resetXopcDatabaseSingletonForTest();
      rmSync(dir, { recursive: true, force: true });
    };

    return { dir, conversationId, session, runner, steerSpy, cleanup };
  }

  it('tracks active automation runs, preserves async context, and stops cleanly from chat input-control', async () => {
    const { conversationId, session, runner, cleanup } = setupRunner();
    mocks.run.mockReset();

    let capturedOrigin: string | undefined;
    let capturedDeadline: number | undefined;
    let started!: () => void;
    const runStarted = new Promise<void>((resolve) => { started = resolve; });

    mocks.run.mockImplementation(async function* (
      deps: RunGatewayAgentDeps,
      _message: string,
      _channel: string,
      chatId: string,
      origin: Parameters<typeof describeActiveExecution>[0]['origin'],
      _attachments: unknown,
      _thinking: unknown,
      options?: RunGatewayAgentOptions,
    ) {
      const runId = options!.runId!;
      capturedOrigin = getModelUsageOrigin();
      capturedDeadline = options?.deadlineAtMs;
      const runAbort = deps.runAbortControllers.get(runId) ?? new AbortController();
      deps.runAbortControllers.set(runId, runAbort);
      deps.activeWebchatRunBySession.set(chatId, runId);
      deps.activeExecutionBySession.set(chatId, describeActiveExecution({ conversationId: chatId, runId, origin }));
      const lease = acquireEmbeddedRunLease({ conversationId: chatId, transcriptId: session.transcriptId, runId });
      started();
      try {
        await new Promise<void>((resolve) => {
          if (runAbort.signal.aborted) return resolve();
          runAbort.signal.addEventListener('abort', () => resolve(), { once: true });
        });
        return { status: 'aborted', summary: 'Interrupted' };
      } finally {
        lease.release();
        deps.runAbortControllers.delete(runId);
        if (deps.activeWebchatRunBySession.get(chatId) === runId) {
          deps.activeWebchatRunBySession.delete(chatId);
          deps.activeExecutionBySession.delete(chatId);
        }
      }
    });

    try {
      const deadlineAtMs = Date.now() + 60_000;
      const turnPromise = withModelUsageOrigin('background', () =>
        runner.runAutomationTurn({
          message: 'Check browser-use progress',
          conversationId,
          origin: { type: 'system', source: 'automation' },
          runId: '257244eb-2a12-494b-be23-457437ea15fe',
          deadlineAtMs,
        }),
      );

      await runStarted;

      const state = runner.getSessionInputState(conversationId);
      expect(state.activeRunId).toBe('257244eb-2a12-494b-be23-457437ea15fe');
      expect(runner.getActiveRunId(conversationId)).toBe('257244eb-2a12-494b-be23-457437ea15fe');
      expect(runner.listActiveExecutions()).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            conversationId,
            runId: '257244eb-2a12-494b-be23-457437ea15fe',
            kind: 'automation',
            initiator: 'background',
          }),
        ]),
      );
      expect(capturedOrigin).toBe('background');
      expect(capturedDeadline).toBe(deadlineAtMs);

      await runner.inputs.control(conversationId, {
        action: 'stop',
        expectedTranscriptId: session.transcriptId,
        expectedVersion: state.control.version,
        operationId: 'stop-auto-1',
      });

      await expect(turnPromise).rejects.toThrow(/cancelled/i);
      await waitUntil(() => runner.getSessionInputState(conversationId).activeRunId === undefined);
      expect(runner.hasActiveRun(conversationId)).toBe(false);
    } finally {
      cleanup();
    }
  });

  it('queues user messages behind an active automation run without embedded run conflict', async () => {
    const { conversationId, session, runner, cleanup } = setupRunner();
    mocks.run.mockReset();

    let finishAutomation!: () => void;
    const automationGate = new Promise<void>((resolve) => { finishAutomation = resolve; });
    let automationStarted!: () => void;
    const startedPromise = new Promise<void>((resolve) => { automationStarted = resolve; });
    const executedMessages: string[] = [];
    const errors: unknown[] = [];

    mocks.run.mockImplementation(async function* (
      deps: RunGatewayAgentDeps,
      message: string,
      _channel: string,
      chatId: string,
      origin: Parameters<typeof describeActiveExecution>[0]['origin'],
      _attachments: unknown,
      _thinking: unknown,
      options?: RunGatewayAgentOptions,
    ) {
      const runId = options!.runId!;
      const lease = acquireEmbeddedRunLease({ conversationId: chatId, transcriptId: session.transcriptId, runId });
      deps.runAbortControllers.set(runId, deps.runAbortControllers.get(runId) ?? new AbortController());
      deps.activeWebchatRunBySession.set(chatId, runId);
      deps.activeExecutionBySession.set(chatId, describeActiveExecution({ conversationId: chatId, runId, origin }));
      executedMessages.push(message);
      try {
        if (origin.type === 'system' && origin.source === 'automation') {
          automationStarted();
          await automationGate;
          return { status: 'ok', summary: 'Message processed successfully', responseText: 'Automation summary' };
        }
        return { status: 'ok', summary: 'Message processed successfully', responseText: 'User reply' };
      } catch (err) {
        errors.push(err);
        throw err;
      } finally {
        lease.release();
        deps.runAbortControllers.delete(runId);
        if (deps.activeWebchatRunBySession.get(chatId) === runId) {
          deps.activeWebchatRunBySession.delete(chatId);
          deps.activeExecutionBySession.delete(chatId);
        }
      }
    });

    try {
      const autoPromise = runner.runAutomationTurn({
        message: 'Run periodic audit',
        conversationId,
        origin: { type: 'system', source: 'automation' },
        runId: 'auto-run-queue',
      });

      await startedPromise;

      const submitRes = await runner.submitSessionInput({
        conversationId,
        clientMessageId: 'user-pause-1',
        delivery: 'next',
        content: '暂停',
        origin: { type: 'channel', channel: 'webchat' },
      });
      expect(submitRes.ok).toBe(true);
      expect(executedMessages).toEqual(['Run periodic audit']);
      expect(runner.getSessionInputState(conversationId).activeRunId).toBe('auto-run-queue');

      finishAutomation();
      await expect(autoPromise).resolves.toBe('Automation summary');

      await runner.inputs.waitForCompletion(conversationId, 'user-pause-1');
      expect(executedMessages).toEqual(['Run periodic audit', '暂停']);
      expect(errors).toEqual([]);
    } finally {
      cleanup();
    }
  });

  it('steers an active automation run when user submits a steer message', async () => {
    const steerSpy = vi.fn(async () => true);
    const { conversationId, session, runner, cleanup } = setupRunner(steerSpy);
    mocks.run.mockReset();

    let finishAutomation!: () => void;
    const automationGate = new Promise<void>((resolve) => { finishAutomation = resolve; });
    let automationStarted!: () => void;
    const startedPromise = new Promise<void>((resolve) => { automationStarted = resolve; });

    mocks.run.mockImplementation(async function* (
      deps: RunGatewayAgentDeps,
      _message: string,
      _channel: string,
      chatId: string,
      origin: Parameters<typeof describeActiveExecution>[0]['origin'],
      _attachments: unknown,
      _thinking: unknown,
      options?: RunGatewayAgentOptions,
    ) {
      const runId = options!.runId!;
      const lease = acquireEmbeddedRunLease({ conversationId: chatId, transcriptId: session.transcriptId, runId });
      deps.runAbortControllers.set(runId, deps.runAbortControllers.get(runId) ?? new AbortController());
      deps.activeWebchatRunBySession.set(chatId, runId);
      deps.activeExecutionBySession.set(chatId, describeActiveExecution({ conversationId: chatId, runId, origin }));
      automationStarted();
      try {
        await automationGate;
        return { status: 'ok', summary: 'Message processed successfully', responseText: 'Steered result' };
      } finally {
        lease.release();
        deps.runAbortControllers.delete(runId);
        if (deps.activeWebchatRunBySession.get(chatId) === runId) {
          deps.activeWebchatRunBySession.delete(chatId);
          deps.activeExecutionBySession.delete(chatId);
        }
      }
    });

    try {
      const autoPromise = runner.runAutomationTurn({
        message: 'Check status',
        conversationId,
        origin: { type: 'system', source: 'automation' },
        runId: 'auto-run-steer',
      });

      await startedPromise;

      const steerRes = await runner.submitSessionInput({
        conversationId,
        clientMessageId: 'user-steer-1',
        delivery: 'steer',
        content: '先看阶段2',
        origin: { type: 'channel', channel: 'webchat' },
      });
      expect(steerRes.ok).toBe(true);
      expect(steerSpy).toHaveBeenCalledWith(conversationId, '先看阶段2', 'auto-run-steer', undefined);

      finishAutomation();
      await expect(autoPromise).resolves.toBe('Steered result');
    } finally {
      cleanup();
    }
  });

  it('cancels a queued automation turn immediately when its AbortSignal fires', async () => {
    const { conversationId, session, runner, cleanup } = setupRunner();
    mocks.run.mockReset();

    let finishUser!: () => void;
    const userGate = new Promise<void>((resolve) => { finishUser = resolve; });
    let userStarted!: () => void;
    const userStartedPromise = new Promise<void>((resolve) => { userStarted = resolve; });

    mocks.run.mockImplementation(async function* (
      deps: RunGatewayAgentDeps,
      _message: string,
      _channel: string,
      chatId: string,
      origin: Parameters<typeof describeActiveExecution>[0]['origin'],
      _attachments: unknown,
      _thinking: unknown,
      options?: RunGatewayAgentOptions,
    ) {
      const runId = options!.runId!;
      const lease = acquireEmbeddedRunLease({ conversationId: chatId, transcriptId: session.transcriptId, runId });
      deps.runAbortControllers.set(runId, deps.runAbortControllers.get(runId) ?? new AbortController());
      deps.activeWebchatRunBySession.set(chatId, runId);
      deps.activeExecutionBySession.set(chatId, describeActiveExecution({ conversationId: chatId, runId, origin }));
      userStarted();
      try {
        await userGate;
        return { status: 'ok', summary: 'Message processed successfully', responseText: 'Done' };
      } finally {
        lease.release();
        deps.runAbortControllers.delete(runId);
        if (deps.activeWebchatRunBySession.get(chatId) === runId) {
          deps.activeWebchatRunBySession.delete(chatId);
          deps.activeExecutionBySession.delete(chatId);
        }
      }
    });

    try {
      await runner.submitSessionInput({
        conversationId,
        clientMessageId: 'user-active-1',
        delivery: 'next',
        content: 'User active turn',
        origin: { type: 'channel', channel: 'webchat' },
      });
      await userStartedPromise;

      const controller = new AbortController();
      const autoPromise = runner.runAutomationTurn({
        message: 'Queued automation turn',
        conversationId,
        origin: { type: 'system', source: 'automation' },
        runId: 'auto-run-queued-cancel',
        signal: controller.signal,
      });

      await waitUntil(() => runner.getSessionInputState(conversationId).inputs.some(
        (item) => item.content === 'Queued automation turn' && item.status === 'queued',
      ));

      controller.abort(new Error('Automation run was cancelled by the user'));
      await expect(autoPromise).rejects.toThrow(/cancelled/i);
      expect(runner.getSessionInputState(conversationId).inputs.some(
        (item) => item.content === 'Queued automation turn',
      )).toBe(false);

      finishUser();
      await runner.inputs.waitForCompletion(conversationId, 'user-active-1');
    } finally {
      cleanup();
    }
  });
});
