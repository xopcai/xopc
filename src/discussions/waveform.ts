import { spawn } from 'node:child_process';
import { open } from 'node:fs/promises';

import type { NotesService } from '../notes/service.js';
import { getSqliteDatabase, runSqliteWriteTransaction } from '../storage/sqlite/transaction.js';
import { createLogger } from '../utils/logger.js';

import { getDiscussionCapture } from './repository.js';

const log = createLogger('DiscussionWaveform');

export interface DiscussionWaveformData {
  durationMs: number;
  peaks: number[];
  silenceRanges: Array<[number, number]>;
}

const PEAK_COUNT = 240;
const SILENCE_RMS_THRESHOLD = 0.008;
const MIN_SILENCE_MS = 1_200;
const SILENCE_WINDOW_MS = 200;

function ffmpegCommand(): string {
  return process.env.XOPC_FFMPEG_PATH?.trim() || 'ffmpeg';
}

interface PeakAccumulator {
  pushPcm16(chunk: Buffer): void;
  finish(): DiscussionWaveformData;
}

function createPcm16Accumulator(sampleRate: number, expectedDurationMs?: number): PeakAccumulator {
  const windowSamples = Math.max(1, Math.round((sampleRate * SILENCE_WINDOW_MS) / 1_000));
  const windowPeaks: number[] = [];
  const windowRms: number[] = [];

  let currentPeak = 0;
  let currentSumSq = 0;
  let currentCount = 0;
  let totalSamples = 0;
  let leftoverByte: number | null = null;

  const flushWindow = () => {
    if (currentCount === 0) return;
    windowPeaks.push(currentPeak);
    windowRms.push(Math.sqrt(currentSumSq / currentCount));
    currentPeak = 0;
    currentSumSq = 0;
    currentCount = 0;
  };

  return {
    pushPcm16(chunk: Buffer) {
      let buf = chunk;
      if (leftoverByte !== null) {
        buf = Buffer.concat([Buffer.from([leftoverByte]), chunk]);
        leftoverByte = null;
      }
      if (buf.length % 2 !== 0) {
        leftoverByte = buf[buf.length - 1]!;
        buf = buf.subarray(0, buf.length - 1);
      }
      for (let i = 0; i < buf.length; i += 2) {
        const sample = buf.readInt16LE(i) / 32_768;
        const abs = sample < 0 ? -sample : sample;
        if (abs > currentPeak) currentPeak = abs;
        currentSumSq += sample * sample;
        currentCount += 1;
        totalSamples += 1;
        if (currentCount >= windowSamples) {
          flushWindow();
        }
      }
    },
    finish(): DiscussionWaveformData {
      flushWindow();
      const computedDurationMs = Math.round((totalSamples / sampleRate) * 1_000);
      const durationMs = computedDurationMs > 0 ? computedDurationMs : (expectedDurationMs ?? 0);
      if (windowPeaks.length === 0) {
        return { durationMs, peaks: [], silenceRanges: [] };
      }

      // Downsample window peaks to PEAK_COUNT normalized bars [0.05..1].
      const maxPeak = Math.max(0.05, ...windowPeaks);
      const peaks: number[] = [];
      for (let i = 0; i < PEAK_COUNT; i += 1) {
        const start = Math.floor((i * windowPeaks.length) / PEAK_COUNT);
        const end = Math.max(start + 1, Math.floor(((i + 1) * windowPeaks.length) / PEAK_COUNT));
        let localMax = 0;
        for (let j = start; j < end && j < windowPeaks.length; j += 1) {
          if (windowPeaks[j]! > localMax) localMax = windowPeaks[j]!;
        }
        const normalized = Math.min(1, Math.max(0.06, Number((localMax / maxPeak).toFixed(3))));
        peaks.push(normalized);
      }

      // Extract contiguous silence intervals >= MIN_SILENCE_MS for Skip Silence playback.
      const silenceRanges: Array<[number, number]> = [];
      let silenceStartIdx: number | null = null;
      for (let i = 0; i < windowRms.length; i += 1) {
        const silent = windowRms[i]! < SILENCE_RMS_THRESHOLD;
        if (silent && silenceStartIdx === null) {
          silenceStartIdx = i;
        } else if (!silent && silenceStartIdx !== null) {
          const startMs = silenceStartIdx * SILENCE_WINDOW_MS;
          const endMs = i * SILENCE_WINDOW_MS;
          if (endMs - startMs >= MIN_SILENCE_MS) {
            silenceRanges.push([startMs, endMs]);
          }
          silenceStartIdx = null;
        }
      }
      if (silenceStartIdx !== null) {
        const startMs = silenceStartIdx * SILENCE_WINDOW_MS;
        const endMs = durationMs;
        if (endMs - startMs >= MIN_SILENCE_MS) {
          silenceRanges.push([startMs, endMs]);
        }
      }

      return { durationMs, peaks, silenceRanges };
    },
  };
}

async function computeFromNativeWav(filePath: string, signal?: AbortSignal): Promise<DiscussionWaveformData | undefined> {
  const file = await open(filePath, 'r');
  try {
    const header = Buffer.alloc(44);
    if ((await file.read(header, 0, 44, 0)).bytesRead !== 44
      || header.toString('ascii', 0, 4) !== 'RIFF'
      || header.toString('ascii', 8, 12) !== 'WAVE'
      || header.toString('ascii', 12, 16) !== 'fmt '
      || header.readUInt16LE(20) !== 1
      || header.readUInt16LE(22) !== 1
      || header.readUInt16LE(34) !== 16
      || header.toString('ascii', 36, 40) !== 'data') {
      return undefined;
    }
    const sampleRate = header.readUInt32LE(24);
    const dataBytes = header.readUInt32LE(40);
    if (sampleRate < 8_000 || !dataBytes) return undefined;
    const acc = createPcm16Accumulator(sampleRate);
    const chunkBuf = Buffer.allocUnsafe(256 * 1024);
    let offset = 0;
    while (offset < dataBytes) {
      signal?.throwIfAborted();
      const toRead = Math.min(chunkBuf.length, dataBytes - offset);
      const { bytesRead } = await file.read(chunkBuf, 0, toRead, 44 + offset);
      if (!bytesRead) break;
      acc.pushPcm16(chunkBuf.subarray(0, bytesRead));
      offset += bytesRead;
    }
    return acc.finish();
  } finally {
    await file.close();
  }
}

async function computeViaFfmpeg(filePath: string, expectedDurationMs?: number, signal?: AbortSignal): Promise<DiscussionWaveformData> {
  const sampleRate = 8_000;
  const acc = createPcm16Accumulator(sampleRate, expectedDurationMs);
  await new Promise<void>((resolve, reject) => {
    const child = spawn(
      ffmpegCommand(),
      [
        '-hide_banner', '-loglevel', 'error',
        '-protocol_whitelist', 'file,pipe',
        '-i', filePath,
        '-map', '0:a:0', '-vn', '-ac', '1', '-ar', String(sampleRate),
        '-f', 's16le', 'pipe:1',
      ],
      { stdio: ['ignore', 'pipe', 'pipe'] },
    );
    let settled = false;
    const done = (err?: Error) => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener('abort', onAbort);
      if (err) reject(err);
      else resolve();
    };
    const onAbort = () => {
      child.kill('SIGTERM');
      done(new Error('Waveform computation aborted'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    child.stdout?.on('data', (chunk: Buffer) => acc.pushPcm16(chunk));
    child.once('error', (err) => done(err));
    child.once('close', (code) => {
      if (code === 0) done();
      else done(new Error(`ffmpeg waveform scan exited with ${code}`));
    });
  });
  return acc.finish();
}

/** Return cached real audio waveform peaks and silence ranges, computing once on demand. */
export async function getOrComputeDiscussionWaveform(
  discussionId: string,
  notes: NotesService,
  signal?: AbortSignal,
): Promise<DiscussionWaveformData | null> {
  const capture = getDiscussionCapture(discussionId);
  if (!capture || !capture.audioAttachmentId || capture.audioDeletedAt) return null;
  const sha = capture.audioSha256 ?? capture.audioAttachmentId;

  const cached = getSqliteDatabase()
    .prepare('SELECT duration_ms, peaks_json, silence_ranges_json FROM discussion_audio_waveform WHERE discussion_id=? AND audio_sha256=?')
    .get(discussionId, sha) as { duration_ms: number; peaks_json: string; silence_ranges_json: string } | undefined;
  if (cached) {
    return {
      durationMs: cached.duration_ms,
      peaks: JSON.parse(cached.peaks_json) as number[],
      silenceRanges: JSON.parse(cached.silence_ranges_json) as Array<[number, number]>,
    };
  }

  const attachment = await notes.getAttachmentPath(capture.noteId, capture.audioAttachmentId);
  if (!attachment) return null;

  try {
    const computed =
      (await computeFromNativeWav(attachment.filePath, signal).catch(() => undefined))
      ?? (await computeViaFfmpeg(attachment.filePath, capture.durationMs, signal));
    runSqliteWriteTransaction((db) => {
      db.prepare(
        `INSERT OR REPLACE INTO discussion_audio_waveform
          (discussion_id, audio_sha256, duration_ms, peaks_json, silence_ranges_json, created_at)
          VALUES (?, ?, ?, ?, ?, ?)`,
      ).run(
        discussionId,
        sha,
        computed.durationMs,
        JSON.stringify(computed.peaks),
        JSON.stringify(computed.silenceRanges),
        Date.now(),
      );
    });
    return computed;
  } catch (err) {
    log.warn({ err, discussionId }, 'Failed to compute audio waveform; caller can fall back to transcript density');
    return null;
  }
}
