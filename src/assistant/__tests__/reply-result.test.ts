import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { readMediaBuffer, saveMediaBuffer } from '../../media/store.js';
import { tryParseMediaUri } from '../../media/uri.js';
import { archiveSpaceTaskDelivery } from '../../space/ingest.js';
import { getSpaceItem } from '../../space/repository.js';
import { closeXopcDatabase, openXopcDatabase } from '../../storage/sqlite/connection.js';
import { getSqliteDatabase } from '../../storage/sqlite/transaction.js';
import type { AssistantReplyPacket } from '../reply-composer.js';
import {
  hasAvailableReportDeliverable,
  INLINE_REPORT_LIMIT,
  isLongAssistantReport,
  prepareAssistantReplyResult,
  releaseAssistantReplyResult,
  STRUCTURED_REPORT_LIMIT,
} from '../reply-result.js';

function makePacket(overrides: Partial<AssistantReplyPacket> & { report: string }): AssistantReplyPacket {
  const now = Date.now();
  return {
    objective: '帮我整理本周试点发布风险',
    taskVersion: 1,
    delivery: {
      version: 1,
      deliveryId: 'delivery-1',
      taskId: 'task-1',
      taskRunId: 'run-1',
      taskTitle: '本周试点发布风险',
      conversationId: 'conv-1',
      originTranscriptId: 'tr-1',
      assignmentEpoch: 0,
      resultRevision: 1,
      outcome: {
        version: 1,
        outcomeId: 'out-1',
        runId: 'run-1',
        turnId: 'turn-1',
        status: 'succeeded',
        summary: '已完成风险排查。',
        deliverables: [],
        evidence: [],
        createdAt: new Date(now).toISOString(),
      },
      createdAt: now,
    },
    ...overrides,
  };
}

describe('reply-result dual-engine HTML report generation', () => {
  let stateDir: string;
  let prevStateDir: string | undefined;

  beforeEach(() => {
    prevStateDir = process.env.XOPC_STATE_DIR;
    stateDir = mkdtempSync(join(tmpdir(), 'xopc-reply-result-'));
    process.env.XOPC_STATE_DIR = stateDir;
  });

  afterEach(() => {
    closeXopcDatabase();
    if (prevStateDir === undefined) delete process.env.XOPC_STATE_DIR;
    else process.env.XOPC_STATE_DIR = prevStateDir;
    rmSync(stateDir, { recursive: true, force: true });
  });

  it('keeps short and medium replies inline while packaging genuine long or multi-section reports into HTML pages', () => {
    expect(INLINE_REPORT_LIMIT).toBe(400);
    expect(STRUCTURED_REPORT_LIMIT).toBe(260);

    const shortPlain = '这是一段简短结论说明。'.repeat(15); // 150 chars, stays inline
    expect(isLongAssistantReport(shortPlain)).toBe(false);

    const structured = [
      '# 发布核对',
      '## 指标',
      '核心指标达标，崩溃率保持在阈值以下，各核心接口 P99 延迟平稳，灰度用户留存无明显波动。'.repeat(4),
      '## 风险',
      'Android 离线恢复队列偶发超时，需要继续观察并补充弱网重试压测数据。'.repeat(4),
    ].join('\n\n');
    expect(structured.length).toBeGreaterThan(STRUCTURED_REPORT_LIMIT);
    expect(structured.length).toBeLessThan(INLINE_REPORT_LIMIT);
    expect(isLongAssistantReport(structured)).toBe(true);

    const longPlain = '长文本明细与完整分析结论。'.repeat(40); // 480 chars > 400
    expect(isLongAssistantReport(longPlain)).toBe(true);

    expect(hasAvailableReportDeliverable([{
      artifactId: 'art-1',
      title: 'guide.html',
      kind: 'site',
      mimeType: 'text/html',
      availability: 'available',
      location: 'artifact_store',
      uri: 'media://outbound/art-1',
      capabilities: ['preview', 'download'],
    }])).toBe(true);
    expect(hasAvailableReportDeliverable([{
      artifactId: 'img-1',
      title: 'sunset.png',
      kind: 'image',
      mimeType: 'image/png',
      availability: 'available',
      location: 'artifact_store',
      uri: 'media://outbound/img-1',
      capabilities: ['preview', 'download'],
    }])).toBe(false);
  });

  it('Engine A renders a semantically named self-contained HTML page categorized as site', async () => {
    const report = [
      '# 本周试点发布复盘',
      '',
      '结论：暂缓全量，保持 10% 灰度观察。',
      '',
      '## 详情',
      '',
      '详细核对数据。'.repeat(240),
    ].join('\n');

    const result = await prepareAssistantReplyResult(makePacket({ report }));
    try {
      expect(result?.displayTitle).toBe('本周试点发布复盘');
      expect(result?.attachment).toMatchObject({
        title: '本周试点发布复盘.html',
        kind: 'site',
        mimeType: 'text/html',
        sourceFileId: 'personal-report:task-1',
        availability: 'available',
        location: 'artifact_store',
        capabilities: ['preview', 'download'],
      });
      const parsed = tryParseMediaUri(result!.attachment!.uri);
      expect(parsed?.bucket).toBe('outbound');
      const stored = await readMediaBuffer(parsed!.id, parsed!.bucket);
      const html = stored.buffer.toString('utf8');
      expect(html).toContain('<!doctype html>');
      expect(html).toContain('<title>本周试点发布复盘</title>');
      expect(html).toContain('class="summary-card"');
      expect(html).toContain('详细核对数据');
    } finally {
      await releaseAssistantReplyResult(result);
    }
  });

  it('Engine B reuses valid self-contained worker HTML and falls back to Engine A if external CDN links exist', async () => {
    const report = '# 竞品报价对比\n\n' + '对比详情。'.repeat(300);

    // Valid self-contained HTML published by worker -> reused without duplicate attachment.
    const validHtml = '<!doctype html><html><head><style>body{font-family:sans-serif}</style></head><body><h1>竞品报价对比</h1></body></html>';
    const validMedia = await saveMediaBuffer(Buffer.from(validHtml), {
      bucket: 'outbound',
      contentType: 'text/html',
      originalFilename: '竞品报价对比.html',
    });
    const packetValid = makePacket({ report });
    packetValid.delivery.outcome.deliverables = [{
      artifactId: validMedia.id,
      title: '竞品报价对比.html',
      kind: 'site',
      mimeType: 'text/html',
      sizeBytes: validMedia.size,
      availability: 'available',
      location: 'artifact_store',
      uri: validMedia.uri,
      capabilities: ['preview', 'download'],
    }];
    const reused = await prepareAssistantReplyResult(packetValid);
    expect(reused?.reusedHtmlReport).toBe(true);
    expect(reused?.attachment).toBeUndefined();
    expect(reused?.displayTitle).toBe('竞品报价对比');

    // Invalid HTML with external CDN script -> falls back cleanly to Engine A.
    const cdnHtml = '<!doctype html><html><head><script src="https://cdn.example.com/chart.js"></script></head><body>Hi</body></html>';
    const cdnMedia = await saveMediaBuffer(Buffer.from(cdnHtml), {
      bucket: 'outbound',
      contentType: 'text/html',
      originalFilename: 'bad-cdn.html',
    });
    const packetInvalid = makePacket({ report });
    packetInvalid.delivery.outcome.deliverables = [{
      artifactId: cdnMedia.id,
      title: 'bad-cdn.html',
      kind: 'site',
      mimeType: 'text/html',
      sizeBytes: cdnMedia.size,
      availability: 'available',
      location: 'artifact_store',
      uri: cdnMedia.uri,
      capabilities: ['preview', 'download'],
    }];
    const fallback = await prepareAssistantReplyResult(packetInvalid);
    try {
      expect(fallback?.reusedHtmlReport).toBeUndefined();
      expect(fallback?.attachment?.kind).toBe('site');
      expect(fallback?.attachment?.title).toBe('竞品报价对比.html');
    } finally {
      await releaseAssistantReplyResult(fallback);
    }
  });

  it('archives v1 and v2 HTML reports for the same task as versions of a single Space item', async () => {
    openXopcDatabase(join(stateDir, 'xopc.db'));
    const db = getSqliteDatabase();
    const reportV1 = '# 试点周报\n\n' + '第一版明细。'.repeat(260);
    const reportV2 = '# 试点周报（已更新）\n\n' + '第二版明细。'.repeat(260);

    const p1 = makePacket({ report: reportV1 });
    p1.delivery.deliveryId = 'delivery-v1';
    p1.delivery.resultRevision = 1;
    p1.delivery.createdAt = 1000;
    const r1 = await prepareAssistantReplyResult(p1);
    expect(r1?.attachment).toBeDefined();

    const p2 = makePacket({ report: reportV2 });
    p2.delivery.deliveryId = 'delivery-v2';
    p2.delivery.resultRevision = 2;
    p2.delivery.createdAt = 2000;
    const r2 = await prepareAssistantReplyResult(p2);
    expect(r2?.attachment).toBeDefined();

    archiveSpaceTaskDelivery(db, {
      ...p1.delivery,
      outcome: { ...p1.delivery.outcome, deliverables: [r1!.attachment!] },
      text: reportV1,
    });
    archiveSpaceTaskDelivery(db, {
      ...p2.delivery,
      outcome: { ...p2.delivery.outcome, deliverables: [r2!.attachment!] },
      text: reportV2,
    });

    const row = db.prepare("SELECT id FROM space_items WHERE identity_key = 'personal-report:task-1'").get() as { id: string } | undefined;
    expect(row?.id).toBeDefined();
    const detail = getSpaceItem(row!.id);
    expect(detail?.title).toBe('试点周报（已更新）.html');
    expect(detail?.versions).toHaveLength(2);
    expect(detail?.currentVersion.ordinal).toBe(2);
    expect(detail?.currentVersion.mimeType).toBe('text/html');
  });
});
