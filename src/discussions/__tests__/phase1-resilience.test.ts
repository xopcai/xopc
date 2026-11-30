import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { NotesService } from '../../notes/service.js';
import { ProjectService } from '../../projects/project-service.js';
import { closeXopcDatabase, openXopcDatabase, resetXopcDatabaseSingletonForTest } from '../../storage/sqlite/index.js';
import { isMostlySilentPcm } from '../../voice/audio/normalize.js';
import { createProcessingRun, saveCheckpoint } from '../processing.js';
import { getDiscussionCapture, updateDiscussionCapture } from '../repository.js';
import { DiscussionSealer, planGapWindows } from '../sealer.js';
import { DiscussionService } from '../service.js';

function createToneWav(durationMs: number, amplitude = 0.25): Buffer {
  const sampleRate = 16_000;
  const samples = Math.floor((sampleRate * durationMs) / 1_000);
  const buffer = Buffer.alloc(44 + samples * 2);
  buffer.write('RIFF', 0);
  buffer.writeUInt32LE(36 + samples * 2, 4);
  buffer.write('WAVEfmt ', 8);
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(1, 22);
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(sampleRate * 2, 28);
  buffer.writeUInt16LE(2, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write('data', 36);
  buffer.writeUInt32LE(samples * 2, 40);
  for (let i = 0; i < samples; i += 1) {
    const val = amplitude === 0 ? 0 : Math.sin((2 * Math.PI * 440 * i) / sampleRate) * amplitude;
    buffer.writeInt16LE(Math.round(val * 32_767), 44 + i * 2);
  }
  return buffer;
}

describe('Phase 1 long-recording speed & resilience', () => {
  let stateDir: string;
  let notes: NotesService;
  let projects: ProjectService;
  let service: DiscussionService;

  beforeEach(() => {
    stateDir = mkdtempSync(join(tmpdir(), 'xopc-phase1-'));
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

  async function createSealedWavDiscussion(wav: Buffer) {
    const created = await service.create({
      clientRequestId: `req-${Math.random()}`,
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
    return created;
  }

  it('merges a short tail (< 20s) into the previous window so 87:44 never creates a 4s stub', () => {
    // Simulate 87:44 = 5,264,000 ms with 75s windows and 20s tail merge
    const windows = planGapWindows({ startedAtMs: 0, endedAtMs: 5_264_000 }, 75_000, 20_000);
    expect(windows.at(-1)!.endedAtMs).toBe(5_264_000);
    expect(windows.at(-1)!.endedAtMs - windows.at(-1)!.startedAtMs).toBeGreaterThanOrEqual(20_000);
    // Simulate 84s with 20s windows and 10s tail merge -> 4 windows, last is 24s (not 4s)
    const shortMerge = planGapWindows({ startedAtMs: 0, endedAtMs: 84_000 }, 20_000, 10_000);
    expect(shortMerge).toHaveLength(4);
    expect(shortMerge[3]).toEqual({ startedAtMs: 60_000, endedAtMs: 84_000 });
  });

  it('detects pure silence via isMostlySilentPcm and skips STT calls when skipSilence is enabled', async () => {
    expect(isMostlySilentPcm(new Float32Array(16_000))).toBe(true);
    const loud = new Float32Array(16_000).fill(0.2);
    expect(isMostlySilentPcm(loud)).toBe(false);

    // 40s audio: first 20s loud tone, second 20s pure silence
    const first = createToneWav(20_000, 0.25);
    const second = createToneWav(20_000, 0);
    const combined = Buffer.alloc(44 + (first.length - 44) + (second.length - 44));
    first.copy(combined, 0);
    second.subarray(44).copy(combined, first.length);
    const totalData = combined.length - 44;
    combined.writeUInt32LE(36 + totalData, 4);
    combined.writeUInt32LE(totalData, 40);

    const created = await createSealedWavDiscussion(combined);
    const stt = vi.fn(async () => ({ text: 'Spoken content', provider: 'mock' }));
    const sealer = new DiscussionSealer({
      notes,
      getConfig: () => ({}) as never,
      transcribeSegment: stt,
      segmentSeconds: 20,
      skipSilence: true,
    });
    await sealer.tick();
    // Only the loud chunk should invoke STT; the silent second chunk is checkpointed locally.
    expect(stt).toHaveBeenCalledTimes(1);
    expect(getDiscussionCapture(created.discussion.id)?.status).toBe('organizing');
  });

  it('runs chunk transcription with bounded concurrency', async () => {
    const wav = createToneWav(80_000, 0.25); // 4 chunks of 20s
    const created = await createSealedWavDiscussion(wav);
    let inFlight = 0;
    let peakInFlight = 0;
    const stt = vi.fn(async () => {
      inFlight += 1;
      peakInFlight = Math.max(peakInFlight, inFlight);
      await new Promise((r) => setTimeout(r, 25));
      inFlight -= 1;
      return { text: 'Chunk text', provider: 'mock' };
    });
    const sealer = new DiscussionSealer({
      notes,
      getConfig: () => ({}) as never,
      transcribeSegment: stt,
      segmentSeconds: 20,
      concurrency: 4,
    });
    await sealer.tick();
    expect(stt).toHaveBeenCalledTimes(4);
    expect(peakInFlight).toBeGreaterThanOrEqual(2);
    expect(getDiscussionCapture(created.discussion.id)?.status).toBe('organizing');
  });

  it('uses best-effort seal with gap placeholder when a small tail chunk exhausts retries', async () => {
    // 100s audio -> 10 chunks of 10s, chunk 10 (10%) fails persistently -> <= 15% threshold -> seals with placeholder!
    const wav = createToneWav(100_000, 0.25);
    const created = await createSealedWavDiscussion(wav);
    let calls = 0;
    const stt = vi.fn(async () => {
      calls += 1;
      if (calls >= 10) {
        throw Object.assign(new Error('503 temporary outage'), { status: 503 });
      }
      return { text: `Part ${calls}`, provider: 'mock' };
    });
    const sealer = new DiscussionSealer({
      notes,
      getConfig: () => ({}) as never,
      transcribeSegment: stt,
      segmentSeconds: 10,
      concurrency: 1,
      perChunkMaxAttempts: 2,
      bestEffortOnExhaustedGaps: true,
    });
    await sealer.tick();
    const capture = getDiscussionCapture(created.discussion.id);
    expect(capture?.status).toBe('organizing');
    const transcript = service.transcript(created.discussion.id);
    expect(transcript?.segments.some((s) => s.isGapPlaceholder)).toBe(true);
    expect(transcript?.text).toContain('Part 1');
  }, 15_000);

  it('allows manually skipping remaining failed gaps via skipFailedAndSeal', async () => {
    const wav = createToneWav(60_000, 0.25);
    const created = await createSealedWavDiscussion(wav);
    const capture = getDiscussionCapture(created.discussion.id)!;
    updateDiscussionCapture(capture.id, { status: 'sealing' }, ['stopping']);
    const run = createProcessingRun(getDiscussionCapture(capture.id)!, false);
    saveCheckpoint(run.run_id, 0, 50_000, {
      segments: [{ text: 'First fifty seconds confirmed.', startedAtMs: 0, endedAtMs: 50_000 }],
    });

    const skipped = await service.skipFailedAndSeal(capture.id);
    expect(skipped?.discussion.status).toBe('organizing');
    expect(skipped?.transcript.text).toContain('First fifty seconds confirmed.');
    expect(skipped?.transcript.segments.some((s) => s.isGapPlaceholder)).toBe(true);
  });
});
