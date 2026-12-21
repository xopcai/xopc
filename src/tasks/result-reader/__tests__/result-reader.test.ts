import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { TurnOutcome } from '@xopcai/gateway-contract';
import { resultReferenceId, resultReferenceVersion, TASK_RESULT_DELIVERY_TYPE } from '@xopcai/gateway-contract';
import AdmZip from 'adm-zip';
import * as XLSX from 'xlsx';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { seedTestDatabase } from '../../../../test/sqlite-fixture.js';
import { createDelegateTaskTool } from '../../../agent/tools/delegate-task-tool.js';
import { buildResultAgentContext } from '../../../agent/source-context/result-context.js';
import { saveMediaBuffer, resolveMediaBufferPath } from '../../../media/store.js';
import { createConversation } from '../../../storage/sqlite/conversation-repository.js';
import { closeXopcDatabase, openXopcDatabase, resetXopcDatabaseSingletonForTest } from '../../../storage/sqlite/index.js';
import { getSqliteDatabase } from '../../../storage/sqlite/transaction.js';
import { claimNextSessionInput, insertSessionInput } from '../../../storage/sqlite/session-input-repository.js';
import { TaskApplicationService } from '../../task-application-service.js';
import { TaskConversationRepository } from '../../task-conversation-repository.js';
import { TaskRunCoordinator } from '../../task-run-coordinator.js';
import { buildSessionContextForLlm } from '../../../session/session-context-for-llm.js';
import { appendTranscriptEntry, loadTranscriptRowsForSession } from '../../../storage/sqlite/transcript-repository.js';
import { TaskResultDeliveryService } from '../../task-result-delivery-service.js';
import { seedTestAgentCatalog } from '../../../agent-catalog/test-support.js';
import { assistantAgentId } from '../../../assistant/repository.js';
import { extractResult } from '../result-extraction.js';
import { listTaskResults, readTaskResult, resolveTaskResultReference } from '../result-reader.js';

describe('Personal result continuity', () => {
  let root: string;
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'xopc-result-read-'));
    vi.stubEnv('XOPC_STATE_DIR', root);
    resetXopcDatabaseSingletonForTest(); seedTestDatabase(join(root, 'xopc.db')); openXopcDatabase({ path: join(root, 'xopc.db') });
  });
  afterEach(async () => {
    closeXopcDatabase(); resetXopcDatabaseSingletonForTest(); vi.unstubAllEnvs(); rmSync(root, { recursive: true, force: true });
  });

  async function result(text: string | undefined, file?: { text: string; name: string; mime: string }) {
    const main = createConversation({ agentId: assistantAgentId('local-owner'), customData: { assistant: true } });
    const worker = createConversation({ agentId: 'worker' });
    const created = new TaskApplicationService().create({ idempotencyKey: main.key, title: 'Versioned work', priority: 'normal',
      locale: 'zh', originConversationId: main.key,
      contract: { objective: 'Produce work', expectedOutputs: [], acceptanceCriteria: [], constraints: [], approvalRequired: [],
        assumptions: [], risks: [], acceptancePolicy: 'manual', outputDestinations: [] }, dependencies: [], context: [], authorityGrants: [],
      activation: { mode: 'start', executor: { kind: 'agent', agentId: 'worker' } } });
    if (!created.ok || !created.runId) throw new Error('Expected run');
    const taskId = created.model.task.id;
    new TaskConversationRepository().activateExecutionSession({ taskId, conversationId: worker.key, agentId: 'worker', runId: created.runId });
    const coordinator = TaskRunCoordinator.start({ runId: created.runId, fallbackObjective: 'Produce work',
      context: { runId: created.runId, conversationId: worker.key, agentId: 'worker', taskId, channel: 'webchat', origin: 'task', triggerKind: 'user' } })!;
    const media = file ? await saveMediaBuffer(Buffer.from(file.text), { bucket: 'outbound', originalFilename: file.name, contentType: file.mime }) : undefined;
    const outcome: TurnOutcome = { version: 1, outcomeId: `outcome:${created.runId}`, runId: created.runId, turnId: created.runId,
      status: 'succeeded', summary: 'Summary only', evidence: [], createdAt: new Date().toISOString(), deliverables: media ? [{
        artifactId: media.id, title: file!.name, kind: 'document', location: 'artifact_store', availability: 'available',
        capabilities: ['download'], uri: media.uri, mimeType: file!.mime, sizeBytes: media.size }] : [] };
    coordinator.captureOutcome(outcome);
    coordinator.finalize({ status: 'succeeded', summary: 'Summary only', assistantText: text ?? 'Summary only' });
    const row = getSqliteDatabase().prepare('SELECT delivery_id FROM task_result_deliveries WHERE conversation_id = ?').get(main.key)!;
    return { conversationId: main.key, resultId: String(row.delivery_id), sourceId: media?.id, media, taskId };
  }
  async function ready(conversationId: string, input: Parameters<typeof readTaskResult>[1]) {
    for (let n = 0; n < 100; n++) {
      const value = await readTaskResult(conversationId, input);
      if (value.status !== 'preparing') return value;
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    throw new Error('Preparation did not finish');
  }

  it('scopes a list call carrying a result ID to that exact result', async () => {
    const prior = await result('Retained report');
    const tool = createDelegateTaskTool({
      getCurrentConversationId: () => prior.conversationId,
      getCurrentAgentId: () => assistantAgentId('local-owner'),
    });
    const response = await tool.execute('targeted-result', { command: 'read_result', resultAction: 'list', resultId: prior.resultId });
    const content = JSON.parse((response.content[0] as { text: string }).text);
    expect(content).toMatchObject({ resultId: prior.resultId, body: { sourceId: 'body' } });
    expect(content.items).toBeUndefined();
    await expect(tool.execute('missing-result', { command: 'read_result', resultAction: 'list', resultId: 'unknown-result' })).rejects.toThrow('unavailable');
  });

  it('retains full reports, finds facts beyond the chat excerpt, and reads all Unicode ranges without loss', async () => {
    const text = '# 一\n' + '中文😀内容\n'.repeat(4000) + '\n## 第三节\n确认代码：PINE-735；结论需要保留限制。';
    const r = await result(text);
    expect(listTaskResults(r.conversationId).items[0]?.resultId).toBe(r.resultId);
    const directory = await ready(r.conversationId, { command: 'get', resultId: r.resultId, sourceId: 'body' });
    expect(directory.status).toBe('ready');
    expect(directory.sections).toEqual(expect.arrayContaining([expect.objectContaining({ title: '第三节' })]));
    const found = await readTaskResult(r.conversationId, { command: 'search', resultId: r.resultId, query: '确认代码' });
    expect(JSON.stringify(found)).toContain('PINE-735');
    let cursor: string | undefined;
    let full = '';
    do {
      const page = await readTaskResult(r.conversationId, { command: 'read', resultId: r.resultId, cursor, limit: 317,
        revision: String(directory.revision) });
      full += page.text; cursor = page.nextCursor as string | undefined;
    } while (cursor);
    expect(full).toBe(text);
    const section = await readTaskResult(r.conversationId, { command: 'read', resultId: r.resultId, sectionId: '2' });
    expect(section.text).toContain('PINE-735');
    expect(section.complete).toBe(false); expect(section.rangeComplete).toBe(true);
  }, 15000);

  it('pages dense literal matches with Unicode offsets and supports cancellation', async () => {
    const r = await result('İ😀a+b 新😀A+B ' + 'a+b'.repeat(20000));
    const input = { command: 'search' as const, resultId: r.resultId, query: 'a+b', limit: 2 };
    const first = await readTaskResult(r.conversationId, input);
    expect(first).toMatchObject({ complete: false, items: [{ offset: 2 }, { offset: 8 }] });
    const second = await readTaskResult(r.conversationId, { ...input, cursor: String(first.nextCursor) });
    expect(second).toMatchObject({ items: [{ offset: 12 }, { offset: 15 }] });
    await expect(readTaskResult(r.conversationId, { ...input, signal: AbortSignal.abort() })).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('merges concurrent large file reads and checks the revision again on the next page', async () => {
    const r = await result('File', { text: 'keyword '.repeat(131072), name: 'report.txt', mime: 'text/plain' });
    const input = { command: 'search' as const, resultId: r.resultId, sourceId: r.sourceId, query: 'keyword', limit: 1 };
    const pages = await Promise.all(Array.from({ length: 8 }, () => readTaskResult(r.conversationId, input)));
    expect(pages.every(page => page.status === 'ready' && page.nextCursor === pages[0]!.nextCursor)).toBe(true);
    const cursor = String(pages[0]!.nextCursor);
    expect(await readTaskResult(r.conversationId, { ...input, cursor })).toMatchObject({ items: [{ offset: 8 }] });
    writeFileSync(resolveMediaBufferPath(r.media!.id, 'outbound'), 'another keyword');
    await expect(readTaskResult(r.conversationId, { ...input, cursor })).rejects.toThrow(/different result/);
  });

  it('reads published files instead of a mutable workspace path and rejects cross-chat references, cursor reuse and changed bytes', async () => {
    const r = await result('Short explanation', { text: '# File\n' + 'data\n'.repeat(5000) + 'TAIL-EVIDENCE', name: 'report.md', mime: 'text/markdown' });
    await new TaskResultDeliveryService().drain(() => {});
    const stranger = createConversation({ agentId: assistantAgentId('local-owner'), customData: { assistant: true } });
    await expect(readTaskResult(stranger.key, { command: 'read', resultId: r.resultId, sourceId: r.sourceId })).rejects.toThrow('unavailable');
    const page = await ready(r.conversationId, { command: 'read', resultId: r.resultId, sourceId: r.sourceId, limit: 100 });
    expect(page.status).toBe('ready');
    await expect(readTaskResult(r.conversationId, { command: 'read', resultId: r.resultId, cursor: String(page.nextCursor) })).rejects.toThrow('different result');
    await expect(readTaskResult(r.conversationId, { command: 'read', resultId: r.resultId, sourceId: r.sourceId, revision: 'wrong' })).rejects.toThrow('revision changed');
    const delivery = resolveTaskResultReference(r.conversationId, r.resultId);
    const ref = resultReferenceId(r.resultId, r.sourceId);
    expect(buildResultAgentContext(r.conversationId, ref, resultReferenceVersion(delivery))?.text).toContain(r.sourceId);
    expect(buildResultAgentContext(stranger.key, ref)).toBeNull();
    expect(buildResultAgentContext(r.conversationId, ref, 'wrong')).toBeNull();
    writeFileSync(resolveMediaBufferPath(r.media!.id, 'outbound'), 'changed');
    expect(await readTaskResult(r.conversationId, { command: 'read', resultId: r.resultId, sourceId: r.sourceId })).toMatchObject({ status: 'unavailable' });
  }, 15000);

  it('returns the displayed result baseline for an implicit follow-up even with other open work', async () => {
    seedTestAgentCatalog({ agents: [{ id: 'worker', enabled: true }] });
    const prior = await result('Retained report');
    const tool = createDelegateTaskTool({ getCurrentConversationId: () => prior.conversationId,
      getCurrentAgentId: () => assistantAgentId('local-owner'), dispatchTaskRuns: vi.fn() });
    for (const objective of ['Plan the workshop', 'Organize the directory']) {
      await tool.execute(objective, { command: 'submit', objective, description: objective });
    }
    const delivery = resolveTaskResultReference(prior.conversationId, prior.resultId);
    const shownAt = Date.now();
    appendTranscriptEntry(prior.conversationId, { role: 'custom', customType: TASK_RESULT_DELIVERY_TYPE,
      details: delivery, content: 'Retained report', display: true, timestamp: shownAt });
    const clock = vi.spyOn(Date, 'now').mockReturnValue(shownAt + 100);
    try {
      insertSessionInput({ id: 'referential-input', conversationId: prior.conversationId, clientMessageId: 'follow-up',
        requestedDelivery: 'next', effectiveDelivery: 'next', status: 'queued',
        content: 'Extend the previous one to the full quarter.', origin: { type: 'system', source: 'cli' } });
    } finally { clock.mockRestore(); }
    claimNextSessionInput(prior.conversationId, 'follow-up-run');

    const response = await tool.execute('continue', { command: 'follow_up', taskId: prior.taskId,
      taskReference: 'the previous one', instruction: 'Extend the scope to the full quarter.' });
    expect(JSON.parse((response.content[0] as { text: string }).text)).toMatchObject({
      ok: true, taskId: prior.taskId,
    });
  });

  it('keeps escaped tool output within budget and recovers a prepared result after restart', async () => {
    const r = await result('"\\\n'.repeat(10000));
    await ready(r.conversationId, { command: 'read', resultId: r.resultId });
    closeXopcDatabase(); resetXopcDatabaseSingletonForTest(); openXopcDatabase({ path: join(root, 'xopc.db') });
    const tool = createDelegateTaskTool({
      getCurrentConversationId: () => r.conversationId,
      getCurrentAgentId: () => assistantAgentId('local-owner'),
    });
    const value = await tool.execute('read', { command: 'read_result', resultAction: 'read', resultId: r.resultId, limit: 4000 });
    const output = (value.content[0] as { text: string }).text;
    expect(output.length).toBeLessThanOrEqual(8000);
    expect(JSON.parse(output).nextCursor).toBeTruthy();
    getSqliteDatabase().prepare('DELETE FROM sessions WHERE conversation_id = ?').run(r.conversationId);
    await expect(readTaskResult(r.conversationId, { command: 'read', resultId: r.resultId })).rejects.toThrow('unavailable');
    expect(getSqliteDatabase().prepare('SELECT count(*) AS n FROM task_result_search').get()?.n).toBe(0);
  }, 15000);

  it('provides an explicit full-result lookup in the LLM history while keeping the projection small', async () => {
    const r = await result('first '.repeat(1000) + 'SECRET-TAIL', { text: '# result', name: 'result.md', mime: 'text/markdown' });
    await new TaskResultDeliveryService().drain(() => {});
    const history = JSON.stringify(buildSessionContextForLlm(loadTranscriptRowsForSession(r.conversationId)));
    expect(history).toContain('projection is an excerpt'); expect(history).toContain(r.resultId); expect(history).not.toContain('SECRET-TAIL');
  });

  it('extracts Office parts, slide numbers and spreadsheet formulas with honest limitations', async () => {
    const zip = new AdmZip();
    zip.addFile('word/document.xml', Buffer.from('<w:document xmlns:w="w"><w:body><w:p><w:r><w:t>第一段</w:t></w:r></w:p><w:p><w:r><w:t>第二段 &amp; 735</w:t></w:r></w:p></w:body></w:document>'));
    const path = join(root, 'work.docx'); writeFileSync(path, zip.toBuffer());
    const doc = await extractResult({ file: path, title: 'work.docx' });
    expect(doc).toMatchObject({ unsupported: false, text: '第一段\n第二段 & 735', sections: [expect.objectContaining({ locator: { kind: 'paragraph', paragraph: 1 } }), expect.anything()] });
    const slides = new AdmZip();
    for (const n of [10, 2, 1]) slides.addFile(`ppt/slides/slide${n}.xml`, Buffer.from(`<a:p xmlns:a="a"><a:t>slide-${n}</a:t></a:p>`));
    const slidePath = join(root, 'work.pptx'); writeFileSync(slidePath, slides.toBuffer());
    expect(await extractResult({ file: slidePath, title: 'work.pptx' })).toMatchObject({ unsupported: false, text: 'slide-1\nslide-2\nslide-10' });
    const book = XLSX.utils.book_new(); const sheet = XLSX.utils.aoa_to_sheet([['Month', 'Total'], ['Jan', 150], ['Feb', 210]]);
    sheet.B4 = { t: 'n', f: 'SUM(B2:B3)', v: 360 }; sheet['!ref'] = 'A1:B4'; XLSX.utils.book_append_sheet(book, sheet, 'Sales');
    const table = join(root, 'work.xlsx'); writeFileSync(table, XLSX.write(book, { type: 'buffer', bookType: 'xlsx' }));
    const extracted = await extractResult({ file: table, title: 'work.xlsx' });
    expect(JSON.stringify(extracted)).toContain('SUM(B2:B3)'); expect(JSON.stringify(extracted)).toContain('not recalculated');
  });

  it('serves concurrent cold artifact reads directly on demand without worker queues', async () => {
    const r = await result('Ready', { text: '# Shared\nConcurrent source', name: 'shared.md', mime: 'text/markdown' });
    const responses = await Promise.all(Array.from({ length: 8 }, () => readTaskResult(r.conversationId,
      { command: 'read', resultId: r.resultId, sourceId: r.sourceId })));
    for (const response of responses) {
      expect(response).toMatchObject({ status: 'ready', text: '# Shared\nConcurrent source' });
    }
  }, 15000);

  it('extracts actual PDF page text and reports visual limitations', async () => {
    const contents = 'BT /F1 12 Tf 72 720 Td (PDF-PAGE-735) Tj ET';
    const objects = [
      '<< /Type /Catalog /Pages 2 0 R >>',
      '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
      '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
      '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
      `<< /Length ${contents.length} >>\nstream\n${contents}\nendstream`,
    ];
    let pdf = '%PDF-1.4\n'; const offsets = [0];
    objects.forEach((value, index) => { offsets.push(Buffer.byteLength(pdf)); pdf += `${index + 1} 0 obj\n${value}\nendobj\n`; });
    const xref = Buffer.byteLength(pdf);
    pdf += `xref\n0 6\n0000000000 65535 f \n${offsets.slice(1).map(offset => `${String(offset).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
    const path = join(root, 'work.pdf'); writeFileSync(path, pdf);
    const extracted = await extractResult({ file: path, title: 'work.pdf' });
    expect(extracted).toMatchObject({ unsupported: false, text: expect.stringContaining('PDF-PAGE-735'),
      sections: [expect.objectContaining({ locator: { kind: 'page', page: 1 } })] });
    expect(JSON.stringify(extracted)).toContain('not verified');
  });
});
