import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { seedTestAgentCatalog } from '../../../agent-catalog/test-support.js';
import type { RealtimeDelivery, RealtimeEvent } from '../../../realtime/broker.js';
import { closeXopcDatabase, openXopcDatabase, resetXopcDatabaseSingletonForTest } from '../../../storage/sqlite/connection.js';
import { createConversation } from '../../../storage/sqlite/conversation-repository.js';
import {
  claimNextSessionInput,
  insertSessionInput,
} from '../../../storage/sqlite/session-input-repository.js';
import { getSqliteDatabase } from '../../../storage/sqlite/transaction.js';
import { TaskRepository } from '../../../tasks/task-repository.js';
import { TaskRunRepository } from '../../../tasks/task-run-repository.js';
import { VoiceTaskBroker } from '../voice-task-broker.js';

function realtimeEvent(topic: string, data: Record<string, unknown>, seq = 1): RealtimeEvent {
  return {
    protocolVersion: 1,
    messageId: crypto.randomUUID(),
    kind: 'realtime.event',
    sentAt: Date.now(),
    payload: { topic, seq, event: 'agent.event', data },
  } as RealtimeEvent;
}

describe('VoiceTaskBroker (Wave 1C unified background task delegation)', () => {
  let stateDir: string;

  beforeEach(() => {
    stateDir = mkdtempSync(join(tmpdir(), 'xopc-voice-task-broker-'));
    openXopcDatabase({ path: join(stateDir, 'xopc.db') });
    seedTestAgentCatalog();
  });

  afterEach(() => {
    closeXopcDatabase();
    resetXopcDatabaseSingletonForTest();
    rmSync(stateDir, { recursive: true, force: true });
  });

  it('creates an isolated durable Task, dispatches it, and streams live worker events', async () => {
    const mainConv = createConversation({ agentId: 'main' }, stateDir);
    const workerConv = createConversation({ agentId: 'main' }, stateDir);

    const dispatchTaskRuns = vi.fn(() => {
      const taskRow = getSqliteDatabase().prepare('SELECT task_id FROM tasks LIMIT 1').get() as { task_id: string } | undefined;
      if (!taskRow) return;
      const run = new TaskRunRepository().getLatestRoot(taskRow.task_id);
      if (!run) return;
      insertSessionInput({
        id: 'worker-input-1',
        conversationId: workerConv.key,
        clientMessageId: 'worker-msg-1',
        requestedDelivery: 'next',
        effectiveDelivery: 'next',
        status: 'queued',
        content: 'Research Fly.io architecture',
        origin: { type: 'system', source: 'task' },
        taskRunId: run.id,
      });
      claimNextSessionInput(workerConv.key, 'agent-run-1');
    });

    const unsubscribe = vi.fn();
    const subscribe = vi.fn((topic: string) => ({
      initial: [
        realtimeEvent(topic, { type: 'tool_start', payload: { toolCallId: 'tc1', toolName: 'web_search' } }, 1),
        realtimeEvent(topic, { type: 'assistant_delta', payload: { delta: 'Fly.io runs Firecracker microVMs.' } }, 2),
        realtimeEvent(topic, { type: 'run_end', payload: { status: 'completed' } }, 3),
      ],
      cursor: 3,
      unsubscribe,
    }));

    const broker = new VoiceTaskBroker({
      dispatchTaskRuns,
      subscribe,
      cancelAgentRun: vi.fn(async () => true),
      pollIntervalMs: 5,
    });

    const task = await broker.delegate({
      conversationId: mainConv.key,
      expectedTranscriptId: mainConv.transcriptId,
      turnId: 'turn-1',
      text: 'Research Fly.io architecture',
      signal: new AbortController().signal,
    });

    expect(dispatchTaskRuns).toHaveBeenCalled();
    expect(task.title).toBe('Research Fly.io architecture');

    // Mark task_run succeeded so stream terminates cleanly on run_end
    getSqliteDatabase().prepare("UPDATE task_runs SET status = 'succeeded' WHERE run_id = ?").run(task.runId);

    const events: string[] = [];
    for await (const ev of task.events) {
      events.push(ev.type);
    }

    expect(subscribe).toHaveBeenCalledWith('run:agent-run-1', 0, expect.any(Function));
    expect(events).toEqual(['tool_start', 'assistant_delta', 'run_end']);
    expect(unsubscribe).toHaveBeenCalledOnce();
  });

  it('seamlessly follows a Closing continuation turn when the first worker run times out', async () => {
    const mainConv = createConversation({ agentId: 'main' }, stateDir);
    const workerConv = createConversation({ agentId: 'main' }, stateDir);
    let dispatchCount = 0;

    const dispatchTaskRuns = vi.fn(() => {
      dispatchCount += 1;
      const taskRow = getSqliteDatabase().prepare('SELECT task_id FROM tasks LIMIT 1').get() as { task_id: string } | undefined;
      if (!taskRow) return;
      const run = new TaskRunRepository().getLatestRoot(taskRow.task_id);
      if (!run) return;
      if (dispatchCount === 1) {
        insertSessionInput({
          id: 'worker-input-1',
          conversationId: workerConv.key,
          clientMessageId: 'worker-msg-1',
          requestedDelivery: 'next',
          effectiveDelivery: 'next',
          status: 'queued',
          content: 'Compare Fly.io vs Railway',
          origin: { type: 'system', source: 'task' },
          taskRunId: run.id,
        });
        claimNextSessionInput(workerConv.key, 'agent-run-1');
        // Keep task_run status = 'waiting' (Closing continuation scheduled!)
        getSqliteDatabase().prepare("UPDATE task_runs SET status = 'waiting' WHERE run_id = ?").run(run.id);
      } else if (dispatchCount === 2) {
        getSqliteDatabase().prepare("UPDATE session_inputs SET status = 'failed' WHERE id = 'worker-input-1'").run();
        getSqliteDatabase().prepare("UPDATE session_input_runtime SET active_run_id = NULL, active_input_id = NULL WHERE conversation_id = ?").run(workerConv.key);
        insertSessionInput({
          id: 'worker-input-2',
          conversationId: workerConv.key,
          clientMessageId: 'worker-msg-2',
          requestedDelivery: 'next',
          effectiveDelivery: 'next',
          status: 'queued',
          content: '[Closing continuation]',
          origin: { type: 'system', source: 'task' },
          taskRunId: run.id,
        });
        claimNextSessionInput(workerConv.key, 'agent-run-2');
        getSqliteDatabase().prepare("UPDATE task_runs SET status = 'succeeded' WHERE run_id = ?").run(run.id);
      }
    });

    const subscribe = vi.fn((topic: string, _afterSeq: number, _listener: (ev: RealtimeDelivery) => void) => {
      if (topic === 'run:agent-run-1') {
        return {
          initial: [
            realtimeEvent(topic, { type: 'tool_start', payload: { toolCallId: 'tc1', toolName: 'web_search' } }, 1),
            realtimeEvent(topic, { type: 'run_end', payload: { status: 'failed' } }, 2),
          ],
          cursor: 2,
          unsubscribe: vi.fn(),
        };
      }
      return {
        initial: [
          realtimeEvent(topic, { type: 'assistant_delta', payload: { delta: 'Synthesized comparison ready.' } }, 1),
          realtimeEvent(topic, { type: 'run_end', payload: { status: 'completed' } }, 2),
        ],
        cursor: 2,
        unsubscribe: vi.fn(),
      };
    });

    const broker = new VoiceTaskBroker({
      dispatchTaskRuns,
      subscribe,
      cancelAgentRun: vi.fn(async () => true),
      pollIntervalMs: 5,
    });

    const task = await broker.delegate({
      conversationId: mainConv.key,
      expectedTranscriptId: mainConv.transcriptId,
      turnId: 'turn-closing',
      text: 'Compare Fly.io vs Railway',
      signal: new AbortController().signal,
    });

    const collected: Array<{ type: string; status?: unknown; delta?: unknown }> = [];
    for await (const ev of task.events) {
      collected.push({ type: ev.type, status: ev.payload?.status, delta: ev.payload?.delta });
    }

    expect(subscribe).toHaveBeenCalledWith('run:agent-run-1', 0, expect.any(Function));
    expect(subscribe).toHaveBeenCalledWith('run:agent-run-2', 0, expect.any(Function));
    expect(collected).toEqual([
      { type: 'tool_start', status: undefined, delta: undefined },
      { type: 'assistant_delta', status: undefined, delta: 'Synthesized comparison ready.' },
      { type: 'run_end', status: 'completed', delta: undefined },
    ]);
  });

  it('cancels the durable task and aborts the active worker run, and restores running voice tasks', async () => {
    const mainConv = createConversation({ agentId: 'main' }, stateDir);
    const workerConv = createConversation({ agentId: 'main' }, stateDir);
    const cancelAgentRun = vi.fn(async () => true);

    const dispatchTaskRuns = vi.fn(() => {
      const taskRow = getSqliteDatabase().prepare('SELECT task_id FROM tasks LIMIT 1').get() as { task_id: string } | undefined;
      if (!taskRow) return;
      const run = new TaskRunRepository().getLatestRoot(taskRow.task_id);
      if (!run) return;
      insertSessionInput({
        id: 'worker-input-cancel',
        conversationId: workerConv.key,
        clientMessageId: 'worker-msg-cancel',
        requestedDelivery: 'next',
        effectiveDelivery: 'next',
        status: 'queued',
        content: 'Long task',
        origin: { type: 'system', source: 'task' },
        taskRunId: run.id,
      });
      claimNextSessionInput(workerConv.key, 'agent-run-cancel');
    });

    const subscribe = vi.fn(() => ({
      initial: [],
      cursor: 0,
      unsubscribe: vi.fn(),
    }));

    const broker = new VoiceTaskBroker({
      dispatchTaskRuns,
      subscribe,
      cancelAgentRun,
      pollIntervalMs: 5,
    });

    const delegated = await broker.delegate({
      conversationId: mainConv.key,
      expectedTranscriptId: mainConv.transcriptId,
      turnId: 'turn-cancel',
      text: 'Long task',
      signal: new AbortController().signal,
    });

    // Restore on a fresh broker instance should find the active voice task
    const restoredBroker = new VoiceTaskBroker({
      dispatchTaskRuns: vi.fn(),
      subscribe,
      cancelAgentRun,
      pollIntervalMs: 5,
    });
    const controller = new AbortController();
    const restored = restoredBroker.restore({
      conversationId: mainConv.key,
      expectedTranscriptId: mainConv.transcriptId,
      signal: controller.signal,
    });
    expect(restored.map((t) => t.taskId)).toEqual([delegated.taskId]);
    controller.abort();

    // Cancel should close the durable task and abort the worker agent run
    await expect(restoredBroker.cancel(delegated.taskId)).resolves.toBe(true);
    expect(cancelAgentRun).toHaveBeenCalledWith('agent-run-cancel');
    expect(new TaskRepository().require(delegated.taskId)).toMatchObject({
      status: 'cancelled',
    });
    // Cancelling again returns false
    await expect(restoredBroker.cancel(delegated.taskId)).resolves.toBe(false);
  });

  it('emits suspended when a worker pauses on a user_input wait and restores tasks created with arbitrary clientMessageId', async () => {
    const mainConv = createConversation({ agentId: 'main' }, stateDir);
    const workerConv = createConversation({ agentId: 'main' }, stateDir);

    const dispatchTaskRuns = vi.fn(() => {
      const taskRow = getSqliteDatabase().prepare('SELECT task_id FROM tasks LIMIT 1').get() as { task_id: string } | undefined;
      if (!taskRow) return;
      const runsRepo = new TaskRunRepository();
      const run = runsRepo.getLatestRoot(taskRow.task_id);
      if (!run) return;
      insertSessionInput({
        id: 'worker-input-wait',
        conversationId: workerConv.key,
        clientMessageId: 'worker-msg-wait',
        requestedDelivery: 'next',
        effectiveDelivery: 'next',
        status: 'queued',
        content: 'Need clarification',
        origin: { type: 'system', source: 'task' },
        taskRunId: run.id,
      });
      claimNextSessionInput(workerConv.key, 'agent-run-wait');
      runsRepo.createWait({
        taskId: taskRow.task_id,
        taskRunId: run.id,
        kind: 'user_input',
        reason: 'Which region?',
        condition: {},
      });
      getSqliteDatabase().prepare("UPDATE task_runs SET status = 'waiting' WHERE run_id = ?").run(run.id);
    });

    const subscribe = vi.fn((topic: string) => ({
      initial: [
        realtimeEvent(topic, { type: 'run_end', payload: { status: 'completed' } }, 1),
      ],
      cursor: 1,
      unsubscribe: vi.fn(),
    }));

    const broker = new VoiceTaskBroker({
      dispatchTaskRuns,
      subscribe,
      cancelAgentRun: vi.fn(async () => true),
      pollIntervalMs: 5,
    });

    const delegated = await broker.delegate({
      conversationId: mainConv.key,
      expectedTranscriptId: mainConv.transcriptId,
      turnId: 'turn-wait',
      clientMessageId: 'client-uuid-999',
      text: 'Deploy service',
      signal: new AbortController().signal,
    });

    const controller = new AbortController();
    expect(broker.restore({
      conversationId: mainConv.key,
      expectedTranscriptId: mainConv.transcriptId,
      signal: controller.signal,
    }).map((t) => t.taskId)).toEqual([delegated.taskId]);
    controller.abort();

    const collected: Array<{ type: string; status?: unknown }> = [];
    for await (const ev of delegated.events) {
      collected.push({ type: ev.type, status: ev.payload?.status });
    }
    expect(collected).toEqual([{ type: 'run_end', status: 'suspended' }]);
  });
});
