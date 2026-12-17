import { createHash, generateKeyPairSync } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';

import { resultReferenceVersion, taskCheckId, type TurnOutcome } from '@xopcai/gateway-contract';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { serve } from '@hono/node-server';

import { seedTestDatabase } from '../../../test/sqlite-fixture.js';
import { saveMediaBuffer } from '../../media/store.js';
import { isMediaUriReferencedByLiveSession } from '../../media/session-references.js';
import { closeXopcDatabase, openXopcDatabase, resetXopcDatabaseSingletonForTest } from '../../storage/sqlite/index.js';
import { createConversation } from '../../storage/sqlite/conversation-repository.js';
import { getSqliteDatabase, runSqliteWriteTransaction } from '../../storage/sqlite/transaction.js';
import { readSchemaVersion, setSchemaVersion, XOPC_DB_SCHEMA_VERSION } from '../../storage/sqlite/schema.js';
import { readSqliteAsset } from '../../storage/sqlite/sql-assets.js';
import { appendTranscriptEntry, loadTranscriptRowsForSession } from '../../storage/sqlite/transcript-repository.js';
import { buildSessionContextForLlm } from '../../session/session-context-for-llm.js';
import { materializeTaskHandoffFile, resolveTaskHandoffReferences } from '../task-handoff.js';
import { createDelegateTaskTool } from '../../agent/tools/delegate-task-tool.js';
import { TaskReadModelProjector } from '../task-read-model-projector.js';
import { TaskRepository } from '../task-repository.js';
import { resolveMediaReference } from '../../media/media-reference.js';
import { TaskApplicationService } from '../task-application-service.js';
import { TaskConversationRepository } from '../task-conversation-repository.js';
import { captureExecutionRequirements } from '../task-execution-capabilities.js';
import { TaskRunCoordinator } from '../task-run-coordinator.js';
import { TaskRunRepository } from '../task-run-repository.js';
import { submitTaskResearchResult, type ResearchReviewer } from '../task-research-result.js';
import { TaskResultDeliveryService } from '../task-result-delivery-service.js';
import { enqueueTaskDelayNotices } from '../task-delay-notice.js';
import { getTaskNotificationPreference, setTaskNotificationPreference } from '../task-notification-preference.js';
import { TaskMainUpdateDelivery } from '../task-main-update-delivery.js';
import { submitAndConfirmTaskMainUpdate } from '../task-main-update-input.js';
import { TaskResultDeliveryRepository } from '../task-result-delivery-repository.js';
import { TaskCollaborationRepository } from '../task-collaboration-repository.js';
import { TaskOriginRepository } from '../task-origin-repository.js';
import { decisionFromTask } from '../home-query-service.js';
import { isTaskInputNotificationActionable, notificationPlanFromGatewayEvent } from '../../notifications/planner.js';
import { AssistantPromptContext } from '../../assistant/prompt-context.js';
import type { ClientHistoryMessage } from '../../session/client-history.js';
import { SessionStore } from '../../session/store.js';
import { resetSessionRecord } from '../../storage/sqlite/session-repository.js';
import { createHonoApp } from '../../gateway/hono/app.js';
import { signedDeviceHeaders } from '../../gateway/security/__tests__/signed-device-headers.js';
import { createDevice, issueDeviceTokenPair } from '../../storage/sqlite/device-access-repository.js';
import type { GatewayService } from '../../gateway/service.js';
import { ConfigSchema } from '../../config/schema.js';
import { AgentCatalogRepository } from '../../agent-catalog/repository.js';
import { assistantAgentId } from '../../assistant/repository.js';
import { PERSONAL_PERSONA_GUIDANCE } from '../../assistant/persona.js';
import { AssistantReplyComposer, buildAssistantReplyPrompt, parseAssistantReplyDraft, type AssistantReplyPacket } from '../../assistant/reply-composer.js';
import * as modelCalls from '../../providers/model-call.js';
import * as providers from '../../providers/index.js';
import * as resultReader from '../result-reader/result-reader.js';
import { assistantPerformanceSnapshot } from '../../assistant/performance.js';
import { insertSessionInput, claimNextSessionInput, finishSessionInputRun, bumpSessionInputRevision, findSessionInput } from '../../storage/sqlite/session-input-repository.js';

describe('background task result delivery', () => {
  let stateDir: string;
  beforeEach(() => {
    vi.spyOn(resultReader, 'warmTaskResult').mockImplementation(() => {});
    stateDir = mkdtempSync(join(tmpdir(), 'xopc-task-result-'));
    vi.stubEnv('XOPC_STATE_DIR', stateDir);
    resetXopcDatabaseSingletonForTest();
    seedTestDatabase(join(stateDir, 'xopc.db'));
    openXopcDatabase({ path: join(stateDir, 'xopc.db') });
  });
  afterEach(() => {
    vi.restoreAllMocks();
    closeXopcDatabase();
    resetXopcDatabaseSingletonForTest();
    vi.unstubAllEnvs();
    rmSync(stateDir, { recursive: true, force: true });
  });

  function task(criteria: string[] = [], acceptancePolicy: 'manual' | 'verified_auto' = 'manual', expectedOutputs = ['Image']) {
    const main = createConversation({ agentId: 'main' });
    const worker = createConversation({ agentId: 'worker' });
    const created = new TaskApplicationService().create({ idempotencyKey: `draw:${main.key}`,
      title: 'Draw sunset', locale: 'zh', priority: 'normal', originConversationId: main.key,
      contract: { objective: 'Draw sunset', expectedOutputs, acceptanceCriteria: criteria,
        constraints: [], approvalRequired: [], assumptions: [], risks: [], acceptancePolicy, outputDestinations: [] },
      dependencies: [], context: [], authorityGrants: [],
      activation: { mode: 'start', executor: { kind: 'agent', agentId: 'worker' } } });
    if (!created.ok || !created.runId) throw new Error('Expected task run');
    new TaskConversationRepository().activateExecutionSession({ taskId: created.model.task.id,
      conversationId: worker.key, agentId: 'worker', runId: created.runId });
    const coordinator = TaskRunCoordinator.start({ runId: created.runId, fallbackObjective: 'Draw sunset',
      context: { runId: created.runId, conversationId: worker.key, agentId: 'worker',
        taskId: created.model.task.id, channel: 'webchat', origin: 'task', triggerKind: 'user' } });
    if (!coordinator) throw new Error('Expected coordinator');
    return { main, worker, coordinator, runId: created.runId, taskId: created.model.task.id };
  }

  async function image(runId: string, suffix = ''): Promise<TurnOutcome> {
    const media = await saveMediaBuffer(Buffer.from('published-image'), { bucket: 'outbound', contentType: 'image/png' });
    return { version: 1, outcomeId: `outcome:${runId}${suffix}`, runId, turnId: runId, status: 'succeeded',
      summary: 'UNTRUSTED_LONG_WORKER_INSTRUCTIONS', evidence: [], createdAt: new Date().toISOString(),
      deliverables: [{ artifactId: media.id, title: 'Sunset.png', kind: 'image', availability: 'available',
        location: 'artifact_store', uri: media.uri, mimeType: 'image/png', sizeBytes: media.size,
        capabilities: ['preview', 'download'], workspaceRelativePath: '/private/worker/secret.png' }] };
  }

  function markPersonal(conversationId: string) {
    const repository = new AgentCatalogRepository();
    repository.ensureInitialized();
    const agentId = assistantAgentId('local-owner');
    repository.create({ id: agentId, models: { chat: { primary: 'test/personal', fallbacks: [] } }, profile: { name: 'Ada', style: 'Natural and clear' } }, { ready: true });
    getSqliteDatabase().prepare("UPDATE sessions SET agent_id = ?, custom_data_json = json_set(COALESCE(custom_data_json, '{}'), '$.assistant', 1) WHERE conversation_id = ?")
      .run(agentId, conversationId);
  }

  it.each(['generate_image', 'web_research'] as const)('keeps artifact-only delivery proportionate for %s', async capability => {
    const { main, coordinator, taskId, runId } = task(['Image matches the brief'], 'verified_auto');
    markPersonal(main.key);
    captureExecutionRequirements(new TaskRepository().require(taskId), { version: 1, summary: 'Draw sunset' }, [
      { capability, source: 'background_inference', reason: 'Required operation' },
    ]);
    const outcome = await image(runId);
    coordinator.captureOutcome(outcome);
    coordinator.finalize({ status: 'succeeded', summary: 'Generated', assistantText: 'All requirements verified.' });
    const runs = new TaskRunRepository();
    if (capability === 'web_research') {
      expect(runs.require(runId).policySnapshot.continuation?.reason).toBe('acceptance_repair');
      expect(new TaskResultDeliveryRepository().hasForRun(runId)).toBe(false);
      return;
    }
    expect(runs.getReceipt(runId)).toMatchObject({ status: 'failed', completionVerdict: 'partial', needsUser: false,
      verification: { status: 'unverified' }, failure: { code: 'acceptance_incomplete' } });
    const model = new TaskReadModelProjector().get(taskId)!;
    expect(model.task.phase).toBe('active');
    expect(decisionFromTask(model)).toBeNull();
    expect(new TaskOriginRepository().listCurrent(main.key)).toEqual([]);
    expect(getSqliteDatabase().prepare(`SELECT 1 FROM domain_outbox WHERE event_type = 'task.attention_required.v2'
      AND subject_id = ?`).get(taskId)).toBeUndefined();
    const submitAndConfirm = vi.fn(async () => true);
    await new TaskMainUpdateDelivery().drain({ isAvailable: () => true, decide: vi.fn(), submitAndConfirm });
    expect(submitAndConfirm).not.toHaveBeenCalled();
    await new TaskResultDeliveryService().drain(vi.fn());
    expect(new TaskResultDeliveryRepository().fileDeliveryState(taskId, main.key)).toMatchObject({ status: 'delivered', availableFileCount: 1 });
    const result = getSqliteDatabase().prepare('SELECT payload_json FROM task_result_deliveries WHERE task_run_id = ?').get(runId);
    expect(JSON.parse(String(result?.payload_json))).toMatchObject({ outcome: { status: 'partial' }, text: '交付内容尚未逐项核验。' });
    expect(String(result?.payload_json)).not.toContain('All requirements verified');
    expect(new TaskOriginRepository().listRecentEnded(main.key, 10, 0)).toMatchObject({
      total: 1, items: [{ id: taskId, presentation: { status: 'failed' }, artifact: { title: 'Sunset.png' } }],
    });
  });

  it('continues incomplete automatic verification on the same task and closes after evidence is present', () => {
    const criterion = 'Image matches the brief';
    const { main, taskId, runId } = task([criterion], 'verified_auto');
    markPersonal(main.key);
    const runs = new TaskRunRepository();
    const app = new TaskApplicationService();
    const receipt = { status: 'succeeded' as const, summary: 'Generated', changes: [], evidence: [], needsUser: false,
      verification: { status: 'unverified' as const, checks: [] }, completionVerdict: 'partial' as const, remainingWork: [criterion] };
    app.completeRun({ runId, expectedRunVersion: runs.require(runId).version, receipt });
    const waiting = runs.require(runId);
    expect(waiting).toMatchObject({ status: 'waiting', policySnapshot: { continuation: { reason: 'acceptance_repair' } } });
    expect(runs.getReceipt(runId)).toBeUndefined();
    expect(decisionFromTask(new TaskReadModelProjector().get(taskId)!)).toBeNull();
    runs.setStatus({ runId, expectedVersion: waiting.version, from: ['waiting'], to: 'running' });
    expect(app.completeRun({ runId, expectedRunVersion: runs.require(runId).version, receipt: { ...receipt,
      evidence: [{ kind: 'test', title: 'Image check', summary: 'Image checked', provenance: 'tool', strength: 'verified', observedAt: 1 }],
      verification: { status: 'passed', checks: [{ criterion, status: 'passed', evidenceTitles: ['Image check'] }] },
      completionVerdict: 'achieved', remainingWork: [],
    } })).toMatchObject({ ok: true, model: { task: { phase: 'closed', resolution: 'done' } } });
    expect(runs.listByTask(taskId)).toHaveLength(1);
  });

  it('lets Personal Agent handle a worker question before it appears as user work', () => {
    const { main, taskId, runId } = task(['Image matches the brief'], 'verified_auto');
    markPersonal(main.key);
    const board = new TaskCollaborationRepository();
    const question = board.append({ taskId, taskRunId: runId, authorKind: 'worker_agent', authorId: 'worker',
      kind: 'question', body: 'Which reference image?', idempotencyKey: 'question-before-handoff' });
    const runs = new TaskRunRepository();
    const wait = runs.createWait({ taskId, taskRunId: runId, kind: 'external_event', reason: question.body,
      condition: { collaborationEntryId: question.id } });
    runs.setStatus({ runId, expectedVersion: runs.require(runId).version, from: ['running'], to: 'waiting' });
    const origin = new TaskOriginRepository();
    const projector = new TaskReadModelProjector();
    expect(origin.listCurrent(main.key)).toMatchObject([{ id: taskId, presentation: { status: 'waiting' } }]);
    expect(decisionFromTask(projector.get(taskId)!)).toBeNull();
    board.markMainUpdateDelivered(question.id);
    expect(origin.listCurrent(main.key)).toMatchObject([{ id: taskId, attention: { kind: 'input_required', sourceId: wait.id },
      presentation: { status: 'needsUser' } }]);
    expect(decisionFromTask(projector.get(taskId)!)).toMatchObject({ reason: 'needs_input', detail: question.body });
    runs.resolveWait({ waitId: wait.id, actor: { kind: 'agent' }, resolution: { answer: 'The existing reference.' } });
    expect(decisionFromTask(projector.get(taskId)!)).toBeNull();
  });

  it('asks the user to check an unconfirmed external operation before continuing', () => {
    const { main, worker, taskId, runId } = task(['The message was sent'], 'verified_auto');
    markPersonal(main.key);
    appendTranscriptEntry(worker.key, { role: 'assistant', content: [
      { type: 'toolCall', id: 'send-attempt', name: 'send_message', arguments: {} },
    ], stopReason: 'toolUse', timestamp: Date.now() } as Parameters<typeof appendTranscriptEntry>[1]);
    const runs = new TaskRunRepository();
    const app = new TaskApplicationService();
    const result = app.completeRun({ runId, expectedRunVersion: runs.require(runId).version, receipt: {
      status: 'succeeded', summary: 'Attempted to send the message', changes: [], evidence: [],
      verification: { status: 'unverified', checks: [] }, remainingWork: ['Verify the send'], needsUser: false,
    } });
    expect(result).toMatchObject({ ok: true, model: { task: { phase: 'active' }, presentation: { status: 'needsUser' } } });
    if (!result.ok) throw new Error('Expected final task state');
    expect(decisionFromTask(result.model)).toMatchObject({ reason: 'needs_input', detail: '请先确认上一次操作是否已生效。' });
    expect(runs.require(runId).policySnapshot.continuation).toBeUndefined();
    const waits = runs.listActiveWaits(taskId);
    expect(waits).toMatchObject([{ condition: { type: 'run_decision', operation: { toolName: 'send_message' } } }]);
    const event = getSqliteDatabase().prepare(`SELECT payload_json FROM domain_outbox
      WHERE event_type = 'task.attention_required.v2' AND subject_id = ?`).get(taskId);
    const payload = { ...JSON.parse(String(event?.payload_json)), sourceEventId: 'unconfirmed-send' };
    expect(payload).toMatchObject({ reason: 'user_input', waitId: waits[0].id });
    const plan = notificationPlanFromGatewayEvent('task.attention_required.v2', payload);
    expect(plan?.notification).toMatchObject({ type: 'task.needs_input' });
    runs.resolveWait({ waitId: waits[0].id, actor: { kind: 'user' }, resolution: { confirmed: true } });
    expect(notificationPlanFromGatewayEvent('task.attention_required.v2', payload)).toBeNull();
    expect(isTaskInputNotificationActionable(plan!.notification)).toBe(false);
  });

  it.each(['verified_auto', 'manual'] as const)('surfaces only real sign-off for existing %s review tasks', acceptancePolicy => {
    const { main, taskId, runId } = task(['Image matches the brief'], acceptancePolicy);
    const runs = new TaskRunRepository();
    new TaskApplicationService().completeRun({ runId, expectedRunVersion: runs.require(runId).version, receipt: {
      status: 'succeeded', summary: 'Image available', changes: [], evidence: [],
      verification: { status: 'unverified', checks: [] }, remainingWork: ['Image matches the brief'], needsUser: false,
    } });
    markPersonal(main.key);
    const model = new TaskReadModelProjector().get(taskId)!;
    const origin = new TaskOriginRepository();
    expect(model.task.phase).toBe('review');
    if (acceptancePolicy === 'manual') {
      expect(decisionFromTask(model)).toMatchObject({ reason: 'decision_needed' });
      expect(origin.listCurrent(main.key)).toMatchObject([{ id: taskId, presentation: { status: 'review' } }]);
    } else {
      expect(decisionFromTask(model)).toBeNull();
      expect(origin.listCurrent(main.key)).toEqual([]);
      expect(origin.listRecentEnded(main.key, 10, 0)).toMatchObject({ total: 1, items: [{ id: taskId }] });
    }
  });

  it('persists final-only on one task and still routes its blocking question', async () => {
    const { main, taskId, runId } = task();
    markPersonal(main.key);
    const board = new TaskCollaborationRepository();
    const tool = createDelegateTaskTool({ getCurrentConversationId: () => main.key,
      getCurrentAgentId: () => assistantAgentId('local-owner') });
    await tool.execute('final-only', { command: 'follow_up', taskId, notificationPreference: 'final_only' });
    expect(getTaskNotificationPreference(taskId, main.key)).toBe('final_only');
    board.append({ taskId, taskRunId: runId, authorKind: 'worker_agent', authorId: 'worker',
      kind: 'progress', body: 'Routine progress', idempotencyKey: 'routine' });
    board.append({ taskId, taskRunId: runId, authorKind: 'worker_agent', authorId: 'worker',
      kind: 'question', body: 'Which version?', idempotencyKey: 'required' });
    expect(enqueueTaskDelayNotices(Date.now() + 21 * 60_000)).toBe(0);
    const decide = vi.fn();
    const submitAndConfirm = vi.fn(async (_message: { conversationId: string; clientMessageId: string; content: string }) => true);
    await new TaskMainUpdateDelivery().drain({ isAvailable: () => true, decide, submitAndConfirm });
    expect(submitAndConfirm).toHaveBeenCalledOnce();
    expect(submitAndConfirm.mock.calls[0][0].content).toContain('Which version?');
    expect(decide).not.toHaveBeenCalled();
  });

  it.each([false, true])('queues one delay only when opted into updates and rechecks it before speaking (finished: %s)', async finished => {
    const { main, taskId, runId, coordinator } = task();
    markPersonal(main.key);
    getSqliteDatabase().prepare('UPDATE task_runs SET started_at = ? WHERE run_id = ?').run(Date.now() - 21 * 60_000, runId);
    // Default preference stays silent during execution.
    expect(enqueueTaskDelayNotices()).toBe(0);
    setTaskNotificationPreference(taskId, main.key, 'updates');
    expect(enqueueTaskDelayNotices()).toBe(1);
    expect(enqueueTaskDelayNotices()).toBe(0);
    if (finished) coordinator.finalize({ status: 'succeeded', summary: 'Finished', assistantText: 'Ready' });
    const decide = vi.fn(async () => ({ notify: false, reason: 'Test', userPreference: 'unspecified' as const }));
    const submitAndConfirm = vi.fn(async (_message: { conversationId: string; clientMessageId: string; content: string }) => true);
    await new TaskMainUpdateDelivery().drain({ isAvailable: () => true, decide, submitAndConfirm });
    if (finished) expect(submitAndConfirm).not.toHaveBeenCalled();
    else {
      expect(submitAndConfirm).toHaveBeenCalledOnce();
      expect(submitAndConfirm.mock.calls[0][0].content).toContain('二十分钟没有新的进度');
      expect(decide).not.toHaveBeenCalled();
    }
    expect(enqueueTaskDelayNotices()).toBe(0);
    expect(new TaskCollaborationRepository().list(taskId).filter(entry => entry.authorId === 'task-delay-monitor')).toHaveLength(1);
  });

  it.each([
    ['queued', -6, null, '执行队列'],
    ['running', -1, -1, '已过任务截止时间'],
    ['queued', 10, -1, null],
  ] as const)('uses persisted queue times and deadlines for %s (%s minutes) when updates are enabled', (status, minutes, deadline, expected) => {
    const { main, taskId, runId } = task();
    markPersonal(main.key);
    setTaskNotificationPreference(taskId, main.key, 'updates');
    const now = Date.now();
    getSqliteDatabase().prepare('UPDATE task_runs SET status = ?, queued_at = ?, scheduled_at = ? WHERE run_id = ?')
      .run(status, now - 6 * 60_000, status === 'queued' ? now + minutes * 60_000 : null, runId);
    if (deadline !== null) getSqliteDatabase().prepare('UPDATE tasks SET due_at = ? WHERE task_id = ?')
      .run(now + deadline * 60_000, taskId);
    expect(enqueueTaskDelayNotices(now)).toBe(expected ? 1 : 0);
    const notice = new TaskCollaborationRepository().latest(taskId);
    if (expected) expect(notice?.body).toContain(expected);
    else expect(notice).toBeUndefined();
  });

  it('uses visible prior updates and skips worker questions the user already answered', async () => {
    const { main, taskId, runId } = task();
    markPersonal(main.key);
    const board = new TaskCollaborationRepository();
    const progress = board.append({ taskId, taskRunId: runId, authorKind: 'worker_agent', authorId: 'worker',
      kind: 'progress', body: 'Prepared a sketch', idempotencyKey: 'sketch-progress' });
    insertSessionInput({ id: 'sketch-input', conversationId: main.key, clientMessageId: `task-main-update:${progress.id}`,
      requestedDelivery: 'next', effectiveDelivery: 'next', status: 'queued', content: 'Private task trigger',
      origin: { type: 'system', source: 'task_update' } });
    claimNextSessionInput(main.key, 'sketch-update');
    appendTranscriptEntry(main.key, { role: 'assistant', turnId: 'sketch-update',
      content: [{ type: 'text', text: 'The sketch is ready.' }], timestamp: Date.now() } as never);
    finishSessionInputRun(main.key, 'sketch-update', 'completed');
    board.markMainUpdateDelivered(progress.id);
    const question = board.append({ taskId, taskRunId: runId, authorKind: 'worker_agent', authorId: 'worker',
      kind: 'question', body: 'Which version?', idempotencyKey: 'sketch-question' });
    board.append({ taskId, authorKind: 'main_agent', authorId: assistantAgentId('local-owner'),
      kind: 'answer', body: 'Version two', causationId: question.id, idempotencyKey: 'sketch-answer' });

    const tool = createDelegateTaskTool({ getCurrentConversationId: () => main.key,
      getCurrentAgentId: () => assistantAgentId('local-owner') });
    const status = await tool.execute('compact-status', { command: 'get', taskId, section: 'status' });
    expect(JSON.parse(status.content[0].text).summary.lastDeliveredUpdate)
      .toEqual({ entryId: progress.id, text: 'The sketch is ready.' });
    const submitAndConfirm = vi.fn();
    await new TaskMainUpdateDelivery().drain({ isAvailable: () => true, decide: vi.fn(), submitAndConfirm });
    expect(submitAndConfirm).not.toHaveBeenCalled();
    expect(board.pendingMainUpdates().some(item => item.entry.id === question.id)).toBe(false);
  });

  it('confirms file delivery only after cards reach the originating current transcript', async () => {
    const { main, coordinator, runId, taskId } = task(); markPersonal(main.key);
    const results = new TaskResultDeliveryRepository();
    coordinator.captureOutcome(await image(runId));
    const initial = { status: 'not_delivered', availableFileCount: 0 };
    expect(results.fileDeliveryState(taskId, main.key)).toEqual(initial);
    expect(new AssistantPromptContext().build(undefined, main.key)).toContain('"fileDelivery":{"status":"not_delivered"');
    const tool = createDelegateTaskTool({ getCurrentConversationId: () => main.key, getCurrentAgentId: () => assistantAgentId('local-owner') });
    const read = await tool.execute('delivery-status', { command: 'get', taskId, section: 'receipts' });
    expect(JSON.parse(read.content[0].text).fileDelivery).toEqual(initial);

    const board = new TaskCollaborationRepository();
    board.append({ taskId, taskRunId: runId, authorKind: 'worker_agent', authorId: 'worker', kind: 'progress',
      body: 'The image is published and attached to the chat.', idempotencyKey: 'published-progress' });
    const status = await tool.execute('compact-status', { command: 'get', taskId, section: 'status' });
    expect(JSON.parse(status.content[0].text)).toMatchObject({ summary: {
      operationalState: 'running', fileDelivery: initial, workerProgress: { text: 'The image is published and attached to the chat.' },
    } });
    const submitAndConfirm = vi.fn(async (_message: { conversationId: string; clientMessageId: string; content: string }) => true);
    await new TaskMainUpdateDelivery().drain({ isAvailable: () => true,
      decide: async () => ({ notify: true, userPreference: 'updates', reason: 'User requested progress' }), submitAndConfirm });
    expect(submitAndConfirm.mock.calls[0]![0].content).toContain('"fileDelivery":{"status":"not_delivered","availableFileCount":0}');
    expect(submitAndConfirm.mock.calls[0]![0].content).toContain('Worker publication and visual inspection do not confirm file delivery');

    coordinator.finalize({ status: 'succeeded', summary: 'Ready' });
    expect(results.fileDeliveryState(taskId, main.key)).toMatchObject({ status: 'pending', availableFileCount: 0 });
    await new TaskResultDeliveryService().drain(vi.fn());
    expect(results.fileDeliveryState(taskId, main.key)).toMatchObject({ status: 'delivered', availableFileCount: 1 });
    expect(results.fileDeliveryState(taskId, main.key, true).artifact).toMatchObject({ kind: 'image', availability: 'available' });
    expect(results.fileDeliveryState(taskId, createConversation({ agentId: 'other' }).key)).toEqual(initial);
    resetSessionRecord(main.key, stateDir);
    expect(results.fileDeliveryState(taskId, main.key)).toMatchObject(initial);
    expect(results.fileDeliveryState(taskId, main.key, true).artifact).toBeUndefined();
  });

  it('atomically reopens the same Task, preserves the prior run and delivery, and retries one revision idempotently', async () => {
    const { main, worker, coordinator, runId, taskId } = task(); markPersonal(main.key);
    coordinator.captureOutcome(await image(runId));
    coordinator.finalize({ status: 'succeeded', summary: 'Ready', assistantText: 'Original full result.' });
    await new TaskResultDeliveryService().drain(vi.fn());
    const db = getSqliteDatabase();
    const before = db.prepare('SELECT delivery_id,payload_json FROM task_result_deliveries').get() as { delivery_id: string; payload_json: string };
    const delivery = JSON.parse(before.payload_json);
    expect(resultReader.listTaskResults(main.key).items[0].baselineVersion).toBe(resultReferenceVersion(delivery));
    expect(new TaskReadModelProjector().get(taskId)?.allowedCommands).toContain('revise');
    const tool = createDelegateTaskTool({ getCurrentConversationId: () => main.key, getCurrentAgentId: () => assistantAgentId('local-owner') });
    const input = { taskId, conversationId: main.key, baselineResultId: delivery.deliveryId,
      baselineVersion: resultReferenceVersion(delivery), expectedVersion: new TaskRepository().require(taskId).version,
      instruction: 'Change the sunset to blue. Retain the rest.', idempotencyKey: 'blue-revision' };
    const service = new TaskApplicationService();
    expect(service.reviseCompleted({ ...input, baselineVersion: '1', idempotencyKey: 'conflict-1' })).toMatchObject({
      ok: false, reason: 'conflict', model: expect.objectContaining({
        revisionBaseline: expect.objectContaining({ resultId: delivery.deliveryId, baselineVersion: resultReferenceVersion(delivery) }),
      }),
    });
    expect(service.reviseCompleted({ ...input, supersedesEntryIds: [delivery.deliveryId] })).toMatchObject({ ok: false, reason: 'invalid_reference' });
    expect(service.reviseCompleted({ ...input, baselineVersion: 'wrong' })).toMatchObject({ ok: false, reason: 'conflict' });
    expect(db.prepare('SELECT count(*) AS n FROM task_work_revisions').get()).toMatchObject({ n: 0 });
    expect(service.reviseCompleted(input)).toMatchObject({ ok: true });
    expect(service.reviseCompleted(input)).toMatchObject({ ok: true });
    expect(() => service.reviseCompleted({ ...input, instruction: 'Different' })).toThrow(/idempotency/);
    expect(db.prepare('SELECT count(*) AS n FROM task_work_revisions').get()).toMatchObject({ n: 1 });
    expect(db.prepare('SELECT count(*) AS n FROM tasks').get()).toMatchObject({ n: 1 });
    expect(db.prepare('SELECT status FROM task_runs WHERE run_id = ?').get(runId)).toMatchObject({ status: 'succeeded' });
    expect(db.prepare('SELECT payload_json FROM task_result_deliveries').get()).toMatchObject({ payload_json: before.payload_json });
    expect(db.prepare('SELECT status FROM task_allocations').get()).toMatchObject({ status: 'pending' });
    const revisionInstruction = (db.prepare('SELECT instruction_entry_id FROM task_work_revisions').get() as { instruction_entry_id: string }).instruction_entry_id;
    expect(db.prepare('SELECT status FROM task_collaboration_deliveries WHERE entry_id = ?').get(revisionInstruction)).toMatchObject({ status: 'pending' });
    expect(new TaskConversationRepository().getActiveSession(taskId)).toBeUndefined();
    expect(new TaskConversationRepository().getState(taskId)?.activeConversationId).toBeUndefined();
    const next = service.execute({ taskId, expectedVersion: new TaskRepository().require(taskId).version,
      idempotencyKey: 'new-root', actor: { kind: 'system', id: 'task-allocator' }, command: { type: 'start', executor: { kind: 'agent', agentId: 'worker' } } });
    if (!next.ok || !next.runId) throw new Error('Expected a new root Run');
    expect(next.runId).not.toBe(runId);
    expect(new TaskConversationRepository().activateExecutionSession({ taskId, conversationId: worker.key, agentId: 'worker', runId: next.runId }).assignmentEpoch).toBeGreaterThan(delivery.assignmentEpoch);
    await expect(tool.execute('bad-command', { command: 'start', taskId } as never)).rejects.toThrow(/Unsupported delegate_task command/);
    await resolveTaskHandoffReferences(taskId);
    const workspace = join(stateDir, 'executor'); mkdirSync(workspace);
    const copy = await materializeTaskHandoffFile(taskId, 1, workspace, ConfigSchema.parse({}));
    expect(readFileSync(copy.readOnlyPath, 'utf8')).toBe('published-image');
    expect(copy.sha256).toBe(createHash('sha256').update('published-image').digest('hex'));
    expect((await materializeTaskHandoffFile(taskId, 1, workspace, ConfigSchema.parse({}))).readOnlyPath).toBe(copy.readOnlyPath);
    await expect(materializeTaskHandoffFile(taskId, 0, workspace, ConfigSchema.parse({}))).rejects.toThrow(/body is text/);
    const media = await resolveMediaReference(delivery.outcome.deliverables[0].uri);
    writeFileSync(media.path, 'mutated-file');
    await expect(materializeTaskHandoffFile(taskId, 1, join(stateDir, 'executor'), ConfigSchema.parse({}))).rejects.toThrow(/immutable revision/);
  });

  it('preserves four immutable results through three completed revisions on one Task', async () => {
    const { main, worker, coordinator, taskId, runId } = task(['Image available']); markPersonal(main.key);
    coordinator.captureOutcome(await image(runId));
    coordinator.finalize({ status: 'succeeded', summary: 'Ready', assistantText: 'Original result' });
    const deliveryService = new TaskResultDeliveryService();
    await deliveryService.drain(vi.fn());
    const db = getSqliteDatabase();
    const versions: Array<{ deliveryId: string; serialized: string }> = [];
    for (let index = 1; index <= 3; index++) {
      const row = db.prepare('SELECT delivery_id,payload_json FROM task_result_deliveries ORDER BY created_at DESC, rowid DESC LIMIT 1').get()!;
      const delivery = JSON.parse(String(row.payload_json));
      versions.push({ deliveryId: delivery.deliveryId, serialized: String(row.payload_json) });
      expect(delivery.resultRevision).toBe(index);
      const service = new TaskApplicationService();
      const applied = service.reviseCompleted({ taskId, conversationId: main.key,
        baselineResultId: delivery.deliveryId, baselineVersion: resultReferenceVersion(delivery),
        expectedVersion: new TaskRepository().require(taskId).version,
        instruction: `Revision ${index}: retain the previous image and update its explanation.`, idempotencyKey: `three-revisions-${index}` });
      expect(applied.ok).toBe(true);
      const next = service.execute({ taskId, expectedVersion: new TaskRepository().require(taskId).version,
        idempotencyKey: `three-roots-${index}`, actor: { kind: 'system', id: 'task-allocator' },
        command: { type: 'start', executor: { kind: 'agent', agentId: 'worker' } } });
      if (!next.ok || !next.runId) throw new Error('Expected revision root');
      new TaskConversationRepository().activateExecutionSession({ taskId, conversationId: worker.key, agentId: 'worker', runId: next.runId });
      const run = TaskRunCoordinator.start({ runId: next.runId, fallbackObjective: `Revision ${index}`,
        context: { runId: next.runId, conversationId: worker.key, agentId: 'worker', taskId, channel: 'webchat', origin: 'task', triggerKind: 'user' } })!;
      run.captureOutcome(await image(next.runId));
      run.finalize({ status: 'succeeded', summary: 'Ready', assistantText: `Revised explanation ${index}` });
      await deliveryService.drain(vi.fn());
      for (const saved of versions) {
        expect(db.prepare('SELECT payload_json FROM task_result_deliveries WHERE delivery_id = ?').get(saved.deliveryId)?.payload_json).toBe(saved.serialized);
      }
    }
    const latest = JSON.parse(String(db.prepare('SELECT payload_json FROM task_result_deliveries ORDER BY created_at DESC, rowid DESC LIMIT 1').get()!.payload_json));
    expect(latest.resultRevision).toBe(4);
    expect(latest.previousResultId).toBe(versions[2].deliveryId);
    expect(db.prepare('SELECT count(*) AS n FROM tasks').get()).toMatchObject({ n: 1 });
    expect(db.prepare('SELECT count(*) AS n FROM task_work_revisions').get()).toMatchObject({ n: 3 });
    expect(db.prepare('SELECT count(*) AS n FROM task_runs WHERE parent_run_id IS NULL').get()).toMatchObject({ n: 4 });
  });

  it('delivers only explicitly selected final artifacts, excluding failed intermediate publications', async () => {
    const { main, coordinator, runId } = task(['Final image available']); markPersonal(main.key);
    const intermediate = await image(runId, '-intermediate');
    intermediate.deliverables[0].title = 'obsolete.png'; intermediate.deliverables[0].availability = 'failed';
    coordinator.captureOutcome(intermediate);
    const final = await image(runId, '-final'); final.deliverables[0].title = 'final.png';
    coordinator.captureOutcome(final);
    const contractVersion = Number((getSqliteDatabase().prepare('SELECT latest_contract_version AS v FROM tasks').get() as { v: number }).v);
    coordinator.captureOutcome({ ...final, outcomeId: 'selected-review', deliverables: [], research: {
      version: 1, contractVersion, instructionSequence: 0,
      finalArtifactIds: [final.deliverables[0].artifactId], inspectedArtifactIds: [final.deliverables[0].artifactId],
      sources: [{ id: 's', toolCallId: 'actual', toolName: 'publish_artifacts', excerpt: 'File available', snapshotHash: 'a'.repeat(64), observedAt: Date.now() }],
      claims: [{ id: 'c', kind: 'fact', statement: 'File available', sourceIds: ['s'], support: 'supported' }], checks: [{ criterionIndex: 0, criterion: 'Final image available', status: 'passed', claimIds: ['c'], note: 'Selected final image is published.' }], instructionChecks: [], review: 'model_reviewed' } });
    coordinator.captureOutcome({ ...final, outcomeId: 'late-generic-turn', status: 'partial', deliverables: [...intermediate.deliverables, ...final.deliverables] });
    coordinator.finalize({ status: 'succeeded', summary: 'Ready', assistantText: 'Final only.' });
    await new TaskResultDeliveryService().drain(vi.fn());
    const row = getSqliteDatabase().prepare('SELECT payload_json FROM task_result_deliveries').get() as { payload_json: string };
    const delivery = JSON.parse(row.payload_json);
    expect(delivery.outcome.deliverables.map((item: { title: string }) => item.title)).toEqual(['final.png']);
    expect(delivery.outcome.deliverables[0].sha256).toMatch(/^[a-f0-9]{64}$/);
    expect(delivery.text).toBe('Final only.');
    expect(delivery.outcome.status).toBe('succeeded');
  });

  it.each(['personal', 'busy personal', 'standard'])('repairs and delivers the exact checked chat text (%s)', async mode => {
    const criterion = '对话回复为中文，全文不超过 12 字';
    const { main, worker, coordinator, runId, taskId } = task([criterion], 'verified_auto', ['对话中的中文要点汇总']);
    if (mode !== 'standard') markPersonal(main.key);
    appendTranscriptEntry(worker.key, { role: 'toolResult', toolCallId: 'read', toolName: 'web_fetch',
      content: [{ type: 'text', text: 'Official price is one yuan.' }], timestamp: Date.now(), isError: false });
    const submission = { finalArtifactIds: [],
      sources: [{ id: 'official', toolCallId: 'read', excerpt: 'Official price is one yuan.' }],
      claims: [{ id: 'price', statement: 'Price is one yuan.', kind: 'fact', sourceIds: ['official'] }] };
    const review = vi.fn<ResearchReviewer>(async () => ({
      claims: [{ id: 'price', support: 'supported', note: 'Supported by the source.' }],
      checks: [{ criterionIndex: 0, status: 'passed', claimIds: ['price'], note: 'Reviewed.' }],
    }));
    const missing = await submitTaskResearchResult(worker.key, 'missing', submission, undefined, review);
    expect(missing.checks[0]).toMatchObject({ status: 'unverified' });
    const runs = new TaskRunRepository();
    const resume = () => {
      const waiting = runs.require(runId);
      expect(waiting.status).toBe('waiting');
      expect(waiting.policySnapshot.continuation.message).toContain('finalText');
      expect(new TaskResultDeliveryRepository().hasForRun(runId)).toBe(false);
      runs.setStatus({ runId, expectedVersion: waiting.version, from: ['waiting'], to: 'running' });
      return TaskRunCoordinator.start({ runId, fallbackObjective: 'Return price',
        context: { runId, taskId, conversationId: worker.key, agentId: 'worker', channel: 'webchat',
          origin: 'task', triggerKind: 'user' } })!;
    };
    appendTranscriptEntry(worker.key, { role: 'toolResult', toolCallId: 'batch', toolName: 'data_batch',
      content: [{ type: 'text', text: 'Read validation failed' }], timestamp: Date.now(), isError: true });
    coordinator.finalize({ status: 'succeeded', summary: 'Draft ready', assistantText: 'Draft ready.' });
    const firstRepair = resume();
    const oversized = await submitTaskResearchResult(worker.key, 'long', { ...submission, finalText: '价'.repeat(13) }, undefined, review);
    expect(oversized.checks[0]).toMatchObject({ status: 'failed', note: expect.stringContaining('13') });
    firstRepair.finalize({ status: 'succeeded', summary: 'Draft ready', assistantText: 'Draft ready.' });
    const resumed = resume();
    const finalText = '官方售价为一元。';
    await submitTaskResearchResult(worker.key, 'fixed', { ...submission, finalText }, undefined, review);
    expect(review.mock.lastCall?.[0].result.finalText).toBe(finalText);
    resumed.finalize({ status: 'succeeded', summary: 'Ready', assistantText: 'NO_REPLY' });
    expect(runs.getReceipt(runId)).toMatchObject({ completionVerdict: 'achieved', remainingWork: [], summary: finalText });
    expect(new TaskRepository().require(taskId)).toMatchObject({ phase: 'closed', resolution: 'done' });
    const deliver = new TaskResultDeliveryService();
    const compose = vi.fn(async () => 'This would change the answer.');
    const composer = new AssistantReplyComposer(compose);
    await deliver.drain(vi.fn());
    if (mode === 'busy personal') getSqliteDatabase().prepare('UPDATE task_result_deliveries SET created_at = ?').run(Date.now() - 6000);
    await composer.drain(vi.fn(), () => mode !== 'busy personal');
    await deliver.drain(vi.fn());
    await composer.drain(vi.fn(), () => mode !== 'busy personal');
    expect(compose).not.toHaveBeenCalled();
    expect(loadTranscriptRowsForSession(main.key)).toMatchObject([{ content: finalText }]);
  });

  it('retries exhausted delivery without another TaskRun, artifact generation or duplicate message', async () => {
    const { main, coordinator, runId } = task(); markPersonal(main.key);
    coordinator.captureOutcome(await image(runId));
    coordinator.finalize({ status: 'succeeded', summary: 'Ready', assistantText: 'Retained delivery.' });
    const db = getSqliteDatabase();
    const row = db.prepare('SELECT delivery_id FROM task_result_deliveries').get() as { delivery_id: string };
    const repository = new TaskResultDeliveryRepository();
    for (let i = 0; i < 8; i++) repository.retry(row.delivery_id, 'offline');
    expect(db.prepare('SELECT status FROM task_result_deliveries').get()).toMatchObject({ status: 'failed' });
    expect(resultReader.listTaskResults(main.key).items[0].deliveryState).toBe('failed');
    expect(resultReader.retryTaskResultDelivery(main.key, row.delivery_id)).toMatchObject({ retryQueued: true, executionRestarted: false });
    await new TaskResultDeliveryService().drain(vi.fn());
    await new AssistantReplyComposer(async () => 'Delivered retained result.').drain(vi.fn());
    const count = loadTranscriptRowsForSession(main.key).length;
    db.prepare('UPDATE task_result_deliveries SET notified_at = -1, reply_notified_at = -1, reply_attempts = 8').run();
    expect(resultReader.retryTaskResultDelivery(main.key, row.delivery_id)).toMatchObject({ retryQueued: true });
    await new TaskResultDeliveryService().drain(vi.fn());
    await new AssistantReplyComposer(vi.fn()).drain(vi.fn());
    expect(loadTranscriptRowsForSession(main.key)).toHaveLength(count);
    expect(db.prepare('SELECT count(*) AS n FROM task_runs').get()).toMatchObject({ n: 1 });
    expect(resultReader.retryTaskResultDelivery(main.key, row.delivery_id)).toMatchObject({ retryQueued: false });
  });

  it('delivers deterministic retained text after five seconds while foreground is unavailable, exactly once', async () => {
    const { main, coordinator, runId } = task(); markPersonal(main.key);
    const outcome = await image(runId); outcome.deliverables = []; outcome.status = 'partial';
    coordinator.captureOutcome(outcome);
    coordinator.finalize({ status: 'succeeded', summary: 'Ready', assistantText: 'Full text with limitations: isolated example only.' });
    await new TaskResultDeliveryService().drain(vi.fn());
    getSqliteDatabase().prepare('UPDATE task_result_deliveries SET created_at = ?').run(Date.now() - 6000);
    const compose = vi.fn(async () => 'Should not run'); const notify = vi.fn();
    const composer = new AssistantReplyComposer(compose);
    await composer.drain(notify, () => false); await composer.drain(notify, () => false);
    expect(compose).not.toHaveBeenCalled(); expect(notify).toHaveBeenCalledOnce();
    expect(loadTranscriptRowsForSession(main.key)).toHaveLength(1);
    expect(JSON.stringify(loadTranscriptRowsForSession(main.key))).toContain('Only part of the request was completed.');
    expect(JSON.stringify(loadTranscriptRowsForSession(main.key))).not.toContain('部分完成 / Partial result');
    expect(JSON.stringify(loadTranscriptRowsForSession(main.key))).toContain('isolated example only');
    const payload = getSqliteDatabase().prepare('SELECT payload_json FROM task_result_deliveries').get() as { payload_json: string };
    expect(JSON.parse(payload.payload_json).text).toContain('Full text with limitations');
  });
  it('persists simultaneous completions within the fallback budget under continuous foreground work', async () => {
    const tasks = [task(), task(), task()];
    markPersonal(tasks[0].main.key);
    for (const item of tasks.slice(1)) getSqliteDatabase().prepare('UPDATE sessions SET agent_id=?, custom_data_json=? WHERE conversation_id=?')
      .run(assistantAgentId('local-owner'), JSON.stringify({ assistant: true }), item.main.key);
    for (const item of tasks) {
      const outcome = await image(item.runId); outcome.deliverables = [];
      item.coordinator.captureOutcome(outcome);
      item.coordinator.finalize({ status: 'succeeded', summary: 'Ready', assistantText: `Retained result ${item.taskId}` });
    }
    await new TaskResultDeliveryService().drain(vi.fn());
    const notify = vi.fn(); const compose = vi.fn(async () => { throw new Error('429 rate limited'); });
    const composer = new AssistantReplyComposer(compose);
    try {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(Date.now() + 5100);
      await Promise.all(Array.from({ length: 4 }, () => composer.drain(notify, () => false)));
      expect(compose).not.toHaveBeenCalled();
      expect(notify).toHaveBeenCalledTimes(3);
      for (const item of tasks) {
        const rows = loadTranscriptRowsForSession(item.main.key);
        expect(rows).toHaveLength(1);
        expect(JSON.stringify(rows)).toContain(`Retained result ${item.taskId}`);
        const sample = assistantPerformanceSnapshot().find(row => row.phase === 'busy_fallback' && row.taskId === item.taskId);
        expect(sample?.durationMs).toBeGreaterThanOrEqual(5100);
        expect(sample?.durationMs).toBeLessThanOrEqual(6000);
      }
    } finally { vi.useRealTimers(); }
  });

  it('lets durable fallback cancel a slow Composer and prevents its late draft from duplicating the final message', async () => {
    const { main, coordinator, runId } = task(); markPersonal(main.key);
    const outcome = await image(runId); outcome.deliverables = [];
    coordinator.captureOutcome(outcome);
    coordinator.finalize({ status: 'succeeded', summary: 'Ready', assistantText: 'Original retained result.' });
    await new TaskResultDeliveryService().drain(vi.fn());
    let release!: (text: string) => void;
    let started!: () => void;
    let observedSignal: AbortSignal | undefined;
    const began = new Promise<void>(resolve => { started = resolve; });
    const compose = async (_packet: AssistantReplyPacket, signal: AbortSignal) => {
      observedSignal = signal; started(); return new Promise<string>(resolve => { release = resolve; });
    };
    const notify = vi.fn();
    const slow = new AssistantReplyComposer(compose).drain(notify);
    await began;
    getSqliteDatabase().prepare('UPDATE task_result_deliveries SET created_at = ?').run(Date.now() - 6000);
    await new AssistantReplyComposer(vi.fn()).drain(notify, () => false);
    await slow;
    expect(observedSignal?.aborted).toBe(true);
    release('Late model draft'); await Promise.resolve();
    expect(loadTranscriptRowsForSession(main.key)).toHaveLength(1);
    expect(JSON.stringify(loadTranscriptRowsForSession(main.key))).not.toContain('Late model draft');
    expect(notify).toHaveBeenCalledOnce();
  });

  it('composes personal text once, retains report sources internally, and recovers push failure without regenerating', async () => {
    const { main, coordinator, runId } = task();
    markPersonal(main.key);
    const profileDir = join(stateDir, 'agents', assistantAgentId('local-owner'), 'profile');
    mkdirSync(profileDir, { recursive: true });
    const soul = 'Use gentle, dry wit and a patient voice. CUSTOM_PERSONAL_SOUL';
    writeFileSync(join(profileDir, 'SOUL.md'), soul);
    const otherProfileDir = join(stateDir, 'agents', 'main', 'profile');
    mkdirSync(otherProfileDir, { recursive: true });
    writeFileSync(join(otherProfileDir, 'SOUL.md'), 'OTHER_AGENT_SOUL');
    const outcome = await image(runId);
    outcome.deliverables = [];
    coordinator.captureOutcome(outcome);
    coordinator.finalize({ status: 'succeeded', summary: 'Report ready', assistantText: 'Finding: sunset. https://example.test/source' });
    await new TaskResultDeliveryService().drain(vi.fn());
    expect(loadTranscriptRowsForSession(main.key)).toHaveLength(0);
    const compose = vi.fn(async (packet: AssistantReplyPacket) => {
      const prompt = buildAssistantReplyPrompt(packet);
      expect(prompt).toContain('Ada');
      expect(prompt).toContain('Tone: friendly and natural.');
      expect(prompt).toContain('Draw sunset');
      expect(prompt).toContain(PERSONAL_PERSONA_GUIDANCE);
      expect(prompt).not.toContain('lead with the answer or the most relevant judgment');
      expect(prompt).toContain('CUSTOM_PERSONAL_SOUL');
      expect(prompt).not.toContain('OTHER_AGENT_SOUL');
      expect(prompt).not.toContain('UNTRUSTED_LONG_WORKER_INSTRUCTIONS');
      return parseAssistantReplyDraft('The sunset finding is ready.', packet);
    });
    await new AssistantReplyComposer(compose).drain(async () => { throw new Error('Disconnected'); });
    expect(loadTranscriptRowsForSession(main.key)).toHaveLength(1);
    expect(readFileSync(join(profileDir, 'SOUL.md'), 'utf-8')).toBe(soul);
    closeXopcDatabase(); resetXopcDatabaseSingletonForTest();
    openXopcDatabase({ path: join(stateDir, 'xopc.db') });
    getSqliteDatabase().prepare('UPDATE task_result_deliveries SET reply_next_attempt_at = 0').run();
    const notify = vi.fn();
    await new AssistantReplyComposer(compose).drain(notify);
    await new AssistantReplyComposer(compose).drain(notify);
    expect(compose).toHaveBeenCalledTimes(1);
    expect(notify).toHaveBeenCalledTimes(1);
    const detail = await new SessionStore(stateDir).getMessagePage(main.key, { includeContextRows: true });
    expect(detail?.session.messages).toHaveLength(1);
    expect(JSON.stringify(detail)).toContain('The sunset finding is ready.');
    expect(JSON.stringify(detail)).not.toContain('https://example.test/source');
    const stored = getSqliteDatabase().prepare('SELECT reply_payload_json FROM task_result_deliveries').get() as { reply_payload_json: string };
    expect(JSON.parse(stored.reply_payload_json).report).toContain('https://example.test/source');
  });

  it('waits for foreground work and voice availability while artifacts still arrive', async () => {
    const { main, coordinator, runId } = task();
    markPersonal(main.key);
    coordinator.captureOutcome(await image(runId));
    coordinator.finalize({ status: 'succeeded', summary: 'Ready', assistantText: 'Report' });
    insertSessionInput({ id: 'foreground', conversationId: main.key, clientMessageId: 'foreground',
      requestedDelivery: 'next', effectiveDelivery: 'next', status: 'queued', content: 'New question',
      origin: { type: 'endpoint', endpointId: 'test' } });
    claimNextSessionInput(main.key, 'foreground-run');
    await new TaskResultDeliveryService().drain(vi.fn());
    const compose = vi.fn(async () => 'Ready');
    await new AssistantReplyComposer(compose).drain(vi.fn());
    expect(compose).not.toHaveBeenCalled();
    expect(loadTranscriptRowsForSession(main.key)).toHaveLength(1);
    finishSessionInputRun(main.key, 'foreground-run', 'completed');
    await new AssistantReplyComposer(compose).drain(vi.fn(), () => false);
    expect(compose).not.toHaveBeenCalled();
    await new AssistantReplyComposer(compose).drain(vi.fn(), () => true);
    expect(compose).toHaveBeenCalledTimes(1);
    expect(loadTranscriptRowsForSession(main.key)).toHaveLength(2);
  });

  it('holds the notification lease until asynchronous voice delivery completes', async () => {
    const { main, coordinator, runId } = task();
    markPersonal(main.key);
    coordinator.captureOutcome(await image(runId));
    coordinator.finalize({ status: 'succeeded', summary: 'Ready', assistantText: 'Report' });
    await new TaskResultDeliveryService().drain(vi.fn());
    let complete!: () => void;
    const notify = vi.fn(() => new Promise<void>(resolve => { complete = resolve; }));
    const composer = new AssistantReplyComposer(async () => 'Ready');
    vi.useFakeTimers();
    const delivery = composer.drain(notify);
    try {
      await vi.advanceTimersByTimeAsync(0);
      expect(notify).toHaveBeenCalledOnce();
      expect(getSqliteDatabase().prepare('SELECT reply_notified_at FROM task_result_deliveries').get()?.reply_notified_at).toBeNull();
      await vi.advanceTimersByTimeAsync(25_000);
      await composer.drain(notify);
      expect(notify).toHaveBeenCalledOnce();
      complete();
      await delivery;
      expect(getSqliteDatabase().prepare('SELECT reply_notified_at FROM task_result_deliveries').get()?.reply_notified_at).toBeTypeOf('number');
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      complete?.();
      await delivery;
      vi.useRealTimers();
    }
  });

  it('discards an old-context draft after new user input and composes again after the foreground turn', async () => {
    const { main, coordinator, runId } = task();
    markPersonal(main.key);
    const outcome = await image(runId);
    outcome.deliverables = [];
    coordinator.captureOutcome(outcome);
    coordinator.finalize({ status: 'succeeded', summary: 'Ready', assistantText: 'Detailed report' });
    await new TaskResultDeliveryService().drain(vi.fn());
    const compose = vi.fn(async (): Promise<string> => {
      if (compose.mock.calls.length === 1) {
        insertSessionInput({ id: 'new-input', conversationId: main.key, clientMessageId: 'new-input',
          requestedDelivery: 'next', effectiveDelivery: 'next', status: 'queued', content: 'Only the conclusion',
          origin: { type: 'endpoint', endpointId: 'test' } });
        return 'Stale detailed introduction';
      }
      return 'Latest concise conclusion';
    });
    const notify = vi.fn();
    await new AssistantReplyComposer(compose).drain(notify);
    expect(notify).not.toHaveBeenCalled();
    expect(loadTranscriptRowsForSession(main.key)).toHaveLength(0);
    await new AssistantReplyComposer(compose).drain(notify);
    expect(compose).toHaveBeenCalledTimes(1);
    claimNextSessionInput(main.key, 'new-run');
    finishSessionInputRun(main.key, 'new-run', 'completed');
    await new AssistantReplyComposer(compose).drain(notify);
    expect(compose).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(loadTranscriptRowsForSession(main.key))).toContain('Latest concise conclusion');
    expect(JSON.stringify(loadTranscriptRowsForSession(main.key))).not.toContain('Stale detailed introduction');
    expect(getSqliteDatabase().prepare('SELECT reply_attempts FROM task_result_deliveries').get()).toMatchObject({ reply_attempts: 0 });
  });

  it('invalidates a draft when confirmed voice input arrives before a durable turn is committed', async () => {
    const { main, coordinator, runId } = task();
    markPersonal(main.key);
    const outcome = await image(runId);
    outcome.deliverables = [];
    coordinator.captureOutcome(outcome);
    coordinator.finalize({ status: 'succeeded', summary: 'Ready', assistantText: 'Report' });
    await new TaskResultDeliveryService().drain(vi.fn());
    await new AssistantReplyComposer(async () => {
      bumpSessionInputRevision(getSqliteDatabase(), main.key);
      return 'Old voice context';
    }).drain(vi.fn());
    expect(loadTranscriptRowsForSession(main.key)).toHaveLength(0);
    await new AssistantReplyComposer(async () => 'Fresh voice context').drain(vi.fn());
    expect(JSON.stringify(loadTranscriptRowsForSession(main.key))).toContain('Fresh voice context');
  });

  it('delivers artifacts before composition and leases only one composer for the same reply', async () => {
    const { main, coordinator, runId } = task();
    markPersonal(main.key);
    coordinator.captureOutcome(await image(runId));
    coordinator.finalize({ status: 'succeeded', summary: 'Image ready', assistantText: 'Worker report.' });
    await new TaskResultDeliveryService().drain(vi.fn());
    expect(loadTranscriptRowsForSession(main.key)).toHaveLength(1);
    expect(JSON.stringify(loadTranscriptRowsForSession(main.key))).not.toContain('Worker report.');
    let finish!: (value: string) => void;
    const compose = vi.fn(() => new Promise<string>(resolve => { finish = resolve; }));
    const first = new AssistantReplyComposer(compose).drain(vi.fn());
    await new AssistantReplyComposer(compose).drain(vi.fn());
    expect(compose).toHaveBeenCalledTimes(1);
    finish('Here is the sunset image you asked for.');
    await first;
    const detail = await new SessionStore(stateDir).getMessagePage(main.key, { includeContextRows: true });
    expect(detail?.session.messages).toHaveLength(2);
    expect((detail?.session.messages[1] as unknown as ClientHistoryMessage).metadata?.turnOutcome?.deliverables).toEqual([]);
  });

  it('keeps artifact and reply retries independent in one outbox row', async () => {
    const { main, coordinator, runId } = task();
    markPersonal(main.key);
    coordinator.captureOutcome(await image(runId));
    coordinator.finalize({ status: 'succeeded', summary: 'Ready', assistantText: 'Recorded report' });
    await new TaskResultDeliveryService().drain(() => { throw new Error('Artifact push disconnected'); });
    const compose = vi.fn(async () => 'Here is your image.');
    await new AssistantReplyComposer(compose).drain(vi.fn());
    const db = getSqliteDatabase();
    expect(db.prepare(`SELECT status, attempts, notified_at, reply_status, reply_attempts,
      reply_notified_at FROM task_result_deliveries`).all()).toEqual([
      { status: 'delivered', attempts: 1, notified_at: null, reply_status: 'delivered',
        reply_attempts: 0, reply_notified_at: expect.any(Number) },
    ]);
    db.prepare('UPDATE task_result_deliveries SET next_attempt_at = 0').run();
    await new TaskResultDeliveryService().drain(vi.fn());
    await new AssistantReplyComposer(compose).drain(vi.fn());
    expect(compose).toHaveBeenCalledTimes(1);
    expect(loadTranscriptRowsForSession(main.key)).toHaveLength(2);
  });

  it.each(['cancel', 'reassign', 'edit', 'delete'] as const)('discards a composed late reply after %s', async change => {
    const { main, coordinator, runId, taskId } = task();
    markPersonal(main.key);
    const outcome = await image(runId);
    outcome.deliverables = [];
    coordinator.captureOutcome(outcome);
    coordinator.finalize({ status: 'succeeded', summary: 'Report ready', assistantText: 'Original result' });
    await new TaskResultDeliveryService().drain(vi.fn());
    const compose = vi.fn(async () => {
      const db = getSqliteDatabase();
      if (change === 'cancel') db.prepare("UPDATE tasks SET phase = 'closed', resolution = 'cancelled' WHERE task_id = ?").run(taskId);
      if (change === 'reassign') db.prepare('UPDATE task_conversation_state SET assignment_epoch = assignment_epoch + 1 WHERE task_id = ?').run(taskId);
      if (change === 'edit') db.prepare('UPDATE tasks SET version = version + 1 WHERE task_id = ?').run(taskId);
      if (change === 'delete') db.prepare('DELETE FROM sessions WHERE conversation_id = ?').run(main.key);
      return 'Late result';
    });
    const notify = vi.fn();
    await new AssistantReplyComposer(compose).drain(notify);
    expect(notify).not.toHaveBeenCalled();
    expect(loadTranscriptRowsForSession(main.key)).toHaveLength(0);
  });

  it('recovers expired generation leases and uses a complete fallback when composition times out', async () => {
    const { main, coordinator, runId } = task();
    markPersonal(main.key);
    const outcome = await image(runId);
    outcome.deliverables = [];
    coordinator.captureOutcome(outcome);
    coordinator.finalize({ status: 'succeeded', summary: 'Report ready', assistantText: 'Full result with an important limitation.' });
    await new TaskResultDeliveryService().drain(vi.fn());
    getSqliteDatabase().prepare("UPDATE task_result_deliveries SET reply_status = 'generating', reply_lease_until = 0").run();
    const compose = vi.fn((_packet: AssistantReplyPacket, signal: AbortSignal) => new Promise<string>((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(new Error('Aborted')), { once: true });
    }));
    await new AssistantReplyComposer(compose, 10).drain(vi.fn());
    expect(compose).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(loadTranscriptRowsForSession(main.key))).toContain('Full result with an important limitation.');
  });

  it('preserves code exactly while composing its explanation', async () => {
    const { main, coordinator, runId } = task();
    markPersonal(main.key);
    const outcome = await image(runId);
    outcome.deliverables = [];
    coordinator.captureOutcome(outcome);
    const code = '```ts\nconst unchanged = 42;\n```';
    coordinator.finalize({ status: 'succeeded', summary: 'Code ready', assistantText: code });
    await new TaskResultDeliveryService().drain(vi.fn());
    await new AssistantReplyComposer(async packet => {
      expect(packet.preservedText).toBe(code);
      return 'The code is ready.';
    }).drain(vi.fn());
    const page = await new SessionStore(stateDir).getMessagePage(main.key, { includeContextRows: true });
    expect(page?.session.messages[0]?.content).toBe(`The code is ready.\n\n${code}`);
  });

  it('uses a short reported conclusion with its uncertainty when artifact composition fails', async () => {
    const { main, coordinator, runId } = task();
    markPersonal(main.key);
    const outcome = await image(runId);
    outcome.status = 'partial';
    coordinator.captureOutcome(outcome);
    coordinator.finalize({ status: 'succeeded', summary: '报价待核实',
      assistantText: '结论：方案 A 可能更省，报价尚未核实。\n\n# Details\n' + 'Detailed analysis.\n'.repeat(2000) });
    await new TaskResultDeliveryService().drain(vi.fn());
    await new AssistantReplyComposer(async () => { throw new Error('Fixed format failure'); }).drain(vi.fn());
    const text = (await new SessionStore(stateDir).getMessagePage(main.key, { includeContextRows: true }))!.session.messages.at(-1)!.content;
    expect(text).toContain('Only part of the request');
    expect(text).toContain('可能更省，报价尚未核实');
    expect(text).not.toContain('full result and limitations');
    expect(text).not.toContain('Detailed analysis');
    expect(text.length).toBeLessThan(120);
  });

  it('uses the original user request to preserve exact prose even when the Task objective omits that requirement', async () => {
    const { main, coordinator, runId, taskId } = task();
    markPersonal(main.key);
    insertSessionInput({ id: 'original-request', conversationId: main.key, clientMessageId: 'original-request',
      requestedDelivery: 'next', effectiveDelivery: 'next', status: 'completed', content: '请原样输出正文',
      origin: { type: 'endpoint', endpointId: 'test' } });
    getSqliteDatabase().prepare('UPDATE task_origin_links SET request_input_id = ? WHERE task_id = ?').run('original-request', taskId);
    const outcome = await image(runId);
    outcome.deliverables = [];
    coordinator.captureOutcome(outcome);
    coordinator.finalize({ status: 'succeeded', summary: 'Ready', assistantText: 'Exact original prose.' });
    await new TaskResultDeliveryService().drain(vi.fn());
    await new AssistantReplyComposer(async packet => {
      expect(packet.preservedText).toBe('Exact original prose.');
      expect(buildAssistantReplyPrompt(packet)).toContain('请原样输出正文');
      return '正文在下面。';
    }).drain(vi.fn());
    const page = await new SessionStore(stateDir).getMessagePage(main.key, { includeContextRows: true });
    expect(page?.session.messages[0]?.content).toBe('正文在下面。\n\nExact original prose.');
  });

  it('accepts omitted acknowledgement fields without appending report URLs', () => {
    const packet = { report: Array.from({ length: 12 }, (_, index) => `https://example.test/source-${index}`).join('\n') } as AssistantReplyPacket;
    expect(parseAssistantReplyDraft('Done', packet)).toBe('Done');
    expect(() => parseAssistantReplyDraft('https://invented.test', packet)).toThrow('invented');
    expect(() => parseAssistantReplyDraft(JSON.stringify({ text: 'Done', limitationIds: [] }), packet)).toThrow('plain text');
  });

  it('preserves selected source and deliverable links without adding unused sources', () => {
    const packet = { report: '[Paper](https://example.test/paper) https://example.test/unused',
      preservedText: '[Download](https://example.test/download)' } as AssistantReplyPacket;
    const text = 'Finding remains uncertain. [Paper](https://example.test/paper) [Download](https://example.test/download)';
    expect(parseAssistantReplyDraft(text, packet)).toBe(text);
  });

  it('rejects fabricated links and drafts that omit the result contract', () => {
    const packet = { report: 'https://example.test/source' } as AssistantReplyPacket;
    expect(() => parseAssistantReplyDraft('https://invented.test', packet)).toThrow('invented');
    expect(() => parseAssistantReplyDraft(JSON.stringify({ text: 'Done', sourceIds: [], limitationIds: ['status'] }), packet)).toThrow('plain text');
  });

  it('delivers deterministically with zero LLM calls by default and falls back cleanly on an invalid custom composer draft', async () => {
    const { main, coordinator, runId } = task();
    markPersonal(main.key);
    const outcome = await image(runId);
    outcome.deliverables = [];
    coordinator.captureOutcome(outcome);
    coordinator.finalize({ status: 'succeeded', summary: 'Report ready', assistantText: 'Grounded result.' });
    await new TaskResultDeliveryService().drain(vi.fn());
    const complete = vi.spyOn(modelCalls, 'completeWithResolvedCredentials');
    await new AssistantReplyComposer().drain(vi.fn());
    expect(complete).not.toHaveBeenCalled();
    expect(JSON.stringify(loadTranscriptRowsForSession(main.key))).toContain('Grounded result.');
  });

  it('falls back to the grounded result when an injected custom composer returns malformed JSON', async () => {
    const { main, coordinator, runId } = task();
    markPersonal(main.key);
    const outcome = await image(runId); outcome.deliverables = [];
    coordinator.captureOutcome(outcome);
    coordinator.finalize({ status: 'succeeded', summary: 'Report ready', assistantText: 'Grounded result.' });
    await new TaskResultDeliveryService().drain(vi.fn());
    await new AssistantReplyComposer(async () => '{"text":').drain(vi.fn());
    expect(loadTranscriptRowsForSession(main.key).at(-1)).toMatchObject({ content: 'Grounded result.' });
  });

  it('regenerates instead of publishing old-context prose when reset happens during composition', async () => {
    const { main, coordinator, runId } = task();
    markPersonal(main.key);
    const outcome = await image(runId);
    outcome.deliverables = [];
    coordinator.captureOutcome(outcome);
    coordinator.finalize({ status: 'succeeded', summary: 'Report ready', assistantText: 'Recorded result.' });
    await new TaskResultDeliveryService().drain(vi.fn());
    await new AssistantReplyComposer(async () => {
      resetSessionRecord(main.key, stateDir);
      return 'Old context';
    }).drain(vi.fn());
    expect(loadTranscriptRowsForSession(main.key)).toHaveLength(0);
    await new AssistantReplyComposer(async () => 'Fresh reply').drain(vi.fn());
    expect(JSON.stringify(loadTranscriptRowsForSession(main.key))).toContain('Fresh reply');
    expect(JSON.stringify(loadTranscriptRowsForSession(main.key))).not.toContain('Old context');
  });

  it('delivers image-only outcomes while main is busy, with no notification model', async () => {
    const { main, coordinator, runId } = task();
    const outcome = await image(runId);
    coordinator.captureOutcome(outcome);
    coordinator.finalize({ status: 'succeeded', summary: 'Image ready' });
    const notify = vi.fn();
    expect(await new TaskResultDeliveryService().drain(notify)).toBe(1);
    expect(notify).toHaveBeenCalledWith(main.key, expect.any(String));
    const detail = await new SessionStore(stateDir).getMessagePage(main.key, { includeContextRows: true });
    expect(detail?.session.messages).toHaveLength(1);
    expect(detail?.session.messages[0]).toMatchObject({ role: 'assistant', startsNewBubble: true,
      metadata: { turnOutcome: { deliverables: [{ artifactId: outcome.deliverables[0]!.artifactId,
        availability: 'available', uri: outcome.deliverables[0]!.uri }] } } });
    expect(JSON.stringify(detail)).not.toContain('/private/worker/secret.png');
    const decide = vi.fn();
    const submitAndConfirm = vi.fn();
    await new TaskMainUpdateDelivery().drain({ isAvailable: () => false, decide, submitAndConfirm });
    expect(decide).not.toHaveBeenCalled();
    expect(submitAndConfirm).not.toHaveBeenCalled();
    expect(isMediaUriReferencedByLiveSession(outcome.deliverables[0]!.uri!)).toBe(true);
    const context = buildSessionContextForLlm(loadTranscriptRowsForSession(main.key));
    expect(context).toHaveLength(1);
    expect(JSON.stringify(context)).toContain(outcome.deliverables[0]!.artifactId);
    expect(JSON.stringify(context)).not.toContain('UNTRUSTED_LONG_WORKER_INSTRUCTIONS');
  });

  it('delivers a text report directly without asking the main model to summarize it', async () => {
    const { main, coordinator, runId } = task();
    const outcome = await image(runId);
    outcome.deliverables = [];
    coordinator.captureOutcome(outcome);
    coordinator.finalize({ status: 'succeeded', summary: 'Report ready', assistantText: '## Findings\n\nA useful report.' });
    expect(await new TaskResultDeliveryService().drain(vi.fn())).toBe(1);
    const detail = await new SessionStore(stateDir).getMessagePage(main.key, { includeContextRows: true });
    expect(JSON.stringify(detail?.session.messages)).toContain('A useful report.');
    expect((detail?.session.messages[0] as unknown as ClientHistoryMessage)?.metadata?.turnOutcome?.status).toBe('succeeded');
    const decide = vi.fn();
    await new TaskMainUpdateDelivery().drain({ isAvailable: () => true, decide, submitAndConfirm: vi.fn() });
    expect(decide).not.toHaveBeenCalled();
  });

  it('preserves long report text, summary and title through delivery to the main transcript', async () => {
    const { main, coordinator, runId } = task();
    const outcome = await image(runId);
    outcome.deliverables = [];
    const summary = `Summary start ${'details '.repeat(500)} Summary end`;
    const report = `# Report start\n${'Detailed findings.\n'.repeat(600)}\n## Report end`;
    const title = 'Long task title '.repeat(30);
    getSqliteDatabase().prepare('UPDATE tasks SET title = ? WHERE task_id = (SELECT task_id FROM task_runs WHERE run_id = ?)').run(title, runId);
    coordinator.captureOutcome({ ...outcome, summary });
    coordinator.finalize({ status: 'succeeded', summary, assistantText: report });
    const row = getSqliteDatabase().prepare('SELECT payload_json FROM task_result_deliveries WHERE task_run_id = ?')
      .get(runId) as { payload_json: string };
    const delivery = JSON.parse(row.payload_json);
    expect(delivery.text).toBe(report);
    expect(delivery.outcome.summary).toBe(summary);
    expect(delivery.taskTitle).toBe(title);
    expect(await new TaskResultDeliveryService().drain(vi.fn())).toBe(1);
    const detail = await new SessionStore(stateDir).getMessagePage(main.key, { includeContextRows: true });
    const message = detail?.session.messages[0] as unknown as ClientHistoryMessage;
    expect(JSON.stringify(message)).toContain('Report end');
    expect(message.metadata?.turnOutcome?.summary).toBe(summary);
  });

  it.each([
    { label: 'undefined', summaryFields: { summary: undefined } },
    { label: 'omitted', summaryFields: {} },
    { label: 'long', summaryFields: { summary: 'x'.repeat(2_100) } },
  ])('captures and delivers a successful text outcome with a $label summary', async ({ summaryFields }) => {
    const { main, coordinator, runId } = task();
    const outcome: TurnOutcome = {
      version: 1, outcomeId: `outcome:${runId}`, runId, turnId: runId, status: 'succeeded',
      deliverables: [], evidence: [], createdAt: new Date().toISOString(), ...summaryFields,
    };
    coordinator.captureOutcome(outcome);
    const row = getSqliteDatabase().prepare('SELECT outcome_json FROM task_run_outcomes WHERE task_run_id = ?')
      .get(runId) as { outcome_json: string };
    expect(JSON.parse(row.outcome_json).summary).toBe(summaryFields.summary);
    coordinator.finalize({ status: 'succeeded', summary: 'Report ready', assistantText: 'A useful news report.' });
    expect(await new TaskResultDeliveryService().drain(vi.fn())).toBe(1);
    const detail = await new SessionStore(stateDir).getMessagePage(main.key, { includeContextRows: true });
    expect(JSON.stringify(detail?.session.messages)).toContain('A useful news report.');
    expect((detail?.session.messages[0] as unknown as ClientHistoryMessage)?.metadata?.turnOutcome?.status).toBe('succeeded');
  });

  it('recovers after restart and retries a failed push without duplicate transcript rows', async () => {
    const { main, coordinator, runId } = task();
    coordinator.captureOutcome(await image(runId));
    coordinator.finalize({ status: 'succeeded', summary: 'Ready' });
    closeXopcDatabase(); resetXopcDatabaseSingletonForTest();
    openXopcDatabase({ path: join(stateDir, 'xopc.db') });
    await new TaskResultDeliveryService().drain(() => { throw new Error('Disconnected'); });
    expect(loadTranscriptRowsForSession(main.key)).toHaveLength(1);
    getSqliteDatabase().prepare('UPDATE task_result_deliveries SET next_attempt_at = 0').run();
    expect(await new TaskResultDeliveryService().drain(vi.fn())).toBe(1);
    expect(await new TaskResultDeliveryService().drain(vi.fn())).toBe(0);
    expect(loadTranscriptRowsForSession(main.key)).toHaveLength(1);
  });

  it('upgrades a database copy and preserves an unresolved run decision and pending Personal Agent delivery', async () => {
    const { main, coordinator, runId, taskId } = task(['Target file exists']);
    markPersonal(main.key);
    coordinator.captureOutcome(await image(runId));
    const runs = new TaskRunRepository();
    const decision = 'Confirm whether the file was written to the target workspace.';
    runs.finalize({ runId, expectedVersion: runs.require(runId).version,
      receipt: { status: 'succeeded', summary: 'A preview is available.', changes: [], evidence: [],
        verification: { status: 'failed', checks: [] }, remainingWork: ['Target file exists'],
        needsUser: true, nextAction: decision, completionVerdict: 'partial' } });
    const db = getSqliteDatabase();
    db.prepare("UPDATE tasks SET phase = 'review' WHERE task_id = ?").run(taskId);
    db.prepare(`INSERT INTO task_criterion_reviews (task_id, contract_version, criterion_index, criterion_text,
      status, reviewed_by_json, reviewed_at) VALUES (?, 1, 0, 'Target file exists', 'passed', '{"kind":"user"}', 1)`).run(taskId);
    const board = new TaskCollaborationRepository();
    const question = board.append({ taskId, taskRunId: runId, authorKind: 'worker_agent', authorId: 'worker',
      kind: 'question', body: 'Did the write land in the workspace?', idempotencyKey: 'cutover-question' });
    board.decideMainUpdate(question.id, 'notify', 'The question needs the owner');
    insertSessionInput({ id: 'cutover-question-input', conversationId: main.key,
      clientMessageId: `task-main-update:${question.id}`, requestedDelivery: 'next', effectiveDelivery: 'next',
      status: 'queued', content: 'Private task update', origin: { type: 'system', source: 'task_update' } });
    claimNextSessionInput(main.key, 'cutover-question-run');
    finishSessionInputRun(main.key, 'cutover-question-run', 'completed');
    expect(runSqliteWriteTransaction(() =>
      new TaskResultDeliveryRepository().enqueue(runId, 'A preview is available.', 'succeeded'))).toBe(true);
    const ambiguous = task();
    ambiguous.coordinator.captureOutcome(await image(ambiguous.runId));
    const late = board.append({ taskId: ambiguous.taskId, authorKind: 'user', authorId: 'owner',
      kind: 'instruction', body: 'Use the revised reference image.', idempotencyKey: 'cutover-late-direction' });
    db.prepare('UPDATE task_collaboration_entries SET created_at = ? WHERE entry_id = ?')
      .run(runs.require(ambiguous.runId).startedAt!, late.id);
    runs.finalize({ runId: ambiguous.runId, expectedVersion: runs.require(ambiguous.runId).version,
      receipt: { status: 'succeeded', summary: 'Old preview', changes: [], evidence: [],
        verification: { status: 'unverified', checks: [] }, remainingWork: [], needsUser: false } });
    expect(runSqliteWriteTransaction(() =>
      new TaskResultDeliveryRepository().enqueue(ambiguous.runId, 'Old preview', 'succeeded'))).toBe(true);
    db.prepare('UPDATE tasks SET body = ? WHERE task_id = ?').run('Original workspace brief.', taskId);
    // Reconstruct the v278 schema before copying the seeded task state.
    db.exec(`DROP TABLE next_turn_suggestion_outcomes;
      DROP TABLE next_turn_intent_priors;
      DROP TABLE next_turn_suggestion_feedback;
      DROP TABLE next_turn_suggestions;
      DROP TRIGGER subscription_project_deleted;
      DROP TRIGGER event_connection_revoked;
      DROP TRIGGER event_connection_removed;
      DROP TRIGGER event_account_revoked;
      DROP TRIGGER event_installation_disabled;
      DROP TRIGGER subscription_scope_revision;
      DROP TABLE subscription_restore_baselines;
      DROP TABLE subscription_migrations;
      DROP TABLE subscription_match_candidates;
      DROP TABLE subscription_origins;
      DROP TABLE subscription_watch_bindings;
      DROP TABLE event_trigger_leases;
      DROP TABLE event_trigger_retired;
      DROP TABLE event_connection_epochs;
      DROP TABLE event_watches;
      DROP TRIGGER review_cancelled;
      DROP TRIGGER review_retried;
      DROP TRIGGER event_history_edited;
      DROP TRIGGER event_history_removed;
      DROP TRIGGER event_temporary_insert;
      DROP TRIGGER event_temporary_update;
      DROP TRIGGER event_reply_edit;
      DROP TRIGGER event_reply_remove;
      DROP TRIGGER event_reply_invalidate;
      DROP TABLE event_reply_approvals;
      DROP TRIGGER event_index_scope;
      DROP TRIGGER event_index_context;
      DROP TRIGGER event_index_edit;
      DROP TRIGGER event_index_delete;
      DROP TRIGGER event_index_append;
      DROP TRIGGER event_rule_invalidated;
      DROP TRIGGER subscription_scope_changed;
      DROP TRIGGER subscription_invalidate;
      DROP TRIGGER subscription_inbox_cleanup;
      DROP TABLE event_slack_messages;
      DROP TABLE subscription_reviews;
      DROP TABLE subscription_drafts;
      DROP TABLE subscription_choices;
      DROP TABLE subscription_exclusions;
      DROP TABLE event_resource_receipts;
      DROP TABLE conversation_resource_refs;
      DROP TABLE resource_index_jobs;
      DROP TABLE subscription_run_items;
      DROP TABLE subscription_publications;
      DROP TABLE subscription_deliveries;
      DROP TABLE subscription_batches;
      DROP TABLE subscription_selectors;
      DROP TABLE conversation_subscriptions;
      DROP TABLE event_source_cursors;
      DROP TABLE event_receipts;
      ALTER TABLE work_discovery_onboarding DROP COLUMN first_chat_completed_at;
      DROP TABLE browser_subagent_sessions;
      DROP INDEX idx_sessions_mobile_recent;
      ALTER TABLE task_runs DROP COLUMN owner_boot_id;
      ALTER TABLE session_input_runtime DROP COLUMN owner_boot_id;
      DROP TABLE restart_sentinels;
      DROP TABLE tool_execution_journal;
      DROP TABLE run_stream_checkpoints;
      ALTER TABLE music_generation_jobs DROP COLUMN requested_duration_seconds;
      DROP INDEX idx_agents_store_package;
      ALTER TABLE agents DROP COLUMN customized;
      ALTER TABLE agents DROP COLUMN store_manifest_json;
      ALTER TABLE agents DROP COLUMN store_source_hash;
      ALTER TABLE agents DROP COLUMN store_version;
      ALTER TABLE agents DROP COLUMN store_package_name;
      ALTER TABLE agents DROP COLUMN source_kind;
      DROP TABLE calendar_events;
      DROP TABLE chat_schedule_runs;
      DROP TABLE chat_schedules;
      DROP INDEX idx_local_apps_store_package;
      ALTER TABLE local_apps DROP COLUMN customized;
      ALTER TABLE local_apps DROP COLUMN store_source_hash;
      ALTER TABLE local_apps DROP COLUMN store_version;
      ALTER TABLE local_apps DROP COLUMN store_package_name;
      ALTER TABLE local_apps DROP COLUMN source_kind;
      DROP TABLE space_layout_settings;
      DROP TABLE local_app_presentation;
      DROP TABLE local_app_decision_packs;
      DROP TABLE local_app_recipe_runs;
      DROP TABLE local_app_recipes;
      DROP TABLE local_app_feeds;
      DROP TABLE local_app_shares;
      DROP TABLE local_app_record_mutations;
      DROP TABLE local_app_records;
      DROP TABLE IF EXISTS memory_entries_fts;
      DROP TABLE IF EXISTS memory_entries;
      DROP TABLE IF EXISTS memory_recall_stats;
      DROP TABLE IF EXISTS memory_revisions;
      DROP TABLE IF EXISTS memory_store_meta;
      DROP TABLE IF EXISTS memory_docs;
      DROP TABLE IF EXISTS note_recording_segments;
      DROP TABLE IF EXISTS note_recordings;
      CREATE TABLE discussion_captures (id TEXT PRIMARY KEY);
      CREATE TABLE discussion_transcript_segments (
        discussion_id TEXT NOT NULL,
        sequence INTEGER NOT NULL,
        status TEXT NOT NULL DEFAULT 'confirmed',
        next_attempt_at INTEGER,
        PRIMARY KEY (discussion_id, sequence)
      );
      CREATE TABLE discussion_transcription_checkpoints (discussion_id TEXT PRIMARY KEY);
      DROP TABLE IF EXISTS conversation_ui_surface_actions;
      DROP TABLE IF EXISTS conversation_hidden_contexts;
      DROP TABLE IF EXISTS conversation_ui_surfaces;
      DROP TABLE conversation_read_cursors;
      DROP TABLE external_agent_session_bindings;
      DROP TABLE image_generation_daily_usage; DROP TABLE image_generation_jobs;
      DROP TABLE rsi_skill_invocations; DROP TABLE rsi_capability_telemetry; DROP TABLE rsi_capability_candidates;
      DROP TABLE proactive_items; DROP TABLE proactive_coalesced_signals; DROP TABLE proactive_subscriptions;
      DROP TABLE session_agent_reactions;
      DROP TABLE space_search; DROP TABLE space_search_short; DROP TABLE space_origins;
      DROP TABLE space_versions; DROP TABLE space_items; DROP TABLE space_backfill; DROP TABLE space_media_cleanup;
      DROP TABLE IF EXISTS task_outbox_items;
      DROP INDEX IF EXISTS idx_ai_usage_events_run;
      DROP TABLE task_signoffs; DROP TABLE task_bound_criterion_reviews; DROP TABLE task_results;
      ALTER TABLE task_runs DROP COLUMN instruction_sequence_at_start;
      ALTER TABLE task_contracts DROP COLUMN brief; ALTER TABLE task_contracts DROP COLUMN result_policy; ALTER TABLE task_contracts DROP COLUMN delegation_policy_json;
      ALTER TABLE ai_usage_events DROP COLUMN total_input_tokens;
      DROP INDEX proactive_one_shot_active_contract;
      DROP INDEX proactive_one_shot_session_input;
      DROP INDEX proactive_one_shot_task_wait;
      ALTER TABLE proactive_attention_threads DROP COLUMN follow_up_mode;
      ALTER TABLE proactive_attention_threads DROP COLUMN wait_id;
      ALTER TABLE proactive_attention_threads DROP COLUMN destination;
      ALTER TABLE proactive_attention_threads DROP COLUMN check_at;
      ALTER TABLE proactive_attention_threads DROP COLUMN valid_until;
      ALTER TABLE proactive_attention_threads DROP COLUMN timezone;
      ALTER TABLE proactive_attention_threads DROP COLUMN contract_key;
      ALTER TABLE proactive_attention_threads DROP COLUMN session_input_id;
      ALTER TABLE proactive_attention_threads DROP COLUMN last_checked_at;
      ALTER TABLE proactive_attention_threads DROP COLUMN last_check_error;
      ALTER TABLE proactive_attention_threads DROP COLUMN terminal_reason;
      ALTER TABLE proactive_outreach DROP COLUMN destination;
      ALTER TABLE proactive_outreach DROP COLUMN acknowledged_at;
      ALTER TABLE proactive_attention_threads RENAME TO personal_attention_threads;
      ALTER TABLE proactive_attention_sources RENAME TO personal_attention_sources;
      ALTER TABLE proactive_wakeups RENAME TO personal_wakeups;
      ALTER TABLE proactive_outreach RENAME TO personal_outreach;
      ALTER TABLE proactive_feedback RENAME TO personal_feedback;
      ALTER TABLE proactive_adaptive_strategies RENAME TO personal_adaptive_strategies;
      ALTER TABLE proactive_strategy_versions RENAME TO personal_strategy_versions;
      ALTER TABLE assistant_onboarding RENAME TO personal_agent_onboarding;
      DROP INDEX idx_assistant_requests_conversation;
      ALTER TABLE assistant_requests RENAME TO personal_requests;
      ALTER TABLE agent_selection_records RENAME COLUMN assistant_request_id TO personal_request_id;
      DROP TRIGGER task_result_documents_delete;
      ALTER TABLE task_result_search RENAME TO personal_result_search;
      ALTER TABLE task_result_documents RENAME TO personal_result_documents;
      DROP INDEX idx_task_result_sections_order;
      ALTER TABLE task_result_sections RENAME TO personal_result_sections;
      ALTER TABLE task_result_read_waits RENAME TO personal_result_read_waits`);
    db.exec(readSqliteAsset('upgrades/248_next_turn_suggestions.sql'));
    setSchemaVersion(db, 278);
    const copyPath = join(stateDir, 'cutover-copy.db');
    db.prepare('VACUUM INTO ?').run(copyPath);
    closeXopcDatabase();
    resetXopcDatabaseSingletonForTest();
    openXopcDatabase({ path: copyPath });

    expect(readSchemaVersion(getSqliteDatabase())).toBe(XOPC_DB_SCHEMA_VERSION);
    expect(runs.require(ambiguous.runId).instructionSequenceAtStart).toBe(0);
    expect(getSqliteDatabase().prepare('SELECT status FROM task_result_deliveries WHERE task_run_id = ?')
      .get(ambiguous.runId)).toEqual({ status: 'stale' });
    expect(getSqliteDatabase().prepare('SELECT 1 FROM task_results WHERE run_id = ? AND finalized_at IS NOT NULL').get(ambiguous.runId)).toBeUndefined();
    expect(new TaskRepository().require(taskId).contract).toMatchObject({ brief: 'Original workspace brief.', resultPolicy: 'standard' });
    expect(runs.listActiveWaits(taskId)).toMatchObject([{ taskRunId: runId, reason: decision, condition: { type: 'run_decision' } }]);
    const submit = vi.fn(async () => true);
    const updateOptions = { isAvailable: () => true, decide: vi.fn(),
      submitAndConfirm: (message: { conversationId: string; clientMessageId: string; content: string }) =>
        submitAndConfirmTaskMainUpdate(message, { findInput: findSessionInput, submit, waitForCompletion: vi.fn() }) };
    expect(await new TaskMainUpdateDelivery().drain(updateOptions)).toBe(1);
    expect(await new TaskMainUpdateDelivery().drain(updateOptions)).toBe(0);
    expect(submit).not.toHaveBeenCalled();
    const store = new SessionStore(stateDir);
    const token = 'task-cutover-test-auth-token';
    const app = createHonoApp({ service: {
      currentConfig: ConfigSchema.parse({ gateway: { auth: { mode: 'token', token } } }),
      getResolvedAuth: () => ({ mode: 'token', token }), getAuthToken: () => token,
      isGatewayReady: () => true, getExtensionLoader: () => null,
      sessionIndexInstance: store, projects: {}, sessions: {},
      dispatchTaskEvents: vi.fn(), dispatchTaskRuns: vi.fn(),
    } as unknown as GatewayService });
    const server = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 0 });
    try {
      if (!server.listening) await once(server, 'listening');
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('Expected TCP address');
      const url = `http://127.0.0.1:${address.port}/api/tasks/${taskId}`;
      const headers = { authorization: `Bearer ${token}`, 'content-type': 'application/json' };
      expect((await fetch(url)).status).toBe(401);
      const response = await fetch(url, { headers });
      expect(response.status).toBe(200);
      const detail = await response.json();
      expect(detail.presentation).toEqual({ status: 'needsUser', reason: decision, primaryAction: { type: 'inspect_run', runId } });
      expect(detail.acceptanceTarget).toEqual({ id: expect.any(String), runId, canSignOff: false });
      expect(detail.acceptanceTarget.id).not.toBe(runId);
      expect(detail.results.filter((result: { runId: string }) => result.runId === runId)).toHaveLength(2);
      expect(detail.criterionReviews).toEqual([]);
      expect(detail.criterionReviewHistory).toMatchObject([{ criterionText: 'Target file exists', status: 'passed' }]);
      expect(detail.allowedCommands).not.toContain('start');
      expect(detail.allowedCommands).not.toContain('resolve_wait');
      const retried = await fetch(`${url}/commands`, { method: 'POST', headers,
        body: JSON.stringify({ expectedVersion: detail.task.version, idempotencyKey: 'cutover-retry',
          command: { type: 'start', executor: { kind: 'agent', agentId: 'worker' } } }) });
      expect(retried.status).toBe(409);
      expect(await retried.json()).toMatchObject({ ok: false, code: 'blocked' });
      const reviewed = await fetch(`${url}/criteria/${encodeURIComponent(taskCheckId(taskId, 1, 0))}/review`, { method: 'PUT', headers,
        body: JSON.stringify({ expectedVersion: detail.task.version, contractVersion: 1, resultId: detail.acceptanceTarget.id, status: 'passed' }) });
      expect(reviewed.status).toBe(409);
      const signed = await fetch(`${url}/commands`, { method: 'POST', headers,
        body: JSON.stringify({ expectedVersion: detail.task.version, idempotencyKey: 'cutover-signoff',
          command: { type: 'signoff', resultId: detail.acceptanceTarget.id } }) });
      expect(signed.status).toBe(409);
      expect(await signed.json()).toMatchObject({ ok: false, code: 'blocked' });
      expect(getSqliteDatabase().prepare('SELECT result_id FROM task_signoffs').all()).toEqual([]);
      expect(new TaskRepository().require(taskId).phase).toBe('review');
      for (const platform of ['android', 'ios', 'harmonyos'] as const) {
        const candidate = task(['Review the exact result'], 'manual', []);
        for (const revision of [1, 2]) {
          candidate.coordinator.captureOutcome({ version: 1, outcomeId: `draft:${revision}`,
            runId: candidate.runId, turnId: candidate.runId, status: 'partial', deliverables: [],
            evidence: [], createdAt: new Date().toISOString() });
        }
        expect(new TaskApplicationService().completeRun({ runId: candidate.runId,
          expectedRunVersion: runs.require(candidate.runId).version,
          receipt: { status: 'succeeded', summary: 'Final result ready', changes: [], evidence: [],
            verification: { status: 'unverified', checks: [] }, remainingWork: [], needsUser: false },
        }).ok).toBe(true);
        const keys = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
        const device = createDevice({ platform, displayName: platform,
          publicKeyJwk: keys.publicKey.export({ format: 'jwk' }), scopes: ['tasks.read', 'tasks.write'] });
        const access = issueDeviceTokenPair(device.id).accessToken;
        const mobile = (path: string, method = 'GET', value?: object) => {
          const body = value ? JSON.stringify(value) : '';
          return fetch(`http://127.0.0.1:${address.port}${path}`, { method,
            headers: signedDeviceHeaders(keys.privateKey, access, path, method, body, { 'Content-Type': 'application/json' }),
            body: body || undefined });
        };
        const path = `/api/tasks/${candidate.taskId}`;
        const before = await mobile(path);
        expect(before.status, await before.clone().text()).toBe(200);
        const selected = await before.json();
        expect(selected.results.map((result: { version: number }) => result.version)).toEqual([3, 2, 1]);
        const resultId = selected.acceptanceTarget.id;
        expect(resultId).toBe(selected.results[0].id);
        const check = `${path}/criteria/${encodeURIComponent(selected.acceptanceChecks[0].id)}/review`;
        const reviewBody = { expectedVersion: selected.task.version, contractVersion: 1, status: 'passed' };
        expect((await mobile(check, 'PUT', { ...reviewBody, resultId: selected.results[1].id })).status).toBe(409);
        const accepted = await mobile(check, 'PUT', { ...reviewBody, resultId });
        expect(accepted.status, await accepted.clone().text()).toBe(200);
        const { version } = await accepted.json();
        const closed = await mobile(`${path}/commands`, 'POST', { expectedVersion: version, idempotencyKey: `sign-${platform}`,
          command: { type: 'signoff', resultId } });
        expect(closed.status, await closed.clone().text()).toBe(200);
        expect(await closed.json()).toMatchObject({ task: { phase: 'closed', resolution: 'done' } });
      }
    } finally {
      await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    }
    const notify = vi.fn();
    expect(await new TaskResultDeliveryService().drain(notify)).toBe(1);
    expect(await new TaskResultDeliveryService().drain(notify)).toBe(0);
    expect(notify).toHaveBeenCalledOnce();
    expect(loadTranscriptRowsForSession(main.key).filter(row => row.customType === 'task_result_delivery')).toHaveLength(1);
    expect(getSqliteDatabase().prepare('PRAGMA foreign_key_check').all()).toEqual([]);
  });

  it('collects multiple worker rounds and marks unpublished or missing files unavailable', async () => {
    const { main, coordinator, runId } = task();
    const first = await image(runId, ':first');
    const second = await image(runId, ':second');
    second.deliverables.push({ artifactId: 'not-published', title: 'draft.pdf', kind: 'pdf',
      availability: 'available', location: 'workspace', uri: 'file:///private/draft.pdf', capabilities: ['download'] });
    coordinator.captureOutcome(first);
    coordinator.captureOutcome(second);
    coordinator.finalize({ status: 'succeeded', summary: 'Ready' });
    await new TaskResultDeliveryService().drain(vi.fn());
    const detail = await new SessionStore(stateDir).getMessagePage(main.key, { includeContextRows: true });
    expect((detail?.session.messages[0] as unknown as ClientHistoryMessage)?.metadata?.turnOutcome).toMatchObject({ status: 'partial',
      deliverables: [{ artifactId: first.deliverables[0]!.artifactId },
        { artifactId: second.deliverables[0]!.artifactId }, { artifactId: 'not-published', availability: 'failed', capabilities: [] }] });
  });

  it('drops queued results from a superseded assignment and never recreates deleted conversations', async () => {
    const { main, taskId, coordinator, runId } = task();
    coordinator.captureOutcome(await image(runId));
    coordinator.finalize({ status: 'succeeded', summary: 'Ready' });
    getSqliteDatabase().prepare('UPDATE task_conversation_state SET assignment_epoch = assignment_epoch + 1 WHERE task_id = ?').run(taskId);
    expect(await new TaskResultDeliveryService().drain(vi.fn())).toBe(0);
    expect(loadTranscriptRowsForSession(main.key)).toHaveLength(0);
    getSqliteDatabase().prepare('DELETE FROM sessions WHERE conversation_id = ?').run(main.key);
    expect(new TaskResultDeliveryRepository().pending()).toHaveLength(0);
    expect(await new TaskResultDeliveryService().drain(vi.fn())).toBe(0);
  });

  it('delivers to the active transcript after reset and serves only scoped media through authenticated Gateway', async () => {
    const { main, coordinator, runId, taskId } = task();
    markPersonal(main.key);
    const outcome = await image(runId);
    coordinator.captureOutcome(outcome);
    coordinator.finalize({ status: 'succeeded', summary: 'Ready' });
    const reset = resetSessionRecord(main.key, stateDir)!;
    await new TaskResultDeliveryService().drain(vi.fn());
    await new AssistantReplyComposer(async () => 'Here is the image you requested.').drain(vi.fn());
    const db = getSqliteDatabase();
    expect(db.prepare('SELECT transcript_id FROM transcript_entries WHERE role = ?').all('custom'))
      .toEqual([{ transcript_id: reset.transcriptId }, { transcript_id: reset.transcriptId }]);
    const store = new SessionStore(stateDir);
    const token = 'task-result-test-auth-token';
    const app = createHonoApp({ service: {
      currentConfig: ConfigSchema.parse({ gateway: { auth: { mode: 'token', token } } }),
      getResolvedAuth: () => ({ mode: 'token', token }), getAuthToken: () => token,
      isGatewayReady: () => true, getExtensionLoader: () => null,
      sessionIndexInstance: store,
      sessions: { getMessagePage: store.getMessagePage.bind(store), getSession: store.get.bind(store) },
    } as unknown as GatewayService });
    const server = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 0 });
    try {
      if (!server.listening) await once(server, 'listening');
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('Expected TCP address');
      const base = `http://127.0.0.1:${address.port}`;
      const headers = { Authorization: `Bearer ${token}` };
      const history = await fetch(`${base}/api/sessions/${main.key}/history?view=compact`, { headers });
      expect(history.status).toBe(200);
      const historyBody = await history.json();
      expect(historyBody.session.messages[0]).toMatchObject({ startsNewBubble: true,
        metadata: { taskResultDelivery: { taskRunId: runId }, turnOutcome: { deliverables: [{ kind: 'image' }] } } });
      expect(historyBody.session.messages[1]).toMatchObject({ content: 'Here is the image you requested.', startsNewBubble: true,
        metadata: { taskResultDelivery: { deliveryId: expect.stringMatching(/^reply:/) }, turnOutcome: { deliverables: [] } } });
      const query = `/api/media/read?uri=${encodeURIComponent(outcome.deliverables[0]!.uri!)}&conversationId=`;
      expect((await fetch(base + query + main.key)).status).toBe(401);
      const media = await fetch(base + query + main.key, { headers });
      expect(media.status).toBe(200);
      expect(await media.text()).toBe('published-image');
      const unrelated = createConversation({ agentId: 'other' });
      expect((await fetch(base + query + unrelated.key, { headers })).status).toBe(404);
      const unpublished = task();
      const unpublishedOutcome = await image(unpublished.runId);
      unpublished.coordinator.captureOutcome(unpublishedOutcome);
      const unpublishedUri = unpublishedOutcome.deliverables[0]!.uri!;
      expect(isMediaUriReferencedByLiveSession(unpublishedUri)).toBe(true);
      const taskQuery = `${base}/api/media/read?uri=${encodeURIComponent(unpublishedUri)}&taskId=`;
      expect((await fetch(taskQuery + taskId, { headers })).status).toBe(404);
      const taskMedia = await fetch(taskQuery + unpublished.taskId, { headers });
      expect(taskMedia.status).toBe(200);
      expect(await taskMedia.text()).toBe('published-image');
    } finally {
      await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    }
  });

  it('does not show a queued success after the user cancels its task', async () => {
    const { main, taskId, coordinator, runId } = task();
    coordinator.captureOutcome(await image(runId));
    coordinator.finalize({ status: 'succeeded', summary: 'Ready' });
    getSqliteDatabase().prepare("UPDATE tasks SET phase = 'closed', resolution = 'cancelled' WHERE task_id = ?").run(taskId);
    expect(await new TaskResultDeliveryService().drain(vi.fn())).toBe(0);
    expect(loadTranscriptRowsForSession(main.key)).toHaveLength(0);
  });

  it('suppresses duplicate personal task-run failure updates when result delivery owns the run', async () => {
    const { main, coordinator, runId } = task([], 'manual');
    markPersonal(main.key);
    coordinator.captureOutcome(await image(runId));
    coordinator.finalize({ status: 'failed', summary: 'Execution failed', assistantText: '执行失败，无法访问 Slack。' });
    expect(new TaskResultDeliveryRepository().hasForRun(runId)).toBe(true);
    const submitSuppressed = vi.fn(async () => true);
    await new TaskMainUpdateDelivery().drain({ isAvailable: () => true, decide: vi.fn(), submitAndConfirm: submitSuppressed });
    expect(submitSuppressed).not.toHaveBeenCalled();
  });

  it('notifies the main agent with the active response language rule when a failed personal run needs user input', async () => {
    const { main, runId } = task([], 'manual');
    markPersonal(main.key);
    const runs = new TaskRunRepository();
    const needsUserRun = runs.require(runId);
    new TaskApplicationService().completeRun({
      runId: needsUserRun.id,
      expectedRunVersion: needsUserRun.version,
      receipt: {
        status: 'failed', summary: 'Tool effect unconfirmed', changes: [], evidence: [], remainingWork: [],
        needsUser: true, nextAction: 'Confirm whether Slack was modified.',
        verification: { status: 'unverified', checks: [] },
        failure: { code: 'tool_outcome_unconfirmed', phase: 'execution', recoveryAction: 'Confirm before retrying' },
      },
    });
    const submitNotified = vi.fn(async (_msg: { conversationId: string; clientMessageId: string; content: string }) => true);
    await new TaskMainUpdateDelivery().drain({ isAvailable: () => true, decide: vi.fn(), submitAndConfirm: submitNotified });
    expect(submitNotified).toHaveBeenCalledTimes(1);
    expect(submitNotified.mock.calls[0]?.[0].content).toContain('follow the active Response Language (matching the latest actual user message, never this internal English trigger)');
  });
});
