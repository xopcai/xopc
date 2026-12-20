import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { verifiedTaskCheckIds, type TaskResearchResult, type TurnOutcomeDeliverable } from '@xopcai/gateway-contract';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { seedTestDatabase } from '../../../test/sqlite-fixture.js';
import { createConversation } from '../../storage/sqlite/conversation-repository.js';
import { closeXopcDatabase, openXopcDatabase, resetXopcDatabaseSingletonForTest } from '../../storage/sqlite/index.js';
import { appendTranscriptEntry } from '../../storage/sqlite/transcript-repository.js';
import { getSqliteDatabase } from '../../storage/sqlite/transaction.js';
import { parseAssistantReplyDraft, type AssistantReplyPacket } from '../../assistant/reply-composer.js';
import { TaskApplicationService } from '../task-application-service.js';
import { TaskConversationRepository } from '../task-conversation-repository.js';
import { TaskRunCoordinator } from '../task-run-coordinator.js';
import { TaskRunRepository } from '../task-run-repository.js';
import { TaskResultDeliveryRepository } from '../task-result-delivery-repository.js';
import { createTaskCollaborationTool } from '../../agent/tools/task-collaboration-tool.js';
import { TaskCollaborationRepository } from '../task-collaboration-repository.js';
import { defineTaskContract } from '../task-contract-definition.js';
import { saveMediaBuffer } from '../../media/store.js';
import { applyResearchReview, bindResearchSources, currentTaskResearchResult, submitTaskResearchResult, type ResearchReviewer } from '../task-research-result.js';

const input = { sources: [{ id: 'official', excerpt: 'Price is 1.00 per hour.' }],
  claims: [{ id: 'price', statement: 'Price is 1.00 per hour.', kind: 'fact' as const, sourceIds: ['official'] }] };
const tools = [{ toolCallId: 'read-1', toolName: 'web_fetch', body: 'https://example.test/pricing\nPrice is 1.00 per hour.', observedAt: 1 }];
const seedResult = (): TaskResearchResult => ({ version: 1, contractVersion: 1, instructionSequence: 0,
  sources: bindResearchSources(input, tools), claims: input.claims.map(claim => ({ ...claim, support: 'unreviewed' })), checks: [], review: 'unavailable' });

describe('personal research benchmark v1', () => {
  let root: string;
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'xopc-research-result-'));
    vi.stubEnv('XOPC_STATE_DIR', root); resetXopcDatabaseSingletonForTest();
    seedTestDatabase(join(root, 'xopc.db')); openXopcDatabase({ path: join(root, 'xopc.db') });
  });
  afterEach(() => { closeXopcDatabase(); resetXopcDatabaseSingletonForTest(); vi.unstubAllEnvs(); rmSync(root, { recursive: true, force: true }); });

  function execution(criteria = ['Use the official hourly rate', 'Cite the source'], expectedOutputs = ['Conclusion']) {
    const main = createConversation({ agentId: 'main' });
    const worker = createConversation({ agentId: 'worker' });
    const task = new TaskApplicationService().create({ idempotencyKey: main.key, title: 'Price research',
      originConversationId: main.key, contract: { objective: 'Research price', expectedOutputs,
        acceptanceCriteria: criteria, constraints: [], approvalRequired: [],
        assumptions: [], risks: [], acceptancePolicy: 'manual', outputDestinations: [] }, dependencies: [], context: [], authorityGrants: [],
      activation: { mode: 'start', executor: { kind: 'agent', agentId: 'worker' } } });
    if (!task.ok || !task.runId) throw new Error('Expected run');
    new TaskConversationRepository().activateExecutionSession({ taskId: task.model.task.id, conversationId: worker.key,
      agentId: 'worker', runId: task.runId });
    const coordinator = TaskRunCoordinator.start({ runId: task.runId, fallbackObjective: 'Research price', context: {
      runId: task.runId, conversationId: worker.key, agentId: 'worker', taskId: task.model.task.id, origin: 'task', channel: 'webchat', triggerKind: 'user' } })!;
    appendTranscriptEntry(worker.key, { role: 'toolResult', toolCallId: 'read-1', toolName: 'web_fetch',
      content: [{ type: 'text', text: tools[0].body }], isError: false, timestamp: Date.now() });
    return { main, worker, runId: task.runId, taskId: task.model.task.id, coordinator };
  }
  const reviewer: ResearchReviewer = async ({ criteria }) => ({ claims: [{ id: 'price', support: 'supported', note: 'The quote supports the exact hourly rate.' }],
    checks: criteria.map((_criterion, criterionIndex) => ({ criterionIndex, status: 'passed', claimIds: ['price'], note: 'Supported by the observed source.' })) });

  it('R01-source: binds actual tool provenance and a stable source snapshot', () => {
    const sources = bindResearchSources({ ...input, sources: [{ ...input.sources[0], url: 'https://example.test/pricing' }] }, tools);
    expect(sources[0]).toMatchObject({ toolCallId: 'read-1', toolName: 'web_fetch', observedAt: 1 });
    expect(sources[0].snapshotHash).toMatch(/^[a-f0-9]{64}$/);
    expect(bindResearchSources({ ...input, sources: [{ id: 'files', excerpt: '3 artifacts published' }] },
      [{ ...tools[0], toolName: 'publish_artifacts', body: '3 artifacts published: report.md, reproduce.mjs, monthly.csv' }])[0].toolName).toBe('publish_artifacts');
  });
  it('R02-fabricated-quote: rejects excerpts not present in actual reads', () => {
    expect(() => bindResearchSources({ ...input, sources: [{ id: 'fake', excerpt: 'Price is 9.00 per hour.' }] }, tools)).toThrow(/no matching/);
  });
  it('host ranges require the actual successful read and keep claim evidence exact', () => {
    const body = '😀\nassert.equal(value, "month,total\\n2026-01,150\\n");';
    const records = [{ toolCallId: 'read-script', toolName: 'read_file', body, observedAt: 1 }];
    const source = { id: 'script', toolCallId: 'read-script', excerptRange: { start: 2, end: Array.from(body).length } };
    expect(bindResearchSources({ ...input, sources: [source] }, records)[0].excerpt)
      .toBe('assert.equal(value, "month,total\\n2026-01,150\\n");');
    expect(() => bindResearchSources({ ...input, sources: [{ ...source, toolCallId: 'invented' }] }, records)).toThrow(/source_quote_mismatch/);
    expect(() => bindResearchSources({ ...input, sources: [{ ...source, excerptRange: { start: 0, end: 9999 } }] }, records)).toThrow(/Evidence range/);
  });
  it('rejects the stage C command/output splice and recovers with one observed excerpt', () => {
    const records = [{ toolCallId: 'script-call', toolName: 'exec_command',
      body: 'Fixture files verified\nEXIT_CODE=0', observedAt: 1 }];
    const source = { id: 'script', toolCallId: 'script-call',
      excerpt: 'node reproduce.mjs; echo "EXIT_CODE=$?"\nFixture files verified\nEXIT_CODE=0' };
    let failure;
    try { bindResearchSources({ ...input, sources: [source] }, records); } catch (error) { failure = JSON.parse((error as Error).message); }
    expect(failure.code).toBe('source_quote_mismatch');
    expect(failure.failures[0].observedExcerpt).toBe('Fixture files verified');
    expect(bindResearchSources({ ...input, sources: [{ ...source, excerpt: failure.failures[0].observedExcerpt }] }, records)[0].toolCallId).toBe('script-call');
  });
  it('R03-fabricated-url: rejects an invented URL even with a genuine quote', () => {
    expect(() => bindResearchSources({ ...input, sources: [{ ...input.sources[0], url: 'https://invented.test' }] }, tools)).toThrow(/no matching/);
  });
  it('reports all observed source failures together with real IDs rather than prompting blind retries', () => {
    const submission = { ...input, sources: [
      { id: 'copy', toolCallId: 'exec_command:cp-cmp-sha256', excerpt: 'CMP_OK' },
      { id: 'run', toolCallId: 'command-run-id', excerpt: 'Fixture files verified\nEXIT=0' },
      { id: 'future-reply', excerpt: '已完成交付。已发布文件（恰好三个）' },
    ] };
    const records = [ { toolCallId: 'call_00_copy', toolName: 'exec_command', body: 'CMP_OK\nsha256 report.md', observedAt: 1 },
      { toolCallId: 'call_00_verify', toolName: 'exec_command', body: 'Fixture files verified\nEXIT=0\nLog: /tmp/log', observedAt: 2 } ];
    let failure;
    try { bindResearchSources(submission, records); } catch (error) { failure = JSON.parse((error as Error).message); }
    expect(failure.code).toBe('source_quote_mismatch');
    expect(failure.failures).toEqual([
      { sourceId: 'copy', reason: 'incorrect_tool_call_id', matchingToolCallIds: ['call_00_copy'] },
      { sourceId: 'run', reason: 'incorrect_tool_call_id', matchingToolCallIds: ['call_00_verify'] },
      { sourceId: 'future-reply', reason: 'excerpt_or_url_not_observed', matchingToolCallIds: [] },
    ]);
    expect(bindResearchSources({ ...input, sources: [{ id: 'run', excerpt: 'Fixture files verified\nEXIT=0', toolCallId: 'call_00_verify' }] }, records)[0].toolCallId).toBe('call_00_verify');
  });
  it('repairs a real non-contiguous publication excerpt by suggesting one observed sentence without accepting the splice', () => {
    const body = 'report.md exists\nsource-report.md exists\nHASHES VERIFIED\nLog: /tmp/read.log\n\nArtifacts: 3 published.';
    const records = [{ toolCallId: 'call_actual', toolName: 'exec_command', body, observedAt: 1 }];
    const source = { id: 'publication', toolCallId: 'call_actual', excerpt: 'report.md exists\nArtifacts: 3 published.' };
    let failure;
    try { bindResearchSources({ ...input, sources: [source] }, records); } catch (error) { failure = JSON.parse((error as Error).message); }
    expect(failure.failures[0]).toMatchObject({ sourceId: 'publication', observedToolCallId: 'call_actual', observedExcerpt: 'Artifacts: 3 published.' });
    const repaired = bindResearchSources({ ...input, sources: [{ ...source, excerpt: failure.failures[0].observedExcerpt }] }, records);
    expect(repaired[0].excerpt).toBe('Artifacts: 3 published.');
    expect(repaired[0].snapshotHash).toMatch(/^[a-f0-9]{64}$/);
  });
  it('exposes exact persisted successful evidence without laundering acknowledgements, failed commands or reviews', async () => {
    const { worker } = execution();
    for (const [toolCallId, toolName, details, isError] of [
      ['failed-command', 'exec_command', { exitCode: 1 }, false],
      ['pending-command', 'exec_command', { status: 'running' }, false],
      ['pending-job', 'managed_job', { status: 'running', exitCode: null }, false],
      ['failed-job', 'managed_job', { status: 'failed', exitCode: 1 }, false],
      ['cancelled-job', 'managed_job', { status: 'cancelled', exitCode: 0 }, false],
      ['job-directory', 'managed_job', {}, false],
      ['made-up-progress', 'task_collaboration', {}, false],
      ['earlier-review', 'publish_task_result', {}, false],
      ['failed-read', 'read_file', {}, true],
    ] as const) appendTranscriptEntry(worker.key, { role: 'toolResult', toolCallId, toolName, details,
      content: [{ type: 'text', text: 'Do not accept this as evidence' }], isError, timestamp: Date.now() });
    const tool = createTaskCollaborationTool({ getCurrentConversationId: () => worker.key, getCurrentAgentId: () => 'worker' });
    const listing = JSON.parse((await tool.execute('list', { command: 'get', section: 'evidence' })).content[0].text);
    expect(listing.items.map(item => item.toolCallId)).toEqual(['read-1']);
    const read = JSON.parse((await tool.execute('read', { command: 'get', section: 'evidence', toolCallId: 'read-1' })).content[0].text);
    expect(read.text).toBe(tools[0].body);
    await expect(tool.execute('foreign-read', { command: 'get', section: 'evidence', toolCallId: 'other-task-call' })).rejects.toThrow('not found');
    const result = await submitTaskResearchResult(worker.key, 'result', { ...input, sources: [{ ...input.sources[0], toolCallId: read.toolCallId }] }, undefined, reviewer);
    expect(result.sources[0].toolCallId).toBe('read-1');
  });
  it('binds a yielded command to its persisted successful managed-job completion without reexecution', async () => {
    const { worker } = execution();
    appendTranscriptEntry(worker.key, { role: 'toolResult', toolCallId: 'job-complete', toolName: 'managed_job',
      details: { status: 'success', exitCode: 0, id: 'command-id' },
      content: [{ type: 'text', text: 'Completed exact verification' }], isError: false, timestamp: Date.now() });
    const tool = createTaskCollaborationTool({ getCurrentConversationId: () => worker.key, getCurrentAgentId: () => 'worker' });
    const listing = JSON.parse((await tool.execute('list-jobs', { command: 'get', section: 'evidence' })).content[0].text);
    expect(listing.items.map(item => item.toolCallId)).toContain('job-complete');
  });

  it('reuses persisted image generation and visual observations for acceptance without regenerating', async () => {
    const { worker } = execution(['The image shows a complete kitten on a beach']);
    for (const [toolCallId, toolName, text, details] of [
      ['generated', 'image_generation', 'Generated and published 1 image.', {}],
      ['inspected', 'image', 'A complete kitten dances on a beach, centered with all paws visible.', { image: '/worker/kitten.jpg' }],
      ['failed-vision', 'image', 'Image inspection failed.', { error: 'vision_failed' }],
      ['failed-generation', 'image_generation', 'Image generation failed.', { error: 'generation_failed' }],
    ] as const) appendTranscriptEntry(worker.key, { role: 'toolResult', toolCallId, toolName,
      content: [{ type: 'text', text }], details, isError: false, timestamp: Date.now() });
    const tool = createTaskCollaborationTool({ getCurrentConversationId: () => worker.key, getCurrentAgentId: () => 'worker' });
    const listing = JSON.parse((await tool.execute('image-evidence', { command: 'get', section: 'evidence' })).content[0].text);
    expect(listing.items.map(item => item.toolCallId)).toEqual(['read-1', 'generated', 'inspected']);
    const read = JSON.parse((await tool.execute('image-observation', { command: 'get', section: 'evidence', toolCallId: 'inspected' })).content[0].text);
    const review = vi.fn<ResearchReviewer>(async () => ({ claims: [{ id: 'appearance', support: 'supported', note: 'Supported by the visual observation.' }],
      checks: [{ criterionIndex: 0, status: 'passed', claimIds: ['appearance'], note: 'The visual observation describes the complete subject and scene.' }] }));
    const result = await submitTaskResearchResult(worker.key, 'image-result', {
      sources: [{ id: 'vision', toolCallId: read.toolCallId, excerpt: read.text }],
      claims: [{ id: 'appearance', statement: 'The image shows a complete kitten on a beach.', kind: 'fact', sourceIds: ['vision'] }],
    }, undefined, review);
    expect(result.sources[0]).toMatchObject({ toolName: 'image', toolCallId: 'inspected', excerpt: read.text });
    expect(result.checks[0].status).toBe('passed');
    expect(review).toHaveBeenCalledOnce();
  });
  it('reads host-persisted nested outputs even when sandbox output was omitted or failed', async () => {
    const { worker } = execution();
    for (const [id, isError, details] of [
      ['nested/1', false, { url: 'https://example.test/pricing' }],
      ['nested/2', true, {}], ['nested/3', false, { status: 'failed' }],
    ] as const) appendTranscriptEntry(worker.key, { type: 'custom', customType: 'codemode-tool-result',
      data: { parentToolCallId: 'nested', toolCallId: id, toolName: 'web_fetch', isError, details,
        content: [{ type: 'text', text: 'Price is 1.00 per hour.' }] } });
    appendTranscriptEntry(worker.key, { role: 'toolResult', toolCallId: 'nested', toolName: 'codemode', isError: true,
      content: [{ type: 'text', text: 'Script failed after reads; fabricated quote' }], timestamp: Date.now() });
    const tool = createTaskCollaborationTool({ getCurrentConversationId: () => worker.key, getCurrentAgentId: () => 'worker' });
    const listing = JSON.parse((await tool.execute('list', { command: 'get', section: 'evidence' })).content[0].text);
    expect(listing.items.map(item => item.toolCallId)).toEqual(['read-1', 'nested/1']);
    const read = JSON.parse((await tool.execute('read', { command: 'get', section: 'evidence', toolCallId: 'nested/1' })).content[0].text);
    expect(read.text).toBe('Price is 1.00 per hour.');
    const result = await submitTaskResearchResult(worker.key, 'nested-result', { ...input,
      sources: [{ ...input.sources[0], toolCallId: 'nested/1', url: 'https://example.test/pricing' }] }, undefined, reviewer);
    expect(result.sources[0]).toMatchObject({ toolCallId: 'nested/1', url: 'https://example.test/pricing' });
  });
  it('R04-missing-criterion: omitted reviewer criteria remain unverified while lightweight submissions fast-verify via host', async () => {
    const result = applyResearchReview(seedResult(), { claims: [{ id: 'price', support: 'supported', note: 'Quote supports rate' }], checks: [] }, ['Use hourly units']);
    expect(result.checks[0].status).toBe('unverified');
    const { worker } = execution(defineTaskContract('Research price').acceptanceCriteria);
    const fast = await submitTaskResearchResult(worker.key, 'fast', { finalText: 'Price is 1.00 per hour.' });
    expect(fast.review).toBe('host_verified');
    expect(fast.sources).toHaveLength(1);
    expect(fast.checks.every(check => check.status === 'passed')).toBe(true);
  });
  it('R05-unsupported: self-declared passes cannot bypass unsupported claims', () => {
    const result = applyResearchReview(seedResult(), { claims: [{ id: 'price', support: 'unsupported', note: 'Unit mismatch' }],
      checks: [{ criterionIndex: 0, status: 'passed', claimIds: ['price'], note: 'False pass' }] }, ['Use hourly units']);
    expect(result.checks[0].status).toBe('unverified');
  });
  it('gives coverage review the observed retrieval targets and failed attempts', async () => {
    const { worker } = execution();
    appendTranscriptEntry(worker.key, { role: 'toolResult', toolCallId: 'search-2', toolName: 'web_search',
      content: [{ type: 'text', text: 'Search failed' }], details: { query: 'alternative pricing tiers', status: 'failed' },
      isError: true, timestamp: Date.now() } as never);
    const audit = vi.fn(reviewer);
    await submitTaskResearchResult(worker.key, 'coverage', input, undefined, audit);
    expect(audit.mock.calls[0]?.[0].retrieval).toContainEqual({
      tool: 'web_search', target: 'alternative pricing tiers', outcome: 'failed',
    });
  });

  it('R06-unknown-reference: rejects reviewer references to invented claims', () => {
    expect(() => applyResearchReview(seedResult(), { claims: [], checks: [{ criterionIndex: 0, status: 'passed', claimIds: ['invented'], note: 'False pass' }] }, ['Cite sources']))
      .toThrow(/unknown claim/);
  });
  it('R07-durable: research survives later outcomes and produces per-criterion receipts', async () => {
    const { worker, runId, coordinator } = execution();
    await submitTaskResearchResult(worker.key, 'result-1', input, undefined, reviewer);
    new TaskResultDeliveryRepository().capture(runId, { version: 1, outcomeId: 'later', runId, turnId: runId,
      status: 'succeeded', summary: 'Final text', deliverables: [], evidence: [], createdAt: new Date().toISOString() });
    coordinator.finalize({ status: 'succeeded', summary: 'Result', assistantText: 'Price is 1.00 per hour.' });
    const receipt = new TaskRunRepository().getReceipt(runId)!;
    expect(receipt.verification.checks).toHaveLength(2);
    expect(receipt.verification.status).toBe('passed');
    expect(receipt.evidence[0].provenance).toBe('judge');
    const payload = JSON.parse((getSqliteDatabase().prepare('SELECT payload_json FROM task_result_deliveries WHERE task_run_id = ?').get(runId) as { payload_json: string }).payload_json);
    expect(payload.outcome.research.sources[0].toolCallId).toBe('read-1');
    expect(payload.outcome.research.claims[0].sourceIds).toEqual(['official']);
    expect(payload.outcome.research.review).toBe('model_reviewed');
  });
  it('R08-review-outage: keeps sources but never certifies checks after review failure', async () => {
    const { worker, runId } = execution();
    const result = await submitTaskResearchResult(worker.key, 'result-1', input, undefined, async () => { throw new Error('Fixed outage'); });
    expect(result.review).toBe('unavailable');
    expect(result.checks.every(check => check.status === 'unverified')).toBe(true);
    expect(currentTaskResearchResult(runId)!.sources).toHaveLength(1);
  });
  it('accepts a slow review within budget and cancels at the earlier TaskRun or caller deadline', async () => {
    const { worker, runId } = execution();
    vi.useFakeTimers();
    try {
      const delayed = submitTaskResearchResult(worker.key, 'slow', input, undefined, async args => {
        await new Promise(resolve => setTimeout(resolve, 40_000));
        return reviewer(args);
      });
      await vi.advanceTimersByTimeAsync(40_000);
      expect((await delayed).review).toBe('model_reviewed');

      getSqliteDatabase().prepare('UPDATE task_runs SET timeout_at = ? WHERE run_id = ?').run(Date.now() + 2_000, runId);
      const stopped = vi.fn<ResearchReviewer>().mockImplementation(() => new Promise(() => {}));
      const timedOut = submitTaskResearchResult(worker.key, 'deadline', input, undefined, stopped);
      await vi.advanceTimersByTimeAsync(2_000);
      expect((await timedOut).checks.every(check => check.status === 'unverified')).toBe(true);
      expect(stopped.mock.calls[0]?.[1]?.aborted).toBe(true);

      getSqliteDatabase().prepare('UPDATE task_runs SET timeout_at = NULL WHERE run_id = ?').run(runId);
      const controller = new AbortController();
      const cancelled = submitTaskResearchResult(worker.key, 'cancelled', input, controller.signal, stopped);
      const rejected = expect(cancelled).rejects.toThrow('Caller cancelled');
      controller.abort(new Error('Caller cancelled'));
      await rejected;
    } finally {
      vi.useRealTimers();
    }
  });
  it('reviews the final HTML bytes and records host evidence for structure while keeping source checks strict', async () => {
    const { worker, runId, coordinator } = execution(['HTML 页面包含标题和页脚。', '引用官方价格来源。'], ['report.html']);
    const html = '<!doctype html><html><head><title>Report</title></head><body><h1>Price report</h1><footer>Source coverage</footer></body></html>';
    const saved = await saveMediaBuffer(Buffer.from(html), { bucket: 'outbound', originalFilename: 'report.html', contentType: 'text/html' });
    const artifact: TurnOutcomeDeliverable = {
      artifactId: 'html', title: 'report.html', kind: 'file', location: 'artifact_store', availability: 'available',
      capabilities: ['download'], uri: saved.uri,
    };
    appendTranscriptEntry(worker.key, { role: 'toolResult', toolCallId: 'publish-html', toolName: 'publish_artifacts',
      content: [{ type: 'text', text: 'Published report.html' }], isError: false, timestamp: Date.now(), details: { artifacts: [artifact] } });
    coordinator.captureOutcome({ version: 1, outcomeId: 'html-publication', runId, turnId: runId, status: 'succeeded',
      deliverables: [artifact], evidence: [], createdAt: new Date().toISOString() });
    const result = await submitTaskResearchResult(worker.key, 'html-review', { ...input, finalArtifactIds: ['html'] }, undefined,
      async args => {
        expect(args.artifacts).toEqual([{ title: 'report.html', content: html, contentReviewed: true }]);
        return { claims: [{ id: 'price', support: 'unsupported', note: 'Wrong source' }],
          checks: args.criteria.map((_, criterionIndex) => ({ criterionIndex, status: 'passed', claimIds: [], note: 'No claim linked' })) };
      });
    expect(result.review).toBe('model_reviewed');
    expect(result.checks.map(check => check.status)).toEqual(['passed', 'unverified']);
    // Inspect the terminal receipt after the automatic repair budget is exhausted.
    getSqliteDatabase().prepare("UPDATE task_runs SET retry_policy_json = '{\"maxAttempts\":1}' WHERE run_id = ?").run(runId);
    coordinator.finalize({ status: 'succeeded', summary: 'Published', assistantText: 'Published report.html' });
    const receipt = new TaskRunRepository().getReceipt(runId)!;
    expect(receipt.verification.checks[0].method).toBe('tool_verified');
    expect(verifiedTaskCheckIds(receipt).has(receipt.verification.checks[0].checkId!)).toBe(true);
  });

  it('checks exact reply format and Unicode length without a factual claim for each format check', async () => {
    const { worker } = execution(['回复为纯文本聊天内容，未生成任何文件。', '总篇幅控制在2字以内。', '回复不使用 Markdown。', '核对来源。'], ['chat_reply']);
    const unavailable: ResearchReviewer = async () => { throw new Error('Reviewer unavailable'); };
    const valid = await submitTaskResearchResult(worker.key, 'valid-reply', { ...input, finalText: '好🙂' }, undefined, unavailable);
    expect(valid.checks.map(check => check.status)).toEqual(['passed', 'passed', 'passed', 'unverified']);
    const invalid = await submitTaskResearchResult(worker.key, 'invalid-reply', { ...input, finalText: '**好🙂**' }, undefined, unavailable);
    expect(invalid.checks.map(check => check.status)).toEqual(['passed', 'failed', 'failed', 'unverified']);
  });
  it('R09-stale-direction: rejects a review completed before later user direction', async () => {
    const { worker, taskId, runId } = execution();
    await expect(submitTaskResearchResult(worker.key, 'result-1', input, undefined, async args => {
      new TaskCollaborationRepository().append({ taskId, authorKind: 'user', authorId: 'owner', kind: 'instruction',
        body: 'Use monthly price instead.', idempotencyKey: 'new-direction' });
      return reviewer(args);
    })).rejects.toThrow(/requirements changed/);
    expect(currentTaskResearchResult(runId)).toBeUndefined();
  });
  it('R10-no-research: lists every acceptance item as unverified without a submitted result', () => {
    const { coordinator, runId } = execution();
    coordinator.finalize({ status: 'succeeded', summary: 'Text result', assistantText: 'Unsubstantiated report.' });
    expect(new TaskRunRepository().getReceipt(runId)!.verification.checks.map(check => check.status)).toEqual(['unverified', 'unverified']);
  });
  it('S03-prose: accepts current prose and rejects retired structured drafts', () => {
    const packet = { report: 'Price is uncertain. https://example.test/pricing' } as AssistantReplyPacket;
    expect(parseAssistantReplyDraft('Price is uncertain.', packet)).toBe('Price is uncertain.');
    expect(() => parseAssistantReplyDraft('{"text":"Price is uncertain."}', packet)).toThrow('plain text');
    expect(() => parseAssistantReplyDraft('{"text":', packet)).toThrow();
    expect(() => parseAssistantReplyDraft('Source: https://invented.test', packet)).toThrow(/invented/);
    const research = { ...seedResult(), sources: bindResearchSources({ ...input,
      sources: [{ ...input.sources[0], url: 'https://example.test/pricing' }] }, tools) };
    const cited = { report: 'Evidence is retained in the result envelope.', delivery: { outcome: { research } } } as AssistantReplyPacket;
    expect(parseAssistantReplyDraft('来源：https://example.test/pricing。', cited)).toContain('example.test');
  });
  it('S04-acceptance: rejects an acceptance upgrade with missing evidence', () => {
    const research = { ...seedResult(), checks: [{ criterionIndex: 0, criterion: 'Cite sources', status: 'unverified' as const, claimIds: [], note: 'Missing' }] };
    const packet = { report: '未核实', delivery: { outcome: { research } } } as AssistantReplyPacket;
    expect(() => parseAssistantReplyDraft('全部验收通过。', packet)).toThrow(/upgraded/);
    expect(parseAssistantReplyDraft('报价尚未核实。', packet)).toBe('报价尚未核实。');
    expect(() => parseAssistantReplyDraft('任务已完成并通过验收。', { ...packet, verificationStatus: 'unverified' })).toThrow(/upgraded/);
  });
});
