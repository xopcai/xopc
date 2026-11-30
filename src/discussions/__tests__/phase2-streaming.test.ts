import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  complete: vi.fn(),
  resolveModel: vi.fn(() => ({ id: 'test-model', provider: 'test' })),
  getAgentDefaultModelRef: vi.fn(() => 'test/test-model'),
}));

vi.mock('../../providers/model-call.js', () => ({
  completeWithResolvedCredentials: mocks.complete,
}));

vi.mock('../../providers/index.js', () => ({
  resolveModel: mocks.resolveModel,
}));

vi.mock('../../config/schema.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../config/schema.js')>();
  return {
    ...actual,
    getAgentDefaultModelRef: mocks.getAgentDefaultModelRef,
  };
});

import type { Config } from '../../config/schema.js';
import { NotesService } from '../../notes/service.js';
import { ProjectService } from '../../projects/project-service.js';
import { closeXopcDatabase, openXopcDatabase, resetXopcDatabaseSingletonForTest } from '../../storage/sqlite/index.js';
import { askDiscussionCopilot } from '../live-ask.js';
import { DiscussionLiveStreamGateway, parseLiveAudioBinaryFrame } from '../live-stream-gateway.js';
import { insertConfirmedStreamSegment, listDiscussionTranscriptSegments } from '../repository.js';
import { listRollingChapters, maybeGenerateRollingChapter } from '../rolling-chapters.js';
import { DiscussionService } from '../service.js';
import { getOrComputeDiscussionWaveform } from '../waveform.js';

function createToneSilenceToneWav(channels: number): Buffer {
  const sampleRate = 16_000;
  // 2.0s tone + 2.4s silence + 2.0s tone = 6.4s total
  const tone1Samples = sampleRate * 2;
  const silenceSamples = Math.round(sampleRate * 2.4);
  const tone2Samples = sampleRate * 2;
  const totalSamples = tone1Samples + silenceSamples + tone2Samples;
  const frameBytes = channels * 2;
  const dataBytes = totalSamples * frameBytes;
  const buffer = Buffer.alloc(44 + dataBytes);
  buffer.write('RIFF', 0);
  buffer.writeUInt32LE(36 + dataBytes, 4);
  buffer.write('WAVEfmt ', 8);
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(channels, 22);
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(sampleRate * frameBytes, 28);
  buffer.writeUInt16LE(frameBytes, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write('data', 36);
  buffer.writeUInt32LE(dataBytes, 40);

  for (let i = 0; i < totalSamples; i += 1) {
    const inSilence = i >= tone1Samples && i < tone1Samples + silenceSamples;
    const val = inSilence ? 0 : Math.sin((2 * Math.PI * 440 * i) / sampleRate) * 0.4;
    for (let channel = 0; channel < channels; channel += 1) {
      buffer.writeInt16LE(Math.round(val * 32_767), 44 + i * frameBytes + channel * 2);
    }
  }
  return buffer;
}

const ffmpeg = process.env.XOPC_FFMPEG_PATH?.trim() || 'ffmpeg';
const hasFfmpeg = spawnSync(ffmpeg, ['-version'], { stdio: 'ignore', timeout: 5_000 }).status === 0;
const waveformInputs = [
  { format: 'native mono WAV', channels: 1 },
  ...(hasFfmpeg ? [{ format: 'stereo WAV through FFmpeg', channels: 2 }] : []),
];

describe('Phase 2 streaming, waveform, rolling chapters & live copilot', () => {
  let stateDir: string;
  let notes: NotesService;
  let projects: ProjectService;
  let service: DiscussionService;

  beforeEach(() => {
    vi.clearAllMocks();
    stateDir = mkdtempSync(join(tmpdir(), 'xopc-phase2-'));
    process.env.XOPC_STATE_DIR = stateDir;
    resetXopcDatabaseSingletonForTest();
    openXopcDatabase({ path: join(stateDir, 'xopc.db') });
    notes = new NotesService();
    projects = new ProjectService();
    service = new DiscussionService(notes, projects);
    service.acknowledgeConsent(service.settings().consentPolicyVersion);
  });

  afterEach(() => {
    closeXopcDatabase();
    resetXopcDatabaseSingletonForTest();
    delete process.env.XOPC_STATE_DIR;
    rmSync(stateDir, { recursive: true, force: true });
  });

  it('parses valid binary audio frames for mix/mic/system and rejects malformed frames', () => {
    const pcm = Buffer.from([1, 2, 3, 4, 5, 6]);
    const frame = Buffer.alloc(10 + pcm.length);
    frame[0] = 2; // system track
    frame[1] = 1; // pcm_s16le
    frame.writeDoubleLE(12_345.5, 2);
    pcm.copy(frame, 10);

    const parsed = parseLiveAudioBinaryFrame(frame);
    expect(parsed).not.toBeNull();
    expect(parsed!.track).toBe('system');
    expect(parsed!.codec).toBe(1);
    expect(parsed!.audioOffsetMs).toBeCloseTo(12_345.5, 3);
    expect(parsed!.payload.equals(pcm)).toBe(true);

    // Invalid track byte
    const badTrack = Buffer.from(frame);
    badTrack[0] = 9;
    expect(parseLiveAudioBinaryFrame(badTrack)).toBeNull();

    // Negative offset
    const badOffset = Buffer.from(frame);
    badOffset.writeDoubleLE(-100, 2);
    expect(parseLiveAudioBinaryFrame(badOffset)).toBeNull();

    // Truncated payload
    expect(parseLiveAudioBinaryFrame(Buffer.alloc(10))).toBeNull();
  });

  it('issues live-stream tickets and persists confirmed dual-track segments', async () => {
    const gateway = new DiscussionLiveStreamGateway({
      getConfig: () => ({}) as Config,
      openStream: vi.fn(),
    });
    expect(gateway.getCapabilities()).toEqual({ streaming: true, dualTrack: true, sampleRate: 16_000 });

    const created = await service.create({
      clientRequestId: 'stream-req-1',
      consentPolicyVersion: service.settings().consentPolicyVersion,
      source: 'web',
    });

    const ticket = gateway.issue({
      discussionId: created.discussion.id,
      noteId: created.note.id,
      origin: 'http://localhost:3000',
      principal: 'owner',
      language: 'zh',
    });
    expect(ticket.ticket).toBeTruthy();
    expect(ticket.wsPath).toBe('/api/discussions/live/v1/ws');

    const seg1 = insertConfirmedStreamSegment({
      discussionId: created.discussion.id,
      track: 'mic',
      speakerLabel: '我',
      startedAtMs: 0,
      endedAtMs: 3_000,
      text: '我们先看下Q3上线计划。',
      provider: 'test-stream',
    });
    const seg2 = insertConfirmedStreamSegment({
      discussionId: created.discussion.id,
      track: 'system',
      speakerLabel: '远端参会人',
      startedAtMs: 3_100,
      endedAtMs: 7_200,
      text: '好的，我确认下接口排期。',
      provider: 'test-stream',
    });

    expect(seg1?.segment.sequence).toBe(0);
    expect(seg2?.segment.sequence).toBe(1);
    const saved = listDiscussionTranscriptSegments(created.discussion.id);
    expect(saved).toHaveLength(2);
    expect(saved[0]?.track).toBe('mic');
    expect(saved[0]?.speakerLabel).toBe('我');
    expect(saved[1]?.track).toBe('system');
    expect(saved[1]?.speakerLabel).toBe('远端参会人');
    await gateway.close();
  });

  it.each(waveformInputs)('computes and caches the waveform for $format', async ({ channels }) => {
    const wav = createToneSilenceToneWav(channels);
    const created = await service.create({
      clientRequestId: 'waveform-req-1',
      consentPolicyVersion: service.settings().consentPolicyVersion,
      source: 'web',
    });
    const hash = createHash('sha256').update(wav).digest('hex');
    await service.uploadRecordingChunk(created.discussion.id, 0, hash, new Blob([wav]).stream());
    await service.sealRecording(created.discussion.id, {
      chunkCount: 1,
      mimeType: 'audio/wav',
      fileName: 'meeting.wav',
      lastSequence: -1,
    });
    await service.processRecordingJob();

    const cancelled = AbortSignal.abort();
    expect(await getOrComputeDiscussionWaveform(created.discussion.id, notes, cancelled)).toBeNull();

    const first = await getOrComputeDiscussionWaveform(created.discussion.id, notes);
    expect(first).not.toBeNull();
    expect(first!.peaks).toHaveLength(240);
    expect(first!.durationMs).toBeGreaterThanOrEqual(6_000);
    expect(first!.silenceRanges.length).toBeGreaterThanOrEqual(1);
    const [silStart, silEnd] = first!.silenceRanges[0]!;
    expect(silStart).toBeGreaterThanOrEqual(1_800);
    expect(silEnd).toBeLessThanOrEqual(4_800);
    expect(silEnd - silStart).toBeGreaterThanOrEqual(1_200);

    // Second call hits SQLite cache directly and matches exactly
    const second = await getOrComputeDiscussionWaveform(created.discussion.id, notes);
    expect(second).toEqual(first);
  });

  it('generates and persists a rolling chapter once window thresholds are met', async () => {
    const created = await service.create({
      clientRequestId: 'rolling-req-1',
      consentPolicyVersion: service.settings().consentPolicyVersion,
      source: 'web',
    });

    // Below threshold: only 2 short segments -> null
    insertConfirmedStreamSegment({
      discussionId: created.discussion.id,
      track: 'mic',
      startedAtMs: 0,
      endedAtMs: 10_000,
      text: '开场寒暄。',
      provider: 'test-stream',
    });
    insertConfirmedStreamSegment({
      discussionId: created.discussion.id,
      track: 'system',
      startedAtMs: 10_000,
      endedAtMs: 20_000,
      text: '大家都能听到声音吗？',
      provider: 'test-stream',
    });
    const tooEarly = await maybeGenerateRollingChapter({
      discussionId: created.discussion.id,
      config: {} as Config,
    });
    expect(tooEarly).toBeNull();
    expect(mocks.complete).not.toHaveBeenCalled();

    // Cross 5-minute + 600-char threshold
    const longParagraph = '本次讨论聚焦实时流式语音转写架构升级、弱网三级自适应降级策略、双轨声道说话人零延迟分离以及长录音后端高并发封装方案。'.repeat(12);
    insertConfirmedStreamSegment({
      discussionId: created.discussion.id,
      track: 'mic',
      speakerLabel: '我',
      startedAtMs: 60_000,
      endedAtMs: 360_000,
      text: longParagraph,
      provider: 'test-stream',
    });

    mocks.complete.mockResolvedValueOnce({
      content: JSON.stringify({
        title: '流式转写与弱网降级架构',
        summary: '团队确定了 WebSocket 实时转写与三级弱网降级策略，并明确由双轨声道实现零成本说话人分离。',
        keyPoints: ['采用 WebSocket 流式转写', '实现三级自适应弱网降级'],
        candidateActions: [{ title: '完成双轨流式网关压测', owner: '我' }],
      }),
    });

    const chapter = await maybeGenerateRollingChapter({
      discussionId: created.discussion.id,
      config: {} as Config,
    });
    expect(chapter).not.toBeNull();
    expect(chapter!.title).toBe('流式转写与弱网降级架构');
    expect(chapter!.candidateActions).toHaveLength(1);
    expect(listRollingChapters(created.discussion.id)).toHaveLength(1);
  });

  it('answers live copilot questions grounded in transcript and filters out hallucinated segment IDs', async () => {
    const created = await service.create({
      clientRequestId: 'ask-req-1',
      consentPolicyVersion: service.settings().consentPolicyVersion,
      source: 'web',
    });

    insertConfirmedStreamSegment({
      discussionId: created.discussion.id,
      track: 'mic',
      speakerLabel: '我',
      startedAtMs: 0,
      endedAtMs: 5_000,
      text: '我们决定周五下午五点前完成发布。',
      provider: 'test-stream',
    });
    insertConfirmedStreamSegment({
      discussionId: created.discussion.id,
      track: 'system',
      speakerLabel: '远端参会人',
      startedAtMs: 5_500,
      endedAtMs: 10_000,
      text: '收到，发布负责人是小李。',
      provider: 'test-stream',
    });

    mocks.complete.mockResolvedValueOnce({
      content: JSON.stringify({
        answer: '团队决定在周五下午五点前完成发布，由小李负责。',
        // 999 does not exist and must be filtered out
        evidenceSegmentIds: [0, 1, 999],
      }),
    });

    const result = await askDiscussionCopilot({
      discussionId: created.discussion.id,
      question: '什么时候发布？谁负责？',
      notes,
      projects,
      config: {} as Config,
    });

    expect(result.answer).toContain('周五下午五点前');
    expect(result.evidenceSegmentIds).toEqual([0, 1]);
    expect(result.modelRef).toBe('test/test-model');

    await expect(
      askDiscussionCopilot({
        discussionId: created.discussion.id,
        question: '   ',
        notes,
        projects,
        config: {} as Config,
      }),
    ).rejects.toThrow(/1 and 2000/);
  });
});
