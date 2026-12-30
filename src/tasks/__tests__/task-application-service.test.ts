import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { seedTestDatabase } from '../../../test/sqlite-fixture.js';

import {
  closeXopcDatabase,
  getSqliteDatabase,
  openXopcDatabase,
  resetXopcDatabaseSingletonForTest,
} from '../../storage/sqlite/index.js';
import { TaskApplicationService } from '../task-application-service.js';
import { TaskContextRepository } from '../task-context-repository.js';
import { DomainOutboxDispatcher } from '../../infra/domain-outbox-dispatcher.js';
import { listAutomationEvents } from '../../automations/events/index.js';
import { TaskRepository } from '../task-repository.js';
import { TaskRunRepository } from '../task-run-repository.js';
import { TaskReadModelProjector } from '../task-read-model-projector.js';
import { TaskRunCoordinator } from '../task-run-coordinator.js';
import { buildTaskRunMessage } from '../task-run-dispatcher.js';
import { getTaskExecutionBrief } from '../task-context-assembler.js';
import { TaskOriginRepository } from '../task-origin-repository.js';
import { TaskCollaborationRepository } from '../task-collaboration-repository.js';
import { createConversation } from '../../storage/sqlite/conversation-repository.js';

const contract = {
  objective: 'Ship the minimal 6-state task lifecycle',
  expectedOutputs: [],
  constraints: [],
  outputDestinations: [],
};

describe('TaskApplicationService', () => {
  let stateDir: string;

  beforeEach(() => {
    stateDir = mkdtempSync(join(tmpdir(), 'xopc-task-application-'));
    vi.stubEnv('XOPC_STATE_DIR', stateDir);
    vi.stubEnv('XOPC_CONFIG_PATH', join(stateDir, 'xopc.json'));
    vi.stubEnv('XOPC_WORKSPACE', join(stateDir, 'workspace'));
    resetXopcDatabaseSingletonForTest();
    seedTestDatabase(join(stateDir, 'xopc.db'));
    openXopcDatabase({ path: join(stateDir, 'xopc.db') });
  });

  afterEach(() => {
    closeXopcDatabase();
    resetXopcDatabaseSingletonForTest();
    vi.unstubAllEnvs();
    rmSync(stateDir, { recursive: true, force: true });
  });

  function createRunningTask(key: string, locale?: 'en' | 'zh') {
    const service = new TaskApplicationService();
    const created = service.create({
      idempotencyKey: key, title: key, locale, priority: 'normal', contract,
      context: [],
      activation: { mode: 'start', executor: { kind: 'agent', agentId: 'main' } },
    });
    if (!created.ok || !created.runId) throw new Error('Expected run');
    const runs = new TaskRunRepository();
    const queued = runs.require(created.runId);
    const snapshot = new TaskContextRepository().captureSnapshot({ ownerKind: 'task_run', ownerId: queued.id, query: key });
    const run = runs.start({ runId: queued.id, expectedVersion: queued.version, contextSnapshotId: snapshot.id, policySnapshot: {} })!;
    return { service, task: created.model.task, run, runs };
  }

  const receipt = {
    status: 'succeeded' as const, summary: 'Result', changes: [],
    evidence: [{ kind: 'test' as const, title: 'Tests', summary: 'Tests pass', provenance: 'tool' as const, strength: 'verified' as const, observedAt: 1 }],
    verification: { status: 'passed' as const, checks: [{ criterion: 'tests pass', status: 'passed' as const, evidenceTitles: ['Tests'] }] }, remainingWork: [],
    needsUser: false, completionVerdict: 'achieved' as const,
  };

  it('captures queued intent without creating a run', () => {
    const service = new TaskApplicationService();
    const result = service.create({
      idempotencyKey: 'capture-1',
      title: 'Design lifecycle',
      priority: 'normal',
      contract,
      context: [],
      activation: { mode: 'capture' },
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.model.task.status).toBe('queued');
    expect(result.model.status).toBe('queued');
    expect(result.runId).toBeUndefined();
  });

  it('starts with the resolved task delegate when creation omits an executor', () => {
    const result = new TaskApplicationService().create({
      idempotencyKey: 'default-executor',
      title: 'Use resolved executor',
      delegateAgentId: 'project-agent',
      priority: 'normal',
      contract,
      context: [],
      activation: { mode: 'start' },
    });
    expect(result.ok).toBe(true);
    if (!result.ok || !result.runId) throw new Error('Expected TaskRun');
    expect(new TaskRunRepository().get(result.runId)?.executorRef).toEqual({ agentId: 'project-agent' });
  });

  it('creates one root run idempotently and snapshots before execution', () => {
    const service = new TaskApplicationService();
    const request = {
      idempotencyKey: 'start-1',
      title: 'Execute lifecycle',
      priority: 'high' as const,
      contract,
      context: [],
      activation: { mode: 'start' as const, executor: { kind: 'agent' as const, agentId: 'main' } },
    };
    const first = service.create(request);
    const repeated = service.create(request);

    expect(first.ok && first.runId).toBeTruthy();
    expect(repeated.ok && repeated.runId).toBe(first.ok ? first.runId : undefined);
    const runs = new TaskRunRepository();
    const queued = runs.require(first.ok ? first.runId! : 'missing');
    const snapshot = new TaskContextRepository().captureSnapshot({
      ownerKind: 'task_run',
      ownerId: queued.id,
      query: contract.objective,
    });
    const running = runs.start({
      runId: queued.id,
      expectedVersion: queued.version,
      contextSnapshotId: snapshot.id,
      policySnapshot: { tools: ['read'] },
    });
    expect(running).toMatchObject({ status: 'running', contextSnapshotId: snapshot.id });
    expect(runs.listEvents(queued.id).map((event) => event.type))
      .toEqual(['task_run.created', 'task_run.running']);
  });

  it('links a created task to its originating conversation once', () => {
    const conversation = createConversation({ agentId: 'main' });
    const input = {
      idempotencyKey: 'origin-task', title: 'Background work', priority: 'normal' as const,
      originConversationId: conversation.key, contract, context: [],
      activation: { mode: 'capture' as const },
    };
    const service = new TaskApplicationService();
    const first = service.create(input);
    expect(first.ok).toBe(true);
    expect(service.create(input)).toEqual(first);
    expect(new TaskOriginRepository().list(conversation.key)).toMatchObject({ total: 1,
      items: [{ id: first.ok ? first.model.task.id : undefined, title: 'Background work' }] });
  });

  it('pages delegated tasks by latest update and keeps current work scoped to its origin', () => {
    const conversation = createConversation({ agentId: 'main' });
    const otherConversation = createConversation({ agentId: 'main' });
    const tasks = new TaskRepository();
    const db = getSqliteDatabase();
    const ids = ['Older active', 'Newest finished', 'Middle active'].map((title, index) => {
      const task = tasks.create({ title, objective: title });
      db.prepare('INSERT INTO task_origin_links (task_id, conversation_id, created_at) VALUES (?, ?, ?)')
        .run(task.id, conversation.key, index + 1);
      db.prepare('UPDATE tasks SET status = ?, updated_at = ? WHERE task_id = ?')
        .run(index === 1 ? 'completed' : 'running',
          (index === 0 ? 1 : index === 1 ? 3 : 2) * 1000, task.id);
      return task.id;
    });

    const unrelated = tasks.create({ title: 'Other conversation work', objective: 'Other conversation work' });
    tasks.setStatus({ taskId: unrelated.id, expectedVersion: unrelated.version, status: 'running' });
    db.prepare('INSERT INTO task_origin_links (task_id, conversation_id, created_at) VALUES (?, ?, ?)')
      .run(unrelated.id, otherConversation.key, 4);
    const unlinked = tasks.create({ title: 'Unlinked work', objective: 'Unlinked work' });
    tasks.setStatus({ taskId: unlinked.id, expectedVersion: unlinked.version, status: 'running' });

    const origin = new TaskOriginRepository();
    expect(origin.listCurrent(conversation.key).map(item => item.id)).toEqual([ids[2], ids[0]]);
    expect(origin.listCurrent(otherConversation.key).map(item => item.id)).toEqual([unrelated.id]);
    expect(origin.list(conversation.key, 2, { order: 'recent' })).toMatchObject({
      total: 3, items: [{ id: ids[1] }, { id: ids[2] }],
    });
    expect(origin.list(conversation.key, 2, { order: 'recent', offset: 2 })).toMatchObject({
      total: 3, items: [{ id: ids[0] }],
    });
    expect(origin.list(conversation.key, 2).items.map(item => item.id)).toEqual([ids[2], ids[0]]);
  });

  it('persists automation trigger context and includes it in the dispatched message', () => {
    const tasks = new TaskRepository();
    const task = tasks.create({ title: 'Triggered task', objective: 'Handle the source event' });
    const event = { automationTrigger: { type: 'note.created.v1', payload: { noteId: 'note-1' } } };
    const result = new TaskApplicationService().execute({
      taskId: task.id,
      expectedVersion: task.version,
      idempotencyKey: 'automation:event-run',
      command: { type: 'start', executor: { kind: 'agent', agentId: 'main' } },
      actor: { kind: 'system', id: 'automation' },
      triggerContext: event,
    });

    expect(result).toMatchObject({ ok: true, runId: expect.any(String) });
    if (!result.ok || !result.runId) return;
    const run = new TaskRunRepository().require(result.runId);
    expect(run.trigger).toMatchObject({ kind: 'system', context: event });
    expect(buildTaskRunMessage('Handle the source event', run.trigger)).toContain('"noteId":"note-1"');
    expect(buildTaskRunMessage('Handle the source event', run.trigger, 'Use the linked brief and preserve all facts'))
      .toContain('<task_brief>\nUse the linked brief and preserve all facts\n</task_brief>');
    expect(buildTaskRunMessage('Collect AI news', { kind: 'system' }, 'Collect AI news'))
      .toBe('Collect AI news');
  });

  it('finalizes a long result without truncating its receipt or rolling back completion', () => {
    const { service, run, runs } = createRunningTask('long-result');
    const summary = `# Report\n${'Evidence '.repeat(1200)}\nFinal conclusion`;
    const result = service.completeRun({ runId: run.id, expectedRunVersion: run.version, receipt: { ...receipt, summary } });
    expect(result.ok).toBe(true);
    expect(runs.getReceipt(run.id)?.summary).toBe(summary);
    expect(runs.require(run.id).status).toBe('succeeded');
    expect(new TaskCollaborationRepository().recent(run.taskId)[0].body.length).toBeLessThanOrEqual(8000);
  });

  it('does not mark an empty TaskRun as succeeded', () => {
    const { task, run, runs } = createRunningTask('empty-result');
    const coordinator = TaskRunCoordinator.start({
      runId: run.id,
      context: { taskId: task.id, runId: run.id, channel: 'webchat', origin: 'task',
        conversationId: createConversation({ agentId: 'main' }).key,
        agentId: 'main', triggerKind: 'user' },
      fallbackObjective: contract.objective,
    });
    expect(coordinator).toBeDefined();
    coordinator!.finalize({ status: 'succeeded', summary: 'Message processed', assistantText: '' });
    expect(runs.require(run.id).status).toBe('failed');
    expect(runs.getReceipt(run.id)).toMatchObject({ failure: { code: 'empty_agent_run' } });
  });

  it('stores the actual assistant result instead of a transport success summary', () => {
    const { task, run, runs } = createRunningTask('result-summary');
    const coordinator = TaskRunCoordinator.start({ runId: run.id,
      context: { taskId: task.id, runId: run.id, channel: 'webchat', origin: 'task',
        conversationId: createConversation({ agentId: 'main' }).key, agentId: 'main', triggerKind: 'user' },
      fallbackObjective: contract.objective,
    })!;
    coordinator.finalize({ status: 'succeeded', summary: 'Message processed successfully', assistantText: 'Report saved to report.html. Two checks remain.' });
    expect(runs.getReceipt(run.id)?.summary).toBe('Report saved to report.html. Two checks remain.');
  });

  it('localizes system evidence and completion summaries for Chinese tasks', () => {
    const { task, run, runs } = createRunningTask('chinese-evidence', 'zh');
    const coordinator = TaskRunCoordinator.start({ runId: run.id,
      context: { taskId: task.id, runId: run.id, channel: 'webchat', origin: 'task',
        conversationId: createConversation({ agentId: 'main' }).key, agentId: 'main', triggerKind: 'user' },
      fallbackObjective: contract.objective,
    })!;
    coordinator.capturePatch(2, 1);
    coordinator.capturePlan([{ title: 'Review API', status: 'completed' }]);
    coordinator.finalize({ status: 'succeeded', summary: 'Message processed', assistantText: '已完成。' });
    expect(runs.getReceipt(run.id)).toMatchObject({ summary: '已完成。', evidence: expect.arrayContaining([
      expect.objectContaining({ title: '已应用变更', summary: '新增 2 处，删除 1 处' }),
      expect.objectContaining({ title: '计划项已完成：Review API', summary: '助手已完成此计划项。' }),
    ]) });
  });

  it('uses the run receipt as the only execution completion boundary', () => {
    const { service, task, run, runs } = createRunningTask('complete-1');
    const completed = service.completeRun({
      runId: run.id,
      expectedRunVersion: run.version,
      receipt: {
        status: 'succeeded',
        summary: 'Implemented and verified',
        changes: [],
        evidence: [{ kind: 'test', title: 'Tests', summary: 'Tests passed', provenance: 'tool', strength: 'verified', observedAt: 1 }],
        verification: { status: 'passed', checks: [{ criterion: 'tests pass', status: 'passed', evidenceTitles: ['Tests'] }] },
        remainingWork: [],
        needsUser: false,
        completionVerdict: 'achieved',
      },
    });
    expect(completed).toMatchObject({
      ok: true,
      model: { task: { status: 'completed' }, status: 'completed' },
    });
    expect(runs.getReceipt(run.id)?.summary).toBe('Implemented and verified');
    new DomainOutboxDispatcher().drain();
    const events = listAutomationEvents();
    expect(events).toContainEqual(expect.objectContaining({
      type: 'task.status_changed.v2',
      payload: expect.objectContaining({
        sourceEventId: expect.any(String),
        task: { id: task.id, title: 'complete-1' },
        to: 'completed',
      }),
    }));
  });

  it('does not reopen a cancelled task when a late successful run finishes', () => {
    const { service, task, run } = createRunningTask('late-completion');
    service.execute({ taskId: task.id, expectedVersion: task.version, idempotencyKey: 'cancel-late',
      command: { type: 'cancel' } });
    expect(service.completeRun({ runId: run.id, expectedRunVersion: run.version, receipt }))
      .toMatchObject({ ok: true, model: { task: { status: 'cancelled' }, attention: [] } });
  });

  it('records a final board result from the TaskRun receipt once', () => {
    const { service, task, run } = createRunningTask('receipt-board');
    expect(service.completeRun({ runId: run.id, expectedRunVersion: run.version, receipt }))
      .toMatchObject({ ok: true });
    expect(new TaskCollaborationRepository().list(task.id)).toMatchObject([
      { kind: 'result', body: 'Result', taskRunId: run.id },
    ]);
  });

  it('marks failed runs as failed with attention and resumes cleanly via resume command', () => {
    const { service, task, run } = createRunningTask('failed-then-resume');
    expect(new TaskReadModelProjector().get(task.id)).toMatchObject({
      task: { status: 'running' }, status: 'running',
    });
    const failed = service.completeRun({
      runId: run.id, expectedRunVersion: run.version,
      terminalMessage: 'Deployment command failed',
      receipt: {
        ...receipt,
        status: 'failed',
        verification: { status: 'failed', checks: [] },
        failure: { code: 'deploy_failed', phase: 'execution', recoveryAction: 'Retry the task run' },
        completionVerdict: 'not_achieved',
        remainingWork: ['Retry deployment'],
      },
    });
    expect(failed).toMatchObject({
      ok: true,
      model: {
        task: { status: 'failed' },
        status: 'failed',
        presentation: { status: 'failed', primaryAction: { type: 'resume' } },
        attention: [expect.objectContaining({ kind: 'run_failed' })],
      },
    });
    new DomainOutboxDispatcher().drain();
    const events = listAutomationEvents();
    expect(events).toContainEqual(expect.objectContaining({
      type: 'task.attention_required.v2',
      payload: expect.objectContaining({
        task: { id: task.id, title: 'failed-then-resume' },
        reason: 'failed',
        detail: 'Deployment command failed',
      }),
    }));
    const current = new TaskRepository().require(task.id);
    const resumed = service.execute({
      taskId: task.id,
      expectedVersion: current.version,
      idempotencyKey: 'resume-failed',
      command: { type: 'resume', reason: 'Retry deployment after env fix' },
    });
    expect(resumed).toMatchObject({ ok: true, model: { status: 'queued' } });
    expect(resumed.ok && resumed.runId).toBeTruthy();
  });

  it('does not auto-complete when physical facts fail (verification failed or needsUser)', () => {
    const failedCheck = createRunningTask('failed-check');
    expect(failedCheck.service.completeRun({
      runId: failedCheck.run.id,
      expectedRunVersion: failedCheck.run.version,
      receipt: { ...receipt, verification: { status: 'failed', checks: [] } },
    })).toMatchObject({ ok: true, model: { task: { status: 'failed' } } });

    const needsInput = createRunningTask('needs-input');
    expect(needsInput.service.completeRun({
      runId: needsInput.run.id,
      expectedRunVersion: needsInput.run.version,
      receipt: { ...receipt, needsUser: true },
    })).toMatchObject({ ok: true, model: { task: { status: 'waiting_user' } } });
  });

  it('does not certify a revised contract using an earlier run', () => {
    const { service, task, run } = createRunningTask('revised-contract');
    service.execute({
      taskId: task.id,
      expectedVersion: task.version,
      idempotencyKey: 'revise-active',
      command: { type: 'revise_contract', contract: { objective: 'Updated objective', expectedOutputs: [], constraints: [], outputDestinations: [] } },
    });
    expect(service.completeRun({ runId: run.id, expectedRunVersion: run.version, receipt }))
      .toMatchObject({ ok: true, model: { task: { status: 'running' } } });
  });

  it('rejects an existing run owned by a different task', () => {
    const first = createRunningTask('first-owner');
    const second = createRunningTask('second-owner');
    expect(TaskRunCoordinator.start({ runId: first.run.id, fallbackObjective: 'Other request', context: {
      runId: first.run.id, taskId: second.task.id, conversationId: 'session', channel: 'webchat', origin: 'task', triggerKind: 'user',
    } })).toBeUndefined();
  });

  it('does not use a child result as the task delivery or complete the parent task', () => {
    const { service, task, run, runs } = createRunningTask('parent-delivery');
    const child = runs.create({ taskId: task.id, parentRunId: run.id, executorKind: 'agent', executorRef: { agentId: 'main' },
      trigger: { kind: 'user' }, correlationId: 'child', idempotencyKey: 'child', contractVersion: task.latestContractVersion });
    expect(service.completeRun({ runId: child.id, expectedRunVersion: child.version, receipt }))
      .toMatchObject({ ok: true, model: { task: { status: 'running' } } });
    expect(runs.listReceipts(task.id)).toEqual([]);
    expect(runs.getReceipt(child.id)).toBeDefined();
  });

  it('does not claim queued runs while the task is paused or cancelled', () => {
    const tasks = new TaskRepository();
    const runs = new TaskRunRepository();
    const task = tasks.create({ title: 'Queued pause', objective: 'Wait for user' });
    runs.create({ taskId: task.id, executorKind: 'agent', executorRef: { agentId: 'main' },
      trigger: { kind: 'manual' }, correlationId: 'queued-pause', idempotencyKey: 'queued-pause',
      contractVersion: task.latestContractVersion });
    const wait = runs.createWait({ taskId: task.id, kind: 'paused', reason: 'Later' });
    expect(runs.claimNext({ owner: 'test', leaseMs: 1000 })).toBeUndefined();
    runs.resolveWait({ waitId: wait.id, actor: { kind: 'user' } });
    tasks.setStatus({ taskId: task.id, expectedVersion: task.version, status: 'cancelled' });
    expect(runs.claimNext({ owner: 'test', leaseMs: 1000 })).toBeUndefined();
  });

  it('persists card answers exactly once and rejects stale or blank submissions', () => {
    const { service, task, runs } = createRunningTask('card-answer');
    const wait = runs.createWait({ taskId: task.id, kind: 'user_input', reason: 'Which audience?' });
    const request = { taskId: task.id, expectedVersion: task.version, idempotencyKey: 'answer-once',
      command: { type: 'resolve_wait' as const, waitId: wait.id, resolution: { kind: 'user_answer', answer: 'Product designers' } } };
    expect(service.execute({ ...request, idempotencyKey: 'blank', command: { ...request.command, resolution: { kind: 'user_answer', answer: ' ' } } })).toMatchObject({ ok: false });
    expect(service.execute(request)).toMatchObject({ ok: true });
    expect(service.execute(request)).toMatchObject({ ok: true });
    expect(new TaskContextRepository().list(task.id).filter(edge => edge.metadata.userAnswer === 'Product designers')).toHaveLength(1);
    expect(service.execute({ ...request, idempotencyKey: 'stale' })).toMatchObject({ ok: false });
  });

  it('keeps paused tasks out of attention and execution context even with older input waits', () => {
    const { service, task, run, runs } = createRunningTask('paused-attention');
    runs.createWait({ taskId: task.id, kind: 'user_input', reason: 'Upload footage' });
    service.execute({ taskId: task.id, expectedVersion: task.version, idempotencyKey: 'pause-attention',
      command: { type: 'add_wait', wait: { kind: 'paused', reason: 'Later', condition: {} } } });
    const model = new TaskReadModelProjector().get(task.id)!;
    expect(model.attention).toEqual([]);
    expect(getTaskExecutionBrief(task.id)).toBeUndefined();
    const currentRun = runs.require(run.id);
    const result = service.completeRun({ runId: run.id, expectedRunVersion: currentRun.version, receipt });
    expect(result).toMatchObject({ ok: true, model: { task: { status: 'waiting_user' }, attention: [] } });
  });

  it('resumes the same waiting TaskRun after its wait is resolved', () => {
    const { service, task, run, runs } = createRunningTask('wait-resume');
    const paused = service.execute({
      taskId: task.id,
      expectedVersion: task.version,
      idempotencyKey: 'pause-command',
      command: { type: 'add_wait', wait: { kind: 'paused', reason: 'Pause', condition: {} } },
    });
    expect(paused.ok && paused.model.status).toBe('waiting_user');
    const waiting = runs.getActiveRoot(task.id)!;
    expect(waiting).toMatchObject({ id: run.id, status: 'waiting' });
    const wait = runs.listActiveWaits(task.id)[0]!;
    expect(runs.listEvents(run.id).at(-2)?.type).toBe('task_run.wait_created');
    const resumed = service.execute({
      taskId: task.id,
      expectedVersion: new TaskRepository().require(task.id).version,
      idempotencyKey: 'resume-command',
      command: { type: 'resolve_wait', waitId: wait.id },
    });
    expect(resumed.ok).toBe(true);
    expect(runs.listEvents(run.id).at(-1)?.type).toBe('task_run.wait_resolved');
    expect(runs.claimNext({ owner: 'test-worker', leaseMs: 1_000, executorKind: 'agent' }))
      .toMatchObject({ id: run.id, status: 'waiting' });
  });

  it('publishes one attention event when a run waits for user input', () => {
    const { service, task } = createRunningTask('attention-task');
    new DomainOutboxDispatcher().drain();

    const result = service.execute({
      taskId: task.id,
      expectedVersion: task.version,
      idempotencyKey: 'ask-user',
      command: {
        type: 'add_wait',
        wait: { kind: 'user_input', reason: 'Choose a rollout window', condition: {} },
      },
    });
    expect(result.ok).toBe(true);
    new DomainOutboxDispatcher().drain();
    const events = listAutomationEvents();
    const attention = events.filter((event) => event.type === 'task.attention_required.v2');
    expect(attention).toHaveLength(1);
    expect(attention[0]?.payload).toMatchObject({
      sourceEventId: expect.any(String),
      task: { id: task.id, title: 'attention-task' },
      reason: 'user_input',
      detail: 'Choose a rollout window',
    });
  });

  it('publishes each transactional task outbox event once', () => {
    const service = new TaskApplicationService();
    service.create({
      idempotencyKey: 'outbox-task', title: 'Publish event', priority: 'normal', contract,
      context: [], activation: { mode: 'capture' },
    });
    const dispatcher = new DomainOutboxDispatcher();
    expect(dispatcher.drain()).toBe(2);
    expect(dispatcher.drain()).toBe(0);
    const events = listAutomationEvents();
    expect(events.map((event) => event.type).sort()).toEqual(['task.changed.v2', 'task.created.v2']);
    expect(events.find((event) => event.type === 'task.changed.v2')?.payload).toMatchObject({
      taskId: expect.any(String),
      version: 1,
      source: 'user',
      changedFields: expect.arrayContaining(['title', 'status', 'contract']),
    });
  });

  it('rejects reuse of a create idempotency key with different intent', () => {
    const service = new TaskApplicationService();
    const base = {
      idempotencyKey: 'strict-key',
      title: 'Original',
      priority: 'normal' as const,
      contract,
      context: [],
      activation: { mode: 'capture' as const },
    };
    service.create(base);
    expect(() => service.create({ ...base, title: 'Different' }))
      .toThrow('Idempotency key was reused with different input');
  });

  it('cancels queued runs on cancel and refuses resolve_wait on cancelled tasks', () => {
    const service = new TaskApplicationService();
    const created = service.create({
      idempotencyKey: 'queued-cancel', title: 'Queued cancel', priority: 'normal', contract,
      context: [],
      activation: { mode: 'start', executor: { kind: 'agent', agentId: 'main' } },
    });
    if (!created.ok || !created.runId) throw new Error('Expected queued run');
    const runs = new TaskRunRepository();
    const wait = runs.createWait({ taskId: created.model.task.id, kind: 'paused', reason: 'Pause', condition: {} });
    const cancelled = service.execute({
      taskId: created.model.task.id,
      expectedVersion: created.model.task.version,
      idempotencyKey: 'cancel-queued',
      command: { type: 'cancel' },
    });
    expect(cancelled).toMatchObject({ ok: true, model: { task: { status: 'cancelled' }, status: 'cancelled' } });
    expect(runs.require(created.runId).status).toBe('cancelled');
    expect(cancelled.ok && cancelled.model.allowedCommands).not.toContain('resolve_wait');
    expect(service.execute({
      taskId: created.model.task.id,
      expectedVersion: cancelled.ok ? cancelled.model.task.version : 1,
      idempotencyKey: 'refuse-resume',
      command: { type: 'resolve_wait', waitId: wait.id },
    })).toMatchObject({ ok: false, reason: 'invalid_transition' });
  });

  it('updates an existing run receipt in place on repeated finalize', () => {
    const { run, runs } = createRunningTask('receipt-upsert');
    const finished = runs.finalize({ runId: run.id, expectedVersion: run.version, receipt })!;
    const db = getSqliteDatabase();
    db.prepare("UPDATE task_runs SET status = 'waiting' WHERE run_id = ?").run(run.id);

    expect(runs.finalize({
      runId: run.id,
      expectedVersion: finished.version,
      receipt: { ...receipt, status: 'cancelled', summary: 'Superseded' },
    })?.status).toBe('cancelled');
    expect(runs.getReceipt(run.id)?.summary).toBe('Superseded');
  });
});
