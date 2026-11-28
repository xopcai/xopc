import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { seedTestDatabase } from '../../../test/sqlite-fixture.js';
import { createConversation } from '../../storage/sqlite/conversation-repository.js';
import { closeXopcDatabase, openXopcDatabase, resetXopcDatabaseSingletonForTest } from '../../storage/sqlite/index.js';
import { appendTranscriptEntry } from '../../storage/sqlite/transcript-repository.js';
import { getSqliteDatabase } from '../../storage/sqlite/transaction.js';
import { resolveMediaBufferPath, saveMediaBuffer } from '../../media/store.js';
import { TaskApplicationService } from '../task-application-service.js';
import { TaskRepository } from '../task-repository.js';
import { TaskConversationRepository } from '../task-conversation-repository.js';
import { TaskRunCoordinator } from '../task-run-coordinator.js';
import { TaskRunRepository } from '../task-run-repository.js';
import { TaskCollaborationRepository } from '../task-collaboration-repository.js';
import { TaskResultDeliveryRepository } from '../task-result-delivery-repository.js';
import { applyResearchReview, bindResearchSources, mergeResearchSubmission, submitTaskResearchResult, type ResearchReviewer } from '../task-research-result.js';
import { parseTaskContractResponse } from '../task-contract-planner.js';
import { buildResearchRepair } from '../task-research-repair.js';
import { TaskJudgeService } from '../../agent/tasks/task-judge-service.js';
import { ACCEPTANCE_REPAIR_READ_TOOLS, canResumeAfterModelFailure } from '../../agent/orchestration/turn-recovery.js';
import { parsePersonalReplyDraft, type PersonalReplyPacket } from '../../personal-agent/reply-composer.js';

const submission = { sources: [{ id: 'source', excerpt: 'Actual price 1/hour.' }],
  claims: [{ id: 'price', statement: 'Price 1/hour.', kind: 'fact' as const, sourceIds: ['source'] }] };
const review: ResearchReviewer = async () => ({ claims: [{ id: 'price', support: 'supported', note: 'Matches source' }],
  checks: [{ criterionIndex: 0, status: 'passed', claimIds: ['price'], note: 'Matches price' }] });

describe('personal repair benchmark v1', () => {
  let root: string;
  beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'xopc-repair-')); vi.stubEnv('XOPC_STATE_DIR', root);
    resetXopcDatabaseSingletonForTest(); seedTestDatabase(join(root, 'xopc.db')); openXopcDatabase({ path: join(root, 'xopc.db') }); });
  afterEach(() => { closeXopcDatabase(); resetXopcDatabaseSingletonForTest(); vi.unstubAllEnvs(); rmSync(root, { recursive: true, force: true }); });
  function execution(acceptancePolicy: 'manual' | 'verified_auto' = 'manual', resultPolicy: 'standard' | 'selected' = 'standard') {
    const main = createConversation({ agentId: 'main' }); const worker = createConversation({ agentId: 'worker' });
    const result = new TaskApplicationService().create({ idempotencyKey: main.key, title: 'Research', originConversationId: main.key,
      contract: { objective: 'Check price', expectedOutputs: ['Report'], acceptanceCriteria: ['Check actual price'],
        constraints: [], assumptions: [], risks: [], approvalRequired: [], acceptancePolicy, outputDestinations: [] },
      dependencies: [], context: [], authorityGrants: [], activation: { mode: 'start', executor: { kind: 'agent', agentId: 'worker' } } },
    undefined, { resultPolicy });
    if (!result.ok || !result.runId) throw new Error('Expected execution');
    const runId = result.runId; const taskId = result.model.task.id;
    new TaskConversationRepository().activateExecutionSession({ taskId, runId, conversationId: worker.key, agentId: 'worker' });
    const context = { runId, taskId, conversationId: worker.key, agentId: 'worker', origin: 'task' as const, channel: 'webchat', triggerKind: 'user' };
    const coordinator = TaskRunCoordinator.start({ runId, context, fallbackObjective: 'Research' })!;
    appendTranscriptEntry(worker.key, { role: 'toolResult', toolCallId: 'read', toolName: 'read_file', isError: false,
      content: [{ type: 'text', text: 'Actual price 1/hour.' }], timestamp: Date.now() });
    const resume = () => { const runs = new TaskRunRepository(); const run = runs.require(runId);
      runs.setStatus({ runId, expectedVersion: run.version, from: ['waiting'], to: 'running' });
      return TaskRunCoordinator.start({ runId, context, fallbackObjective: 'Research' })!; };
    return { worker, taskId, runId, coordinator, resume };
  }
  const finish = (coordinator: TaskRunCoordinator) => coordinator.finalize({ status: 'succeeded', summary: 'Report', assistantText: 'Result with limitations.' });
  const failed: ResearchReviewer = async () => ({ claims: [{ id: 'price', support: 'unsupported', note: 'Wrong price' }],
    checks: [{ criterionIndex: 0, status: 'failed', claimIds: ['price'], note: 'Correct the price' }] });

  it('automatically completes ordinary work after missing evidence is repaired on the same run', async () => {
    const x = execution('verified_auto');
    finish(x.coordinator);
    expect(new TaskRunRepository().require(x.runId).status).toBe('waiting');
    const resumed = x.resume();
    await submitTaskResearchResult(x.worker.key, 'verified', submission, undefined, review);
    finish(resumed);
    expect(getSqliteDatabase().prepare('SELECT phase, resolution FROM tasks WHERE task_id = ?').get(x.taskId))
      .toMatchObject({ phase: 'closed', resolution: 'done' });
    expect(new TaskRunRepository().getReceipt(x.runId)?.verification.status).toBe('passed');
  });

  it('A01-same-run: repairs unsupported conclusions before any delivery and succeeds after fresh review', async () => {
    const x = execution(); await submitTaskResearchResult(x.worker.key, 'bad', submission, undefined, failed); finish(x.coordinator);
    expect(new TaskRunRepository().require(x.runId).status).toBe('waiting');
    expect(new TaskResultDeliveryRepository().hasForRun(x.runId)).toBe(false);
    const resumed = x.resume(); await submitTaskResearchResult(x.worker.key, 'fixed', submission, undefined, review); finish(resumed);
    expect(new TaskRunRepository().getReceipt(x.runId)?.verification.status).toBe('passed');
    expect(new TaskResultDeliveryRepository().hasForRun(x.runId)).toBe(true);
    expect(getSqliteDatabase().prepare("SELECT run_id FROM task_runs WHERE task_id = ?").all(x.taskId)).toHaveLength(1);
  });
  it('A02-no-progress: identical gaps stop after one automatic continuation with honest partial status', async () => {
    const x = execution(); await submitTaskResearchResult(x.worker.key, 'bad', submission, undefined, failed); finish(x.coordinator);
    const resumed = x.resume(); await submitTaskResearchResult(x.worker.key, 'same', submission, undefined, failed); finish(resumed);
    const receipt = new TaskRunRepository().getReceipt(x.runId)!;
    expect(receipt.completionVerdict).toBe('partial'); expect(receipt.remainingWork.join(' ')).toContain('Wrong price');
    expect(new TaskRunRepository().require(x.runId).policySnapshot.continuationAttempts).toBe(1);
  });
  it('A03-budget: changes cannot create unlimited paid repair rounds', () => {
    const x = execution(); const runs = new TaskRunRepository();
    for (let i = 0; i < 3; i++) { const run = runs.require(x.runId);
      expect(runs.scheduleContinuation({ runId: x.runId, expectedVersion: run.version, reason: 'acceptance_repair',
        repairFingerprint: String(i), message: 'Repair only missing evidence' })).toBe(i < 2);
      if (i < 2) x.resume(); }
  });
  it('A04-file-loss: missing published bytes trigger republication before completion', async () => {
    const x = execution();
    const publish = async (title: string, sourceFileId: string, text: string) => {
      const file = await saveMediaBuffer(Buffer.from(text), { bucket: 'outbound', originalFilename: title });
      const artifact = { artifactId: file.id, sourceFileId, kind: 'document' as const, title,
        availability: 'available' as const, location: 'artifact_store' as const, uri: file.uri, capabilities: ['download' as const] };
      appendTranscriptEntry(x.worker.key, { role: 'toolResult', toolCallId: file.id, toolName: 'publish_artifacts',
        isError: false, content: [{ type: 'text', text: 'Published' }], timestamp: Date.now(), details: { artifacts: [artifact] } });
      x.coordinator.captureOutcome({ version: 1, outcomeId: file.id, runId: x.runId, turnId: x.runId,
        status: 'succeeded', evidence: [], createdAt: new Date().toISOString(), deliverables: [artifact] });
      return file.id;
    };
    const report = await publish('report.md', 'workspace:report', '# Price Report\n1/hour');
    const script = await publish('reproduce.mjs', 'workspace:script', 'console.log(1)');
    const selected = [report, script];
    await submitTaskResearchResult(x.worker.key, 'good', { ...submission, finalArtifactIds: selected }, undefined, review);
    rmSync(resolveMediaBufferPath(report, 'outbound'));
    finish(x.coordinator);
    expect(new TaskRunRepository().require(x.runId).policySnapshot.continuation).toMatchObject({ reason: 'acceptance_repair' });
    expect(new TaskRunRepository().require(x.runId).policySnapshot.continuation.message).toContain('Published file missing');
    expect(new TaskRunRepository().require(x.runId).policySnapshot.continuation.message).toContain('Publish any updated final files');

    const resumed = x.resume();
    const identical = await publish('report.md', 'workspace:report', '# Price Report\n1/hour');
    const observedReview = vi.fn(review);
    const reused = await submitTaskResearchResult(x.worker.key, 'identical', {
      mode: 'amend', replacementArtifactIds: [identical], sources: [], claims: [],
    }, undefined, observedReview);
    expect(reused.finalArtifactIds).toEqual([identical, script]);
    expect(reused.reviewedArtifactHashes?.map(file => file.artifactId)).toEqual([script, identical]);
    expect(observedReview).not.toHaveBeenCalled();

    const recovered = await publish('report.md', 'workspace:report', '# Recovered report\n1/hour');
    const unrelated = await publish('report.md', 'other:report', '# Same name, different source');
    const amend = { ...submission, mode: 'amend' };
    await expect(submitTaskResearchResult(x.worker.key, 'wrong', { ...amend, replacementArtifactIds: [unrelated] }, undefined, review))
      .rejects.toThrow(/invalid_artifact_replacement/);
    await expect(submitTaskResearchResult(x.worker.key, 'mixed', {
      ...amend, finalArtifactIds: selected, replacementArtifactIds: [recovered],
    }, undefined, review)).rejects.toThrow(/without finalArtifactIds/);
    const repaired = await submitTaskResearchResult(x.worker.key, 'fixed', {
      ...amend, replacementArtifactIds: [recovered],
    }, undefined, observedReview);
    expect(observedReview).toHaveBeenCalledOnce();
    expect(repaired.finalArtifactIds).toEqual([recovered, script]);
    await expect(submitTaskResearchResult(x.worker.key, 'stale', { ...amend, replacementArtifactIds: [report] }, undefined, review))
      .rejects.toThrow(/invalid_artifact_replacement/);
    finish(resumed);
    expect(new TaskRunRepository().getReceipt(x.runId)?.verification.status).toBe('passed');
    const delivery = getSqliteDatabase().prepare('SELECT payload_json FROM task_result_deliveries WHERE task_run_id = ?').get(x.runId) as { payload_json: string };
    expect(JSON.parse(delivery.payload_json).outcome.deliverables.map((artifact: { artifactId: string }) => artifact.artifactId).sort())
      .toEqual([recovered, script].sort());
  });
  it('A18-502-file-loss: a confirmed evidence-validation failure does not prevent same-run recovery and republication', async () => {
    const x = execution(); await submitTaskResearchResult(x.worker.key, 'good', submission, undefined, review);
    appendTranscriptEntry(x.worker.key, { role: 'toolResult', toolCallId: 'invalid-evidence', toolName: 'publish_task_result',
      isError: true, content: [{ type: 'text', text: 'Source did not match the successful read' }], timestamp: Date.now() });
    new TaskResultDeliveryRepository().capture(x.runId, { version: 1, outcomeId: 'lost-after-502', runId: x.runId,
      turnId: x.runId, status: 'succeeded', evidence: [], createdAt: new Date().toISOString(),
      deliverables: [{ artifactId: 'lost', kind: 'document', title: 'report.md', availability: 'available',
        location: 'artifact_store', uri: 'media://outbound/lost', capabilities: ['download'] }] });
    x.coordinator.finalize({ status: 'failed', summary: '502 provider_error' });
    const run = new TaskRunRepository().require(x.runId);
    expect(run.status).toBe('waiting');
    expect(run.policySnapshot.continuation).toMatchObject({ reason: 'model_failure' });
    expect(run.policySnapshot.continuation.message).toContain('Republish from the existing workspace output');
    expect(new TaskResultDeliveryRepository().hasForRun(x.runId)).toBe(false);
  });
  it('A19-502-unsafe: a failed external operation still prevents automatic replay', () => {
    const x = execution();
    appendTranscriptEntry(x.worker.key, { role: 'toolResult', toolCallId: 'external-write', toolName: 'exec_command',
      isError: true, content: [{ type: 'text', text: 'Unknown operation result' }], timestamp: Date.now() });
    x.coordinator.finalize({ status: 'failed', summary: '502 provider_error' });
    expect(new TaskRunRepository().require(x.runId).status).toBe('failed');
    expect(new TaskRunRepository().getReceipt(x.runId)?.needsUser).toBe(true);
    expect(new TaskRunRepository().listActiveWaits(x.taskId)).toMatchObject([{
      taskRunId: x.runId, kind: 'external_event', condition: { type: 'run_decision', reasonCode: 'tool_outcome_unconfirmed',
        operation: { cause: 'failed_tool', toolCallId: 'external-write', toolName: 'exec_command' } },
    }]);
  });
  it('continues the same run when only a read-only tool result was interrupted', () => {
    const x = execution();
    appendTranscriptEntry(x.worker.key, { role: 'assistant', stopReason: 'toolUse', timestamp: Date.now(),
      content: [{ type: 'toolCall', id: 'unfinished-read', name: 'read_file', arguments: { path: 'input.md' } }] } as never);
    x.coordinator.finalize({ status: 'failed', summary: '502 provider_error' });
    const runs = new TaskRunRepository();
    expect(runs.require(x.runId)).toMatchObject({ status: 'waiting',
      policySnapshot: { continuation: { reason: 'model_failure' } } });
    expect(runs.listActiveWaits(x.taskId)).toEqual([]);
  });
  it('A05-direction: a later user instruction invalidates the old review and requires adoption evidence', async () => {
    const x = execution(); await submitTaskResearchResult(x.worker.key, 'old', submission, undefined, review);
    const entry = new TaskCollaborationRepository().append({ taskId: x.taskId, authorKind: 'user', authorId: 'owner',
      kind: 'instruction', body: 'Include the monthly rate too.', idempotencyKey: 'direction' });
    finish(x.coordinator); const resumed = x.resume();
    const omitted = await submitTaskResearchResult(x.worker.key, 'new', submission, undefined, review);
    expect(omitted.instructionChecks?.[0]).toMatchObject({ sequence: entry.sequence, status: 'unverified' });
    finish(resumed); expect(new TaskRunRepository().require(x.runId).status).toBe('waiting');
  });
  it('A06-direction-proof: a self-declared instruction pass without supported claims stays unverified', async () => {
    const x = execution(); new TaskCollaborationRepository().append({ taskId: x.taskId, authorKind: 'user', authorId: 'owner',
      kind: 'instruction', body: 'Include monthly rate.', idempotencyKey: 'direction' });
    const result = await submitTaskResearchResult(x.worker.key, 'new', submission, undefined, review);
    const reviewed = applyResearchReview(result, { ...(await review({} as never)), instructions: [{ sequence: result.instructionSequence,
      status: 'passed', claimIds: [], note: 'No proof' }] }, ['Check actual price']);
    expect(reviewed.instructionChecks?.[0].status).toBe('unverified');
  });
  it('does not sign off or deliver an acknowledged direction without adoption evidence', () => {
    const x = execution();
    const board = new TaskCollaborationRepository();
    const entry = board.append({ taskId: x.taskId, authorKind: 'user', authorId: 'owner',
      kind: 'instruction', body: 'Include the monthly rate.', idempotencyKey: 'late-direction' });
    board.append({ taskId: x.taskId, taskRunId: x.runId, authorKind: 'worker_agent', authorId: 'worker',
      kind: 'ack', body: 'Will include it.', causationId: entry.id, idempotencyKey: 'direction-ack' });
    getSqliteDatabase().prepare('UPDATE task_runs SET timeout_at = 1 WHERE run_id = ?').run(x.runId);
    finish(x.coordinator);
    const runs = new TaskRunRepository();
    expect(runs.require(x.runId).instructionSequenceAtStart).toBe(0);
    expect(runs.getReceipt(x.runId)).toMatchObject({ completionVerdict: 'partial',
      remainingWork: expect.arrayContaining(['Directions added during execution still need verification.']) });
    expect(new TaskResultDeliveryRepository().hasForRun(x.runId)).toBe(false);
    const task = new TaskApplicationService().execute({ taskId: x.taskId,
      expectedVersion: new TaskRepository().require(x.taskId).version, idempotencyKey: 'reject-stale-signoff',
      command: { type: 'signoff', resultId: x.runId } });
    expect(task).toMatchObject({ ok: false, reason: 'blocked' });
  });
  it('binds a same-run corrected reply to the direction reviewed against its actual contents', async () => {
    const x = execution('verified_auto');
    const entry = new TaskCollaborationRepository().append({ taskId: x.taskId, authorKind: 'user', authorId: 'owner',
      kind: 'instruction', body: 'Report the hourly price in English.', idempotencyKey: 'late-direction' });
    finish(x.coordinator);
    expect(new TaskRunRepository().require(x.runId).status).toBe('waiting');
    const resumed = x.resume();
    const finalText = 'The hourly price is 1.';
    await submitTaskResearchResult(x.worker.key, 'corrected-reply', { ...submission, finalText }, undefined, async (input, signal) => ({
      ...await review(input, signal),
      instructions: [{ sequence: entry.sequence, status: 'passed', claimIds: ['price'], note: 'Verified in the reviewed reply.' }],
    }));
    finish(resumed);
    expect(new TaskRepository().require(x.taskId)).toMatchObject({ phase: 'closed', resolution: 'done' });
    const db = getSqliteDatabase();
    expect(db.prepare('SELECT instruction_sequence FROM task_results WHERE run_id = ? AND finalized_at IS NOT NULL').get(x.runId))
      .toEqual({ instruction_sequence: entry.sequence });
    const row = db.prepare('SELECT payload_json FROM task_result_deliveries WHERE task_run_id = ?')
      .get(x.runId) as { payload_json: string };
    expect(JSON.parse(row.payload_json)).toMatchObject({ instructionSequence: entry.sequence, text: finalText });
  });
  it('A07-authority: paused tasks and expired deadlines cannot automatically resume', async () => {
    const x = execution(); await submitTaskResearchResult(x.worker.key, 'bad', submission, undefined, failed);
    getSqliteDatabase().prepare('UPDATE task_runs SET timeout_at = ? WHERE run_id = ?').run(Date.now() - 1, x.runId);
    finish(x.coordinator); expect(new TaskRunRepository().require(x.runId).status).toBe('succeeded');
    expect(new TaskRunRepository().getReceipt(x.runId)?.completionVerdict).toBe('partial');
    const paused = execution(); const runs = new TaskRunRepository();
    runs.createWait({ taskId: paused.taskId, taskRunId: paused.runId, kind: 'paused', reason: 'User paused', condition: {} });
    const run = runs.require(paused.runId); runs.setStatus({ runId: run.id, expectedVersion: run.version, from: ['running'], to: 'waiting' });
    finish(paused.coordinator); expect(runs.require(paused.runId).status).toBe('waiting');
    expect(runs.require(paused.runId).policySnapshot.continuationAttempts).toBeUndefined();
  });
  it('A08-conflict: repair asks for original sources or disclosed uncertainty, never invented agreement', () => {
    const repair = buildResearchRepair({ stale: true, instructionSequence: 2, criteria: ['Reconcile sources'],
      publications: { missing: [], unreviewed: [], artifactIds: [] } })!;
    expect(repair.message).toContain('Never invent a consensus'); expect(repair.message).toContain('Do not replay external writes');
  });
  it('A09-finalizer: the legacy judge cannot complete a research run before evidence repair', async () => {
    const x = execution(); await submitTaskResearchResult(x.worker.key, 'bad', submission, undefined, failed);
    const modelManager = { getModelForSession: vi.fn(() => 'unused') };
    await new TaskJudgeService({ sessionStore: {} as never, modelManager: modelManager as never, getConfig: () => undefined })
      .reviewTurn({ conversationId: x.worker.key, channel: 'webchat', chatId: 'test', aborted: false, assistantPlainText: 'Done' });
    expect(modelManager.getModelForSession).not.toHaveBeenCalled();
    expect(new TaskRunRepository().require(x.runId).status).toBe('running');
    finish(x.coordinator); expect(new TaskRunRepository().require(x.runId).status).toBe('waiting');
  });
  it('A10-fetch-url: a public fetch URL can come from persisted host metadata, never an invented replacement', () => {
    const record = { toolCallId: 'fetch', toolName: 'web_fetch', body: 'Actual price 1/hour.', observedAt: 1, url: 'https://example.test/price' };
    expect(bindResearchSources({ ...submission, sources: [{ ...submission.sources[0], url: record.url }] }, [record])[0].url).toBe(record.url);
    expect(bindResearchSources(submission, [record])[0].url).toBe(record.url);
    expect(() => bindResearchSources({ ...submission, sources: [{ ...submission.sources[0], url: 'https://invented.test' }] }, [record])).toThrow(/no matching/);
  });
  it('A11-missing-review: an explicitly required result cannot bypass repair by omitting the evidence tool', () => {
    const x = execution('manual', 'selected');
    finish(x.coordinator); expect(new TaskRunRepository().require(x.runId).status).toBe('waiting');
    expect(new TaskRunRepository().require(x.runId).policySnapshot.continuation.message).toContain('required evidence-linked research result is missing');
  });
  it('A12-fetch-failure: failed fetch text is never eligible evidence even when the tool omitted isError', async () => {
    const x = execution(); appendTranscriptEntry(x.worker.key, { role: 'toolResult', toolCallId: 'failed-fetch', toolName: 'web_fetch',
      content: [{ type: 'text', text: 'Fetch error: unavailable' }], details: { error: 'unavailable', url: 'https://example.test' }, timestamp: Date.now() });
    await expect(submitTaskResearchResult(x.worker.key, 'bad', { ...submission,
      sources: [{ id: 'source', excerpt: 'Fetch error: unavailable' }] }, undefined, review)).rejects.toThrow(/no matching/);
  });
  it('A13-safe-recovery: confirmed read failures allow acceptance repair while unknown effects remain blocked', () => {
    const options = { allowFailedReadTools: new Set(['web_fetch', 'publish_task_result']) };
    const call = { role: 'assistant', content: [{ type: 'toolCall', id: 'call', name: 'web_fetch' }] };
    const failed = { role: 'toolResult', toolCallId: 'call', toolName: 'web_fetch', isError: true };
    expect(canResumeAfterModelFailure([call, failed])).toBe(false);
    expect(canResumeAfterModelFailure([call, failed], options)).toBe(true);
    expect(canResumeAfterModelFailure([call], options)).toBe(false);
    expect(canResumeAfterModelFailure([call, { ...failed, toolName: 'exec_command' }], options)).toBe(false);
  });
  it('resumes failed batch and collaboration reads while holding uncertain collaboration writes', () => {
    const options = { allowFailedReadTools: ACCEPTANCE_REPAIR_READ_TOOLS };
    const call = (name: string, args: object) => ({ role: 'assistant',
      content: [{ type: 'toolCall', id: name, name, arguments: args }] });
    const failure = (name: string) => ({ role: 'toolResult', toolCallId: name, toolName: name, isError: true });
    const batch = [call('data_batch', { operations: [] }), failure('data_batch')];
    const read = call('task_collaboration', { command: 'get', section: 'evidence' });
    const write = call('task_collaboration', { command: 'post', kind: 'question' });
    const materialize = call('task_collaboration', { command: 'get', section: 'source', materialize: true });
    const error = failure('task_collaboration');
    expect(canResumeAfterModelFailure([...batch, read, error], options)).toBe(true);
    expect(canResumeAfterModelFailure([...batch, read], options)).toBe(false);
    expect(canResumeAfterModelFailure([...batch, write, error], options)).toBe(false);
    expect(canResumeAfterModelFailure([...batch, materialize, error], options)).toBe(false);
    expect(canResumeAfterModelFailure([...batch, error], options)).toBe(false);
  });
  it('A14-counts: rejects the observed mistaken nine/eight acceptance summary for a ten/nine result', async () => {
    const x = execution(); const result = await submitTaskResearchResult(x.worker.key, 'review', submission, undefined, review);
    const research = { ...result, checks: Array.from({ length: 10 }, (_, index) => ({ criterionIndex: index, criterion: `Criterion ${index}`,
      status: index === 9 ? 'unverified' as const : 'passed' as const, claimIds: ['price'], note: 'Fixture' })) };
    const packet = { report: 'Data is ready; one process constraint remains unverified.', delivery: { outcome: { research } } } as PersonalReplyPacket;
    expect(() => parsePersonalReplyDraft('九项验收中八项已通过。', packet)).toThrow(/counts/);
    expect(parsePersonalReplyDraft('十项验收中九项已通过。', packet)).toContain('十项');
    expect(parsePersonalReplyDraft('数据与文件已返回，一项过程约束尚未核实。', packet)).toContain('尚未核实');
  });
  it('A15-amendment: targeted repair preserves prior evidence and explicitly retires obsolete claims', async () => {
    const x = execution(); const previous = await submitTaskResearchResult(x.worker.key, 'review', submission, undefined, review);
    const amendment = { mode: 'amend' as const, sources: [{ id: 'new', excerpt: 'New output' }],
      claims: [{ id: 'new-claim', statement: 'New file is ready', kind: 'fact' as const, sourceIds: ['new'] }] };
    const merged = mergeResearchSubmission(amendment, previous);
    expect(merged.claims.map(claim => claim.id)).toEqual(['price', 'new-claim']);
    expect(merged.sources.find(source => source.id === 'source')?.toolCallId).toBe('read');
    expect(mergeResearchSubmission({ ...amendment, retireClaimIds: ['price'] }, previous).claims.map(claim => claim.id)).toEqual(['new-claim']);
    expect(() => mergeResearchSubmission({ ...amendment, retireClaimIds: ['unknown'] }, previous)).toThrow(/unknown claim/);
  });
  it('A16-circular-plan: model planning cannot require its own pending review as acceptance proof', () => {
    const plan = parseTaskContractResponse(JSON.stringify({ objective: 'Research', expectedOutputs: ['report.md'],
      acceptanceCriteria: ['Report prices with sources', '检查 publish_task_result 返回的逐项验收结果', '报告说明 publish_task_result 的参数与返回结构'] }));
    expect(plan?.acceptanceCriteria).toEqual(['Report prices with sources', '报告说明 publish_task_result 的参数与返回结构']);
  });
  it('A17-retention: an omitted mode on a later publication retains earlier primary evidence', async () => {
    const x = execution(); await submitTaskResearchResult(x.worker.key, 'first', submission, undefined, review);
    appendTranscriptEntry(x.worker.key, { role: 'toolResult', toolCallId: 'new-read', toolName: 'read_file',
      content: [{ type: 'text', text: 'New evidence present.' }], timestamp: Date.now() });
    const result = await submitTaskResearchResult(x.worker.key, 'second', { sources: [{ id: 'new-source', excerpt: 'New evidence present.' }],
      claims: [{ id: 'new-claim', statement: 'New evidence present.', kind: 'fact', sourceIds: ['new-source'] }] }, undefined,
      async () => ({ claims: [{ id: 'price', support: 'supported', note: 'Original evidence retained' },
        { id: 'new-claim', support: 'supported', note: 'New evidence matched' }], checks: [{ criterionIndex: 0, status: 'passed', claimIds: ['price'], note: 'Original price remains checked' }] }));
    expect(result.claims.map(claim => claim.id)).toEqual(['price', 'new-claim']);
    expect(result.sources.find(source => source.id === 'source')?.toolCallId).toBe('read');
  });
});
