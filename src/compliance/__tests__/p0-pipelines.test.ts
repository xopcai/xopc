import { mkdtempSync, rmSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { renderAssistantReportHtml } from '../../assistant/reply-report-html.js';
import { ConfigSchema } from '../../config/schema.js';
import { readImageArtifact, saveImageArtifact } from '../../image-generation/artifact.js';
import { resolveMediaBufferPath } from '../../media/store.js';
import { tryParseMediaUri } from '../../media/uri.js';
import {
  renderFolderLandingPage,
  renderShareLandingPage,
  renderSnapshotShareLandingPage,
} from '../../share/share-landing.js';
import type { SessionShareRecord, WorkspaceShareRecord } from '../../share/share-types.js';
import { readVideoArtifact, storeVideoArtifact, videoArtifactPath } from '../../video-generation/artifact.js';
import { submitSeedanceVideo } from '../../video-generation/seedance.js';
import { submitWanVideo } from '../../video-generation/wan.js';
import {
  buildAigcMetadataPayload,
  readAigcMetadata,
  resolveCompliancePolicy,
  serializeAigcEnvelope,
} from '../index.js';

const SAMPLE_PNG = Buffer.from(
  '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c489'
    + '0000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082',
  'hex',
);

const SAMPLE_MP4 = (() => {
  const ftyp = Buffer.alloc(20);
  ftyp.writeUInt32BE(20, 0);
  ftyp.write('ftyp', 4, 4, 'ascii');
  ftyp.write('isom', 8, 4, 'ascii');
  ftyp.writeUInt32BE(512, 12);
  ftyp.write('isom', 16, 4, 'ascii');
  const mdat = Buffer.alloc(16);
  mdat.writeUInt32BE(16, 0);
  mdat.write('mdat', 4, 4, 'ascii');
  return Buffer.concat([ftyp, mdat]);
})();

describe('P0 compliance media & share pipelines', () => {
  let stateDir: string;
  const originalStateDir = process.env.XOPC_STATE_DIR;

  beforeEach(() => {
    stateDir = mkdtempSync(join(tmpdir(), 'xopc-p0-compliance-'));
    process.env.XOPC_STATE_DIR = stateDir;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    if (originalStateDir === undefined) delete process.env.XOPC_STATE_DIR;
    else process.env.XOPC_STATE_DIR = originalStateDir;
    rmSync(stateDir, { recursive: true, force: true });
  });

  it('embeds GB 45438 metadata in saved image artifacts and emits X-XOPC-AIGC-Kind header', async () => {
    const policy = resolveCompliancePolicy(
      ConfigSchema.parse({
        compliance: {
          profile: 'cn-gb45438',
          identity: { contentProducer: 'xopc-cn-img' },
        },
      }),
      { env: {} },
    );

    const uri = await saveImageArtifact('job-img-1', 0, SAMPLE_PNG, 'image/png', {
      policy,
      isCloudOrigin: false,
    });
    const parsed = tryParseMediaUri(uri);
    expect(parsed).not.toBeNull();
    const bytes = await readFile(resolveMediaBufferPath(parsed!.id, 'outbound'));
    expect(readAigcMetadata(bytes, 'image/png')).toEqual({
      Label: '1',
      ContentProducer: 'xopc-cn-img',
      ProduceID: 'image:job-img-1:0',
    });

    const resp = await readImageArtifact(uri, 'image/png', undefined, false, false, { aigcKind: 'synthesize' });
    expect(resp.status).toBe(200);
    expect(resp.headers.get('X-XOPC-AIGC-Kind')).toBe('synthesize');
  });

  it('appends MP4 XMP uuid box via FileHandle during storeVideoArtifact and exposes AIGC header', async () => {
    const policy = resolveCompliancePolicy(
      ConfigSchema.parse({
        compliance: {
          profile: 'cn-gb45438',
          identity: { contentProducer: 'xopc-cn-vid' },
        },
      }),
      { env: {} },
    );

    const response = new Response(new Uint8Array(SAMPLE_MP4), {
      status: 200,
      headers: { 'Content-Type': 'video/mp4' },
    });

    await storeVideoArtifact('job-vid-1', response, {
      policy,
      isCloudOrigin: false,
      contentProducerOverride: 'Bailian',
    });

    const diskBytes = await readFile(videoArtifactPath('job-vid-1'));
    expect(readAigcMetadata(diskBytes, 'video/mp4')).toEqual({
      Label: '1',
      ContentProducer: 'Bailian',
      ProduceID: 'video:job-vid-1',
    });

    const resp = await readVideoArtifact('job-vid-1', undefined, false, false, { aigcKind: 'synthesize' });
    expect(resp.status).toBe(200);
    expect(resp.headers.get('X-XOPC-AIGC-Kind')).toBe('synthesize');
  });

  it('propagates compliance watermark preference to Wan and Seedance submissions', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
      const body = JSON.parse(String(init?.body ?? '{}'));
      if ('parameters' in body) {
        return new Response(JSON.stringify({ output: { task_id: 'wan-task-1' } }), { status: 200 });
      }
      return new Response(JSON.stringify({ id: 'ark-task-1' }), { status: 200 });
    });

    await submitWanVideo('k', {
      model_ref: 'dashscope-cn/wan2.6-t2v',
      prompt: 'ocean waves',
      duration: 5,
      ratio: '16:9',
      resolution: '720P',
      image_bytes: null,
      image_mime: null,
      watermark: false,
    });
    const wanReq = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body));
    expect(wanReq.parameters.watermark).toBe(false);

    await submitSeedanceVideo('k', {
      model_ref: 'volcengine-ark/doubao-seedance-1-5-pro-251215',
      prompt: 'mountain sunrise',
      duration: 5,
      ratio: '16:9',
      resolution: '720P',
      image_bytes: null,
      image_mime: null,
      watermark: false,
    });
    const arkReq = JSON.parse(String(fetchMock.mock.calls[1]?.[1]?.body));
    expect(arkReq.watermark).toBe(false);
  });

  it('renders AIGC disclosure banners and metadata on share landing pages', () => {
    const fileRecord = {
      id: 'share-1',
      token: 'tok-1',
      kind: 'file',
      fileName: 'poster.png',
      mimeType: 'image/png',
      fileSize: 1024,
      absolutePath: '/tmp/poster.png',
      inode: 1,
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
      maxViews: 10,
      downloadCount: 0,
      revoked: false,
    } as WorkspaceShareRecord;

    const withBanner = renderShareLandingPage(fileRecord, '/s/tok-1/download', {
      aigcDisclosure: { text: '此分享内容可能包含由 AI 生成的内容。' },
    });
    expect(withBanner).toContain('class="aigc-banner"');
    expect(withBanner).toContain('此分享内容可能包含由 AI 生成的内容。');

    const withoutBanner = renderShareLandingPage(fileRecord, '/s/tok-1/download', { aigcDisclosure: null });
    expect(withoutBanner).not.toContain('class="aigc-banner"');

    const sessionRecord = {
      id: 'sess-share-1',
      token: 'tok-2',
      kind: 'session',
      fileName: 'Weekly Brief',
      mimeType: 'application/json',
      fileSize: 512,
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
      maxViews: null,
      downloadCount: 0,
      revoked: false,
      sourceTranscriptId: 't-1',
      snapshotRevision: 2,
      cutoffSeq: 5,
      messageCount: 4,
      attachmentCount: 0,
      includeToolActivities: false,
      artifactPath: '/tmp/m.json',
      assetTicketSecret: 'sec',
    } as unknown as SessionShareRecord;

    const cnPolicy = resolveCompliancePolicy(ConfigSchema.parse({ compliance: { profile: 'cn-gb45438' } }), { env: {} });
    const metaJson = serializeAigcEnvelope(buildAigcMetadataPayload(cnPolicy, {
      produceId: 'session:sess-share-1:v2',
      propagateId: 'sess-share-1:2',
    }));
    const snapHtml = renderSnapshotShareLandingPage(sessionRecord, '/#/share/tok-2', {
      label: 'conversation',
      aigcDisclosure: { text: '内容由 AI 生成或辅助生成' },
      aigcMetaJson: metaJson,
    });
    expect(snapHtml).toContain('内容由 AI 生成或辅助生成');
    expect(readAigcMetadata(Buffer.from(snapHtml, 'utf8'), 'text/html')).toEqual({
      Label: '1',
      ContentProducer: 'xopc',
      ProduceID: 'session:sess-share-1:v2',
      ContentPropagator: 'xopc-share',
      PropagateID: 'sess-share-1:2',
    });

    const folderHtml = renderFolderLandingPage(fileRecord, null, {
      tree: () => '/t',
      file: () => '/f',
      zip: () => '/z',
    }, { aigcDisclosure: { text: '目录可能含 AI 生成文件' } });
    expect(folderHtml).toContain('目录可能含 AI 生成文件');
  });

  it('renders explicit banner and implicit HTML meta in assistant reports per compliance profile', () => {
    const offPolicy = resolveCompliancePolicy(ConfigSchema.parse({ compliance: { profile: 'off' } }), { env: {} });
    const minimalPolicy = resolveCompliancePolicy(ConfigSchema.parse({ compliance: { profile: 'minimal' } }), { env: {} });
    const cnPolicy = resolveCompliancePolicy(ConfigSchema.parse({ compliance: { profile: 'cn-gb45438' } }), { env: {} });

    const offReport = renderAssistantReportHtml({
      title: 'Test Report',
      markdown: '## Section\nHello world.',
      zh: true,
      compliancePolicy: offPolicy,
    });
    expect(offReport.html).not.toContain('class="notice notice-aigc"');
    expect(readAigcMetadata(offReport.bytes, 'text/html')).toBeNull();

    const minimalReport = renderAssistantReportHtml({
      title: 'Test Report',
      markdown: '## Section\nHello world.',
      zh: true,
      compliancePolicy: minimalPolicy,
    });
    expect(minimalReport.html).toContain('notice-aigc');
    expect(minimalReport.html).toContain('内容由 AI 生成');
    expect(readAigcMetadata(minimalReport.bytes, 'text/html')).toBeNull();

    const cnReport = renderAssistantReportHtml({
      title: 'Test Report',
      markdown: '## Section\nHello world.',
      zh: true,
      compliancePolicy: cnPolicy,
      produceId: 'report:task-99:v1',
    });
    expect(cnReport.html).toContain('notice-aigc');
    expect(readAigcMetadata(cnReport.bytes, 'text/html')).toEqual({
      Label: '1',
      ContentProducer: 'xopc',
      ProduceID: 'report:task-99:v1',
    });
  });
});
