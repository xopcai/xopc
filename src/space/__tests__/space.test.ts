import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { randomUUID } from 'node:crypto';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TaskResultDelivery, TurnOutcome } from '@xopcai/gateway-contract';

import { deleteMediaUris } from '../../media/session-references.js';
import { resolveMediaBufferPath, saveMediaBuffer } from '../../media/store.js';
import { createConversation } from '../../storage/sqlite/conversation-repository.js';
import { closeXopcDatabase, openXopcDatabase, getSqliteDatabase } from '../../storage/sqlite/index.js';
import { appendTranscriptEntry } from '../../storage/sqlite/transcript-repository.js';
import { archiveSpaceGeneratedMedia, archiveSpaceTaskDelivery } from '../ingest.js';
import { changeSpaceItem, findSavedSpaceRepliesByEntryIds, findSpaceArtifact, findSpaceTaskDelivery, getSpaceItem, listSpaceItems, purgeSpaceItem, readSpaceContent, saveSpaceReply, saveSpaceVersion } from '../repository.js';
import { SpaceWorker } from '../worker.js';

function pdfWithText(text: string): Buffer {
  const content = `BT /F1 12 Tf 30 60 Td (${text}) Tj ET`;
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 100] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
  ];
  let pdf = '%PDF-1.4\n';
  const offsets = objects.map((object, index) => {
    const offset = pdf.length;
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
    return String(offset).padStart(10, '0') + ' 00000 n \n';
  });
  return Buffer.from(pdf + `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.join('')}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${pdf.length}\n%%EOF\n`);
}

describe('Space', () => {
  let dir: string;
  let conversationId: string;
  let worker: SpaceWorker | undefined;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'xopc-space-test-'));
    vi.stubEnv('XOPC_STATE_DIR', dir);
    openXopcDatabase({ path: join(dir, 'xopc.db') });
    conversationId = randomUUID();
    createConversation({ agentId: 'main', name: 'Growth' }, dir, conversationId);
  });

  afterEach(async () => {
    await worker?.stop();
    worker = undefined;
    closeXopcDatabase();
    vi.unstubAllEnvs();
    await rm(dir, { recursive: true, force: true });
  });

  it('archives one published file, indexes Chinese body text, and keeps it when the conversation is deleted', async () => {
    const file = await saveMediaBuffer(Buffer.from('# 复盘\n\n## 续费风险\n\n预算控制在两万元。'), {
      bucket: 'outbound', originalFilename: '复盘.md', contentType: 'text/markdown',
    });
    const inbound = await saveMediaBuffer(Buffer.from('input'), { bucket: 'inbound', originalFilename: 'input.txt' });
    const outcome: TurnOutcome = {
      version: 1, outcomeId: 'outcome', turnId: 'turn', runId: 'turn', status: 'succeeded',
      deliverables: [file, inbound].map(media => ({
        artifactId: media.id, title: media === file ? '复盘.md' : 'input.txt',
        kind: 'document', uri: media.uri, location: 'artifact_store',
        availability: 'available', sizeBytes: media.size, capabilities: ['preview', 'download'],
      })),
      evidence: [], createdAt: new Date().toISOString(),
    };
    const malformed = appendTranscriptEntry(conversationId, { type: 'custom', customType: 'turn_outcome', data: {}, timestamp: new Date().toISOString() });
    getSqliteDatabase().prepare('UPDATE transcript_entries SET payload_json = ? WHERE entry_id = ?')
      .run('{"customType":"turn_outcome",', malformed.entry_id);
    for (let index = 0; index < 2; index++) {
      appendTranscriptEntry(conversationId, { type: 'custom', customType: 'turn_outcome', data: outcome, timestamp: new Date().toISOString() });
    }
    const items = listSpaceItems({ view: 'all' }).items;
    expect(items).toHaveLength(1);
    const [item] = items;
    worker = new SpaceWorker();
    worker.start();
    await vi.waitFor(() => {
      const result = listSpaceItems({ view: 'all', q: '预算' }).items[0];
      expect(result?.hit).toMatchObject({ locator: { line: 3 }, text: expect.stringContaining('预算') });
      expect(getSqliteDatabase().prepare("SELECT complete FROM space_backfill WHERE source = 'turn'").get()).toEqual({ complete: 1 });
    }, { timeout: 10_000, interval: 100 });
    expect(listSpaceItems({ view: 'all', q: '续费风险' }).items[0]?.id).toBe(item.id);
    getSqliteDatabase().prepare('DELETE FROM sessions WHERE conversation_id = ?').run(conversationId);
    await deleteMediaUris([file.uri]);
    expect(getSpaceItem(item.id)?.origin?.available).toBe(false);
    expect(await new Response((await readSpaceContent(item.id, item.currentVersion.id))!.body).text()).toContain('预算');
    expect(changeSpaceItem(item.id, item.revision, { trash: true })).toBe('ok');
    expect(listSpaceItems({ view: 'all', q: '预算' }).items).toHaveLength(0);
    expect(changeSpaceItem(item.id, item.revision, { trash: false })).toBe('conflict');
    expect(purgeSpaceItem(item.id, item.revision + 1)).toBe('ok');
    expect(await readSpaceContent(item.id, item.currentVersion.id)).toBeNull();
  });

  it('returns the playback identity and lyrics for each generated audio version', async () => {
    const db = getSqliteDatabase();
    const transcriptId = String(db.prepare('SELECT active_transcript_id FROM sessions WHERE conversation_id = ?')
      .get(conversationId)?.active_transcript_id);
    const workId = randomUUID();
    const songs = [
      { id: 'a'.repeat(64), lyrics: 'First version', durationMs: 1000 },
      { id: 'b'.repeat(64), lyrics: 'Second version', durationMs: 2000 },
    ];
    for (const [index, song] of songs.entries()) {
      const path = resolveMediaBufferPath(`music-${song.id}.mp3`, 'outbound');
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, 'fixture');
      db.prepare(`INSERT INTO music_generation_jobs (id, conversation_id, transcript_id, work_id, version_number, model_ref,
        request_hash, title, mode, prompt, lyrics, state, duration_ms, next_attempt_at, created_at)
        VALUES (?, ?, ?, ?, ?, 'test', 'fixture', 'Song', 'song', '', ?, 'completed', ?, 0, ?)`)
        .run(song.id, conversationId, transcriptId, workId, index + 1, song.lyrics, song.durationMs, index + 1);
      archiveSpaceGeneratedMedia(db, 'music', song.id);
    }
    const [summary] = listSpaceItems({ view: 'all' }).items;
    const detail = getSpaceItem(summary.id);
    expect(summary.currentVersion.music).toBeUndefined();
    expect(detail?.versions.map(entry => entry.music)).toEqual(songs.toReversed().map(song => ({ ...song, conversationId })));
    expect(detail?.currentVersion.music?.id).toBe(songs[1].id);
    for (const version of detail!.versions) {
      expect(detail!.origins.find(origin => origin.versionId === version.id)).toMatchObject({
        conversationId, mediaGeneration: { kind: 'music', jobId: version.music!.id },
      });
    }
  });

  it('retries failed PDF indexes with the worker loader and preserves the page locator', async () => {
    const file = await saveMediaBuffer(pdfWithText('Searchable PDF phrase'), {
      bucket: 'outbound', originalFilename: 'Report.pdf', contentType: 'application/pdf',
    });
    const outcome: TurnOutcome = {
      version: 1, outcomeId: 'pdf', turnId: 'turn', runId: 'turn', status: 'succeeded',
      deliverables: [{ artifactId: file.id, title: 'Report.pdf', kind: 'pdf', uri: file.uri,
        location: 'artifact_store', availability: 'available', sizeBytes: file.size, capabilities: ['preview', 'download'] }],
      evidence: [], createdAt: new Date().toISOString(),
    };
    appendTranscriptEntry(conversationId, { type: 'custom', customType: 'turn_outcome', data: outcome, timestamp: new Date().toISOString() });
    getSqliteDatabase().prepare("UPDATE space_versions SET index_status = 'failed'").run();
    worker = new SpaceWorker();
    worker.start();
    await vi.waitFor(() => {
      expect(listSpaceItems({ view: 'all', q: 'Searchable PDF phrase' }).items[0]?.hit?.locator).toEqual({ kind: 'page', page: 1 });
    }, { timeout: 10_000, interval: 100 });
  });

  it('moves a delivered file into an existing result without duplicating it on retry or replay', async () => {
    async function deliver(fileName: string, body: string) {
      const media = await saveMediaBuffer(Buffer.from(body), {
        bucket: 'outbound', originalFilename: fileName, contentType: 'text/markdown',
      });
      const outcome: TurnOutcome = {
        version: 1, outcomeId: media.id, turnId: media.id, runId: media.id, status: 'succeeded',
        deliverables: [{ artifactId: media.id, title: fileName, kind: 'document', uri: media.uri,
          location: 'artifact_store', availability: 'available', sizeBytes: media.size, capabilities: ['preview', 'download'] }],
        evidence: [], createdAt: new Date().toISOString(),
      };
      const publish = () => appendTranscriptEntry(conversationId, {
        type: 'custom', customType: 'turn_outcome', data: outcome, timestamp: new Date().toISOString(),
      });
      publish();
      return { media, publish, link: findSpaceArtifact(media.id)! };
    }

    const original = await deliver('Report.md', 'Original report');
    const edited = await deliver('Report revised.md', 'Revised report');
    const target = getSpaceItem(original.link.id)!;
    expect(listSpaceItems({ view: 'all', versionTargetFor: edited.link.versionId }).items.map(item => item.id)).toEqual([target.id]);
    expect(saveSpaceVersion(target.id, edited.link.versionId, target.revision + 1)).toBe('conflict');
    const result = { id: target.id, versionId: edited.link.versionId };
    expect(saveSpaceVersion(target.id, edited.link.versionId, target.revision)).toEqual(result);
    expect(saveSpaceVersion(target.id, edited.link.versionId, target.revision)).toEqual(result);
    edited.publish();

    expect(getSpaceItem(edited.link.id)).toBeNull();
    expect(findSpaceArtifact(edited.media.id)).toEqual({ ...result, canSaveAsVersion: false });
    expect(listSpaceItems({ view: 'all', versionTargetFor: edited.link.versionId }).items).toEqual([]);
    const updated = getSpaceItem(target.id)!;
    expect(updated.title).toBe('Report.md');
    expect(updated.currentVersion.id).toBe(edited.link.versionId);
    expect(updated.versions.map(version => version.id)).toEqual([edited.link.versionId, original.link.versionId]);
    expect(updated.origins.some(origin => origin.versionId === edited.link.versionId)).toBe(true);
    expect(await new Response((await readSpaceContent(target.id, original.link.versionId))!.body).text()).toBe('Original report');
    expect(await new Response((await readSpaceContent(target.id, edited.link.versionId))!.body).text()).toBe('Revised report');
  });

  it('saves the selected reply idempotently and keeps task versions readable', async () => {
    const reply = appendTranscriptEntry(conversationId, {
      role: 'assistant', content: [{ type: 'text', text: '# Follow-up\n\nDraft' }], timestamp: Date.now(),
    } as Parameters<typeof appendTranscriptEntry>[1]);
    const id = saveSpaceReply(conversationId, reply.entry_id);
    expect(id).toBeTruthy();
    expect(saveSpaceReply(conversationId, reply.entry_id)).toBe(id);
    expect(saveSpaceReply(randomUUID(), reply.entry_id)).toBeNull();
    const delivery: TaskResultDelivery = {
      version: 1, deliveryId: 'delivery-one', taskId: 'task', taskRunId: 'run-one', taskTitle: 'Review',
      conversationId, originTranscriptId: reply.transcript_id, assignmentEpoch: 0, resultRevision: 1, createdAt: 1,
      outcome: { version: 1, outcomeId: 'outcome', turnId: 'turn', runId: 'turn', status: 'succeeded',
        deliverables: [], evidence: [], createdAt: new Date(1).toISOString() },
      text: 'First report',
    };
    archiveSpaceTaskDelivery(getSqliteDatabase(), delivery);
    const latest = { ...delivery, deliveryId: 'delivery-three', resultRevision: 3, createdAt: 3 };
    archiveSpaceTaskDelivery(getSqliteDatabase(), latest);
    archiveSpaceTaskDelivery(getSqliteDatabase(), { ...delivery, deliveryId: 'delivery-two', resultRevision: 2, createdAt: 2, text: 'Second report' });
    archiveSpaceTaskDelivery(getSqliteDatabase(), latest);
    const item = listSpaceItems({ view: 'all', taskId: 'task' }).items[0];
    const detail = getSpaceItem(item.id)!;
    expect(detail.versions.map(version => version.createdAt)).toEqual([3, 2, 1]);
    expect(detail.currentVersion.id).toBe(detail.versions[0].id);
    expect(findSpaceTaskDelivery('delivery-three')?.versionId).toBe(detail.currentVersion.id);
    expect(await new Response((await readSpaceContent(item.id, detail.versions[1].id))!.body).text()).toBe('Second report');
  });

  it('saves by turnId across trailing thinking/tool entries and maps saved entries back for history', async () => {
    const turnId = 'turn-multi-step';
    appendTranscriptEntry(conversationId, {
      role: 'assistant',
      turnId,
      content: [
        { type: 'text', text: 'Checking files first...' },
        { type: 'toolCall', id: 'tc-1', name: 'read_file', arguments: {} },
      ],
      timestamp: 1,
    } as Parameters<typeof appendTranscriptEntry>[1]);
    const finalReply = appendTranscriptEntry(conversationId, {
      role: 'assistant',
      turnId,
      content: [{ type: 'text', text: '# Summary\n\nAll checks passed.' }],
      timestamp: 2,
    } as Parameters<typeof appendTranscriptEntry>[1]);
    const trailingThinking = appendTranscriptEntry(conversationId, {
      role: 'assistant',
      turnId,
      content: [{ type: 'thinking', thinking: 'Final reflection' }],
      timestamp: 3,
    } as Parameters<typeof appendTranscriptEntry>[1]);

    const byTurn = saveSpaceReply(conversationId, { turnId });
    expect(byTurn).toBeTruthy();
    expect(saveSpaceReply(conversationId, finalReply.entry_id)).toBe(byTurn);
    expect(saveSpaceReply(conversationId, trailingThinking.entry_id)).toBe(byTurn);

    const saved = getSpaceItem(byTurn!)!;
    expect(saved.title).toBe('Summary');
    expect(await new Response((await readSpaceContent(saved.id, saved.currentVersion.id))!.body).text()).toBe('# Summary\n\nAll checks passed.');

    const lookup = findSavedSpaceRepliesByEntryIds([finalReply.entry_id, trailingThinking.entry_id]);
    expect(lookup.get(finalReply.entry_id)).toBe(byTurn);
    expect(lookup.has(trailingThinking.entry_id)).toBe(false);

    expect(changeSpaceItem(saved.id, saved.revision, { trash: true })).toBe('ok');
    expect(findSavedSpaceRepliesByEntryIds([finalReply.entry_id]).size).toBe(0);
  });
});
