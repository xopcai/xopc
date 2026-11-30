import { DISCUSSION_MAX_SAVED_DURATION_MS } from '@xopcai/gateway-contract';

import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';

import type { Config } from '../config/schema.js';
import type { NotesService } from '../notes/service.js';
import { withModelUsageOrigin } from '../providers/model-usage.js';
import { syncNoteDiscussionIndex } from '../storage/sqlite/notes-repository.js';
import { runSqliteWriteTransaction } from '../storage/sqlite/transaction.js';
import { createLogger } from '../utils/logger.js';
import {
  extractAudioWindowToWav,
  forEachNormalizedAudioSegment,
  isMostlySilentPcm,
} from '../voice/audio/normalize.js';
import { decodeWavToMonoFloat32 } from '../voice/audio/wav.js';
import { isSTTAvailable, mergeSttConfigFromAppConfig, transcribe } from '../voice/stt/index.js';
import type { STTResult } from '../voice/stt/types.js';

import { missingAudioRanges, slicePcmWav, type AudioRange } from './audio-repair.js';
import { normalizeProviderSpeakerLabel } from './diarization.js';
import { buildHotwordsPrompt } from './vocabulary.js';
import {
  assertProcessingRun, claimSealingCapture, ensureProcessingRun, failOrRetryProcessing,
  getProcessingRun, isTransientProcessingError, listConfirmedCheckpoints, readCheckpoint,
  releaseSealingLease, renewSealingLease, resetProcessingRetry, saveCheckpoint,
  saveFailedCheckpoint, withProcessingDeadline,
} from './processing.js';
import type { ProcessingRun, RecoveredTranscriptSegment, TranscriptionCheckpoint } from './processing.js';
import { getRecordingJob } from './recordingJobs.js';
import { listDiscussionTranscriptSegments, updateDiscussionCapture } from './repository.js';
import { replaceTranscriptSegments, saveTranscriptRevision } from './revisions.js';
import { appendTranscriptWithoutOverlap, assembleDiscussionTranscript } from './transcript.js';
import type { DiscussionCapture } from './types.js';

const log = createLogger('DiscussionSealer');
const UPLOAD_GRACE_MS = 2 * 60_000;
const PROD_SEGMENT_SECONDS = 75;
const PROD_MERGE_TAIL_SECONDS = 20;
const PROD_CONCURRENCY = 5;
const PROD_PER_CHUNK_MAX_ATTEMPTS = 3;
const BEST_EFFORT_MAX_FAILED_RATIO = 0.15;

type TranscriptionResult = { text: string; language?: string; segments?: RecoveredTranscriptSegment[] };

export interface DiscussionSealerDeps {
  processRecordingJob?: () => Promise<void>;
  notes: NotesService;
  getConfig: () => Config;
  transcribeRecording?: (filePath: string, capture: DiscussionCapture, signal?: AbortSignal) => Promise<{ text: string; language?: string }>;
  transcribeSegment?: (audio: Buffer, signal: AbortSignal) => Promise<STTResult>;
  requestTimeoutMs?: number;
  segmentSeconds?: number;
  mergeShortTailSeconds?: number;
  concurrency?: number;
  skipSilence?: boolean;
  perChunkMaxAttempts?: number;
  bestEffortOnExhaustedGaps?: boolean;
  onUpdated?: (capture: DiscussionCapture) => void;
}

function formatRangeClock(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1_000));
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export function formatGapPlaceholderText(startedAtMs: number, endedAtMs: number): string {
  return `[${formatRangeClock(startedAtMs)}–${formatRangeClock(endedAtMs)} 识别失败，可点击回听或单独重试]`;
}

function isRateLimitError(error: unknown): boolean {
  const item = error as { status?: number; statusCode?: number; message?: string } | undefined;
  if (item?.status === 429 || item?.statusCode === 429) return true;
  const text = error instanceof Error ? error.message : String(error);
  return /\b429\b|rate.?limit/i.test(text);
}

async function sleepWithSignal(ms: number, signal: AbortSignal): Promise<void> {
  signal.throwIfAborted();
  await new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason ?? new Error('Aborted'));
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    timer.unref();
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

function jitteredChunkRetryDelayMs(attempt: number): number {
  const base = 1_500 * 2.5 ** Math.max(0, attempt - 1);
  const jitter = 0.75 + Math.random() * 0.5;
  return Math.min(20_000, Math.round(base * jitter));
}

/** Subdivide a missing range into bounded windows while merging any short tail into the previous window. */
export function planGapWindows(range: AudioRange, segmentMs: number, mergeShortTailMs: number): AudioRange[] {
  const windows: AudioRange[] = [];
  let cursor = range.startedAtMs;
  while (cursor < range.endedAtMs) {
    let end = Math.min(range.endedAtMs, cursor + segmentMs);
    const remainingAfter = range.endedAtMs - end;
    if (mergeShortTailMs > 0 && remainingAfter > 0 && remainingAfter < mergeShortTailMs) {
      end = range.endedAtMs;
    }
    windows.push({ startedAtMs: cursor, endedAtMs: end });
    cursor = end;
  }
  return windows;
}

export class DiscussionSealer {
  private readonly owner = randomUUID();
  private timer?: NodeJS.Timeout;
  private running = false;
  private recordingRunning = false;
  private stopping = false;
  private controller?: AbortController;

  constructor(private readonly deps: DiscussionSealerDeps, private readonly intervalMs = 1_000) {}

  start(): void {
    if (this.timer) return;
    this.stopping = false;
    this.timer = setInterval(() => void this.tick().catch(error => log.error({ err: error }, 'Discussion processing tick failed')), this.intervalMs);
    this.timer.unref();
    void this.tick().catch(error => log.error({ err: error }, 'Discussion processing tick failed'));
  }

  async stop(): Promise<void> {
    this.stopping = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    this.controller?.abort(new Error('Discussion processing stopped'));
    while (this.running || this.recordingRunning) await new Promise(resolve => setTimeout(resolve, 10));
  }

  async tick(now = Date.now()): Promise<void> {
    if (this.stopping) return;
    // Original assembly continues on later ticks even while another recording is transcribing.
    if (!this.recordingRunning) {
      this.recordingRunning = true;
      try { await this.deps.processRecordingJob?.(); }
      finally { this.recordingRunning = false; }
    }
    if (this.running || this.stopping) return;
    this.running = true;
    const controller = new AbortController();
    this.controller = controller;
    let capture: DiscussionCapture | null = null;
    let renewal: NodeJS.Timeout | undefined;
    try {
      capture = claimSealingCapture(this.owner, now);
      if (!capture) return;
      const id = capture.id;
      renewal = setInterval(() => { if (!renewSealingLease(id, this.owner)) controller.abort(new Error('Transcription lease lost')); }, 15_000);
      renewal.unref();
      await this.sealWhenReady(capture, now, controller.signal);
    } finally {
      if (renewal) clearInterval(renewal);
      if (capture) releaseSealingLease(capture.id, this.owner);
      this.controller = undefined;
      this.running = false;
    }
  }

  private async sealWhenReady(capture: DiscussionCapture, now: number, signal: AbortSignal): Promise<void> {
    const ageMs = now - (capture.recordingStoppedAt ?? now);
    if (!capture.audioAttachmentId) {
      const job = getRecordingJob(capture.id);
      if (job && (job.state === 'queued' || job.state === 'running')) return;
      if (ageMs >= UPLOAD_GRACE_MS) {
        const updated = updateDiscussionCapture(capture.id, { status: 'needs_attention', failureStage: 'audio_upload',
          failureCode: 'recording_missing', failureMessage: 'Original recording was not uploaded' }, ['stopping','sealing']);
        if (updated) {
          syncNoteDiscussionIndex(capture.noteId);
          this.deps.onUpdated?.(updated);
        }
      }
      if (ageMs < UPLOAD_GRACE_MS) updateDiscussionCapture(capture.id, { updatedAt: Date.now() }, [capture.status]);
      return;
    }
    const segments = listDiscussionTranscriptSegments(capture.id);
    const expected = capture.expectedLastSequence ?? -1;
    const missing = expected >= 0 && Array.from({ length: expected + 1 }, (_, sequence) => sequence)
      .some(sequence => !segments.some(segment => segment.sequence === sequence));
    const pending = segments.some(segment => segment.status === 'uploaded' || segment.status === 'transcribing');
    const run = ensureProcessingRun(capture);
    // A forced generation reads saved audio immediately and never waits for old live-STT work.
    if (!run.force_audio && (missing || pending) && ageMs < UPLOAD_GRACE_MS) {
      updateDiscussionCapture(capture.id, { updatedAt: Date.now() }, [capture.status]);
      return;
    }
    const sealing = capture.status === 'sealing' ? capture : updateDiscussionCapture(capture.id, { status: 'sealing' }, ['stopping']);
    if (!sealing) return;
    try {
      const confirmed = segments.filter(segment => segment.status === 'confirmed');
      const useSegments = !run.force_audio && expected >= 0 && !missing && !pending && confirmed.length === expected + 1;
      const result: TranscriptionResult = useSegments ? { text: assembleDiscussionTranscript(confirmed) }
        // Finish the user's saved recording request; timer execution is not its origin.
        : await withModelUsageOrigin('interactive', () => this.transcribeFullRecording(sealing, run, signal));
      const text = result.text.trim();
      if (!text) throw new Error('Discussion transcription produced no text');
      const updated = runSqliteWriteTransaction(() => {
        assertProcessingRun(run, this.owner, signal);
        if (result.segments) replaceTranscriptSegments(capture.id, result.segments);
        saveTranscriptRevision(capture.id);
        resetProcessingRetry(capture.id);
        return updateDiscussionCapture(capture.id, { status: 'organizing', canonicalTranscript: text,
          canonicalTranscriptSha256: createHash('sha256').update(text).digest('hex'), transcriptLanguage: result.language,
          failureStage: undefined, failureCode: undefined, failureMessage: undefined }, ['sealing']);
      });
      if (updated) {
        syncNoteDiscussionIndex(capture.noteId);
        this.deps.onUpdated?.(updated);
      }
    } catch (error) {
      if (signal.aborted) return;
      // A newer run or worker owns the publication boundary; it must not be marked failed by this worker.
      if (getProcessingRun(capture.id)?.run_id !== run.run_id || !renewSealingLease(capture.id, this.owner)) return;
      const updated = failOrRetryProcessing(sealing, 'transcript_sealing', error);
      if (updated) {
        syncNoteDiscussionIndex(capture.noteId);
        this.deps.onUpdated?.(updated);
      }
      log.warn({ err: error, discussionId: capture.id, phase: 'transcript_sealing' }, 'Discussion transcription failed; saved original retained');
    }
  }

  private resolveOptions() {
    const isProductionPath = !this.deps.transcribeSegment;
    return {
      segmentSeconds: this.deps.segmentSeconds ?? (isProductionPath ? PROD_SEGMENT_SECONDS : 20),
      mergeShortTailSeconds: this.deps.mergeShortTailSeconds ?? (isProductionPath ? PROD_MERGE_TAIL_SECONDS : 0),
      maxConcurrency: Math.max(1, this.deps.concurrency ?? (isProductionPath ? PROD_CONCURRENCY : 1)),
      skipSilence: this.deps.skipSilence ?? isProductionPath,
      perChunkMaxAttempts: Math.max(1, this.deps.perChunkMaxAttempts ?? (isProductionPath ? PROD_PER_CHUNK_MAX_ATTEMPTS : 1)),
      bestEffortOnExhaustedGaps: this.deps.bestEffortOnExhaustedGaps ?? isProductionPath,
      useTargetedGapExtraction: isProductionPath,
    };
  }

  private async transcribeFullRecording(capture: DiscussionCapture, run: ProcessingRun, signal: AbortSignal): Promise<TranscriptionResult> {
    const attachment = await this.deps.notes.getAttachmentPath(capture.noteId, capture.audioAttachmentId!);
    if (!attachment) throw new Error('Discussion audio file is missing');
    const assertCurrent = () => assertProcessingRun(run, this.owner, signal);
    assertCurrent();
    if (capture.audioSha256) {
      const hash = createHash('sha256');
      for await (const chunk of createReadStream(attachment.filePath)) { signal.throwIfAborted(); hash.update(chunk); }
      if (hash.digest('hex') !== capture.audioSha256) throw new Error('Saved original audio checksum mismatch');
    }
    assertCurrent();
    if (this.deps.transcribeRecording) {
      if (listDiscussionTranscriptSegments(capture.id).some(segment => segment.correctedByUser)) {
        throw new Error('Segment transcription is required to preserve manual corrections');
      }
      const cached = readCheckpoint(run.run_id, 0, capture.durationMs ?? 1_000);
      const result = cached ?? await withProcessingDeadline(async requestSignal => {
        const response = await this.deps.transcribeRecording!(attachment.filePath, capture, requestSignal);
        return { segments: [{ text: response.text, startedAtMs: 0, endedAtMs: capture.durationMs ?? 1_000 }], language: response.language };
      }, signal, this.deps.requestTimeoutMs ?? 120_000);
      assertCurrent();
      if (!cached) saveCheckpoint(run.run_id, 0, capture.durationMs ?? 1_000, result);
      return { text: result.segments.map(segment => segment.text).join('\n'), language: result.language, segments: result.segments };
    }

    const config = this.deps.getConfig();
    const sttConfig = mergeSttConfigFromAppConfig(config.tools?.media?.audio, config.tools?.media);
    if (!this.deps.transcribeSegment && !isSTTAvailable(sttConfig)) throw new Error('STT is not configured');

    const opts = this.resolveOptions();
    const confirmed = listDiscussionTranscriptSegments(capture.id)
      .filter(segment => segment.status === 'confirmed' && !segment.isGapPlaceholder && (!run.force_audio || segment.correctedByUser));
    const output: RecoveredTranscriptSegment[] = confirmed.map(segment => ({
      text: segment.displayText ?? segment.rawText ?? '',
      rawText: segment.rawText,
      startedAtMs: segment.startedAtMs,
      endedAtMs: segment.endedAtMs,
      speakerLabel: segment.speakerLabel,
      correctedByUser: segment.correctedByUser,
      track: segment.track,
    }));

    let language: string | undefined;
    let effectiveConcurrency = opts.maxConcurrency;
    const failedGaps: Array<{ gap: AudioRange; error: unknown }> = [];
    let fatalError: unknown;
    let totalAudioDurationMs = capture.durationMs ?? 0;

    const transcribeOneGap = async (gap: AudioRange, audio: Buffer, label: string): Promise<void> => {
      assertCurrent();
      let checkpoint = readCheckpoint(run.run_id, gap.startedAtMs, gap.endedAtMs);
      if (!checkpoint) {
        if (audio.length <= 44) {
          checkpoint = { segments: [] };
          assertCurrent();
          saveCheckpoint(run.run_id, gap.startedAtMs, gap.endedAtMs, checkpoint);
          return;
        }
        if (opts.skipSilence) {
          const decoded = decodeWavToMonoFloat32(audio);
          if (isMostlySilentPcm(decoded.samples)) {
            checkpoint = { segments: [] };
            assertCurrent();
            saveCheckpoint(run.run_id, gap.startedAtMs, gap.endedAtMs, checkpoint);
            return;
          }
        }
        const hotwordsPrompt = buildHotwordsPrompt();
        let result: STTResult | undefined;
        let lastChunkError: unknown;
        for (let attempt = 1; attempt <= opts.perChunkMaxAttempts; attempt += 1) {
          assertCurrent();
          try {
            result = await withProcessingDeadline(requestSignal => this.deps.transcribeSegment
              ? this.deps.transcribeSegment(audio, requestSignal)
              : transcribe(audio, sttConfig, {
                  mime: 'audio/wav',
                  fileName: `discussion-recovery-${label}.wav`,
                  ...(hotwordsPrompt ? { prompt: hotwordsPrompt } : {}),
                  signal: requestSignal,
                }),
            signal, this.deps.requestTimeoutMs ?? 120_000);
            break;
          } catch (error) {
            if (signal.aborted) throw error;
            lastChunkError = error;
            if (!isTransientProcessingError(error)) {
              throw error;
            }
            if (isRateLimitError(error) && effectiveConcurrency > 2) {
              effectiveConcurrency = Math.max(2, Math.floor(effectiveConcurrency / 2));
              log.info({ discussionId: capture.id, effectiveConcurrency }, 'Throttled discussion STT concurrency after rate limit');
            }
            if (attempt < opts.perChunkMaxAttempts) {
              const delayMs = jitteredChunkRetryDelayMs(attempt);
              log.warn(
                { discussionId: capture.id, label, attempt, delayMs, errorMessage: error instanceof Error ? error.message : String(error) },
                `Retrying discussion chunk transcription after transient error`,
              );
              await sleepWithSignal(delayMs, signal);
            }
          }
        }

        if (!result) {
          if (opts.perChunkMaxAttempts === 1 || !opts.bestEffortOnExhaustedGaps) {
            throw lastChunkError;
          }
          const errMsg = lastChunkError instanceof Error ? lastChunkError.message : String(lastChunkError);
          assertCurrent();
          saveFailedCheckpoint(run.run_id, gap.startedAtMs, gap.endedAtMs, opts.perChunkMaxAttempts, errMsg);
          failedGaps.push({ gap, error: lastChunkError });
          log.warn({ discussionId: capture.id, gap, errorMessage: errMsg }, 'Discussion chunk exhausted retries; deferring to best-effort seal check');
          return;
        }

        const gapDurationMs = gap.endedAtMs - gap.startedAtMs;
        const recovered: RecoveredTranscriptSegment[] = [];
        if (result.segments?.length) {
          for (const part of result.segments) {
            if (!Number.isFinite(part.startMs) || !Number.isFinite(part.endMs)) {
              throw new Error('Provider returned an invalid transcript time range');
            }
            // Clamp minor provider timestamp drift instead of failing an entire long recording.
            const clampedStart = part.startMs < 0 && part.startMs >= -250 ? 0 : part.startMs;
            const clampedEnd = part.endMs > gapDurationMs && part.endMs <= gapDurationMs + 500 ? gapDurationMs : part.endMs;
            if (clampedStart < 0 || clampedEnd <= clampedStart || clampedEnd > gapDurationMs + 2_000) {
              throw new Error('Provider returned an invalid transcript time range');
            }
            const normalizedSpeaker = normalizeProviderSpeakerLabel(part.speaker, result.language !== 'en');
            recovered.push({
              text: part.text,
              startedAtMs: gap.startedAtMs + clampedStart,
              endedAtMs: Math.min(gap.endedAtMs, gap.startedAtMs + clampedEnd),
              ...(normalizedSpeaker ? { speakerLabel: normalizedSpeaker } : {}),
            });
          }
        } else if (result.text.trim()) {
          recovered.push({ text: result.text, ...gap });
        }
        checkpoint = { segments: recovered, language: result.language } satisfies TranscriptionCheckpoint;
        assertCurrent();
        saveCheckpoint(run.run_id, gap.startedAtMs, gap.endedAtMs, checkpoint);
      }
      output.push(...checkpoint.segments);
      language ??= checkpoint.language;
    };

    const runBounded = async (tasks: Array<() => Promise<void>>): Promise<void> => {
      let nextIndex = 0;
      const inFlight = new Set<Promise<void>>();
      const scheduleMore = () => {
        while (!fatalError && !signal.aborted && nextIndex < tasks.length && inFlight.size < effectiveConcurrency) {
          const task = tasks[nextIndex++]!;
          const running = task().catch((error) => {
            fatalError ??= error;
          }).finally(() => {
            inFlight.delete(running);
          });
          inFlight.add(running);
        }
      };
      scheduleMore();
      while (inFlight.size > 0) {
        await Promise.race(inFlight);
        scheduleMore();
      }
      if (fatalError) throw fatalError;
    };

    // Fast targeted-extraction path: when live segments or prior checkpoints already cover most of the
    // recording, extract ONLY the remaining missing windows via ffmpeg -ss instead of re-decoding the whole file.
    const priorCheckpoints = listConfirmedCheckpoints(run.run_id);
    const hasPriorCoverage = confirmed.length > 0 || priorCheckpoints.length > 0;
    const rawMissingFromKnownDuration = opts.useTargetedGapExtraction && capture.durationMs && capture.durationMs > 0 && hasPriorCoverage
      ? missingAudioRanges(0, capture.durationMs, [
          ...confirmed.map(s => ({ startedAtMs: s.startedAtMs, endedAtMs: s.endedAtMs })),
          ...priorCheckpoints.map(c => ({ startedAtMs: c.startedAtMs, endedAtMs: c.endedAtMs })),
        ])
      : null;
    const missingDurationMs = rawMissingFromKnownDuration?.reduce((sum, gap) => sum + (gap.endedAtMs - gap.startedAtMs), 0) ?? Infinity;
    const shouldUseTargetedExtraction = rawMissingFromKnownDuration !== null
      && (rawMissingFromKnownDuration.length === 0
        || missingDurationMs <= (capture.durationMs ?? 0) * 0.6
        || rawMissingFromKnownDuration.length <= 5);

    if (shouldUseTargetedExtraction && rawMissingFromKnownDuration) {
      for (const cp of priorCheckpoints) {
        output.push(...cp.result.segments);
        language ??= cp.result.language;
      }
      const windows = rawMissingFromKnownDuration.flatMap(range =>
        planGapWindows(range, opts.segmentSeconds * 1_000, opts.mergeShortTailSeconds * 1_000),
      );
      await runBounded(windows.map((gap, idx) => async () => {
        assertCurrent();
        const audio = await extractAudioWindowToWav({
          filePath: attachment.filePath,
          startMs: gap.startedAtMs,
          endMs: gap.endedAtMs,
          signal,
        });
        await transcribeOneGap(gap, audio, `targeted-${idx}`);
      }));
    } else {
      // Streaming bounded-concurrency full-file decode: keeps at most `effectiveConcurrency` WAV buffers in RAM.
      let offset = 0;
      const inFlight = new Set<Promise<void>>();
      await forEachNormalizedAudioSegment(
        {
          filePath: attachment.filePath,
          segmentSeconds: opts.segmentSeconds,
          mergeShortTailSeconds: opts.mergeShortTailSeconds,
          maxDurationSeconds: DISCUSSION_MAX_SAVED_DURATION_MS / 1000,
          signal,
        },
        async (buffer, index) => {
          if (fatalError) throw fatalError;
          assertCurrent();
          const decoded = decodeWavToMonoFloat32(buffer);
          const durationMs = decoded.durationSeconds * 1_000;
          const chunkStart = offset;
          offset += durationMs;
          totalAudioDurationMs = Math.max(totalAudioDurationMs, offset);
          const gaps = missingAudioRanges(chunkStart, chunkStart + durationMs, confirmed);
          for (const [gapIndex, gap] of gaps.entries()) {
            if (fatalError) throw fatalError;
            while (inFlight.size >= effectiveConcurrency) {
              await Promise.race(inFlight);
              if (fatalError) throw fatalError;
            }
            const audio = gaps.length === 1 && gap.startedAtMs === chunkStart && gap.endedAtMs === chunkStart + durationMs
              ? buffer
              : slicePcmWav(decoded, gap.startedAtMs - chunkStart, gap.endedAtMs - chunkStart);
            const task = transcribeOneGap(gap, audio, `${index}-${gapIndex}`)
              .catch((error) => { fatalError ??= error; })
              .finally(() => { inFlight.delete(task); });
            inFlight.add(task);
          }
        },
      );
      while (inFlight.size > 0) {
        await Promise.race(inFlight);
      }
      if (fatalError) throw fatalError;
    }

    if (failedGaps.length > 0) {
      const failedMs = failedGaps.reduce((sum, item) => sum + (item.gap.endedAtMs - item.gap.startedAtMs), 0);
      const denominator = Math.max(1, totalAudioDurationMs || capture.durationMs || 1);
      const hasSpokenOutput = output.some(segment => !segment.isGapPlaceholder && segment.text.trim().length > 0);
      if (opts.bestEffortOnExhaustedGaps && hasSpokenOutput && failedMs / denominator <= BEST_EFFORT_MAX_FAILED_RATIO) {
        log.warn(
          { discussionId: capture.id, failedGaps: failedGaps.length, failedMs, totalAudioDurationMs: denominator },
          'Sealing discussion with best-effort gap placeholders for stubborn failed segments',
        );
        for (const item of failedGaps) {
          output.push({
            text: formatGapPlaceholderText(item.gap.startedAtMs, item.gap.endedAtMs),
            startedAtMs: item.gap.startedAtMs,
            endedAtMs: item.gap.endedAtMs,
            isGapPlaceholder: true,
          });
        }
      } else {
        throw failedGaps[failedGaps.length - 1]!.error;
      }
    }

    output.sort((a, b) => a.startedAtMs - b.startedAtMs);
    // Use the same transcript assembly rules while keeping publication atomic until all chunks succeed.
    const text = output.reduce((acc, segment) => appendTranscriptWithoutOverlap(acc, segment.text), '');
    return { text, language, segments: output };
  }
}

/** Retranscribe a single failed/placeholder segment directly from the saved original audio. */
export async function retrySingleDiscussionSegment(input: {
  capture: DiscussionCapture;
  segment: { sequence: number; startedAtMs: number; endedAtMs: number };
  notes: NotesService;
  getConfig: () => Config;
  transcribeSegment?: (audio: Buffer, signal: AbortSignal) => Promise<STTResult>;
  signal?: AbortSignal;
}): Promise<{ text: string; provider: string; speakerLabel?: string }> {
  if (!input.capture.audioAttachmentId || input.capture.audioDeletedAt) {
    throw new Error('Saved original audio is unavailable');
  }
  const attachment = await input.notes.getAttachmentPath(input.capture.noteId, input.capture.audioAttachmentId);
  if (!attachment) throw new Error('Discussion audio file is missing');
  const signal = input.signal ?? new AbortController().signal;
  const audio = await extractAudioWindowToWav({
    filePath: attachment.filePath,
    startMs: input.segment.startedAtMs,
    endMs: input.segment.endedAtMs,
    signal,
  });
  if (audio.length <= 44) return { text: '', provider: 'silence' };
  const config = input.getConfig();
  const sttConfig = mergeSttConfigFromAppConfig(config.tools?.media?.audio, config.tools?.media);
  if (!input.transcribeSegment && !isSTTAvailable(sttConfig)) throw new Error('STT is not configured');
  const hotwordsPrompt = buildHotwordsPrompt();
  const result = await withModelUsageOrigin('interactive', () =>
    input.transcribeSegment
      ? input.transcribeSegment(audio, signal)
      : transcribe(audio, sttConfig, {
          mime: 'audio/wav',
          fileName: `discussion-segment-retry-${input.segment.sequence}.wav`,
          ...(hotwordsPrompt ? { prompt: hotwordsPrompt } : {}),
          signal,
        }),
  );
  const speakerLabel = result.segments?.[0]?.speaker
    ? normalizeProviderSpeakerLabel(result.segments[0].speaker, result.language !== 'en')
    : undefined;
  return { text: result.text.trim(), provider: result.provider, speakerLabel };
}
